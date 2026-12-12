const isObject = (x: unknown): x is object =>
  typeof x === 'object' && x !== null

/** Function type for any kind of function */
type AnyFunction = (...args: any[]) => any

/** JavaScript primitive types */
type Primitive = string | number | boolean | null | undefined | symbol | bigint

/** Types that should not be proxied in snapshots */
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
 * Snapshot type that converts objects to readonly versions recursively
 */
export type Snapshot<T> = T extends { $$valtioSnapshot: infer S }
  ? S
  : T extends SnapshotIgnore
    ? T
    : T extends object
      ? { readonly [K in keyof T]: Snapshot<T[K]> }
      : T

// ------------------------------------------------
// types of the plugin system
// ------------------------------------------------

/** A link from a child to one parent, under one key. It is weak, so a parent
 * that is no longer used can be collected. */
type ParentLink = readonly [parent: WeakRef<ProxyState>, key: string | symbol]

/**
 * The state of one proxy, as data. `createProxy` creates it, and each block
 * that works on a proxy gets it.
 */
type ProxyState = {
  /** the object that the proxy wraps */
  readonly target: object
  /** the building blocks that the proxy was made with */
  readonly buildingBlocks: BuildingBlocks
  proxy: object
  version: number
  /** whether its children are linked, once something needed its version */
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
  /** the snapshot made last, with its version */
  snapshot?: readonly [version: number, snap: object]
}

type Subscription = { callback: () => void; active: boolean }

/**
 * The state that every proxy shares, whichever call made it. It isn't a
 * block, since it can't be replaced for some proxies only. It holds no
 * functions. It is frozen; the entries of its maps and sets, and the fields
 * of `batch`, still change.
 */
type GlobalState = Readonly<{
  /** by proxy: subscribe, snapshot and isProxyObject start here */
  proxyStates: WeakMap<object, ProxyState>
  /** by object: proxy() and the traps start here */
  targetStates: WeakMap<object, ProxyState>
  /** ref()'s marks */
  refSet: WeakSet<object>
  /** the version counter */
  versionHolder: [number]
  batch: {
    /** how many batch() calls and writes are running */
    depth: number
    /** whether subscriptions are being run */
    delivering: boolean
    /** the subscriptions to run */
    pending: Set<Subscription>
  }
  /** the proxies held while they have listeners */
  subscribedProxies: Set<object>
  /** the id that brands a snapshot of the object */
  objectIds: WeakMap<object, symbol>
  /** a constant: the key of a snapshot's brand */
  snapshotBrand: symbol
  /** a constant: the key under which own-keys listeners are kept */
  ownKeysKey: symbol
}>

/**
 * One key that a write changed, read from the object before and after the
 * write. It holds descriptors, not values, so that a change of an accessor
 * or of enumerability alone shows too. `notifyUpdate` gets one for each key
 * that it notifies, except `ownKeysKey`. Both descriptors are undefined for
 * a key that the object doesn't hold as its own, such as one written
 * through an inherited setter.
 */
type PropertyChange = Readonly<{
  /** the key, on the proxy that `notifyUpdate` gets */
  key: string | symbol
  /** its own descriptor before the write, or undefined if it had none */
  prev: PropertyDescriptor | undefined
  /** its own descriptor after the write, or undefined if it has none */
  next: PropertyDescriptor | undefined
}>

/**
 * The building blocks of a proxy. Each function gets them as its first
 * argument, and calls the others through it.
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
    changes: readonly PropertyChange[],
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
 * An enhancer gets the building blocks and the global state, and returns
 * new building blocks. More building blocks may be added later.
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
  PropertyChange as Unstable_PropertyChange,
}

// ------------------------------------------------
// global state
// ------------------------------------------------

// Every snapshot object has this as a non-enumerable own key. Its value is
// the id of the object that the snapshot was taken from.
const snapshotBrand: unique symbol = Symbol()

// The key that listeners for own keys being added or removed are under.
const OWN_KEYS: unique symbol = Symbol()

const globalState: GlobalState = Object.freeze({
  proxyStates: new WeakMap<object, ProxyState>(),
  targetStates: new WeakMap<object, ProxyState>(),
  refSet: new WeakSet<object>(),
  versionHolder: [1] as [number],
  batch: { depth: 0, delivering: false, pending: new Set<Subscription>() },
  // Children reach their parents only through WeakRef, so a proxy with
  // listeners is held here until they are removed. It keeps its state, which
  // the WeakRefs point to, alive.
  subscribedProxies: new Set<object>(),
  objectIds: new WeakMap<object, symbol>(),
  snapshotBrand,
  ownKeysKey: OWN_KEYS,
})

const { proxyStates, targetStates, refSet, versionHolder, objectIds } =
  globalState
const batchState = globalState.batch

// Gives an object an id that its snapshots carry, so that a snapshot can be
// matched with its state object without keeping a reference to it.
const getObjectId = (obj: object): symbol => {
  let id = objectIds.get(obj)
  if (!id) {
    objectIds.set(obj, (id = Symbol()))
  }
  return id
}

// The state of a proxy held as a value, unless the value is marked with ref().
const getChildState = (value: unknown): ProxyState | undefined =>
  isObject(value) && !refSet.has(value) ? proxyStates.get(value) : undefined

const hasOwn = (obj: object, key: string | symbol): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key)

// In development, a getter of a snapshot warns once if it reads a property
// of a proxy while it runs. It can reach a proxy only through a closure, and
// such a read isn't tracked. Other reads of a proxy don't warn.
let runningGetter: readonly [get: AnyFunction, key: string | symbol] | undefined
const warnedGetters = new WeakSet<AnyFunction>()
// A wrapper is kept per getter and key, so that a getter of a snapshot stays
// the same function, and the warning names the key that it runs under.
const watchedGetters = new WeakMap<
  AnyFunction,
  Map<string | symbol, AnyFunction>
>()

// The getter that a wrapper runs, so that a wrapper that a copy of a snapshot
// took into state isn't wrapped again.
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
      // A copy of a snapshot can take the getter into state.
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

// ------------------------------------------------
// notification delivery: Valtio's own, not a block
// ------------------------------------------------

const deliver = (): unknown[] => {
  const errors: unknown[] = []
  batchState.delivering = true
  try {
    // Writes made by callbacks are queued for the next round, and delivered
    // together, so no subscription runs for a write before every
    // subscription has run for the writes made before it.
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

// Valtio's own step around notifyUpdate, added once, outermost, after the
// enhancers are composed. Every write is delivered like a batch of one, so
// that the key listeners and the walk queue every subscription that the write
// notifies, and a write made by a key listener, before any callback runs.
// So notifyUpdate and pushVersion, default or replaced in full, only run key
// listeners and give versions.
const withDelivery = (buildingBlocks: BuildingBlocks): BuildingBlocks => {
  const { notifyUpdate } = buildingBlocks
  return Object.freeze({
    ...buildingBlocks,
    notifyUpdate: (blocks, proxyState, keys, changes) => {
      ++batchState.depth
      try {
        notifyUpdate(blocks, proxyState, keys, changes)
      } finally {
        --batchState.depth
        // Also when a block throws, so that the subscriptions that the write
        // queued aren't left for an unrelated write to deliver.
        reportErrors(deliverIfOutermost())
      }
    },
  } satisfies BuildingBlocks)
}

// ------------------------------------------------
// the default building blocks
// ------------------------------------------------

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
  // The writes that initialize the proxy go through the traps, which find
  // the state from the object.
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
    // A proxy that failed to initialize, as for a nested snapshot, is
    // initialized again the next time its object is proxied.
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

// Gives a proxy whose initialization failed another try.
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
  // A child gets the building blocks of its parent.
  return buildingBlocks.createProxy(buildingBlocks, value)
}

// Links a child to a parent, and the child's subtree, through the child's own
// building blocks. A helper, not a block: it reads only its arguments and the
// global state.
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

// A child proxy is linked to its parent only once something needs the
// parent's version.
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

// Lists the own indices that shortening an array to newLength can remove.
// Without children or key listeners, nothing needs them.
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

// Pushes a write's version to every ancestor linked when it starts, nearest
// first, each through its own building blocks, without growing the call
// stack.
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

// Links a proxy's subtree the first time something needs it. After that,
// every write in the subtree pushes its version here.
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
  // A parent calls this right after linking to this proxy. Dropping dead
  // links whenever their number has doubled since the last sweep bounds them
  // even if this proxy is never written.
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

// Without keys, the listener hears every write in the proxy's subtree.
// With keys, it hears only direct writes to them, and `ownKeysKey` stands for
// a key being added or removed.
const addListenerDefault: BuildingBlocks['addListener'] = (
  buildingBlocks,
  proxyState,
  listener,
  keys,
) => {
  const { listeners, keyListeners, proxy: proxyObject } = proxyState
  if (keys) {
    // A key listener doesn't need the subtree, so it links nothing.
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
  // Apart from an array's length, each property of a snapshot is
  // configurable, and each value isn't writable, so that a proxy over it,
  // such as the object that useSnapshot returns, can return another object
  // for a value. A snapshot isn't frozen either (#1220).
  Object.defineProperty(snap, snapshotBrand, {
    value: getObjectId(target),
    configurable: true,
  })
  // Stored before the children are read, so that cycles and shared
  // references resolve to it.
  proxyState.snapshot = [version, snap]
  for (const key of Reflect.ownKeys(target)) {
    // The brand is the snapshot's own, also when the state got another
    // snapshot's brand, such as by copying each key of that snapshot.
    if (key === snapshotBrand || (isArray && key === 'length')) {
      continue
    }
    const own = Reflect.getOwnPropertyDescriptor(
      target,
      key,
    ) as PropertyDescriptor
    const enumerable = own.enumerable as boolean
    if ('value' in own) {
      const childState = getChildState(own.value)
      // A nested proxy's snapshot comes from its own building blocks.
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
      // A getter is copied, not run, so that each read runs it with the
      // snapshot that it is read from as `this`. A setter is left out, and
      // a key with only a setter stays an accessor, without a getter.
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

// ------------------------------------------------
// the default handler
// ------------------------------------------------

// Whether the Proxy would throw for a set trap that returns true: the target
// has the key as non-configurable, and read-only with another value, or a
// getter without a setter.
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

// Whether what a key holds changed, from its descriptors before and after:
// its value, or its getter and setter.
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
  // Writing the value that is there changes nothing: true, as Valtio always
  // returned, unless the Proxy would throw for it.
  const hasPrev = !proxyState.initializing && Reflect.has(target, key)
  const prevValue = hasPrev ? Reflect.get(target, key, receiver) : undefined
  if (hasPrev && buildingBlocks.objectIs(buildingBlocks, prevValue, value)) {
    return !refusesSet(target, key, value)
  }
  const prevDesc = Reflect.getOwnPropertyDescriptor(target, key)
  const isArray = Array.isArray(target)
  const prevLength = isArray ? (target as unknown[]).length : 0
  const prevLengthDesc = isArray
    ? Reflect.getOwnPropertyDescriptor(target, 'length')
    : undefined

  // A shorter length removes indices without this trap, so they are listed
  // before the write. An invalid length throws in the write.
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
  const removedDescs = removedIndices.map((i) =>
    Reflect.getOwnPropertyDescriptor(target, i),
  )

  // A proxy whose object is itself a proxy forwards the value as it is: the
  // innermost proxy, which stores it, decides what to store and whether that
  // changes anything, and this one links what it stored. proxyChild can
  // throw, so the current child stays linked until the write.
  const stacked = proxyStates.has(target)
  const nextValue = stacked
    ? value
    : buildingBlocks.proxyChild(buildingBlocks, proxyState, value)
  // Writing the object whose proxy is there, which proxyChild gives back,
  // changes nothing either.
  if (
    hasPrev &&
    nextValue !== value &&
    buildingBlocks.objectIs(buildingBlocks, prevValue, nextValue)
  ) {
    return !refusesSet(target, key, value)
  }
  let result = false
  // A write can also throw after changing the object, such as one by an object
  // that is itself a Proxy, so the reconciliation runs then too, and the
  // write's error is the one thrown.
  let failure: [unknown] | undefined
  try {
    result = Reflect.set(target, key, nextValue, receiver)
  } catch (e) {
    failure = [e]
  }
  try {
    const nextDesc = Reflect.getOwnPropertyDescriptor(target, key)
    // A write can fail after changing the key, such as a shorter length that
    // stops at an index that can't be deleted. Through a proxy of a proxy, a
    // write that the inner proxy skipped also returns true, so for a value
    // the outer one compares it before and after with its objectIs.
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
    // For a setter, the value written, or, through a proxy of a proxy, what
    // the inner proxy linked: its proxy of the value.
    const written = stacked
      ? proxyStates.get(target)!.children.get(key)?.[0].proxy
      : nextValue
    // Links what the object holds under the key after the write, or, for a key
    // with a setter, the value written. A failed write that changed nothing it
    // holds, such as one that changed only its enumerability, keeps the link
    // there is, except while initializing, when there is none yet.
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
    const changes: PropertyChange[] = []
    if (
      held ||
      (prevDesc && nextDesc && prevDesc.enumerable !== nextDesc.enumerable)
    ) {
      keys.push(key)
      changes.push({ key, prev: prevDesc, next: nextDesc })
    }
    // A key added or removed, or one whose enumerability changed, such as by an
    // object that is itself a Proxy, changes what Object.keys lists.
    if (
      !prevDesc !== !nextDesc ||
      (prevDesc && prevDesc.enumerable !== nextDesc!.enumerable)
    ) {
      keys.push(OWN_KEYS)
    }
    // An index added past the end lengthens an array without this trap, too.
    // A write to `length` is notified above, also when it fails partway, and a
    // setter that sets the length goes through this trap itself.
    if (
      isArray &&
      key !== 'length' &&
      !prevDesc &&
      nextDesc &&
      (target as unknown[]).length !== prevLength
    ) {
      keys.push('length')
      changes.push({
        key: 'length',
        prev: prevLengthDesc,
        next: Reflect.getOwnPropertyDescriptor(target, 'length'),
      })
    }
    let removed = false
    removedIndices.forEach((index, i) => {
      if (!hasOwn(target, index)) {
        buildingBlocks.removeChild(buildingBlocks, proxyState, index)
        keys.push(index)
        changes.push({ key: index, prev: removedDescs[i], next: undefined })
        removed = true
      }
    })
    if (removed && !keys.includes(OWN_KEYS)) {
      keys.push(OWN_KEYS)
    }
    if (keys.length) {
      buildingBlocks.notifyUpdate(buildingBlocks, proxyState, keys, changes)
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
  const prevLengthDesc = isArray
    ? Reflect.getOwnPropertyDescriptor(target, 'length')
    : undefined
  let deleted = false
  // The child is unlinked only after the key is gone, so a key that can't be
  // deleted keeps it linked. What changed is read, not taken from the result,
  // since an object that is itself a Proxy can delete the key and return
  // false, throw after deleting it, or change it instead. The delete's error
  // is the one thrown.
  let failure: [unknown] | undefined
  try {
    deleted = Reflect.deleteProperty(target, key)
  } catch (e) {
    failure = [e]
  }
  try {
    // Read also for a key that wasn't there, which such an object can add.
    const nextDesc = Reflect.getOwnPropertyDescriptor(target, key)
    const held = heldChanged(prevDesc, nextDesc)
    const ownKeysChanged =
      !prevDesc !== !nextDesc ||
      (!!prevDesc && prevDesc.enumerable !== nextDesc!.enumerable)
    // A change of enumerability alone keeps the child, as in set.
    if (held) {
      buildingBlocks.removeChild(buildingBlocks, proxyState, key)
      if (nextDesc && 'value' in nextDesc) {
        buildingBlocks.addChild(buildingBlocks, proxyState, key, nextDesc.value)
      }
    }
    const keys: (string | symbol)[] = held || ownKeysChanged ? [key] : []
    const changes: PropertyChange[] =
      held || ownKeysChanged ? [{ key, prev: prevDesc, next: nextDesc }] : []

    if (ownKeysChanged) {
      keys.push(OWN_KEYS)
    }
    // such as an index that the object adds past the end; a change of
    // `length` itself is notified above
    if (
      isArray &&
      key !== 'length' &&
      (target as unknown[]).length !== prevLength
    ) {
      keys.push('length')
      changes.push({
        key: 'length',
        prev: prevLengthDesc,
        next: Reflect.getOwnPropertyDescriptor(target, 'length'),
      })
    }
    if (keys.length) {
      buildingBlocks.notifyUpdate(buildingBlocks, proxyState, keys, changes)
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
    // Assigning __proto__ comes here too. Keys don't hear the change, so a
    // component that read an inherited value doesn't see it.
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

// What an enhancer gets: Valtio's default blocks, without its own step.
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

// What a proxy made without the option runs: the defaults with Valtio's step.
const defaultFinalBuildingBlocks = withDelivery(defaultBuildingBlocks)

// Applies [a, b] as a(b(blocks)), so the first entry runs first, as Redux's
// compose does.
const composeBuildingBlocks = (
  enhancers: readonly Enhancer[],
): BuildingBlocks =>
  withDelivery(
    enhancers.reduceRight(
      (buildingBlocks, enhancer) => enhancer(buildingBlocks, globalState),
      defaultBuildingBlocks,
    ),
  )

// ------------------------------------------------
// public API
// ------------------------------------------------

// Returns the proxy of an object, made with building blocks already composed
// if it has none. An object keeps the proxy of its first creation.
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

// What proxy() calls for its option, when the object has no proxy yet.
const buildingBlocksFor = (options?: ProxyOption): (() => BuildingBlocks) => {
  const enhancers = options?.unstable_enhancers
  return enhancers?.length
    ? () => composeBuildingBlocks(enhancers)
    : getDefaultBuildingBlocks
}

/**
 * Creates a reactive proxy object that can be tracked for changes
 *
 * `options.unstable_enhancers` is an unstable API: an array of enhancers,
 * each of which gets the building blocks and returns new ones. The first
 * entry runs first. The proxies created for the objects in it, and for the
 * plain objects assigned into it later, get the same building blocks. An
 * object that already has a proxy keeps it, and the option is ignored.
 */
export function proxy<T extends object>(
  baseObject: T = {} as T,
  options?: ProxyOption,
): T {
  return proxyWithBuildingBlocks(baseObject, buildingBlocksFor(options))
}

/**
 * Checks whether a value is a proxy object created by `proxy`
 *
 * Snapshots, plain objects and objects marked with `ref` are not proxy
 * objects. A proxy marked with `ref` is still a proxy object.
 */
export function isProxyObject(x: unknown): boolean {
  return proxyStates.has(x as object)
}

/**
 * Subscribes to changes in a proxy object
 *
 * Without options, the callback runs for every write in the proxy's subtree.
 * With options, it runs only for what they list:
 * - `keys`: a set or delete of one of these keys on the proxy itself,
 *   including an array's `length` changed by writing an index, and the
 *   indices deleted by a shorter `length`
 * - `ownKeys`: a key added to or removed from the proxy
 *
 * The callback runs synchronously after each write, before the write
 * returns. Use `batch` to group several writes into one notification.
 * A write made inside a callback is the exception: it returns first, and
 * is delivered after the current callbacks, together with the other writes
 * made during them.
 * An error thrown by the callback is rethrown in a microtask, unless the
 * write is inside `batch`, which throws it.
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
 * Groups writes so that subscribers are notified once
 *
 * Callbacks are deferred until the outermost `batch` returns. Each
 * subscription then runs once.
 * Writes are visible to reads and `snapshot` immediately.
 * Errors thrown by callbacks are thrown from `batch` as an `AggregateError`.
 */
export function batch<T>(fn: () => T): T {
  return runBatch(fn, true)
}

// For utils such as proxyMap: groups writes like batch(), but reports
// callback errors like a single write, so only the caller's batch() throws.
const batchAsWrite = <T>(fn: () => T): T => runBatch(fn, false)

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
 * Creates an immutable snapshot of the current state of a proxy object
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
 * Marks an object to be excluded from proxying
 *
 * Objects marked with ref will be kept as references in snapshots
 * instead of being deeply copied.
 */
export function ref<T extends object>(obj: T) {
  refSet.add(obj)
  return obj as T & { $$valtioSnapshot: T }
}

// ------------------------------------------------
// unstable APIs (subject to change without notice)
// ------------------------------------------------

/**
 * Checks whether an object is marked with `ref`
 */
export function unstable_isRef(x: unknown): boolean {
  return refSet.has(x as object)
}

// ------------------------------------------------
// internals, for Valtio's own utils and tests only
// ------------------------------------------------

// `valtio/vanilla/internals` isn't in the package's exports, so it can't be
// imported from outside Valtio.
export {
  batchAsWrite,
  buildingBlocksFor,
  getObjectId,
  globalState,
  proxyWithBuildingBlocks,
  snapshotBrand,
}
