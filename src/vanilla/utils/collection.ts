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
// snapshot of the lookup has its own there, so the lookup uses this symbol.
const brandId = Symbol()

// An object, its proxy and its snapshots share an id. A primitive gets a
// string that keeps the types apart, with NaN and -0 as a Map has them.
export const keyId = (key: unknown): string | symbol => {
  // An object made by hand can hold any symbol under the brand, the brand
  // itself included, so the id is escaped as a key is.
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

// Before proxy(), so that the proxy has its final keys from the start, also
// for a createProxy wrapper.
export const hideInternals = <T extends Collection>(collection: T): T =>
  Object.defineProperties(collection, {
    size: { enumerable: false },
    data: { enumerable: false },
    lookup: { enumerable: false },
    toJSON: { enumerable: false },
    // The tag tells what the collection is, so it can't be written.
    [Symbol.toStringTag]: { writable: false },
  })

// Moves `lookup.first` past a deleted slot, only forward, so that each slot
// is passed once.
export const advanceFirst = ({ data, lookup }: Collection): void => {
  let first = lookup.first + 1
  while (first < data.length && !(first in data)) {
    first++
  }
  lookup.first = first
}

// As in a Map, an entry added during the iteration is visited, and one
// deleted before its turn isn't. Unlike a Map, clearing ends the iteration.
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
