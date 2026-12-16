import { useLayoutEffect } from 'react'
import { useSnapshot } from '../../react.js'

/**
 * Returns an object that reads from `useSnapshot` during render, and from the
 * proxy elsewhere, such as in callbacks, which can write to it. The object is
 * new on each render, and the objects under it stay the same until they
 * change. It might not work with React Compiler.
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
  const tracked = useSnapshot(proxy) as T

  // A variable per render, not a ref, so that the object of a committed render
  // reads from the proxy even while a later render runs.
  let isRendering = true
  // eslint-disable-next-line react-hooks/immutability
  useLayoutEffect(() => {
    // eslint-disable-next-line react-hooks/immutability, react-hooks/exhaustive-deps
    isRendering = false
  })

  return new Proxy(proxy, {
    get(target, key) {
      return isRendering ? tracked[key as keyof T] : target[key as keyof T]
    },
  })
}
