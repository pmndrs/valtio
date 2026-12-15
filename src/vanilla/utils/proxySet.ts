import {
  unstable_batchAsWrite as batchAsWrite,
  isProxyObject,
  proxy,
} from '../../vanilla.js'
import type {
  Unstable_BuildingBlocks as BuildingBlocks,
  Unstable_Enhancer as Enhancer,
  Unstable_ProxyOption as ProxyOption,
} from '../../vanilla.js'
import {
  advanceFirst,
  assertProxy,
  clearCollection,
  hideInternals,
  keyId,
  slotsOf,
} from './collection.js'

// In the state, so that a snapshot has its own. A member's id gives its slot
// in `data`. A slot isn't reused, so `data.length` is next.
type Lookup = {
  size: number
  first: number
  [id: string | symbol]: number
}

type RSetLike<T> = { has(value: T): boolean }

type InternalProxySet<T> = Set<T> & {
  data: T[]
  lookup: Lookup
  toJSON: () => object
  intersection<U>(other: RSetLike<U>): Set<T & U>
  intersection(other: Set<T>): Set<T>
  union<U>(other: RSetLike<U>): Set<T | U>
  union(other: Set<T>): Set<T>
  difference<U>(other: RSetLike<U>): Set<T>
  difference(other: Set<T>): Set<T>
  symmetricDifference<U>(other: RSetLike<U>): Set<T | U>
  symmetricDifference(other: Set<T>): Set<T>
  isSubsetOf(other: RSetLike<T>): boolean
  isSupersetOf(other: RSetLike<T>): boolean
  isDisjointFrom(other: RSetLike<T>): boolean
}

/**
 * Returns whether `obj` is a `proxySet`. A snapshot of one isn't.
 */
export const isProxySet = (obj: object): boolean => {
  return (
    Symbol.toStringTag in obj &&
    obj[Symbol.toStringTag] === 'Set' &&
    isProxyObject(obj)
  )
}

const asIterable = <U>(other: RSetLike<U> | Set<U>): Iterable<U> => {
  if (typeof other === 'object' && other !== null && Symbol.iterator in other) {
    return other as Iterable<U>
  }
  throw new TypeError('Expected an iterable')
}

type OtherSet = { has(value: unknown): boolean; values(): Iterable<unknown> }

// Puts the matching member in place of each value. On a proxy, it matches by
// id without making proxies, so that a value gets one only from the new set.
const otherSetFor = (
  self: InternalProxySet<any>,
  other: RSetLike<unknown>,
): OtherSet => {
  const values = Array.from(asIterable(other), (value) => {
    const slot = self.lookup[keyId(value)]
    return slot === undefined ? value : self.data[slot]
  })
  if (!isProxyObject(self)) {
    return new Set(values)
  }
  const byId = new Map<string | symbol, unknown>()
  values.forEach((value) => {
    const id = keyId(value)
    if (!byId.has(id)) {
      byId.set(id, value)
    }
  })
  return { has: (value) => byId.has(keyId(value)), values: () => byId.values() }
}

// of each proxySet made with enhancers
const blocksOf = new WeakMap<object, BuildingBlocks>()

// The objects of proxySets being created, and the blocks recorded for them.
const pendingTargets = new WeakSet<object>()
const recordedBlocks = new WeakMap<object, BuildingBlocks>()

// First in the array, so that its createProxy gets the final blocks, which a
// set operation reuses. It keeps no set, so a derived set doesn't hold one.
const keep: Enhancer = (composed) => ({
  ...composed,
  createProxy: (buildingBlocks, object) => {
    if (pendingTargets.delete(object)) {
      recordedBlocks.set(object, buildingBlocks)
    }
    return composed.createProxy(buildingBlocks, object)
  },
})

// On a proxy, the new set reuses the set's blocks, so that the enhancers
// don't run again and share their state. On a snapshot, it is a plain Set.
const newSetFor = <V>(self: InternalProxySet<any>): Set<V> =>
  isProxyObject(self)
    ? createProxySet<V>(undefined, undefined, blocksOf.get(self))
    : new Set<V>()

type ProxySet<T> = InternalProxySet<T> & {
  $$valtioSnapshot: Omit<InternalProxySet<T>, 'set' | 'delete' | 'clear'>
}

/**
 * Creates a proxy that works as a `Set` with `initialValues`, and whose
 * changes are tracked as those of `proxy`.
 *
 * A member is stored as `proxy` stores a value, and an object member is found
 * by the object, by its proxy and by its snapshots. It has the set methods,
 * such as `union` and `isSubsetOf`, and those that return a set return a new
 * `proxySet`. A snapshot reads as a `Set`, and its `add`, `delete` and `clear`
 * throw.
 *
 * `options.unstable_enhancers` is an unstable API, as for `proxy`: the
 * enhancers of the collection and of the objects in it.
 *
 * @example
 * import { proxySet } from 'valtio/utils'
 * const state = proxy({ tags: proxySet(['a', 'b']) })
 * state.tags.add('c')
 */
export function proxySet<T>(
  initialValues?: Iterable<T> | null,
  options?: ProxyOption,
): ProxySet<T> {
  return createProxySet(initialValues, options?.unstable_enhancers)
}

function createProxySet<T>(
  initialValues: Iterable<T> | null | undefined,
  enhancers: readonly Enhancer[] | undefined,
  // the blocks that a set operation passes on
  buildingBlocks?: BuildingBlocks,
): ProxySet<T> {
  const initialData: T[] = []
  const initialLookup: Lookup = { size: 0, first: 0 }

  if (initialValues) {
    if (typeof initialValues[Symbol.iterator] !== 'function') {
      throw new TypeError('not iterable')
    }
    for (const value of initialValues) {
      const id = keyId(value)
      if (initialLookup[id] === undefined) {
        initialLookup[id] = initialData.length
        initialLookup.size++
        initialData.push(value)
      }
    }
  }

  const vObject: InternalProxySet<T> = {
    data: initialData,
    lookup: initialLookup,
    get size() {
      return this.lookup.size
    },
    has(value: T) {
      return this.lookup[keyId(value)] !== undefined
    },
    add(value: T) {
      assertProxy(this)
      const id = keyId(value)
      if (this.lookup[id] === undefined) {
        batchAsWrite(() => {
          const slot = this.data.length
          // The value is set first, because a snapshot makes it throw.
          this.data[slot] = value
          this.lookup[id] = slot
          this.lookup.size++
        })
      }
      return this
    },
    delete(value: T) {
      assertProxy(this)
      const id = keyId(value)
      const slot = this.lookup[id]
      if (slot === undefined) {
        return false
      }
      batchAsWrite(() => {
        delete this.data[slot]
        delete this.lookup[id]
        this.lookup.size--
        if (slot === this.lookup.first) {
          advanceFirst(this)
        }
      })
      return true
    },
    clear() {
      clearCollection(this)
    },
    forEach(cb: (value: T, valueAgain: T, set: Set<T>) => void) {
      for (const value of this.values()) {
        cb(value, value, this)
      }
    },
    *values(): ReturnType<Set<T>['values']> {
      for (const slot of slotsOf(this)) {
        yield this.data[slot]!
      }
    },
    keys(): ReturnType<Set<T>['keys']> {
      return this.values()
    },
    *entries(): ReturnType<Set<T>['entries']> {
      for (const value of this.values()) {
        yield [value, value]
      }
    },
    toJSON(): Set<T> {
      return new Set(this.values())
    },
    [Symbol.iterator]() {
      return this.values()
    },
    [Symbol.toStringTag]: 'Set',
    intersection(other: RSetLike<unknown>): Set<any> {
      const otherSet = otherSetFor(this, other)
      const result = newSetFor<any>(this)
      for (const v of this.values()) if (otherSet.has(v)) result.add(v)
      return result
    },
    union(other: RSetLike<unknown>): Set<any> {
      const otherSet = otherSetFor(this, other)
      const result = newSetFor<any>(this)
      for (const v of this.values()) result.add(v)
      for (const v of otherSet.values()) result.add(v)
      return result
    },
    difference(other: RSetLike<unknown>): Set<T> {
      const otherSet = otherSetFor(this, other)
      const result = newSetFor<T>(this)
      for (const v of this.values()) if (!otherSet.has(v)) result.add(v)
      return result
    },
    symmetricDifference(other: RSetLike<unknown>): Set<any> {
      const otherSet = otherSetFor(this, other)
      const result = newSetFor<any>(this)
      for (const v of this.values()) if (!otherSet.has(v)) result.add(v)
      for (const v of otherSet.values()) if (!this.has(v as T)) result.add(v)
      return result
    },
    isSubsetOf(other: RSetLike<T>) {
      for (const v of this.values()) if (!other.has(v)) return false
      return true
    },
    isSupersetOf(other: RSetLike<T>) {
      for (const v of asIterable(other)) if (!this.has(v)) return false
      return true
    },
    isDisjointFrom(other: RSetLike<T>) {
      for (const v of this.values()) if (other.has(v)) return false
      return true
    },
  }

  const target = hideInternals(vObject)
  let blocks = buildingBlocks
  let proxySetObject: typeof target
  if (blocks) {
    // as proxy() does for an object that has no proxy yet
    proxySetObject = blocks.createProxy(blocks, target) as typeof target
  } else if (enhancers?.length) {
    pendingTargets.add(target)
    try {
      // concat, not a spread, keeps the holes that proxy() skips
      proxySetObject = proxy(target, {
        unstable_enhancers: [keep].concat(enhancers),
      })
    } finally {
      pendingTargets.delete(target)
    }
    blocks = recordedBlocks.get(target)
  } else {
    proxySetObject = proxy(target)
  }
  if (blocks) {
    blocksOf.set(proxySetObject, blocks)
  }
  return Object.seal(proxySetObject) as ProxySet<T>
}
