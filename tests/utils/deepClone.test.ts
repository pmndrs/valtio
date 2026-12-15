import { describe, expect, it } from 'vitest'
import { proxy, ref, snapshot, unstable_isRef } from 'valtio'
import { deepClone } from 'valtio/utils'

describe('deepClone', () => {
  // Basic data types
  it('should handle primitive values', () => {
    expect(deepClone(42)).toBe(42)
    expect(deepClone('hello')).toBe('hello')
    expect(deepClone(true)).toBe(true)
    expect(deepClone(null)).toBe(null)
    expect(deepClone(undefined)).toBe(undefined)
  })

  it('should clone plain objects', () => {
    const original = { a: 1, b: 'string', c: true }
    const cloned = deepClone(original)

    expect(cloned).toEqual(original)
    expect(cloned).not.toBe(original) // Different reference
  })

  it('should clone nested objects', () => {
    const original = {
      a: 1,
      b: {
        c: 'string',
        d: {
          e: true,
        },
      },
    }
    const cloned = deepClone(original)

    expect(cloned).toEqual(original)
    expect(cloned.b).not.toBe(original.b) // Different reference for nested objects
    expect(cloned.b.d).not.toBe(original.b.d)
  })

  it('should clone arrays', () => {
    const original = [1, 2, [3, 4, [5, 6]]]
    const cloned = deepClone(original)

    expect(cloned).toEqual(original)
    expect(cloned).not.toBe(original)
    expect(cloned[2]).not.toBe(original[2])
  })

  // Valtio specific tests
  it('should clone proxy objects', () => {
    const original = proxy({ a: 1, b: 2 })
    const cloned = deepClone(original)

    expect(cloned).toEqual(original)
    expect(cloned).not.toBe(original)
  })

  it('should keep objects marked with ref by identity', () => {
    const inner = ref({ count: 0 })
    const original = { inner, nested: { inner } }
    const cloned = deepClone(original)

    expect(cloned.inner).toBe(inner)
    expect(cloned.nested.inner).toBe(inner)
  })

  it('should keep the objects a custom isRef selects, without marking them', () => {
    const inner = { count: 0 }
    const original = { inner, other: { count: 1 } }
    const cloned = deepClone(original, { isRef: (x) => x === inner })

    expect(cloned.inner).toBe(inner)
    expect(cloned.other).not.toBe(original.other)
    expect(cloned.other).toEqual(original.other)
    expect(unstable_isRef(inner)).toBe(false)
  })

  it('should throw for a function as its second argument', () => {
    const getRefSet = () => new WeakSet()
    expect(() => deepClone({}, getRefSet as any)).toThrow(
      'deepClone() no longer accepts a function',
    )
  })

  it('should copy a cycle once, pointing into the copy', () => {
    type Node = { name: string; self?: Node; children: Node[] }
    const original: Node = { name: 'root', children: [] }
    original.self = original
    original.children.push({ name: 'child', self: original, children: [] })
    const cloned = deepClone(original)

    expect(cloned).not.toBe(original)
    expect(cloned.self).toBe(cloned)
    expect(cloned.children[0]!.self).toBe(cloned)
    expect(cloned.children[0]).not.toBe(original.children[0])
  })

  it('should copy a cycle through a symbol key', () => {
    const key = Symbol()
    const original: Record<symbol, unknown> = {}
    original[key] = original
    const cloned = deepClone(original)

    expect(cloned).not.toBe(original)
    expect(cloned[key]).toBe(cloned)
  })

  it('should copy an array that contains itself', () => {
    const original: unknown[] = [1]
    original.push(original)
    const cloned = deepClone(original)

    expect(cloned).not.toBe(original)
    expect(cloned[0]).toBe(1)
    expect(cloned[1]).toBe(cloned)
  })

  it('should copy an object reached twice once', () => {
    const shared = { count: 0 }
    const original = { a: shared, b: [shared] }
    const cloned = deepClone(original)

    expect(cloned.a).not.toBe(shared)
    expect(cloned.b[0]).toBe(cloned.a)
  })

  it('should give a proxy of the copy one object where the original shares one', () => {
    const shared = { count: 0 }
    const state = proxy(deepClone({ a: shared, b: shared }))

    state.a.count++
    expect(state.b.count).toBe(1)
    expect(shared.count).toBe(0)
  })

  it('should share no copies between calls', () => {
    const shared = { count: 0 }
    const original = { a: shared, b: shared }
    const first = deepClone(original)
    const second = deepClone(original)

    expect(first.a).toBe(first.b)
    expect(second.a).toBe(second.b)
    expect(first.a).not.toBe(second.a)
  })

  it('should copy a proxy that contains itself into a plain object', () => {
    type State = { count: number; self?: State }
    const state = proxy<State>({ count: 0 })
    state.self = state
    const cloned = deepClone(state)

    expect(cloned).not.toBe(state)
    expect(cloned.self).toBe(cloned)
    cloned.count++
    expect(state.count).toBe(0)
  })

  it('should copy a snapshot of a cycle into an object that can go into a proxy', () => {
    type Step = { name: string; next?: Step }
    const first: Step = { name: 'draft' }
    const second: Step = { name: 'approval', next: first }
    first.next = second
    const state = proxy({ steps: [first, second], back: second })
    const snap = snapshot(state)
    const cloned = deepClone(snap)

    expect(cloned.back).toBe(cloned.steps[1])
    expect(cloned.steps[0]!.next!.next).toBe(cloned.steps[0])
    const copy = proxy(cloned)
    expect(copy.steps[1]!.next!.name).toBe('draft')
    expect(copy.steps[0]!.next!.next).toBe(copy.steps[0])
    expect(copy.back).toBe(copy.steps[1])
  })

  it('should keep an object marked with ref inside a cycle by identity', () => {
    const inner = ref({ count: 0 })
    type Node = { inner: { count: number }; self?: Node }
    const original: Node = { inner }
    original.self = original
    const cloned = deepClone(original)

    expect(cloned.self).toBe(cloned)
    expect(cloned.inner).toBe(inner)
  })
})
