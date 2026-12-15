import {
  unstable_batchAsWrite as batchAsWrite,
  proxy,
  ref,
} from '../../vanilla.js'
import type { Unstable_ProxyOptions as ProxyOptions } from '../../vanilla.js'
import {
  addEntry,
  assertProxy,
  clearCollection,
  deleteEntry,
  hideInternals,
  isProxyCollection,
  keyId,
  slotsOf,
} from './collection.js'

type Lookup<K> = {
  size: number
  first: number
  [slot: number]: { key: K }
  [id: string | symbol]: unknown
}

type InternalProxyObject<K, V> = Map<K, V> & {
  data: Array<V>
  lookup: Lookup<K>
  toJSON: () => Map<K, V>
}

const setEntry = <K, V>(
  map: InternalProxyObject<K, V>,
  key: K,
  value: V,
): void => {
  const id = keyId(key)
  const slot = map.lookup[id] as number | undefined
  if (slot === undefined) {
    addEntry(map, id, value, ref({ key }))
  } else {
    map.data[slot] = value
  }
}

/**
 * Returns whether `obj` is a `proxyMap`. A snapshot of one isn't.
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
) {
  const target: InternalProxyObject<K, V> = {
    data: [],
    lookup: { size: 0, first: 0 },
    get size() {
      return this.lookup.size
    },
    get(key: K) {
      const slot = this.lookup[keyId(key)] as number | undefined
      return slot === undefined ? undefined : this.data[slot]
    },
    has(key: K) {
      return this.lookup[keyId(key)] !== undefined
    },
    set(key: K, value: V) {
      assertProxy(this)
      batchAsWrite(() => setEntry(this, key, value))
      return this
    },
    delete(key: K) {
      return deleteEntry(this, key, true)
    },
    clear() {
      clearCollection(this)
    },
    forEach(cb: (value: V, key: K, map: Map<K, V>) => void) {
      for (const [key, value] of this.entries()) {
        cb(value, key, this)
      }
    },
    *entries(): ReturnType<Map<K, V>['entries']> {
      for (const slot of slotsOf(this)) {
        yield [this.lookup[slot]!.key, this.data[slot]!]
      }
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
    [Symbol.iterator]() {
      return this.entries()
    },
    [Symbol.toStringTag]: 'Map',
    toJSON(): Map<K, V> {
      return new Map(this.entries())
    },
    // [ONLY-TS-5.9.3] [ONLY-TS-5.8.3] [ONLY-TS-5.7.3] [ONLY-TS-5.6.3] [ONLY-TS-5.5.4] @ts-expect-error ignore
    getOrInsert() {
      throw new Error('not implemented')
    },
    getOrInsertComputed() {
      throw new Error('not implemented')
    },
  }

  if (entries) {
    if (typeof entries[Symbol.iterator] !== 'function') {
      throw new TypeError(
        'proxyMap:\n\tinitial state must be iterable\n\t\ttip: structure should be [[key, value]]',
      )
    }
    for (const [key, value] of entries) {
      setEntry(target, key, value)
    }
  }

  const proxyMapObject = proxy(hideInternals(target), options)
  return Object.seal(proxyMapObject) as unknown as Map<K, V> & {
    $$valtioSnapshot: Omit<Map<K, V>, 'set' | 'delete' | 'clear'>
  }
}
