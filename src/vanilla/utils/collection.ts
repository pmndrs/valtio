import {
  unstable_batchAsWrite as batchAsWrite,
  unstable_getObjectId as getObjectId,
  isProxyObject,
  unstable_snapshotBrand as snapshotBrand,
} from '../../vanilla.js'

// An object that has Symbol.iterator isn't proxied, so a lookup stores that
// key under this symbol.
const iteratorId = Symbol()
// proxy() refuses an object that has the key of a snapshot's brand, and a
// snapshot of the lookup keeps its own brand there, so a lookup stores that
// key under this symbol.
const brandId = Symbol()

/**
 * Gives a Map key or a Set member the property key that a collection's
 * lookup stores it under.
 *
 * An object, its proxy and its snapshots get the same id, so each of them
 * finds the entry, and so does the id itself. A snapshot marked with `ref` is
 * only itself. A symbol is its own key, apart from `Symbol.iterator` and the
 * key of a snapshot's brand, which get private ones. Other values get a
 * string that keeps their types apart and treats NaN and -0 as a Map does.
 */
export const keyId = (key: unknown): string | symbol => {
  // An object made by hand can hold any symbol under the brand, such as the
  // brand itself, which is then its id, so the id is escaped as a key is.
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
  return `${typeof id}:${id === 0 ? 0 : id}`
}

type Collection = { data: unknown[]; lookup: { size: number; first: number } }

/**
 * Throws for a snapshot of a collection, whose methods only read.
 */
export const assertProxy = (collection: object): void => {
  if (!isProxyObject(collection)) {
    throw new Error('Cannot perform mutations on a snapshot')
  }
}

/**
 * Empties a collection with one notification, unless it is empty.
 */
export const clearCollection = (collection: Collection): void => {
  assertProxy(collection)
  if (collection.lookup.size) {
    batchAsWrite(() => {
      collection.data = []
      collection.lookup = { size: 0, first: 0 }
    })
  }
}

/**
 * Hides the internals of a new collection from its keys, and keeps its tag
 * from being written. It runs before proxy(), so the proxy that proxy()
 * returns, also to a `createProxy` wrapper, already has its final keys:
 * initialization keeps each key's enumerability.
 */
export const hideInternals = <T extends Collection>(collection: T): T =>
  Object.defineProperties(collection, {
    size: { enumerable: false },
    data: { enumerable: false },
    lookup: { enumerable: false },
    toJSON: { enumerable: false },
    // The tag tells what the collection is, so it can't be written.
    [Symbol.toStringTag]: { writable: false },
  })

/**
 * Moves `lookup.first` to the next slot in use, after the slot that it
 * points at is deleted. It only moves forward, so each slot is passed once.
 */
export const advanceFirst = ({ data, lookup }: Collection): void => {
  let first = lookup.first + 1
  while (first < data.length && !(first in data)) {
    first++
  }
  lookup.first = first
}

/**
 * Yields the slots of a collection's `data` that are in use, in insertion
 * order. As with a Map or a Set, an entry added during the iteration is
 * visited, and one deleted before its turn is skipped. Clearing ends the
 * iteration, also for entries added after it, which a Map would visit.
 */
export function* slotsOf(collection: Collection): Generator<number> {
  const data = collection.data
  // The first slot in use is known, so reading only the first entry doesn't
  // list the others.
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
  // the entries added during the iteration
  for (let slot = end; slot < data.length; slot++) {
    if (collection.data !== data) {
      return
    }
    if (slot in data) {
      yield slot
    }
  }
}
