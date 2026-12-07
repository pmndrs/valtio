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
  const targets: object[] = []
  const isTarget = new WeakSet<object>()
  const visiting = new WeakSet<object>()
  const backRefs: [object, PropertyKey, object][] = []
  const later: (() => void)[] = []
  const toProxy = (x: unknown): unknown =>
    isObject(x) && isTarget.has(x) ? proxy(x) : x

  const visit = (value: unknown): unknown => {
    if (!isObject(value) || isRef(value)) return value

    const found = copies.get(value)
    if (found) return found

    // Normalize Sets and Maps into proxySet and proxyMap, which are filled
    // with the proxies of their entries at the end.
    if (value instanceof Set || isProxySet(value)) {
      const set = proxySet<unknown>()
      copies.set(value, set)
      const items: unknown[] = []
      for (const item of value as Iterable<unknown>) {
        items.push(visit(item))
      }
      later.push(() => items.forEach((item) => set.add(toProxy(item))))
      return set
    }

    if (value instanceof Map || isProxyMap(value)) {
      const map = proxyMap<unknown, unknown>()
      copies.set(value, map)
      const entries: [unknown, unknown][] = []
      for (const [k, v] of value as Iterable<[unknown, unknown]>) {
        entries.push([visit(k), visit(v)])
      }
      later.push(() =>
        entries.forEach(([k, v]) => map.set(toProxy(k), toProxy(v))),
      )
      return map
    }

    const target: object = Array.isArray(value)
      ? []
      : Object.create(Object.getPrototypeOf(value))
    copies.set(value, target)
    isTarget.add(target)
    visiting.add(target)

    for (const key of Reflect.ownKeys(value)) {
      const desc = Reflect.getOwnPropertyDescriptor(value, key)
      if (!desc) continue // type guard to make sure we can access metadata
      if ('value' in desc) {
        const next = visit((value as Record<PropertyKey, unknown>)[key])
        if (desc.writable && isObject(next) && visiting.has(next)) {
          // A key back to a copy that is still being built keeps its place,
          // and is set once the copies are proxied, so proxy() doesn't go deep.
          Object.defineProperty(target, key, { ...desc, value: undefined })
          backRefs.push([target, key, next])
        } else if (desc.writable || !isObject(next)) {
          Object.defineProperty(target, key, { ...desc, value: next })
        } else {
          // A read-only key keeps its place, and gets the proxy at the end,
          // since proxy() leaves such a key as it is.
          Object.defineProperty(target, key, {
            ...desc,
            value: next,
            configurable: true,
          })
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

    // after its children, so that they are proxied first, below
    visiting.delete(target)
    targets.push(target)
    return target
  }

  const root = visit(obj)
  // Children are proxied before their parents, so each key that holds a copy
  // is set to its proxy before its parent is proxied. proxy() then finds the
  // children proxied and doesn't go deep or check them again, which also keeps
  // an object that it wouldn't proxy itself, such as an iterable one, proxied.
  // Collections are filled after that.
  targets.forEach((target) => {
    for (const key of Reflect.ownKeys(target)) {
      const desc = Reflect.getOwnPropertyDescriptor(target, key)
      if (desc && 'value' in desc && desc.writable && isObject(desc.value)) {
        if (isTarget.has(desc.value)) {
          Object.defineProperty(target, key, {
            ...desc,
            value: proxy(desc.value),
          })
        }
      }
    }
    proxy(target)
  })
  backRefs.forEach(([target, key, next]) => {
    ;(proxy(target) as Record<PropertyKey, unknown>)[key] = proxy(next)
  })
  later.forEach((run) => run())
  return toProxy(root) as T
}
