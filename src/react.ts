import {
  useDebugValue,
  useEffect,
  useLayoutEffect,
  useReducer,
  useSyncExternalStore,
} from 'react'
import {
  isProxyObject,
  snapshot,
  unstable_snapshotBrand as snapshotBrand,
  subscribe,
} from './vanilla.js'
import type { Snapshot } from './vanilla.js'

type Key = string | symbol

const VALUE = 0
const IN = 1
const OWN = 2
const KEYS = 3
const WHOLE = 4

type Entry =
  | readonly [kind: typeof VALUE | typeof IN | typeof OWN, key: Key]
  | readonly [kind: typeof KEYS | typeof WHOLE]

type Node = {
  snap: object
  proxy: object
  tracked: object
  values: Map<Key, unknown>
  inResults: Map<Key, boolean>
  ownResults: Map<Key, boolean | undefined>
  ownKeys?: Key[]
  whole?: boolean
  children: Map<Key, Node>
  hasParent?: boolean
  log: Entry[]
  installedAt: number
  installedLength: number
}

type Rendered = { root: Node }

type ProxySubscriptions = {
  keySubscriptions: Map<Key, () => void>
  presence: [Node, Entry][]
  unsubscribePresence?: (() => void) | undefined
  unsubscribeWhole?: (() => void) | undefined
}

type Hook = {
  changed?: Rendered | undefined
  notify?: (() => void) | undefined
  listener: () => void
  subscribe: (notify: () => void) => () => void
  nodes: WeakMap<object, Node>
  rendered?: Rendered
  committed?: Node | undefined
  installs: number
  installed: number
  subscriptions: Map<object, ProxySubscriptions>
  dirty: Set<Node>
  queued?: boolean
}

const isObject = (x: unknown): x is object =>
  typeof x === 'object' && x !== null

// The brand of a snapshot, also one copied into the state, isn't data.
const ownKeysOf = (x: object) =>
  Reflect.ownKeys(x).filter((key) => key !== snapshotBrand)

const GETTER = Symbol()
const NONE = Symbol()

// Read through the descriptor, so that a getter is told apart and doesn't run.
const ownValue = (obj: object, key: Key): unknown => {
  const desc = Reflect.getOwnPropertyDescriptor(obj, key)
  return desc ? ('value' in desc ? desc.value : GETTER) : NONE
}

const getGetter = (obj: object, key: Key) =>
  Reflect.getOwnPropertyDescriptor(obj, key)?.get

const isStale = (node: Node, entry: Entry): boolean => {
  const { proxy: proxyObject } = node
  switch (entry[0]) {
    case VALUE: {
      const key = entry[1]
      const value = ownValue(proxyObject, key)
      // A snapshot can wrap the getter, so compare it with another snapshot's.
      return (
        !Object.is(node.values.get(key), value) ||
        (value === GETTER &&
          getGetter(snapshot(proxyObject), key) !== getGetter(node.snap, key))
      )
    }
    case IN:
      return node.inResults.get(entry[1]) !== Reflect.has(proxyObject, entry[1])
    case OWN:
      // Object.keys and a spread read descriptors, so enumerability counts.
      return (
        node.ownResults.get(entry[1]) !==
        Reflect.getOwnPropertyDescriptor(proxyObject, entry[1])?.enumerable
      )
    case KEYS: {
      const prev = node.ownKeys!
      const next = ownKeysOf(proxyObject)
      return prev.length !== next.length || prev.some((k, i) => k !== next[i])
    }
    case WHOLE:
      return snapshot(proxyObject) !== node.snap
  }
}

const bump = (hook: Hook) => {
  hook.changed ||= { ...hook.rendered! }
  hook.notify!()
}

// After a commit, a late read is subscribed and checked in a microtask.
const markDirty = (hook: Hook, node: Node) => {
  if (hook.installed !== -1) {
    hook.dirty.add(node)
    if (!hook.queued) {
      hook.queued = true
      queueMicrotask(() => {
        hook.queued = false
        if (
          hook.installed !== -1 &&
          hook.dirty.size &&
          install(hook, [...hook.dirty], false)
        ) {
          bump(hook)
        }
      })
    }
  }
}

const record = (hook: Hook, node: Node, entry: Entry) => {
  node.log.push(entry)
  markDirty(hook, node)
}

const recordWhole = (hook: Hook, node: Node) => {
  if (!node.whole) {
    node.whole = true
    record(hook, node, [WHOLE])
  }
}

const trackedNodes = new WeakMap<object, [Hook, Node]>()

const getNode = (hook: Hook, snap: object, proxyObject: object): Node => {
  const found = hook.nodes.get(snap)
  if (found) {
    return found
  }
  const node: Node = {
    snap,
    proxy: proxyObject,
    tracked: snap,
    values: new Map(),
    inResults: new Map(),
    ownResults: new Map(),
    children: new Map(),
    log: [],
    installedAt: 0,
    installedLength: 0,
  }
  node.tracked = new Proxy(snap, {
    get(target, key, receiver) {
      if (key === snapshotBrand) {
        return Reflect.get(target, key, receiver)
      }
      // Recorded also for a getter or a method, so that replacing them is seen.
      const own = ownValue(target, key)
      if (!node.values.has(key)) {
        const live = isObject(own) && ownValue(proxyObject, key)
        // Only the proxy's current snapshot is tracked; others are returned.
        const newChild =
          own !== live &&
          isProxyObject(live) &&
          snapshot(live as object) === own
            ? getNode(hook, own as object, live as object)
            : undefined
        if (newChild) {
          newChild.hasParent = true
          node.children.set(key, newChild)
        }
        node.values.set(key, newChild ? newChild.proxy : own)
        record(hook, node, [VALUE, key])
      }
      if (own === GETTER || own === NONE) {
        // A getter runs on the tracked object, so its reads are recorded too.
        return Reflect.get(target, key, receiver)
      }
      const child = node.children.get(key)
      return child ? child.tracked : own
    },
    has(target, key) {
      const result = Reflect.has(target, key)
      if (!node.inResults.has(key) && key !== snapshotBrand) {
        node.inResults.set(key, result)
        record(hook, node, [IN, key])
      }
      return result
    },
    getOwnPropertyDescriptor(target, key) {
      const desc = Reflect.getOwnPropertyDescriptor(target, key)
      if (!node.ownResults.has(key) && key !== snapshotBrand) {
        node.ownResults.set(key, desc?.enumerable)
        record(hook, node, [OWN, key])
      }
      return desc
    },
    ownKeys(target) {
      if (!node.ownKeys) {
        node.ownKeys = ownKeysOf(target)
        record(hook, node, [KEYS])
      }
      return Reflect.ownKeys(target)
    },
    // Other components share the snapshot, so a write to it is refused.
    set: () => false,
    deleteProperty: () => false,
  })
  hook.nodes.set(snap, node)
  trackedNodes.set(node.tracked, [hook, node])
  return node
}

type Need = { keys: Set<Key>; presence: [Node, Entry][]; whole: boolean }

const unsubscribeAll = (proxySubscriptions: ProxySubscriptions) => {
  proxySubscriptions.keySubscriptions.forEach((unsubscribe) => unsubscribe())
  proxySubscriptions.unsubscribePresence?.()
  proxySubscriptions.unsubscribeWhole?.()
}

const install = (hook: Hook, from: Node[], prune: boolean): boolean => {
  const prevInstallation = hook.installed
  const installation = prune ? ++hook.installs : prevInstallation
  const needs = new Map<object, Need>()
  const fresh: [Node, Entry][] = []
  const seen = new Set<Node>()
  const visit = (node: Node) => {
    const wasInstalled = node.installedAt === prevInstallation
    if (seen.has(node) || (!prune && wasInstalled && !hook.dirty.has(node))) {
      return
    }
    seen.add(node)
    // A nested object with no reads under it at the commit is used whole. A
    // microtask can't tell, since a render or a later read can read under it.
    if (prune && node.hasParent && !node.log.length) {
      node.whole = true
      node.log.push([WHOLE])
    }
    const start = wasInstalled ? node.installedLength : 0
    for (let i = prune ? 0 : start; i < node.log.length; i++) {
      const entry = node.log[i]!
      let need = needs.get(node.proxy)
      if (!need) {
        needs.set(
          node.proxy,
          (need = { keys: new Set(), presence: [], whole: false }),
        )
      }
      if (entry[0] === VALUE) {
        need.keys.add(entry[1])
      } else if (entry[0] === WHOLE) {
        need.whole = true
      } else {
        need.presence.push([node, entry])
      }
      if (i >= start) {
        fresh.push([node, entry])
      }
    }
    node.installedAt = installation
    node.installedLength = node.log.length
    node.children.forEach(visit)
  }
  from.forEach(visit)
  if (prune) {
    hook.subscriptions.forEach((proxySubscriptions, proxyObject) => {
      if (!needs.has(proxyObject)) {
        unsubscribeAll(proxySubscriptions)
        hook.subscriptions.delete(proxyObject)
      }
    })
  }
  needs.forEach((need, proxyObject) => {
    const proxySubscriptions: ProxySubscriptions = hook.subscriptions.get(
      proxyObject,
    ) || { keySubscriptions: new Map(), presence: [] }
    hook.subscriptions.set(proxyObject, proxySubscriptions)
    if (!prune) {
      need.presence = need.presence.length
        ? proxySubscriptions.presence.concat(need.presence)
        : proxySubscriptions.presence
      need.whole ||= !!proxySubscriptions.unsubscribeWhole
    }
    // A subscription per key, so a notification held by a batch isn't lost.
    const { keySubscriptions } = proxySubscriptions
    need.keys.forEach((key) => {
      if (!keySubscriptions.has(key)) {
        keySubscriptions.set(
          key,
          subscribe(proxyObject, hook.listener, { keys: [key] }),
        )
      }
    })
    if (prune) {
      keySubscriptions.forEach((unsubscribe, key) => {
        if (!need.keys.has(key)) {
          unsubscribe()
          keySubscriptions.delete(key)
        }
      })
    }
    // Presence changes only with the own keys, so it subscribes to those alone.
    proxySubscriptions.presence = need.presence
    const needsPresence = need.presence.length > 0
    if (needsPresence !== !!proxySubscriptions.unsubscribePresence) {
      proxySubscriptions.unsubscribePresence?.()
      proxySubscriptions.unsubscribePresence = needsPresence
        ? subscribe(
            proxyObject,
            () => {
              if (
                proxySubscriptions.presence.some(([node, entry]) =>
                  isStale(node, entry),
                )
              ) {
                bump(hook)
              }
            },
            { ownKeys: true },
          )
        : undefined
    }
    if (need.whole !== !!proxySubscriptions.unsubscribeWhole) {
      proxySubscriptions.unsubscribeWhole?.()
      proxySubscriptions.unsubscribeWhole = need.whole
        ? subscribe(proxyObject, hook.listener)
        : undefined
    }
  })
  hook.installed = installation
  hook.dirty.clear()
  return fresh.some(([node, entry]) => isStale(node, entry))
}

const uninstall = (hook: Hook) => {
  hook.subscriptions.forEach(unsubscribeAll)
  hook.subscriptions.clear()
  hook.dirty.clear()
  hook.installed = -1
  hook.committed = undefined
}

const checkPending = (hook: Hook) => {
  const { root } = hook.rendered!
  if (hook.changed || (root === hook.committed && !hook.dirty.size)) {
    return
  }
  const seen = new Set<Node>()
  const visit = (node: Node): boolean => {
    if (seen.has(node)) {
      return false
    }
    seen.add(node)
    if (
      node.hasParent &&
      !node.log.length &&
      snapshot(node.proxy) !== node.snap
    ) {
      return true
    }
    // An installed entry's subscription reports its change, after any batch.
    const start = node.installedAt === hook.installed ? node.installedLength : 0
    for (let i = start; i < node.log.length; i++) {
      if (isStale(node, node.log[i]!)) {
        return true
      }
    }
    for (const child of node.children.values()) {
      if (visit(child)) {
        return true
      }
    }
    return false
  }
  if (visit(root) || [...hook.dirty].some(visit)) {
    hook.changed = { ...hook.rendered! }
  }
}

const createHook = (): Hook => {
  const hook: Hook = {
    listener: () => bump(hook),
    subscribe: (notify) => {
      hook.notify = notify
      return () => {
        if (hook.notify === notify) {
          hook.notify = undefined
        }
      }
    },
    nodes: new WeakMap(),
    installs: 0,
    installed: -1,
    subscriptions: new Map(),
    dirty: new Set(),
  }
  return hook
}

// Every render takes the current snapshot, so that a newly read key is current.
const takeSnapshot = (hook: Hook, proxyObject: object): Rendered => {
  const root = getNode(hook, snapshot(proxyObject), proxyObject)
  // A repeated render reuses the object. One left by a discarded render differs
  // from the committed one, so React sees a change and commits it.
  if (hook.changed || hook.rendered?.root !== root) {
    // A change gets a new object for the same snapshot too, so React commits.
    hook.rendered = { root }
    hook.changed = undefined
  }
  // A reused node doesn't record its old reads again, so it is marked here.
  if (root.installedAt !== hook.installed) {
    markDirty(hook, root)
  }
  return hook.rendered!
}

// Outside render, React compares only the identity, so a copy shows a change.
const getRendered = (hook: Hook): Rendered => {
  checkPending(hook)
  return hook.changed || hook.rendered!
}

const commit = (hook: Hook, root: Node, rerender: () => void) => {
  // React subscribes in a passive effect, and until then a dispatch renders.
  hook.notify ||= rerender
  hook.committed = root
  if (install(hook, [root], true)) {
    bump(hook)
  }
}

const listPathsForDev = (root: Node): Key[][] => {
  const paths: Key[][] = []
  const seen = new Set<Node>()
  const walk = (node: Node, path: Key[]) => {
    if (seen.has(node)) {
      return
    }
    seen.add(node)
    if (node.whole || node.ownKeys) {
      paths.push(path)
    }
    ;[
      ...new Set([
        ...node.values.keys(),
        ...node.inResults.keys(),
        ...node.ownResults.keys(),
      ]),
    ].forEach((key) => {
      const child = node.children.get(key)
      if (child) {
        walk(child, [...path, key])
      } else {
        paths.push([...path, key])
      }
    })
  }
  walk(root, [])
  return paths
}

/**
 * Returns a snapshot of a proxy that tracks what the component reads, and
 * re-renders the component when something that it read changes.
 *
 * Read from the returned snapshot in render, and read and write the proxy in
 * callbacks. Prefer `useSnapshot(state).profile` to
 * `useSnapshot(state.profile)`, which doesn't re-render the component when a
 * new object is assigned to `state.profile`.
 *
 * @example
 * function Counter() {
 *   const tracked = useSnapshot(state)
 *   return <button onClick={() => ++state.count}>{tracked.count}</button>
 * }
 */
export function useSnapshot<T extends object>(proxyObject: T): Snapshot<T> {
  // eslint-disable-next-line prefer-rest-params
  if (arguments[1] !== undefined) {
    throw new Error(
      'useSnapshot() no longer accepts an options argument. Updates are synchronous.',
    )
  }
  // A dispatch renders with the same state, and the changed snapshot commits.
  const [hook, rerender] = useReducer((h) => h, undefined, createHook)
  let inRender = true
  const { root } = useSyncExternalStore(
    hook.subscribe,
    () => (inRender ? takeSnapshot(hook, proxyObject) : getRendered(hook)),
    () => takeSnapshot(hook, proxyObject),
  )
  inRender = false
  useLayoutEffect(() => commit(hook, root, rerender))
  // Suspense hides a component without this cleanup, so a write can render it.
  useEffect(() => {
    // Fast Refresh runs the cleanup after the layout effect has installed.
    if (hook.installed === -1) {
      commit(hook, hook.rendered!.root, rerender)
    }
    return () => uninstall(hook)
  }, [hook])
  // React Compiler skips a hook that calls a hook conditionally.
  useDebugValue(
    root,
    process.env.NODE_ENV !== 'production' ? listPathsForDev : undefined,
  )
  return root.tracked as Snapshot<T>
}

/**
 * Makes a component re-render for any change of an object that it read from
 * `useSnapshot`, not only of the keys that it reads under it. Returns the
 * object.
 *
 * Use it where the component depends on the identity of the object, such as
 * an effect dependency, and also reads under it.
 *
 * @example
 * const tracked = useSnapshot(state)
 * const items = trackWhole(tracked.items)
 * useEffect(() => {
 *   save(snapshot(state).items)
 * }, [items])
 * return <div>{items[0].name}</div>
 */
export function trackWhole<T>(obj: T): T {
  const found = trackedNodes.get(obj as object)
  if (found) {
    recordWhole(...found)
  }
  return obj
}
