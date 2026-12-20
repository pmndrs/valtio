import {
  useDebugValue,
  useEffect,
  useLayoutEffect,
  useReducer,
  useState,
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

// What a read saw, as an entry in the log of the node it was made on.
const VALUE = 0 // a key's own value, the proxy it stands for, GETTER or NONE
const IN = 1 // whether a key is in the node
const OWN = 2 // whether a key is an own key of the node
const KEYS = 3 // the list of own keys
const WHOLE = 4 // the whole node, whose snapshot must stay the same

type Entry =
  | readonly [kind: typeof VALUE | typeof IN | typeof OWN, key: Key]
  | readonly [kind: typeof KEYS | typeof WHOLE]

// A snapshot and its proxy. Its reads last as long as the snapshot.
type Node = {
  snap: object
  proxy: object
  tracked: object
  values: Map<Key, unknown>
  inResults: Map<Key, boolean>
  // whether each own key read is enumerable, undefined if it isn't there
  ownResults: Map<Key, boolean | undefined>
  ownKeys?: Key[]
  whole?: boolean
  children: Map<Key, Node>
  hasParent?: boolean
  log: Entry[]
  installedAt: number
  installedLength: number
}

// What a render gets from useSyncExternalStore: the root of its snapshot.
type Rendered = { root: Node }

type ProxySubscriptions = {
  keySubscriptions: Map<Key, () => void>
  presence: [Node, Entry][] // the reads of whether keys are there
  whole: boolean
  unsubscribePresence?: (() => void) | undefined
  unsubscribeWhole?: (() => void) | undefined
}

type Hook = {
  changed?: boolean // a read has changed since the latest render
  notify?: (() => void) | undefined
  rerender: () => void
  listener: () => void
  subscribe: (notify: () => void) => () => void // for useSyncExternalStore
  nodes: WeakMap<object, Node>
  rendered?: Rendered // of the latest render
  committed?: Node | undefined // of the latest commit
  installs: number
  installed: number // the installation that the subscriptions are of, or -1
  subscriptions: Map<object, ProxySubscriptions>
  dirty: Set<Node> // nodes that have entries that aren't installed
  queued?: boolean
}

const isObject = (x: unknown): x is object =>
  typeof x === 'object' && x !== null

// What an own getter is recorded as. It is never run to be compared.
const GETTER = Symbol()
// What a key that isn't an own key is recorded as.
const NONE = Symbol()

// Live state is read through descriptors, so that no getter of a proxy runs.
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
      // A redefined getter is a new function, as the current snapshot shows.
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
      // The state can hold another snapshot's brand, which prev leaves out.
      const next = Reflect.ownKeys(proxyObject).filter(
        (key) => key !== snapshotBrand,
      )
      return prev.length !== next.length || prev.some((k, i) => k !== next[i])
    }
    case WHOLE:
      return snapshot(proxyObject) !== node.snap
  }
}

const bump = (hook: Hook) => {
  hook.changed = true
  ;(hook.notify || hook.rerender)()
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
        // Only the proxy's current snapshot is tracked, and others are returned.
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
        node.ownKeys = Reflect.ownKeys(target).filter(
          (key) => key !== snapshotBrand,
        )
        record(hook, node, [KEYS])
      }
      return Reflect.ownKeys(target)
    },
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

// Subscribes to the reads under `from`, and returns whether a new one is stale.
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
    // A node that a commit only passes on is used whole. A microtask can't
    // tell, since a render still going on, or a later read, can read under it.
    if (prune && node.hasParent && !node.log.length) {
      node.whole = true
      node.log.push([WHOLE])
    }
    // Without prune, only the entries that aren't installed yet are added.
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
    ) || { keySubscriptions: new Map(), presence: [], whole: false }
    hook.subscriptions.set(proxyObject, proxySubscriptions)
    if (!prune) {
      // Without new presence reads, the list is kept as it is, not copied.
      need.presence = need.presence.length
        ? proxySubscriptions.presence.concat(need.presence)
        : proxySubscriptions.presence
      need.whole ||= proxySubscriptions.whole
    }
    // A subscription per key, so that a notification held by a batch isn't lost.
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
    if (
      !proxySubscriptions.presence.length !==
      !proxySubscriptions.unsubscribePresence
    ) {
      proxySubscriptions.unsubscribePresence?.()
      proxySubscriptions.unsubscribePresence = proxySubscriptions.presence
        .length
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
    if (need.whole !== proxySubscriptions.whole) {
      proxySubscriptions.unsubscribeWhole?.()
      proxySubscriptions.unsubscribeWhole = need.whole
        ? subscribe(proxyObject, hook.listener)
        : undefined
      proxySubscriptions.whole = need.whole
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

// Marks the hook as changed if a read that no commit installed is stale.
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
    // Only the entries that aren't installed yet are compared.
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
  hook.changed = visit(root) || [...hook.dirty].some(visit)
}

const createHook = (rerender: () => void): Hook => {
  const hook: Hook = {
    rerender,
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

// Each render takes the current snapshot, so that a key read for the first
// time has its current value, also in a render that no change caused.
const takeSnapshot = (hook: Hook, proxyObject: object): Rendered => {
  const root = getNode(hook, snapshot(proxyObject), proxyObject)
  // Tracking has to write during render, here and where a read is recorded.
  // React can repeat or discard a render, which these writes allow for.
  if (hook.changed || hook.rendered?.root !== root) {
    // A change that leaves the snapshot as it is also gets a new object, so
    // that React commits, which removes the subscriptions that aren't in use.
    hook.rendered = { root }
    hook.changed = false
  }
  // A reused node that no commit installs now has its reads subscribed anew.
  if (root.installedAt !== hook.installed) {
    markDirty(hook, root)
  }
  return hook.rendered!
}

// What React gets outside render once a read has changed. It only compares
// it, and the render that follows takes the current snapshot.
const CHANGED = {} as Rendered

// Outside render, React compares the result with what the render got.
const getRendered = (hook: Hook): Rendered => {
  checkPending(hook)
  return hook.changed ? CHANGED : hook.rendered!
}

const commit = (hook: Hook, root: Node) => {
  hook.committed = root
  if (install(hook, [root], true)) {
    bump(hook)
  }
}

const listPaths = (root: Node): Key[][] => {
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
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const [hook] = useState(() => createHook(rerender))
  // The body writes nothing to the hook, as React asks of a render.
  let inRender = true
  const { root } = useSyncExternalStore(
    hook.subscribe,
    () => (inRender ? takeSnapshot(hook, proxyObject) : getRendered(hook)),
    () => takeSnapshot(hook, proxyObject),
  )
  inRender = false
  useLayoutEffect(() => commit(hook, root))
  // Kept while Suspense hides it, so that a write can render it again.
  useEffect(() => {
    // Fast Refresh runs the cleanup after the layout effect has installed.
    if (hook.installed === -1) {
      commit(hook, hook.rendered!.root)
    }
    return () => uninstall(hook)
  }, [hook])
  if (process.env.NODE_ENV !== 'production') {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useDebugValue(root, listPaths)
  }
  return root.tracked as Snapshot<T>
}

/**
 * Makes a component re-render for any change of an object that it read from
 * `useSnapshot`, not only of the keys that it reads under it. Returns the
 * object.
 *
 * Use it where the component depends on the identity of the object, such as
 * when it passes the object to a memoized function.
 *
 * @example
 * const tracked = useSnapshot(state)
 * const total = useMemo(() => sum(trackKey(tracked.items)), [tracked.items])
 */
export function trackKey<T>(obj: T): T {
  const found = trackedNodes.get(obj as object)
  if (found) {
    recordWhole(...found)
  }
  return obj
}
