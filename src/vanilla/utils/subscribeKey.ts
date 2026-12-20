import { subscribe } from '../../vanilla.js'

const hasGetter = (obj: object, key: string | symbol): boolean => {
  for (let o: object | null = obj; o; o = Object.getPrototypeOf(o)) {
    if (Reflect.getOwnPropertyDescriptor(o, key)?.get) {
      return true
    }
  }
  return false
}

/**
 * Calls `callback` with the new value when the value under one key of a proxy
 * changes, compared with `Object.is`. Returns a function that unsubscribes.
 *
 * A write inside an object under the key doesn't change the value, so it
 * doesn't call it. As with `subscribe`, the callback runs synchronously. Use
 * `batch` to group writes.
 *
 * The key is a string, a symbol or a number, such as an array index, which is
 * turned into a string. Another value throws.
 *
 * @example
 * import { subscribeKey } from 'valtio/utils'
 * subscribeKey(state, 'count', (v) => console.log('state.count has changed to', v))
 */
export function subscribeKey<T extends object, K extends keyof T>(
  proxyObject: T,
  key: K,
  callback: (value: T[K]) => void,
): () => void {
  // eslint-disable-next-line prefer-rest-params
  if (typeof arguments[3] === 'boolean') {
    throw new Error(
      'subscribeKey() no longer accepts notifyInSync. It is synchronous. Use batch() to group notifications.',
    )
  }
  if (
    typeof key !== 'string' &&
    typeof key !== 'symbol' &&
    typeof key !== 'number'
  ) {
    throw new Error(
      'subscribeKey() requires a key that is a string, a symbol or a number',
    )
  }
  const propertyKey =
    typeof key === 'number' ? String(key) : (key as string | symbol)
  let prevValue = proxyObject[key]
  return subscribe(
    proxyObject,
    () => {
      const nextValue = proxyObject[key]
      if (!Object.is(prevValue, nextValue)) {
        callback((prevValue = nextValue))
      }
    },
    // A getter can read any key, so it needs every write in the subtree.
    hasGetter(proxyObject, propertyKey) ? undefined : { keys: [propertyKey] },
  )
}
