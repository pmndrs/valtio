import {
  unstable_batchAsWrite as batchAsWrite,
  isProxyObject,
  snapshot,
  unstable_snapshotBrand as snapshotBrand,
  subscribe,
} from '../../vanilla.js'
import type {} from '@redux-devtools/extension'
import { applyChanges } from './applyChanges.js'

// FIXME https://github.com/reduxjs/redux-devtools/issues/1097
type Message = {
  type: string
  payload?: any
  state?: any
}

// The snapshot brand is an own key of a snapshot, not of the state.
const stateKeys = (x: object) =>
  Reflect.ownKeys(x).filter((key) => key !== snapshotBrand)

type Config = Parameters<
  (Window extends { __REDUX_DEVTOOLS_EXTENSION__?: infer T }
    ? T
    : { connect: (param: any) => any })['connect']
>[0]

type Options = {
  enabled?: boolean
  name?: string
} & Config

// One devtools message per burst of writes, since subscribe() is synchronous.
const subscribeCoalesced = (
  proxyObject: object,
  callback: () => void,
): (() => void) => {
  let scheduled = false
  let active = true
  const unsubscribe = subscribe(proxyObject, () => {
    if (!scheduled) {
      scheduled = true
      Promise.resolve().then(() => {
        scheduled = false
        if (active) {
          callback()
        }
      })
    }
  })
  return () => {
    active = false
    unsubscribe()
  }
}

type Change = [type: 'set' | 'delete', path: (string | symbol)[]]

const hasOwn = (obj: object, key: string | symbol): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key)

// An unchanged subtree is the same object in both, so it isn't visited.
const diffSnapshots = (
  prevSnap: unknown,
  nextSnap: unknown,
  proxyObject: object,
) => {
  const changes: Change[] = []
  // Skips only a pair already compared, since a shared object differs per path.
  const compared = new WeakMap<object, WeakSet<object>>()
  const visit = (
    prev: any,
    next: any,
    live: any,
    path: (string | symbol)[],
  ) => {
    if (Object.is(prev, next)) {
      return
    }
    if (
      !isProxyObject(live) ||
      typeof prev !== 'object' ||
      prev === null ||
      Object.getPrototypeOf(prev) !== Object.getPrototypeOf(next)
    ) {
      changes.push(['set', path])
      return
    }
    let comparedPrevs = compared.get(next)
    if (!comparedPrevs) {
      compared.set(next, (comparedPrevs = new WeakSet()))
    }
    if (comparedPrevs.has(prev)) {
      return
    }
    comparedPrevs.add(prev)
    stateKeys(next).forEach((key) => {
      if (hasOwn(prev, key)) {
        visit(prev[key], next[key], live[key], [...path, key])
      } else {
        changes.push(['set', [...path, key]])
      }
    })
    stateKeys(prev).forEach((key) => {
      if (!hasOwn(next, key)) {
        changes.push(['delete', [...path, key]])
      }
    })
  }
  visit(prevSnap, nextSnap, proxyObject, [])
  return changes
}

/**
 * Connects a proxy to the Redux DevTools extension, which shows its changes
 * and can travel back in time. Returns a function that disconnects, or
 * nothing when the extension isn't there or `options.enabled` is false.
 *
 * `options.enabled` defaults to true outside production. The other options
 * go to the extension's `connect`. Only plain objects and values are
 * supported.
 *
 * @example
 * import { devtools } from 'valtio/utils'
 * const state = proxy({ count: 0, text: 'hello' })
 * const unsub = devtools(state, { name: 'state name', enabled: true })
 */
export function devtools<T extends object>(
  proxyObject: T,
  options?: Options,
): (() => void) | undefined {
  const { enabled, name = '', ...rest } = options || {}

  let extension: (typeof window)['__REDUX_DEVTOOLS_EXTENSION__'] | false
  try {
    extension =
      (enabled ?? process.env.NODE_ENV !== 'production') &&
      window.__REDUX_DEVTOOLS_EXTENSION__
  } catch {
    // no `window` outside a browser
  }
  if (!extension) {
    if (process.env.NODE_ENV !== 'production' && enabled) {
      console.warn('[Warning] Please install/enable Redux devtools extension')
    }
    return
  }

  let isTimeTraveling = false
  const applyRecorded = (state: unknown) => {
    const isArray = Array.isArray(proxyObject)
    if (
      typeof state !== 'object' ||
      state === null ||
      Array.isArray(state) !== isArray
    ) {
      throw new Error(
        'devtools() can only apply a recorded object to an object, or an array to an array',
      )
    }
    const snap = snapshot(proxyObject) as Record<string | symbol, unknown>
    // The keys that JSON may leave out of the current state. Each value is
    // read from the descriptor, so that a getter doesn't run.
    const kept = stateKeys(snap)
      .map(
        (key) =>
          [key, Reflect.getOwnPropertyDescriptor(snap, key)!.value] as const,
      )
      .filter(
        ([key, value]) =>
          typeof key === 'symbol' ||
          // applyChanges leaves `__proto__` as it is, and assigning it here
          // would set the prototype.
          (key !== '__proto__' &&
            (isArray
              ? key !== 'length' &&
                !(
                  /^(0|[1-9]\d*)$/.test(key) &&
                  Number(key) < (snap.length as number)
                )
              : typeof value === 'function' ||
                typeof value === 'symbol' ||
                value === undefined)),
      )
    applyChanges(
      proxyObject,
      Object.assign(isArray ? [] : {}, Object.fromEntries(kept), state) as T,
    )
  }
  // Subscribers see the state once it's fully applied.
  const travel = (fn: () => void) => {
    const before = snapshot(proxyObject)
    try {
      batchAsWrite(fn)
    } finally {
      // Set only after a change, whose notification consumes it.
      if (snapshot(proxyObject) !== before) {
        isTimeTraveling = true
      }
    }
  }
  const connection = extension.connect({ name, ...rest })
  let prevSnap: unknown = snapshot(proxyObject)
  const unsubscribeState = subscribeCoalesced(proxyObject, () => {
    const nextSnap = snapshot(proxyObject)
    // Consumed before the diff, which time travel doesn't need.
    if (isTimeTraveling) {
      isTimeTraveling = false
      prevSnap = nextSnap
      return
    }
    const changes = diffSnapshots(prevSnap, nextSnap, proxyObject)
    prevSnap = nextSnap
    const action = changes
      .map(([op, path]) => `${op}:${path.map(String).join('.')}`)
      .join(', ')

    if (!action) {
      return
    }

    connection.send(
      {
        type: action,
        updatedAt: new Date().toLocaleString(),
      } as any,
      nextSnap,
    )
  })
  const unsubscribeExtension = (
    connection as unknown as {
      // FIXME https://github.com/reduxjs/redux-devtools/issues/1097
      subscribe: (
        listener: (message: Message) => void,
      ) => (() => void) | undefined
    }
  ).subscribe((message) => {
    if (message.type === 'ACTION' && message.payload) {
      try {
        const state = JSON.parse(message.payload)
        // batchAsWrite reports subscriber errors, so they don't reach the catch.
        batchAsWrite(() => Object.assign(proxyObject, state))
      } catch (e) {
        console.error(
          'please dispatch a serializable value that JSON.parse() and proxy() support\n',
          e,
        )
      }
    }
    if (message.type === 'DISPATCH' && message.state) {
      if (
        message.payload?.type === 'JUMP_TO_ACTION' ||
        message.payload?.type === 'JUMP_TO_STATE'
      ) {
        travel(() =>
          applyRecorded(
            JSON.parse(message.state, (_key, value: unknown) => {
              const path = (value as { $jsan?: unknown } | null)?.$jsan
              // A jsan reference is `{ $jsan: path }`, which `applyChanges`
              // would merge as data into the object at the path.
              if (
                typeof path === 'string' &&
                path.startsWith('$') &&
                Object.keys(value as object).length === 1
              ) {
                throw new Error(
                  'devtools() cannot jump to a state recorded with references',
                )
              }
              return value
            }),
          ),
        )
      }
    } else if (
      message.type === 'DISPATCH' &&
      message.payload?.type === 'COMMIT'
    ) {
      connection.init(snapshot(proxyObject))
    } else if (
      message.type === 'DISPATCH' &&
      message.payload?.type === 'IMPORT_STATE'
    ) {
      const actions = message.payload.nextLiftedState?.actionsById
      const computedStates =
        message.payload.nextLiftedState?.computedStates || []

      // Subscribers see only the last state, once.
      travel(() => {
        computedStates.forEach(({ state }: { state: any }, index: number) => {
          const action = actions[index] || 'No action found'

          applyRecorded(state)

          if (index === 0) {
            connection.init(snapshot(proxyObject))
          } else {
            connection.send(action, snapshot(proxyObject))
          }
        })
      })
    }
  })
  connection.init(snapshot(proxyObject))
  return () => {
    unsubscribeState()
    unsubscribeExtension?.()
  }
}
