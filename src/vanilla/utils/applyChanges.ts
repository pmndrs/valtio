import {
  unstable_batchAsWrite as batchAsWrite,
  unstable_getObjectId as getObjectId,
  isProxyObject,
  snapshot,
  unstable_snapshotBrand as snapshotBrand,
  unstable_isRef,
} from '../../vanilla.js'
import type { Snapshot } from '../../vanilla.js'

type AnyObject = Record<string | symbol, unknown>

const isObject = (x: unknown): x is object =>
  typeof x === 'object' && x !== null

const hasOwn = (obj: object, key: string | symbol): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key)

const isSnapshot = (x: object): boolean => hasOwn(x, snapshotBrand)

// Plain objects, plain arrays and snapshots, also from another realm, are
// data. A subclass of Array isn't.
const isData = (x: unknown): x is AnyObject => {
  if (!isObject(x) || isProxyObject(x) || unstable_isRef(x)) {
    return false
  }
  let proto = Object.getPrototypeOf(x)
  if (proto && Array.isArray(x)) {
    proto = Object.getPrototypeOf(proto)
  }
  return isSnapshot(x) || !proto || !Object.getPrototypeOf(proto)
}

// Its methods read its own data, so it can't be merged key by key.
const isCollection = (x: object): boolean => {
  const tag = Reflect.getOwnPropertyDescriptor(x, Symbol.toStringTag)?.value
  return tag === 'Map' || tag === 'Set'
}

const assertNoCollection = (snap: AnyObject): void => {
  if (isCollection(snap)) {
    throw new Error(
      'applyChanges() cannot apply a snapshot of a proxyMap or proxySet. Assign a new collection that is created from its entries.',
    )
  }
}

const hasAccessor = (obj: object | null, key: string | symbol): boolean => {
  for (; obj; obj = Object.getPrototypeOf(obj)) {
    const desc = Reflect.getOwnPropertyDescriptor(obj, key)
    if (desc) {
      return !('value' in desc)
    }
  }
  return false
}

const isSnapshotOf = (snap: object, proxyObject: object): boolean =>
  (snap as AnyObject)[snapshotBrand] === getObjectId(proxyObject)

// The value is read from the descriptor, so that a getter doesn't run.
const holdsSnapshotOf = (
  snap: object,
  key: string | symbol,
  proxyObject: object,
): boolean => {
  const value = Reflect.getOwnPropertyDescriptor(snap, key)?.value
  return (
    isObject(value) && isSnapshot(value) && isSnapshotOf(value, proxyObject)
  )
}

// A value from useSnapshot wraps the snapshot, so its properties are compared.
const isCurrentSnapshot = (snap: object, proxyObject: object): boolean => {
  const current = snapshot(proxyObject) as object
  if (current === snap) {
    return true
  }
  const keys = Reflect.ownKeys(current)
  const nextKeys = Reflect.ownKeys(snap)
  return (
    keys.length === nextKeys.length &&
    keys.every((key, i) => {
      const a = Reflect.getOwnPropertyDescriptor(current, key)!
      const b = Reflect.getOwnPropertyDescriptor(snap, key)
      return (
        key === nextKeys[i] &&
        Object.is(a.value, b?.value) &&
        a.get === b?.get &&
        a.enumerable === b?.enumerable
      )
    })
  )
}

// `__proto__` is left out, since assigning it sets the prototype.
const keysOf = (obj: object): [key: string | symbol, isValue: boolean][] =>
  Reflect.ownKeys(obj).flatMap((key) => {
    const desc = Reflect.getOwnPropertyDescriptor(obj, key)!
    return desc.enumerable && key !== '__proto__'
      ? [[key, 'value' in desc]]
      : []
  })

const apply = (proxyObject: AnyObject, data: AnyObject): void => {
  // each object of `data` that is merged, with the proxies it went into
  const merged = new Map<object, Set<object>>()
  const copies = new Map<object, object>()
  // Collected first, so that an error found before them changes nothing.
  const writes: (() => void)[] = []

  // Copies data, so that an object of the caller never becomes state.
  const copy = (value: unknown): unknown => {
    if (!isData(value)) {
      return value
    }
    let result = copies.get(value) as AnyObject | undefined
    if (!result) {
      if (isSnapshot(value)) {
        assertNoCollection(value)
      }
      result = Array.isArray(value)
        ? // the length keeps the holes at the end
          new Array(value.length)
        : Object.create(Object.getPrototypeOf(value))
      copies.set(value, result!)
      for (const [key, isValue] of keysOf(value)) {
        // Defined, not assigned, so that no setter of a class runs.
        Object.defineProperty(
          result,
          key,
          isValue
            ? {
                value: copy(value[key]),
                writable: true,
                enumerable: true,
                configurable: true,
              }
            : Reflect.getOwnPropertyDescriptor(value, key)!,
        )
      }
    }
    return result
  }

  const merge = (target: AnyObject, next: AnyObject): void => {
    let targets = merged.get(next)
    if (!targets) {
      merged.set(next, (targets = new Set()))
    }
    if (targets.has(target)) {
      // a cycle
      return
    }
    targets.add(target)
    if (isSnapshot(next)) {
      if (isSnapshotOf(next, target) && isCurrentSnapshot(next, target)) {
        return
      }
      assertNoCollection(next)
    }
    // The length first, which drops the indices past it in one write.
    if (
      Array.isArray(target) &&
      Array.isArray(next) &&
      target.length !== next.length
    ) {
      writes.push(() => {
        Reflect.set(target, 'length', next.length)
      })
    }
    // A key that next has but doesn't enumerate is missing, as for the writes.
    for (const [key, isValue] of keysOf(target)) {
      if (isValue && !Reflect.getOwnPropertyDescriptor(next, key)?.enumerable) {
        writes.push(() => {
          Reflect.deleteProperty(target, key)
        })
      }
    }
    for (const [key, isValue] of keysOf(next)) {
      if (!isValue || hasAccessor(target, key)) {
        // Accessors are never written. The proxy has its own.
        continue
      }
      const value = next[key]
      const current = target[key]
      if (
        Object.is(current, value) &&
        (value !== undefined || hasOwn(target, key))
      ) {
        continue
      }
      if (
        isProxyObject(current) &&
        // not a proxy that the target inherits
        hasOwn(target, key) &&
        isData(value) &&
        Array.isArray(current) === Array.isArray(value) &&
        (isSnapshot(value)
          ? isSnapshotOf(value, current as object)
          : !isCollection(current as AnyObject)) &&
        // A proxy marked with ref after the target stored it is a child, as
        // the target's snapshot shows. Checked last, so that it is made then.
        (!unstable_isRef(current) ||
          holdsSnapshotOf(snapshot(target), key, current as object))
      ) {
        merge(current as AnyObject, value)
      } else {
        const copied = copy(value)
        writes.push(() => {
          Reflect.set(target, key, copied)
        })
      }
    }
  }

  merge(proxyObject, data)
  batchAsWrite(() => writes.forEach((write) => write()))
}

/**
 * Makes the data of a proxy equal to `next`, writing only what differs, so
 * that subscribers of unchanged values aren't notified. It notifies once.
 *
 * `next` can be plain data, a snapshot, or a value read from `useSnapshot`.
 * Its plain objects, arrays and snapshots are merged into the proxies that
 * are there, or copied, so they never become state. Any other value is
 * assigned as it is.
 *
 * A key that the proxy refuses to write or delete, such as a read-only one,
 * is skipped, and the rest applies.
 *
 * @example
 * import { proxy } from 'valtio'
 * import { applyChanges } from 'valtio/utils'
 *
 * const state = proxy({ user: { name: 'Ann', age: 30 } })
 * // writes only state.user.age
 * applyChanges(state, { user: { name: 'Ann', age: 31 } })
 */
export function applyChanges<T extends object>(
  proxyObject: T,
  next: T | Snapshot<T>,
): void {
  // A collection is written with its methods, and has no keys to merge.
  if (!isProxyObject(proxyObject) || isCollection(proxyObject)) {
    throw new Error(
      'applyChanges() requires a proxy as its first argument, and it cannot be a proxyMap or proxySet.',
    )
  }
  const data = next as AnyObject
  // A nested value of the other kind is replaced, but not the proxy itself.
  if (Array.isArray(proxyObject) !== Array.isArray(data)) {
    throw new Error(
      'applyChanges() cannot apply an array to an object, or an object to an array.',
    )
  }
  apply(proxyObject as AnyObject, data)
}
