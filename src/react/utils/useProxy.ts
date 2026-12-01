import { useLayoutEffect } from 'react'
import { useSnapshot } from '../../react.js'

/**
 * useProxy
 *
 * Takes a proxy and returns a new proxy which you can use in both react render
 * and in callbacks. The root reference is replaced on every render, but the
 * keys (and subkeys) below it are stable until they're intentionally mutated.
 * For the best ergonomics, you can export a custom hook from your store, so you
 * don't have to figure out a separate name for the hook reference. E.g.:
 *
 * @example
 * export const store = proxy(initialState)
 * export const useStore = () => useProxy(store)
 * // in the component file:
 * function Cmp() {
 *   const store = useStore()
 *   return <button onClick={() => {store.count++}}>{store.count}</button>
 * }
 *
 */
export function useProxy<T extends object>(proxy: T): T {
  // eslint-disable-next-line prefer-rest-params
  if (arguments[1] !== undefined) {
    throw new Error(
      'useProxy() no longer accepts an options argument. Updates are synchronous.',
    )
  }
  // A component that reads no key subscribes to nothing.
  const tracked = useSnapshot(proxy) as T

  let isRendering = true
  // eslint-disable-next-line react-hooks/immutability
  useLayoutEffect(() => {
    // This is an intentional hack
    // It might not work with React Compiler
    // eslint-disable-next-line react-hooks/immutability, react-hooks/exhaustive-deps
    isRendering = false
  })

  return new Proxy(proxy, {
    get(target, key) {
      return isRendering ? tracked[key as keyof T] : target[key as keyof T]
    },
  })
}
