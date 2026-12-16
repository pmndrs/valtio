import {
  unstable_snapshotBrand as snapshotBrand,
  unstable_isRef,
} from '../../vanilla.js'

const isObject = (x: unknown): x is object =>
  typeof x === 'object' && x !== null

/**
 * Copies `obj` deeply. A copy of a snapshot isn't a snapshot, so it can be
 * put into state.
 *
 * An object reached more than once, also through a cycle, is copied once, so
 * the copy has the same shape. Objects for which `options.isRef` returns true
 * are kept as they are, by default those marked with `ref`. A copy of a
 * `proxyMap` holds the original keys. A copy of a `proxySet` keeps its lookup,
 * which isn't rebuilt for the copies of its members, so an object member is
 * found by the original, not by its copy. The methods that write of either
 * copy throw, so create a new one from its entries.
 *
 * @example
 * import { deepClone } from 'valtio/utils'
 * state.saved = deepClone(snapshot(state).draft)
 */
export function deepClone<T>(
  obj: T,
  options?: { isRef?: (x: object) => boolean },
): T {
  if (typeof options === 'function') {
    throw new Error(
      'deepClone() no longer accepts a function. Pass isRef as deepClone(obj, { isRef }).',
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
      if (key !== snapshotBrand) {
        copy[key] = visit((value as Record<PropertyKey, unknown>)[key])
      }
    })
    return copy
  }
  return visit(obj) as T
}
