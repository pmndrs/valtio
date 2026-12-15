import {
  unstable_batchAsWrite as batchAsWrite,
  isProxyObject,
  snapshot,
  unstable_snapshotBrand as snapshotBrand,
  subscribe,
} from '../../vanilla.js'
import type {} from '@redux-devtools/extension'

// FIXME https://github.com/reduxjs/redux-devtools/issues/1097
type Message = {
  type: string
  payload?: any
  state?: any
}

const DEVTOOLS = Symbol()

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

// Reads the proxy alongside the newer snapshot. An unchanged subtree is the
// same object in both, so it is skipped without being visited.
const diffSnapshots = (prev: unknown, next: unknown, live: object) => {
  const changes: Change[] = []
  // A shared object can differ from what was there before on each path to
  // it, so only a pair already compared, as in a cycle, is skipped.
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
  visit(prev, next, live, [])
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
    // ignored
  }
  if (!extension) {
    if (process.env.NODE_ENV !== 'production' && enabled) {
      console.warn('[Warning] Please install/enable Redux devtools extension')
    }
    return
  }

  let isTimeTraveling = false
  const devtools = extension.connect({ name, ...rest })
  let prevSnap: unknown = snapshot(proxyObject)
  const unsub1 = subscribeCoalesced(proxyObject, () => {
    const nextSnap = snapshot(proxyObject)
    const changes = diffSnapshots(prevSnap, nextSnap, proxyObject)
    prevSnap = nextSnap
    const action = changes
      .filter(([_, path]) => path[0] !== DEVTOOLS)
      .map(([op, path]) => `${op}:${path.map(String).join('.')}`)
      .join(', ')

    // Time travel can leave nothing to name, such as when it replaces an
    // object with an equal one, so it is consumed before that check.
    if (isTimeTraveling) {
      isTimeTraveling = false
      return
    }

    if (!action) {
      return
    }

    const snapWithoutDevtools = Object.assign({}, nextSnap)
    delete (snapWithoutDevtools as any)[DEVTOOLS]
    devtools.send(
      {
        type: action,
        updatedAt: new Date().toLocaleString(),
      } as any,
      snapWithoutDevtools,
    )
  })
  const unsub2 = (
    devtools as unknown as {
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
      // Subscribers see the state once it's fully applied.
      batchAsWrite(() => {
        if (
          message.payload?.type === 'JUMP_TO_ACTION' ||
          message.payload?.type === 'JUMP_TO_STATE'
        ) {
          isTimeTraveling = true

          const state = JSON.parse(message.state)
          Object.assign(proxyObject, state)
        }
        ;(proxyObject as any)[DEVTOOLS] = message
      })
    } else if (
      message.type === 'DISPATCH' &&
      message.payload?.type === 'COMMIT'
    ) {
      devtools.init(snapshot(proxyObject))
    } else if (
      message.type === 'DISPATCH' &&
      message.payload?.type === 'IMPORT_STATE'
    ) {
      const actions = message.payload.nextLiftedState?.actionsById
      const computedStates =
        message.payload.nextLiftedState?.computedStates || []

      isTimeTraveling = true

      // Subscribers see only the last state, once.
      batchAsWrite(() => {
        computedStates.forEach(({ state }: { state: any }, index: number) => {
          const action = actions[index] || 'No action found'

          Object.assign(proxyObject, state)

          if (index === 0) {
            devtools.init(snapshot(proxyObject))
          } else {
            devtools.send(action, snapshot(proxyObject))
          }
        })
      })
    }
  })
  devtools.init(snapshot(proxyObject))
  return () => {
    unsub1()
    unsub2?.()
  }
}
