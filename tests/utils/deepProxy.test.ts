import { describe, expect, it, vi } from 'vitest'
import {
  isProxyObject,
  proxy,
  ref,
  snapshot,
  subscribe,
  unstable_isRef,
} from 'valtio'
import {
  deepClone,
  unstable_deepProxy as deepProxy,
  isProxyMap,
  isProxySet,
  proxyMap,
  proxySet,
} from 'valtio/utils'

describe('deepProxy – core behavior', () => {
  it('should properly clone a proxySet', () => {
    const original = proxySet<number>([1, 2, 3])
    const cloned = deepProxy(original)

    expect([...cloned]).toEqual([...original])
    expect(cloned).not.toBe(original)
    expect(isProxySet(cloned)).toBe(true)
  })

  it('should maintain proxySet reactivity', () => {
    const state = proxy({
      count: 0,
      set: proxySet<number>([1, 2, 3]),
    })

    const cloned = deepProxy(state)

    cloned.set.add(4)
    expect([...cloned.set]).toContain(4)
    expect(() => cloned.set.add(5)).not.toThrow()
  })

  it('should properly clone a proxyMap', () => {
    const original = proxyMap<string, number>([
      ['a', 1],
      ['b', 2],
      ['c', 3],
    ])
    const cloned = deepProxy(original)

    expect([...cloned.entries()]).toEqual([...original.entries()])
    expect(cloned).not.toBe(original)
    expect(isProxyMap(cloned)).toBe(true)
  })

  it('should maintain proxyMap reactivity', () => {
    const state = proxy({
      count: 0,
      map: proxyMap<string, number>([
        ['a', 1],
        ['b', 2],
      ]),
    })

    const cloned = deepProxy(state)

    cloned.map.set('c', 3)
    expect(cloned.map.get('c')).toBe(3)
    expect(() => cloned.map.set('d', 4)).not.toThrow()
  })

  // Complex object with both proxySet and proxyMap
  it('should handle complex objects with both proxySet and proxyMap', () => {
    const original = proxy({
      name: 'test',
      count: 42,
      set: proxySet<number>([1, 2, 3]),
      map: proxyMap<string, any>([
        ['a', 1],
        ['b', { nested: true }],
        ['c', proxySet<string>(['x', 'y', 'z'])],
      ]),
      nested: {
        anotherSet: proxySet<string>(['a', 'b', 'c']),
      },
    })

    const cloned = deepProxy(original)

    expect(cloned.name).toBe('test')
    expect(cloned.count).toBe(42)

    // proxySet
    expect([...cloned.set]).toEqual([1, 2, 3])

    // proxyMap
    expect(cloned.map.get('a')).toBe(1)
    expect(cloned.map.get('b')).toEqual({ nested: true })

    // nested proxySet inside proxyMap
    const nestedSet = cloned.map.get('c')
    expect([...nestedSet]).toEqual(['x', 'y', 'z'])
    expect(typeof nestedSet.add).toBe('function')

    // nested object with proxySet
    expect([...cloned.nested.anotherSet]).toEqual(['a', 'b', 'c'])

    // reactivity preserved
    expect(() => cloned.set.add(4)).not.toThrow()
    expect(() => cloned.map.set('d', 4)).not.toThrow()
    expect(() => cloned.map.get('c').add('w')).not.toThrow()
    expect(() => cloned.nested.anotherSet.add('d')).not.toThrow()
  })

  // Edge cases
  it('should handle empty proxySet and proxyMap', () => {
    const original = proxy({
      emptySet: proxySet<number>(),
      emptyMap: proxyMap<string, number>(),
    })

    const cloned = deepProxy(original)

    expect(cloned.emptySet.size).toBe(0)
    expect(cloned.emptyMap.size).toBe(0)

    expect(() => cloned.emptySet.add(1)).not.toThrow()
    expect(() => cloned.emptyMap.set('a', 1)).not.toThrow()
  })
})

// -----------------
// Extra edge cases
// -----------------
describe('deepProxy – additional edge cases', () => {
  it('handles a simple circurlar ref', () => {
    const a: any = { name: 'a' }
    a.self = a

    const cloned = deepProxy(a)
    expect(cloned).not.toBe(a)
    expect(cloned.name).toBe('a')
    expect(cloned.self).toBe(cloned)
  })

  it('handles mutual circular references across two objects', () => {
    const a: any = { name: 'a' }
    const b: any = { name: 'b' }
    a.b = b
    b.a = a

    const cloned = deepProxy(a)
    expect(cloned).not.toBe(a)
    expect(cloned.name).toBe('a')
    expect(cloned.b.name).toBe('b')
    expect(cloned.b.a).toBe(cloned)
  })

  it('preserves shared references (aliasing)', () => {
    const shared = { id: 123 }
    const obj = {
      left: { child: shared },
      right: { child: shared },
    }

    const cloned = deepProxy(obj)
    expect(cloned).not.toBe(obj)
    expect(cloned.left.child).not.toBe(shared)
    expect(cloned.right.child).not.toBe(shared)
    expect(cloned.left.child).toBe(cloned.right.child)
  })

  it('handles a proxySet that contains itself', () => {
    const set = proxySet<unknown>()
    set.add(set)

    const cloned = deepProxy(set)
    expect(cloned).not.toBe(set)
    expect(isProxySet(cloned)).toBe(true)
    expect(cloned.size).toBe(1)
    expect(cloned.has(cloned)).toBe(true)
  })

  it('handles a proxyMap that contains itself as a key and a value', () => {
    const map = proxyMap<unknown, unknown>()
    map.set(map, map)

    const cloned = deepProxy(map)
    expect(cloned).not.toBe(map)
    expect(isProxyMap(cloned)).toBe(true)
    expect(cloned.get(cloned)).toBe(cloned)
  })

  it('handles a cycle through a native Set and Map', () => {
    const set = new Set<unknown>()
    const map = new Map<string, unknown>([['set', set]])
    set.add(map)

    const cloned = deepProxy(set)
    const clonedMap = [...cloned][0] as Map<string, unknown>
    expect(isProxySet(cloned)).toBe(true)
    expect(isProxyMap(clonedMap)).toBe(true)
    expect(clonedMap.get('set')).toBe(cloned)
  })

  it('makes one proxySet of a Set that is reached twice', () => {
    const shared = new Set([1])
    const cloned = deepProxy({ a: shared, b: shared })

    expect(isProxySet(cloned.a)).toBe(true)
    expect(cloned.a).toBe(cloned.b)
  })

  it('makes one proxyMap of a Map that is reached twice', () => {
    const shared = new Map([['x', 1]])
    const cloned = deepProxy({ a: shared, b: shared })

    expect(isProxyMap(cloned.a)).toBe(true)
    expect(cloned.a).toBe(cloned.b)
  })

  it('keeps a cycle through plain objects reactive', () => {
    const a: any = { name: 'a' }
    const b: any = { name: 'b' }
    a.b = b
    b.a = a

    const cloned = deepProxy(a)
    const before = snapshot(cloned)
    cloned.b.name = 'x'
    expect(snapshot(cloned)).not.toBe(before)
    expect(snapshot(cloned).b.name).toBe('x')
  })

  it('propagates a write in both directions of a cycle', () => {
    const a: any = { n: 0 }
    const b: any = { n: 0 }
    a.b = b
    b.a = a

    const cloned = deepProxy(a)
    const before = snapshot(cloned.b)
    const listener = vi.fn()
    const unsubscribe = subscribe(cloned.b, listener)
    cloned.n++

    expect(listener).toHaveBeenCalledTimes(1)
    expect(snapshot(cloned.b)).not.toBe(before)
    expect(snapshot(cloned.b).a).toBe(snapshot(cloned))
    unsubscribe()
  })

  it('keeps a cycle through an object and a Set reactive', () => {
    const set = new Set<unknown>()
    const original = { set }
    set.add(set)
    set.add(original)

    const cloned = deepProxy(original)
    expect(cloned.set.has(cloned)).toBe(true)
    const before = snapshot(cloned)
    cloned.set.add(123)
    expect(snapshot(cloned)).not.toBe(before)
    expect(snapshot(cloned).set.size).toBe(3)
  })

  it('notifies the subscribers of a Map that has its parent as a value', () => {
    const original = { n: 0, map: new Map<string, unknown>() }
    original.map.set('root', original)

    const cloned = deepProxy(original)
    const before = snapshot(cloned.map)
    const listener = vi.fn()
    const unsubscribe = subscribe(cloned.map, listener)
    cloned.n++

    expect(listener).toHaveBeenCalledTimes(1)
    expect(snapshot(cloned.map)).not.toBe(before)
    expect(snapshot(cloned.map).get('root')).toBe(snapshot(cloned))
    unsubscribe()
  })

  it('gives the proxy of an object that is a key in a cycle through a Map', () => {
    const map = new Map<unknown, unknown>()
    const original = { map }
    map.set(original, map)

    const cloned = deepProxy(original)
    const [key] = cloned.map.keys()
    expect(key).toBe(cloned)
    expect(cloned.map.get(cloned)).toBe(cloned.map)
  })

  it('gives the proxy of an object under a read-only key', () => {
    const obj: any = {}
    Object.defineProperty(obj, 'fixed', {
      value: { n: 1 },
      enumerable: true,
      configurable: false,
      writable: false,
    })

    const cloned = deepProxy(obj)
    expect(cloned.fixed).not.toBe(obj.fixed)
    expect(cloned.fixed.n).toBe(1)
    const before = snapshot(cloned.fixed)
    cloned.fixed.n = 2
    expect(snapshot(cloned.fixed)).not.toBe(before)
  })

  it('links the proxy under a read-only key to its parent', () => {
    const obj: any = {}
    Object.defineProperty(obj, 'child', {
      value: { count: 0 },
      enumerable: true,
      configurable: false,
      writable: false,
    })

    const state = deepProxy(obj)
    const before = snapshot(state)
    const callback = vi.fn()
    const unsubscribe = subscribe(state, callback)
    state.child.count++
    expect(snapshot(state)).not.toBe(before)
    expect(snapshot(state).child.count).toBe(1)
    expect(callback).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('propagates a write through a read-only key back to an ancestor', () => {
    const root: any = { n: 0, child: {} }
    Object.defineProperty(root.child, 'parent', {
      value: root,
      enumerable: true,
      configurable: false,
      writable: false,
    })

    const state = deepProxy(root)
    const before = snapshot(state.child)
    const listener = vi.fn()
    const unsubscribe = subscribe(state.child, listener)
    state.n++
    expect(listener).toHaveBeenCalledTimes(1)
    expect(snapshot(state.child)).not.toBe(before)
    expect(snapshot(state.child).parent.n).toBe(1)
    expect(state.child.parent).toBe(state)
    expect(Object.getOwnPropertyDescriptor(state.child, 'parent')).toEqual({
      value: state,
      enumerable: true,
      configurable: false,
      writable: false,
    })
    unsubscribe()
  })

  it('links a collection under a read-only key to its parent', () => {
    const obj: any = {}
    Object.defineProperty(obj, 'map', {
      value: new Map(),
      enumerable: true,
      writable: false,
    })

    const state = deepProxy(obj)
    const before = snapshot(state)
    state.map.set('a', 1)
    expect(snapshot(state)).not.toBe(before)
    expect(snapshot(state).map.get('a')).toBe(1)
  })

  it('links the proxy under a read-only key through addChild of the parent', () => {
    const added: [object, string | symbol][] = []
    const obj: any = { other: { n: 1 } }
    Object.defineProperty(obj, 'child', {
      value: { count: 0 },
      enumerable: true,
      writable: false,
    })

    const state = deepProxy(obj, {
      unstable_enhancers: [
        (buildingBlocks) => ({
          ...buildingBlocks,
          addChild: (bb, proxyState, key, value) => {
            if (isProxyObject(value)) {
              added.push([proxyState.proxy, key])
            }
            buildingBlocks.addChild(bb, proxyState, key, value)
          },
        }),
      ],
    })
    expect(
      added.filter(([parent]) => parent === state).map(([, key]) => key),
    ).toEqual(['other', 'child'])
    const before = snapshot(state)
    state.child.count++
    expect(snapshot(state)).not.toBe(before)
  })

  it('gives a snapshot taken during the call the snapshot of a read-only child', () => {
    const obj: any = {}
    Object.defineProperty(obj, 'child', {
      value: { count: 0 },
      enumerable: true,
      writable: false,
    })
    const snaps: object[] = []

    const state = deepProxy(obj, {
      unstable_enhancers: [
        (buildingBlocks) => ({
          ...buildingBlocks,
          createProxy: (bb, object) => {
            const proxyObject = buildingBlocks.createProxy(bb, object)
            snaps.push(snapshot(proxyObject))
            return proxyObject
          },
        }),
      ],
    })
    expect(snaps[snaps.length - 1]).toBe(snapshot(state))
    expect(snapshot(state).child).toBe(snapshot(state.child))
    expect(Object.getOwnPropertyDescriptor(state, 'child')!.writable).toBe(
      false,
    )
  })

  it('proxies a nested iterable object, which proxy() leaves as it is', () => {
    const item = {
      n: 1,
      *[Symbol.iterator]() {
        yield this.n
      },
    }

    const cloned = deepProxy({ item, map: new Map([[item, 'x']]) })
    const before = snapshot(cloned)
    cloned.item.n = 2
    expect(snapshot(cloned)).not.toBe(before)
    expect(before.item.n).toBe(1)
    expect(cloned.map.get(cloned.item)).toBe('x')
  })

  it('copies a Date, a RegExp and a typed array, and keeps other built-ins as they are', () => {
    const original = {
      at: new Date(0),
      pattern: /a/i,
      bytes: new Uint8Array([1]),
      promise: Promise.resolve(1),
    }
    const state = deepProxy(original)

    expect(state.at).not.toBe(original.at)
    expect(state.at.getTime()).toBe(0)
    expect(state.pattern).not.toBe(original.pattern)
    expect(state.pattern.test('A')).toBe(true)
    expect(state.bytes).not.toBe(original.bytes)
    expect([...state.bytes]).toEqual([1])
    expect(state.promise).toBe(original.promise)
    expect(snapshot(state).at).toBe(state.at)
  })

  it('keeps the prototype of a subclass of a Date, and keeps a DataView as it is', () => {
    class Day extends Date {
      label() {
        return `day ${this.getTime()}`
      }
    }
    const original = { day: new Day(0), view: new DataView(new ArrayBuffer(1)) }
    const state = deepProxy(original)

    expect(state.day).not.toBe(original.day)
    expect(state.day.label()).toBe('day 0')
    expect(state.view).toBe(original.view)
    state.view.setInt8(0, 5)
    expect(state.view.getInt8(0)).toBe(5)
  })

  it('gives proxy() the proxies of the copies, without checking them again', () => {
    const proto = new Proxy(
      {},
      {
        has(target, key) {
          if (key === Symbol.iterator) {
            throw new Error('Unexpected iterator check')
          }
          return Reflect.has(target, key)
        },
      },
    )
    const child = Object.assign(Object.create(proto), { n: 1 })

    const cloned = deepProxy({ child })
    expect(cloned.child.n).toBe(1)
    const before = snapshot(cloned)
    cloned.child.n = 2
    expect(snapshot(cloned)).not.toBe(before)
  })

  it('keeps a non-configurable read-only key back to the object itself', () => {
    const original: any = {}
    Object.defineProperty(original, 'self', {
      value: original,
      writable: false,
      configurable: false,
      enumerable: true,
    })

    const cloned = deepProxy(original)
    expect(cloned.self).toBe(cloned)
    expect(Object.getOwnPropertyDescriptor(cloned, 'self')).toEqual({
      value: cloned,
      writable: false,
      configurable: false,
      enumerable: true,
    })
  })

  it('keeps the order of the keys, also of a read-only one', () => {
    const original: any = { a: { n: 1 }, b: 2 }
    Object.defineProperty(original, 'a', { writable: false })

    const cloned = deepProxy(original)
    expect(Object.keys(cloned)).toEqual(['a', 'b'])
    expect(Object.getOwnPropertyDescriptor(cloned, 'a')!.writable).toBe(false)
    expect(Object.getOwnPropertyDescriptor(cloned, 'a')!.configurable).toBe(
      true,
    )
  })

  it('handles a deeply nested object', () => {
    let obj: { child?: object } = {}
    for (let i = 0; i < 1500; i++) {
      obj = { child: obj }
    }

    const cloned = deepProxy(obj)
    expect(cloned).not.toBe(obj)
    expect(cloned.child).not.toBe(obj.child)
  })

  it('handles a deeply nested cycle back to the root', () => {
    type Node = { child?: Node }
    const root: Node = {}
    let node = root
    for (let i = 0; i < 1500; i++) {
      node = node.child = {}
    }
    node.child = root

    const cloned = deepProxy(root)
    let end = cloned
    for (let i = 0; i < 1500; i++) {
      end = end.child!
    }
    expect(end.child).toBe(cloned)
  })

  it('keeps the place of a key back to an object being copied', () => {
    const original: any = { n: 0 }
    original.self = original
    original.m = 1

    const cloned = deepProxy(original)
    expect(Object.keys(cloned)).toEqual(['n', 'self', 'm'])
    expect(cloned.self).toBe(cloned)
    const before = snapshot(cloned)
    cloned.self.n = 1
    expect(snapshot(cloned)).not.toBe(before)
  })

  it('keeps a cycle through an array reactive', () => {
    const arr: unknown[] = [{ n: 1 }]
    arr.push(arr)

    const cloned = deepProxy(arr)
    expect(cloned[1]).toBe(cloned)
    const before = snapshot(cloned)
    ;(cloned[0] as { n: number }).n = 2
    expect(snapshot(cloned)).not.toBe(before)
  })

  it('throws for a Set without an iterator, rather than drop its entries', () => {
    const set: any = new Set([1, 2])
    set[Symbol.iterator] = undefined

    expect(() => deepProxy(set)).toThrow(TypeError)
  })

  it('converts native Set/Map to proxySet/proxyMap recursively', () => {
    const obj = {
      s: new Set([1, 2, 3]),
      m: new Map<string, any>([
        ['x', 1],
        ['y', { z: 9 }],
      ]),
    }

    const cloned = deepProxy(obj)

    expect(isProxySet(cloned.s)).toBe(true)
    expect(isProxyMap(cloned.m)).toBe(true)

    expect([...cloned.s]).toEqual([1, 2, 3])
    expect(cloned.m.get('x')).toBe(1)
    expect(cloned.m.get('y')).toEqual({ z: 9 })

    expect(() => cloned.s.add(99)).not.toThrow()
    expect(() => cloned.m.set('k', 42)).not.toThrow()
  })

  it('normalizes nested native Set/Map into proxySet/proxyMap', () => {
    const obj = {
      list: [new Set(['a', 'b']), { inner: new Map([['k', new Set([1, 2])]]) }],
    }

    const cloned = deepProxy(obj)
    const s0 = cloned.list[0] as unknown as Set<string>
    expect(isProxySet(s0)).toBe(true)
    expect([...s0]).toEqual(['a', 'b'])

    const m = (cloned.list[1] as any).inner as Map<string, Set<number>>
    expect(isProxyMap(m)).toBe(true)
    const innerS = m.get('k')!
    expect(isProxySet(innerS)).toBe(true)
    expect([...innerS]).toEqual([1, 2])
  })

  it('leaves functions as-is (callable identity preserved)', () => {
    const fn = vi.fn((x: number) => x * 2)
    const obj = { fn }
    const cloned = deepProxy(obj)

    expect(cloned.fn).toBe(fn)
    expect(cloned.fn(3)).toBe(6)
    expect(fn).toHaveBeenCalledWith(3)
  })

  it('preserves symbol-keyed properties and descriptors', () => {
    const sym = Symbol('secret')
    const obj: any = { visible: 1 }
    Object.defineProperty(obj, sym, {
      value: 42,
      enumerable: false,
      configurable: true,
      writable: true,
    })

    const cloned = deepProxy(obj)
    expect(cloned.visible).toBe(1)

    const desc = Object.getOwnPropertyDescriptor(cloned, sym)!
    expect(desc.enumerable).toBe(false)
    expect(desc.value).toBe(42)
  })

  it('preserves non-enumerable and non-writable string-keyed descriptors', () => {
    const obj: any = {}
    Object.defineProperty(obj, 'hidden', {
      value: 7,
      enumerable: false,
      configurable: true,
      writable: false,
    })

    const cloned = deepProxy(obj)
    const d = Object.getOwnPropertyDescriptor(cloned, 'hidden')!
    expect(d.enumerable).toBe(false)
    expect(d.writable).toBe(false)
    expect(d.value).toBe(7)
  })

  it('preserves getter/setter behavior and metadata', () => {
    const store: { _x: number } = { _x: 1 }
    const obj: any = {}
    Object.defineProperty(obj, 'x', {
      get() {
        return store._x
      },
      set(v: number) {
        store._x = v
      },
      enumerable: true,
      configurable: true,
    })

    const cloned = deepProxy(obj)
    expect(cloned.x).toBe(1)
    cloned.x = 10
    expect(store._x).toBe(10)

    const d = Object.getOwnPropertyDescriptor(cloned, 'x')!
    expect(typeof d.get).toBe('function')
    expect(typeof d.set).toBe('function')
  })

  it('preserves prototype chain of custom classes (methods continue to work)', () => {
    class Counter {
      n: number
      constructor(n: number) {
        this.n = n
      }
      inc() {
        this.n += 1
      }
    }
    const c = new Counter(5)
    const obj = { c }

    const cloned = deepProxy(obj)
    const cc = cloned.c as any
    expect(Object.getPrototypeOf(cc)).toBe(Counter.prototype)
    expect(cc.n).toBe(5)
    cc.inc()
    expect(cc.n).toBe(6)
  })

  it('handles arrays with holes and custom non-enum props', () => {
    const arr: any[] = []
    arr[2] = 'two' // holes at 0 and 1
    Object.defineProperty(arr, 'meta', {
      value: 'info',
      enumerable: false,
    })
    const obj = { arr }

    const cloned = deepProxy(obj)
    expect(0 in cloned.arr).toBe(false)
    expect(1 in cloned.arr).toBe(false)
    expect(cloned.arr[2]).toBe('two')

    const d = Object.getOwnPropertyDescriptor(cloned.arr, 'meta')!
    expect(d.enumerable).toBe(false)
    expect(d.value).toBe('info')
  })

  it('passes through objects marked with ref by identity', () => {
    const date = ref(new Date('2020-01-02T03:04:05.000Z'))
    const re = ref(/abc/gi)
    const buf = ref(new ArrayBuffer(8))
    const u8 = ref(new Uint8Array(buf))
    u8[0] = 123

    const obj = {
      date,
      re,
      buf,
      u8,
      nested: { date, u8 },
    }

    const cloned = deepProxy(obj)

    expect(cloned.date).toBe(date)
    expect(cloned.re).toBe(re)
    expect(cloned.buf).toBe(buf)
    expect(cloned.u8).toBe(u8)
    expect(cloned.nested.date).toBe(date)
    expect(cloned.nested.u8).toBe(u8)

    // functionality intact
    expect(cloned.date.getUTCFullYear()).toBe(2020)
    expect(cloned.re.test('XYZabc')).toBe(true)
    expect(cloned.u8[0]).toBe(123)
  })

  it('passes through the objects a custom isRef selects, without marking them', () => {
    const date = new Date('2020-01-02T03:04:05.000Z')
    const buf = new ArrayBuffer(8)
    const kept = new WeakSet<object>([date, buf])

    const cloned = deepProxy(
      { date, buf, nested: { date } },
      { isRef: (x) => kept.has(x) },
    )

    expect(cloned.date).toBe(date)
    expect(cloned.buf).toBe(buf)
    expect(cloned.nested.date).toBe(date)
    expect(cloned.date.getUTCFullYear()).toBe(2020)
    expect(unstable_isRef(date)).toBe(false)
  })

  it('gives an object that a custom isRef selects a proxy of the object itself, where a copy holds it', () => {
    const kept = { n: 1 }
    const list = [1]
    const marked = ref({ m: 1 })
    const isRef = (x: object) => x === kept || x === list || unstable_isRef(x)

    const state = deepProxy({ kept, list, marked }, { isRef })

    expect(state.kept).toBe(proxy(kept))
    expect(state.list).toBe(proxy(list))
    const before = snapshot(state)
    state.kept.n = 2
    state.list.push(2)
    expect(kept.n).toBe(2)
    expect(list).toEqual([1, 2])
    expect(state.marked).toBe(marked)

    const snap = snapshot(state)
    expect(before.kept).toEqual({ n: 1 })
    expect(before.list).toEqual([1])
    expect(snap).not.toBe(before)
    expect(snap.kept).toBe(snapshot(proxy(kept)))
    expect(snap.kept).toEqual({ n: 2 })
    expect(snap.list).toBe(snapshot(proxy(list)))
    expect(snap.list).toEqual([1, 2])
    expect(snap.marked).toBe(marked)
  })

  it('keeps an object that a custom isRef selects as it is under a read-only key', () => {
    const inner = { n: 1 }
    const kept = { inner }
    const source = {} as { kept: { inner: { n: number } } }
    Object.defineProperty(source, 'kept', {
      value: kept,
      writable: false,
      enumerable: true,
      configurable: true,
    })

    const state = deepProxy(source, { isRef: (x) => x === kept })

    expect(state.kept).toBe(kept)
    expect(kept.inner).toBe(inner)
    expect(snapshot(state).kept).toBe(kept)
  })

  it('keeps an object that a custom isRef selects as a Map key, and proxies it as a Map value or a Set member', () => {
    const obj = { n: 1 }

    const state = deepProxy(
      { map: new Map([[obj, obj]]), set: new Set([obj]) },
      { isRef: (x) => x === obj },
    )

    expect([...state.map.keys()][0]).toBe(obj)
    expect(state.map.get(obj)).toBe(proxy(obj))
    expect([...state.set][0]).toBe(proxy(obj))

    const before = snapshot(state)
    proxy(obj).n = 2
    const snap = snapshot(state)
    expect(before.map.get(obj)).toEqual({ n: 1 })
    expect(snap).not.toBe(before)
    expect([...snap.map.keys()][0]).toBe(obj)
    expect(snap.map.get(obj)).toBe(snapshot(proxy(obj)))
    expect([...snap.set][0]).toBe(snapshot(proxy(obj)))
  })

  it('stores a proxy that a custom isRef selects as it is', () => {
    const child = proxy({ n: 1 })

    const state = deepProxy(
      { child, map: new Map([['a', child]]), set: new Set([child]) },
      { isRef: (x) => x === child },
    )

    expect(state.child).toBe(child)
    expect(state.map.get('a')).toBe(child)
    expect([...state.set][0]).toBe(child)

    const before = snapshot(state)
    child.n = 2
    const snap = snapshot(state)
    expect(before.child).toEqual({ n: 1 })
    expect(snap).not.toBe(before)
    expect(snap.child).toBe(snapshot(child))
    expect(snap.map.get('a')).toBe(snapshot(child))
    expect([...snap.set][0]).toBe(snapshot(child))
  })

  it('throws for a snapshot, and takes a copy of it or one marked with ref', () => {
    const snap = snapshot(proxy({ n: 1 }))
    const setSnap = snapshot(proxySet([{ n: 1 }]))
    for (const obj of [snap, { snap }, new Map([['a', snap]]), setSnap]) {
      expect(() => deepProxy(obj)).toThrow('Cannot assign a Valtio snapshot')
    }

    const kept = ref(snapshot(proxy({ n: 1 })))
    const state = deepProxy({
      copy: deepClone(snap),
      set: new Set(deepClone(setSnap)),
      kept,
    })
    expect(state.copy).toEqual({ n: 1 })
    expect(state.set.has([...state.set][0]!)).toBe(true)
    expect(state.kept).toBe(kept)
  })

  it('throws for a snapshot that a custom isRef selects, as proxy() does', () => {
    const snap = snapshot(proxy({ n: 1 }))
    const isRef = (x: object) => x === snap

    expect(() => proxy({ snap })).toThrow('Cannot assign a Valtio snapshot')
    expect(() => deepProxy({ snap }, { isRef })).toThrow(
      'Cannot assign a Valtio snapshot',
    )
    expect(() => deepProxy({ map: new Map([['a', snap]]) }, { isRef })).toThrow(
      'Cannot assign a Valtio snapshot',
    )
    expect(() => deepProxy({ set: new Set([snap]) }, { isRef })).toThrow(
      'Cannot assign a Valtio snapshot',
    )
  })

  it('keeps a snapshot that a custom isRef selects under a read-only key, or of a proxyMap', () => {
    const snap = snapshot(proxy({ n: 1 }))
    const mapSnap = snapshot(proxyMap([['a', 1]]))
    const source = { mapSnap } as { mapSnap: typeof mapSnap; snap: typeof snap }
    Object.defineProperty(source, 'snap', {
      value: snap,
      writable: false,
      enumerable: true,
      configurable: true,
    })

    expect(() => deepProxy(source)).toThrow('Cannot assign a Valtio snapshot')
    const state = deepProxy(source, {
      isRef: (x) => x === snap || x === mapSnap,
    })

    expect(state.snap).toBe(snap)
    expect(state.mapSnap).toBe(mapSnap)
    expect(snapshot(state).snap).toBe(snap)
    expect(snapshot(state).mapSnap).toBe(mapSnap)
  })

  it('returns the input as it is when a custom isRef selects it', () => {
    const nested = { b: 1 }
    const top = { nested }

    expect(deepProxy(top, { isRef: (x) => x === top })).toBe(top)
    expect(top.nested).toBe(nested)
  })

  it("doesn't visit the contents of an object that a custom isRef selects", () => {
    const inner = { map: new Map([['a', 1]]) }
    const kept = { inner }

    const state = deepProxy({ kept }, { isRef: (x) => x === kept })

    expect(kept.inner).not.toBe(inner)
    expect(kept.inner).toBe(proxy(inner))
    expect(isProxyMap(state.kept.inner.map)).toBe(false)
    expect(state.kept.inner.map).toBe(inner.map)
  })

  it('copies a value marked with ref() when a custom isRef leaves out unstable_isRef', () => {
    const marked = ref({ m: 1 })

    const state = deepProxy({ marked }, { isRef: () => false })

    expect(state.marked).not.toBe(marked)
    expect(isProxyObject(state.marked)).toBe(true)
    expect(state.marked).toEqual({ m: 1 })
  })

  it('throws for a function as its second argument', () => {
    expect(() => deepProxy({}, unstable_isRef as any)).toThrow(
      'unstable_deepProxy() no longer accepts a function',
    )
  })

  it('deeply proxies inside a proxied state object while keeping primitives by value', () => {
    const state = proxy({
      title: 'hello',
      count: 1,
      nested: {
        arr: [1, 2, 3],
        s: proxySet([1, 2]),
        m: proxyMap([
          ['x', 10],
          ['y', 20],
        ]),
      },
    })

    const cloned = deepProxy(state)
    expect(cloned.title).toBe('hello')
    expect(cloned.count).toBe(1)
    expect([...cloned.nested.arr]).toEqual([1, 2, 3])
    expect([...cloned.nested.s]).toEqual([1, 2])
    expect(cloned.nested.m.get('x')).toBe(10)

    expect(() => cloned.nested.s.add(3)).not.toThrow()
    expect(() => cloned.nested.m.set('z', 30)).not.toThrow()
  })
})
