import { describe, expect, it, vi } from 'vitest'
import { batch, proxy, ref, snapshot, subscribe } from 'valtio'
import type {
  Unstable_Enhancer as Enhancer,
  Unstable_GlobalState as GlobalState,
  Unstable_PropertyChange as PropertyChange,
} from 'valtio'
import { proxyMap, proxySet, unstable_deepProxy } from 'valtio/utils'

// The global state, which an enhancer gets as its second argument.
let capturedGlobalState: GlobalState | undefined
proxy(
  {},
  {
    unstable_enhancers: [
      (blocks, globalState) => {
        capturedGlobalState = globalState
        return blocks
      },
    ],
  },
)
const globalStateOf = (_: object): GlobalState => capturedGlobalState!

const blockKeys = [
  'addChild',
  'addListener',
  'canProxy',
  'createProxy',
  'createSnapshot',
  'ensureVersion',
  'findRemovedIndices',
  'handler',
  'initializeProxy',
  'newProxy',
  'notifyUpdate',
  'objectIs',
  'proxyChild',
  'pushVersion',
  'removeChild',
  'visit',
]

describe('unstable_enhancers', () => {
  it('gives an enhancer all sixteen blocks and the global state', () => {
    let keys: string[] = []
    let state: GlobalState | undefined
    proxy(
      {},
      {
        unstable_enhancers: [
          (blocks, globalState) => {
            keys = Object.keys(blocks).sort()
            state = globalState
            return blocks
          },
        ],
      },
    )
    expect(keys).toEqual(blockKeys)
    expect(Object.isFrozen(state)).toBe(true)
    expect(Object.keys(state!).sort()).toEqual([
      'batch',
      'objectIds',
      'ownKeysKey',
      'proxyStates',
      'refSet',
      'snapshotBrand',
      'subscribedProxies',
      'targetStates',
      'versionHolder',
    ])
  })

  it('throws for an enhancer that changes the blocks or the handler it gets, and leaves other proxies alone', () => {
    const changeBlocks: Enhancer = (blocks) => {
      ;(blocks as any).objectIs = () => true
      return blocks
    }
    const changeHandler: Enhancer = (blocks) => {
      ;(blocks.handler as any).set = () => true
      return blocks
    }
    const changeGlobalState: Enhancer = (blocks, globalState) => {
      ;(globalState as any).targetStates = new WeakMap()
      return blocks
    }
    expect(() => proxy({}, { unstable_enhancers: [changeBlocks] })).toThrow(
      TypeError,
    )
    expect(() => proxy({}, { unstable_enhancers: [changeHandler] })).toThrow(
      TypeError,
    )
    expect(() =>
      proxy({}, { unstable_enhancers: [changeGlobalState] }),
    ).toThrow(TypeError)
    const state = proxy({ count: 0 })
    const callback = vi.fn()
    subscribe(state, callback)
    state.count = 1
    expect(callback).toHaveBeenCalledTimes(1)
    expect(snapshot(state)).toEqual({ count: 1 })
  })

  it('runs the first enhancer outermost', () => {
    const calls: string[] = []
    const tag =
      (name: string): Enhancer =>
      (blocks) => ({
        ...blocks,
        objectIs: (buildingBlocks, a, b) => {
          calls.push(name)
          return blocks.objectIs(buildingBlocks, a, b)
        },
      })
    const state = proxy(
      { count: 0 },
      { unstable_enhancers: [tag('a'), tag('b')] },
    )
    state.count = 1
    expect(calls).toEqual(['a', 'b'])
  })

  it('calls the enhancers once for a call, and shares one handler among its proxies', () => {
    const enhancer = vi.fn<Enhancer>((blocks) => ({ ...blocks }))
    const handlers = new Set<object>()
    const record: Enhancer = (blocks) => ({
      ...blocks,
      newProxy: (buildingBlocks, target, handler) => {
        handlers.add(handler)
        return blocks.newProxy(buildingBlocks, target, handler)
      },
    })
    const state = proxy(
      { a: { b: 1 }, c: [1, 2] },
      { unstable_enhancers: [enhancer, record] },
    )
    state.a = { b: 2 }
    expect(enhancer).toHaveBeenCalledTimes(1)
    expect(handlers.size).toBe(1)
  })

  it('replaces objectIs for the proxies of a call, nested ones too, and not for others', () => {
    // a write that is equal ignoring case changes nothing
    const caseless: Enhancer = (blocks) => ({
      ...blocks,
      objectIs: (buildingBlocks, a, b) =>
        typeof a === 'string' && typeof b === 'string'
          ? a.toLowerCase() === b.toLowerCase()
          : blocks.objectIs(buildingBlocks, a, b),
    })
    const state = proxy(
      { name: 'a', nested: { name: 'a' } },
      { unstable_enhancers: [caseless] },
    )
    const other = proxy({ name: 'a' })
    state.name = 'A'
    state.nested.name = 'A'
    other.name = 'A'
    expect(state.name).toBe('a')
    expect(state.nested.name).toBe('a')
    expect(other.name).toBe('A')
  })

  it('records each proxy with newProxy, and with createProxy after it is initialized, children first', () => {
    const made: object[] = []
    const created: object[] = []
    const record: Enhancer = (blocks) => ({
      ...blocks,
      newProxy: (buildingBlocks, target, handler) => {
        const p = blocks.newProxy(buildingBlocks, target, handler)
        made.push(target)
        return p
      },
      createProxy: (buildingBlocks, object) => {
        const p = blocks.createProxy(buildingBlocks, object)
        created.push(snapshot(p))
        return p
      },
    })
    const child = { n: 1 }
    const root = { child }
    proxy(root, { unstable_enhancers: [record] })
    expect(made).toEqual([root, child])
    expect(created).toEqual([{ n: 1 }, { child: { n: 1 } }])
  })

  it('replaces canProxy to opt Date in and to veto another value', () => {
    const plugin: Enhancer = (blocks) => ({
      ...blocks,
      canProxy: (buildingBlocks, value) =>
        value instanceof Date ||
        (!(value as { secret?: boolean })?.secret &&
          blocks.canProxy(buildingBlocks, value)),
    })
    const when = new Date(0)
    const secret = { secret: true }
    const state = proxy(
      { when, secret, plain: {} },
      { unstable_enhancers: [plugin] },
    )
    expect(state.when).not.toBe(when)
    expect(state.secret).toBe(secret)
    expect(state.plain).not.toBe(state.plain.constructor)
    // a value marked with ref() stays as it is
    const marked = ref({ n: 1 })
    state.plain = marked
    expect(state.plain).toBe(marked)
  })

  it('stores as it is an object whose proxy is there when canProxy vetoes it', () => {
    const raw = { n: 1 }
    const existing = proxy(raw)
    const veto: Enhancer = (blocks) => ({
      ...blocks,
      canProxy: (buildingBlocks, value) =>
        value !== raw && blocks.canProxy(buildingBlocks, value),
    })
    const state = proxy(
      { child: existing as { n: number } },
      { unstable_enhancers: [veto] },
    )
    const callback = vi.fn()
    subscribe(state, callback)
    state.child = raw
    expect(state.child).toBe(raw)
    expect(snapshot(state).child).not.toBe(snapshot(existing))
    expect(callback).toHaveBeenCalledTimes(1)
    existing.n++
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('keeps as it is an object that already has a proxy when canProxy vetoes it', () => {
    const raw = { n: 1 }
    const existing = proxy(raw)
    const veto: Enhancer = (blocks) => ({
      ...blocks,
      canProxy: (buildingBlocks, value) =>
        value !== raw && blocks.canProxy(buildingBlocks, value),
    })
    const state = proxy({} as { child?: object }, {
      unstable_enhancers: [veto],
    })
    state.child = raw
    expect(state.child).toBe(raw)
    expect(state.child).not.toBe(existing)
  })

  it('wraps createSnapshot for a root and the proxies nested in it, keeping cycles, shared references and the cache', () => {
    const snapped: unknown[] = []
    const record: Enhancer = (blocks) => ({
      ...blocks,
      createSnapshot: (buildingBlocks, proxyState, version) => {
        const snap = blocks.createSnapshot(buildingBlocks, proxyState, version)
        snapped.push(proxyState.target)
        return snap
      },
    })
    type Node = { name: string; self?: Node; shared?: object; other?: object }
    const shared = { n: 1 }
    const root: Node = { name: 'root', shared, other: { shared } }
    root.self = root
    const state = proxy(root, { unstable_enhancers: [record] })
    const snap = snapshot(state) as any
    expect(snap.self).toBe(snap)
    expect(snap.shared).toBe(snap.other.shared)
    expect(snapped).toContain(root)
    expect(snapped).toContain(shared)
    expect(snapshot(state)).toBe(snap)
  })

  it('wraps get, has and set, and reaches the proxy of a target through the global state', () => {
    const reads: [object, PropertyKey][] = []
    const writes: PropertyKey[] = []
    const observe: Enhancer = (blocks, globalState) => ({
      ...blocks,
      handler: {
        ...blocks.handler,
        get(target, key, receiver) {
          reads.push([globalState.targetStates.get(target)!.proxy, key])
          return blocks.handler.get
            ? blocks.handler.get(target, key, receiver)
            : Reflect.get(target, key, receiver)
        },
        has(target, key) {
          reads.push([globalState.targetStates.get(target)!.proxy, key])
          return Reflect.has(target, key)
        },
        set(target, key, value, receiver) {
          writes.push(key)
          return blocks.handler.set!(target, key, value, receiver)
        },
      },
    })
    const state = proxy({ count: 0 }, { unstable_enhancers: [observe] })
    writes.length = 0
    void state.count
    void ('count' in state)
    state.count = 1
    expect(reads).toEqual([
      [state, 'count'],
      [state, 'count'],
    ])
    expect(writes).toEqual(['count'])
    expect(snapshot(state)).toEqual({ count: 1 })
  })

  it('runs each proxy its own visit when a child made by one call is under a parent made by another', () => {
    const visited: string[] = []
    const visitAs =
      (name: string): Enhancer =>
      (blocks) => ({
        ...blocks,
        visit: (buildingBlocks, proxyState, version) => {
          visited.push(name)
          return blocks.visit(buildingBlocks, proxyState, version)
        },
      })
    const child = proxy({ n: 0 }, { unstable_enhancers: [visitAs('child')] })
    const parent = proxy({ child }, { unstable_enhancers: [visitAs('parent')] })
    const callback = vi.fn()
    subscribe(parent, callback)
    visited.length = 0
    child.n = 1
    expect(visited).toEqual(['child', 'parent'])
    expect(callback).toHaveBeenCalledTimes(1)
    expect(snapshot(parent)).toEqual({ child: { n: 1 } })
  })

  it('shows pushVersion each write of its proxies', () => {
    const versions: number[] = []
    const record: Enhancer = (blocks) => ({
      ...blocks,
      pushVersion: (buildingBlocks, proxyState, version) => {
        versions.push(version)
        blocks.pushVersion(buildingBlocks, proxyState, version)
      },
    })
    const state = proxy({ a: 0, b: { c: 0 } }, { unstable_enhancers: [record] })
    versions.length = 0
    state.a = 1
    state.b.c = 1
    expect(versions).toHaveLength(2)
    expect(versions[1]).toBeGreaterThan(versions[0]!)
  })

  it('keeps a value marked with ref() under an enhancer', () => {
    // a replacement that opts values in keeps refusing those marked
    const optAll: Enhancer = (blocks, globalState) => ({
      ...blocks,
      canProxy: (buildingBlocks, value) =>
        (value instanceof Date && !globalState.refSet.has(value)) ||
        blocks.canProxy(buildingBlocks, value),
    })
    const when = ref(new Date(0))
    const state = proxy({ when }, { unstable_enhancers: [optAll] })
    expect(state.when).toBe(when)
    expect(snapshot(state).when).toBe(when)
  })

  it('passes the option through proxyMap and proxySet', () => {
    const created: object[] = []
    const record: Enhancer = (blocks) => ({
      ...blocks,
      createProxy: (buildingBlocks, object) => {
        created.push(object)
        return blocks.createProxy(buildingBlocks, object)
      },
    })
    const map = proxyMap([['a', { n: 1 }]], { unstable_enhancers: [record] })
    const set = proxySet([{ n: 2 }], { unstable_enhancers: [record] })
    expect(created.length).toBeGreaterThan(2)
    created.length = 0
    map.set('b', { n: 3 })
    set.add({ n: 4 })
    expect(created).toContainEqual({ n: 3 })
    expect(created).toContainEqual({ n: 4 })
  })

  it('retries a failed initialization through initializeProxy alone', () => {
    const created = vi.fn()
    const initialized = vi.fn()
    const record: Enhancer = (blocks) => ({
      ...blocks,
      createProxy: (buildingBlocks, object) => {
        created()
        return blocks.createProxy(buildingBlocks, object)
      },
      initializeProxy: (buildingBlocks, proxyState) => {
        initialized()
        blocks.initializeProxy(buildingBlocks, proxyState)
      },
    })
    const nested = proxy({ n: 1 })
    const obj = { snap: snapshot(nested) as object }
    expect(() => proxy(obj, { unstable_enhancers: [record] })).toThrow(
      'Cannot assign a Valtio snapshot',
    )
    expect(created).toHaveBeenCalledTimes(2)
    expect(initialized).toHaveBeenCalledTimes(1)
    obj.snap = { n: 2 }
    const state = proxy(obj)
    expect(created).toHaveBeenCalledTimes(3) // for the new child
    expect(initialized).toHaveBeenCalledTimes(3)
    expect(snapshot(state)).toEqual({ snap: { n: 2 } })
  })

  it('makes no change to the array of enhancers after creation reach the proxy or its children', () => {
    const calls: string[] = []
    const tag =
      (name: string): Enhancer =>
      (blocks) => ({
        ...blocks,
        createProxy: (buildingBlocks, object) => {
          calls.push(name)
          return blocks.createProxy(buildingBlocks, object)
        },
      })
    const enhancers = [tag('a')]
    const state = proxy({} as { child?: object }, {
      unstable_enhancers: enhancers,
    })
    enhancers.push(tag('b'))
    state.child = {}
    expect(calls).toEqual(['a', 'a'])
  })

  it('delivers the subscriptions of an enhanced proxy, proxyMap and proxySet with those of another proxy, after batch() and after a write', () => {
    const noop: Enhancer = (blocks) => ({ ...blocks })
    const state = proxy({ n: 0 }, { unstable_enhancers: [noop] })
    const map = proxyMap<string, number>([], { unstable_enhancers: [noop] })
    const set = proxySet<number>([], { unstable_enhancers: [noop] })
    const plain = proxy({ n: 0 })
    const order: string[] = []
    subscribe(state, () => order.push('state'))
    subscribe(map, () => order.push('map'))
    subscribe(set, () => order.push('set'))
    subscribe(plain, () => order.push('plain'))
    batch(() => {
      state.n = 1
      map.set('a', 1)
      set.add(1)
      plain.n = 1
      expect(order).toEqual([])
    })
    expect(order).toEqual(['state', 'map', 'set', 'plain'])
    order.length = 0
    state.n = 2
    expect(order).toEqual(['state'])
  })

  it('keeps the delivery when pushVersion is replaced in full, nearest first, and reports an error in a microtask', async () => {
    const own: Enhancer = (blocks) => ({
      ...blocks,
      pushVersion: (_, proxyState, version) => {
        const queue = [proxyState]
        for (const state of queue) {
          const { buildingBlocks } = state
          buildingBlocks
            .visit(buildingBlocks, state, version)
            ?.forEach((link) => {
              const parent = link[0].deref()
              if (parent) {
                queue.push(parent)
              }
            })
        }
      },
    })
    const state = proxy({ child: { n: 0 } }, { unstable_enhancers: [own] })
    const order: string[] = []
    subscribe(state.child, () => order.push('child'))
    subscribe(state, () => {
      order.push('root')
      throw new Error('subscriber')
    })
    const errors: unknown[] = []
    const onError = (error: unknown) => errors.push(error)
    process.on('uncaughtException', onError)
    try {
      state.child.n = 1
      expect(order).toEqual(['child', 'root'])
      await new Promise((resolve) => setTimeout(resolve))
    } finally {
      process.off('uncaughtException', onError)
    }
    expect(errors).toEqual([new Error('subscriber')])
  })

  it('keeps the delivery when notifyUpdate is replaced in full, without key listeners', () => {
    const own: Enhancer = (blocks, globalState) => ({
      ...blocks,
      notifyUpdate: (buildingBlocks, proxyState) => {
        buildingBlocks.pushVersion(
          buildingBlocks,
          proxyState,
          ++globalState.versionHolder[0],
        )
      },
    })
    const state = proxy({ n: 0 }, { unstable_enhancers: [own] })
    const callback = vi.fn()
    const onKey = vi.fn()
    subscribe(state, callback)
    subscribe(state, onKey, { keys: ['n'] })
    state.n = 1
    expect(callback).toHaveBeenCalledTimes(1)
    expect(onKey).not.toHaveBeenCalled()
    expect(snapshot(state)).toEqual({ n: 1 })
  })

  it('delivers the subscriptions of a write whose notifyUpdate wrapper throws after the block', () => {
    const throwAfter: Enhancer = (blocks) => ({
      ...blocks,
      notifyUpdate: (buildingBlocks, proxyState, keys, changes) => {
        blocks.notifyUpdate(buildingBlocks, proxyState, keys, changes)
        if (!proxyState.initializing) {
          throw new Error('after the block')
        }
      },
    })
    const state = proxy({ count: 0 }, { unstable_enhancers: [throwAfter] })
    const callback = vi.fn()
    subscribe(state, callback)
    expect(() => {
      state.count++
    }).toThrow('after the block')
    expect(state.count).toBe(1)
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('gives a snapshot in a createProxy wrapper of a proxySet and a proxyMap their final keys', () => {
    const keys: string[][] = []
    const record: Enhancer = (blocks) => ({
      ...blocks,
      createProxy: (buildingBlocks, object) => {
        const p = blocks.createProxy(buildingBlocks, object)
        keys.push(Object.keys(snapshot(p)))
        return p
      },
    })
    proxySet([1], { unstable_enhancers: [record] })
    proxyMap([[1, 2]], { unstable_enhancers: [record] })
    // the collections are the last ones created, after their internals
    expect(keys.filter((k) => k.includes('data'))).toEqual([])
  })

  it('delivers a write made by a key listener after the walk of the write that ran it', () => {
    // a key listener that copies a to b, added through the block
    const echo: Enhancer = (blocks) => ({
      ...blocks,
      createProxy: (buildingBlocks, object) => {
        const p = blocks.createProxy(buildingBlocks, object) as {
          a: number
          b: number
        }
        const { proxyStates } = globalStateOf(p)
        const proxyState = proxyStates.get(p)!
        buildingBlocks.addListener(
          buildingBlocks,
          proxyState,
          () => {
            p.b = p.a
          },
          ['a'],
        )
        return p
      },
    })
    const state = proxy({ a: 0, b: 0 }, { unstable_enhancers: [echo] })
    let seen: unknown
    subscribe(
      state,
      () => {
        seen = snapshot(state)
      },
      { keys: ['a'] },
    )
    void snapshot(state)
    state.a = 1
    expect(seen).toEqual({ a: 1, b: 1 })
  })

  it('keeps the proxy of the first creation, ignoring a later option', () => {
    const enhancer = vi.fn<Enhancer>((blocks) => blocks)
    const obj = { n: 0 }
    const first = proxy(obj)
    expect(proxy(obj, { unstable_enhancers: [enhancer] })).toBe(first)
    expect(enhancer).not.toHaveBeenCalled()
  })

  it('keeps a snapshot fresh after a visit wrapper writes to a child shared under two keys', () => {
    let written = false
    const writeOnce: Enhancer = (blocks) => ({
      ...blocks,
      visit: (buildingBlocks, proxyState, version) => {
        const links = blocks.visit(buildingBlocks, proxyState, version)
        const { target } = proxyState as { target: { count?: number } }
        if (!written && 'count' in target) {
          written = true
          ;(proxyState.proxy as { count: number }).count++
        }
        return links
      },
    })
    const child = { count: 0 }
    const state = proxy(
      { left: child, right: child },
      { unstable_enhancers: [writeOnce] },
    )
    void snapshot(state)
    state.left.count++
    expect(state.left.count).toBe(2)
    expect(snapshot(state).left.count).toBe(2)
    expect(snapshot(state).right.count).toBe(2)
  })

  it('gives a subscription a consistent snapshot after a write to a leaf held at two depths', () => {
    const leaf = { count: 0 }
    const state = proxy({ direct: leaf, branch: { leaf } })
    let seen: unknown
    subscribe(state, () => {
      seen = snapshot(state)
    })
    state.direct.count = 1
    expect(seen).toEqual({
      direct: { count: 1 },
      branch: { leaf: { count: 1 } },
    })
  })

  it('returns plain sets from the set operations of a snapshot, keeping two snapshots of one object that match no member', () => {
    const obj = { n: 0 }
    const other = proxy(obj)
    const before = snapshot(other)
    other.n = 1
    const after = snapshot(other)
    const set = proxySet<object>([])
    const union = snapshot(set).union(new Set([before, after]))
    expect(union).toBeInstanceOf(Set)
    expect(union.size).toBe(2)
  })

  describe('set operations', () => {
    const counting = () => {
      const calls = vi.fn()
      const created: object[] = []
      const enhancer: Enhancer = (blocks) => {
        calls()
        return {
          ...blocks,
          createProxy: (buildingBlocks, object) => {
            created.push(object)
            return blocks.createProxy(buildingBlocks, object)
          },
        }
      }
      return { calls, created, enhancer }
    }

    it.each(['union', 'symmetricDifference'] as const)(
      'gives a plain object from the other collection the receiver blocks in %s, without calling the enhancer again',
      (method) => {
        const { calls, created, enhancer } = counting()
        const set = proxySet<object>([], { unstable_enhancers: [enhancer] })
        const obj = { n: 1 }
        const result = (set as any)[method](new Set([obj])) as Set<object>
        expect(calls).toHaveBeenCalledTimes(1)
        expect(created).toContain(obj)
        expect([...result]).toEqual([obj])
        expect([...result][0]).not.toBe(obj)
      },
    )

    it.each(['intersection', 'difference'] as const)(
      'makes no proxy for an object that %s only checks',
      (method) => {
        const set = proxySet<object>([{ n: 1 }])
        const obj = { n: 2 }
        ;(set as any)[method](new Set([obj]))
        expect(globalStateOf(obj).targetStates.has(obj)).toBe(false)
      },
    )

    it('shares the enhancer state with a derived set', () => {
      let count = 0
      const counter: Enhancer = (blocks) => ({
        ...blocks,
        notifyUpdate: (buildingBlocks, proxyState, keys, changes) => {
          ++count
          blocks.notifyUpdate(buildingBlocks, proxyState, keys, changes)
        },
      })
      const set = proxySet([1], { unstable_enhancers: [counter] })
      const derived = set.union(new Set([2]))
      count = 0
      derived.add(3)
      expect(count).toBeGreaterThan(0)
    })
  })

  it('passes the option of unstable_deepProxy to each proxy, proxyMap and proxySet it makes, with cycles', () => {
    const created: object[] = []
    const record: Enhancer = (blocks) => ({
      ...blocks,
      createProxy: (buildingBlocks, object) => {
        created.push(object)
        return blocks.createProxy(buildingBlocks, object)
      },
    })
    type Node = { self?: Node; map: Map<string, object>; set: Set<object> }
    const node: Node = { map: new Map([['a', { n: 1 }]]), set: new Set([{}]) }
    node.self = node
    const state = unstable_deepProxy(node, { unstable_enhancers: [record] })
    expect(state.self).toBe(state)
    const before = created.length
    state.map.set('b', { n: 2 })
    ;(state.set as Set<object>).add({ m: 1 })
    expect(created.length).toBe(before + 2)
  })

  it('wraps a proxy with the veto on either layer, linking what the inner one stored', () => {
    const veto: Enhancer = (blocks) => ({
      ...blocks,
      canProxy: (buildingBlocks, value) =>
        !(value as { vetoed?: boolean })?.vetoed &&
        blocks.canProxy(buildingBlocks, value),
    })
    // the veto on the outer one: the inner one stores a proxy, and the outer
    // one follows it
    {
      const inner = proxy({} as { child?: { count: number } })
      const outer = proxy(inner, { unstable_enhancers: [veto] })
      const callback = vi.fn()
      subscribe(outer, callback)
      outer.child = { count: 0 }
      expect(inner.child).not.toBe(undefined)
      void snapshot(outer)
      outer.child!.count++
      expect(snapshot(outer)).toEqual({ child: { count: 1 } })
      expect(callback).toHaveBeenCalledTimes(2)
    }
    // the veto on the inner one: both store the object as it is
    {
      const inner = proxy({} as { child?: object }, {
        unstable_enhancers: [veto],
      })
      const outer = proxy(inner)
      const raw = { vetoed: true }
      outer.child = raw
      expect(inner.child).toBe(raw)
      expect(outer.child).toBe(raw)
    }
  })

  it('gives an object its proxy from the enhancers of the parent before a write that is refused', () => {
    const a = vi.fn<Enhancer>((blocks) => blocks)
    const b = vi.fn<Enhancer>((blocks) => blocks)
    const target = Object.defineProperty({}, 'child', {
      value: null,
      writable: false,
      configurable: false,
    })
    const state = proxy(target, { unstable_enhancers: [a] })
    const raw = { n: 0 }
    expect(Reflect.set(state, 'child', raw)).toBe(false)
    // the first creation keeps the proxy, as documented; a proxy() call
    // before the write gives it other enhancers
    proxy(raw, { unstable_enhancers: [b] })
    expect(b).not.toHaveBeenCalled()
  })

  it('asks proxyChild before skipping a write of an object whose proxy is stored', () => {
    const raw = { count: 0 }
    const child = proxy(raw)
    const keepRaw: Enhancer = (blocks) => ({
      ...blocks,
      proxyChild: (buildingBlocks, proxyState, value) =>
        value === raw
          ? value
          : blocks.proxyChild(buildingBlocks, proxyState, value),
    })
    const state = proxy(
      { child: child as { count: number } },
      { unstable_enhancers: [keepRaw] },
    )
    const callback = vi.fn()
    subscribe(state, callback)
    state.child = raw
    expect(state.child).toBe(raw)
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('links through a proxy of a proxy what a setter of the inner one stored', () => {
    let stored: { n: number } | undefined
    const inner = proxy({
      get value() {
        return stored
      },
      set value(v) {
        stored = v
      },
    })
    const outer = proxy(inner)
    outer.value = { n: 0 }
    const callback = vi.fn()
    subscribe(outer, callback)
    outer.value!.n++
    expect(callback).toHaveBeenCalledTimes(1)
    expect(snapshot(outer).value).toEqual({ n: 1 })
  })

  it('throws the error of a write, not one of a notifyUpdate wrapper after it', () => {
    const thrower: Enhancer = (blocks) => ({
      ...blocks,
      notifyUpdate: (buildingBlocks, proxyState, keys, changes) => {
        blocks.notifyUpdate(buildingBlocks, proxyState, keys, changes)
        if (!proxyState.initializing) {
          throw new Error('from notifyUpdate')
        }
      },
    })
    const target = new Proxy(
      { a: 0 },
      {
        set(t, key, value, receiver) {
          Reflect.set(t, key, value, receiver)
          if (value === 1) {
            throw new Error('from the write')
          }
          return true
        },
      },
    )
    const state = proxy(target, { unstable_enhancers: [thrower] })
    expect(() => {
      state.a = 1
    }).toThrow('from the write')
  })

  it('notifies through a proxy of a proxy a value replaced, even when the outer objectIs calls it equal', () => {
    const written = { n: 0 }
    // equal contents are equal, except for the raw object written, so that
    // the write isn't skipped before it reaches the inner proxy
    const byContents: Enhancer = (blocks) => ({
      ...blocks,
      objectIs: (_, a, b) =>
        Object.is(a, b) ||
        (b !== written && JSON.stringify(a) === JSON.stringify(b)),
    })
    const inner = proxy({ child: { n: 0 } })
    const outer = proxy(inner, { unstable_enhancers: [byContents] })
    const callback = vi.fn()
    subscribe(outer, callback)
    const before = snapshot(outer)
    const prevChild = outer.child
    outer.child = written
    expect(outer.child).not.toBe(prevChild)
    expect(snapshot(outer)).not.toBe(before)
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('calls objectIs of a proxy of a proxy only for a write', () => {
    const calls: unknown[][] = []
    const spy: Enhancer = (blocks) => ({
      ...blocks,
      objectIs: (buildingBlocks, a, b) => {
        calls.push([a, b])
        return blocks.objectIs(buildingBlocks, a, b)
      },
    })
    const outer = proxy(proxy({ a: 1 }), { unstable_enhancers: [spy] })
    expect(calls).toEqual([])
    outer.a = 2
    expect(calls).toEqual([
      [1, 2],
      [1, 2],
    ])
  })

  it('compares a value through a proxy of a proxy with the outer objectIs', () => {
    const never: Enhancer = (blocks) => ({ ...blocks, objectIs: () => false })
    const outer = proxy(proxy({ a: 1 }, { unstable_enhancers: [never] }), {
      unstable_enhancers: [never],
    })
    const callback = vi.fn()
    subscribe(outer, callback)
    outer.a = 1
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('lets the inner proxy decide whether writing back an object whose proxy is stored changes anything', () => {
    const veto =
      (raw: object): Enhancer =>
      (blocks) => ({
        ...blocks,
        canProxy: (buildingBlocks, value) =>
          value !== raw && blocks.canProxy(buildingBlocks, value),
      })
    // the veto on the outer one: the inner one keeps its proxy
    {
      const raw = { n: 0 }
      const child = proxy(raw)
      const inner = proxy({ child: child as { n: number } })
      const outer = proxy(inner, { unstable_enhancers: [veto(raw)] })
      const callback = vi.fn()
      subscribe(outer, callback)
      const before = snapshot(outer)
      outer.child = raw
      expect(outer.child).toBe(child)
      expect(snapshot(outer)).toBe(before)
      expect(callback).not.toHaveBeenCalled()
    }
    // the veto on the inner one: both store the object as it is
    {
      const raw = { n: 0 }
      const inner = proxy(
        { child: proxy(raw) as { n: number } },
        {
          unstable_enhancers: [veto(raw)],
        },
      )
      const outer = proxy(inner)
      outer.child = raw
      expect(inner.child).toBe(raw)
      expect(outer.child).toBe(raw)
    }
  })

  describe('a defineProperty trap of its own', () => {
    // A trap that links and notifies a definition, and skips the one that
    // Valtio's set makes through Reflect.set, marked by target and key.
    const definer: Enhancer = (blocks, globalState) => {
      let mark: readonly [object, string | symbol] | undefined
      return {
        ...blocks,
        notifyUpdate: (buildingBlocks, proxyState, keys, changes) => {
          mark = undefined
          blocks.notifyUpdate(buildingBlocks, proxyState, keys, changes)
        },
        handler: {
          ...blocks.handler,
          set(target, key, value, receiver) {
            const outer = mark
            mark = [target, key]
            try {
              return blocks.handler.set!(target, key, value, receiver)
            } finally {
              mark = outer
            }
          },
          defineProperty(target, key, desc) {
            if (mark && mark[0] === target && mark[1] === key) {
              mark = undefined
              return Reflect.defineProperty(target, key, desc)
            }
            const proxyState = globalState.targetStates.get(target)!
            const { buildingBlocks } = proxyState
            const prev = Reflect.getOwnPropertyDescriptor(target, key)
            const fixed =
              prev && !prev.configurable && 'value' in prev && !prev.writable
            const readOnly =
              'value' in desc &&
              (desc.configurable ?? (prev ? prev.configurable : false)) ===
                false &&
              (desc.writable ?? (prev ? prev.writable : false)) === false
            const isArray = Array.isArray(target)
            const prevLength = isArray ? (target as unknown[]).length : 0
            const prevLengthDesc = isArray
              ? Reflect.getOwnPropertyDescriptor(target, 'length')
              : undefined
            const removedIndices =
              isArray && key === 'length' && 'value' in desc
                ? buildingBlocks.findRemovedIndices(
                    buildingBlocks,
                    proxyState,
                    desc.value,
                  )
                : []
            const next =
              'value' in desc && !readOnly && !fixed
                ? {
                    ...desc,
                    value: buildingBlocks.proxyChild(
                      buildingBlocks,
                      proxyState,
                      desc.value,
                    ),
                  }
                : desc
            const removedDescs = removedIndices.map((index) =>
              Reflect.getOwnPropertyDescriptor(target, index),
            )
            const result = Reflect.defineProperty(target, key, next)
            const keys: (string | symbol)[] = []
            const changes: PropertyChange[] = []
            if (result) {
              if ('value' in next || 'get' in next || 'set' in next) {
                buildingBlocks.removeChild(buildingBlocks, proxyState, key)
                buildingBlocks.addChild(
                  buildingBlocks,
                  proxyState,
                  key,
                  next.value,
                )
              }
              keys.push(key)
              const now = Reflect.getOwnPropertyDescriptor(target, key)
              changes.push({ key, prev, next: now })
              if (!prev || prev.enumerable !== now?.enumerable) {
                keys.push(globalState.ownKeysKey)
              }
            }
            if (isArray && (target as unknown[]).length !== prevLength) {
              if (!keys.includes('length')) {
                keys.push('length')
                changes.push({
                  key: 'length',
                  prev: prevLengthDesc,
                  next: Reflect.getOwnPropertyDescriptor(target, 'length'),
                })
              }
              let removed = false
              removedIndices.forEach((index, i) => {
                if (!Object.prototype.hasOwnProperty.call(target, index)) {
                  buildingBlocks.removeChild(buildingBlocks, proxyState, index)
                  keys.push(index)
                  changes.push({
                    key: index,
                    prev: removedDescs[i],
                    next: undefined,
                  })
                  removed = true
                }
              })
              if (removed && !keys.includes(globalState.ownKeysKey)) {
                keys.push(globalState.ownKeysKey)
              }
            }
            if (keys.length) {
              buildingBlocks.notifyUpdate(
                buildingBlocks,
                proxyState,
                keys,
                changes,
              )
            }
            return result
          },
        },
      }
    }

    it('notifies once for a definition and once for an assignment, and links a defined child', () => {
      const state = proxy({} as { a?: number; child?: { n: number } }, {
        unstable_enhancers: [definer],
      })
      const callback = vi.fn()
      subscribe(state, callback)
      Object.defineProperty(state, 'a', {
        value: 1,
        writable: true,
        enumerable: true,
        configurable: true,
      })
      expect(callback).toHaveBeenCalledTimes(1)
      state.a = 2
      expect(callback).toHaveBeenCalledTimes(2)
      Object.defineProperty(state, 'child', {
        value: { n: 0 },
        writable: true,
        enumerable: true,
        configurable: true,
      })
      expect(callback).toHaveBeenCalledTimes(3)
      state.child!.n = 1
      expect(callback).toHaveBeenCalledTimes(4)
      expect(snapshot(state)).toEqual({ a: 2, child: { n: 1 } })
    })

    it('takes a definition made by a subscriber during delivery as its own', () => {
      const state = proxy({ a: 0 } as { a: number; child?: { n: number } }, {
        unstable_enhancers: [definer],
      })
      const onChild = vi.fn()
      subscribe(state, onChild, { keys: ['child'] })
      const unsubscribe = subscribe(state, () => {
        unsubscribe()
        Object.defineProperty(state, 'child', {
          value: { n: 0 },
          writable: true,
          enumerable: true,
          configurable: true,
        })
      })
      void snapshot(state)
      state.a = 1
      expect(onChild).toHaveBeenCalledTimes(1)
      expect(snapshot(state)).toEqual({ a: 1, child: { n: 0 } })
      state.child!.n = 1
      expect(snapshot(state).child).toEqual({ n: 1 })
    })

    it('keeps the value of a new key defined non-configurable and read-only', () => {
      const state = proxy({} as { child?: object }, {
        unstable_enhancers: [definer],
      })
      const callback = vi.fn()
      subscribe(state, callback)
      const raw = { n: 0 }
      Object.defineProperty(state, 'child', { value: raw })
      expect(state.child).toBe(raw)
      expect(callback).toHaveBeenCalledTimes(1)
    })

    it('notifies the own keys for a new key and a change of enumerability alone, and keeps the child for a change of attributes alone', () => {
      const state = proxy({ child: { n: 0 } } as { child: { n: number } }, {
        unstable_enhancers: [definer],
      })
      const onOwnKeys = vi.fn()
      subscribe(state, onOwnKeys, { ownKeys: true })
      Object.defineProperty(state, 'b', {
        value: 1,
        enumerable: true,
        configurable: true,
        writable: true,
      })
      expect(onOwnKeys).toHaveBeenCalledTimes(1)
      Object.defineProperty(state, 'b', { enumerable: false })
      expect(onOwnKeys).toHaveBeenCalledTimes(2)
      void snapshot(state)
      Object.defineProperty(state, 'child', { enumerable: false })
      state.child.n = 1
      expect(snapshot(state).child).toEqual({ n: 1 })
    })

    it('reconciles the length of an array, past the end and for a shorter length that fails partway', () => {
      const state = proxy([{ n: 0 }, { n: 1 }, { n: 2 }], {
        unstable_enhancers: [definer],
      })
      const onLength = vi.fn()
      subscribe(state, onLength, { keys: ['length'] })
      Object.defineProperty(state, 5, {
        value: 5,
        writable: true,
        enumerable: true,
        configurable: true,
      })
      expect(onLength).toHaveBeenCalledTimes(1)
      expect(snapshot(state)).toHaveLength(6)
      // index 1 can't be deleted
      Object.defineProperty(state, 1, { configurable: false })
      const kept = state[1]!
      expect(Reflect.defineProperty(state, 'length', { value: 0 })).toBe(false)
      expect(state).toHaveLength(2)
      expect(onLength).toHaveBeenCalledTimes(2)
      kept.n = 10
      expect(snapshot(state)[1]).toEqual({ n: 10 })
    })

    it('keeps a child under a key that cannot be deleted linked when deleting it fails', () => {
      const state = proxy({} as { child?: { n: number } }, {
        unstable_enhancers: [definer],
      })
      Object.defineProperty(state, 'child', {
        value: { n: 0 },
        writable: true,
        enumerable: true,
        configurable: false,
      })
      const callback = vi.fn()
      subscribe(state, callback)
      expect(Reflect.deleteProperty(state, 'child')).toBe(false)
      state.child!.n = 1
      expect(callback).toHaveBeenCalledTimes(1)
      expect(snapshot(state)).toEqual({ child: { n: 1 } })
    })
  })
})

describe('the changes that notifyUpdate gets', () => {
  // Records the keys and changes of each write made after initialization.
  const recorder = () => {
    const calls: {
      keys: (string | symbol)[]
      changes: PropertyChange[]
    }[] = []
    const enhancer: Enhancer = (blocks) => ({
      ...blocks,
      notifyUpdate: (buildingBlocks, proxyState, keys, changes) => {
        if (!proxyState.initializing) {
          calls.push({ keys: [...keys], changes: [...changes] })
        }
        blocks.notifyUpdate(buildingBlocks, proxyState, keys, changes)
      },
    })
    return { calls, options: { unstable_enhancers: [enhancer] } }
  }
  const valueDesc = (value: unknown) => ({
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
  const lengthDesc = (value: number) => ({
    value,
    writable: true,
    enumerable: false,
    configurable: false,
  })

  it('gives the descriptors of a key before and after a write', () => {
    const { calls, options } = recorder()
    const state = proxy({ a: 1 }, options)
    state.a = 2
    expect(calls).toEqual([
      {
        keys: ['a'],
        changes: [{ key: 'a', prev: valueDesc(1), next: valueDesc(2) }],
      },
    ])
  })

  it('gives no previous descriptor for an added key, and no change for the own keys', () => {
    const { calls, options } = recorder()
    const state = proxy({} as { b?: number }, options)
    state.b = 1
    expect(calls).toEqual([
      {
        keys: ['b', globalStateOf(state).ownKeysKey],
        changes: [{ key: 'b', prev: undefined, next: valueDesc(1) }],
      },
    ])
  })

  it('gives no next descriptor for a deleted key', () => {
    const { calls, options } = recorder()
    const state = proxy({ a: 1 } as { a?: number }, options)
    delete state.a
    expect(calls).toEqual([
      {
        keys: ['a', globalStateOf(state).ownKeysKey],
        changes: [{ key: 'a', prev: valueDesc(1), next: undefined }],
      },
    ])
  })

  it('gives the proxy that is stored, not the object that is written', () => {
    const { calls, options } = recorder()
    const state = proxy({} as { child?: { n: number } }, options)
    const child = { n: 1 }
    state.child = child
    const next = calls[0]!.changes[0]!.next
    expect(next?.value).not.toBe(child)
    expect(next?.value).toBe(state.child)
  })

  it('gives the length of an array that a write past the end lengthens', () => {
    const { calls, options } = recorder()
    const state = proxy([1], options)
    state.push(2)
    expect(calls).toEqual([
      {
        keys: ['1', globalStateOf(state).ownKeysKey, 'length'],
        changes: [
          { key: '1', prev: undefined, next: valueDesc(2) },
          { key: 'length', prev: lengthDesc(1), next: lengthDesc(2) },
        ],
      },
    ])
  })

  it('gives each index that a shorter length removes, when the proxy has a key listener', () => {
    const { calls, options } = recorder()
    const state = proxy([1, 2, 3], options)
    subscribe(state, () => {}, { keys: ['2'] })
    state.length = 1
    expect(calls).toEqual([
      {
        keys: ['length', '1', '2', globalStateOf(state).ownKeysKey],
        changes: [
          { key: 'length', prev: lengthDesc(3), next: lengthDesc(1) },
          { key: '1', prev: valueDesc(2), next: undefined },
          { key: '2', prev: valueDesc(3), next: undefined },
        ],
      },
    ])
  })

  it('calls notifyUpdate for no write that changes nothing', () => {
    const { calls, options } = recorder()
    const state = proxy({ a: 1 }, options)
    state.a = 1
    expect(calls).toEqual([])
  })
})
