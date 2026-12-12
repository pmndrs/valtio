import { describe, expect, it, vi } from 'vitest'
import { batch, isProxyObject, proxy, ref, snapshot, subscribe } from 'valtio'

describe('proxy creation', () => {
  it('should default to an empty object', () => {
    const state = proxy()
    expect(snapshot(state)).toEqual({})
  })

  it('should throw when the base is not an object', () => {
    expect(() => proxy(1 as any)).toThrow('object required')
    expect(() => proxy('a' as any)).toThrow('object required')
    expect(() => proxy(null as any)).toThrow('object required')
  })

  it('should treat an explicit undefined as no argument', () => {
    expect(snapshot(proxy(undefined))).toEqual({})
  })

  it('should return the same proxy for a base object it already proxied', () => {
    const base = { count: 0 }
    expect(proxy(base)).toBe(proxy(base))
  })

  it('should wrap an existing proxy again rather than returning it', () => {
    const state = proxy({ count: 0 })
    const wrapped = proxy(state)
    expect(wrapped).not.toBe(state)
    expect(wrapped.count).toBe(0)
  })

  it.each([
    [
      'transparent Proxy',
      (state: { count: number }): typeof state => new Proxy(state, {}),
    ],
    ['Valtio proxy', (state: { count: number }): typeof state => proxy(state)],
    [
      'nested Valtio proxy',
      (state: { count: number }): typeof state => proxy(proxy(state)),
    ],
  ] as const)(
    'should notify the original proxy through a wrapper (%s)',
    (_name, wrap) => {
      const state = proxy({ count: 0 })
      const wrapped = wrap(state)
      const handler = vi.fn()
      const unsubscribe = subscribe(state, handler)
      const snap = snapshot(state)

      wrapped.count = 1

      expect(state.count).toBe(1)
      expect(snapshot(state).count).toBe(1)
      expect(snap.count).toBe(0)
      expect(handler).toHaveBeenCalledTimes(1)
      unsubscribe()
    },
  )

  it('should proxy and track children assigned through a transparent wrapper', () => {
    const state = proxy({ child: { count: 0 } })
    const wrapped = new Proxy(state, {})
    const handler = vi.fn()
    const unsubscribe = subscribe(state, handler)
    snapshot(state)

    wrapped.child = { count: 1 }
    expect(snapshot(state).child.count).toBe(1)
    state.child.count = 2
    expect(snapshot(state).child.count).toBe(2)
    expect(handler).toHaveBeenCalledTimes(2)
    unsubscribe()
  })
})

describe('proxy nested values', () => {
  // Preserve JavaScript replacement semantics, including own keys and aliases.
  it('should proxy nested objects present at creation', () => {
    const state = proxy({ nested: { count: 0 } })
    expect(isProxyObject(state.nested)).toBe(true)
  })

  it('should proxy objects assigned after creation', () => {
    const state = proxy<{ nested?: { count: number } }>({})
    state.nested = { count: 0 }
    expect(isProxyObject(state.nested)).toBe(true)
  })

  it('should replace an existing proxy with a raw object', () => {
    const state = proxy<{
      nested: { count: number; removed?: boolean; added?: boolean }
    }>({ nested: { count: 0, removed: true } })
    const nested = state.nested

    state.nested = { count: 1, added: true }

    expect(state.nested).not.toBe(nested)
    expect(nested).toEqual({ count: 0, removed: true })
    expect(snapshot(state.nested)).toEqual({ count: 1, added: true })
  })

  it('should respect the set receiver when replacing', () => {
    const state = proxy({ nested: { count: 0 } })
    const nested = state.nested
    const derived = Object.create(state) as typeof state

    derived.nested = { count: 1 }

    expect(Object.prototype.hasOwnProperty.call(derived, 'nested')).toBe(true)
    expect(derived.nested.count).toBe(1)
    expect(state.nested).toBe(nested)
    expect(state.nested.count).toBe(0)
  })

  it('should not evaluate removed descendants when replacing', () => {
    const getter = vi.fn(() => {
      throw new Error('unexpected')
    })
    const state = proxy<{ nested: { removed?: object } }>({
      nested: {
        removed: {
          get value() {
            return getter()
          },
        },
      },
    })

    expect(() => {
      state.nested = {}
    }).not.toThrow()
    expect(getter).not.toHaveBeenCalled()
  })

  it('should replace an existing non-writable or non-extensible child', () => {
    const nonWritable = Object.defineProperty({ value: 1 }, 'value', {
      writable: false,
    })
    const first = proxy({ nested: nonWritable })
    const firstNested = first.nested

    first.nested = { value: 2 }

    expect(first.nested).not.toBe(firstNested)
    expect(first.nested.value).toBe(2)

    const nonExtensible = Object.preventExtensions<{
      value: number
      added?: number
    }>({ value: 1 })
    const second = proxy({ nested: nonExtensible })
    const secondNested = second.nested

    second.nested = { value: 1, added: 2 }

    expect(second.nested).not.toBe(secondNested)
    expect(second.nested.added).toBe(2)
  })

  it('should preserve own properties that shadow inherited properties', () => {
    const next = JSON.parse('{"__proto__":{"polluted":true}}') as Record<
      PropertyKey,
      unknown
    >
    next.constructor = Object
    next.toString = Object.prototype.toString
    const state = proxy({ nested: {} as Record<PropertyKey, unknown> })
    const prevNested = state.nested

    state.nested = next

    expect(state.nested).not.toBe(prevNested)
    expect(
      Object.prototype.hasOwnProperty.call(state.nested, '__proto__'),
    ).toBe(true)
    expect(
      Object.prototype.hasOwnProperty.call(state.nested, 'constructor'),
    ).toBe(true)
    expect(Object.prototype.hasOwnProperty.call(state.nested, 'toString')).toBe(
      true,
    )
    expect(Object.getPrototypeOf(state.nested)).toBe(Object.prototype)
  })

  it('should preserve descriptors by replacing incompatible objects', () => {
    const first = proxy({ nested: { value: 0 } })
    const firstNested = first.nested

    first.nested = Object.freeze({ value: 1 })

    expect(first.nested).not.toBe(firstNested)
    expect(Object.isExtensible(first.nested)).toBe(false)
    expect(
      Object.getOwnPropertyDescriptor(first.nested, 'value'),
    ).toMatchObject({ writable: false, configurable: false })

    const next = Object.defineProperty({}, 'value', {
      value: 1,
      writable: true,
      configurable: true,
      enumerable: false,
    }) as { value: number }
    const second = proxy({ nested: {} as { value?: number } })
    const secondNested = second.nested

    second.nested = next

    expect(second.nested).not.toBe(secondNested)
    expect(
      Object.getOwnPropertyDescriptor(second.nested, 'value'),
    ).toMatchObject({ enumerable: false })
  })

  it('should replace an existing proxy with an explicitly created proxy', () => {
    const state = proxy({ nested: { count: 0 } })
    const nested = state.nested
    const nextNested = proxy({ count: 1 })

    state.nested = nextNested

    expect(state.nested).not.toBe(nested)
    expect(state.nested).toBe(nextNested)
  })

  it('should replace an existing proxy with a raw array', () => {
    const state = proxy({ values: [1, 2, 3] })
    const values = state.values

    state.values = [1, 4]

    expect(state.values).not.toBe(values)
    expect(values).toEqual([1, 2, 3])
    expect(snapshot(state.values)).toEqual([1, 4])
  })

  it('should replace a sparse array', () => {
    const values = [1]
    values.length = 3
    const state = proxy({ values })
    const prevValues = state.values

    state.values = [1]

    expect(state.values).not.toBe(prevValues)
    expect(prevValues.length).toBe(3)
    expect(state.values.length).toBe(1)
  })

  it('should replace arrays with different prototypes', () => {
    class SpecialArray<T> extends Array<T> {}
    const state = proxy<{ values: number[] }>({ values: [1] })
    const plainValues = state.values
    const specialValues = new SpecialArray<number>()
    specialValues.push(2)

    state.values = specialValues
    expect(state.values).not.toBe(plainValues)
    expect(state.values).toBeInstanceOf(SpecialArray)

    const proxiedSpecialValues = state.values
    state.values = [3]
    expect(state.values).not.toBe(proxiedSpecialValues)
    expect(state.values).not.toBeInstanceOf(SpecialArray)
  })

  it('should replace incompatible raw values', () => {
    class Value {
      constructor(public count: number) {}
    }
    const state = proxy<{ value: Value | number[] }>({ value: new Value(0) })
    const value = state.value

    state.value = new Value(1)
    expect(state.value).not.toBe(value)
    expect(state.value).toBeInstanceOf(Value)

    const nextValue = state.value
    state.value = [1]
    expect(state.value).not.toBe(nextValue)
    expect(Array.isArray(state.value)).toBe(true)
  })

  it('should preserve assigned cycles and shared objects', () => {
    type Node = {
      value: number
      self?: Node
      a?: Node
      b?: Node
    }
    const state = proxy({ node: { value: 0 } as Node })
    const node = state.node
    const shared: Node = { value: 1 }
    const next: Node = { value: 2, a: shared, b: shared }
    next.self = next

    state.node = next

    expect(state.node).not.toBe(node)
    expect(state.node.self).toBe(state.node)
    expect(state.node.a).toBe(state.node.b)
    expect(snapshot(state.node).value).toBe(2)
  })

  it('should preserve ancestor aliases in assigned subgraphs', () => {
    type Node = { value: number; child?: { parent: Node } }
    const state = proxy({ node: { value: 0 } as Node })
    const node = state.node
    const next: Node = { value: 1 }
    next.child = { parent: next }

    state.node = next

    expect(state.node).not.toBe(node)
    expect(state.node.child?.parent).toBe(state.node)
  })

  it('should install an assigned raw cycle', () => {
    type Node = { value: number; self?: Node }
    const state = proxy({
      node: { value: 0, self: { value: 1 } } as Node,
    })
    const node = state.node
    const self = state.node.self
    const next: Node = { value: 2 }
    next.self = next

    state.node = next

    expect(state.node).not.toBe(node)
    expect(state.node.self).not.toBe(self)
    expect(state.node.self).toBe(state.node)
    expect(state.node.self?.self).toBe(state.node.self)
  })

  it('should replace an existing cycle with distinct values', () => {
    type Node = { value: number; self?: Node }
    const current: Node = { value: 0 }
    current.self = current
    const state = proxy({ node: current })
    const node = state.node
    const next: Node = { value: 1, self: { value: 2 } }

    state.node = next

    expect(state.node).not.toBe(node)
    expect(state.node.self).not.toBe(state.node)
    expect(state.node.value).toBe(1)
    expect(state.node.self?.value).toBe(2)
  })

  it('should preserve an explicit proxy in an assigned graph', () => {
    type Node = { self?: Node }
    const current: Node = {}
    current.self = current
    const state = proxy({ node: current })
    const explicit = proxy<Node>({})
    const next: Node = { self: { self: explicit } }

    state.node = next

    expect(state.node.self?.self).toBe(explicit)
  })

  it('should preserve an assigned ancestor cycle', () => {
    type Node = { value: number; child?: { value: number; parent: Node } }
    const current = { value: 0 } as Node
    current.child = { value: 1, parent: current }
    const state = proxy({ node: current })
    const node = state.node
    const child = state.node.child
    const next = { value: 2 } as Node
    next.child = { value: 3, parent: next }

    state.node = next

    expect(state.node).not.toBe(node)
    expect(state.node.child).not.toBe(child)
    expect(state.node.child?.parent).toBe(state.node)
    expect(state.node.child?.value).toBe(3)
  })

  it('should preserve cross-linked ancestors in assigned cycles', () => {
    type Node = { value: number; a?: Node; b?: Node }
    const current: Node = { value: 0 }
    current.a = current
    current.b = current
    const next: Node = { value: 0 }
    const first: Node = { value: 1 }
    const second: Node = { value: 2 }
    next.a = second
    first.b = next
    second.a = first
    second.b = next
    const state = proxy({ node: current })

    state.node = next

    expect(state.node.a?.b).toBe(state.node)
    expect(state.node.a?.a?.b).toBe(state.node)
    expect(state.node.b).toBeUndefined()
  })

  it('should preserve multiple cycles in assigned subgraphs', () => {
    type Node = { a?: Node; b?: Node; c?: Node }
    const current: Node = {}
    current.a = current
    const next: Node = {}
    const a: Node = {}
    const b: Node = {}
    const c: Node = {}
    next.a = a
    a.a = b
    a.c = c
    b.a = a
    b.b = b
    b.c = next
    c.a = b
    const state = proxy({ node: current })
    const node = state.node

    state.node = next

    expect(state.node).not.toBe(node)
    expect(state.node.a?.a?.a).toBe(state.node.a)
    expect(state.node.a?.a?.c).toBe(state.node)
  })

  it('should replace existing identities with assigned raw aliases', () => {
    type Node = { id: number; a?: Node; b?: Node }
    const current: Node = { id: 0 }
    current.b = current
    const child: Node = { id: 1 }
    child.b = child
    const next: Node = { id: 0, a: child, b: child }
    const state = proxy({ node: current })
    const node = state.node
    const b = state.node.b

    state.node = next

    expect(state.node).not.toBe(node)
    expect(state.node.b).not.toBe(b)
    expect(state.node.a).toBe(state.node.b)
  })

  it('should preserve raw aliases in replacements', () => {
    const state = proxy({ node: { a: { value: 1 }, b: { value: 1 } } })
    const a = state.node.a
    const b = state.node.b
    const shared = { value: 2 }

    state.node = { a: shared, b: shared }

    expect(state.node.a).not.toBe(a)
    expect(state.node.b).not.toBe(b)
    expect(state.node.b).toBe(state.node.a)
    expect(state.node.a.value).toBe(2)
    expect(state.node.b.value).toBe(2)
  })

  it('should preserve aliases across different assigned depths', () => {
    const state = proxy<{
      node: { a: { value: number }; b?: { a: { value: number } } }
    }>({ node: { a: { value: 1 } } })
    const a = state.node.a
    const shared = { value: 2 }

    state.node = { a: shared, b: { a: shared } }

    expect(state.node.a).not.toBe(a)
    expect(state.node.b?.a).toBe(state.node.a)
    expect(state.node.b?.a.value).toBe(2)
  })

  it('should replace old shared topology with the assigned graph', () => {
    const shared = { value: 1 }
    const state = proxy({ node: { a: shared, b: shared, c: shared } })
    const value = state.node.a
    const first = { value: 2 }
    const second = { value: 3 }

    state.node = { b: first, a: second, c: first }

    expect(state.node.a).not.toBe(value)
    expect(state.node.b).not.toBe(value)
    expect(state.node.c).toBe(state.node.b)
    expect(state.node.a).not.toBe(state.node.b)
    expect(state.node.a.value).toBe(3)
    expect(Object.keys(state.node)).toEqual(['b', 'a', 'c'])
  })

  it('should preserve distinct assigned nodes alongside aliases', () => {
    const shared = { child: { value: 0 } }
    const state = proxy({ root: { a: shared, b: shared, c: shared } })
    const first = { child: { value: 1 } }
    const second = { child: { value: 2 } }

    state.root = { a: first, b: second, c: first }

    expect(state.root.a).not.toBe(state.root.b)
    expect(state.root.a).toBe(state.root.c)
    expect(state.root.a.child.value).toBe(1)
    expect(state.root.b.child.value).toBe(2)
  })

  it('should split shared edges with a replacement', () => {
    type Node = { a?: Node; b?: Node }
    const current: Node = {}
    current.a = current
    current.b = current
    const next: Node = {}
    next.a = next
    next.b = {}
    const state = proxy({ node: current })
    const a = state.node.a
    const b = state.node.b

    state.node = next

    expect(state.node.a).not.toBe(a)
    expect(state.node.b).not.toBe(b)
    expect(state.node.a).not.toBe(state.node.b)
  })

  it('should replace cyclic edges with shared leaves', () => {
    type Node = { a?: Node; b?: Node }
    const current: Node = {}
    current.a = current
    current.b = current
    const child = {}
    const next = { a: child, b: child }
    const state = proxy({ node: current })
    const a = state.node.a
    const b = state.node.b

    state.node = next

    expect(state.node.a).not.toBe(a)
    expect(state.node.b).not.toBe(b)
    expect(state.node.a).toBe(state.node.b)
  })

  it('should preserve shared children pointing back to their parent', () => {
    type Node = { a?: Node; b?: Node; c?: Node }
    const current: Node = {}
    current.a = current
    current.b = current
    const next: Node = {}
    const child: Node = {}
    const nested: Node = {}
    next.a = child
    next.b = child
    child.b = nested
    child.c = nested
    nested.a = next
    const state = proxy({ node: current })
    const a = state.node.a
    const b = state.node.b

    state.node = next

    expect(state.node.a).not.toBe(a)
    expect(state.node.b).not.toBe(b)
    expect(state.node.a).toBe(state.node.b)
  })

  it('should reuse previously proxied raw edges', () => {
    const shared = { value: 2 }
    const source = { a: shared, b: shared }
    proxy(source)
    const state = proxy({
      node: { a: { value: 0 }, b: { value: 1 } },
    })
    const a = state.node.a
    const b = state.node.b

    state.node = source

    expect(state.node.a).not.toBe(a)
    expect(state.node.b).not.toBe(b)
    expect(state.node.a).toBe(state.node.b)
  })

  it('should not mutate a previously proxied source graph', () => {
    type Node = { a?: Node; b?: Node; c?: Node }
    const source: Node = {}
    const first: Node = {}
    const second: Node = {}
    const third: Node = {}
    source.a = third
    source.c = second
    first.b = source
    first.c = source
    second.b = first
    third.b = second
    proxy(source)
    const current: Node = {}
    const shared: Node = {}
    current.a = shared
    current.c = shared
    const state = proxy({ node: current })
    const a = state.node.a
    const c = state.node.c

    state.node = source

    expect(state.node.a).not.toBe(a)
    expect(state.node.c).not.toBe(c)
    expect(state.node).toBe(proxy(source))
  })

  it('should leave the replaced raw target unchanged', () => {
    const raw = {}
    const first = proxy<{ node: { child?: { value: number } } }>({ node: raw })
    first.node = { child: { value: 1 } }
    const second = proxy({ node: { child: { value: 0 } } })

    second.node = raw as { child: { value: number } }

    expect(second.node).toBe(proxy(raw))
    expect(second.node.child).toBeUndefined()
    expect(first.node.child?.value).toBe(1)
  })

  it('should reuse current values of a previously proxied raw target', () => {
    type Node = { value: number; child?: { parent: Node } }
    const raw: Node = { value: 1 }
    raw.child = { parent: raw }
    const first = proxy({ node: { value: 0 } as Node })
    first.node = raw
    first.node.value = 99
    const current: Node = { value: 0 }
    current.child = { parent: current }
    const second = proxy({ node: current })

    second.node = raw

    expect(second.node.value).toBe(99)
    expect(second.node).toBe(first.node)
    expect(second.node.child?.parent).toBe(second.node)
  })

  it('should preserve raw topology through nested cycles', () => {
    type Node = { a?: Node; b?: Node; c?: Node }
    const current: Node = {}
    const tail: Node = {}
    const leaf: Node = {}
    current.b = current
    current.c = tail
    tail.c = leaf
    const next: Node = {}
    const child: Node = {}
    const nested: Node = {}
    next.b = nested
    next.c = next
    child.a = next
    nested.a = child
    nested.b = child
    nested.c = nested
    const state = proxy({ node: current })
    const b = state.node.b
    const c = state.node.c

    state.node = next

    expect(state.node.b).not.toBe(b)
    expect(state.node.c).not.toBe(c)
    expect(state.node.c).toBe(state.node)
    expect(state.node.b).not.toBe(state.node.c)
  })

  it('should preserve raw topology through cross-linked cycles', () => {
    type Node = { a?: Node; b?: Node; c?: Node }
    const current: Node = {}
    current.a = current
    current.b = current
    const next: Node = {}
    const x: Node = {}
    const y: Node = {}
    const z: Node = {}
    next.a = z
    next.b = y
    x.a = x
    x.b = z
    y.a = z
    y.b = x
    y.c = y
    z.c = x
    const state = proxy({ node: current })
    const a = state.node.a
    const b = state.node.b

    state.node = next

    expect(state.node.a).not.toBe(a)
    expect(state.node.b).not.toBe(b)
    expect(state.node.b?.a).toBe(state.node.a)
  })

  it('should reuse an old cyclic proxy when assigned again', () => {
    type Node = { a?: Node; b?: Node }
    const current: Node = {}
    current.a = current
    current.b = current
    const next: Node = {}
    next.a = next
    next.b = {}
    const first = proxy({ node: current })
    first.node = next
    const second = proxy<{ node: Node }>({ node: { a: {}, b: {} } })
    const a = second.node.a

    second.node = current

    expect(second.node.a).not.toBe(a)
    expect(second.node.a).toBe(second.node)
    expect(second.node).toBe(proxy(current))
  })

  it('should preserve explicit proxies in an assigned cycle', () => {
    type Node = { b?: object; c?: Node }
    const current: Node = { b: {} }
    current.c = current
    const explicit = proxy({ tag: 1 })
    const state = proxy({ node: current })

    state.node = { b: explicit, c: {} }

    expect(state.node.b).toBe(explicit)
  })

  it('should change proxy topology with explicit proxies', () => {
    const state = proxy({ node: { a: { value: 1 }, b: { value: 1 } } })
    const shared = proxy({ value: 2 })

    state.node = { a: shared, b: shared }

    expect(state.node.a).toBe(shared)
    expect(state.node.b).toBe(shared)

    const wrapped = proxy(shared)
    state.node = { a: wrapped, b: wrapped }
    state.node = { a: shared, b: shared }

    expect(state.node.a).toBe(shared)
    expect(state.node.b).toBe(shared)

    state.node = {
      a: proxy({ value: 3 }),
      b: proxy({ value: 4 }),
    }

    expect(state.node.a).not.toBe(state.node.b)
    expect(state.node.a.value).toBe(3)
    expect(state.node.b.value).toBe(4)
  })

  it('should preserve explicitly retained raw proxy targets', () => {
    const raw = { value: 1 }
    const retained = proxy(raw)
    const state = proxy({
      node: { a: { value: 0 }, b: retained },
    })
    const node = state.node
    const a = state.node.a

    state.node = { a: raw, b: { value: 2 } }

    expect(state.node).not.toBe(node)
    expect(state.node.a).not.toBe(a)
    expect(state.node.a).toBe(retained)
    expect(state.node.b).not.toBe(retained)
    expect(retained.value).toBe(1)
    expect(state.node.a.value).toBe(1)
    expect(state.node.b.value).toBe(2)
  })

  it('should preserve assigned own-key order', () => {
    const first = Symbol()
    const second = Symbol()
    const state = proxy({
      node: { a: 1, b: 2, c: 3, [first]: 4, [second]: 5 },
    })
    const node = state.node

    state.node = { b: 2, a: 1, c: 3, [second]: 5, [first]: 4 }

    expect(state.node).not.toBe(node)
    const keys = ['b', 'a', 'c', second, first]
    expect(Reflect.ownKeys(state.node)).toEqual(keys)
    const snapNode = snapshot(state).node
    // The snapshot brand is a non-enumerable own key.
    expect(
      Reflect.ownKeys(snapNode).filter((key) =>
        Object.prototype.propertyIsEnumerable.call(snapNode, key),
      ),
    ).toEqual(keys)
  })

  it('should reorder undefined values', () => {
    const state = proxy({ node: { a: undefined, b: 1 } })

    state.node = { b: 1, a: undefined }

    expect(Object.keys(state.node)).toEqual(['b', 'a'])
  })

  it('should preserve shadowing properties while applying key order', () => {
    const state = proxy({
      node: JSON.parse('{"__proto__":1,"a":2}') as Record<string, number>,
    })

    state.node = JSON.parse('{"a":2,"__proto__":1}') as Record<string, number>

    expect(Object.keys(state.node)).toEqual(['a', '__proto__'])
    expect(Object.prototype.hasOwnProperty.call(state.node, '__proto__')).toBe(
      true,
    )
    expect(Object.getPrototypeOf(state.node)).toBe(Object.prototype)
  })

  it('should keep the identity of a value that is already a proxy', () => {
    const child = proxy({ count: 0 })
    const state = proxy<{ child?: object }>({})
    state.child = child
    expect(state.child).toBe(child)
  })

  it('should reuse one proxy for a base object assigned to two properties', () => {
    const base = { count: 0 }
    const state = proxy({ a: base, b: base })
    expect(state.a).toBe(state.b)
  })

  it('should preserve shared objects during proxy creation', () => {
    const shared = { count: 0 }
    const state = proxy({ root: { a: shared, b: shared } })
    expect(state.root.a).toBe(state.root.b)
  })

  it('should give the parent a new snapshot on a nested mutation', () => {
    const state = proxy({ nested: { count: 0 } })
    const before = snapshot(state)
    state.nested.count += 1
    expect(snapshot(state)).not.toBe(before)
  })
})

describe('proxy boundaries', () => {
  const notProxied: [string, () => object][] = [
    ['Date', () => new Date()],
    ['RegExp', () => /x/],
    ['Error', () => new Error('e')],
    ['Promise', () => Promise.resolve(1)],
    ['WeakMap', () => new WeakMap()],
    ['WeakSet', () => new WeakSet()],
    ['ArrayBuffer', () => new ArrayBuffer(8)],
    ['Number object', () => new Number(1)],
    ['String object', () => new String('s')],
    ['Map', () => new Map()],
    ['Set', () => new Set()],
    ['custom iterable', () => ({ *[Symbol.iterator]() {} })],
  ]

  for (const [name, create] of notProxied) {
    it(`should not proxy ${name}`, () => {
      const state = proxy({ value: create() })
      expect(isProxyObject(state.value)).toBe(false)
    })
  }

  it('should proxy arrays', () => {
    const state = proxy({ value: [1, 2, 3] })
    expect(isProxyObject(state.value)).toBe(true)
  })

  it('should proxy class instances and keep the prototype', () => {
    class Counter {
      count = 0
      inc() {
        this.count += 1
      }
      get double() {
        return this.count * 2
      }
    }
    const state = proxy(new Counter())

    expect(isProxyObject(state)).toBe(true)
    expect(state).toBeInstanceOf(Counter)

    state.inc()
    expect(state.count).toBe(1)
    expect(state.double).toBe(2)

    const snap = snapshot(state)
    expect(Object.getPrototypeOf(snap)).toBe(Counter.prototype)
    expect(snap.double).toBe(2)
  })

  it('should not proxy objects wrapped in ref', () => {
    const state = proxy({ value: ref({ count: 0 }) })
    expect(isProxyObject(state.value)).toBe(false)
  })
})

describe('proxy property descriptors', () => {
  it('should not proxy non-writable properties present at creation', () => {
    const base = Object.defineProperty({}, 'fixed', {
      value: { count: 0 },
      writable: false,
      enumerable: true,
    })
    const state = proxy(base) as { fixed: object }
    expect(isProxyObject(state.fixed)).toBe(false)
  })

  it('should not proxy values returned from getters', () => {
    const state = proxy({
      get computed() {
        return { count: 0 }
      },
    })
    expect(isProxyObject(state.computed)).toBe(false)
  })

  it('should preserve accessors in assigned objects', () => {
    let value = 1
    const state = proxy({ nested: { value: 0 } })
    const nextNested = {
      get value() {
        return value
      },
    }

    state.nested = nextNested
    expect(state.nested.value).toBe(1)
    expect(Object.getOwnPropertyDescriptor(state.nested, 'value')?.get).toBe(
      Object.getOwnPropertyDescriptor(nextNested, 'value')?.get,
    )

    value = 2
    expect(state.nested.value).toBe(2)
  })

  it('should support symbol keys', async () => {
    const key = Symbol('key')
    const state = proxy({ [key]: { count: 0 } })
    const handler = vi.fn()
    subscribe(state, handler)

    expect(isProxyObject(state[key])).toBe(true)
    expect(key in snapshot(state)).toBe(true)

    state[key].count += 1
    await Promise.resolve()
    expect(handler).toBeCalledTimes(1)
  })

  it('should keep non-enumerable properties out of Object.keys', () => {
    const base = Object.defineProperty({ a: 1 }, 'hidden', {
      value: 2,
      enumerable: false,
    })
    const state = proxy(base) as { a: number; hidden: number }
    expect(Object.keys(state)).toEqual(['a'])
    expect(state.hidden).toBe(2)
  })

  it('should support setters', () => {
    const state = proxy({
      first: 'a',
      last: 'b',
      get full() {
        return `${this.first} ${this.last}`
      },
      set full(value: string) {
        ;[this.first, this.last] = value.split(' ') as [string, string]
      },
    })
    state.full = 'x y'
    expect(state.first).toBe('x')
    expect(state.last).toBe('y')
  })
})

describe('proxy arrays', () => {
  it('should not enumerate existing keys when appending or growing length', () => {
    // Scanning existing keys on every append makes repeated pushes quadratic.
    const raw = [0, 1, 2]
    const state = proxy(raw)
    const ownKeys = vi.spyOn(Reflect, 'ownKeys')
    try {
      for (let i = 0; i < 10; i++) {
        state.push(i)
      }
      state.length = 100
      expect(
        ownKeys.mock.calls.filter(([target]) => target === raw),
      ).toHaveLength(0)
    } finally {
      ownKeys.mockRestore()
    }
  })

  it('should track push, pop and splice', async () => {
    const state = proxy([0, 1, 2])
    const handler = vi.fn()
    subscribe(state, handler)

    batch(() => state.push(3))
    expect([...state]).toEqual([0, 1, 2, 3])

    batch(() => state.pop())
    expect([...state]).toEqual([0, 1, 2])

    batch(() => state.splice(1, 1, 10, 11))
    expect([...state]).toEqual([0, 10, 11, 2])

    expect(handler).toBeCalledTimes(3)
  })

  it('should track length assignment', async () => {
    const state = proxy([0, 1, 2])
    const handler = vi.fn()
    subscribe(state, handler)

    state.length = 1
    await Promise.resolve()
    expect([...state]).toEqual([0])
    expect(handler).toBeCalledTimes(1)
  })

  it('should proxy objects pushed into an array', () => {
    const state = proxy<{ count: number }[]>([])
    state.push({ count: 0 })
    expect(isProxyObject(state[0])).toBe(true)
  })

  it('should support sort and reverse', () => {
    const state = proxy([3, 1, 2])
    state.sort()
    expect([...state]).toEqual([1, 2, 3])
    state.reverse()
    expect([...state]).toEqual([3, 2, 1])
  })

  // The todo example removes an item with
  // `store.todos = store.todos.filter(...)`, replacing the array with a plain
  // copy whose members are already proxies.
  it('should preserve member identity when replaced by a filtered copy', async () => {
    const state = proxy({ items: [{ id: 1 }, { id: 2 }, { id: 3 }] })
    const survivor = state.items[1]
    const handler = vi.fn()
    subscribe(state, handler)

    state.items = state.items.filter((item) => item.id !== 1)

    await Promise.resolve()
    expect(handler).toBeCalledTimes(1)
    expect(state.items.map((item) => item.id)).toEqual([2, 3])
    expect(state.items[0]).toBe(survivor)
    expect(snapshot(state)).toEqual({ items: [{ id: 2 }, { id: 3 }] })
  })

  it('should keep notifying through a member that survived the replacement', async () => {
    const state = proxy({
      items: [
        { id: 1, n: 0 },
        { id: 2, n: 0 },
      ],
    })
    state.items = state.items.filter((item) => item.id !== 1)

    const handler = vi.fn()
    subscribe(state, handler)

    state.items[0]!.n += 1
    await Promise.resolve()
    expect(handler).toBeCalledTimes(1)
  })

  it('should keep length in sync with sparse assignment', () => {
    const state = proxy([0])
    state[3] = 3
    expect(state.length).toBe(4)
    expect(snapshot(state)).toEqual([0, undefined, undefined, 3])
  })
})

describe('proxy deletion', () => {
  it('should notify on delete and reflect it in the snapshot', async () => {
    const state = proxy<{ count?: number }>({ count: 1 })
    const handler = vi.fn()
    subscribe(state, handler)

    delete state.count
    await Promise.resolve()
    expect('count' in state).toBe(false)
    expect(snapshot(state)).toEqual({})
    expect(handler).toBeCalledTimes(1)
  })

  // Deleting a key that was never present changes nothing, so like setting
  // an unchanged value, it notifies nobody.
  it('should not notify when deleting an absent property', async () => {
    const state = proxy<{ count?: number }>({})
    const handler = vi.fn()
    subscribe(state, handler)

    delete state.count
    await Promise.resolve()
    expect(handler).not.toHaveBeenCalled()
  })

  it('should stop tracking a deleted nested proxy', async () => {
    const state = proxy<{ nested?: { count: number } }>({
      nested: { count: 0 },
    })
    const nested = state.nested as { count: number }
    const handler = vi.fn()
    subscribe(state, handler)

    delete state.nested
    await Promise.resolve()
    expect(handler).toBeCalledTimes(1)

    nested.count += 1
    await Promise.resolve()
    expect(handler).toBeCalledTimes(1)
  })
})

describe('isProxyObject', () => {
  it('should be true for a proxy and its nested proxies', () => {
    const state = proxy({ nested: { count: 0 }, list: [{ id: 1 }] })
    expect(isProxyObject(state)).toBe(true)
    expect(isProxyObject(state.nested)).toBe(true)
    expect(isProxyObject(state.list[0])).toBe(true)
  })

  it('should be false for non-proxies', () => {
    expect(isProxyObject({})).toBe(false)
    expect(isProxyObject([])).toBe(false)
    expect(isProxyObject(1)).toBe(false)
    expect(isProxyObject('a')).toBe(false)
    expect(isProxyObject(null)).toBe(false)
    expect(isProxyObject(undefined)).toBe(false)
  })

  it('should be false for snapshots', () => {
    const state = proxy({ nested: { count: 0 } })
    const snap = snapshot(state)
    expect(isProxyObject(snap)).toBe(false)
    expect(isProxyObject(snap.nested)).toBe(false)
  })

  it('should be false for a ref and true for a proxy marked with ref', () => {
    const plain = ref({ count: 0 })
    const child = ref(proxy({ count: 0 }))
    const state = proxy({ plain, child })
    expect(isProxyObject(state.plain)).toBe(false)
    expect(isProxyObject(state.child)).toBe(true)
  })

  it('should not move the snapshot', () => {
    const state = proxy({ nested: { count: 0 } })
    const before = snapshot(state)
    isProxyObject(state)
    isProxyObject(state.nested)
    expect(snapshot(state)).toBe(before)
  })
})

describe('change detection with snapshot identity', () => {
  it('should give a new snapshot on mutation', () => {
    const state = proxy({ count: 0 })
    const before = snapshot(state)
    state.count += 1
    expect(snapshot(state)).not.toBe(before)
  })

  it('should keep the snapshot when a property is set to the same value', () => {
    const state = proxy({ count: 0 })
    const before = snapshot(state)
    state.count = 0
    expect(snapshot(state)).toBe(before)
  })
})

describe('prototype', () => {
  it('[DEV-ONLY] should warn when the prototype of a proxy changes', () => {
    const messages: unknown[] = []
    const consoleWarn = vi
      .spyOn(console, 'warn')
      .mockImplementation((message) => {
        messages.push(message)
      })
    const state = proxy(Object.create({ name: 'Alice' })) as {
      __proto__: object
      name: string
    }
    state.__proto__ = { name: 'Bob' }
    Object.setPrototypeOf(state, { name: 'Carl' })
    consoleWarn.mockRestore()
    expect(messages).toHaveLength(2)
    expect(String(messages[0])).toContain('prototype')
    expect(state.name).toBe('Carl')
  })
})

describe('the result of a write', () => {
  it('keeps the links of the indices that a shorter length that fails partway leaves, and returns false', () => {
    const state = proxy([{ n: 0 }, { n: 1 }, { n: 2 }])
    // index 1 can't be deleted, so a shorter length stops there
    Object.defineProperty(state, 1, { configurable: false })
    const kept = state[1]!
    const callback = vi.fn()
    subscribe(state, callback)
    expect(Reflect.set(state, 'length', 0)).toBe(false)
    expect(state).toHaveLength(2)
    expect(callback).toHaveBeenCalledTimes(1)
    kept.n = 10
    expect(callback).toHaveBeenCalledTimes(2)
    expect(snapshot(state)).toEqual([{ n: 0 }, { n: 10 }])
  })

  it('notifies a shorter length over a hole that fails, with no child and no key listener', () => {
    const list = [0, 1, 2]
    delete list[1]
    const state = proxy({ list })
    Object.defineProperty(state.list, 0, { configurable: false })
    delete state.list[2]
    const callback = vi.fn()
    subscribe(state, callback)
    void snapshot(state)
    expect(Reflect.set(state.list, 'length', 0)).toBe(false)
    expect(state.list).toHaveLength(1)
    expect(callback).toHaveBeenCalledTimes(1)
    expect(snapshot(state).list).toHaveLength(1)
  })

  it('keeps the child linked when a write fails', () => {
    const state = proxy({ child: { n: 0 } })
    const callback = vi.fn()
    subscribe(state, callback)
    // read-only from now on, linked by the write that initialized it
    Object.defineProperty(state, 'child', { writable: false })
    expect(Reflect.set(state, 'child', { n: 5 })).toBe(false)
    expect(() => {
      state.child = { n: 5 }
    }).toThrow(TypeError)
    state.child.n = 1
    expect(callback).toHaveBeenCalledTimes(1)
    expect(snapshot(state)).toEqual({ child: { n: 1 } })
  })

  it('returns false for a write of the object whose proxy a non-configurable read-only key holds', () => {
    const raw = { n: 0 }
    const child = proxy(raw)
    const state = proxy({} as { child: { n: number } })
    Object.defineProperty(state, 'child', {
      value: child,
      enumerable: true,
    })
    expect(Reflect.set(state, 'child', raw)).toBe(false)
    expect(Reflect.set(state, 'child', child)).toBe(true)
    expect(state.child).toBe(child)
  })

  it('notifies a key that an object which is itself a Proxy changes and then refuses', () => {
    const refusing = new Proxy({ n: 0 } as { n: number }, {
      set(target, key, value) {
        Reflect.set(target, key, value)
        return false
      },
    })
    const state = proxy(refusing)
    const callback = vi.fn()
    subscribe(state, callback)
    expect(Reflect.set(state, 'n', 1)).toBe(false)
    expect(state.n).toBe(1)
    expect(callback).toHaveBeenCalledTimes(1)
    expect(snapshot(state)).toEqual({ n: 1 })
  })
})

describe('an object that is itself a Proxy and misreports a change', () => {
  it('unlinks and notifies a key that it deletes while returning false', () => {
    const child = proxy({ count: 0 })
    const target = new Proxy({ child } as { child?: { count: number } }, {
      deleteProperty(t, key) {
        Reflect.deleteProperty(t, key)
        return false
      },
    })
    const state = proxy(target)
    const callback = vi.fn()
    subscribe(state, callback)
    void snapshot(state)
    expect(Reflect.deleteProperty(state, 'child')).toBe(false)
    expect('child' in state).toBe(false)
    expect('child' in snapshot(state)).toBe(false)
    expect(callback).toHaveBeenCalledTimes(1)
    child.count++
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('notifies the own keys for a write that changes enumerability and returns false', () => {
    const target = new Proxy({ a: 1 } as { a: number }, {
      set(t, key, value, receiver) {
        if (value === 2) {
          Object.defineProperty(t, key, { enumerable: false })
          return false
        }
        return Reflect.set(t, key, value, receiver)
      },
    })
    const state = proxy(target)
    const onOwnKeys = vi.fn()
    subscribe(state, onOwnKeys, { ownKeys: true })
    void snapshot(state)
    expect(Reflect.set(state, 'a', 2)).toBe(false)
    expect(Object.keys(state)).toEqual([])
    expect(Object.keys(snapshot(state))).toEqual([])
    expect(onOwnKeys).toHaveBeenCalledTimes(1)
  })

  it('links a child that it keeps while refusing the writes of initialization', () => {
    const child = proxy({ count: 0 })
    const target = new Proxy({ child }, { set: () => false })
    const state = proxy(target)
    const before = snapshot(state)
    const callback = vi.fn()
    subscribe(state, callback)
    child.count++
    expect(callback).toHaveBeenCalledTimes(1)
    expect(snapshot(state)).not.toBe(before)
    expect(snapshot(state).child.count).toBe(1)
  })

  it('links and notifies a write that changes the key and then throws', () => {
    const previous = proxy({ n: 0 })
    const next = proxy({ n: 0 })
    const target = new Proxy(
      { child: previous },
      {
        set(t, key, value, receiver) {
          Reflect.set(t, key, value, receiver)
          if (value === next) {
            throw new Error('after write')
          }
          return true
        },
      },
    )
    const state = proxy(target)
    const callback = vi.fn()
    subscribe(state, callback)
    void snapshot(state)
    expect(() => {
      state.child = next
    }).toThrow('after write')
    expect(state.child).toBe(next)
    expect(callback).toHaveBeenCalledTimes(1)
    previous.n++
    expect(callback).toHaveBeenCalledTimes(1)
    next.n++
    expect(snapshot(state).child.n).toBe(1)
    expect(callback).toHaveBeenCalledTimes(2)
  })

  it('unlinks and notifies a key that it deletes and then throws', () => {
    const child = proxy({ count: 0 })
    const target = new Proxy({ child } as { child?: { count: number } }, {
      deleteProperty(t, key) {
        Reflect.deleteProperty(t, key)
        throw new Error('after delete')
      },
    })
    const state = proxy(target)
    const callback = vi.fn()
    subscribe(state, callback)
    void snapshot(state)
    expect(() => {
      delete state.child
    }).toThrow('after delete')
    expect('child' in snapshot(state)).toBe(false)
    expect(callback).toHaveBeenCalledTimes(1)
    child.count++
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('relinks and notifies a key that a delete changes instead of removing', () => {
    const child = proxy({ n: 0 })
    const fresh = proxy({ n: 100 })
    const target = new Proxy({ child } as { child?: { n: number } }, {
      deleteProperty(t, key) {
        Reflect.set(t, key, fresh)
        return true
      },
    })
    const state = proxy(target)
    const callback = vi.fn()
    subscribe(state, callback)
    const before = snapshot(state)
    delete state.child
    expect(snapshot(state)).not.toBe(before)
    expect(snapshot(state).child).toEqual({ n: 100 })
    expect(callback).toHaveBeenCalledTimes(1)
    child.n++
    expect(callback).toHaveBeenCalledTimes(1)
    fresh.n++
    expect(callback).toHaveBeenCalledTimes(2)
  })

  it('links and notifies a key that a delete of a missing key adds', () => {
    const child = proxy({ n: 0 })
    const target = new Proxy({} as { a?: { n: number } }, {
      deleteProperty(t, key) {
        Reflect.set(t, key, child)
        return true
      },
    })
    const state = proxy(target)
    const callback = vi.fn()
    subscribe(state, callback)
    const before = snapshot(state)
    delete state.a
    expect(state.a).toBe(child)
    expect(snapshot(state)).not.toBe(before)
    expect(Object.keys(snapshot(state))).toEqual(['a'])
    expect(callback).toHaveBeenCalledTimes(1)
    child.n++
    expect(callback).toHaveBeenCalledTimes(2)
  })

  it('notifies length when a delete of a missing index adds it past the end', () => {
    const target = new Proxy([0, 1] as number[], {
      deleteProperty: (t, key) =>
        key === '3' ? Reflect.set(t, key, 3) : Reflect.deleteProperty(t, key),
    })
    const state = proxy(target)
    const onLength = vi.fn()
    subscribe(state, onLength, { keys: ['length'] })
    delete state[3]
    expect(snapshot(state).length).toBe(4)
    expect(onLength).toHaveBeenCalledTimes(1)
  })

  it('notifies length once when a delete of length changes it', () => {
    const target = new Proxy([0, 1, 2] as number[], {
      deleteProperty: (t, key) =>
        key === 'length'
          ? Reflect.set(t, key, 1)
          : Reflect.deleteProperty(t, key),
    })
    const notified: (string | symbol)[][] = []
    const state = proxy(target, {
      unstable_enhancers: [
        (blocks) => ({
          ...blocks,
          notifyUpdate: (buildingBlocks, proxyState, keys, changes) => {
            notified.push([...keys])
            blocks.notifyUpdate(buildingBlocks, proxyState, keys, changes)
          },
        }),
      ],
    })
    notified.length = 0
    // returning true for a key that can't be deleted breaks the invariant of
    // the Proxy, so it throws after changing the length
    expect(() => Reflect.deleteProperty(state, 'length')).toThrow(TypeError)
    expect(snapshot(state).length).toBe(1)
    expect(notified).toEqual([['length']])
  })

  it('keeps the child of a setter when a delete only hides the key', () => {
    let stored: { n: number } | undefined
    const target = new Proxy(
      {
        get value() {
          return stored
        },
        set value(v) {
          stored = v
        },
      } as { value?: { n: number } },
      {
        deleteProperty(t, key) {
          const desc = Reflect.getOwnPropertyDescriptor(t, key)!
          return Reflect.defineProperty(t, key, { ...desc, enumerable: false })
        },
      },
    )
    const state = proxy(target)
    const child = proxy({ n: 0 })
    state.value = child
    const callback = vi.fn()
    subscribe(state, callback)
    delete state.value
    expect(state.value).toBe(child)
    expect(callback).toHaveBeenCalledTimes(1)
    child.n++
    expect(callback).toHaveBeenCalledTimes(2)
  })

  it('links nothing for a write that reports success but removes the key', () => {
    const child = proxy({ n: 0 })
    const target = new Proxy({ value: 0 } as { value?: unknown }, {
      set(t, key, value, receiver) {
        if (value === child) {
          Reflect.deleteProperty(t, key)
          return true
        }
        return Reflect.set(t, key, value, receiver)
      },
    })
    const state = proxy(target)
    state.value = child
    expect('value' in state).toBe(false)
    const callback = vi.fn()
    subscribe(state, callback)
    child.n++
    expect(callback).not.toHaveBeenCalled()
  })

  it('notifies a write that turns a value into an accessor and returns false', () => {
    const target = new Proxy({ a: 1 } as { a?: number }, {
      set(t, key, value, receiver) {
        if (value === 2) {
          Object.defineProperty(t, key, {
            get: undefined,
            set: undefined,
          } as unknown as PropertyDescriptor)
          return false
        }
        return Reflect.set(t, key, value, receiver)
      },
    })
    const state = proxy(target)
    const callback = vi.fn()
    subscribe(state, callback)
    void snapshot(state)
    expect(Reflect.set(state, 'a', 2)).toBe(false)
    expect(state.a).toBeUndefined()
    expect(snapshot(state).a).toBeUndefined()
    expect(callback).toHaveBeenCalledTimes(1)
  })
})

describe('a write refused by a key with a getter only', () => {
  it('links neither the value written nor notifies', () => {
    const child = proxy({ n: 0 })
    const state = proxy({
      get value() {
        return 123
      },
    })
    const callback = vi.fn()
    subscribe(state, callback)
    expect(Reflect.set(state, 'value', child)).toBe(false)
    child.n++
    expect(callback).not.toHaveBeenCalled()
  })

  it('keeps the link of the value a setter stored when a refused write changes only its enumerability', () => {
    let stored: { n: number } | undefined
    let refuse = false
    const target = new Proxy(
      {
        get value() {
          return stored
        },
        set value(v) {
          stored = v
        },
      },
      {
        set(t, key, value, receiver) {
          if (refuse) {
            Object.defineProperty(t, key, { enumerable: false })
            return false
          }
          return Reflect.set(t, key, value, receiver)
        },
      },
    )
    const state = proxy(target)
    const child = proxy({ n: 0 })
    state.value = child
    const callback = vi.fn()
    subscribe(state, callback)
    refuse = true
    expect(Reflect.set(state, 'value', proxy({ n: 0 }))).toBe(false)
    expect(Object.keys(snapshot(state))).toEqual([])
    expect(callback).toHaveBeenCalledTimes(1)
    child.n++
    expect(callback).toHaveBeenCalledTimes(2)
  })

  it('keeps the link of the value a setter stored when a write is refused', () => {
    let stored: { n: number } | undefined
    let refuse = false
    const target = new Proxy(
      {
        get value() {
          return stored
        },
        set value(v) {
          stored = v
        },
      },
      {
        set(t, key, value, receiver) {
          return !refuse && Reflect.set(t, key, value, receiver)
        },
      },
    )
    const state = proxy(target)
    const child = proxy({ n: 0 })
    state.value = child
    const callback = vi.fn()
    subscribe(state, callback)
    refuse = true
    expect(Reflect.set(state, 'value', proxy({ n: 0 }))).toBe(false)
    expect(callback).not.toHaveBeenCalled()
    child.n++
    expect(callback).toHaveBeenCalledTimes(1)
  })
})

describe('an object written back where its proxy is stored', () => {
  it('stores the object itself once it is marked with ref()', () => {
    const raw = { n: 0 }
    const state = proxy({ child: proxy(raw) as { n: number } })
    ref(raw)
    state.child = raw
    expect(state.child).toBe(raw)
    expect(isProxyObject(state.child)).toBe(false)
  })

  it('keeps the proxy otherwise', () => {
    const raw = { n: 0 }
    const child = proxy(raw)
    const state = proxy({ child: child as { n: number } })
    const callback = vi.fn()
    subscribe(state, callback)
    state.child = raw
    expect(state.child).toBe(child)
    expect(callback).not.toHaveBeenCalled()
  })
})

describe('a setter that the object inherits', () => {
  it('links the value written', () => {
    const stored = new WeakMap<object, unknown>()
    class Box {
      get value() {
        return stored.get(this)
      }
      set value(v) {
        stored.set(this, v)
      }
    }
    const state = proxy(new Box())
    const child = proxy({ n: 0 })
    state.value = child
    const callback = vi.fn()
    subscribe(state, callback)
    child.n++
    expect(callback).toHaveBeenCalledTimes(1)
  })
})
