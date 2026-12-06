import { proxy, unstable_isRef } from '../../vanilla.js'
import { isProxyMap, proxyMap } from './proxyMap.js'
import { isProxySet, proxySet } from './proxySet.js'

const isObject = (x: unknown): x is object =>
  typeof x === 'object' && x !== null

/**
 * Deeply proxies an input while normalizing Maps/Sets into proxyMap/proxySet.
 * - Primitives, and objects for which isRef returns true, are returned as-is.
 *   By default, those are the objects marked with ref().
 * - Map/proxyMap and Set/proxySet are rebuilt as proxyMap/proxySet, with their entries visited.
 * - An object, Map or Set that is reached more than once, also through a cycle, becomes one proxy.
 * - Arrays/objects are rebuilt recursively and wrapped with proxy().
 */
export function unstable_deepProxy<T>(
  obj: T,
  isRef: (x: object) => boolean = unstable_isRef,
): T {
  const memo = new WeakMap<object, unknown>()

  const visit = (value: unknown): unknown => {
    if (!isObject(value) || isRef(value)) return value

    const hit = memo.get(value)

    if (hit) return hit

    // Normalize Sets and Maps into proxySet and proxyMap. Each is memoized
    // before its entries are visited, so it can contain itself.
    if (value instanceof Set || isProxySet(value)) {
      const set = proxySet<unknown>()
      memo.set(value, set)
      for (const el of value as Iterable<unknown>) {
        set.add(visit(el))
      }
      return set
    }

    if (value instanceof Map || isProxyMap(value)) {
      const map = proxyMap<unknown, unknown>()
      memo.set(value, map)
      for (const [k, v] of value as Iterable<[unknown, unknown]>) {
        map.set(visit(k), visit(v))
      }
      return map
    }

    const target: object = Array.isArray(value)
      ? []
      : Object.create(Object.getPrototypeOf(value))
    memo.set(value, target)

    for (const key of Reflect.ownKeys(value)) {
      const desc = Reflect.getOwnPropertyDescriptor(value, key)
      if (!desc) continue // type guard to make sure we can access metadata
      if ('value' in desc) {
        const next = visit((value as Record<PropertyKey, unknown>)[key])
        Object.defineProperty(target, key, { ...desc, value: next })
      } else {
        Object.defineProperty(target, key, desc)
      }
    }

    return proxy(target)
  }

  return visit(obj) as T
}
