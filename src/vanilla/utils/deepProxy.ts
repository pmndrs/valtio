import { isProxyObject, proxy, unstable_isRef } from '../../vanilla.js'
import type { Unstable_Enhancer as Enhancer } from '../../vanilla.js'
import { isProxyMap, proxyMap } from './proxyMap.js'
import { isProxySet, proxySet } from './proxySet.js'

const isObject = (x: unknown): x is object =>
  typeof x === 'object' && x !== null

/**
 * Deeply proxies an input while normalizing Maps/Sets into proxyMap/proxySet.
 * - Primitives are returned as-is.
 * - Objects for which isRef returns true aren't copied. By default, isRef
 *   returns true for the objects marked with ref(), which stay as they are. An
 *   object that a custom isRef selects but that isn't marked with ref() is
 *   returned as-is when it is the input. Where a copy holds it under a writable
 *   key, it is stored as proxy() stores any value: a proxy, or an object that
 *   isn't proxied when written into a proxy, such as a Date, a Map, or a
 *   snapshot of a proxyMap or a proxySet, is stored as it is; another snapshot
 *   throws, as it does when written into any proxy; and another object gets its
 *   proxy, made of the object itself, so writes through the state change it,
 *   and snapshots copy it. That object's contents aren't visited: the proxy()
 *   call that makes its proxy handles them as it handles the contents of any
 *   object, in place, and a Map or a Set in it isn't rebuilt as a proxyMap or a
 *   proxySet. Under a read-only key, a proxy is stored as it is too, and
 *   another object stays as it is, with its contents, in snapshots too. As a
 *   Map key, it stays as it is, since proxyMap doesn't proxy its keys, but as a
 *   Map value or a Set member, it is handled as under a writable key. Mark it
 *   with ref() to keep it as it is. A custom isRef replaces the default, so
 *   marked objects stay as they are only if it returns true for them too, for
 *   example by calling unstable_isRef.
 * - Map/proxyMap and Set/proxySet are rebuilt as proxyMap/proxySet, with their entries visited.
 * - An object, Map or Set that is reached more than once, also through a cycle, becomes one proxy.
 * - Arrays/objects are rebuilt recursively and wrapped with proxy().
 *
 * The options are an object, `{ isRef, unstable_enhancers }`. Each proxy,
 * proxyMap and proxySet that it makes gets `unstable_enhancers`. A function
 * given there, as `isRef` was given before, throws.
 */
export function unstable_deepProxy<T>(
  obj: T,
  deepProxyOptions?: {
    isRef?: (x: object) => boolean
    unstable_enhancers?: readonly Enhancer[]
  },
): T {
  if (typeof deepProxyOptions === 'function') {
    throw new Error(
      'unstable_deepProxy() takes an options object. Pass isRef as unstable_deepProxy(obj, { isRef }).',
    )
  }
  const isRef = deepProxyOptions?.isRef || unstable_isRef
  const enhancers = deepProxyOptions?.unstable_enhancers
  const options = enhancers && { unstable_enhancers: enhancers }
  // It works in three steps, so that proxy() sees every key of a copy, also
  // of one in a cycle, and links its children:
  // 1. visit() builds the copies of the objects (`targets`, children first).
  //    A Map or Set becomes an empty proxyMap or proxySet. A key back to a
  //    copy that is still being built gets a placeholder (`backRefs`). A
  //    read-only key that holds a copy or a proxy is writable until step 3,
  //    since proxy() leaves read-only keys as they are, so that it is stored
  //    and linked to its parent as any other key.
  // 2. The copies are proxied children first, each after its keys that hold a
  //    copy are set to its proxy, so proxy() doesn't go deep or check them
  //    again. Then the keys back are set through the proxies.
  // 3. The collections are filled, and those read-only keys are made
  //    read-only again, on the object, which keeps their links
  //    (`afterProxying`).
  const copies = new WeakMap<object, object>()
  const targets: object[] = []
  const isTarget = new WeakSet<object>()
  const visiting = new WeakSet<object>()
  const backRefs: [object, PropertyKey, object][] = []
  const afterProxying: (() => void)[] = []
  const toProxy = (x: unknown): unknown =>
    isObject(x) && isTarget.has(x) ? proxy(x, options) : x

  const visit = (value: unknown): unknown => {
    if (!isObject(value) || isRef(value)) return value

    const found = copies.get(value)
    if (found) return found

    if (value instanceof Set || isProxySet(value)) {
      const set = proxySet<unknown>(undefined, options)
      copies.set(value, set)
      const items: unknown[] = []
      for (const item of value as Iterable<unknown>) {
        items.push(visit(item))
      }
      afterProxying.push(() => items.forEach((item) => set.add(toProxy(item))))
      return set
    }

    if (value instanceof Map || isProxyMap(value)) {
      const map = proxyMap<unknown, unknown>(undefined, options)
      copies.set(value, map)
      const entries: [unknown, unknown][] = []
      for (const [k, v] of value as Iterable<[unknown, unknown]>) {
        entries.push([visit(k), visit(v)])
      }
      afterProxying.push(() =>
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
        const writableUntilProxied =
          !desc.writable &&
          isObject(next) &&
          (isTarget.has(next) || isProxyObject(next))
        const own = writableUntilProxied ? { ...desc, writable: true } : desc
        if (writableUntilProxied) {
          afterProxying.push(() =>
            Object.defineProperty(target, key, { writable: false }),
          )
        }
        if (own.writable && isObject(next) && visiting.has(next)) {
          Object.defineProperty(target, key, { ...own, value: undefined })
          backRefs.push([target, key, next])
        } else {
          Object.defineProperty(target, key, { ...own, value: next })
        }
      } else {
        Object.defineProperty(target, key, desc)
      }
    }

    visiting.delete(target)
    targets.push(target)
    return target
  }

  const root = visit(obj)
  targets.forEach((target) => {
    for (const key of Reflect.ownKeys(target)) {
      const desc = Reflect.getOwnPropertyDescriptor(target, key)
      if (desc && 'value' in desc && desc.writable && isObject(desc.value)) {
        if (isTarget.has(desc.value)) {
          Object.defineProperty(target, key, {
            ...desc,
            value: proxy(desc.value, options),
          })
        }
      }
    }
    proxy(target, options)
  })
  backRefs.forEach(([target, key, next]) => {
    ;(proxy(target) as Record<PropertyKey, unknown>)[key] = proxy(next)
  })
  afterProxying.forEach((run) => run())
  return toProxy(root) as T
}
