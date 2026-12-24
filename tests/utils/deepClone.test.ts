import { runInNewContext } from 'node:vm'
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

  it('should copy a Date, a RegExp, a typed array, a Map and a Set into new ones', () => {
    const key = { id: 1 }
    const value = { n: 1 }
    const state = proxy({
      at: new Date(0),
      pattern: /a/gi,
      bytes: new Uint8Array([1, 2]),
      map: new Map([[key, value]]),
      set: new Set([value]),
    })
    const cloned = deepClone(snapshot(state))

    expect(cloned.at).not.toBe(state.at)
    expect(cloned.at.getTime()).toBe(0)
    expect(cloned.pattern).not.toBe(state.pattern)
    expect(cloned.pattern.test('A')).toBe(true)
    cloned.bytes[0] = 9
    expect([...state.bytes]).toEqual([1, 2])
    expect([...cloned.bytes]).toEqual([9, 2])
    expect(cloned.map).not.toBe(state.map)
    expect(cloned.map.get(key)).toEqual({ n: 1 })
    expect(cloned.map.get(key)).not.toBe(value)
    expect(cloned.set).not.toBe(state.set)
    expect([...cloned.set]).toEqual([{ n: 1 }])
    expect(cloned.set.has(value)).toBe(false)
  })

  it('should copy a Buffer without sharing its memory', () => {
    const source = Buffer.from([1, 2])
    const cloned = deepClone({ source })

    cloned.source[0] = 9
    expect([...source]).toEqual([1, 2])
    expect(Buffer.isBuffer(cloned.source)).toBe(true)
  })

  it('should keep the prototype of a subclass of a built-in', () => {
    class Day extends Date {
      label() {
        return `day ${this.getTime()}`
      }
    }
    class Pattern extends RegExp {}
    class Registry extends Map<string, number> {}
    class Tags extends Set<string> {}
    const original = {
      day: new Day(0),
      pattern: new Pattern('a', 'i'),
      registry: new Registry([['a', 1]]),
      tags: new Tags(['a']),
    }
    const cloned = deepClone(original)

    expect(cloned.day).not.toBe(original.day)
    expect(cloned.day).toBeInstanceOf(Day)
    expect(cloned.day.label()).toBe('day 0')
    expect(cloned.pattern).toBeInstanceOf(Pattern)
    expect(cloned.pattern.test('A')).toBe(true)
    expect(cloned.registry).toBeInstanceOf(Registry)
    expect(cloned.registry.get('a')).toBe(1)
    expect(cloned.tags).toBeInstanceOf(Tags)
    expect(cloned.tags.has('a')).toBe(true)
  })

  it('should fill the copy of a subclass of a Map or a Set without its methods', () => {
    class Logged extends Map<string, number> {
      #log: string[] = []
      override set(key: string, value: number) {
        this.#log.push(key)
        return super.set(key, value)
      }
    }
    class Counted extends Set<string> {
      count = 0
      override add(value: string) {
        this.count++
        return super.add(value)
      }
    }
    const logged = new Logged()
    logged.set('a', 1)
    const counted = new Counted()
    counted.add('a')
    const cloned = deepClone({ logged, counted })

    expect(cloned.logged).toBeInstanceOf(Logged)
    expect(cloned.logged.size).toBe(1)
    expect(cloned.counted).toBeInstanceOf(Counted)
    expect(Object.keys(cloned.counted)).toEqual([])
  })

  it('should copy a cycle through a native Map and Set', () => {
    const map = new Map<string, unknown>()
    const set = new Set<unknown>([map])
    map.set('set', set)
    const cloned = deepClone(map)

    expect(cloned).not.toBe(map)
    const clonedSet = cloned.get('set') as Set<unknown>
    expect(clonedSet).not.toBe(set)
    expect(clonedSet.has(cloned)).toBe(true)
  })

  it('should copy the time of a Date subclass that overrides getTime', () => {
    class Shifted extends Date {
      override getTime() {
        return super.getTime() + 1000
      }
    }
    const cloned = deepClone({ at: new Shifted(0) })

    expect(cloned.at.getTime()).toBe(1000)
  })

  it('should keep the prototype of a typed array whose slice makes another class', () => {
    class Bytes extends Uint8Array {
      static get [Symbol.species]() {
        return Uint8Array
      }
      sum() {
        return this.reduce((a, b) => a + b, 0)
      }
    }
    const cloned = deepClone({ bytes: new Bytes([1, 2]) })

    expect(cloned.bytes).toBeInstanceOf(Bytes)
    expect(cloned.bytes.sum()).toBe(3)
  })

  it('should copy a typed array and an ArrayBuffer without their species or slice', () => {
    class Words extends Uint16Array {
      static get [Symbol.species]() {
        return Uint8Array
      }
    }
    class Shared extends ArrayBuffer {
      override slice() {
        return this
      }
    }
    const words = new Words([256, 511])
    const shared = new Shared(1)
    const cloned = deepClone({ words, shared })

    expect(cloned.words).toBeInstanceOf(Words)
    expect([...cloned.words]).toEqual([256, 511])
    expect(cloned.words.buffer).not.toBe(words.buffer)
    expect(cloned.shared).toBeInstanceOf(Shared)
    expect(cloned.shared).not.toBe(shared)
    new Uint8Array(cloned.shared)[0] = 1
    expect(new Uint8Array(shared)[0]).toBe(0)
  })

  it('should read a Map and a Set without their forEach', () => {
    class Registry extends Map<string, number> {
      override forEach(): void {
        throw new Error('forEach')
      }
    }
    class Tags extends Set<string> {
      override forEach(): void {}
    }
    const cloned = deepClone({
      registry: new Registry([['a', 1]]),
      tags: new Tags(['a']),
    })

    expect(cloned.registry.get('a')).toBe(1)
    expect(cloned.tags.has('a')).toBe(true)
  })

  it('should throw for an ArrayBuffer without its internal data', () => {
    const buffer = new Proxy(new ArrayBuffer(4), {
      get: (target, key) =>
        key === 'slice' ? () => new ArrayBuffer(4) : Reflect.get(target, key),
    })
    expect(() => deepClone({ buffer })).toThrow()
  })

  it('should copy a typed array of another realm', () => {
    const bytes = runInNewContext('new Uint8Array([1, 2])') as Uint8Array
    const cloned = deepClone({ bytes })

    cloned.bytes[0] = 9
    expect([...bytes]).toEqual([1, 2])
    expect([...cloned.bytes]).toEqual([9, 2])
  })

  it('should keep a DataView, which a proxy stores as it is', () => {
    const state = proxy({ view: new DataView(new ArrayBuffer(2)) })
    state.view.setInt8(0, 5)
    const cloned = deepClone(snapshot(state))

    expect(cloned.view).toBe(state.view)
    const restored = proxy(cloned)
    expect(restored.view.getInt8(0)).toBe(5)
  })

  it('should keep other built-ins as they are', () => {
    const original = {
      promise: Promise.resolve(1),
      error: new Error('failed'),
      weak: new WeakMap(),
    }
    const cloned = deepClone(original)

    expect(cloned.promise).toBe(original.promise)
    expect(cloned.error).toBe(original.error)
    expect(cloned.weak).toBe(original.weak)
  })

  it('should keep a getter, so that a proxy of a copy stays computed', () => {
    const state = proxy({
      items: [1],
      get count() {
        return this.items.length
      },
    })
    const restored = proxy(deepClone(snapshot(state)))
    restored.items.push(2)

    expect(restored.count).toBe(2)
  })

  it('should make the keys of a copy writable, keeping which are enumerable', () => {
    const state = proxy({ items: [1] })
    Object.defineProperty(state, 'hidden', { value: 1, writable: true })
    const cloned = deepClone(snapshot(state)) as typeof state & {
      hidden: number
    }
    cloned.items.push(2)
    cloned.hidden = 2

    expect(cloned.items).toEqual([1, 2])
    expect(cloned.hidden).toBe(2)
    expect(Object.keys(cloned)).toEqual(['items'])
  })

  it('should type a copy of a snapshot so that it can go back into the state', () => {
    type UserId = string & { __brand: 'UserId' }
    const owner = 'ann' as UserId
    const state = proxy({
      draft: { items: [1], owner },
      saved: { items: [2], owner },
    })
    state.draft = deepClone(snapshot(state).saved)
    state.draft.items.push(3)

    expect(state.draft.items).toEqual([2, 3])
    expect(state.saved.items).toEqual([2])
  })

  it('should copy an own __proto__ key as a key, not as the prototype', () => {
    const original = JSON.parse('{"__proto__": { "admin": true }}')
    const cloned = deepClone(original)

    expect(Object.getPrototypeOf(cloned)).toBe(Object.prototype)
    expect(cloned.admin).toBeUndefined()
    expect(Object.hasOwn(cloned, '__proto__')).toBe(true)
  })
})
