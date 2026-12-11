import { unstable_isRef } from '../../vanilla.js'
import { globalState } from '../internals.js'

const { snapshotBrand } = globalState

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
 * rebuilt for the copies of its objects.
 *
 * The options are an object, `{ isRef }`. A function given there, as `isRef`
 * was given before, throws.
 */
export function deepClone<T>(
  obj: T,
  options?: { isRef?: (x: object) => boolean },
): T {
  if (typeof options === 'function') {
    throw new Error(
      'deepClone() takes an options object. Pass isRef as deepClone(obj, { isRef }).',
    )
  }
  const isRef = options?.isRef || unstable_isRef
  const copies = new WeakMap<object, object>()
  const visit = (value: unknown): unknown => {
    if (!isObject(value) || isRef(value)) {
      return value
    }
    const found = copies.get(value)
    if (found) {
      return found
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
