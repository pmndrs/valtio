import { StrictMode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { memoize } from 'proxy-memoize'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { batch, proxy, ref, snapshot, subscribe, useSnapshot } from 'valtio'
import type { Snapshot } from 'valtio'
import { isProxyMap, proxyMap, proxySet } from 'valtio/utils'

const initialValues = [
  {
    name: 'number',
    value: [[-10, 1]],
  },
  {
    name: 'string',
    value: [['hello', 'world']],
  },
  {
    name: 'Symbol',
    value: [[Symbol(), Symbol()]],
  },
  {
    name: 'boolean',
    value: [[false, true]],
  },
  {
    name: 'array',
    value: [
      [
        [10, 'hello'],
        [1, 2, 3, 'x', 'w'],
      ],
    ],
  },
  {
    name: 'object',
    value: [[{}, { id: 'something', field: null }]],
  },
  {
    name: 'null',
    value: [[null, [null, 1]]],
  },
  {
    name: 'function',
    value: [[() => {}, () => {}]],
  },
  {
    name: 'array buffer',
    value: [[new ArrayBuffer(8), new ArrayBuffer(8)]],
  },
  {
    name: 'Set',
    value: [[new Set(), new Set(['x', 'y', 'z'])]],
  },
  {
    name: 'Map',
    value: [[new Map(), new Map([['key', 'value']])]],
  },
  {
    name: 'proxySet',
    value: [[proxySet([{}]), proxySet([{}, Symbol()])]],
  },
]

const inputValues = [
  {
    name: 'array',
    value: [1, 'hello'],
  },
  {
    name: 'nested array',
    value: [[1, 'hello']],
  },
  {
    name: 'Map',
    value: new Map<any, any>([
      ['key1', 'value1'],
      [{}, 'value2'],
    ]),
  },
  {
    name: 'boolean',
    value: false,
  },
  {
    name: 'number',
    value: 123,
  },
  {
    name: 'string',
    value: 'hello',
  },
  {
    name: 'Set',
    value: new Set([1, 2, 3]),
  },
  {
    name: 'proxySet',
    value: proxySet([1, {}, null, 'xyz', Symbol()]),
  },
  {
    name: 'object',
    value: { id: Symbol(), field: 'field', bool: true, null: null },
  },
]

describe('proxyMap', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('features parity with native Map', () => {
    initialValues.forEach(({ name, value }) => {
      it(`Support Map operations on ${name}`, () => {
        const map = proxyMap(value as any)
        const nativeMap = new Map(value as any)

        // check for Symbol.toStringTag / toString
        expect(`${map}`).toBe(`${nativeMap}`)

        const expectOutputToMatch = () => {
          expect(map.size).toStrictEqual(nativeMap.size)
          expect(Array.from(map.values())).toStrictEqual(
            Array.from(nativeMap.values()),
          )
          expect(Array.from(map.keys())).toStrictEqual(
            Array.from(nativeMap.keys()),
          )
          expect(Array.from(map.entries())).toStrictEqual(
            Array.from(nativeMap.entries()),
          )
          expect(JSON.stringify(map)).toStrictEqual(JSON.stringify(nativeMap))

          JSON.stringify(map, (_, mapV) => {
            JSON.stringify(nativeMap, (_, nativeMapV) => {
              expect(mapV).toStrictEqual(nativeMapV)
            })
          })

          // cover loops
          const handleForEach = vi.fn()
          const handleForOf = vi.fn()

          map.forEach(handleForEach)
          expect(handleForEach).toHaveBeenCalledTimes(map.size)

          for (const _ of map) {
            handleForOf()
          }

          expect(handleForOf).toHaveBeenCalledTimes(map.size)
        }

        expectOutputToMatch()

        const [firstElementFromMap] = map
        const [firstElementFromNativeMap] = nativeMap

        // Bypass Forbidden non-null assertion
        const keyFromMap = firstElementFromMap && firstElementFromMap[0]
        const keyFromNativeMap =
          firstElementFromNativeMap && firstElementFromNativeMap[0]

        expect(map.has(keyFromMap)).toBe(nativeMap.has(keyFromNativeMap))

        map.delete(keyFromMap)
        nativeMap.delete(keyFromNativeMap)
        expectOutputToMatch()

        map.set('newKey', {})
        nativeMap.set('newKey', {})
        expectOutputToMatch()

        // test value replacement
        map.set('newKey', 'newValue')
        nativeMap.set('newKey', 'newValue')
        expectOutputToMatch()

        // test getter
        expect(map.get('newKey')).toBe(nativeMap.get('newKey'))
      })
    })

    it('support initialization with null', () => {
      const map = proxyMap(null)
      const nativeMap = new Map(null)

      expect(map.size).toStrictEqual(nativeMap.size)
      expect(Array.from(map.values())).toStrictEqual(
        Array.from(nativeMap.values()),
      )
      expect(Array.from(map.keys())).toStrictEqual(Array.from(nativeMap.keys()))
      expect(Array.from(map.entries())).toStrictEqual(
        Array.from(nativeMap.entries()),
      )
    })
  })

  describe('clear map', () => {
    initialValues.forEach(({ name, value }) => {
      it(`clear proxyMap of ${name}`, async () => {
        const state = proxyMap(value as any)

        const TestComponent = () => {
          const tracked = useSnapshot(state)

          return (
            <>
              <div>size: {tracked.size}</div>
              <button onClick={() => state.clear()}>button</button>
            </>
          )
        }

        render(
          <StrictMode>
            <TestComponent />
          </StrictMode>,
        )

        expect(state.size).toBeGreaterThan(0)
        expect(screen.getByText(`size: ${state.size}`)).toBeInTheDocument()

        fireEvent.click(screen.getByText('button'))
        await act(() => vi.advanceTimersByTimeAsync(0))
        expect(screen.getByText('size: 0')).toBeInTheDocument()
      })
    })
  })

  describe('add value', () => {
    inputValues.forEach(({ name, value }) => {
      it(`update size when adding ${name}`, async () => {
        const state = proxy({
          map: proxyMap(),
        })

        const TestComponent = () => {
          const tracked = useSnapshot(state)

          return (
            <>
              <div>size: {tracked.map.size}</div>
              <button onClick={() => state.map.set(value, value)}>
                button
              </button>
            </>
          )
        }

        render(
          <StrictMode>
            <TestComponent />
          </StrictMode>,
        )

        expect(screen.getByText('size: 0')).toBeInTheDocument()

        fireEvent.click(screen.getByText('button'))
        await act(() => vi.advanceTimersByTimeAsync(0))
        expect(screen.getByText('size: 1')).toBeInTheDocument()
      })
    })
  })

  describe('delete', () => {
    inputValues.forEach(({ name, value }) => {
      it(`return false when trying to delete non-existing value of type ${name}`, () => {
        const set = proxyMap()

        expect(set.delete(value)).toBe(false)
      })
    })

    initialValues.forEach(({ name, value }) => {
      it(`support delete on key of type ${name}`, async () => {
        const state = proxy({
          map: proxyMap(value as any),
        })

        // pick a random value from the set
        const [firstValue] = state.map

        // Bypass Forbidden non-null assertion
        const firstKey = firstValue && firstValue[0]

        const TestComponent = () => {
          const tracked = useSnapshot(state)

          return (
            <>
              <div>size: {tracked.map.size}</div>
              <button onClick={() => state.map.delete(firstKey)}>button</button>
            </>
          )
        }

        render(
          <StrictMode>
            <TestComponent />
          </StrictMode>,
        )

        expect(screen.getByText(`size: ${state.map.size}`)).toBeInTheDocument()

        const expectedSizeAfterDelete =
          state.map.size > 1 ? state.map.size - 1 : 0

        fireEvent.click(screen.getByText('button'))
        await act(() => vi.advanceTimersByTimeAsync(0))
        expect(
          screen.getByText(`size: ${expectedSizeAfterDelete}`),
        ).toBeInTheDocument()
      })
    })
  })

  describe('proxyMap internal', () => {
    it('should replace an object value without mutating other references', () => {
      const shared = { count: 0 }
      const state = proxyMap([
        ['a', shared],
        ['b', shared],
      ])
      const previous = state.get('a')
      const snap = snapshot(state)

      state.set('a', { count: 1 })

      expect(state.get('a')).toEqual({ count: 1 })
      expect(state.get('a')).not.toBe(previous)
      expect(state.get('b')).toBe(previous)
      expect(previous).toEqual({ count: 0 })
      expect(snap.get('a')).toEqual({ count: 0 })
      expect(snap.get('b')).toEqual({ count: 0 })
    })

    it('should be sealed', () => {
      expect(Object.isSealed(proxyMap())).toBe(true)
    })

    it('should keep its tag', () => {
      const map = proxyMap()
      expect(Reflect.set(map, Symbol.toStringTag, 'Other')).toBe(false)
      expect(() => {
        ;(map as any)[Symbol.toStringTag] = 'Other'
      }).toThrow(TypeError)
      expect(isProxyMap(map)).toBe(true)
    })

    it('should list only enumerable properties', () => {
      const notEnumerableProps = ['data', 'lookup', 'size', 'toJSON']
      expect(
        Object.keys(proxyMap()).some((k) => notEnumerableProps.includes(k)),
      ).toBe(false)
    })

    // The todo-with-proxyMap example stores objects and mutates them in place
    // via get() and forEach(). The other ui tests here only store primitives.
    it('should proxy object values and notify when one is mutated', async () => {
      const state = proxy({
        todos: proxyMap<number, { name: string; completed: boolean }>(),
      })
      state.todos.set(1, { name: 'a', completed: false })

      const handler = vi.fn()
      subscribe(state, handler)

      state.todos.get(1)!.completed = true
      await vi.advanceTimersByTimeAsync(0)

      expect(handler).toBeCalledTimes(1)
      expect(state.todos.get(1)).toEqual({ name: 'a', completed: true })
      expect(snapshot(state).todos.get(1)).toEqual({
        name: 'a',
        completed: true,
      })
    })

    it('should notify when object values are mutated during forEach', async () => {
      const state = proxy({
        todos: proxyMap<number, { completed: boolean }>([
          [1, { completed: false }],
          [2, { completed: false }],
        ]),
      })

      const handler = vi.fn()
      subscribe(state, handler)

      batch(() => {
        state.todos.forEach((todo) => {
          todo.completed = true
        })
      })

      expect(handler).toBeCalledTimes(1)
      expect(Array.from(state.todos.values())).toEqual([
        { completed: true },
        { completed: true },
      ])
    })

    it('should re-render a component when an object value is mutated', async () => {
      const state = proxy({
        todos: proxyMap<number, { name: string; completed: boolean }>([
          [1, { name: 'a', completed: false }],
        ]),
      })

      const TestComponent = () => {
        const tracked = useSnapshot(state)
        return (
          <div>
            {Array.from(tracked.todos.values())
              .map((todo) => `${todo.name}:${todo.completed}`)
              .join(',')}
          </div>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
        </StrictMode>,
      )

      expect(screen.getByText('a:false')).toBeInTheDocument()

      state.todos.get(1)!.completed = true
      await act(() => vi.advanceTimersByTimeAsync(0))

      expect(screen.getByText('a:true')).toBeInTheDocument()
    })

    it('should not implement getOrInsert', () => {
      const map = proxyMap<string, number>() as any
      expect(() => map.getOrInsert('a', 1)).toThrow('not implemented')
      expect(() => map.getOrInsertComputed('a', () => 1)).toThrow(
        'not implemented',
      )
    })
  })

  it.each([123, 0, NaN, false])(
    'should throw TypeError when initial entries is %s, which is not iterable',
    (value) => {
      expect(() => proxyMap(value as any)).toThrow(
        'proxyMap() requires an iterable as its first argument.',
      )
    },
  )

  describe('snapshot', () => {
    it('should capture collection data before any snapshot getter is read', () => {
      const state = proxyMap([['old', 1]])
      const snap = snapshot(state)
      state.clear()
      state.set('new', 2)

      expect(snap.size).toBe(1)
      expect(snap.has('old')).toBe(true)
      expect(snap.has('new')).toBe(false)
      expect(snap.get('old')).toBe(1)
      expect([...snap]).toEqual([['old', 1]])
    })

    it('should error when trying to mutate a snapshot', () => {
      const state = proxyMap()
      const snap = snapshot(state)

      // @ts-expect-error - snapshot should not be able to mutate
      expect(() => snap.set('foo', 'bar')).toThrow(
        'Cannot perform mutations on a snapshot',
      )
      // @ts-expect-error - snapshot should not be able to mutate
      expect(() => snap.delete('foo')).toThrow(
        'Cannot perform mutations on a snapshot',
      )
      // @ts-expect-error - snapshot should not be able to mutate
      expect(() => snap.clear()).toThrow(
        'Cannot perform mutations on a snapshot',
      )
    })

    it('should leave getOrInsert out of the type of a snapshot', () => {
      const snap = snapshot(proxyMap<string, number>())

      // @ts-expect-error - a snapshot has no getOrInsert
      expect(() => snap.getOrInsert('a', 1)).toThrow('not implemented')
      // @ts-expect-error - a snapshot has no getOrInsertComputed
      expect(() => snap.getOrInsertComputed('a', () => 1)).toThrow(
        'not implemented',
      )
    })

    it('should not change snapshot with modifying the original proxy', async () => {
      const state = proxyMap([
        ['key1', {}],
        ['key2', { nested: { count: 1 } }],
      ])
      const snap1 = snapshot(state)
      expect(snap1.get('key1')).toBeDefined()
      state.get('key2')!.nested!.count++
      const snap2 = snapshot(state)
      expect(snap1.get('key2')!.nested!.count).toBe(1)
      expect(snap2.get('key2')!.nested!.count).toBe(2)
    })

    it('should work with deleting a key', async () => {
      const state = proxyMap([['key1', 'val1']])
      const snap1 = snapshot(state)
      expect(snap1.has('key1')).toBe(true)
      expect(snap1.get('key1')).toBe('val1')
      state.delete('key1')
      const snap2 = snapshot(state)
      expect(snap1.has('key1')).toBe(true)
      expect(snap1.get('key1')).toBe('val1')
      expect(snap2.has('key1')).toBe(false)
      expect(snap2.get('key1')).toBe(undefined)
    })

    it('should work with deleting a key and adding it again', async () => {
      const state = proxyMap()
      state.set('key1', 'val1')
      const snap1 = snapshot(state)
      expect(snap1.get('key1')).toBe('val1')
      state.delete('key1')
      state.set('key2', 'val2')
      state.set('key1', 'val1modified')
      const snap2 = snapshot(state)
      expect(snap1.get('key1')).toBe('val1')
      expect(snap2.get('key1')).toBe('val1modified')
    })
  })

  describe('ui updates - useSnapshot', async () => {
    it('should update ui when calling has before and after setting and deleting a key', async () => {
      const state = proxyMap()
      const TestComponent = () => {
        const tracked = useSnapshot(state)

        return (
          <>
            <p>has key: {`${tracked.has('key')}`}</p>
            <button onClick={() => state.set('key', 'value')}>set key</button>
            <button onClick={() => state.delete('key')}>delete key</button>
          </>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
        </StrictMode>,
      )

      expect(screen.getByText('has key: false')).toBeInTheDocument()

      fireEvent.click(screen.getByText('set key'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has key: true')).toBeInTheDocument()

      fireEvent.click(screen.getByText('delete key'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has key: false')).toBeInTheDocument()
    })

    it('should update ui when calling has before and after settiing and deleting multiple keys', async () => {
      const state = proxyMap()
      const TestComponent = () => {
        const tracked = useSnapshot(state)

        return (
          <>
            <p>has key: {`${tracked.has('key')}`}</p>
            <p>has key2: {`${tracked.has('key2')}`}</p>
            <button
              onClick={() => {
                state.set('key', 'value')
                state.set('key2', 'value')
              }}
            >
              set keys
            </button>
            <button
              onClick={() => {
                state.delete('key')
                state.delete('key2')
              }}
            >
              delete keys
            </button>
          </>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
        </StrictMode>,
      )

      expect(screen.getByText('has key: false')).toBeInTheDocument()
      expect(screen.getByText('has key2: false')).toBeInTheDocument()

      fireEvent.click(screen.getByText('set keys'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has key: true')).toBeInTheDocument()
      expect(screen.getByText('has key2: true')).toBeInTheDocument()

      fireEvent.click(screen.getByText('delete keys'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has key: false')).toBeInTheDocument()
      expect(screen.getByText('has key2: false')).toBeInTheDocument()
    })

    it('should update ui when calling get with absent key that has been added later', async () => {
      const state = proxyMap()
      const TestComponent = () => {
        const tracked = useSnapshot(state)

        return (
          <>
            <p>value: {`${tracked.get('key')}`}</p>
            <button
              onClick={() => {
                state.set('key', 'value')
              }}
            >
              set key
            </button>
          </>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
        </StrictMode>,
      )

      expect(screen.getByText('value: undefined')).toBeInTheDocument()

      fireEvent.click(screen.getByText('set key'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('value: value')).toBeInTheDocument()
    })

    it('should update ui when calling has before and after settiing multile keys and deleting a single one (first item)', async () => {
      const state = proxyMap()
      const TestComponent = () => {
        const tracked = useSnapshot(state)

        return (
          <>
            <p>has key: {`${tracked.has('key')}`}</p>
            <p>has key2: {`${tracked.has('key2')}`}</p>
            <button
              onClick={() => {
                state.set('key', 'value')
                state.set('key2', 'value')
              }}
            >
              set keys
            </button>
            <button
              onClick={() => {
                state.delete('key')
              }}
            >
              delete keys
            </button>
          </>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
        </StrictMode>,
      )

      expect(screen.getByText('has key: false')).toBeInTheDocument()
      expect(screen.getByText('has key2: false')).toBeInTheDocument()

      fireEvent.click(screen.getByText('set keys'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has key: true')).toBeInTheDocument()
      expect(screen.getByText('has key2: true')).toBeInTheDocument()

      fireEvent.click(screen.getByText('delete keys'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has key: false')).toBeInTheDocument()
      expect(screen.getByText('has key2: true')).toBeInTheDocument()
    })

    it('should update ui when calling has/get before and after settiing multile keys and deleting a single one multiple times', async () => {
      const state = proxyMap()
      const TestComponent = () => {
        const tracked = useSnapshot(state)

        return (
          <>
            <p>has key1: {`${tracked.has('key')}`}</p>
            <p>value1: {`${tracked.get('key')}`}</p>
            <p>has key2: {`${tracked.has('key2')}`}</p>
            <p>value2: {`${tracked.get('key2')}`}</p>

            <button
              onClick={() => {
                state.set('key', 'value')
                state.set('key2', 'value')
              }}
            >
              set keys
            </button>
            <button
              onClick={() => {
                state.delete('key')
              }}
            >
              delete key 1
            </button>
            <button
              onClick={() => {
                state.delete('key2')
              }}
            >
              delete key 2
            </button>
          </>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
        </StrictMode>,
      )

      expect(screen.getByText('has key1: false')).toBeInTheDocument()
      expect(screen.getByText('value1: undefined')).toBeInTheDocument()
      expect(screen.getByText('has key2: false')).toBeInTheDocument()
      expect(screen.getByText('value2: undefined')).toBeInTheDocument()

      fireEvent.click(screen.getByText('set keys'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has key1: true')).toBeInTheDocument()
      expect(screen.getByText('has key2: true')).toBeInTheDocument()
      expect(screen.getByText('value1: value')).toBeInTheDocument()
      expect(screen.getByText('value2: value')).toBeInTheDocument()

      fireEvent.click(screen.getByText('delete key 1'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has key1: false')).toBeInTheDocument()
      expect(screen.getByText('value1: undefined')).toBeInTheDocument()
      expect(screen.getByText('has key2: true')).toBeInTheDocument()
      expect(screen.getByText('value2: value')).toBeInTheDocument()

      fireEvent.click(screen.getByText('delete key 2'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has key1: false')).toBeInTheDocument()
      expect(screen.getByText('value1: undefined')).toBeInTheDocument()
      expect(screen.getByText('has key2: false')).toBeInTheDocument()
      expect(screen.getByText('value2: undefined')).toBeInTheDocument()
    })

    it('should update ui when calling only one get with absent key added later', async () => {
      const state = proxyMap()
      const TestComponent = () => {
        const tracked = useSnapshot(state)
        expect(tracked).toBeDefined()

        return (
          <>
            <button
              onClick={() => {
                state.set('key', 'value')
              }}
            >
              set key
            </button>
            <button
              onClick={() => {
                state.delete('key')
              }}
            >
              delete key
            </button>
          </>
        )
      }

      const SeparateComponent = () => {
        const tracked = useSnapshot(state)

        return (
          <>
            <p>value: {`${tracked.get('key')}`}</p>
          </>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
          <SeparateComponent />
        </StrictMode>,
      )

      expect(screen.getByText('value: undefined')).toBeInTheDocument()

      fireEvent.click(screen.getByText('set key'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('value: value')).toBeInTheDocument()

      fireEvent.click(screen.getByText('delete key'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('value: undefined')).toBeInTheDocument()
    })

    it('should update ui when clearing the map', async () => {
      const state = proxyMap()
      const TestComponent = () => {
        const tracked = useSnapshot(state)

        return (
          <>
            <p>has key: {`${tracked.has('key')}`}</p>
            <p>has key2: {`${tracked.has('key2')}`}</p>
            <p>value1: {`${tracked.get('key')}`}</p>
            <p>value2: {`${tracked.get('key2')}`}</p>
            <button
              onClick={() => {
                state.set('key', 'value')
                state.set('key2', 'value')
              }}
            >
              set keys
            </button>
            <button
              onClick={() => {
                state.clear()
              }}
            >
              clear map
            </button>
          </>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
        </StrictMode>,
      )

      expect(screen.getByText('has key: false')).toBeInTheDocument()
      expect(screen.getByText('has key2: false')).toBeInTheDocument()
      expect(screen.getByText('value1: undefined')).toBeInTheDocument()
      expect(screen.getByText('value2: undefined')).toBeInTheDocument()

      fireEvent.click(screen.getByText('set keys'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has key: true')).toBeInTheDocument()
      expect(screen.getByText('has key2: true')).toBeInTheDocument()
      expect(screen.getByText('value1: value')).toBeInTheDocument()
      expect(screen.getByText('value2: value')).toBeInTheDocument()

      fireEvent.click(screen.getByText('clear map'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has key: false')).toBeInTheDocument()
      expect(screen.getByText('has key2: false')).toBeInTheDocument()
      expect(screen.getByText('value1: undefined')).toBeInTheDocument()
      expect(screen.getByText('value2: undefined')).toBeInTheDocument()
    })
  })

  describe('ui updates - useSnapshot - iterator methods', () => {
    const iteratorMethods = ['keys', 'values', 'entries'] as const

    iteratorMethods.forEach((iteratorMethod) => {
      it(`should be reactive to changes when using ${iteratorMethod} method`, async () => {
        interface MapItem {
          id: number
          name: string
        }
        const state = proxyMap<number, MapItem>()
        const TestComponent = () => {
          const tracked = useSnapshot(state)

          const addItem = (id: number) => {
            const item: MapItem = {
              id,
              name: `item ${id}`,
            }
            state.set(item.id, item)
          }

          const methods = {
            entries: Array.from(tracked.entries()).map(([id, item]) => (
              <li key={id}>{`item.name: ${item.name}; item.id: ${item.id}`}</li>
            )),
            values: Array.from(tracked.values()).map((item) => (
              <li
                key={item.id}
              >{`item.name: ${item.name}; item.id: ${item.id}`}</li>
            )),
            keys: Array.from(tracked.keys()).map((id) => {
              const item = tracked.get(id)!
              return (
                <li
                  key={id}
                >{`item.name: ${item.name}; item.id: ${item.id}`}</li>
              )
            }),
          }

          return (
            <>
              <button
                onClick={() => {
                  state.set(1, { name: 'item 1 updated', id: 1 })
                }}
              >
                Update
              </button>
              <button onClick={() => addItem(1)}>Add</button>
              <ul>{methods[iteratorMethod]}</ul>
            </>
          )
        }

        render(
          <StrictMode>
            <TestComponent />
          </StrictMode>,
        )

        fireEvent.click(screen.getByText('Add'))
        await act(() => vi.advanceTimersByTimeAsync(0))
        expect(
          screen.getByText(`item.name: item 1; item.id: 1`),
        ).toBeInTheDocument()

        fireEvent.click(screen.getByText('Update'))
        await act(() => vi.advanceTimersByTimeAsync(0))
        expect(
          screen.getByText(`item.name: item 1 updated; item.id: 1`),
        ).toBeInTheDocument()
      })

      it(`should be reactive to changes when using ${iteratorMethod} method when setting multiple values`, async () => {
        interface MapItem {
          id: number
          name: string
        }
        const state = proxyMap<number, MapItem>()

        const TestComponent = () => {
          const tracked = useSnapshot(state)

          const addItem = (id: number) => {
            const item: MapItem = {
              id,
              name: `item ${id}`,
            }
            state.set(item.id, item)
          }

          return (
            <>
              <button
                onClick={() => {
                  state.forEach((value, key) => {
                    state.set(key, { ...value, name: `${value.name} updated` })
                  })
                }}
              >
                Update
              </button>
              <button
                onClick={() => {
                  state.delete(1)
                }}
              >
                Delete
              </button>
              <button
                onClick={() => {
                  addItem(1)
                  addItem(2)
                }}
              >
                Add
              </button>
              <ul>
                {iteratorMethod === 'entries'
                  ? Array.from(tracked[iteratorMethod]()).map(([id, item]) => (
                      <li
                        key={id}
                      >{`item.name: ${item.name}; item.id: ${item.id}`}</li>
                    ))
                  : iteratorMethod === 'values'
                    ? Array.from(tracked[iteratorMethod]()).map((item) => (
                        <li
                          key={item.id}
                        >{`item.name: ${item.name}; item.id: ${item.id}`}</li>
                      ))
                    : Array.from(tracked[iteratorMethod]()).map((id) => {
                        const item = tracked.get(id)!
                        return (
                          <li
                            key={id}
                          >{`item.name: ${item.name}; item.id: ${item.id}`}</li>
                        )
                      })}
              </ul>
            </>
          )
        }

        render(
          <StrictMode>
            <TestComponent />
          </StrictMode>,
        )

        fireEvent.click(screen.getByText('Add'))
        await act(() => vi.advanceTimersByTimeAsync(0))
        expect(
          screen.getByText(`item.name: item 1; item.id: 1`),
        ).toBeInTheDocument()
        expect(
          screen.getByText(`item.name: item 2; item.id: 2`),
        ).toBeInTheDocument()

        fireEvent.click(screen.getByText('Update'))
        await act(() => vi.advanceTimersByTimeAsync(0))
        expect(
          screen.getByText(`item.name: item 1 updated; item.id: 1`),
        ).toBeInTheDocument()
        expect(
          screen.getByText(`item.name: item 2 updated; item.id: 2`),
        ).toBeInTheDocument()
      })
    })
  })
})

describe('proxyMap as a Map', () => {
  it('should keep a -0 key as +0', () => {
    expect(Object.is([...proxyMap([[-0, 'a']]).keys()][0], 0)).toBe(true)
  })

  it('should read its own entries when its methods are replaced, as a Map does', () => {
    const map = proxyMap([[1, 'a']])
    const none = () => [][Symbol.iterator]()
    Object.assign(map, { entries: none, keys: none, values: none })
    const seen: [number, string][] = []
    map.forEach((value, key) => seen.push([key, value]))
    expect(seen).toEqual([[1, 'a']])
    expect([...map]).toEqual([[1, 'a']])
  })

  it('should throw for a key that throws when it is inspected, and still list and clear one that was stored', () => {
    const { proxy: key, revoke } = Proxy.revocable({}, {})
    const map = proxyMap<object, number>([[key, 1]])
    revoke()
    expect(() => map.has(key)).toThrow(TypeError)
    expect(() => map.get(key)).toThrow(TypeError)
    expect(() => map.set(key, 2)).toThrow(TypeError)
    expect(() => map.delete(key)).toThrow(TypeError)
    expect([...map.values()]).toEqual([1])
    expect([...map.keys()][0] === key).toBe(true)
    map.clear()
    expect(map.size).toBe(0)
  })

  it('should call the forEach callback with thisArg, also one with no call of its own', () => {
    const context = { seen: [] as string[] }
    proxyMap([[1, 'a']]).forEach(function (this: typeof context, value) {
      this.seen.push(value)
    }, context)
    expect(context.seen).toEqual(['a'])
    const seen: string[] = []
    const bare = Object.setPrototypeOf((value: string) => {
      seen.push(value)
    }, null)
    proxyMap([[2, 'b']]).forEach(bare)
    expect(seen).toEqual(['b'])
  })

  it('should pass the snapshot to the forEach callback of a snapshot, typed as one', () => {
    const snap = snapshot(proxyMap([[1, 'a']]))
    let calls = 0
    snap.forEach((_value, _key, map) => {
      calls++
      expect(map).toBe(snap)
      // @ts-expect-error - a snapshot has no set
      expect(() => map.set(2, 'b')).toThrow()
    })
    expect(calls).toBe(1)
  })

  it('should refuse a forEach callback that is not a function, also when empty', () => {
    expect(() => proxyMap().forEach(1 as any)).toThrow(TypeError)
    expect(() => new Map().forEach(1 as any)).toThrow(TypeError)
  })
})

describe('proxyMap notifications', () => {
  it('should notify once per writing call, after the index and data match', () => {
    const map = proxyMap<string, number>([['a', 1]])
    const seen: unknown[] = []
    subscribe(map, () => {
      seen.push([map.size, map.get('b')])
    })

    map.set('b', 2)
    expect(seen).toEqual([[2, 2]])

    map.delete('b')
    expect(seen).toEqual([
      [2, 2],
      [1, undefined],
    ])

    map.clear()
    expect(seen).toEqual([
      [2, 2],
      [1, undefined],
      [0, undefined],
    ])
  })

  it('should not notify a call that writes nothing', () => {
    const map = proxyMap<string, number>([['a', 1]])
    const handler = vi.fn()
    subscribe(map, handler)

    map.delete('missing')
    map.set('a', 1)
    expect(handler).not.toHaveBeenCalled()

    map.clear()
    expect(handler).toHaveBeenCalledTimes(1)
    map.clear()
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('should rethrow subscriber errors in a microtask, like an assignment', () => {
    const map = proxyMap<string, number>()
    subscribe(map, () => {
      throw new Error('boom')
    })
    const queueMicrotaskSpy = vi
      .spyOn(globalThis, 'queueMicrotask')
      .mockImplementation(() => {})

    try {
      map.set('a', 1)
      map.set('b', 2)
      map.delete('a')
      map.clear()
      expect(queueMicrotaskSpy).toHaveBeenCalledTimes(4)
    } finally {
      queueMicrotaskSpy.mockRestore()
    }
    expect(map.size).toBe(0)
    expect(() => batch(() => map.set('c', 3))).toThrow(AggregateError)
  })
})

describe('proxyMap index in state', () => {
  it('should read a snapshot through a wrapper after later writes', () => {
    const map = proxyMap<string, number>([['first', 1]])
    const snap = snapshot(map)
    map.delete('first')
    map.set('second', 2)

    const wrapped = new Proxy(snap, {})
    expect(wrapped.get('first')).toBe(1)
    expect(wrapped.has('second')).toBe(false)
    expect(wrapped.size).toBe(1)
    expect([...wrapped]).toEqual([['first', 1]])
  })

  it('should list every entry of a snapshot in a memoized function', () => {
    const state = proxy({
      todos: proxyMap([
        ['a', { done: false }],
        ['b', { done: true }],
        ['c', { done: true }],
      ]),
    })
    const listTodos = memoize((snap: Snapshot<typeof state>) => {
      const visited: string[] = []
      snap.todos.forEach((_todo, key) => visited.push(key))
      return {
        visited,
        keys: [...snap.todos.keys()],
        done: [...snap.todos.values()].map((todo) => todo.done),
      }
    })

    expect(listTodos(snapshot(state))).toEqual({
      visited: ['a', 'b', 'c'],
      keys: ['a', 'b', 'c'],
      done: [false, true, true],
    })

    state.todos.delete('b')
    state.todos.get('c')!.done = false
    expect(listTodos(snapshot(state))).toEqual({
      visited: ['a', 'c'],
      keys: ['a', 'c'],
      done: [false, false],
    })
  })

  it('should find an object key that it lists in a memoized function', () => {
    const state = proxy({ scores: proxyMap([[{ name: 'Ann' }, 1]]) })
    const listScores = memoize(({ scores }: Snapshot<typeof state>) =>
      [...scores.keys()].map((user) => [user.name, scores.get(user)]),
    )
    expect(listScores(snapshot(state))).toEqual([['Ann', 1]])
  })

  it('should list every entry in a memoized function in a component', async () => {
    const state = proxy({
      todos: proxyMap([
        ['a', { done: false }],
        ['b', { done: true }],
      ]),
    })
    const countDone = memoize(
      (snap: Snapshot<typeof state>) =>
        [...snap.todos.values()].filter((todo) => todo.done).length,
    )
    const Component = () => <div>done: {countDone(useSnapshot(state))}</div>

    render(<Component />)
    expect(screen.getByText('done: 1')).toBeInTheDocument()
    await act(async () => {
      state.todos.set('c', { done: true })
    })
    expect(screen.getByText('done: 2')).toBeInTheDocument()
  })

  it('should keep insertion order across a delete and a re-add', () => {
    const map = proxyMap<string, number>([
      ['a', 1],
      ['b', 2],
      ['c', 3],
    ])
    const before = snapshot(map)
    map.delete('a')
    map.set('a', 4)
    map.set('b', 5)

    expect([...map]).toEqual([
      ['b', 5],
      ['c', 3],
      ['a', 4],
    ])
    expect([...before.keys()]).toEqual(['a', 'b', 'c'])
  })

  it('should iterate like a Map while it is changed', () => {
    const map = proxyMap<string, number>([
      ['a', 1],
      ['b', 2],
      ['c', 3],
    ])
    const seen: string[] = []
    for (const [key] of map) {
      seen.push(key)
      if (key === 'a') {
        map.delete('b')
        map.set('d', 4)
      }
    }
    expect(seen).toEqual(['a', 'c', 'd'])

    // clear() ends the iteration, also for a key added after it, which a
    // native Map would visit
    seen.length = 0
    for (const key of map.keys()) {
      seen.push(key)
      map.clear()
      map.set('e', 5)
    }
    expect(seen).toEqual(['a'])
    expect([...map.keys()]).toEqual(['e'])
  })

  it('should end the iteration of a wrapper when the map is cleared', () => {
    const map = proxyMap([
      ['a', 1],
      ['b', 2],
    ])
    const seen: string[] = []
    for (const key of new Proxy(map, {}).keys()) {
      seen.push(key)
      map.clear()
    }
    expect(seen).toEqual(['a'])
  })

  it('should keep a keys() reader quiet when only values change', async () => {
    const state = proxyMap<string, number>([['a', 1]])
    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      renderFn()
      return <div>keys: {[...tracked.keys()].join(',')}</div>
    }

    render(<Component />)
    await act(async () => {
      state.set('a', 2)
    })
    expect(renderFn).toHaveBeenCalledTimes(1)

    await act(async () => {
      state.set('b', 1)
    })
    expect(screen.getByText('keys: a,b')).toBeInTheDocument()
    expect(renderFn).toHaveBeenCalledTimes(2)
  })

  it('should tell keys of different types apart, as a Map does', () => {
    const sym = Symbol()
    const keys = [1, '1', 1n, true, 'true', null, 'null', undefined, sym]
    const map = proxyMap<unknown, number>(keys.map((key, i) => [key, i]))
    expect(map.size).toBe(keys.length)
    keys.forEach((key, i) => expect(map.get(key)).toBe(i))
    expect([...map.keys()]).toEqual(keys)

    map.set(NaN, 1)
    map.set(-0, 2)
    expect(map.get(NaN)).toBe(1)
    expect(map.get(0)).toBe(2)
  })

  it('should find an object key by the object, its proxy or its snapshot', () => {
    const key = { id: 1 }
    const state = proxy({ key, map: proxyMap<object, string>() })
    state.map.set(key, 'value')

    expect(state.map.get(key)).toBe('value')
    expect(state.map.get(state.key)).toBe('value')
    expect(state.map.get(snapshot(state).key)).toBe('value')
    expect(state.map.size).toBe(1)
    // the key isn't proxied
    expect([...state.map.keys()]).toEqual([key])

    const snap = snapshot(state)
    expect(snap.map.get(snap.key)).toBe('value')
    expect(snap.map.has(state.key)).toBe(true)

    state.map.set(snap.key, 'changed')
    expect(state.map.size).toBe(1)
    expect(state.map.delete(snap.key)).toBe(true)
    expect(snap.map.get(key)).toBe('value')
  })

  it('should treat a key marked with ref as only itself', () => {
    const state = proxy({ count: 0 })
    const first = snapshot(state)
    state.count++
    const second = snapshot(state)
    const map = proxyMap<object, number>([
      [ref(first), 1],
      [ref(second), 2],
    ])

    expect(map.size).toBe(2)
    expect(map.get(first)).toBe(1)
    expect(map.get(second)).toBe(2)
    expect(map.has(state)).toBe(false)
  })

  it('should leave the map unchanged when a set throws', () => {
    const map = proxyMap<string, object>()
    const snap = snapshot(proxy({ count: 0 }))
    const handler = vi.fn()
    subscribe(map, handler)

    expect(() => map.set('a', snap)).toThrow(
      'Cannot assign a Valtio snapshot into a proxy.',
    )
    expect(map.has('a')).toBe(false)
    expect(map.size).toBe(0)
    expect([...map]).toEqual([])
    expect(handler).not.toHaveBeenCalled()
  })

  it('should keep a has() reader quiet when only values or other keys change', async () => {
    const state = proxyMap<string, number>([['a', 1]])
    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      renderFn()
      return <div>has a: {String(tracked.has('a'))}</div>
    }

    render(<Component />)
    await act(async () => {
      state.set('a', 2)
      state.set('b', 1)
    })
    expect(renderFn).toHaveBeenCalledTimes(1)

    await act(async () => {
      state.delete('a')
    })
    expect(screen.getByText('has a: false')).toBeInTheDocument()
    expect(renderFn).toHaveBeenCalledTimes(2)
  })

  it('should re-render when a tracked key is replaced by an equal object', async () => {
    const state = proxy({
      item: { id: 1 },
      roles: proxyMap<object, string>(),
    })
    state.roles.set(state.item, 'admin')
    const Component = () => {
      const tracked = useSnapshot(state)
      return (
        <div>{`${tracked.item.id}:${tracked.roles.get(tracked.item)}`}</div>
      )
    }

    render(<Component />)
    expect(screen.getByText('1:admin')).toBeInTheDocument()

    // the new object has the same id, and it isn't a key
    await act(async () => {
      state.item = { id: 1 }
    })
    expect(screen.getByText('1:undefined')).toBeInTheDocument()
  })

  it('should re-render a component that only passes a key on when the key changes', async () => {
    const state = proxy({
      item: { count: 0 },
      roles: proxyMap<object, string>(),
    })
    state.roles.set(state.item, 'admin')
    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      // the item is only passed on, as to an effect or a memoized child
      renderFn(tracked.item, tracked.roles.get(tracked.item))
      return null
    }

    render(<Component />)
    await act(async () => {
      state.item.count = 1
    })
    expect(renderFn).toHaveBeenCalledTimes(2)
  })

  it('should keep its own index in a snapshot with Symbol.iterator as a key', () => {
    const map = proxyMap<symbol, number>([[Symbol.iterator, 1]])
    const snap = snapshot(map)
    map.delete(Symbol.iterator)
    expect(snap.has(Symbol.iterator)).toBe(true)
    expect(snap.get(Symbol.iterator)).toBe(1)
    expect([...snap.keys()]).toEqual([Symbol.iterator])
    expect(map.size).toBe(0)
  })

  it('should keep the last value of a key given twice, as a Map does', () => {
    const map = proxyMap<string, number>([
      ['a', 1],
      ['b', 2],
      ['a', 3],
    ])
    expect([...map]).toEqual([
      ['a', 3],
      ['b', 2],
    ])
    expect(map.size).toBe(2)
  })

  it('should not keep a deleted key in its index', () => {
    const key = {}
    const map = proxyMap([[key, 1]])
    map.delete(key)
    const { lookup } = map as unknown as { lookup: object }
    expect(Reflect.ownKeys(lookup)).toEqual(['size', 'first', 'clearCount'])
  })

  it('should keep track of the first key across deletes', () => {
    const map = proxyMap<string, number>([
      ['a', 1],
      ['b', 2],
      ['c', 3],
    ])
    const snap = snapshot(map)
    map.delete('b')
    expect(map.keys().next().value).toBe('a')
    map.delete('a')
    expect(map.keys().next().value).toBe('c')
    expect([...map.keys()]).toEqual(['c'])
    map.delete('c')
    expect(map.keys().next().done).toBe(true)
    map.set('d', 4)
    expect([...map.keys()]).toEqual(['d'])
    // the snapshot has its own first key
    expect(snap.keys().next().value).toBe('a')
    expect([...snap.keys()]).toEqual(['a', 'b', 'c'])
  })

  it('should keep a reader of the first key quiet when another key is added', async () => {
    const state = proxyMap<string, number>([['a', 1]])
    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      renderFn()
      return <div>first: {String(tracked.keys().next().value)}</div>
    }

    render(<Component />)
    await act(async () => {
      state.set('b', 2)
    })
    expect(renderFn).toHaveBeenCalledTimes(1)

    await act(async () => {
      state.delete('a')
    })
    expect(screen.getByText('first: b')).toBeInTheDocument()
    expect(renderFn).toHaveBeenCalledTimes(2)
  })

  it('should re-render when a tracked key that is not a plain object is replaced', async () => {
    class Item {
      constructor(public id: number) {}
    }
    const bare = () =>
      Object.assign(Object.create(null), { id: 2 }) as { id: number }
    const state = proxy({
      item: new Item(1),
      bare: bare(),
      roles: proxyMap<object, string>(),
    })
    state.roles.set(state.item, 'admin')
    state.roles.set(state.bare, 'guest')
    const Component = () => {
      const tracked = useSnapshot(state)
      return (
        <div>
          {`${tracked.item.id}:${tracked.roles.get(tracked.item)}`}{' '}
          {`${tracked.bare.id}:${tracked.roles.get(tracked.bare)}`}
        </div>
      )
    }

    render(<Component />)
    expect(screen.getByText('1:admin 2:guest')).toBeInTheDocument()

    await act(async () => {
      state.item = new Item(1)
    })
    expect(screen.getByText('1:undefined 2:guest')).toBeInTheDocument()

    await act(async () => {
      state.bare = bare()
    })
    expect(screen.getByText('1:undefined 2:undefined')).toBeInTheDocument()
  })
})
