const isObject = (x: unknown): x is object =>
  typeof x === 'object' && x !== null

type AnyFunction = (...args: any[]) => any

type Primitive = string | number | boolean | null | undefined | symbol | bigint

type SnapshotIgnore =
  | Date
  | Map<any, any>
  | Set<any>
  | WeakMap<any, any>
  | WeakSet<any>
  | Error
  | RegExp
  | AnyFunction
  | Primitive

/**
 * The type of a snapshot of `T`: readonly, deeply. Built-in objects such as a
 * `Map` or a `Date`, and functions, stay as they are, and a type that has
 * `$$valtioSnapshot` gives its own snapshot type, as `ref` and `proxyMap` do.
 */
export type Snapshot<T> = T extends { $$valtioSnapshot: infer S }
  ? S
  : T extends SnapshotIgnore
    ? T
    : T extends object
      ? { readonly [K in keyof T]: Snapshot<T[K]> }
      : T

/** A child's link to a parent that holds it under `key`, weak so that the
 * parent can be collected. */
type ParentLink = readonly [parent: WeakRef<ProxyState>, key: string | symbol]

/**
 * The state of one proxy. `createProxy` creates it, and each block that works
 * on a proxy gets it.
 */
type ProxyState = {
  readonly target: object
  readonly buildingBlocks: BuildingBlocks
  proxy: object
  version: number
  /** whether its children are linked to it, which `ensureVersion` does once */
  linked: boolean
  initializing: boolean
  /** the next proxy() call of its object initializes it again */
  initializeFailed: boolean
  readonly listeners: Set<() => void>
  readonly keyListeners: Map<string | symbol, Set<() => void>>
  readonly parentLinks: Set<ParentLink>
  readonly children: Map<
    string | symbol,
    readonly [ProxyState, ParentLink | undefined]
  >
  /** the number of parent links at which dead ones are dropped next */
  sweepAt: number
  /** what its children's links to it hold */
  weakRef?: WeakRef<ProxyState>
  /** the latest snapshot, reused while the version stays */
  snapshot?: readonly [version: number, snap: object]
}

type Subscription = { callback: () => void; active: boolean }

/**
 * The state that every proxy shares. It is frozen, and holds no functions.
 * The entries of its maps and sets, and the fields of `batch`, change.
 */
type GlobalState = Readonly<{
  /** keyed by proxy */
  proxyStates: WeakMap<object, ProxyState>
  /** keyed by the object that the proxy wraps */
  targetStates: WeakMap<object, ProxyState>
  /** the objects marked with `ref` */
  refSet: WeakSet<object>
  /** the last version given */
  versionHolder: [number]
  batch: {
    /** how many `batch` calls and writes are running */
    depth: number
    delivering: boolean
    pending: Set<Subscription>
  }
  /** the proxies that have listeners, held so that their children's weak
   * links to them stay alive */
  subscribedProxies: Set<object>
  /** the id that a snapshot of the object is branded with */
  objectIds: WeakMap<object, symbol>
  /** the key of a snapshot's brand */
  snapshotBrand: symbol
  /** the key that stands for the own keys, in `keyListeners` and the keys of
   * `notifyUpdate` */
  ownKeysKey: symbol
}>

/**
 * Each function gets the building blocks as its first argument, and calls
 * the others through it.
 */
type BuildingBlocks = Readonly<{
  createProxy: (buildingBlocks: BuildingBlocks, object: object) => object
  newProxy: (
    buildingBlocks: BuildingBlocks,
    target: object,
    handler: ProxyHandler<object>,
  ) => object
  initializeProxy: (
    buildingBlocks: BuildingBlocks,
    proxyState: ProxyState,
  ) => void
  handler: Readonly<ProxyHandler<object>>
  canProxy: (buildingBlocks: BuildingBlocks, value: unknown) => boolean
  objectIs: (buildingBlocks: BuildingBlocks, a: unknown, b: unknown) => boolean
  proxyChild: (
    buildingBlocks: BuildingBlocks,
    proxyState: ProxyState,
    value: unknown,
  ) => unknown
  addChild: (
    buildingBlocks: BuildingBlocks,
    proxyState: ProxyState,
    key: string | symbol,
    value: unknown,
  ) => void
  removeChild: (
    buildingBlocks: BuildingBlocks,
    proxyState: ProxyState,
    key: string | symbol,
  ) => void
  findRemovedIndices: (
    buildingBlocks: BuildingBlocks,
    proxyState: ProxyState,
    newLength: number,
  ) => readonly string[]
  notifyUpdate: (
    buildingBlocks: BuildingBlocks,
    proxyState: ProxyState,
    keys: readonly (string | symbol)[],
  ) => void
  pushVersion: (
    buildingBlocks: BuildingBlocks,
    proxyState: ProxyState,
    version: number,
  ) => void
  visit: (
    buildingBlocks: BuildingBlocks,
    proxyState: ProxyState,
    version: number,
  ) => Set<ParentLink> | undefined
  ensureVersion: (
    buildingBlocks: BuildingBlocks,
    proxyState: ProxyState,
  ) => number
  addListener: (
    buildingBlocks: BuildingBlocks,
    proxyState: ProxyState,
    listener: () => void,
    keys?: readonly (string | symbol)[],
  ) => () => void
  createSnapshot: (
    buildingBlocks: BuildingBlocks,
    proxyState: ProxyState,
    version: number,
  ) => object
}>

/**
 * Returns new building blocks, without changing those it gets. More blocks
 * may be added in later versions.
 */
type Enhancer = (
  buildingBlocks: BuildingBlocks,
  globalState: GlobalState,
) => BuildingBlocks

type ProxyOption = { unstable_enhancers?: readonly Enhancer[] }

export type {
  BuildingBlocks as Unstable_BuildingBlocks,
  Enhancer as Unstable_Enhancer,
  GlobalState as Unstable_GlobalState,
  ParentLink as Unstable_ParentLink,
  ProxyOption as Unstable_ProxyOption,
  ProxyState as Unstable_ProxyState,
}

const snapshotBrand: unique symbol = Symbol()

const OWN_KEYS: unique symbol = Symbol()

const globalState: GlobalState = Object.freeze({
  proxyStates: new WeakMap<object, ProxyState>(),
  targetStates: new WeakMap<object, ProxyState>(),
  refSet: new WeakSet<object>(),
  versionHolder: [1] as [number],
  batch: { depth: 0, delivering: false, pending: new Set<Subscription>() },
  subscribedProxies: new Set<object>(),
  objectIds: new WeakMap<object, symbol>(),
  snapshotBrand,
  ownKeysKey: OWN_KEYS,
})

const { proxyStates, targetStates, refSet, versionHolder, objectIds } =
  globalState
const batchState = globalState.batch

// A snapshot carries its object's id, not the object, so that it doesn't
// keep the object alive.
const getObjectId = (obj: object): symbol => {
  let id = objectIds.get(obj)
  if (!id) {
    objectIds.set(obj, (id = Symbol()))
  }
  return id
}

const getChildState = (value: unknown): ProxyState | undefined =>
  isObject(value) && !refSet.has(value) ? proxyStates.get(value) : undefined

const hasOwn = (obj: object, key: string | symbol): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key)

// In development, a getter of a snapshot that reads a proxy, which it can
// reach only through a closure, warns once, since the read isn't tracked.
let runningGetter: readonly [get: AnyFunction, key: string | symbol] | undefined
const warnedGetters = new WeakSet<AnyFunction>()
// One wrapper per getter and key, so that each snapshot gets the same
// function, which names the key in its warning.
const watchedGetters = new WeakMap<
  AnyFunction,
  Map<string | symbol, AnyFunction>
>()

// Leads a wrapper back to its getter, so that a wrapper that a copy of a
// snapshot put into state isn't wrapped again.
const unwatchedGetters = new WeakMap<AnyFunction, AnyFunction>()

const watchGetter = (
  wrapped: AnyFunction,
  key: string | symbol,
): AnyFunction => {
  const get = unwatchedGetters.get(wrapped) || wrapped
  let byKey = watchedGetters.get(get)
  if (!byKey) {
    watchedGetters.set(get, (byKey = new Map()))
  }
  let watched = byKey.get(key)
  if (!watched) {
    watched = function (this: unknown) {
      // A copy of a snapshot can put the wrapper into state.
      if (!isObject(this) || !hasOwn(this, snapshotBrand)) {
        return get.call(this)
      }
      const prev = runningGetter
      runningGetter = [get, key]
      try {
        const result = get.call(this)
        // A proxy that it returns would let the snapshot change the state.
        if (proxyStates.has(result)) {
          warnInGetter(true)
        }
        return result
      } finally {
        runningGetter = prev
      }
    }
    unwatchedGetters.set(watched, get)
    byKey.set(key, watched)
  }
  return watched
}

const warnInGetter = (returned?: boolean) => {
  if (runningGetter && !warnedGetters.has(runningGetter[0])) {
    warnedGetters.add(runningGetter[0])
    console.warn(
      `The getter ${String(runningGetter[1])} ${returned ? "returned a proxy while it ran on a snapshot, so the snapshot can change the state through it, and reads of it aren't tracked" : "read a proxy while it ran on a snapshot, so the read isn't tracked"}. Read the state through \`this\`, not through a closure or an object marked with \`ref\`.`,
    )
  }
}

const deliver = (): unknown[] => {
  const errors: unknown[] = []
  batchState.delivering = true
  try {
    // Writes made by callbacks go to the next round, so that every
    // subscription runs for a write before any runs for a later one.
    while (batchState.pending.size) {
      const round = batchState.pending
      batchState.pending = new Set()
      round.forEach((subscription) => {
        if (subscription.active) {
          // Called as a plain function, so `this` isn't the subscription.
          const { callback } = subscription
          try {
            callback()
          } catch (error) {
            errors.push(error)
          }
        }
      })
    }
  } finally {
    batchState.delivering = false
  }
  return errors
}

const noErrors: readonly unknown[] = []

const deliverIfOutermost = (): readonly unknown[] =>
  batchState.depth || batchState.delivering || !batchState.pending.size
    ? noErrors
    : deliver()

// A write outside batch() never throws because of a subscriber,
// so that multi-step writes such as array methods always complete.
const reportErrors = (errors: readonly unknown[]) => {
  errors.forEach((error) =>
    queueMicrotask(() => {
      throw error
    }),
  )
}

// A write is delivered as a batch of one, so that every subscription that it
// notifies, also through a key listener's write, is queued before any runs.
const withDelivery = (buildingBlocks: BuildingBlocks): BuildingBlocks => {
  const { notifyUpdate } = buildingBlocks
  return Object.freeze({
    ...buildingBlocks,
    notifyUpdate: (blocks, proxyState, keys) => {
      ++batchState.depth
      try {
        notifyUpdate(blocks, proxyState, keys)
      } finally {
        --batchState.depth
        // also when a block throws, so that an unrelated write doesn't
        // deliver what this one queued
        reportErrors(deliverIfOutermost())
      }
    },
  } satisfies BuildingBlocks)
}

const snapshotError = () =>
  new Error(
    'Cannot assign a Valtio snapshot into a proxy. Copy it with deepClone(), merge it with applyChanges(), or wrap it with ref() to store it as is.',
  )

const createProxyDefault: BuildingBlocks['createProxy'] = (
  buildingBlocks,
  object,
) => {
  if (hasOwn(object, snapshotBrand)) {
    throw snapshotError()
  }
  const proxyState: ProxyState = {
    target: object,
    buildingBlocks,
    proxy: object, // set below, once the Proxy is made
    version: versionHolder[0],
    linked: false,
    initializing: true,
    initializeFailed: false,
    listeners: new Set(),
    keyListeners: new Map(),
    parentLinks: new Set(),
    children: new Map(),
    sweepAt: 8,
  }
  const proxyObject = buildingBlocks.newProxy(
    buildingBlocks,
    object,
    buildingBlocks.handler,
  )
  proxyState.proxy = proxyObject
  // before initializing, since the traps find the state from the object
  targetStates.set(object, proxyState)
  proxyStates.set(proxyObject, proxyState)
  buildingBlocks.initializeProxy(buildingBlocks, proxyState)
  return proxyObject
}

const newProxyDefault: BuildingBlocks['newProxy'] = (_, target, handler) =>
  new Proxy(target, handler)

const initializeProxyDefault: BuildingBlocks['initializeProxy'] = (
  _,
  proxyState,
) => {
  // Cleared first, so that a retry that meets a cycle of failed proxies
  // doesn't retry them again without end.
  proxyState.initializeFailed = false
  const { target, proxy: proxyObject } = proxyState
  try {
    Reflect.ownKeys(target).forEach((key) => {
      const desc = Reflect.getOwnPropertyDescriptor(target, key)
      if (desc && 'value' in desc && desc.writable) {
        // The result is ignored, so that an object that is itself a Proxy
        // and refuses a write doesn't make proxy() throw.
        Reflect.set(proxyObject, key, Reflect.get(target, key))
      }
    })
  } catch (error) {
    proxyState.initializeFailed = true
    throw error
  }
  proxyState.initializing = false
}

const canProxyDefault: BuildingBlocks['canProxy'] = (_, x) =>
  isObject(x) &&
  !refSet.has(x) &&
  (Array.isArray(x) || !(Symbol.iterator in x)) &&
  !(x instanceof WeakMap) &&
  !(x instanceof WeakSet) &&
  !(x instanceof Error) &&
  !(x instanceof Number) &&
  !(x instanceof Date) &&
  !(x instanceof String) &&
  !(x instanceof RegExp) &&
  !(x instanceof ArrayBuffer) &&
  !(x instanceof Promise)

const objectIsDefault: BuildingBlocks['objectIs'] = (_, a, b) => Object.is(a, b)

const initializeIfFailed = (proxyState: ProxyState) => {
  if (proxyState.initializeFailed) {
    const { buildingBlocks } = proxyState
    buildingBlocks.initializeProxy(buildingBlocks, proxyState)
  }
}

const proxyChildDefault: BuildingBlocks['proxyChild'] = (
  buildingBlocks,
  _,
  value,
) => {
  if (
    !isObject(value) ||
    proxyStates.has(value) ||
    !buildingBlocks.canProxy(buildingBlocks, value)
  ) {
    return value
  }
  const found = targetStates.get(value)
  if (found) {
    initializeIfFailed(found)
    return found.proxy
  }
  return buildingBlocks.createProxy(buildingBlocks, value)
}

// The child's subtree is linked too, so that every write in it reaches the
// parent.
const linkChild = (
  proxyState: ProxyState,
  key: string | symbol,
  childState: ProxyState,
): ParentLink => {
  proxyState.weakRef ||= new WeakRef(proxyState)
  const link: ParentLink = [proxyState.weakRef, key]
  childState.parentLinks.add(link)
  const { buildingBlocks } = childState
  buildingBlocks.ensureVersion(buildingBlocks, childState)
  return link
}

const addChildDefault: BuildingBlocks['addChild'] = (
  _,
  proxyState,
  key,
  value,
) => {
  const childState = getChildState(value)
  if (childState) {
    if (process.env.NODE_ENV !== 'production' && proxyState.children.has(key)) {
      throw new Error('child already exists')
    }
    proxyState.children.set(key, [
      childState,
      proxyState.linked ? linkChild(proxyState, key, childState) : undefined,
    ])
  }
}

const removeChildDefault: BuildingBlocks['removeChild'] = (
  _,
  proxyState,
  key,
) => {
  const entry = proxyState.children.get(key)
  if (entry) {
    proxyState.children.delete(key)
    if (entry[1]) {
      entry[0].parentLinks.delete(entry[1])
    }
  }
}

// Without children or key listeners, nothing needs the indices.
const findRemovedIndicesDefault: BuildingBlocks['findRemovedIndices'] = (
  _,
  proxyState,
  newLength,
) => {
  const indices: string[] = []
  if (proxyState.children.size || proxyState.keyListeners.size) {
    const target = proxyState.target as unknown[]
    for (let i = newLength; i < target.length; i++) {
      if (hasOwn(target, String(i))) {
        indices.push(String(i))
      }
    }
  }
  return indices
}

const notifyUpdateDefault: BuildingBlocks['notifyUpdate'] = (
  buildingBlocks,
  proxyState,
  keys,
) => {
  keys.forEach((key) =>
    proxyState.keyListeners.get(key)?.forEach((listener) => listener()),
  )
  buildingBlocks.pushVersion(buildingBlocks, proxyState, ++versionHolder[0])
}

// Nearest ancestor first, through a queue, so that a deep tree doesn't grow
// the call stack.
const pushVersionDefault: BuildingBlocks['pushVersion'] = (
  _,
  proxyState,
  version,
) => {
  const queue = [proxyState]
  for (const state of queue) {
    const { buildingBlocks } = state
    buildingBlocks
      .visit(buildingBlocks, state, version)
      ?.forEach((link, _, parentLinks) => {
        const parent = link[0].deref()
        if (!parent) {
          parentLinks.delete(link)
          return
        }
        queue.push(parent)
      })
  }
}

// Moves a proxy's version only forward, so that a walk that resumes after a
// write made during it doesn't give an older version back.
const visitDefault: BuildingBlocks['visit'] = (_, proxyState, version) => {
  if (version <= proxyState.version) {
    return undefined
  }
  proxyState.version = version
  proxyState.listeners.forEach((listener) => listener())
  return proxyState.parentLinks
}

// Links the subtree the first time, so that its writes push their versions
// here.
const ensureVersionDefault: BuildingBlocks['ensureVersion'] = (
  _,
  proxyState,
) => {
  if (!proxyState.linked) {
    proxyState.linked = true
    proxyState.children.forEach(([childState], key) => {
      proxyState.children.set(key, [
        childState,
        linkChild(proxyState, key, childState),
      ])
    })
  }
  // A parent calls this when it links to the proxy, so dead links are dropped
  // here each time they double, which bounds them without writes.
  const { parentLinks } = proxyState
  if (parentLinks.size >= proxyState.sweepAt) {
    parentLinks.forEach((link) => {
      if (!link[0].deref()) {
        parentLinks.delete(link)
      }
    })
    proxyState.sweepAt = parentLinks.size * 2 + 8
  }
  return proxyState.version
}

// Without keys, the listener hears every write in the subtree; with keys,
// only direct writes to them.
const addListenerDefault: BuildingBlocks['addListener'] = (
  buildingBlocks,
  proxyState,
  listener,
  keys,
) => {
  const { listeners, keyListeners, proxy: proxyObject } = proxyState
  if (keys) {
    keys.forEach((key) => {
      let keyListenerSet = keyListeners.get(key)
      if (!keyListenerSet) {
        keyListeners.set(key, (keyListenerSet = new Set()))
      }
      keyListenerSet.add(listener)
    })
  } else {
    buildingBlocks.ensureVersion(buildingBlocks, proxyState)
    listeners.add(listener)
  }
  globalState.subscribedProxies.add(proxyObject)
  return () => {
    if (keys) {
      keys.forEach((key) => {
        const keyListenerSet = keyListeners.get(key)
        keyListenerSet?.delete(listener)
        if (!keyListenerSet?.size) {
          keyListeners.delete(key)
        }
      })
    } else {
      listeners.delete(listener)
    }
    if (!listeners.size && !keyListeners.size) {
      globalState.subscribedProxies.delete(proxyObject)
    }
  }
}

const createSnapshotDefault: BuildingBlocks['createSnapshot'] = (
  _,
  proxyState,
  version,
) => {
  const cache = proxyState.snapshot
  if (cache?.[0] === version) {
    return cache[1]
  }
  const { target } = proxyState
  const isArray = Array.isArray(target)
  const snap: any = isArray ? [] : Object.create(Object.getPrototypeOf(target))
  if (isArray) {
    // Holes at the end set no index, so the length is copied first.
    snap.length = target.length
  }
  // Its properties, apart from an array's length, are configurable, so that
  // a proxy over it, as useSnapshot makes, can return another object (#1220).
  Object.defineProperty(snap, snapshotBrand, {
    value: getObjectId(target),
    configurable: true,
  })
  // Stored before the children are read, so that cycles and shared
  // references resolve to it.
  proxyState.snapshot = [version, snap]
  for (const key of Reflect.ownKeys(target)) {
    // The state can hold another snapshot's brand, copied with its keys.
    if (key === snapshotBrand || (isArray && key === 'length')) {
      continue
    }
    const own = Reflect.getOwnPropertyDescriptor(
      target,
      key,
    ) as PropertyDescriptor
    const enumerable = own.enumerable as boolean
    if ('value' in own) {
      // The child linked at the write, so that the snapshot follows what is
      // tracked, also a proxy marked with ref() after it was stored.
      const entry = proxyState.children.get(key)
      const childState =
        entry && entry[0].proxy === own.value
          ? entry[0]
          : getChildState(own.value)
      const childBlocks = childState?.buildingBlocks
      Object.defineProperty(snap, key, {
        value: childState
          ? childBlocks!.createSnapshot(
              childBlocks!,
              childState,
              childBlocks!.ensureVersion(childBlocks!, childState),
            )
          : own.value,
        enumerable,
        configurable: true,
      })
    } else {
      // A getter is copied, so that it runs with the snapshot as `this`. A
      // setter is left out, so a key with only a setter has neither.
      Object.defineProperty(snap, key, {
        get:
          own.get &&
          (process.env.NODE_ENV !== 'production'
            ? watchGetter(own.get, key)
            : own.get),
        enumerable,
        configurable: true,
      } as PropertyDescriptor)
    }
  }
  return snap
}

// Whether a set trap that returns true breaks a Proxy invariant of a
// non-configurable key.
const refusesSet = (
  target: object,
  key: string | symbol,
  value: unknown,
): boolean => {
  const desc = Reflect.getOwnPropertyDescriptor(target, key)
  return (
    !!desc &&
    !desc.configurable &&
    ('value' in desc
      ? !desc.writable && !Object.is(desc.value, value)
      : !desc.set)
  )
}

const heldChanged = (
  prev: PropertyDescriptor | undefined,
  next: PropertyDescriptor | undefined,
): boolean => {
  if (!prev || !next) {
    return prev !== next
  }
  if ('value' in prev !== 'value' in next) {
    return true
  }
  if ('value' in prev) {
    return !Object.is(prev.value, next.value)
  }
  return prev.get !== next.get || prev.set !== next.set
}

const setTrap = (
  target: object,
  key: string | symbol,
  value: unknown,
  receiver: object,
): boolean => {
  const proxyState = targetStates.get(target) as ProxyState
  const { buildingBlocks } = proxyState
  // Writing the value that is there is skipped, and returns what the Proxy
  // invariants allow.
  const hasPrev = !proxyState.initializing && Reflect.has(target, key)
  const prevValue = hasPrev ? Reflect.get(target, key, receiver) : undefined
  if (hasPrev && buildingBlocks.objectIs(buildingBlocks, prevValue, value)) {
    return !refusesSet(target, key, value)
  }
  const prevDesc = Reflect.getOwnPropertyDescriptor(target, key)
  const isArray = Array.isArray(target)
  const prevLength = isArray ? (target as unknown[]).length : 0
  // A shorter length removes indices without this trap, so they are listed
  // before the write.
  const removedIndices =
    isArray &&
    key === 'length' &&
    (value as number) >= 0 &&
    (value as number) < prevLength
      ? buildingBlocks.findRemovedIndices(
          buildingBlocks,
          proxyState,
          Number(value),
        )
      : []
  // Over another proxy, the inner one decides what to store. The current
  // child stays linked until the write, since proxyChild can throw.
  const stacked = proxyStates.has(target)
  const nextValue = stacked
    ? value
    : buildingBlocks.proxyChild(buildingBlocks, proxyState, value)
  // Writing the object of the proxy that is there is skipped too.
  if (
    hasPrev &&
    nextValue !== value &&
    buildingBlocks.objectIs(buildingBlocks, prevValue, nextValue)
  ) {
    return !refusesSet(target, key, value)
  }
  let result = false
  // A write can throw after changing an object that is itself a Proxy, so
  // the bookkeeping runs then too, before the write's error is rethrown.
  let failure: [unknown] | undefined
  try {
    result = Reflect.set(target, key, nextValue, receiver)
  } catch (e) {
    failure = [e]
  }
  try {
    const nextDesc = Reflect.getOwnPropertyDescriptor(target, key)
    // A failed write can change the key, as a shorter length can. Over another
    // proxy, a skipped write returns true, so the values are compared.
    const held =
      (result &&
        (!stacked ||
          proxyState.initializing ||
          !nextDesc ||
          !('value' in nextDesc) ||
          !(prevDesc && 'value' in prevDesc) ||
          !buildingBlocks.objectIs(
            buildingBlocks,
            prevDesc.value,
            nextDesc.value,
          ))) ||
      heldChanged(prevDesc, nextDesc)
    // for a setter: the value written, or over another proxy, what that proxy
    // linked
    const written = stacked
      ? proxyStates.get(target)!.children.get(key)?.[0].proxy
      : nextValue
    // A failed write that changed nothing the key holds, such as only its
    // enumerability, keeps the link, except while initializing.
    if (held || proxyState.initializing) {
      buildingBlocks.removeChild(buildingBlocks, proxyState, key)
      buildingBlocks.addChild(
        buildingBlocks,
        proxyState,
        key,
        nextDesc
          ? 'value' in nextDesc
            ? nextDesc.value
            : result
              ? written
              : undefined
          : // a setter that the object inherits, not a key that the write removed
            result && Reflect.has(target, key)
            ? written
            : undefined,
      )
    }
    const keys: (string | symbol)[] = []
    if (
      held ||
      (prevDesc && nextDesc && prevDesc.enumerable !== nextDesc.enumerable)
    ) {
      keys.push(key)
    }
    // Adding or removing a key, or changing its enumerability, changes what
    // Object.keys lists.
    if (
      !prevDesc !== !nextDesc ||
      (prevDesc && prevDesc.enumerable !== nextDesc!.enumerable)
    ) {
      keys.push(OWN_KEYS)
    }
    // An index added past the end lengthens an array without a write to
    // `length`.
    if (
      isArray &&
      key !== 'length' &&
      !prevDesc &&
      nextDesc &&
      (target as unknown[]).length !== prevLength
    ) {
      keys.push('length')
    }
    let removed = false
    removedIndices.forEach((index) => {
      if (!hasOwn(target, index)) {
        buildingBlocks.removeChild(buildingBlocks, proxyState, index)
        keys.push(index)
        removed = true
      }
    })
    if (removed && !keys.includes(OWN_KEYS)) {
      keys.push(OWN_KEYS)
    }
    if (keys.length) {
      buildingBlocks.notifyUpdate(buildingBlocks, proxyState, keys)
    }
  } catch (e) {
    if (!failure) {
      throw e
    }
  }
  if (failure) {
    throw failure[0]
  }
  return result
}

const deletePropertyTrap = (target: object, key: string | symbol): boolean => {
  const proxyState = targetStates.get(target) as ProxyState
  const { buildingBlocks } = proxyState
  const prevDesc = Reflect.getOwnPropertyDescriptor(target, key)
  const isArray = Array.isArray(target)
  const prevLength = isArray ? (target as unknown[]).length : 0
  let deleted = false
  // What changed is read after the delete, since an object that is itself a
  // Proxy can delete and return false, throw after deleting, or change the key.
  let failure: [unknown] | undefined
  try {
    deleted = Reflect.deleteProperty(target, key)
  } catch (e) {
    failure = [e]
  }
  try {
    // also for a key that wasn't there, which such an object can add
    const nextDesc = Reflect.getOwnPropertyDescriptor(target, key)
    const held = heldChanged(prevDesc, nextDesc)
    const ownKeysChanged =
      !prevDesc !== !nextDesc ||
      (!!prevDesc && prevDesc.enumerable !== nextDesc!.enumerable)
    // A change of enumerability alone keeps the child.
    if (held) {
      buildingBlocks.removeChild(buildingBlocks, proxyState, key)
      if (nextDesc && 'value' in nextDesc) {
        buildingBlocks.addChild(buildingBlocks, proxyState, key, nextDesc.value)
      }
    }
    const keys: (string | symbol)[] = held || ownKeysChanged ? [key] : []
    if (ownKeysChanged) {
      keys.push(OWN_KEYS)
    }
    // An object that is itself a Proxy can change the length, as by adding
    // an index past the end.
    if (
      isArray &&
      key !== 'length' &&
      (target as unknown[]).length !== prevLength
    ) {
      keys.push('length')
    }
    if (keys.length) {
      buildingBlocks.notifyUpdate(buildingBlocks, proxyState, keys)
    }
  } catch (e) {
    if (!failure) {
      throw e
    }
  }
  if (failure) {
    throw failure[0]
  }
  return deleted
}

const handlerDefault: Readonly<ProxyHandler<object>> = Object.freeze({
  ...(process.env.NODE_ENV !== 'production' && {
    get(target: object, key: string | symbol, receiver: object) {
      warnInGetter()
      return Reflect.get(target, key, receiver)
    },
    // Assigning `__proto__` comes here too.
    setPrototypeOf(target: object, prototype: object | null) {
      console.warn(
        'Changing the prototype of a proxy is not supported. A component or a subscriber of keys does not see it. Assign a new object instead.',
      )
      return Reflect.setPrototypeOf(target, prototype)
    },
  }),
  deleteProperty: deletePropertyTrap,
  set: setTrap,
})

// What an enhancer gets: the defaults without withDelivery.
const defaultBuildingBlocks: BuildingBlocks = Object.freeze({
  createProxy: createProxyDefault,
  newProxy: newProxyDefault,
  initializeProxy: initializeProxyDefault,
  handler: handlerDefault,
  canProxy: canProxyDefault,
  objectIs: objectIsDefault,
  proxyChild: proxyChildDefault,
  addChild: addChildDefault,
  removeChild: removeChildDefault,
  findRemovedIndices: findRemovedIndicesDefault,
  notifyUpdate: notifyUpdateDefault,
  pushVersion: pushVersionDefault,
  visit: visitDefault,
  ensureVersion: ensureVersionDefault,
  addListener: addListenerDefault,
  createSnapshot: createSnapshotDefault,
})

const defaultFinalBuildingBlocks = withDelivery(defaultBuildingBlocks)

// [a, b] is a(b(blocks)), as in Redux's compose.
const composeBuildingBlocks = (
  enhancers: readonly Enhancer[],
): BuildingBlocks =>
  withDelivery(
    enhancers.reduceRight(
      (buildingBlocks, enhancer) => enhancer(buildingBlocks, globalState),
      defaultBuildingBlocks,
    ),
  )

const proxyWithBuildingBlocks = <T extends object>(
  baseObject: T,
  getBuildingBlocks: () => BuildingBlocks,
): T => {
  if (!isObject(baseObject)) {
    throw new Error('object required')
  }
  if (typeof WeakRef === 'undefined') {
    throw new Error(
      'Valtio requires WeakRef. On React Native, use the New Architecture.',
    )
  }
  const found = targetStates.get(baseObject)
  if (found) {
    initializeIfFailed(found)
    return found.proxy as T
  }
  const buildingBlocks = getBuildingBlocks()
  return buildingBlocks.createProxy(buildingBlocks, baseObject) as T
}

const getDefaultBuildingBlocks = () => defaultFinalBuildingBlocks

// Called only for an object that has no proxy, so that otherwise the
// enhancers don't run.
const buildingBlocksFor = (options?: ProxyOption): (() => BuildingBlocks) => {
  const enhancers = options?.unstable_enhancers
  return enhancers?.length
    ? () => composeBuildingBlocks(enhancers)
    : getDefaultBuildingBlocks
}

/**
 * Creates a proxy of `baseObject` that tracks its writes, for `snapshot`,
 * `subscribe` and `useSnapshot`.
 *
 * The plain objects and arrays in it, and those written into it later, get
 * proxies too. An object marked with `ref`, and a built-in object such as a
 * `Map`, a `Date` or a `Promise`, is stored as it is. Storing a snapshot of
 * an object or an array throws. An object keeps the proxy of its first
 * creation.
 *
 * `options.unstable_enhancers` is an unstable API: enhancers that customize
 * the proxies that this call creates, and those of the plain objects written
 * into them later. The first entry runs first. It is ignored for an object
 * that has a proxy.
 *
 * @example
 * const state = proxy({ count: 0, user: { name: 'Ann' } })
 * state.count++
 * state.user.name = 'Bob'
 */
export function proxy<T extends object>(
  baseObject: T = {} as T,
  options?: ProxyOption,
): T {
  return proxyWithBuildingBlocks(baseObject, buildingBlocksFor(options))
}

/**
 * Returns whether `x` is a proxy that `proxy` created, also when it is marked
 * with `ref`. A snapshot isn't one.
 */
export function isProxyObject(x: unknown): boolean {
  return proxyStates.has(x as object)
}

/**
 * Calls `callback` after each write to a proxy, and returns a function that
 * unsubscribes.
 *
 * Without options, it runs for every write in the proxy's subtree. With
 * options, it runs only for what they list:
 * - `keys`: a set or delete of one of these keys on the proxy itself,
 *   including an array's `length` changed by writing an index, and the
 *   indices deleted by a shorter `length`
 * - `ownKeys`: a key added to or removed from the proxy
 *
 * The callback runs synchronously, before the write returns. Use `batch` to
 * group several writes into one call. A write made inside a callback returns
 * first, and is delivered after the current callbacks, together with the
 * other writes made during them. An error thrown by the callback is rethrown
 * in a microtask, or from `batch` for a write inside it.
 *
 * @example
 * const unsubscribe = subscribe(state, () => console.log(state.count))
 */
export function subscribe<T extends object>(
  proxyObject: T,
  callback: () => void,
  options?: {
    keys?: readonly (string | symbol)[]
    ownKeys?: boolean
  },
): () => void {
  if (typeof options === 'boolean') {
    throw new Error(
      'notifyInSync has been removed. subscribe() is synchronous. Use batch() to group notifications.',
    )
  }
  const keys = options?.keys
  if (keys !== undefined && !Array.isArray(keys)) {
    throw new Error('keys must be an array')
  }
  const proxyState = proxyStates.get(proxyObject as object)
  if (process.env.NODE_ENV !== 'production' && !proxyState) {
    console.warn('Please use proxy object')
  }
  const { buildingBlocks } = proxyState as ProxyState
  const subscription: Subscription = { callback, active: true }
  const removeListener = buildingBlocks.addListener(
    buildingBlocks,
    proxyState as ProxyState,
    () => batchState.pending.add(subscription),
    options && [...(keys || []), ...(options.ownKeys ? [OWN_KEYS] : [])],
  )
  return () => {
    subscription.active = false
    removeListener()
  }
}

/**
 * Runs `fn`, and calls each subscription that its writes notify once, when
 * the outermost `batch` returns. Returns what `fn` returns.
 *
 * The writes are visible to reads and `snapshot` at once. Errors thrown by
 * the callbacks are thrown from `batch` as an `AggregateError`, together with
 * the error of `fn` if it threw.
 *
 * @example
 * batch(() => {
 *   state.count++
 *   state.total++
 * })
 */
export function batch<T>(fn: () => T): T {
  return runBatch(fn, true)
}

const runBatch = <T>(fn: () => T, throwErrors: boolean): T => {
  ++batchState.depth
  let result: T | undefined
  let error: unknown
  let threw = false
  try {
    result = fn()
  } catch (e) {
    error = e
    threw = true
  } finally {
    --batchState.depth
  }
  const errors = deliverIfOutermost()
  if (throwErrors && errors.length) {
    throw threw
      ? new AggregateError([error, ...errors], 'batch failed')
      : new AggregateError(errors, 'subscribe callback failed')
  }
  reportErrors(errors)
  if (threw) {
    throw error
  }
  return result as T
}

/**
 * Returns a snapshot of a proxy: a read-only copy of its current state,
 * deeply.
 *
 * While nothing in the proxy changes, it returns the same object, and a new
 * snapshot shares the snapshots of the parts that didn't change. Its getters
 * run with the snapshot as `this`.
 *
 * @example
 * const snap = snapshot(state)
 * snapshot(state) === snap // true until state changes
 */
export function snapshot<T extends object>(proxyObject: T): Snapshot<T> {
  const proxyState = proxyStates.get(proxyObject as object)
  if (process.env.NODE_ENV !== 'production' && !proxyState) {
    console.warn('Please use proxy object')
  }
  const { buildingBlocks } = proxyState as ProxyState
  return buildingBlocks.createSnapshot(
    buildingBlocks,
    proxyState as ProxyState,
    buildingBlocks.ensureVersion(buildingBlocks, proxyState as ProxyState),
  ) as Snapshot<T>
}

/**
 * Marks an object so that a proxy stores it as it is, without a proxy of its
 * own, and snapshots hold it as it is, uncopied. Returns the object.
 *
 * The mark is on the object, wherever it is stored, and applies where it is
 * stored after the call: a parent that stored a proxy before keeps it as a
 * child until that key is deleted or gets another value. To keep an object
 * out of one parent only, store it in a box, as in `ref({ current: obj })`.
 *
 * @example
 * const state = proxy({ element: ref(document.body) })
 */
export function ref<T extends object>(obj: T) {
  refSet.add(obj)
  return obj as T & { $$valtioSnapshot: T }
}

/**
 * Returns whether `x` is marked with `ref`.
 */
export function unstable_isRef(x: unknown): boolean {
  return refSet.has(x as object)
}

/**
 * Groups writes as `batch` does, but reports the errors that subscribers'
 * callbacks throw as a single write does: in a microtask, or from an outer
 * `batch`. Code whose writes act as one write, such as a method of
 * `proxyMap`, uses it, so that it throws only the error of `fn`.
 */
export function unstable_batchAsWrite<T>(fn: () => T): T {
  return runBatch(fn, false)
}

/**
 * Returns the id that an object shares with its proxy and its snapshots.
 *
 * A proxy, also one marked with `ref`, gives the id of its object, and a
 * snapshot not marked with `ref` the id of the object that it was taken
 * from. An object made by hand that holds a symbol under the brand is taken
 * as a snapshot. Any other object gives its own id, the same each time.
 */
export function unstable_getObjectId(x: object): symbol {
  const proxyState = proxyStates.get(x)
  if (proxyState) {
    return getObjectId(proxyState.target)
  }
  // An object that has a proxy can hold a brand copied from a snapshot.
  if (!refSet.has(x) && !targetStates.has(x) && hasOwn(x, snapshotBrand)) {
    const id = (x as { [snapshotBrand]: unknown })[snapshotBrand]
    if (typeof id === 'symbol') {
      return id
    }
  }
  return getObjectId(x)
}

/**
 * The key of a snapshot's brand.
 *
 * Each snapshot has it as an own key that isn't enumerable, and its value is
 * the id of the object that the snapshot was taken from, which
 * `unstable_getObjectId` gives for a snapshot not marked with `ref`. Copying
 * a snapshot's own enumerable keys, such as with a spread, leaves it out.
 */
export const unstable_snapshotBrand: typeof snapshotBrand = snapshotBrand
