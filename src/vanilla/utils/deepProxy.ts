import { isProxyObject, proxy, unstable_isRef } from '../../vanilla.js'
import type { Unstable_Enhancer as Enhancer } from '../../vanilla.js'
import { copyBuiltIn } from './deepClone.js'
import { isProxyMap, proxyMap } from './proxyMap.js'
import { isProxySet, proxySet } from './proxySet.js'

const isObject = (x: unknown): x is object =>
  typeof x === 'object' && x !== null

/**
 * Copies `obj` deeply into proxies. A `Map` or a `proxyMap` becomes a
 * `proxyMap`, and a `Set` or a `proxySet` a `proxySet`. A `Date`, a
 * `RegExp`, an `ArrayBuffer` and a typed array are copied into new ones with
 * the same prototype and without their other own properties, such as the
 * fields of a subclass, and a typed array gets memory of its own. A `Promise`, an `Error`, a `WeakMap`, a
 * `WeakSet`, a `DataView` and a boxed number or string are kept as they are.
 *
 * An object reached more than once, also through a cycle, becomes one proxy.
 * Objects for which `options.isRef` returns true aren't copied, by default
 * those marked with `ref`. A custom `isRef` replaces the default, so call
 * `unstable_isRef` in it to leave those uncopied too. Under a writable key, an
 * uncopied object is stored as `proxy` stores any value: an object that
 * `proxy` stores as it is, such as a `Date`, a `Map` or a snapshot of a
 * `proxyMap`, stays as it is, another snapshot throws, and another object
 * gets a proxy, made of the object itself.
 *
 * Each proxy, `proxyMap` and `proxySet` that it makes gets
 * `options.unstable_enhancers`.
 *
 * @example
 * import { unstable_deepProxy } from 'valtio/utils'
 * const state = unstable_deepProxy({ tags: new Set(['a']), byId: new Map() })
 */
export function unstable_deepProxy<T>(
  obj: T,
  options?: {
    isRef?: (x: object) => boolean
    unstable_enhancers?: readonly Enhancer[]
  },
): T {
  if (typeof options === 'function') {
    throw new Error(
      'unstable_deepProxy() no longer accepts a function. Pass isRef as unstable_deepProxy(obj, { isRef }).',
    )
  }
  const isRef = options?.isRef || unstable_isRef
  const enhancers = options?.unstable_enhancers
  const proxyOptions = enhancers && { unstable_enhancers: enhancers }
  // Built first and proxied after, so that proxy() sees every key of a cycle.
  const copies = new WeakMap<object, object>()
  const targets: object[] = []
  const isTarget = new WeakSet<object>()
  const visiting = new WeakSet<object>()
  const backRefs: [object, PropertyKey, object][] = []
  const afterProxying: (() => void)[] = []
  const toProxy = (x: unknown): unknown =>
    isObject(x) && isTarget.has(x) ? proxy(x, proxyOptions) : x

  const visit = (value: unknown): unknown => {
    if (!isObject(value) || isRef(value)) {
      return value
    }

    const found = copies.get(value)
    if (found) {
      return found
    }

    const builtIn = copyBuiltIn(value)
    if (builtIn) {
      copies.set(value, builtIn)
      return builtIn
    }

    if (value instanceof Set || isProxySet(value)) {
      const set = proxySet<unknown>(undefined, proxyOptions)
      copies.set(value, set)
      const items: unknown[] = []
      for (const item of value as Iterable<unknown>) {
        items.push(visit(item))
      }
      afterProxying.push(() => items.forEach((item) => set.add(toProxy(item))))
      return set
    }

    if (value instanceof Map || isProxyMap(value)) {
      const map = proxyMap<unknown, unknown>(undefined, proxyOptions)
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
      if (!desc) {
        continue
      }
      if ('value' in desc) {
        const next = visit((value as Record<PropertyKey, unknown>)[key])
        // writable until proxied, since proxy() skips a read-only key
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
        // a key back to a copy that is still being built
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
  // Children first, so that proxy() doesn't go deep or check them again.
  targets.forEach((target) => {
    for (const key of Reflect.ownKeys(target)) {
      const desc = Reflect.getOwnPropertyDescriptor(target, key)
      if (desc && 'value' in desc && desc.writable && isObject(desc.value)) {
        if (isTarget.has(desc.value)) {
          Object.defineProperty(target, key, {
            ...desc,
            value: proxy(desc.value, proxyOptions),
          })
        }
      }
    }
    proxy(target, proxyOptions)
  })
  backRefs.forEach(([target, key, next]) => {
    ;(proxy(target) as Record<PropertyKey, unknown>)[key] = proxy(next)
  })
  afterProxying.forEach((run) => run())
  return toProxy(root) as T
}
