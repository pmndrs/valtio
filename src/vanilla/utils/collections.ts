import {
  unstable_batchAsWrite as batchAsWrite,
  unstable_getObjectId as getObjectId,
  isProxyObject,
  proxy,
  ref,
  unstable_snapshotBrand as snapshotBrand,
} from '../../vanilla.js'
import type { Unstable_ProxyOptions as ProxyOptions } from '../../vanilla.js'

// For Symbol.iterator, since proxy() skips an object that has that key.
const iteratorId = Symbol()
// For the brand's key, which proxy() refuses, and a lookup's snapshot holds.
const brandId = Symbol()

const keyId = (key: unknown): string | symbol => {
  // A hand-made object can hold any symbol under the brand, so it is escaped.
  const id: unknown =
    (typeof key === 'object' && key !== null) || typeof key === 'function'
      ? getObjectId(key)
      : key
  if (typeof id === 'symbol') {
    return id === Symbol.iterator
      ? iteratorId
      : id === snapshotBrand
        ? brandId
        : id
  }
  // Keeps types apart, and matches NaN and -0 as a Map does.
  return `${typeof id}:${id === 0 ? 0 : id}`
}

// In the state, so that a snapshot has its own. A slot isn't reused.
type Collection = {
  data: unknown[]
  lookup: { size: number; first: number; [id: string | symbol]: unknown }
  [Symbol.toStringTag]: string
}

const idIn = (
  collection: Collection,
  key: unknown,
  isWrite?: boolean,
): string | symbol => {
  try {
    return keyId(key)
  } catch (error) {
    // A key whose id can't be read, such as a revoked proxy, matches itself.
    const { data, lookup } = collection
    for (const id of Reflect.ownKeys(lookup)) {
      const slot = lookup[id]
      if (
        id !== 'size' &&
        id !== 'first' &&
        typeof slot === 'number' &&
        (slot in lookup
          ? (lookup[slot] as { key: unknown }).key
          : data[slot]) === key
      ) {
        return id
      }
    }
    // An unfound key's id might be readable later, so it can't be stored.
    if (isWrite) {
      throw error
    }
    return Symbol()
  }
}

// A snapshot has the tag too, but isn't a proxy.
const isProxyCollection = (obj: object, tag: string): boolean =>
  Symbol.toStringTag in obj &&
  obj[Symbol.toStringTag] === tag &&
  isProxyObject(obj)

// As in a Map and a Set, also when there is nothing to call it with.
const assertCallable = (cb: unknown): void => {
  if (typeof cb !== 'function') {
    throw new TypeError('The callback of forEach must be a function')
  }
}

// A snapshot of a collection has its methods, which may only read.
const assertProxy = (collection: object): void => {
  if (!isProxyObject(collection)) {
    throw new Error('Cannot perform mutations on a snapshot')
  }
}

const clearCollection = (collection: Collection): void => {
  assertProxy(collection)
  if (collection.lookup.size) {
    batchAsWrite(() => {
      collection.data = []
      collection.lookup = { size: 0, first: 0 }
    })
  }
}

// Filled and hidden before proxy(), so that the proxy has its final keys.
const createCollection = <T extends Collection, I>(
  collection: T,
  items: Iterable<I> | null | undefined,
  addItem: (collection: T, item: I) => void,
  options: ProxyOptions | undefined,
): T => {
  if (items) {
    if (typeof items[Symbol.iterator] !== 'function') {
      throw new TypeError(
        `proxy${collection[Symbol.toStringTag]}() requires an iterable as its first argument.`,
      )
    }
    for (const item of items) {
      addItem(collection, item)
    }
  }
  Object.defineProperties(collection, {
    size: { enumerable: false },
    data: { enumerable: false },
    lookup: { enumerable: false },
    toJSON: { enumerable: false },
    // The tag tells what the collection is, so it can't be written.
    [Symbol.toStringTag]: { writable: false },
  })
  return Object.seal(proxy(collection, options))
}

const addEntry = (
  collection: Collection,
  id: string | symbol,
  value: unknown,
  keyRef?: { key: unknown },
): void => {
  // The internals are read in the batch, as an enhancer's get trap may write.
  batchAsWrite(() => {
    const { data, lookup } = collection
    const slot = data.length
    // The value is set first, because a snapshot makes it throw.
    data[slot] = value
    lookup[id] = slot
    if (keyRef) {
      lookup[slot] = keyRef
    }
    lookup.size++
  })
}

const deleteEntry = (
  collection: Collection,
  key: unknown,
  isMap?: boolean,
): boolean => {
  assertProxy(collection)
  const id = idIn(collection, key)
  const slot = collection.lookup[id] as number | undefined
  if (slot === undefined) {
    return false
  }
  batchAsWrite(() => {
    const { data, lookup } = collection
    delete data[slot]
    delete lookup[id]
    if (isMap) {
      delete lookup[slot]
    }
    lookup.size--
    // Only forward, so that each slot is passed once.
    if (slot === lookup.first) {
      let first = slot + 1
      while (first < data.length && !(first in data)) {
        first++
      }
      lookup.first = first
    }
  })
  return true
}

// As a Map's iterator, but an entry added after a clear isn't visited.
function* slotsOf(collection: Collection): Generator<number> {
  const data = collection.data
  // so that reading only the first entry doesn't list the others
  const first = collection.lookup.first
  if (first in data) {
    yield first
  }
  const end = data.length
  for (const index of Reflect.ownKeys(data)) {
    // the indices come first, in order, and then `length`
    if (index === 'length') {
      break
    }
    // clear() replaces `data`
    if (collection.data !== data) {
      return
    }
    const slot = Number(index)
    if (slot > first && slot in data) {
      yield slot
    }
  }
  // the entries added during the iteration, which ownKeys didn't list
  for (let slot = end; slot < data.length; slot++) {
    if (collection.data !== data) {
      return
    }
    if (slot in data) {
      yield slot
    }
  }
}

// Reads the data, as native methods do, not methods that may be replaced.
function* entriesOf<K, V>(map: InternalProxyMap<K, V>): Generator<[K, V]> {
  for (const slot of slotsOf(map)) {
    yield [map.lookup[slot]!.key, map.data[slot]!]
  }
}

type MapLookup<K> = {
  size: number
  first: number
  [slot: number]: { key: K }
  [id: string | symbol]: unknown
}

type InternalProxyMap<K, V> = Map<K, V> & {
  data: Array<V>
  lookup: MapLookup<K>
  toJSON: () => Map<K, V>
}

const setEntry = <K, V>(
  map: InternalProxyMap<K, V>,
  key: K,
  value: V,
): void => {
  const id = idIn(map, key, true)
  const slot = map.lookup[id] as number | undefined
  if (slot === undefined) {
    // -0 is kept as +0, as in a Map.
    addEntry(map, id, value, ref({ key: (key === 0 ? 0 : key) as K }))
  } else {
    map.data[slot] = value
  }
}

// The map that `forEach` passes is the snapshot too.
type MapSnapshot<K, V> = Omit<
  Map<K, V>,
  'set' | 'delete' | 'clear' | 'forEach' | 'getOrInsert' | 'getOrInsertComputed'
> & {
  forEach(
    cb: (value: V, key: K, map: MapSnapshot<K, V>) => void,
    thisArg?: unknown,
  ): void
}

type ProxyMap<K, V> = Map<K, V> & {
  $$valtioSnapshot: MapSnapshot<K, V>
}

/**
 * Returns whether `obj` is a `proxyMap`. A snapshot of one isn't.
 *
 * @example
 * isProxyMap(proxyMap()) // true
 */
export function isProxyMap(obj: object): boolean {
  return isProxyCollection(obj, 'Map')
}

/**
 * Creates a proxy that works as a `Map` with `entries`, and whose changes are
 * tracked as those of `proxy`.
 *
 * A key is stored as it is, and an object key is found by the object, by its
 * proxy and by its snapshots. A value is stored as `proxy` stores it. A
 * snapshot reads as a `Map`, and its `set`, `delete` and `clear` throw.
 * `getOrInsert` and `getOrInsertComputed` aren't implemented, and throw.
 *
 * `options.unstable_enhancers` is an unstable API, as for `proxy`: the
 * enhancers of the collection and of the objects in it.
 *
 * @example
 * import { proxyMap } from 'valtio/utils'
 * const state = proxy({ map: proxyMap([['key', 'value']]) })
 * state.map.set('key', 'new value')
 */
export function proxyMap<K, V>(
  entries?: Iterable<[K, V]> | undefined | null,
  options?: ProxyOptions,
): ProxyMap<K, V> {
  const target: InternalProxyMap<K, V> = {
    data: [],
    lookup: { size: 0, first: 0 },
    get size() {
      return this.lookup.size
    },
    get(key: K) {
      const slot = this.lookup[idIn(this, key)] as number | undefined
      return slot === undefined ? undefined : this.data[slot]
    },
    has(key: K) {
      return this.lookup[idIn(this, key)] !== undefined
    },
    set(key: K, value: V) {
      assertProxy(this)
      setEntry(this, key, value)
      return this
    },
    delete(key: K) {
      return deleteEntry(this, key, true)
    },
    clear() {
      clearCollection(this)
    },
    forEach(cb: (value: V, key: K, map: Map<K, V>) => void, thisArg?: unknown) {
      assertCallable(cb)
      for (const [key, value] of entriesOf(this)) {
        Reflect.apply(cb, thisArg, [value, key, this])
      }
    },
    *entries(): ReturnType<Map<K, V>['entries']> {
      yield* entriesOf(this)
    },
    *keys(): ReturnType<Map<K, V>['keys']> {
      for (const slot of slotsOf(this)) {
        yield this.lookup[slot]!.key
      }
    },
    *values(): ReturnType<Map<K, V>['values']> {
      for (const slot of slotsOf(this)) {
        yield this.data[slot]!
      }
    },
    *[Symbol.iterator](): ReturnType<Map<K, V>['entries']> {
      yield* entriesOf(this)
    },
    [Symbol.toStringTag]: 'Map',
    toJSON(): Map<K, V> {
      return new Map(entriesOf(this))
    },
    // [ONLY-TS-5.9.3] [ONLY-TS-5.8.3] [ONLY-TS-5.7.3] [ONLY-TS-5.6.3] [ONLY-TS-5.5.4] @ts-expect-error ignore
    getOrInsert() {
      throw new Error('not implemented')
    },
    getOrInsertComputed() {
      throw new Error('not implemented')
    },
  }

  return createCollection(
    target,
    entries,
    (map, [key, value]) => setEntry(map, key, value),
    options,
  ) as unknown as ProxyMap<K, V>
}

type SetLookup = {
  size: number
  first: number
  [id: string | symbol]: number
}

type RSetLike<T> = {
  readonly size: number
  has(value: T): boolean
  keys(): Iterator<T>
}

type SetWithMethods<T> = Set<T> & {
  intersection<U>(other: RSetLike<U>): Set<T & U>
  intersection(other: Set<T>): Set<T>
  union<U>(other: RSetLike<U>): Set<T | U>
  union(other: Set<T>): Set<T>
  difference<U>(other: RSetLike<U>): Set<T>
  difference(other: Set<T>): Set<T>
  symmetricDifference<U>(other: RSetLike<U>): Set<T | U>
  symmetricDifference(other: Set<T>): Set<T>
  isSubsetOf(other: RSetLike<unknown>): boolean
  isSupersetOf(other: RSetLike<unknown>): boolean
  isDisjointFrom(other: RSetLike<unknown>): boolean
}

type InternalProxySet<T> = SetWithMethods<T> & {
  data: T[]
  lookup: SetLookup
  toJSON: () => object
}

/**
 * Returns whether `obj` is a `proxySet`. A snapshot of one isn't.
 *
 * @example
 * isProxySet(proxySet()) // true
 */
export function isProxySet(obj: object): boolean {
  return isProxyCollection(obj, 'Set')
}

// Reads the data, as native methods do, not methods that may be replaced.
function* membersOf<T>(set: InternalProxySet<T>): Generator<T> {
  for (const slot of slotsOf(set)) {
    yield set.data[slot]!
  }
}

const hasMember = (set: InternalProxySet<unknown>, value: unknown): boolean =>
  set.lookup[idIn(set, value)] !== undefined

const addMember = <T>(set: InternalProxySet<T>, value: T): void => {
  const id = idIn(set, value, true)
  if (set.lookup[id] === undefined) {
    // -0 is kept as +0, as in a Set.
    addEntry(set, id, (value === 0 ? 0 : value) as T)
  }
}

type OtherSet = {
  size: number
  isNative: boolean
  has(value: unknown): boolean
  keys(): IterableIterator<unknown>
}

// Brand checks for a Set or a Map of any realm, which run none of its code.
const nativeSizes = [Set.prototype, Map.prototype].map(
  (proto) => Object.getOwnPropertyDescriptor(proto, 'size')!.get!,
)

// An object, or a symbol, which may be the id of an object
const mayHaveForms = (value: unknown): boolean =>
  typeof value === 'symbol' || Object(value) === value

// Reads `other` as native methods do; for a native one, `has` also checks ids.
const otherSetFor = (
  self: InternalProxySet<any>,
  other: RSetLike<unknown>,
): OtherSet => {
  const message = 'Expected a set-like object with size, has and keys'
  if (Object(other) !== other) {
    throw new TypeError(message)
  }
  const size = Math.trunc(+other.size)
  if (Number.isNaN(size)) {
    throw new TypeError(message)
  }
  if (size < 0) {
    throw new RangeError('Expected a set-like object with a size of 0 or more')
  }
  const has = other.has
  if (typeof has !== 'function') {
    throw new TypeError(message)
  }
  const keys = other.keys
  if (typeof keys !== 'function') {
    throw new TypeError(message)
  }
  const nativeSize = nativeSizes.find((getSize) => {
    try {
      getSize.call(other)
      return true
    } catch {
      return false
    }
  })
  // The key of each id, or the map itself once two keys share the id.
  const readIds = () => {
    const map = new Map<string | symbol, unknown>()
    for (const key of {
      [Symbol.iterator]: () => Reflect.apply(keys, other, []),
    }) {
      let id: string | symbol | undefined
      try {
        id = mayHaveForms(key) ? keyId(key) : undefined
      } catch {
        // A key whose id can't be read has no other form.
      }
      if (id !== undefined) {
        map.set(id, map.has(id) && map.get(id) !== key ? map : key)
      }
    }
    return map
  }
  let ids: Map<string | symbol, unknown> | undefined
  let idsSize: number | undefined
  const hasOtherForm = (value: unknown): boolean => {
    const currentSize = Reflect.apply(nativeSize!, other, [])
    // The ids are read again when the size changes, missing a same-size change.
    if (currentSize !== idsSize) {
      idsSize = currentSize
      ids = readIds()
    }
    const id = idIn(self, value)
    // `other`'s `has` decides for `value` itself, so only another form counts.
    return ids!.has(id) && ids!.get(id) !== value
  }
  // `other`'s functions are called with Reflect.apply, as one may lack `call`.
  return {
    size,
    // only if `size` is its native size, which the native methods go by
    isNative: !!nativeSize && size === Reflect.apply(nativeSize, other, []),
    has: (value) =>
      !!Reflect.apply(has, other, [value]) ||
      (!!nativeSize && mayHaveForms(value) && hasOtherForm(value)),
    keys() {
      // The iterator and its `next` are got at once, as the spec gets them.
      const iterator: Iterator<unknown> = Reflect.apply(keys, other, [])
      if (Object(iterator) !== iterator) {
        throw new TypeError(message)
      }
      const next = iterator.next
      const steps = {
        next: () => Reflect.apply(next, iterator, []),
        return: (): IteratorResult<unknown> => {
          const close = iterator.return
          return close === undefined || close === null
            ? ({} as IteratorResult<unknown>)
            : Reflect.apply(close, iterator, [])
        },
      }
      return (function* () {
        for (const value of { [Symbol.iterator]: () => steps }) {
          const slot = self.lookup[idIn(self, value)]
          // This set's own form of a member, which the result keeps.
          yield slot === undefined ? value : self.data[slot]
        }
      })()
    },
  }
}

const newSetFor = <V>(self: InternalProxySet<any>): Set<V> =>
  isProxyObject(self) ? proxySet<V>() : new Set<V>()

// The set that `forEach` passes is the snapshot too.
type SetSnapshot<T> = Omit<
  SetWithMethods<T>,
  'add' | 'delete' | 'clear' | 'forEach'
> & {
  forEach(
    cb: (value: T, valueAgain: T, set: SetSnapshot<T>) => void,
    thisArg?: unknown,
  ): void
}

type ProxySet<T> = SetWithMethods<T> & {
  $$valtioSnapshot: SetSnapshot<T>
}

/**
 * Creates a proxy that works as a `Set` with `initialValues`, and whose
 * changes are tracked as those of `proxy`.
 *
 * A member is stored as `proxy` stores a value, and an object member is found
 * by the object, by its proxy and by its snapshots. It has the set methods,
 * such as `union` and `isSubsetOf`, which take a set-like as those of a `Set`
 * do, and those that return a set return a new `proxySet`, or a plain `Set`
 * on a snapshot. A snapshot reads as a `Set`, and its `add`, `delete` and
 * `clear` throw.
 *
 * `options.unstable_enhancers` is an unstable API, as for `proxy`: the
 * enhancers of the collection and of the objects in it. A set that a set
 * method returns is made without them.
 *
 * @example
 * import { proxySet } from 'valtio/utils'
 * const state = proxy({ tags: proxySet(['a', 'b']) })
 * state.tags.add('c')
 */
export function proxySet<T>(
  initialValues?: Iterable<T> | null,
  options?: ProxyOptions,
): ProxySet<T> {
  const target: InternalProxySet<T> = {
    data: [],
    lookup: { size: 0, first: 0 },
    get size() {
      return this.lookup.size
    },
    has(value: T) {
      return hasMember(this, value)
    },
    add(value: T) {
      assertProxy(this)
      addMember(this, value)
      return this
    },
    delete(value: T) {
      return deleteEntry(this, value)
    },
    clear() {
      clearCollection(this)
    },
    forEach(
      cb: (value: T, valueAgain: T, set: Set<T>) => void,
      thisArg?: unknown,
    ) {
      assertCallable(cb)
      for (const value of membersOf(this)) {
        Reflect.apply(cb, thisArg, [value, value, this])
      }
    },
    *values(): ReturnType<Set<T>['values']> {
      yield* membersOf(this)
    },
    *keys(): ReturnType<Set<T>['keys']> {
      yield* membersOf(this)
    },
    *entries(): ReturnType<Set<T>['entries']> {
      for (const value of membersOf(this)) {
        yield [value, value]
      }
    },
    toJSON(): Set<T> {
      return new Set(membersOf(this))
    },
    *[Symbol.iterator](): ReturnType<Set<T>['values']> {
      yield* membersOf(this)
    },
    [Symbol.toStringTag]: 'Set',
    intersection(other: RSetLike<unknown>): Set<any> {
      const otherSet = otherSetFor(this, other)
      const result = newSetFor<any>(this)
      if (this.lookup.size <= otherSet.size) {
        for (const value of membersOf(this)) {
          if (otherSet.has(value)) {
            result.add(value)
          }
        }
      } else {
        for (const value of otherSet.keys()) {
          if (hasMember(this, value)) {
            result.add(value)
          }
        }
      }
      return result
    },
    union(other: RSetLike<unknown>): Set<any> {
      const otherSet = otherSetFor(this, other)
      // As in the spec, the iterator is got before this set is copied.
      const otherKeys = otherSet.keys()
      const result = newSetFor<any>(this)
      for (const value of membersOf(this)) {
        result.add(value)
      }
      for (const value of otherKeys) {
        result.add(value)
      }
      return result
    },
    difference(other: RSetLike<unknown>): Set<T> {
      const otherSet = otherSetFor(this, other)
      // As in the spec, members are copied before `has` can change this set.
      const values = Array.from(membersOf(this))
      const ids = values.map((value) => idIn(this, value))
      // By id, since `keys` may have taken a member out of this set.
      let removed: Set<unknown> | undefined
      if (values.length > otherSet.size) {
        removed = new Set()
        for (const key of otherSet.keys()) {
          let id: unknown
          try {
            id = keyId(key)
          } catch {
            // A key whose id can't be read matches itself in the copied values.
            id = ids[values.indexOf(key as T)]
          }
          removed.add(id)
        }
      }
      const result = newSetFor<T>(this)
      values.forEach((value, index) => {
        if (!(removed ? removed.has(ids[index]) : otherSet.has(value))) {
          result.add(value)
        }
      })
      return result
    },
    symmetricDifference(other: RSetLike<unknown>): Set<any> {
      const otherSet = otherSetFor(this, other)
      const otherKeys = otherSet.keys()
      // A plain Set from a snapshot keeps the forms of an object apart.
      const keyOf = isProxyObject(this)
        ? (value: unknown) => idIn(this, value)
        : (value: unknown) => value
      // Built as a copy, as in the spec, so a member it drops is never stored.
      const kept = new Map<unknown, unknown>()
      for (const value of membersOf(this)) {
        kept.set(keyOf(value), value)
      }
      for (const value of otherKeys) {
        const key = keyOf(value)
        if (hasMember(this, value)) {
          kept.delete(key)
        } else if (!kept.has(key)) {
          kept.set(key, value)
        }
      }
      const result = newSetFor<any>(this)
      for (const value of kept.values()) {
        result.add(value)
      }
      return result
    },
    isSubsetOf(other: RSetLike<unknown>) {
      const otherSet = otherSetFor(this, other)
      if (this.lookup.size > otherSet.size) {
        return false
      }
      for (const value of membersOf(this)) {
        if (!otherSet.has(value)) {
          return false
        }
      }
      return true
    },
    isSupersetOf(other: RSetLike<unknown>) {
      const otherSet = otherSetFor(this, other)
      // A native set can hold a member in several forms, so it can be larger.
      if (this.lookup.size < otherSet.size && !otherSet.isNative) {
        return false
      }
      for (const value of otherSet.keys()) {
        if (!hasMember(this, value)) {
          return false
        }
      }
      return true
    },
    isDisjointFrom(other: RSetLike<unknown>) {
      const otherSet = otherSetFor(this, other)
      if (this.lookup.size <= otherSet.size) {
        for (const value of membersOf(this)) {
          if (otherSet.has(value)) {
            return false
          }
        }
      } else {
        for (const value of otherSet.keys()) {
          if (hasMember(this, value)) {
            return false
          }
        }
      }
      return true
    },
  }

  return createCollection(
    target,
    initialValues,
    addMember,
    options,
  ) as unknown as ProxySet<T>
}
