import {
  unstable_batchAsWrite as batchAsWrite,
  unstable_getObjectId as getObjectId,
  isProxyObject,
  unstable_snapshotBrand as snapshotBrand,
} from '../../vanilla.js'

// For Symbol.iterator, since proxy() skips an object that has that key.
const iteratorId = Symbol()
// For the brand's key, which proxy() refuses, and a lookup's snapshot holds.
const brandId = Symbol()

// An object, its proxy and its snapshots share an id, but a snapshot marked
// with `ref` is only itself. Other values but symbols get a string that keeps
// types apart, with NaN and -0 as in a Map.
export const keyId = (key: unknown): string | symbol => {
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
  return `${typeof id}:${id === 0 ? 0 : id}`
}

type Collection = { data: unknown[]; lookup: { size: number; first: number } }

// A snapshot of a collection has its methods, which may only read.
export const assertProxy = (collection: object): void => {
  if (!isProxyObject(collection)) {
    throw new Error('Cannot perform mutations on a snapshot')
  }
}

export const clearCollection = (collection: Collection): void => {
  assertProxy(collection)
  if (collection.lookup.size) {
    batchAsWrite(() => {
      collection.data = []
      collection.lookup = { size: 0, first: 0 }
    })
  }
}

// Before proxy(), so that the proxy has its final keys from the start.
export const hideInternals = <T extends Collection>(collection: T): T =>
  Object.defineProperties(collection, {
    size: { enumerable: false },
    data: { enumerable: false },
    lookup: { enumerable: false },
    toJSON: { enumerable: false },
    // The tag tells what the collection is, so it can't be written.
    [Symbol.toStringTag]: { writable: false },
  })

// Only forward, so that each slot is passed once.
export const advanceFirst = ({ data, lookup }: Collection): void => {
  let first = lookup.first + 1
  while (first < data.length && !(first in data)) {
    first++
  }
  lookup.first = first
}

// As in a Map, an entry added during the iteration is visited, and one deleted
// before its turn isn't. Unlike a Map, one added after a clear isn't.
export function* slotsOf(collection: Collection): Generator<number> {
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
