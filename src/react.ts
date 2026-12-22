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

const IN = 0
const OWN = 1
const KEYS = 2
const WHOLE = 3

// A bare key is a read of its value.
type Entry =
  | Key
  | readonly [kind: typeof IN | typeof OWN, key: Key]
  | readonly [kind: typeof KEYS | typeof WHOLE]

// Also the handler of its tracked object, so that all nodes share the traps.
type Node = ProxyHandler<object> & {
  hook: Hook
  snap: object
  proxy: object
  tracked: object
  values?: Map<Key, unknown>
  inResults?: Map<Key, boolean>
  ownResults?: Map<Key, boolean | undefined>
  ownKeysResult?: Key[]
  whole?: boolean
  children?: Map<Key, Node>
  hasParent?: boolean
  log?: Entry[]
  installedAt: number
  installedLength: number
}

type Rendered = { root: Node; changed?: true }

// The hooks that need it, with the entries to check if it is for the own keys.
type SharedSubscription = {
  hooks: Map<Hook, [Node, Entry][] | undefined>
  removeHook: (hook: Hook) => void
}

type Hook = {
  notify?: (() => void) | undefined
  subscribe: (notify: () => void) => () => void
  nodes: WeakMap<object, Node>
  rendered?: Rendered
  committed?: Node | undefined
  installs: number
  installed: number
  subscriptions: Set<SharedSubscription>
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
  if (typeof entry !== 'object') {
    const value = ownValue(proxyObject, entry)
    // A snapshot can wrap the getter, so compare it with another snapshot's.
    return (
      !Object.is(node.values!.get(entry), value) ||
      (value === GETTER &&
        getGetter(snapshot(proxyObject), entry) !== getGetter(node.snap, entry))
    )
  }
  switch (entry[0]) {
    case IN:
      return (
        node.inResults!.get(entry[1]) !== Reflect.has(proxyObject, entry[1])
      )
    case OWN:
      // Object.keys and a spread read descriptors, so enumerability counts.
      return (
        node.ownResults!.get(entry[1]) !==
        Reflect.getOwnPropertyDescriptor(proxyObject, entry[1])?.enumerable
      )
    case KEYS: {
      const prev = node.ownKeysResult!
      const next = ownKeysOf(proxyObject)
      return prev.length !== next.length || prev.some((k, i) => k !== next[i])
    }
    case WHOLE:
      return snapshot(proxyObject) !== node.snap
  }
}

const hasStaleEntry = (node: Node, start: number): boolean => {
  const { log = [] } = node
  for (let i = start; i < log.length; i++) {
    if (isStale(node, log[i]!)) {
      return true
    }
  }
  return false
}

// React compares only the identity, so a new object is a change to it.
const markChanged = (hook: Hook) => {
  hook.rendered = { root: hook.rendered!.root, changed: true }
}

const bump = (hook: Hook) => {
  markChanged(hook)
  hook.notify!()
}

// After a commit, a late read is subscribed and checked in a microtask.
const markDirty = (node: Node) => {
  const { hook } = node
  if (hook.installed !== -1) {
    hook.dirty.add(node)
    if (!hook.queued) {
      hook.queued = true
      queueMicrotask(() => {
        hook.queued = false
        if (install(hook, [...hook.dirty], false)) {
          bump(hook)
        }
      })
    }
  }
}

const record = (node: Node, entry: Entry) => {
  if (node.log) {
    node.log.push(entry)
  } else {
    // A push to an empty array makes room for many, and most logs are short.
    node.log = [entry]
  }
  markDirty(node)
}

const NODE = Symbol()

const traps = {
  get(this: Node, target: object, key: Key, receiver: unknown): unknown {
    if (key === NODE) {
      return this
    }
    if (key === snapshotBrand) {
      return Reflect.get(target, key, receiver)
    }
    let value = this.values?.get(key)
    if (value === undefined && !this.values?.has(key)) {
      const own = ownValue(target, key)
      const live = isObject(own) && ownValue(this.proxy, key)
      // Only the proxy's current snapshot is tracked; others are returned.
      const newChild =
        own !== live && isProxyObject(live) && snapshot(live as object) === own
          ? getNode(this.hook, own as object, live as object)
          : undefined
      if (newChild) {
        newChild.hasParent = true
        this.children ||= new Map()
        this.children.set(key, newChild)
      }
      value = newChild ? newChild.proxy : own
      // Recorded also for a getter or a method, so that replacing them is seen.
      this.values ||= new Map()
      this.values.set(key, value)
      record(this, key)
    }
    if (value === GETTER || value === NONE) {
      // A getter runs on the tracked object, so its reads are recorded too.
      return Reflect.get(target, key, receiver)
    }
    const child = this.children?.get(key)
    return child ? child.tracked : value
  },
  has(this: Node, target: object, key: Key): boolean {
    const result = Reflect.has(target, key)
    if (!this.inResults?.has(key) && key !== snapshotBrand) {
      this.inResults ||= new Map()
      this.inResults.set(key, result)
      record(this, [IN, key])
    }
    return result
  },
  getOwnPropertyDescriptor(this: Node, target: object, key: Key) {
    const desc = Reflect.getOwnPropertyDescriptor(target, key)
    if (!this.ownResults?.has(key) && key !== snapshotBrand) {
      this.ownResults ||= new Map()
      this.ownResults.set(key, desc?.enumerable)
      record(this, [OWN, key])
    }
    return desc
  },
  ownKeys(this: Node, target: object) {
    if (!this.ownKeysResult) {
      this.ownKeysResult = ownKeysOf(target)
      record(this, [KEYS])
    }
    return Reflect.ownKeys(target)
  },
  // Other components share the snapshot, so a write to it is refused.
  set: () => false,
  deleteProperty: () => false,
}

const getNode = (hook: Hook, snap: object, proxyObject: object): Node => {
  const found = hook.nodes.get(snap)
  if (found) {
    return found
  }
  const node: Node = {
    ...traps,
    hook,
    snap,
    proxy: proxyObject,
    tracked: snap,
    installedAt: 0,
    installedLength: 0,
  }
  node.tracked = new Proxy(snap, node)
  hook.nodes.set(snap, node)
  return node
}

type SubscriptionKey = Key | typeof KEYS | typeof WHOLE

const sharedSubscriptions = new WeakMap<
  object,
  Map<SubscriptionKey, SharedSubscription>
>()

// Many components can read the same key, so they share its subscription.
const getSubscription = (
  proxyObject: object,
  key: SubscriptionKey,
): SharedSubscription => {
  let byKey = sharedSubscriptions.get(proxyObject)
  if (!byKey) {
    sharedSubscriptions.set(proxyObject, (byKey = new Map()))
  }
  const found = byKey.get(key)
  if (found) {
    return found
  }
  const hooks: SharedSubscription['hooks'] = new Map()
  const unsubscribe = subscribe(
    proxyObject,
    () => {
      const errors: unknown[] = []
      hooks.forEach((presence, hook) => {
        try {
          if (
            !presence ||
            presence.some(([node, entry]) => isStale(node, entry))
          ) {
            bump(hook)
          }
        } catch (error) {
          errors.push(error)
        }
      })
      // Thrown last, so that an endless update of one hook stops no other.
      if (errors.length) {
        throw errors.length > 1
          ? new AggregateError(errors, 'components failed to update')
          : errors[0]
      }
    },
    key === WHOLE
      ? undefined
      : key === KEYS
        ? { ownKeys: true }
        : { keys: [key] },
  )
  const subscription: SharedSubscription = {
    hooks,
    removeHook: (hook) => {
      hooks.delete(hook)
      if (!hooks.size) {
        byKey.delete(key)
        unsubscribe()
      }
    },
  }
  byKey.set(key, subscription)
  return subscription
}

const install = (hook: Hook, from: Node[], prune: boolean): boolean => {
  const prevInstallation = hook.installed
  const installation = prune ? ++hook.installs : prevInstallation
  const prevSubscriptions = hook.subscriptions
  const subscriptions: Hook['subscriptions'] = prune
    ? new Set()
    : prevSubscriptions
  const fresh: [node: Node, start: number][] = []
  const visit = (node: Node) => {
    const isDirty = hook.dirty.delete(node)
    if (node.installedAt === installation && !isDirty) {
      return
    }
    // A nested object with no reads under it at the commit is used whole. A
    // microtask can't tell, since a render or a later read can read under it.
    if (prune && node.hasParent && !node.log) {
      node.whole = true
      node.log = [[WHOLE]]
    }
    const { log = [] } = node
    const start =
      node.installedAt === prevInstallation ? node.installedLength : 0
    for (let i = prune ? 0 : start; i < log.length; i++) {
      const entry = log[i]!
      // Presence changes only with the own keys, so it subscribes to those.
      const key =
        typeof entry !== 'object' ? entry : entry[0] === WHOLE ? WHOLE : KEYS
      const subscription = getSubscription(node.proxy, key)
      if (!subscriptions.has(subscription)) {
        subscriptions.add(subscription)
        subscription.hooks.set(hook, key === KEYS ? [] : undefined)
      }
      if (key === KEYS) {
        subscription.hooks.get(hook)!.push([node, entry])
      }
    }
    fresh.push([node, start])
    node.installedAt = installation
    node.installedLength = log.length
    node.children?.forEach(visit)
  }
  from.forEach(visit)
  // A needed subscription stays, so a notification held by a batch isn't lost.
  if (prune) {
    prevSubscriptions.forEach((subscription) => {
      if (!subscriptions.has(subscription)) {
        subscription.removeHook(hook)
      }
    })
  }
  hook.subscriptions = subscriptions
  hook.installed = installation
  hook.dirty.clear()
  return fresh.some(([node, start]) => hasStaleEntry(node, start))
}

const uninstall = (hook: Hook) => {
  hook.subscriptions.forEach(({ removeHook }) => removeHook(hook))
  hook.subscriptions.clear()
  hook.dirty.clear()
  hook.installed = -1
  hook.committed = undefined
}

const createHook = (): Hook => {
  const hook: Hook = {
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
    subscriptions: new Set(),
    dirty: new Set(),
  }
  return hook
}

// Every render takes the current snapshot, so that a newly read key is current.
const takeSnapshot = (hook: Hook, proxyObject: object): Rendered => {
  const root = getNode(hook, snapshot(proxyObject), proxyObject)
  // A repeated render reuses the object. One left by a discarded render differs
  // from the committed one, so React sees a change and commits it.
  if (hook.rendered?.root !== root || hook.rendered.changed) {
    hook.rendered = { root }
  }
  // A reused node doesn't record its old reads again, so it is marked here.
  if (root.installedAt !== hook.installed) {
    markDirty(root)
  }
  return hook.rendered!
}

// Outside render, an entry that no subscription covers yet can be stale.
const checkRendered = (hook: Hook): Rendered => {
  const { root, changed } = hook.rendered!
  // A known change isn't looked for again, as every notification comes here.
  if (changed || (root === hook.committed && !hook.dirty.size)) {
    return hook.rendered!
  }
  const seen = new Set<Node>()
  const visit = (node: Node): boolean => {
    if (seen.has(node)) {
      return false
    }
    seen.add(node)
    if (node.hasParent && !node.log && snapshot(node.proxy) !== node.snap) {
      return true
    }
    // An installed entry's subscription reports its change, after any batch.
    const start = node.installedAt === hook.installed ? node.installedLength : 0
    if (hasStaleEntry(node, start)) {
      return true
    }
    for (const child of node.children?.values() || []) {
      if (visit(child)) {
        return true
      }
    }
    return false
  }
  if ([root, ...hook.dirty].some(visit)) {
    markChanged(hook)
  }
  return hook.rendered!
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
    if (node.whole || node.ownKeysResult) {
      paths.push(path)
    }
    const keys = new Set([
      ...(node.values?.keys() || []),
      ...(node.inResults?.keys() || []),
      ...(node.ownResults?.keys() || []),
    ])
    for (const key of keys) {
      const child = node.children?.get(key)
      if (child) {
        walk(child, [...path, key])
      } else {
        paths.push([...path, key])
      }
    }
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
    () => (inRender ? takeSnapshot(hook, proxyObject) : checkRendered(hook)),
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
  const node = (obj as { [NODE]?: Node } | null | undefined)?.[NODE]
  // An object that inherits from a tracked object finds the node of that one.
  if (node && node.tracked === obj && !node.whole) {
    node.whole = true
    record(node, [WHOLE])
  }
  return obj
}
