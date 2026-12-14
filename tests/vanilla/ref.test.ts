import { describe, expect, it, vi } from 'vitest'
import {
  isProxyObject,
  proxy,
  ref,
  snapshot,
  subscribe,
  unstable_isRef,
} from 'valtio'

describe('ref', () => {
  it('should return the same object it was given', () => {
    const obj = { count: 0 }
    expect(ref(obj)).toBe(obj)
  })

  it('should keep the object out of the proxy', () => {
    const inner = ref({ count: 0 })
    const state = proxy({ inner })
    expect(state.inner).toBe(inner)
    expect(isProxyObject(state.inner)).toBe(false)
  })

  it('should keep the same object identity in snapshots', () => {
    const inner = ref({ count: 0 })
    const state = proxy({ inner })
    expect(snapshot(state).inner).toBe(inner)
  })

  it('should not notify when the referenced object mutates', async () => {
    const state = proxy({ inner: ref({ count: 0 }) })
    const handler = vi.fn()
    subscribe(state, handler)

    state.inner.count += 1
    await Promise.resolve()
    expect(handler).toBeCalledTimes(0)
  })

  it('should not change the snapshot when the referenced object mutates', () => {
    const state = proxy({ inner: ref({ count: 0 }) })
    const snap1 = snapshot(state)
    state.inner.count += 1
    expect(snapshot(state)).toBe(snap1)
  })

  it('should notify when the ref itself is replaced', async () => {
    const state = proxy({ inner: ref({ count: 0 }) })
    const handler = vi.fn()
    subscribe(state, handler)

    state.inner = ref({ count: 1 })
    await Promise.resolve()
    expect(handler).toBeCalledTimes(1)
  })

  it('should apply to a proxy object marked as a ref', async () => {
    const inner = proxy({ count: 0 })
    const state = proxy({ inner: ref(inner) })
    const handler = vi.fn()
    subscribe(state, handler)

    inner.count += 1
    await Promise.resolve()
    expect(handler).toBeCalledTimes(0)
  })

  it('should keep arrays marked as refs unproxied', () => {
    const items = ref([{ count: 0 }])
    const state = proxy({ items })
    expect(state.items).toBe(items)
    expect(isProxyObject(state.items[0])).toBe(false)
  })

  it('should keep only the parent that a box holds a proxy in from tracking it', () => {
    const child = proxy({ count: 0 })
    const boxed = proxy({ child: ref({ current: child }) })
    const other = proxy({ child })
    const onBoxed = vi.fn()
    const onOther = vi.fn()
    subscribe(boxed, onBoxed)
    subscribe(other, onOther)

    child.count += 1
    expect(onBoxed).toBeCalledTimes(0)
    expect(onOther).toBeCalledTimes(1)
    expect(snapshot(boxed).child.current).toBe(child)
    expect(snapshot(other).child).toEqual({ count: 1 })
    expect(unstable_isRef(child)).toBe(false)
  })
})

describe('ref of a proxy that is already stored', () => {
  it('should keep tracking it where it is stored, in the snapshot too', () => {
    const state = proxy({ child: { count: 0 } })
    const handler = vi.fn()
    subscribe(state, handler)
    const child = ref(state.child)

    child.count += 1
    expect(handler).toBeCalledTimes(1)
    const snap = snapshot(state)
    expect(snap.child).toEqual({ count: 1 })
    expect(snap.child).not.toBe(child)
    expect(snap.child).toBe(snapshot(child))
  })

  it('should keep the snapshot while the proxy is unchanged', () => {
    const state = proxy({ child: { count: 0 } })
    const snap1 = snapshot(state)
    ref(state.child)
    expect(snapshot(state)).toBe(snap1)
    state.child.count += 1
    expect(snapshot(state)).not.toBe(snap1)
  })

  it('should keep tracking it in a parent made before the mark', () => {
    const child = proxy({ count: 0 })
    const before = proxy({ child })
    const handler = vi.fn()
    subscribe(before, handler)
    proxy({ child: ref(child) })

    child.count += 1
    expect(handler).toBeCalledTimes(1)
    expect(snapshot(before).child).toBe(snapshot(child))
  })

  it('should track it per parent, also when linked after the mark', () => {
    const child = proxy({ count: 0 })
    const before = proxy({ child })
    ref(child)
    const after = proxy({ child })
    const onBefore = vi.fn()
    const onAfter = vi.fn()
    subscribe(before, onBefore)
    subscribe(after, onAfter)

    child.count += 1
    expect(onBefore).toBeCalledTimes(1)
    expect(onAfter).toBeCalledTimes(0)
    expect(snapshot(before).child).toBe(snapshot(child))
    expect(snapshot(after).child).toBe(child)
  })

  it('should keep it as a ref where it is stored after the mark', () => {
    const state = proxy<{ child?: { count: number } }>({ child: { count: 0 } })
    const child = ref(state.child!)
    delete state.child
    state.child = child
    const handler = vi.fn()
    subscribe(state, handler)

    child.count += 1
    expect(handler).toBeCalledTimes(0)
    expect(snapshot(state).child).toBe(child)
  })
})

describe('unstable_isRef', () => {
  it('should be true for an object marked with ref', () => {
    const inner = ref({ count: 0 })
    const child = ref(proxy({ count: 0 }))
    expect(unstable_isRef(inner)).toBe(true)
    expect(unstable_isRef(child)).toBe(true)
    expect(isProxyObject(child)).toBe(true)
  })

  it('should be false for anything else', () => {
    const state = proxy({ nested: { count: 0 } })
    expect(unstable_isRef(state)).toBe(false)
    expect(unstable_isRef(state.nested)).toBe(false)
    expect(unstable_isRef(snapshot(state))).toBe(false)
    expect(unstable_isRef({})).toBe(false)
    expect(unstable_isRef(1)).toBe(false)
    expect(unstable_isRef(null)).toBe(false)
  })
})
