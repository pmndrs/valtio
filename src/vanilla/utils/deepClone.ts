import {
  unstable_snapshotBrand as snapshotBrand,
  unstable_isRef,
} from '../../vanilla.js'

type AnyFunction = (...args: any[]) => any

type Primitive = string | number | boolean | null | undefined | symbol | bigint

type SnapshotIgnore =
  | Date
  | Map<any, any>
  | Set<any>
  | WeakMap<any, any>
  | WeakSet<any>
  | Error
  | RegExp
  | AnyFunction
  | Primitive

// Snapshot without readonly, so that a copy of a snapshot can go into state.
type Writable<T> = T extends SnapshotIgnore
  ? T
  : T extends object
    ? { -readonly [K in keyof T]: Writable<T[K]> }
    : T

const isObject = (x: unknown): x is object =>
  typeof x === 'object' && x !== null

const hasOwn = (obj: object, key: string | symbol): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key)

// The name of a typed array, also of another realm, or undefined otherwise.
const typedArrayTag: (this: object) => string | undefined =
  Reflect.getOwnPropertyDescriptor(
    Object.getPrototypeOf(Uint8Array.prototype),
    Symbol.toStringTag,
  )!.get!

const getTime = Date.prototype.getTime
// Reads the internal data, so it throws for an object that isn't a buffer.
const byteLengthOfBuffer: (this: object) => number =
  Reflect.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')!.get!
const forEachOfMap = Map.prototype.forEach
const forEachOfSet = Set.prototype.forEach

// Set after copying with the base class, so that no method of a subclass runs.
const withProto = <T extends object>(copy: T, x: object): T =>
  Object.setPrototypeOf(copy, Object.getPrototypeOf(x))

const typedArrays = globalThis as unknown as Record<
  string,
  new (x: object) => object
>

// A built-in can't be copied key by key. A Map and a Set are left to the
// caller, which visits what they hold.
export const copyBuiltIn = (x: object): object | undefined => {
  const typedArray = typedArrayTag.call(x)
  return x instanceof Date
    ? withProto(new Date(getTime.call(x)), x)
    : x instanceof RegExp
      ? withProto(new RegExp(x), x)
      : x instanceof ArrayBuffer
        ? withProto(
            new Uint8Array(new Uint8Array(x, 0, byteLengthOfBuffer.call(x)))
              .buffer,
            x,
          )
        : typedArray
          ? withProto(new typedArrays[typedArray]!(x), x)
          : x instanceof WeakMap ||
              x instanceof WeakSet ||
              x instanceof Error ||
              x instanceof Number ||
              x instanceof String ||
              x instanceof DataView ||
              x instanceof Promise
            ? x
            : undefined
}

/**
 * Copies `obj` deeply. A copy of a snapshot isn't a snapshot, so it can be
 * put into state, and its type is writable.
 *
 * An object reached more than once, also through a cycle, is copied once, so
 * the copy has the same shape. Objects for which `options.isRef` returns true
 * are kept as they are, by default those marked with `ref`. A `Date`, a
 * `RegExp`, an `ArrayBuffer`, a typed array, a `Map` and a `Set` are copied
 * into new ones with the same prototype, so a subclass stays one, with the
 * keys of a `Map` kept as they are. Their other own properties aren't copied,
 * so a `RegExp` starts at a `lastIndex` of 0, and the copy of a subclass
 * doesn't get the values of the original's fields. A typed array gets memory
 * of its own, so two that shared a buffer no longer do. A `Promise`, an `Error`, a `WeakMap`, a `WeakSet`, a `DataView`
 * and a boxed number or string are kept as they are. Another object is copied
 * with its prototype and its own keys, and a key that holds a value is
 * writable. So is another built-in, such as a boxed boolean or a
 * `SharedArrayBuffer`, whose methods then throw, so mark it with `ref` to keep
 * it. A getter stays a getter, and one copied from a snapshot has no setter,
 * since a snapshot leaves setters out.
 *
 * The type of the copy is writable deeply, which TypeScript can only
 * approximate: a getter without a setter and an object kept as it is, such as
 * a frozen one marked with `ref`, are typed as writable too.
 *
 * A copy of a `proxyMap` holds the original keys. A copy of a `proxySet` keeps
 * its lookup, which isn't rebuilt for the copies of its members, so an object
 * member is found by the original, not by its copy. The methods that write of
 * either copy throw, so create a new one from its entries.
 *
 * @example
 * import { deepClone } from 'valtio/utils'
 * state.saved = deepClone(snapshot(state).draft)
 */
export function deepClone<T>(
  obj: T,
  options?: { isRef?: (x: object) => boolean },
): Writable<T> {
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
    const builtIn = copyBuiltIn(value)
    if (builtIn) {
      copies.set(value, builtIn)
      return builtIn
    }
    if (value instanceof Map) {
      const map = new Map()
      copies.set(value, map)
      forEachOfMap.call(value, (v, k) => map.set(k, visit(v)))
      return withProto(map, value)
    }
    if (value instanceof Set) {
      const set = new Set()
      copies.set(value, set)
      forEachOfSet.call(value, (v) => set.add(visit(v)))
      return withProto(set, value)
    }
    const copy: object = Array.isArray(value)
      ? // the length keeps the holes at the end
        new Array(value.length)
      : Object.create(Object.getPrototypeOf(value))
    copies.set(value, copy)
    for (const key of Reflect.ownKeys(value)) {
      const desc = Reflect.getOwnPropertyDescriptor(value, key)
      // An array's length is the copy's own already.
      if (!desc || key === snapshotBrand || hasOwn(copy, key)) {
        continue
      }
      const own = { ...desc, configurable: true }
      if ('value' in own) {
        own.value = visit((value as Record<PropertyKey, unknown>)[key])
        own.writable = true
      }
      // Defined, not assigned, so that `__proto__` stays a key and no setter
      // of a class runs.
      Object.defineProperty(copy, key, own)
    }
    return copy
  }
  return visit(obj) as Writable<T>
}
