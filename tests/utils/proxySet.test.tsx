import { StrictMode } from 'react'
import { runInNewContext } from 'node:vm'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { memoize } from 'proxy-memoize'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  batch,
  proxy,
  ref,
  snapshot,
  subscribe,
  unstable_getObjectId,
  unstable_snapshotBrand,
  useSnapshot,
} from 'valtio'
import type { Snapshot } from 'valtio'
import { isProxySet, proxySet } from 'valtio/utils'

// used to initialize proxySet during tests
const initialValues = [
  {
    name: 'array',
    value: ['lorem', false, 1],
  },
  {
    name: 'nested array',
    value: [
      [1, 2, 3],
      [1, 2],
      [51, 2, 3],
    ],
  },
  {
    name: 'Map',
    value: new Map([
      ['key1', 'value1'],
      ['key2', 'value2'],
    ]),
  },
  {
    name: 'Set',
    value: new Set([
      ['key1', 'value1'],
      ['key2', 'value2'],
    ]),
  },
  {
    name: 'string value',
    value: 'hello',
  },
  {
    name: 'nested Set',
    value: new Set([
      new Set([1, 2, 3]),
      new Set([1, 2]),
      new Set(['x', 'y', 'z']),
    ]),
  },
  {
    name: 'proxySet',
    value: proxySet([1, {}, true]),
  },
  {
    name: 'array of proxySet',
    value: [proxySet([1, 2, 3]), proxySet([1, 2]), proxySet(['x', 'y', 'z'])],
  },
  {
    name: 'list of objects',
    value: [
      { id: Symbol(), field: 'field', bool: true, null: null },
      { id: Symbol(), field: 'field1', bool: false, null: null },
      { id: Symbol(), field: 'field3', bool: true, null: null },
    ],
  },
]

// used to test various input types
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

describe('proxySet', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('features parity with native Set', () => {
    initialValues.forEach(({ name, value }) => {
      it(`support Set operations on ${name}`, () => {
        const set = proxySet<unknown>(value)
        const nativeSet = new Set<unknown>(value)

        // check for Symbol.toStringTag / toString
        expect(`${set}`).toBe(`${nativeSet}`)

        const expectOutputToMatch = () => {
          expect(set.size).toStrictEqual(nativeSet.size)
          expect(Array.from(set.values())).toStrictEqual(
            Array.from(nativeSet.values()),
          )
          expect(Array.from(set.keys())).toStrictEqual(
            Array.from(nativeSet.keys()),
          )
          expect(Array.from(set.entries())).toStrictEqual(
            Array.from(nativeSet.entries()),
          )
          expect(JSON.stringify(set)).toStrictEqual(JSON.stringify(nativeSet))

          JSON.stringify(set, (_, setV) => {
            JSON.stringify(nativeSet, (_, nativeSetV) => {
              expect(setV).toStrictEqual(nativeSetV)
            })
          })

          // cover loops
          const handleForEach = vi.fn()
          const handleForOf = vi.fn()

          set.forEach(handleForEach)
          expect(handleForEach).toHaveBeenCalledTimes(set.size)

          for (const _ of set) {
            handleForOf()
          }

          expect(handleForOf).toHaveBeenCalledTimes(set.size)
        }

        expectOutputToMatch()

        const [valueToDeleteFromSet] = set
        const [valueToDeleteFromNativeSet] = nativeSet

        expect(set.delete(valueToDeleteFromSet)).toBe(
          nativeSet.delete(valueToDeleteFromNativeSet),
        )

        expectOutputToMatch()

        set.add('newValue')
        nativeSet.add('newValue')
        expectOutputToMatch()

        set.clear()
        nativeSet.clear()
        expectOutputToMatch()
      })
    })

    inputValues.forEach(({ value, name }) => {
      it(`prevent adding duplicate for type ${name}`, () => {
        const set = proxySet<unknown>([value])

        expect(set.size).toBe(1)

        set.add(value)
        expect(set.size).toBe(1)
      })
    })
  })

  describe('unsupported initial values', () => {
    const unsupportedInputTestCases = [
      {
        name: 'boolean',
        value: true,
      },
      {
        name: 'number',
        value: 123,
      },
      {
        name: 'false',
        value: false,
      },
      {
        name: 'zero',
        value: 0,
      },
      {
        name: 'NaN',
        value: NaN,
      },
      {
        name: 'symbol',
        value: Symbol(),
      },
    ]

    unsupportedInputTestCases.forEach(({ name, value }) => {
      it(`throw type error when using ${name} as initial value`, () => {
        expect(() => proxySet(value as any)).toThrow(
          'proxySet() requires an iterable as its first argument.',
        )
      })
    })
  })

  describe('clear set', () => {
    initialValues.forEach(({ name, value }) => {
      it(`clear proxySet of ${name}`, async () => {
        const state = proxy({
          set: proxySet<unknown>(value),
        })

        const TestComponent = () => {
          const tracked = useSnapshot(state)

          return (
            <>
              <div>size: {tracked.set.size}</div>
              <button onClick={() => state.set.clear()}>button</button>
            </>
          )
        }

        render(
          <StrictMode>
            <TestComponent />
          </StrictMode>,
        )

        expect(screen.getByText(`size: ${state.set.size}`)).toBeInTheDocument()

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
          set: proxySet(),
        })

        const TestComponent = () => {
          const tracked = useSnapshot(state)

          return (
            <>
              <div>size: {tracked.set.size}</div>
              <button onClick={() => state.set.add(value)}>button</button>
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
    initialValues.forEach(({ name, value }) => {
      it(`support delete on ${name}`, async () => {
        const state = proxy({
          set: proxySet<unknown>(value),
        })

        // Delete every member in iteration order rather than one at random, so
        // each run exercises all of them.
        const valuesToDelete = Array.from(state.set)
        const initialSize = valuesToDelete.length

        const TestComponent = () => {
          const tracked = useSnapshot(state)

          return (
            <>
              <div>size: {tracked.set.size}</div>
              {valuesToDelete.map((valueToDelete, index) => (
                <button
                  key={index}
                  onClick={() => state.set.delete(valueToDelete)}
                >
                  {`delete ${index}`}
                </button>
              ))}
            </>
          )
        }

        render(
          <StrictMode>
            <TestComponent />
          </StrictMode>,
        )

        expect(screen.getByText(`size: ${initialSize}`)).toBeInTheDocument()

        for (let index = 0; index < initialSize; index += 1) {
          fireEvent.click(screen.getByText(`delete ${index}`))
          await act(() => vi.advanceTimersByTimeAsync(0))
          expect(
            screen.getByText(`size: ${initialSize - index - 1}`),
          ).toBeInTheDocument()
        }

        expect(state.set.size).toBe(0)
      })
    })

    inputValues.forEach(({ name, value }) => {
      it(`return false when trying to delete non-existing value of type ${name}`, () => {
        const set = proxySet()

        expect(set.delete(value)).toBe(false)
      })
    })
  })

  describe('proxySet internal', () => {
    it('should be sealed', () => {
      expect(Object.isSealed(proxySet())).toBe(true)
    })

    it('should keep its tag', () => {
      const set = proxySet()
      expect(Reflect.set(set, Symbol.toStringTag, 'Other')).toBe(false)
      expect(() => {
        ;(set as any)[Symbol.toStringTag] = 'Other'
      }).toThrow(TypeError)
      expect(isProxySet(set)).toBe(true)
    })

    it('should list only enumerable properties', () => {
      const notEnumerableProps = ['data', 'lookup', 'size', 'toJSON']
      expect(
        Object.keys(proxySet()).some((k) => notEnumerableProps.includes(k)),
      ).toBe(false)
    })
  })

  describe('snapshot behavior', () => {
    it('should capture collection data before any snapshot getter is read', () => {
      const state = proxySet(['old'])
      const snap = snapshot(state)
      state.clear()
      state.add('new')

      expect(snap.size).toBe(1)
      expect(snap.has('old')).toBe(true)
      expect(snap.has('new')).toBe(false)
      expect([...snap]).toEqual(['old'])
    })

    it('should error when trying to mutate a snapshot', () => {
      const state = proxySet()
      const snap = snapshot(state)

      // @ts-expect-error - snapshot should not be able to mutate
      expect(() => snap.add('foo')).toThrow(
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

    it('should run set operations on a snapshot that holds objects', () => {
      const state = proxySet([{ id: 1 }, { id: 2 }])
      const snap = snapshot(state)
      const [first, second] = [...snap]

      const ids = (set: Set<unknown>) =>
        [...set].map((value) => (value as { id: number }).id)
      expect(ids(snap.union(new Set([{ id: 3 }])))).toEqual([1, 2, 3])
      expect(ids(snap.difference(new Set([first])))).toEqual([2])
      expect(ids(snap.intersection(new Set([first])))).toEqual([1])
      expect(ids(snap.symmetricDifference(new Set([{ id: 3 }])))).toEqual([
        1, 2, 3,
      ])
      // the members are the snapshot's own, in a plain set
      expect([...snap.union(snapshot(proxySet()))]).toEqual([first, second])

      // on a proxy, a snapshot of a member counts as that member
      expect([...state.union(snap)]).toEqual([...state])
      expect([...state.intersection(snap)]).toEqual([...state])
      expect([...state.difference(snap)]).toEqual([])
      expect([...state.symmetricDifference(snap)]).toEqual([])
      // a snapshot of another object can't go into a proxySet, as with add()
      expect(() => state.union(snapshot(proxySet([{ id: 3 }])))).toThrow(
        'Cannot assign a Valtio snapshot into a proxy.',
      )
    })

    it('should work with deleting a key', async () => {
      const state = proxySet(['val1', 'val2'])
      const snap1 = snapshot(state)
      expect(snap1.has('val1')).toBe(true)
      expect(snap1.has('val2')).toBe(true)
      state.delete('val1')
      const snap2 = snapshot(state)
      expect(snap1.has('val1')).toBe(true)
      expect(snap1.has('val2')).toBe(true)
      expect(snap2.has('val1')).toBe(false)
      expect(snap2.has('val2')).toBe(true)
    })
  })

  describe('ui updates - useSnapshot', async () => {
    it('should update ui when calling has before and after setting anddeleting a value', async () => {
      const state = proxySet()
      const TestComponent = () => {
        const tracked = useSnapshot(state)

        return (
          <>
            <p>has value: {`${tracked.has('value')}`}</p>
            <button
              onClick={() => {
                state.add('value')
                state.add('value2')
              }}
            >
              add value
            </button>
            <button onClick={() => state.delete('value')}>delete value</button>
          </>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
        </StrictMode>,
      )

      expect(screen.getByText('has value: false')).toBeInTheDocument()

      fireEvent.click(screen.getByText('add value'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has value: true')).toBeInTheDocument()

      fireEvent.click(screen.getByText('delete value'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has value: false')).toBeInTheDocument()
    })

    it('should update ui when calling has before and after settiing and deleting multiple values', async () => {
      const state = proxySet()
      const TestComponent = () => {
        const tracked = useSnapshot(state)

        return (
          <>
            <p>has value: {`${tracked.has('value')}`}</p>
            <p>has value2: {`${tracked.has('value2')}`}</p>
            <button
              onClick={() => {
                state.add('value')
                state.add('value2')
              }}
            >
              add values
            </button>
            <button
              onClick={() => {
                state.delete('value')
                state.delete('value2')
              }}
            >
              delete values
            </button>
          </>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
        </StrictMode>,
      )

      expect(screen.getByText('has value: false')).toBeInTheDocument()
      expect(screen.getByText('has value2: false')).toBeInTheDocument()

      fireEvent.click(screen.getByText('add values'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has value: true')).toBeInTheDocument()
      expect(screen.getByText('has value2: true')).toBeInTheDocument()

      fireEvent.click(screen.getByText('delete values'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has value: false')).toBeInTheDocument()
      expect(screen.getByText('has value2: false')).toBeInTheDocument()
    })

    it('should update ui when calling has before and after settiing multiple values and deleting a single one (first item)', async () => {
      const state = proxySet()
      const TestComponent = () => {
        const tracked = useSnapshot(state)

        return (
          <>
            <p>has value: {`${tracked.has('value')}`}</p>
            <p>has value2: {`${tracked.has('value2')}`}</p>
            <button
              onClick={() => {
                state.add('value')
                state.add('value2')
              }}
            >
              add values
            </button>
            <button
              onClick={() => {
                state.delete('value')
              }}
            >
              delete values
            </button>
          </>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
        </StrictMode>,
      )

      expect(screen.getByText('has value: false')).toBeInTheDocument()
      expect(screen.getByText('has value2: false')).toBeInTheDocument()

      fireEvent.click(screen.getByText('add values'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has value: true')).toBeInTheDocument()
      expect(screen.getByText('has value2: true')).toBeInTheDocument()

      fireEvent.click(screen.getByText('delete values'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has value: false')).toBeInTheDocument()
      expect(screen.getByText('has value2: true')).toBeInTheDocument()
    })

    it('should update ui when calling has before and after settiing multiple values and deleting a single one (second item)', async () => {
      const state = proxySet()
      const TestComponent = () => {
        const tracked = useSnapshot(state)

        return (
          <>
            <p>has value: {`${tracked.has('value')}`}</p>
            <p>has value2: {`${tracked.has('value2')}`}</p>
            <button
              onClick={() => {
                state.add('value')
                state.add('value2')
              }}
            >
              add values
            </button>
            <button
              onClick={() => {
                state.delete('value2')
              }}
            >
              delete values
            </button>
          </>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
        </StrictMode>,
      )

      expect(screen.getByText('has value: false')).toBeInTheDocument()
      expect(screen.getByText('has value2: false')).toBeInTheDocument()

      fireEvent.click(screen.getByText('add values'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has value: true')).toBeInTheDocument()
      expect(screen.getByText('has value2: true')).toBeInTheDocument()

      fireEvent.click(screen.getByText('delete values'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has value: true')).toBeInTheDocument()
      expect(screen.getByText('has value2: false')).toBeInTheDocument()
    })

    it('should update ui when clearing the set', async () => {
      const state = proxySet()
      const TestComponent = () => {
        const tracked = useSnapshot(state)

        return (
          <>
            <p>has value: {`${tracked.has('value')}`}</p>
            <p>has value2: {`${tracked.has('value2')}`}</p>
            <button
              onClick={() => {
                state.add('value')
                state.add('value2')
              }}
            >
              add values
            </button>
            <button
              onClick={() => {
                state.clear()
              }}
            >
              clear set
            </button>
          </>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
        </StrictMode>,
      )

      expect(screen.getByText('has value: false')).toBeInTheDocument()
      expect(screen.getByText('has value2: false')).toBeInTheDocument()

      fireEvent.click(screen.getByText('add values'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has value: true')).toBeInTheDocument()
      expect(screen.getByText('has value2: true')).toBeInTheDocument()

      fireEvent.click(screen.getByText('clear set'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('has value: false')).toBeInTheDocument()
      expect(screen.getByText('has value2: false')).toBeInTheDocument()
    })

    it('should be reactive to changes when using values method', async () => {
      const state = proxySet<number>()

      const TestComponent = () => {
        const tracked = useSnapshot(state)

        const addItem = () => {
          const item = 1
          state.add(item)
        }

        return (
          <>
            <button onClick={addItem}>Add Item</button>
            <ul>
              {Array.from(tracked.values()).map((setItem) => (
                <li key={setItem}>{`${setItem}`}</li>
              ))}
            </ul>
          </>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
        </StrictMode>,
      )

      fireEvent.click(screen.getByText('Add Item'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('1')).toBeInTheDocument()
    })

    it('should be reactive to changes when using keys method', async () => {
      const state = proxySet<number>()

      const TestComponent = () => {
        const tracked = useSnapshot(state)

        const addItem = () => {
          const item = 1
          state.add(item)
        }

        return (
          <>
            <button onClick={addItem}>Add Item</button>
            <ul>
              {Array.from(tracked.keys()).map((setKey) => (
                <li key={setKey}>{`item key: ${setKey}`}</li>
              ))}
            </ul>
          </>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
        </StrictMode>,
      )

      fireEvent.click(screen.getByText('Add Item'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('item key: 1')).toBeInTheDocument()
    })

    it('should be reactive to changes when using entries method', async () => {
      const state = proxySet<number>()

      const TestComponent = () => {
        const tracked = useSnapshot(state)

        const addItem = () => {
          const item = 1
          state.add(item)
        }

        return (
          <>
            <button onClick={addItem}>Add Item</button>
            <ul>
              {Array.from(tracked.entries()).map(([setKey, setValue]) => (
                <li key={setValue}>{`key: ${setKey}; value: ${setValue}`}</li>
              ))}
            </ul>
          </>
        )
      }

      render(
        <StrictMode>
          <TestComponent />
        </StrictMode>,
      )

      fireEvent.click(screen.getByText('Add Item'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('key: 1; value: 1')).toBeInTheDocument()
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
        const state = proxySet<MapItem>()

        const TestComponent = () => {
          const tracked = useSnapshot(state)

          const addItem = (id: number) => {
            const item: MapItem = {
              id,
              name: `item ${id}`,
            }
            state.add(item)
          }

          const methods = {
            entries: Array.from(tracked.entries()).map(([item]) => (
              <li
                key={item.id}
              >{`item.name: ${item.name}; item.id: ${item.id}`}</li>
            )),
            values: Array.from(tracked.values()).map((item) => (
              <li
                key={item.id}
              >{`item.name: ${item.name}; item.id: ${item.id}`}</li>
            )),
            keys: Array.from(tracked.keys()).map((item) => {
              return (
                <li
                  key={item.id}
                >{`item.name: ${item.name}; item.id: ${item.id}`}</li>
              )
            }),
          }

          return (
            <>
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
      })

      it(`should be reactive to changes when using ${iteratorMethod} method when setting multiple values`, async () => {
        interface MapItem {
          id: number
          name: string
        }
        const state = proxySet<MapItem>()

        const TestComponent = () => {
          const tracked = useSnapshot(state)

          const addItem = (id: number) => {
            const item: MapItem = {
              id,
              name: `item ${id}`,
            }
            state.add(item)
          }

          return (
            <>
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
                  ? Array.from(tracked[iteratorMethod]()).map(([item]) => (
                      <li
                        key={item.id}
                      >{`item.name: ${item.name}; item.id: ${item.id}`}</li>
                    ))
                  : iteratorMethod === 'values'
                    ? Array.from(tracked[iteratorMethod]()).map((item) => (
                        <li
                          key={item.id}
                        >{`item.name: ${item.name}; item.id: ${item.id}`}</li>
                      ))
                    : Array.from(tracked[iteratorMethod]()).map((item) => {
                        return (
                          <li
                            key={item.id}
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
      })
    })
  })

  // https://github.com/tc39/proposal-set-methods
  describe('proposal set methods', () => {
    // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Set/intersection#examples
    it('.intersection', () => {
      const odds = proxySet([1, 3, 5, 7, 9])
      const squares = proxySet([1, 4, 9])
      const result = odds.intersection(squares) // Set(2) { 1, 9 }
      expect(result).toEqual(proxySet([1, 9]))
    })

    // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Set/union#examples
    it('.union', () => {
      const evens = proxySet([2, 4, 6, 8])
      const squares = proxySet([1, 4, 9])
      const result = evens.union(squares) // Set(6) { 2, 4, 6, 8, 1, 9 }
      expect(result).toEqual(proxySet([2, 4, 6, 8, 1, 9]))
    })

    // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Set/difference#examples
    it('.difference', () => {
      const odds = proxySet([1, 3, 5, 7, 9])
      const squares = proxySet([1, 4, 9])
      const result = odds.difference(squares) // Set(3) { 3, 5, 7 }
      expect(result).toEqual(proxySet([3, 5, 7]))
    })

    // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Set/symmetricDifference#examples
    it('.symmetricDifference', () => {
      const evens = proxySet([2, 4, 6, 8])
      const squares = proxySet([1, 4, 9])
      const result = evens.symmetricDifference(squares) // Set(5) { 2, 6, 8, 1, 9 }
      expect(result).toEqual(proxySet([2, 6, 8, 1, 9]))
    })

    // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Set/isSubsetOf#examples
    describe('.isSubsetOf', () => {
      it('The set of multiples of 4 (<20) is a subset of even numbers (<20)', () => {
        const fours = proxySet([4, 8, 12, 16])
        const evens = proxySet([2, 4, 6, 8, 10, 12, 14, 16, 18])
        expect(fours.isSubsetOf(evens)).toBe(true) // true
      })

      it('The set of prime numbers (<20) is not a subset of all odd numbers (<20), because 2 is prime but not odd', () => {
        const primes = proxySet([2, 3, 5, 7, 11, 13, 17, 19])
        const odds = proxySet([3, 5, 7, 9, 11, 13, 15, 17, 19])
        expect(primes.isSubsetOf(odds)).toBe(false) // false
      })

      it('Equivalent sets are subsets of each other', () => {
        const set1 = proxySet([1, 2, 3])
        const set2 = proxySet([1, 2, 3])
        expect(set1.isSubsetOf(set2)).toBe(true) // true
        expect(set2.isSubsetOf(set1)).toBe(true) // true
      })
    })

    // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Set/isSupersetOf#examples
    describe('.isSupersetOf', () => {
      it('The set of even numbers (<20) is a superset of multiples of 4 (<20)', () => {
        const evens = proxySet([2, 4, 6, 8, 10, 12, 14, 16, 18])
        const fours = proxySet([4, 8, 12, 16])
        expect(evens.isSupersetOf(fours)).toBe(true) // true
      })

      it('The set of all odd numbers (<20) is not a superset of prime numbers (<20), because 2 is prime but not odd', () => {
        const primes = proxySet([2, 3, 5, 7, 11, 13, 17, 19])
        const odds = proxySet([3, 5, 7, 9, 11, 13, 15, 17, 19])
        expect(odds.isSupersetOf(primes)).toBe(false) // false
      })

      it('Equivalent sets are supersets of each other', () => {
        const set1 = proxySet([1, 2, 3])
        const set2 = proxySet([1, 2, 3])
        expect(set1.isSupersetOf(set2)).toBe(true) // true
        expect(set2.isSupersetOf(set1)).toBe(true) // true
      })
    })

    // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Set/isDisjointFrom#examples
    describe('.isDisjointFrom', () => {
      it('The set of perfect squares (<20) is disjoint from the set of prime numbers (<20)', () => {
        // , because a perfect square is by definition decomposable into the product of two integers, while 1 is also not considered a prime number
        const primes = proxySet([2, 3, 5, 7, 11, 13, 17, 19])
        const squares = proxySet([1, 4, 9, 16])
        expect(primes.isDisjointFrom(squares)).toBe(true) // true
      })

      it('The set of perfect squares (<20) is not disjoint from the set of composite numbers (<20)', () => {
        // , because all non-1 perfect squares are by definition composite numbers
        const composites = proxySet([4, 6, 8, 9, 10, 12, 14, 15, 16, 18])
        const squares = proxySet([1, 4, 9, 16])
        expect(composites.isDisjointFrom(squares)).toBe(false) // false
      })
    })

    // A set-like is read through `size`, `has` and `keys`, as a native Set does.
    describe('set-like arguments', () => {
      it('should accept a Set', () => {
        const set = proxySet([1, 2, 3])
        expect([...set.union(new Set([4]))]).toEqual([1, 2, 3, 4])
        expect([...set.intersection(new Set([2, 3, 4]))]).toEqual([2, 3])
        expect([...set.difference(new Set([1]))]).toEqual([2, 3])
      })

      it('should accept a set-like exposing only size, has and keys', () => {
        const set = proxySet([1, 2, 3])
        const setLike = {
          size: 2,
          has: (v: number) => [2, 3].includes(v),
          keys: () => [2, 3][Symbol.iterator](),
        }
        expect([...set.union(setLike)]).toEqual([1, 2, 3])
        expect([...set.intersection(setLike)]).toEqual([2, 3])
        expect(set.isSupersetOf(setLike)).toBe(true)
      })

      it('should read a Map as the set of its keys, as a native Set does', () => {
        const set = proxySet<unknown>([1, 2, 3])
        const map = new Map<number, string>([
          [2, 'a'],
          [9, 'b'],
        ])
        expect([...set.union(map)]).toEqual([1, 2, 3, 9])
        expect([...set.intersection(map)]).toEqual([2])
        expect(set.isDisjointFrom(map)).toBe(false)
        expect(set.isSubsetOf(map)).toBe(false)
        expect(set.isSupersetOf(map)).toBe(false)
      })

      it('should ask has when this set is not larger, as a native Set does', () => {
        const evens = {
          size: Infinity,
          has: (v: number) => v % 2 === 0,
          keys: (): Iterator<number> => {
            throw new Error('keys')
          },
        }
        expect(proxySet([2, 4]).isSubsetOf(evens)).toBe(true)
        expect([...proxySet([1, 2]).intersection(evens)]).toEqual([2])
        expect([...proxySet([1, 2]).difference(evens)]).toEqual([1])
        expect(proxySet([1, 3]).isDisjointFrom(evens)).toBe(true)
      })

      it('should ask only has for an object member of a set-like that is not a Set or a Map', () => {
        const none = {
          size: Infinity,
          has: () => false,
          keys: (): Iterator<object> => {
            throw new Error('keys')
          },
        }
        const set = proxySet([{ id: 1 }])
        expect(set.isDisjointFrom(none)).toBe(true)
        expect(set.isSubsetOf(none)).toBe(false)
        expect(set.intersection(none).size).toBe(0)
        expect(set.difference(none).size).toBe(1)
      })

      it('should check the members as they were in difference, as the spec does', () => {
        const run = (set: Set<number>) => {
          const deleting = {
            size: 2,
            has: (v: number) => {
              set.delete(2)
              return v === 2
            },
            keys: () => [2][Symbol.iterator](),
          }
          return [...set.difference(deleting)]
        }
        // Node 26 gives [1] too, and Node 22 gives [1, 2].
        expect(run(proxySet([1, 2]))).toEqual([1])
      })

      // The spec gets the iterator and its `next` before it copies this set.
      // Node 22's native union copies first and gives [1].
      it('should get the iterator of the other set and its next before it copies this set in union and symmetricDifference, as the spec does', () => {
        const run = (
          set: Set<number>,
          method: 'union' | 'symmetricDifference',
          adding: 'keys' | 'next',
        ) => {
          let nextReads = 0
          const other = {
            size: 0,
            has: () => false,
            keys: () => {
              if (adding === 'keys') {
                set.add(2)
              }
              const values = [3][Symbol.iterator]()
              return {
                get next() {
                  if (adding === 'next') {
                    set.add(2)
                  }
                  nextReads++
                  return () => values.next()
                },
              }
            },
          }
          return [[...set[method](other as any)], nextReads]
        }
        for (const adding of ['keys', 'next'] as const) {
          expect(run(proxySet([1]), 'union', adding)).toEqual([[1, 2, 3], 1])
          expect(run(proxySet([1]), 'symmetricDifference', adding)).toEqual([
            [1, 2, 3],
            1,
          ])
        }
      })

      it('should list a member that keys adds to this set in the result of union, as a native Set does', () => {
        const set = proxySet(['a'])
        const other = {
          size: 1,
          has: () => true,
          *keys() {
            set.add('b')
            yield 'b'
          },
        }
        expect([...set.union(other)]).toEqual(['a', 'b'])
      })

      it('should close the iterator of the other set when it stops early, as a native Set does', () => {
        const run = (
          set: Set<number>,
          method: 'isSupersetOf' | 'isDisjointFrom',
          result: object | number = {},
        ) => {
          let closed = 0
          const other = {
            size: 3,
            has: () => false,
            keys: () => {
              const values = [1, 2, 3][Symbol.iterator]()
              return {
                next: () => values.next(),
                return: () => {
                  closed++
                  return result
                },
              }
            },
          }
          try {
            return [set[method](other as any), closed]
          } catch (e) {
            return [(e as Error).constructor, closed]
          }
        }
        // isSupersetOf stops at 2, and isDisjointFrom at 1.
        for (const method of ['isSupersetOf', 'isDisjointFrom'] as const) {
          expect(run(proxySet([1, 5, 6, 7]), method)).toEqual([false, 1])
          expect(run(proxySet([1, 5, 6, 7]), method, 0)).toEqual([TypeError, 1])
          expect(run(new Set([1, 5, 6, 7]), method)).toEqual([false, 1])
          expect(run(new Set([1, 5, 6, 7]), method, 0)).toEqual([TypeError, 1])
        }
      })

      it('should call the functions of a set-like that have no call of their own, as a native Set does', () => {
        const bare = <F extends (...args: never[]) => unknown>(f: F): F =>
          Object.setPrototypeOf(f, null)
        let closed = 0
        const other = {
          size: 2,
          has: bare(() => false),
          keys: bare(() => {
            const values = [1, 2][Symbol.iterator]()
            return {
              next: bare(() => values.next()),
              return: bare(() => {
                closed++
                return { done: true as const, value: undefined }
              }),
            }
          }),
        }
        const set = proxySet([1, 5, 6])
        expect([...set.union(other)]).toEqual([1, 5, 6, 2])
        expect(set.isSubsetOf(other)).toBe(false)
        expect(set.isSupersetOf(other)).toBe(false)
        expect(closed).toBe(1)
      })

      it('should refuse keys that return no object, as a native Set does', () => {
        const other = { size: 0, has: () => false, keys: () => 1 }
        expect(() => proxySet([1]).union(other as any)).toThrow(TypeError)
        expect(() => new Set([1]).union(other as any)).toThrow(TypeError)
      })

      it('should not read the tag of a set-like', () => {
        const other = {
          size: 1,
          has: (value: unknown) => value === 1,
          keys: () => [1][Symbol.iterator](),
          get [Symbol.toStringTag](): string {
            throw new Error('tag')
          },
        }
        expect(proxySet([1]).isSubsetOf(other)).toBe(true)
        expect(proxySet([{}]).isSubsetOf(other)).toBe(false)
      })

      it('should check has before it reads keys, as a native Set does', () => {
        const invalid = {
          size: 0,
          has: 0,
          get keys(): () => Iterator<number> {
            throw new Error('keys')
          },
        }
        expect(() => proxySet([1]).union(invalid as any)).toThrow(TypeError)
      })

      it('should find an object member in a Set or a Map of another realm by the object', () => {
        const member = { id: 1 }
        const other = runInNewContext('new Set([member])', { member }) as Set<
          typeof member
        >
        const set = proxySet([member])
        expect(set.intersection(other).size).toBe(1)
        expect(set.difference(other).size).toBe(0)
        expect(set.isSubsetOf(other)).toBe(true)
        const otherMap = runInNewContext('new Map([[member, 1]])', {
          member,
        }) as Map<typeof member, number>
        expect(set.isSubsetOf(otherMap)).toBe(true)
        expect(set.isDisjointFrom(otherMap)).toBe(false)
      })

      it('should take an object, its proxy and its snapshot in a Set or a Map as one member', () => {
        const obj = { id: 1 }
        const set = proxySet([obj])
        const member = [...set][0]!
        const snapMember = [...snapshot(set)][0]!
        const others = [
          new Set([obj, member, snapMember]),
          new Map([
            [obj, 1],
            [member, 2],
            [snapMember, 3],
          ]),
        ]
        for (const other of others) {
          expect(other.size).toBe(3)
          expect(set.isSupersetOf(other)).toBe(true)
          expect(set.isSubsetOf(other)).toBe(true)
          expect(set.isDisjointFrom(other)).toBe(false)
          expect(set.symmetricDifference(other).size).toBe(0)
          expect(set.difference(other).size).toBe(0)
          expect(set.intersection(other).size).toBe(1)
          expect(set.union(other).size).toBe(1)
        }
      })

      it('should take an object and its id in a Set as one member, as this set does', () => {
        const obj = {}
        const id = unstable_getObjectId(obj)
        for (const [members, other] of [
          [[obj], new Set([id])],
          [[id], new Set([obj])],
        ] as const) {
          const set = proxySet<unknown>(members)
          expect(set.isSubsetOf(other)).toBe(true)
          expect(set.isSupersetOf(other)).toBe(true)
          expect(set.isDisjointFrom(other)).toBe(false)
          expect(set.intersection(other).size).toBe(1)
          expect(set.difference(other).size).toBe(0)
          expect(set.symmetricDifference(other).size).toBe(0)
        }
      })

      it('should let the has of a Set decide for the object itself', () => {
        const obj = ref({})
        const other = new Set([obj])
        other.has = () => false
        const set = proxySet([obj])
        expect(set.isSubsetOf(other)).toBe(false)
        expect(set.isDisjointFrom(other)).toBe(true)
        expect(set.intersection(other).size).toBe(0)
        expect(set.difference(other).size).toBe(1)
      })

      it('should find a function by id in a Set, as an object', () => {
        const fn = () => {}
        const alias = Object.defineProperty({}, unstable_snapshotBrand, {
          value: unstable_getObjectId(fn),
        })
        const set = proxySet<object>([fn])
        const other = new Set([alias])
        expect(set.isSupersetOf(other)).toBe(true)
        expect(set.isSubsetOf(other)).toBe(true)
        expect(set.intersection(other).size).toBe(1)
      })

      it('should refuse a primitive before it reads size, as a native Set does', () => {
        const descriptors = {
          size: { value: 1, configurable: true },
          has: { value: () => true, configurable: true },
          keys: { value: () => [1][Symbol.iterator](), configurable: true },
        }
        Object.defineProperties(Number.prototype, descriptors)
        try {
          expect(() => proxySet([1]).isSubsetOf(5 as any)).toThrow(TypeError)
          expect(() => new Set([1]).isSubsetOf(5 as any)).toThrow(TypeError)
        } finally {
          for (const key of Object.keys(descriptors)) {
            delete (Number.prototype as any)[key]
          }
        }
      })

      it('should not match a form of an object that has left a Set', () => {
        const a = {}
        const b = {}
        const set = proxySet([a, b])
        const [, proxyOfB] = [...set]
        const run = (method: 'isSubsetOf' | 'intersection' | 'difference') => {
          const other = new Set<object>([a, b])
          other.has = (value) => {
            if (value === proxyOfB) {
              other.delete(b)
            }
            return Set.prototype.has.call(other, value)
          }
          const result = set[method](other)
          return typeof result === 'boolean' ? result : result.size
        }
        // only `a` is still in the Set when it is asked
        expect(run('isSubsetOf')).toBe(false)
        expect(run('intersection')).toBe(1)
        expect(run('difference')).toBe(1)
      })

      it('should match a form of an object that has joined a Set', () => {
        const a = {}
        const b = {}
        const set = proxySet([a, b])
        const [, proxyOfB] = [...set]
        const run = (method: 'isSubsetOf' | 'intersection' | 'difference') => {
          const other = new Set<object>([a, {}])
          other.has = (value) => {
            if (value === proxyOfB) {
              other.add(b)
            }
            return Set.prototype.has.call(other, value)
          }
          const result = set[method](other)
          return typeof result === 'boolean' ? result : result.size
        }
        expect(run('isSubsetOf')).toBe(true)
        expect(run('intersection')).toBe(2)
        expect(run('difference')).toBe(0)
      })

      it('should read the keys of a Set again only when its size has changed', () => {
        const a = {}
        const b = {}
        const set = proxySet([a, b])
        for (const method of [
          'isSubsetOf',
          'isDisjointFrom',
          'intersection',
          'difference',
        ] as const) {
          const other = new Set<object>([a, b])
          other.has = (value) => Set.prototype.has.call(other, value)
          const keys = vi.spyOn(other, 'keys')
          set[method](other)
          expect(keys).toHaveBeenCalledTimes(1)
        }
      })

      it('should answer isSupersetOf by the size that a Set gives, as a native Set does', () => {
        class LargerSet<T> extends Set<T> {
          override get size() {
            return 5
          }
        }
        expect(proxySet([1]).isSupersetOf(new LargerSet([1]))).toBe(false)
      })

      it('should let the has of a Set decide for the object itself, also when its keys list it', () => {
        const obj = ref({})
        const set = proxySet([obj])
        const other = new Set<unknown>([0])
        other.keys = () => [obj][Symbol.iterator]()
        expect(set.isSubsetOf(other)).toBe(false)
        expect(set.intersection(other).size).toBe(0)
        expect(set.difference(other).size).toBe(1)
      })

      it('should find other forms of an object through the keys the other methods read', () => {
        const raw = {}
        const set = proxySet([raw])
        const other = new Set([raw])
        other.keys = () => [][Symbol.iterator]()
        expect(set.difference(other).size).toBe(1)
        expect(set.symmetricDifference(other).size).toBe(1)
        expect(set.isSubsetOf(other)).toBe(false)
        expect(set.isSupersetOf(other)).toBe(true)
      })

      it('should read the keys of a Set of another realm or with its own has in linear time', () => {
        // reading every key again for each member would time out
        class OwnHasSet<T> extends Set<T> {
          override has(value: T) {
            return super.has(value)
          }
        }
        const members = Array.from({ length: 20_000 }, () => ({}))
        const set = proxySet(members)
        for (const other of [
          runInNewContext('new Set(members)', { members }) as Set<object>,
          new OwnHasSet(members),
        ]) {
          expect(set.isSubsetOf(other)).toBe(true)
          expect(set.intersection(other).size).toBe(20_000)
        }
      })

      it('should read the keys of a Set with many forms of one object in linear time', () => {
        // copying the forms of an id again for each key would time out
        const state = proxy({ count: 0 })
        const snapshots = new Set<object>()
        for (let i = 0; i < 50_000; i++) {
          state.count = i
          snapshots.add(snapshot(state))
        }
        expect(proxySet([{}]).intersection(snapshots).size).toBe(0)
        expect(proxySet([state]).isSubsetOf(snapshots)).toBe(true)
      })

      it('should remove by id in difference, also a member that keys takes out', () => {
        const obj = {}
        const set = proxySet<unknown>([obj, 1])
        const other = {
          size: 1,
          has: () => false,
          keys: () => {
            set.delete(obj)
            return [obj][Symbol.iterator]()
          },
        }
        expect([...set.difference(other)]).toEqual([1])
      })

      it('should add only the members left in difference', () => {
        const set = proxySet([1, 2, 3])
        for (const other of [new Set([2]), new Set([2, 4, 5, 6])]) {
          expect((set.difference(other) as any).data).toEqual([1, 3])
        }
      })

      it('should answer isSupersetOf of a larger set-like by its size, as a native Set does', () => {
        const keys = vi.fn(() => [1][Symbol.iterator]())
        const other = { size: 2, has: () => true, keys }
        expect(proxySet([1]).isSupersetOf(other)).toBe(false)
        expect(new Set([1]).isSupersetOf(other)).toBe(false)
        expect(keys).not.toHaveBeenCalled()
      })

      it('should read size as an integer and refuse a negative one, as a native Set does', () => {
        const set = proxySet([1, 2])
        const keys = () => [1, 2][Symbol.iterator]()
        const has = (v: number) => v < 3
        expect(set.isSupersetOf({ size: 2.5, has, keys })).toBe(true)
        expect(() => set.union({ size: -1, has, keys })).toThrow(RangeError)
        expect(() => set.isSubsetOf({ size: -0.5, has, keys })).not.toThrow()
      })

      it('should follow the order of a smaller other set, as a native Set does', () => {
        const other = new Set([1, 3, 5])
        expect([...proxySet([5, 4, 3, 2, 1]).intersection(other)]).toEqual([
          1, 3, 5,
        ])
      })

      it('should find an object member in another set by the object', () => {
        const member = { id: 1 }
        const set = proxySet([member])
        const other = new Set([member])
        expect(set.isSubsetOf(other)).toBe(true)
        expect(set.isSupersetOf(other)).toBe(true)
        expect(set.isDisjointFrom(other)).toBe(false)
      })

      it('should throw when the argument has no size, has or keys', () => {
        const set = proxySet([1, 2, 3])
        const forEachOnly = {
          size: 2,
          has: (v: number) => [2, 3].includes(v),
          forEach: (cb: (v: number) => void) => [2, 3].forEach(cb),
        }
        expect(() => set.intersection(forEachOnly as any)).toThrow(TypeError)
        expect(() =>
          set.intersection({ size: 0, has: () => false } as any),
        ).toThrow(TypeError)
      })
    })
  })
})

describe('proxySet as a Set', () => {
  it('should keep -0 as +0', () => {
    expect(Object.is([...proxySet([-0])][0], 0)).toBe(true)
  })

  it('should read its own members when its methods are replaced, as a Set does', () => {
    const set = proxySet([1, 2])
    const none = () => [][Symbol.iterator]()
    Object.assign(set, {
      has: () => false,
      values: none,
      keys: none,
      entries: none,
    })
    const other = new Set([1])
    expect([...set.intersection(other)]).toEqual([1])
    expect(set.isDisjointFrom(other)).toBe(false)
    expect(set.isSupersetOf(other)).toBe(true)
    expect([...set.symmetricDifference(other)]).toEqual([2])
    expect([...set.difference(other)]).toEqual([2])
    expect([...set.union(other)]).toEqual([1, 2])
    expect(set.isSubsetOf(new Set([1, 2, 3]))).toBe(true)
    expect([...set]).toEqual([1, 2])
    const seen: number[] = []
    set.forEach((value) => seen.push(value))
    expect(seen).toEqual([1, 2])
    // its own size too, which a snapshot lets be redefined
    const snap = snapshot(proxySet([1, 2, 3]))
    Object.defineProperty(snap, 'size', { get: () => 0 })
    const one = { size: 1, has: () => true, keys: () => [1].values() }
    expect(snap.isSubsetOf(one)).toBe(false)
    const small = snapshot(proxySet([1]))
    Object.defineProperty(small, 'size', { get: () => 100 })
    expect(small.isSupersetOf({ ...one, size: 5 })).toBe(false)
  })

  it('should call the forEach callback with thisArg, also one with no call of its own', () => {
    const context = { seen: [] as number[] }
    proxySet([1]).forEach(function (this: typeof context, value) {
      this.seen.push(value)
    }, context)
    expect(context.seen).toEqual([1])
    const seen: number[] = []
    const bare = Object.setPrototypeOf((value: number) => {
      seen.push(value)
    }, null)
    proxySet([2]).forEach(bare)
    expect(seen).toEqual([2])
  })

  it('should pass the snapshot to the forEach callback of a snapshot, typed as one', () => {
    const snap = snapshot(proxySet([1]))
    let calls = 0
    snap.forEach((_value, _valueAgain, set) => {
      calls++
      expect(set).toBe(snap)
      // @ts-expect-error - a snapshot has no add
      expect(() => set.add(2)).toThrow()
    })
    expect(calls).toBe(1)
  })

  it('should refuse a forEach callback that is not a function, also when empty', () => {
    expect(() => proxySet().forEach(1 as any)).toThrow(TypeError)
    expect(() => new Set().forEach(1 as any)).toThrow(TypeError)
  })

  it('should keep its internals out of its type', () => {
    const set = proxySet<number>()
    // @ts-expect-error - the internals aren't part of the type
    expect(set.data).toEqual([])
  })

  it('should throw for a member that throws when it is inspected, and still list and clear one that was stored', () => {
    // a proxy of a Set is kept as itself, as it has an iterator
    const { proxy: member, revoke } = Proxy.revocable(new Set(), {})
    const set = proxySet<unknown>([member])
    revoke()
    expect(() => set.has(member)).toThrow(TypeError)
    expect(() => set.add(member)).toThrow(TypeError)
    expect(() => set.delete(member)).toThrow(TypeError)
    expect(() => set.isSupersetOf(new Set([member]))).toThrow(TypeError)
    expect([...set][0] === member).toBe(true)
    set.clear()
    expect(set.size).toBe(0)
  })
})

describe('proxySet notifications', () => {
  it('should notify once per writing call, after the index and data match', () => {
    const set = proxySet<number>([1])
    const seen: unknown[] = []
    subscribe(set, () => {
      seen.push([set.size, set.has(2)])
    })

    set.add(2)
    expect(seen).toEqual([[2, true]])

    set.delete(2)
    expect(seen).toEqual([
      [2, true],
      [1, false],
    ])

    set.clear()
    expect(seen).toEqual([
      [2, true],
      [1, false],
      [0, false],
    ])
  })

  it('should not notify a call that writes nothing', () => {
    const set = proxySet<number>([1])
    const handler = vi.fn()
    subscribe(set, handler)

    set.add(1)
    set.delete(2)
    expect(handler).not.toHaveBeenCalled()

    set.clear()
    expect(handler).toHaveBeenCalledTimes(1)
    set.clear()
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('should rethrow subscriber errors in a microtask, like an assignment', () => {
    const set = proxySet<number>()
    subscribe(set, () => {
      throw new Error('boom')
    })
    const queueMicrotaskSpy = vi
      .spyOn(globalThis, 'queueMicrotask')
      .mockImplementation(() => {})

    try {
      set.add(1)
      set.add(2)
      set.delete(1)
      set.clear()
      expect(queueMicrotaskSpy).toHaveBeenCalledTimes(4)
    } finally {
      queueMicrotaskSpy.mockRestore()
    }
    expect(set.size).toBe(0)
    expect(() => batch(() => set.add(3))).toThrow(AggregateError)
  })
})

describe('proxySet index in state', () => {
  it('should read a snapshot through a wrapper after later writes', () => {
    const set = proxySet<string>(['first'])
    const snap = snapshot(set)
    set.delete('first')
    set.add('second')

    const wrapped = new Proxy(snap, {})
    expect(wrapped.has('first')).toBe(true)
    expect(wrapped.has('second')).toBe(false)
    expect(wrapped.size).toBe(1)
    expect([...wrapped]).toEqual(['first'])
  })

  it('should list every member of a snapshot in a memoized function', () => {
    const state = proxy({ tags: proxySet(['a', 'b', 'c']) })
    const listTags = memoize((snap: Snapshot<typeof state>) => ({
      tags: [...snap.tags],
      withX: [...snap.tags.union(new Set(['x']))],
    }))

    expect(listTags(snapshot(state))).toEqual({
      tags: ['a', 'b', 'c'],
      withX: ['a', 'b', 'c', 'x'],
    })

    state.tags.delete('b')
    expect(listTags(snapshot(state))).toEqual({
      tags: ['a', 'c'],
      withX: ['a', 'c', 'x'],
    })
  })

  it('should take an object member once in a memoized function', () => {
    const ann = proxy({ name: 'Ann' })
    const state = proxy({
      users: proxySet([ann, { name: 'Bob' }]),
      selected: proxySet([ann]),
    })
    const listNames = memoize(
      ({ users, selected }: Snapshot<typeof state>) => ({
        all: [...users.union(selected)].map((user) => user.name),
        others: [...users.symmetricDifference(selected)].map(
          (user) => user.name,
        ),
      }),
    )

    expect(listNames(snapshot(state))).toEqual({
      all: ['Ann', 'Bob'],
      others: ['Bob'],
    })
  })

  it('should keep insertion order across a delete and a re-add', () => {
    const set = proxySet(['a', 'b', 'c'])
    const before = snapshot(set)
    set.delete('a')
    set.add('a')

    expect([...set]).toEqual(['b', 'c', 'a'])
    expect([...before]).toEqual(['a', 'b', 'c'])
  })

  it('should iterate like a Set while it is changed', () => {
    const set = proxySet(['a', 'b', 'c'])
    const seen: string[] = []
    for (const value of set) {
      seen.push(value)
      if (value === 'a') {
        set.delete('b')
        set.add('d')
      }
    }
    expect(seen).toEqual(['a', 'c', 'd'])

    // clear() ends the iteration, also for a member added after it, which a
    // native Set would visit
    seen.length = 0
    for (const value of set) {
      seen.push(value)
      set.clear()
      set.add('e')
    }
    expect(seen).toEqual(['a'])
    expect([...set]).toEqual(['e'])
  })

  it('should tell members of different types apart, as a Set does', () => {
    const sym = Symbol()
    const values = [1, '1', 1n, true, 'true', null, 'null', undefined, sym, NaN]
    const set = proxySet<unknown>([...values, NaN, 0, -0])
    expect([...set]).toEqual([...values, 0])
    values.forEach((value) => expect(set.has(value)).toBe(true))
  })

  it('should find an object member by the object, its proxy or its snapshot', () => {
    const item = { id: 1 }
    const state = proxy({ item, set: proxySet<object>() })
    state.set.add(item)
    state.set.add(state.item)
    expect(state.set.size).toBe(1)

    const snap = snapshot(state)
    const [member] = [...snap.set]
    expect(member).toBe(snap.item)
    expect(snap.set.has(member!)).toBe(true)
    expect(snap.set.has(item)).toBe(true)
    expect(snap.set.has(state.item)).toBe(true)
    expect(state.set.has(snap.item)).toBe(true)

    // adding a snapshot of a member adds nothing
    state.set.add(snap.item)
    expect(state.set.size).toBe(1)
    expect(state.set.delete(snap.item)).toBe(true)
    expect(state.set.size).toBe(0)
    expect(snap.set.size).toBe(1)
  })

  it('should treat a member marked with ref as only itself', () => {
    const state = proxy({ count: 0 })
    const first = snapshot(state)
    state.count++
    const second = snapshot(state)
    const set = proxySet<object>([ref(first), ref(second)])

    expect([...set]).toEqual([first, second])
    expect(set.has(state)).toBe(false)
    expect(set.delete(first)).toBe(true)
    expect([...set]).toEqual([second])
  })

  it('should leave the set unchanged when an add throws', () => {
    const set = proxySet<object>()
    const snap = snapshot(proxy({ count: 0 }))
    const handler = vi.fn()
    subscribe(set, handler)

    expect(() => set.add(snap)).toThrow(
      'Cannot assign a Valtio snapshot into a proxy.',
    )
    expect(set.size).toBe(0)
    expect([...set]).toEqual([])
    expect(handler).not.toHaveBeenCalled()
  })

  it('should run set operations on a snapshot by member, for any form of it', () => {
    const one = { id: 1 }
    const state = proxySet([one, { id: 2 }])
    const snap = snapshot(state)
    const [first, second] = [...snap]

    expect([...snap.symmetricDifference(new Set([first]))]).toEqual([second])
    expect([...snap.symmetricDifference(new Set([one]))]).toEqual([second])
    // a plain Set, which keeps the forms of an object apart, in both
    const other = {}
    const forms = new Set([other, proxy(other)])
    expect(snap.union(forms).size).toBe(4)
    expect(snap.symmetricDifference(forms).size).toBe(4)
    expect([...snap.difference(new Set([one]))]).toEqual([second])
    expect([...snap.intersection(new Set([...state]))]).toEqual([first, second])
    expect([...snap.union(new Set([one]))]).toEqual([first, second])
    expect(snap.isSupersetOf(new Set([first]))).toBe(true)
    expect(snap.isSubsetOf(state)).toBe(true)
    expect(snap.isDisjointFrom(proxySet([one]))).toBe(false)
  })

  it('should find a tracked member in a tracked set', async () => {
    const state = proxy({
      items: [{ id: 1 }, { id: 2 }],
      selected: proxySet<object>(),
    })
    state.selected.add(state.items[0]!)
    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      renderFn()
      return (
        <div>
          {tracked.items
            .map((item) => `${item.id}:${tracked.selected.has(item)}`)
            .join(' ')}
        </div>
      )
    }

    render(<Component />)
    expect(screen.getByText('1:true 2:false')).toBeInTheDocument()

    await act(async () => {
      state.selected.add(state.items[1]!)
    })
    expect(screen.getByText('1:true 2:true')).toBeInTheDocument()
    expect(renderFn).toHaveBeenCalledTimes(2)
  })

  it('should keep a has() reader quiet when other members change', async () => {
    const state = proxySet<string>(['a'])
    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      renderFn()
      return <div>has a: {String(tracked.has('a'))}</div>
    }

    render(<Component />)
    await act(async () => {
      state.add('b')
      state.delete('b')
    })
    expect(renderFn).toHaveBeenCalledTimes(1)

    await act(async () => {
      state.delete('a')
    })
    expect(screen.getByText('has a: false')).toBeInTheDocument()
    expect(renderFn).toHaveBeenCalledTimes(2)
  })

  it('should re-render when a tracked member is replaced by an equal object', async () => {
    const state = proxy({
      item: { id: 1 },
      selected: proxySet<object>(),
    })
    state.selected.add(state.item)
    const Component = () => {
      const tracked = useSnapshot(state)
      return (
        <div>{`${tracked.item.id}:${tracked.selected.has(tracked.item)}`}</div>
      )
    }

    render(<Component />)
    expect(screen.getByText('1:true')).toBeInTheDocument()

    // the new object has the same id, and it isn't a member
    await act(async () => {
      state.item = { id: 1 }
    })
    expect(screen.getByText('1:false')).toBeInTheDocument()
  })

  it('should re-render a component that only passes a member on when the member changes', async () => {
    const state = proxy({
      item: { count: 0 },
      selected: proxySet<object>(),
    })
    state.selected.add(state.item)
    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      // the item is only passed on, as to an effect or a memoized child
      renderFn(tracked.item, tracked.selected.has(tracked.item))
      return null
    }

    render(<Component />)
    await act(async () => {
      state.item.count = 1
    })
    expect(renderFn).toHaveBeenCalledTimes(2)
  })

  it('should iterate in linear time while members are added', () => {
    // visiting each added member by listing all of them again would time out
    const set = proxySet([0])
    let visited = 0
    for (const value of set) {
      visited++
      if (value < 20000) {
        set.add(value + 1)
      }
    }
    expect(visited).toBe(20001)
  })

  it('should keep its own index in a snapshot with Symbol.iterator as a member', () => {
    const set = proxySet<symbol>([Symbol.iterator])
    const snap = snapshot(set)
    set.delete(Symbol.iterator)
    expect(snap.has(Symbol.iterator)).toBe(true)
    expect([...snap]).toEqual([Symbol.iterator])
    expect(set.size).toBe(0)
  })

  it('should keep track of the first member across deletes', () => {
    const set = proxySet(['a', 'b', 'c'])
    const snap = snapshot(set)
    set.delete('b')
    expect(set.values().next().value).toBe('a')
    set.delete('a')
    expect(set.values().next().value).toBe('c')
    set.delete('c')
    expect(set.values().next().done).toBe(true)
    set.add('d')
    expect([...set]).toEqual(['d'])
    // the snapshot has its own first member
    expect(snap.values().next().value).toBe('a')
    expect([...snap]).toEqual(['a', 'b', 'c'])
  })

  it('should take and delete the first member without listing the others', () => {
    // listing all members for each take would time out
    const set = proxySet(Array.from({ length: 20000 }, (_, i) => i))
    let taken = 0
    while (set.size) {
      set.delete(set.values().next().value as number)
      taken++
    }
    expect(taken).toBe(20000)
  })

  it('should re-render when a tracked member that is a class instance is replaced', async () => {
    class Item {
      constructor(public id: number) {}
    }
    const state = proxy({
      item: new Item(1),
      selected: proxySet<Item>(),
    })
    state.selected.add(state.item)
    const Component = () => {
      const tracked = useSnapshot(state)
      return (
        <div>{`${tracked.item.id}:${tracked.selected.has(tracked.item)}`}</div>
      )
    }

    render(<Component />)
    expect(screen.getByText('1:true')).toBeInTheDocument()

    await act(async () => {
      state.item = new Item(1)
    })
    expect(screen.getByText('1:false')).toBeInTheDocument()
  })
})
