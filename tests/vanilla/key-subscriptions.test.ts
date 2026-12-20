import { describe, expect, it, vi } from 'vitest'
import { batch, proxy, subscribe } from 'valtio'
import { getGlobalState } from '../test-utils.js'

const globalState = getGlobalState()

describe('subscribe with keys', () => {
  it('calls back with no arguments for a set or delete of a listed key', () => {
    const state = proxy<{ a?: number; b: number }>({ a: 0, b: 0 })
    const callback = vi.fn()
    subscribe(state, callback, { keys: ['a'] })

    state.a = 1
    expect(callback).toHaveBeenCalledExactlyOnceWith()

    delete state.a
    expect(callback).toHaveBeenCalledTimes(2)
  })

  it('ignores other keys and writes under a listed key', () => {
    const state = proxy({ a: { count: 0 }, b: 0 })
    const callback = vi.fn()
    subscribe(state, callback, { keys: ['a'] })

    state.b = 1
    state.a.count = 1
    expect(callback).not.toHaveBeenCalled()

    const oldA = state.a
    state.a = { count: 2 }
    expect(callback).toHaveBeenCalledTimes(1)
    oldA.count = 3
    state.a.count = 3
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('ignores an unchanged value and a delete of an absent key', () => {
    const state = proxy<{ a: number; b?: number }>({ a: 0 })
    const callback = vi.fn()
    subscribe(state, callback, { keys: ['a', 'b'] })

    state.a = 0
    delete state.b
    expect(callback).not.toHaveBeenCalled()
  })

  it('hears the index and the length that an array write changes', () => {
    const state = proxy([0, 1, 2])
    const onIndex = vi.fn()
    const onLength = vi.fn()
    subscribe(state, onIndex, { keys: ['3'] })
    subscribe(state, onLength, { keys: ['length'] })

    state.push(3)
    expect(onIndex).toHaveBeenCalledTimes(1)
    expect(onLength).toHaveBeenCalledTimes(1)

    state[0] = 10
    expect(onLength).toHaveBeenCalledTimes(1)

    state[state.length] = 4
    expect(onLength).toHaveBeenCalledTimes(2)
  })

  it('hears the indices removed by shortening an array', () => {
    const state = proxy([{ count: 0 }, { count: 1 }, { count: 2 }])
    const removed = state[2]!
    const onRemoved = vi.fn()
    const onKept = vi.fn()
    const onAll = vi.fn()
    subscribe(state, onRemoved, { keys: ['2'] })
    subscribe(state, onKept, { keys: ['0'] })
    subscribe(state, onAll)

    state.length = 1
    expect(onRemoved).toHaveBeenCalledTimes(1)
    expect(onKept).not.toHaveBeenCalled()
    expect(onAll).toHaveBeenCalledTimes(1)

    // the removed item is no longer a child of the array
    removed.count = 3
    expect(onAll).toHaveBeenCalledTimes(1)
  })

  it('hears an index removed by pop once', () => {
    const state = proxy([1, 2])
    const onIndex = vi.fn()
    const onOwnKeys = vi.fn()
    subscribe(state, onIndex, { keys: ['1'] })
    subscribe(state, onOwnKeys, { ownKeys: true })

    // pop deletes the index, then sets the length
    state.pop()
    expect(onIndex).toHaveBeenCalledTimes(1)
    expect(onOwnKeys).toHaveBeenCalledTimes(1)
  })

  it('ignores the holes past a shorter length', () => {
    const state = proxy<number[]>([0])
    state.length = 3
    const onHole = vi.fn()
    const onLength = vi.fn()
    const onOwnKeys = vi.fn()
    subscribe(state, onHole, { keys: ['2'] })
    subscribe(state, onLength, { keys: ['length'] })
    subscribe(state, onOwnKeys, { ownKeys: true })

    state.length = 1
    expect(onHole).not.toHaveBeenCalled()
    expect(onOwnKeys).not.toHaveBeenCalled()
    expect(onLength).toHaveBeenCalledTimes(1)
  })

  it('shortens a sparse array that nothing depends on without visiting its holes', () => {
    const state = proxy<number[]>([])
    state.length = 10_000_000
    state[5] = 5
    const callback = vi.fn()
    subscribe(state, callback)

    const start = performance.now()
    state.length = 0
    // visiting every index would take seconds
    expect(performance.now() - start).toBeLessThan(100)
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('throws for an invalid length without looking for indices', () => {
    const state = proxy([1, 2])
    subscribe(state, () => {}, { keys: ['length'] })

    expect(() => {
      state.length = -Infinity
    }).toThrow(RangeError)
    expect(state).toEqual([1, 2])
  })

  it('hears a length set by a setter once', () => {
    class List extends Array<number> {
      set size(value: number) {
        this.length = value
      }
    }
    const state = proxy(new List(1, 2, 3))
    const onLength = vi.fn()
    subscribe(state, onLength, { keys: ['length'] })
    ;(state as { size: number }).size = 1
    expect(onLength).toHaveBeenCalledTimes(1)
    expect(state.length).toBe(1)
  })

  it('calls back once per batch', () => {
    const state = proxy({ a: 0, b: 0 })
    const callback = vi.fn()
    subscribe(state, callback, { keys: ['a', 'b', 'a'] })

    batch(() => {
      state.a = 1
      state.b = 1
      state.a = 2
    })
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('stops after unsubscribing', () => {
    const state = proxy({ a: 0 })
    const callback = vi.fn()
    const unsubscribe = subscribe(state, callback, { keys: ['a', 'a'] })

    unsubscribe()
    state.a = 1
    expect(callback).not.toHaveBeenCalled()
  })

  it('does not link the subtree', () => {
    const state = proxy({ child: { count: 0 } })
    const childParentLinks = globalState.proxyStates.get(
      state.child,
    )!.parentLinks

    subscribe(state, () => {}, { keys: ['child'], ownKeys: true })
    expect(childParentLinks.size).toBe(0)

    subscribe(state, () => {})
    expect(childParentLinks.size).toBe(1)
  })

  // eslint-disable-next-line no-sparse-arrays
  it.each([true, false, 'a', [0], ['a', null], [, 'a']])(
    'throws for keys: %s',
    (keys) => {
      const state = proxy({ a: 0 })
      expect(() => subscribe(state, () => {}, { keys: keys as never })).toThrow(
        'subscribe() requires keys to be an array of strings and symbols',
      )
    },
  )

  it('listens to the keys that it checked, read once', () => {
    const state = proxy({ a: 0, b: 0 })
    const callback = vi.fn()
    let reads = 0
    const keys: string[] = []
    Object.defineProperty(keys, 0, { get: () => (reads++ ? 'b' : 'a') })
    subscribe(state, callback, { keys })
    expect(reads).toBe(1)
    state.b++
    expect(callback).not.toBeCalled()
    state.a++
    expect(callback).toBeCalledTimes(1)
  })

  it('reads the keys option once', () => {
    const state = proxy({ a: 0, b: 0 })
    const callback = vi.fn()
    let reads = 0
    subscribe(state, callback, {
      get keys() {
        return reads++ ? ['b'] : ['a']
      },
    })
    expect(reads).toBe(1)
    state.b++
    expect(callback).not.toBeCalled()
    state.a++
    expect(callback).toBeCalledTimes(1)
  })

  it('listens to nothing with options that list nothing', () => {
    const state = proxy<{ a: number; b?: number }>({ a: 0 })
    const callback = vi.fn()
    subscribe(state, callback, {})
    subscribe(state, callback, { keys: [], ownKeys: false })

    state.a = 1
    state.b = 1
    expect(callback).not.toHaveBeenCalled()
  })
})

describe('subscribe with ownKeys', () => {
  it('hears a key added and a key removed', () => {
    const state = proxy<{ a: number; b?: number }>({ a: 0 })
    const callback = vi.fn()
    subscribe(state, callback, { ownKeys: true })

    state.b = 1
    expect(callback).toHaveBeenCalledExactlyOnceWith()

    delete state.b
    expect(callback).toHaveBeenCalledTimes(2)
  })

  it('ignores value writes, replaced children and writes under them', () => {
    const state = proxy({ a: 0, child: { count: 0 } })
    const callback = vi.fn()
    subscribe(state, callback, { ownKeys: true })

    state.a = 1
    state.child = { count: 1 }
    state.child.count = 2
    expect(callback).not.toHaveBeenCalled()
  })

  it('hears a key set over an inherited one', () => {
    const base = Object.create({ a: 0 }) as { a: number }
    const state = proxy(base)
    const callback = vi.fn()
    subscribe(state, callback, { ownKeys: true })

    state.a = 1
    expect(Object.keys(state)).toEqual(['a'])
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('hears array indices added and removed', () => {
    const state = proxy([0, 1, 2])
    const callback = vi.fn()
    subscribe(state, callback, { ownKeys: true })

    state[0] = 10
    expect(callback).not.toHaveBeenCalled()

    state.push(3)
    expect(callback).toHaveBeenCalledTimes(1)

    state.length = 1
    expect(callback).toHaveBeenCalledTimes(2)

    state.length = 5
    expect(callback).toHaveBeenCalledTimes(2)
  })

  it('combines with keys in one subscription', () => {
    const state = proxy<{ a?: number; b: number }>({ b: 0 })
    const callback = vi.fn()
    subscribe(state, callback, { keys: ['a'], ownKeys: true })

    // adds a listed key: one callback, not two
    state.a = 1
    expect(callback).toHaveBeenCalledTimes(1)

    state.a = 2
    expect(callback).toHaveBeenCalledTimes(2)

    state.b = 1
    expect(callback).toHaveBeenCalledTimes(2)
  })
})

describe('recipe from the subscribe docs: find which keys changed', () => {
  // Keep in sync with docs/api/advanced/subscribe.mdx
  const subscribeEachKey = (
    proxyObject: object,
    onKey: (key: string | symbol) => void,
  ) => {
    const unsubscribes = new Map<string | symbol, () => void>()
    const follow = (key: string | symbol) => {
      unsubscribes.set(
        key,
        subscribe(
          proxyObject,
          () => {
            // a deleted key is reported below, once
            if (Object.prototype.hasOwnProperty.call(proxyObject, key)) {
              onKey(key)
            }
          },
          { keys: [key] },
        ),
      )
    }
    Reflect.ownKeys(proxyObject).forEach(follow)
    let active = true
    const unsubscribeOwnKeys = subscribe(
      proxyObject,
      () => {
        // The subscriptions are updated before any key is reported, so that
        // onKey can unsubscribe, and an error from it leaves no key unfollowed.
        const keys = new Set(Reflect.ownKeys(proxyObject))
        const changed: (string | symbol)[] = []
        unsubscribes.forEach((unsubscribe, key) => {
          if (!keys.has(key)) {
            unsubscribe()
            unsubscribes.delete(key)
            changed.push(key)
          }
        })
        keys.forEach((key) => {
          if (!unsubscribes.has(key)) {
            follow(key)
            changed.push(key)
          }
        })
        for (const key of changed) {
          if (active) {
            onKey(key)
          }
        }
      },
      { ownKeys: true },
    )
    return () => {
      active = false
      unsubscribeOwnKeys()
      unsubscribes.forEach((unsubscribe) => unsubscribe())
      unsubscribes.clear()
    }
  }

  it('reports each key that is set, added or deleted, once', () => {
    const state = proxy<Record<string, unknown>>({ a: 0, b: 0, nested: {} })
    const changed: (string | symbol)[] = []
    const unsubscribe = subscribeEachKey(state, (key) => changed.push(key))

    batch(() => {
      state.a = 1
      state.a = 2
      state.b = 1
    })
    expect(changed).toEqual(['a', 'b'])

    state.c = 0
    expect(changed).toEqual(['a', 'b', 'c'])
    state.c = 1
    expect(changed).toEqual(['a', 'b', 'c', 'c'])

    delete state.a
    expect(changed).toEqual(['a', 'b', 'c', 'c', 'a'])
    state.a = 3
    expect(changed).toEqual(['a', 'b', 'c', 'c', 'a', 'a'])

    // a change under a key isn't a change of the key
    ;(state.nested as { x?: number }).x = 1
    expect(changed).toHaveLength(6)

    unsubscribe()
    state.b = 2
    expect(changed).toHaveLength(6)
  })

  it('adds no subscription after onKey unsubscribes', () => {
    const state = proxy<Record<string, number>>({})
    const changed: (string | symbol)[] = []
    const unsubscribe = subscribeEachKey(state, (key) => {
      changed.push(key)
      unsubscribe()
    })

    batch(() => {
      state.a = 1
      state.b = 1
    })
    state.b = 2
    state.c = 1
    expect(changed).toEqual(['a'])
  })

  it('keeps following every key when onKey throws', () => {
    const state = proxy<Record<string, number>>({})
    const changed: (string | symbol)[] = []
    subscribeEachKey(state, (key) => {
      if (key === 'a' && !state.a) {
        throw new Error('sync failed')
      }
      changed.push(key)
    })

    expect(() =>
      batch(() => {
        state.a = 0
        state.b = 1
      }),
    ).toThrow()
    state.b = 2
    state.a = 1
    // b was added along with a, so it isn't reported, but it is followed
    expect(changed).toEqual(['b', 'a'])
  })

  it('reports a key added during delivery', () => {
    const state = proxy<Record<string, number>>({ a: 0 })
    const changed: (string | symbol)[] = []
    subscribeEachKey(state, (key) => {
      changed.push(key)
      if (key === 'a') {
        state.b = 1
      }
    })

    state.a = 1
    expect(changed).toEqual(['a', 'b'])
    state.b = 2
    expect(changed).toEqual(['a', 'b', 'b'])
  })

  it('reports a key again for a write made in a callback', () => {
    const state = proxy<Record<string, number>>({ a: 0, b: 0 })
    const changed: (string | symbol)[] = []
    subscribeEachKey(state, (key) => {
      changed.push(key)
      if (key === 'a') {
        delete state.b
      }
    })
    subscribe(
      state,
      () => {
        state.b = 2
      },
      { keys: ['a'] },
    )

    batch(() => {
      state.a = 1
      state.b = 1
    })
    // once for the batch, and once for the writes made in the callbacks
    expect(changed).toEqual(['a', 'b', 'b'])
    expect(state).toEqual({ a: 1, b: 2 })
  })

  it('reports a key once for a write and a delete made in a callback', () => {
    const state = proxy<Record<string, number>>({ a: 0, b: 0 })
    const changed: (string | symbol)[] = []
    subscribeEachKey(state, (key) => {
      changed.push(key)
      if (key === 'a') {
        delete state.b
      }
    })

    batch(() => {
      state.a = 1
      state.b = 1
    })
    // b is reported after its last change, once for both
    expect(changed).toEqual(['a', 'b'])
    expect(state).toEqual({ a: 1 })
  })

  it('reports a new key once for writes made in a callback', () => {
    const state = proxy<Record<string, number>>({ a: 0 })
    const changed: (string | symbol)[] = []
    subscribeEachKey(state, (key) => {
      changed.push(key)
      if (key === 'a') {
        state.b = 2
      }
    })

    batch(() => {
      state.a = 1
      state.b = 1
    })
    expect(changed).toEqual(['a', 'b'])
    expect(state).toEqual({ a: 1, b: 2 })
  })

  it('keeps another store in step, as the docs show', () => {
    let getterRuns = 0
    const state = proxy<Record<string, unknown>>({
      a: 1,
      b: 2,
      get doubled() {
        getterRuns++
        return (this.b as number) * 2
      },
      get half() {
        return (this.b as number) / 2
      },
      set half(value: number) {
        this.b = value * 2
      },
    })
    // Keep in sync with docs/api/advanced/subscribe.mdx
    const valueOf = (key: string | symbol) => {
      const desc = Reflect.getOwnPropertyDescriptor(state, key)
      return desc && 'value' in desc ? desc : undefined
    }
    const other = new Map<string | symbol, unknown>()
    Reflect.ownKeys(state).forEach((key) => {
      const desc = valueOf(key)
      if (desc) {
        other.set(key, desc.value)
      }
    })
    subscribeEachKey(state, (key) => {
      const desc = valueOf(key)
      if (desc) {
        other.set(key, desc.value)
      } else {
        other.delete(key)
      }
    })
    const entries = () =>
      new Map(
        Reflect.ownKeys(state)
          .filter((key) => valueOf(key))
          .map((key) => [key, valueOf(key)!.value]),
      )
    expect(other).toEqual(entries())
    expect(other.has('doubled')).toBe(false)

    state.a = 3
    expect(other).toEqual(entries())
    state.c = undefined
    expect(other.has('c')).toBe(true)
    delete state.c
    expect(other).toEqual(entries())
    batch(() => {
      state.d = 1
      delete state.a
      state.b = 4
    })
    expect(other).toEqual(entries())
    // writes made in a callback
    const unsubscribe = subscribe(
      state,
      () => {
        state.e = 5
        delete state.d
      },
      { keys: ['b'] },
    )
    state.b = 5
    unsubscribe()
    expect(other).toEqual(entries())
    expect(Object.fromEntries(entries())).toEqual({ b: 5, e: 5 })
    // a setter reports its key, which holds no value to copy
    state.half = 4
    expect(other).toEqual(entries())
    expect(other.has('half')).toBe(false)
    expect(other.get('b')).toBe(8)
    expect(getterRuns).toBe(0)
  })

  it('reports a key that onKey deletes while new keys are reported', () => {
    const state = proxy<Record<string, number>>({ a: 0, b: 0 })
    const changed: (string | symbol)[] = []
    subscribeEachKey(state, (key) => {
      changed.push(key)
      if (key === 'c') {
        delete state.b
      }
    })

    state.c = 0
    expect(changed).toEqual(['c', 'b'])
    expect(state).toEqual({ a: 0, c: 0 })
    state.b = 1
    expect(changed).toEqual(['c', 'b', 'b'])
  })

  it('reports symbol keys', () => {
    const sym = Symbol('s')
    const state = proxy<Record<symbol, number>>({})
    const changed: (string | symbol)[] = []
    subscribeEachKey(state, (key) => changed.push(key))

    state[sym] = 1
    state[sym] = 2
    delete state[sym]
    expect(changed).toEqual([sym, sym, sym])
  })

  it('reports the indices and the length of an array', () => {
    const state = proxy([1, 2, 3])
    const changed: (string | symbol)[] = []
    subscribeEachKey(state, (key) => changed.push(key))

    state.push(4)
    expect(changed.slice().sort()).toEqual(['3', 'length'])
    changed.length = 0
    state.length = 1
    expect(changed.slice().sort()).toEqual(['1', '2', '3', 'length'])
  })

  it('reports no pending key after onKey unsubscribes', () => {
    const state = proxy({ a: 0, b: 0, c: 0 })
    const changed: (string | symbol)[] = []
    const unsubscribe = subscribeEachKey(state, (key) => {
      changed.push(key)
      unsubscribe()
    })

    batch(() => {
      state.a = 1
      state.b = 1
      state.c = 1
    })
    expect(changed).toEqual(['a'])
  })

  it('reports a key deleted in a batch after a key was added', () => {
    const state = proxy<Record<string, number>>({ a: 0, b: 0 })
    const changed: (string | symbol)[] = []
    subscribeEachKey(state, (key) => changed.push(key))

    batch(() => {
      state.c = 0
      delete state.a
    })
    expect(changed.slice().sort()).toEqual(['a', 'c'])

    batch(() => {
      delete state.b
      state.b = 1
      state.d = 0
      delete state.d
    })
    expect(changed.slice().sort()).toEqual(['a', 'b', 'c'])
  })
})
