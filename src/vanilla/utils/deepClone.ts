import { unstable_getInternalStates, unstable_isRef } from '../../vanilla.js'

const { snapshotBrand } = unstable_getInternalStates()

const isObject = (x: unknown): x is object =>
  typeof x === 'object' && x !== null

/**
 * Creates a deep clone of an object.
 *
 * Objects for which `isRef` returns true are kept by reference, and not
 * traversed. By default, those are the objects marked with `ref`.
 *
 * An object that is reached more than once, also through a cycle, is copied
 * once, so the copy has the same shape.
 *
 * A `proxyMap` or `proxySet` is copied with its internal data, which isn't
 * rebuilt for the copies of its objects. Use `unstable_deepProxy` to rebuild
 * them.
 */
export function deepClone<T>(
  obj: T,
  isRef: (x: object) => boolean = unstable_isRef,
): T {
  const copies = new WeakMap<object, unknown>()
  const visit = (value: unknown): unknown => {
    if (!isObject(value) || isRef(value)) {
      return value
    }
    if (copies.has(value)) {
      return copies.get(value)
    }
    const copy: Record<PropertyKey, unknown> = Array.isArray(value)
      ? []
      : Object.create(Object.getPrototypeOf(value))
    copies.set(value, copy)
    Reflect.ownKeys(value).forEach((key) => {
      // A clone of a snapshot isn't a snapshot, so it can go into state.
      if (key !== snapshotBrand) {
        copy[key] = visit((value as Record<PropertyKey, unknown>)[key])
      }
    })
    return copy
  }
  return visit(obj) as T
}
