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
  // The copies are built first and proxied at the end, so that proxy() sees
  // every key of a copy, also of one in a cycle, and links its children.
  const copies = new WeakMap<object, object>()
  const targets = new WeakSet<object>()
  const later: (() => void)[] = []
  const toProxy = (x: unknown): unknown =>
    isObject(x) && targets.has(x) ? proxy(x) : x

  const visit = (value: unknown): unknown => {
    if (!isObject(value) || isRef(value)) return value

    const found = copies.get(value)
    if (found) return found

    // Normalize Sets and Maps into proxySet and proxyMap, which are filled
    // with the proxies of their entries at the end.
    if (value instanceof Set || isProxySet(value)) {
      const set = proxySet<unknown>()
      copies.set(value, set)
      const items = Array.from(value as Iterable<unknown>, visit)
      later.push(() => items.forEach((item) => set.add(toProxy(item))))
      return set
    }

    if (value instanceof Map || isProxyMap(value)) {
      const map = proxyMap<unknown, unknown>()
      copies.set(value, map)
      const entries = Array.from(
        value as Iterable<[unknown, unknown]>,
        ([k, v]) => [visit(k), visit(v)] as const,
      )
      later.push(() =>
        entries.forEach(([k, v]) => map.set(toProxy(k), toProxy(v))),
      )
      return map
    }

    const target: object = Array.isArray(value)
      ? []
      : Object.create(Object.getPrototypeOf(value))
    copies.set(value, target)
    targets.add(target)

    for (const key of Reflect.ownKeys(value)) {
      const desc = Reflect.getOwnPropertyDescriptor(value, key)
      if (!desc) continue // type guard to make sure we can access metadata
      if ('value' in desc) {
        const next = visit((value as Record<PropertyKey, unknown>)[key])
        if (desc.writable) {
          Object.defineProperty(target, key, { ...desc, value: next })
        } else {
          // proxy() leaves a read-only key as it is, so it gets the proxy
          later.push(() =>
            Object.defineProperty(target, key, {
              ...desc,
              value: toProxy(next),
            }),
          )
        }
      } else {
        Object.defineProperty(target, key, desc)
      }
    }

    return target
  }

  const root = visit(obj)
  later.forEach((run) => run())
  return toProxy(root) as T
}
