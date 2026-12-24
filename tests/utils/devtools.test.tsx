import { StrictMode, Suspense } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { batch, proxy, ref, subscribe, useSnapshot } from 'valtio'
import { devtools } from 'valtio/utils'

describe('devtools', () => {
  let extensionSubscriber: ((message: any) => void) | undefined

  const extension = {
    subscribe: vi.fn((fn: typeof extensionSubscriber) => {
      extensionSubscriber = fn
      return () => {}
    }),
    unsubscribe: vi.fn(),
    send: vi.fn(),
    init: vi.fn(),
    error: vi.fn(),
  }
  const extensionConnector = { connect: vi.fn(() => extension) }
  ;(window as any).__REDUX_DEVTOOLS_EXTENSION__ = extensionConnector

  beforeEach(() => {
    extensionConnector.connect.mockClear()
    extension.subscribe.mockClear()
    extension.unsubscribe.mockClear()
    extension.send.mockClear()
    extension.init.mockClear()
    extension.error.mockClear()
    extensionSubscriber = undefined
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('connects to the extension by initialiing', () => {
    const obj = proxy({ count: 0 })
    devtools(obj, { enabled: true })

    const Counter = () => {
      const tracked = useSnapshot(obj)
      return (
        <>
          <div>count: {tracked.count}</div>
          <button onClick={() => ++obj.count}>button</button>
        </>
      )
    }

    render(
      <StrictMode>
        <Counter />
      </StrictMode>,
    )

    expect(extension.init).toHaveBeenLastCalledWith({ count: 0 })
  })

  it('sends one message for a burst of writes', async () => {
    const obj = proxy({ count: 0, text: 'a' })
    devtools(obj, { enabled: true })

    obj.count = 1
    obj.text = 'b'
    expect(extension.send).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(0)
    expect(extension.send).toHaveBeenCalledTimes(1)
    expect(extension.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'set:count, set:text' }),
      { count: 1, text: 'b' },
    )
  })

  it('sends one message for a batch larger than the argument limit', async () => {
    const obj = proxy<Record<string, number>>({})
    devtools(obj, { enabled: true })
    const count = 200_000

    batch(() => {
      for (let i = 0; i < count; i++) {
        obj['k' + i] = i
      }
    })

    await vi.advanceTimersByTimeAsync(0)
    expect(extension.send).toHaveBeenCalledTimes(1)
    const [action] = extension.send.mock.lastCall as [{ type: string }]
    expect(action.type.split(', ')).toHaveLength(count)
  }, 15_000) // the snapshot and its diff take a few seconds under load

  it('names the action after the paths that changed', async () => {
    const obj = proxy<{
      nested: { count: number }
      items: number[]
      extra?: boolean
      date: Date
    }>({ nested: { count: 0 }, items: [1], extra: true, date: new Date(0) })
    devtools(obj, { enabled: true })

    obj.nested.count = 1
    obj.items.push(2)
    delete obj.extra
    obj.date = new Date(1)

    await vi.advanceTimersByTimeAsync(0)
    expect(extension.send).toHaveBeenCalledTimes(1)
    expect(extension.send).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'set:nested.count, set:items.1, set:items.length, set:date, delete:extra',
      }),
      expect.anything(),
    )
  })

  it('names a longer length that only adds holes', async () => {
    const obj = proxy({ items: [] as number[] })
    devtools(obj, { enabled: true })

    obj.items.length = 3

    await vi.advanceTimersByTimeAsync(0)
    expect(extension.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'set:items.length' }),
      expect.anything(),
    )
  })

  it('leaves the snapshot brand out of action names', async () => {
    const obj = proxy<{ item: { count: number } }>({ item: ref({ count: 0 }) })
    devtools(obj, { enabled: true })

    obj.item = { count: 1 }

    await vi.advanceTimersByTimeAsync(0)
    expect(extension.send).toHaveBeenCalledTimes(1)
    expect(extension.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'set:item.count' }),
      expect.anything(),
    )
  })

  it('names a replaced object by the values under it that differ', async () => {
    const obj = proxy({ user: { name: 'Ann', age: 1 } })
    devtools(obj, { enabled: true })

    obj.user = { name: 'Bob', age: 1 }

    await vi.advanceTimersByTimeAsync(0)
    expect(extension.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'set:user.name' }),
      { user: { name: 'Bob', age: 1 } },
    )
  })

  it('compares a shared object on each path to it', async () => {
    const obj = proxy<{ a: { x: number }; b: { x: number } }>({
      a: { x: 0 },
      b: { x: 1 },
    })
    devtools(obj, { enabled: true })

    batch(() => {
      obj.a = { x: 0 }
      obj.b = obj.a
    })

    await vi.advanceTimersByTimeAsync(0)
    expect(extension.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'set:b.x' }),
      { a: { x: 0 }, b: { x: 0 } },
    )
  })

  it('sends nothing for writes reverted within a burst', async () => {
    const obj = proxy({ nested: { count: 0 } })
    devtools(obj, { enabled: true })

    obj.nested.count = 1
    obj.nested.count = 0

    await vi.advanceTimersByTimeAsync(0)
    expect(extension.send).not.toHaveBeenCalled()
  })

  it('names the action for a write in a cycle', async () => {
    type Node = { count: number; self?: Node }
    const obj = proxy<Node>({ count: 0 })
    obj.self = obj
    devtools(obj, { enabled: true })

    obj.count = 1

    await vi.advanceTimersByTimeAsync(0)
    expect(extension.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'set:count' }),
      expect.anything(),
    )
  })

  it('sends a root array as an array', async () => {
    const obj = proxy([1])
    devtools(obj, { enabled: true })
    obj.push(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(extension.send).toHaveBeenLastCalledWith(expect.anything(), [1, 2])
  })

  describe('If there is no extension installed...', () => {
    let savedConsoleWarn: any
    beforeEach(() => {
      savedConsoleWarn = console.warn
      console.warn = vi.fn()
      ;(window as any).__REDUX_DEVTOOLS_EXTENSION__ = undefined
    })
    afterEach(() => {
      console.warn = savedConsoleWarn
      ;(window as any).__REDUX_DEVTOOLS_EXTENSION__ = extensionConnector
    })

    it('does not throw', () => {
      const obj = proxy({ count: 0 })
      devtools(obj)
      const Counter = () => {
        const tracked = useSnapshot(obj)
        return (
          <>
            <div>count: {tracked.count}</div>
            <button onClick={() => ++obj.count}>button</button>
          </>
        )
      }
      expect(() => {
        render(
          <StrictMode>
            <Counter />
          </StrictMode>,
        )
      }).not.toThrow()
    })

    it('does not warn if enabled is undefined', () => {
      const obj = proxy({ count: 0 })
      devtools(obj)
      const Counter = () => {
        const tracked = useSnapshot(obj)
        return (
          <>
            <div>count: {tracked.count}</div>
            <button onClick={() => ++obj.count}>button</button>
          </>
        )
      }
      render(
        <StrictMode>
          <Counter />
        </StrictMode>,
      )
      expect(console.warn).not.toBeCalled()
    })

    it('[DEV-ONLY] warns if enabled is true', () => {
      const obj = proxy({ count: 0 })
      devtools(obj, { enabled: true })
      const Counter = () => {
        const tracked = useSnapshot(obj)
        return (
          <>
            <div>count: {tracked.count}</div>
            <button onClick={() => ++obj.count}>button</button>
          </>
        )
      }
      render(
        <StrictMode>
          <Counter />
        </StrictMode>,
      )
      expect(console.warn).toHaveBeenLastCalledWith(
        '[Warning] Please install/enable Redux devtools extension',
      )
    })

    it.skip('[PRD-ONLY] does not warn even if enabled is true', () => {
      const obj = proxy({ count: 0 })
      devtools(obj, { enabled: true })
      const Counter = () => {
        const tracked = useSnapshot(obj)
        return (
          <>
            <div>count: {tracked.count}</div>
            <button onClick={() => ++obj.count}>button</button>
          </>
        )
      }
      render(
        <StrictMode>
          <Counter />
        </StrictMode>,
      )
      expect(console.warn).not.toBeCalled()
    })
  })

  it('updating state should call devtools.send', async () => {
    const obj = proxy({ count: 0 })
    devtools(obj, { enabled: true })

    const Counter = () => {
      const tracked = useSnapshot(obj)
      return (
        <>
          <div>count: {tracked.count}</div>
          <button onClick={() => ++obj.count}>button</button>
        </>
      )
    }

    extension.send.mockClear()

    render(
      <StrictMode>
        <Counter />
      </StrictMode>,
    )

    expect(extension.send).toBeCalledTimes(0)

    fireEvent.click(screen.getByText('button'))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByText('count: 1')).toBeInTheDocument()
    expect(extension.send).toBeCalledTimes(1)

    fireEvent.click(screen.getByText('button'))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByText('count: 2')).toBeInTheDocument()
    expect(extension.send).toBeCalledTimes(2)
  })

  it('should stop sending after the returned unsubscribe is called', async () => {
    const obj = proxy({ count: 0 })
    const unsubscribe = devtools(obj, { enabled: true })

    extension.send.mockClear()

    obj.count += 1
    await vi.advanceTimersByTimeAsync(0)
    expect(extension.send).toBeCalledTimes(1)

    unsubscribe?.()

    obj.count += 1
    await vi.advanceTimersByTimeAsync(0)
    expect(extension.send).toBeCalledTimes(1)
  })

  it('should report an ACTION payload that is not serializable', () => {
    const obj = proxy({ count: 0 })
    devtools(obj, { enabled: true })

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    ;(extensionSubscriber as (message: any) => void)({
      type: 'ACTION',
      payload: 'not json',
    })

    expect(consoleError).toHaveBeenCalled()
    expect(obj.count).toBe(0)

    consoleError.mockRestore()
  })

  it('should not send for a jump to the state that the proxy holds', async () => {
    const obj = proxy({ count: 0 })
    devtools(obj, { enabled: true })

    extension.send.mockClear()
    ;(extensionSubscriber as (message: any) => void)({
      type: 'DISPATCH',
      state: JSON.stringify({ count: 0 }),
      payload: { type: 'JUMP_TO_STATE' },
    })

    await vi.advanceTimersByTimeAsync(0)
    expect(extension.send).toBeCalledTimes(0)
  })

  it('sends the next change after jumping to an equal state', async () => {
    const obj = proxy({ nested: { n: 0 } })
    devtools(obj, { enabled: true })

    extension.send.mockClear()
    ;(extensionSubscriber as (message: any) => void)({
      type: 'DISPATCH',
      state: JSON.stringify({ nested: { n: 0 } }),
      payload: { type: 'JUMP_TO_STATE' },
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(extension.send).not.toHaveBeenCalled()

    obj.nested.n = 1
    await vi.advanceTimersByTimeAsync(0)
    expect(extension.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'set:nested.n' }),
      { nested: { n: 1 } },
    )
  })

  describe('time travel', () => {
    const jumpTo = (state: unknown) =>
      (extensionSubscriber as (message: any) => void)({
        type: 'DISPATCH',
        state: JSON.stringify(state),
        payload: { type: 'JUMP_TO_STATE' },
      })
    const importStates = (states: unknown[]) =>
      (extensionSubscriber as (message: any) => void)({
        type: 'DISPATCH',
        payload: {
          type: 'IMPORT_STATE',
          nextLiftedState: {
            actionsById: states.map((_, index) => String(index)),
            computedStates: states.map((state) => ({ state })),
          },
        },
      })

    it('removes a key added after the state that it jumps to', async () => {
      const obj = proxy<{ a: number; b?: number }>({ a: 0 })
      devtools(obj, { enabled: true })
      obj.b = 1
      await vi.advanceTimersByTimeAsync(0)
      jumpTo({ a: 0 })
      expect('b' in obj).toBe(false)
    })

    it('shortens a root array', async () => {
      const obj = proxy([1])
      devtools(obj, { enabled: true })
      obj.push(2)
      await vi.advanceTimersByTimeAsync(0)
      jumpTo([1])
      expect([...obj]).toEqual([1])
    })

    it('keeps the keys of a root array that JSON leaves out', async () => {
      const obj = proxy(
        Object.assign([1], {
          selected: 0,
          label: () => 'x',
          // not an index, since it is not below 2 ** 32 - 1
          '4294967295': 'kept',
        }),
      )
      devtools(obj, { enabled: true })
      obj.push(2)
      await vi.advanceTimersByTimeAsync(0)
      jumpTo([1])
      expect([...obj]).toEqual([1])
      expect(obj.selected).toBe(0)
      expect(obj.label()).toBe('x')
      expect(obj['4294967295']).toBe('kept')
    })

    it('leaves an own __proto__ key of a root array as it is', async () => {
      const proto = { 0: 99 }
      const obj = proxy(
        Object.defineProperty([1], '__proto__', {
          value: proto,
          writable: true,
          enumerable: true,
          configurable: true,
        }),
      )
      devtools(obj, { enabled: true })
      obj.push(2)
      await vi.advanceTimersByTimeAsync(0)
      jumpTo([1])
      expect([...obj]).toEqual([1])
      expect(Object.getOwnPropertyDescriptor(obj, '__proto__')?.value).toEqual(
        proto,
      )
    })

    it('shortens a root array to each imported state', () => {
      const obj = proxy([1, 2, 3])
      devtools(obj, { enabled: true })
      importStates([[1], [1, 2]])
      expect(extension.init).toHaveBeenLastCalledWith([1])
      expect(extension.send).toHaveBeenLastCalledWith('1', [1, 2])
      expect([...obj]).toEqual([1, 2])
    })

    it('throws for a jump to a state recorded with references, and keeps the state', () => {
      const shared = { v: 1 }
      const obj = proxy({ a: shared, b: shared, n: 1 })
      devtools(obj, { enabled: true })
      expect(() => jumpTo({ a: { v: 1 }, b: { $jsan: '$.a' }, n: 0 })).toThrow()
      expect(obj).toEqual({ a: { v: 1 }, b: { v: 1 }, n: 1 })
    })

    it('jumps to a state with $jsan keys that are not references', () => {
      const obj = proxy({ data: { $jsan: '$.a', n: 1 }, when: {} })
      devtools(obj, { enabled: true })
      jumpTo({ data: { $jsan: '$.a', n: 0 }, when: { $jsan: 'd0' } })
      expect(obj).toEqual({
        data: { $jsan: '$.a', n: 0 },
        when: { $jsan: 'd0' },
      })
    })

    it('throws for an imported state that is not an object, and keeps the state', () => {
      const obj = proxy({ n: 0 })
      devtools(obj, { enabled: true })
      expect(() => importStates([5])).toThrow()
      expect(obj.n).toBe(0)
    })

    it('keeps a nested proxy and its subscribers', async () => {
      const obj = proxy({ user: { name: 'a' }, n: 0 })
      devtools(obj, { enabled: true })
      const user = obj.user
      obj.user.name = 'b'
      await vi.advanceTimersByTimeAsync(0)
      const seen = vi.fn()
      subscribe(user, seen)
      jumpTo({ user: { name: 'a' }, n: 0 })
      await vi.advanceTimersByTimeAsync(0)
      expect(obj.user).toBe(user)
      expect(user.name).toBe('a')
      expect(seen).toHaveBeenCalledTimes(1)
    })

    it('keeps the methods of the state, which JSON leaves out', async () => {
      const obj = proxy({
        count: 0,
        inc() {
          this.count++
        },
      })
      devtools(obj, { enabled: true })
      obj.inc()
      await vi.advanceTimersByTimeAsync(0)
      jumpTo({ count: 0 })
      obj.inc()
      expect(obj.count).toBe(1)
    })

    it('does not call a setter with the value that its getter recorded', async () => {
      const set = vi.fn()
      const obj = proxy({
        n: 0,
        get double() {
          return this.n * 2
        },
        set double(value: number) {
          set(value)
        },
      })
      devtools(obj, { enabled: true })
      obj.n = 1
      await vi.advanceTimersByTimeAsync(0)
      jumpTo({ double: 0, n: 0 })
      expect(obj.n).toBe(0)
      expect(set).not.toHaveBeenCalled()
    })

    it('does not read a getter while it applies a recorded state', () => {
      const obj = proxy(
        Object.defineProperty({ n: 0 }, 'checked', {
          get(this: { n: number }) {
            if (this.n === 1) {
              throw new Error('n is 1')
            }
            return this.n
          },
        }),
      )
      devtools(obj, { enabled: true })
      importStates([{ n: 1 }, { n: 0 }])
      expect(obj.n).toBe(0)
    })

    it('sends the next change after an IMPORT_STATE, without reading a getter', async () => {
      let broken = true
      const obj = proxy(
        Object.defineProperty({ n: 0 }, 'checked', {
          get() {
            if (broken) {
              throw new Error('broken')
            }
            return 0
          },
        }),
      )
      devtools(obj, { enabled: true })
      importStates([{ n: 1 }])
      await vi.advanceTimersByTimeAsync(0)
      broken = false
      obj.n = 2
      await vi.advanceTimersByTimeAsync(0)
      expect(extension.send).toHaveBeenCalledTimes(1)
    })

    it('keeps the symbol keys, and the undefined and symbol values', async () => {
      const key = Symbol()
      const tag = Symbol()
      const obj = proxy<Record<string | symbol, unknown>>({
        n: 0,
        [key]: 1,
        tag,
        missing: undefined,
      })
      devtools(obj, { enabled: true })
      obj.n = 1
      await vi.advanceTimersByTimeAsync(0)
      jumpTo({ n: 0 })
      expect(obj[key]).toBe(1)
      expect(obj.tag).toBe(tag)
      expect('missing' in obj).toBe(true)
    })

    it('sends the next change after a jump that fails', async () => {
      const obj = proxy({ n: 0 })
      devtools(obj, { enabled: true })
      expect(() =>
        (extensionSubscriber as (message: any) => void)({
          type: 'DISPATCH',
          state: 'not json',
          payload: { type: 'JUMP_TO_STATE' },
        }),
      ).toThrow()
      await vi.advanceTimersByTimeAsync(0)
      obj.n = 1
      await vi.advanceTimersByTimeAsync(0)
      expect(extension.send).toHaveBeenCalledTimes(1)
    })

    it('sends the next change after an IMPORT_STATE that fails', async () => {
      const obj = proxy({ n: 0 })
      devtools(obj, { enabled: true })
      expect(() => importStates([[1]])).toThrow()
      await vi.advanceTimersByTimeAsync(0)
      obj.n = 1
      await vi.advanceTimersByTimeAsync(0)
      expect(extension.send).toHaveBeenCalledTimes(1)
    })

    it('does not send the change of an IMPORT_STATE that fails partway', async () => {
      const obj = proxy({ n: 0 })
      devtools(obj, { enabled: true })
      expect(() => importStates([{ n: 1 }, [1]])).toThrow()
      await vi.advanceTimersByTimeAsync(0)
      expect(extension.send).not.toHaveBeenCalled()
      obj.n = 2
      await vi.advanceTimersByTimeAsync(0)
      expect(extension.send).toHaveBeenCalledTimes(1)
    })

    it('does not notify for a jump or an IMPORT_STATE that changes nothing', () => {
      const obj = proxy({ n: 0 })
      devtools(obj, { enabled: true })
      const seen = vi.fn()
      subscribe(obj, seen)
      jumpTo({ n: 0 })
      importStates([{ n: 0 }])
      expect(seen).not.toHaveBeenCalled()
    })

    it('sends the next change after an IMPORT_STATE that changes nothing', async () => {
      const obj = proxy({ count: 0 })
      devtools(obj, { enabled: true })
      importStates([{ count: 0 }])
      await vi.advanceTimersByTimeAsync(0)
      extension.send.mockClear()
      obj.count = 1
      await vi.advanceTimersByTimeAsync(0)
      expect(extension.send).toHaveBeenCalledTimes(1)
    })
  })

  describe('applying an incoming state', () => {
    const setup = () => {
      const obj = proxy({ a: 0, b: 0 })
      devtools(obj, { enabled: true })
      const seen: number[][] = []
      subscribe(obj, () => {
        seen.push([obj.a, obj.b])
      })
      return { obj, seen }
    }

    it('should notify once with the whole ACTION payload applied', () => {
      const { seen } = setup()
      ;(extensionSubscriber as (message: any) => void)({
        type: 'ACTION',
        payload: JSON.stringify({ a: 1, b: 1 }),
      })
      expect(seen).toEqual([[1, 1]])
    })

    it('should notify once with the whole jumped-to state applied', () => {
      const { seen } = setup()
      ;(extensionSubscriber as (message: any) => void)({
        type: 'DISPATCH',
        state: JSON.stringify({ a: 1, b: 1 }),
        payload: { type: 'JUMP_TO_STATE' },
      })
      expect(seen).toEqual([[1, 1]])
    })

    it('should notify once with the last imported state applied', () => {
      const { seen } = setup()
      ;(extensionSubscriber as (message: any) => void)({
        type: 'DISPATCH',
        payload: {
          type: 'IMPORT_STATE',
          nextLiftedState: {
            actionsById: ['1', '2'],
            computedStates: [
              { state: { a: 1, b: 1 } },
              { state: { a: 2, b: 2 } },
            ],
          },
        },
      })
      expect(seen).toEqual([[2, 2]])
      expect(extension.init).toHaveBeenLastCalledWith({ a: 1, b: 1 })
      expect(extension.send).toHaveBeenLastCalledWith('2', { a: 2, b: 2 })
    })

    it('should not report a subscriber error as an ACTION payload error', () => {
      const { obj } = setup()
      subscribe(obj, () => {
        throw new Error('boom')
      })
      const consoleError = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {})
      const queueMicrotaskSpy = vi
        .spyOn(globalThis, 'queueMicrotask')
        .mockImplementation(() => {})

      try {
        ;(extensionSubscriber as (message: any) => void)({
          type: 'ACTION',
          payload: JSON.stringify({ a: 1, b: 1 }),
        })
        expect(consoleError).not.toHaveBeenCalled()
        expect(queueMicrotaskSpy).toHaveBeenCalledTimes(1)
      } finally {
        queueMicrotaskSpy.mockRestore()
        consoleError.mockRestore()
      }
    })
  })

  describe('when it receives an message of type...', () => {
    it('updating state with ACTION', async () => {
      const obj = proxy({ count: 0 })
      devtools(obj, { enabled: true })

      const Counter = () => {
        const tracked = useSnapshot(obj)
        return (
          <>
            <div>count: {tracked.count}</div>
            <button onClick={() => ++obj.count}>button</button>
          </>
        )
      }

      extension.send.mockClear()

      render(
        <StrictMode>
          <Suspense fallback={'loading'}>
            <Counter />
          </Suspense>
        </StrictMode>,
      )

      expect(extension.send).toBeCalledTimes(0)

      fireEvent.click(screen.getByText('button'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('count: 1')).toBeInTheDocument()
      expect(extension.send).toBeCalledTimes(1)

      act(() =>
        (extensionSubscriber as (message: any) => void)({
          type: 'ACTION',
          payload: JSON.stringify({ count: 0 }),
        }),
      )
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(screen.getByText('count: 0')).toBeInTheDocument()
      expect(extension.send).toBeCalledTimes(2)
    })

    describe('DISPATCH and payload of type...', () => {
      it('dispatch & COMMIT', async () => {
        const obj = proxy({ count: 0 })
        devtools(obj, { enabled: true })

        const Counter = () => {
          const tracked = useSnapshot(obj)
          return (
            <>
              <div>count: {tracked.count}</div>
              <button onClick={() => ++obj.count}>button</button>
            </>
          )
        }

        extension.send.mockClear()

        render(
          <StrictMode>
            <Counter />
          </StrictMode>,
        )

        expect(extension.send).toBeCalledTimes(0)

        fireEvent.click(screen.getByText('button'))
        await act(() => vi.advanceTimersByTimeAsync(0))
        expect(screen.getByText('count: 1')).toBeInTheDocument()
        expect(extension.send).toBeCalledTimes(1)

        fireEvent.click(screen.getByText('button'))
        await act(() => vi.advanceTimersByTimeAsync(0))
        expect(screen.getByText('count: 2')).toBeInTheDocument()

        act(() =>
          (extensionSubscriber as (message: any) => void)({
            type: 'DISPATCH',
            payload: { type: 'COMMIT' },
          }),
        )
        await act(() => vi.advanceTimersByTimeAsync(0))
        expect(screen.getByText('count: 2')).toBeInTheDocument()
        expect(extension.init).toBeCalledWith({ count: 2 })
      })

      it('dispatch & IMPORT_STATE', async () => {
        const obj = proxy({ count: 0 })
        devtools(obj, { enabled: true })

        const Counter = () => {
          const tracked = useSnapshot(obj)
          return (
            <>
              <div>count: {tracked.count}</div>
              <button onClick={() => ++obj.count}>button</button>
            </>
          )
        }

        extension.send.mockClear()

        render(
          <StrictMode>
            <Counter />
          </StrictMode>,
        )

        const nextLiftedState = {
          actionsById: ['5', '6'],
          computedStates: [{ state: { count: 5 } }, { state: { count: 6 } }],
        }

        expect(extension.send).toBeCalledTimes(0)

        fireEvent.click(screen.getByText('button'))
        await act(() => vi.advanceTimersByTimeAsync(0))
        expect(screen.getByText('count: 1')).toBeInTheDocument()
        expect(extension.send).toBeCalledTimes(1)

        fireEvent.click(screen.getByText('button'))
        await act(() => vi.advanceTimersByTimeAsync(0))
        expect(screen.getByText('count: 2')).toBeInTheDocument()

        act(() =>
          (extensionSubscriber as (message: any) => void)({
            type: 'DISPATCH',
            payload: { type: 'IMPORT_STATE', nextLiftedState },
          }),
        )
        await act(() => vi.advanceTimersByTimeAsync(0))
        expect(extension.init).toBeCalledWith({ count: 5 })
        expect(screen.getByText('count: 6')).toBeInTheDocument()
      })

      describe('JUMP_TO_STATE | JUMP_TO_ACTION...', () => {
        it('time travelling', async () => {
          const obj = proxy({ count: 0 })
          devtools(obj, { enabled: true })

          const Counter = () => {
            const tracked = useSnapshot(obj)
            return (
              <>
                <div>count: {tracked.count}</div>
                <button onClick={() => ++obj.count}>button</button>
              </>
            )
          }

          extension.send.mockClear()

          render(
            <StrictMode>
              <Counter />
            </StrictMode>,
          )

          expect(extension.send).toBeCalledTimes(0)

          fireEvent.click(screen.getByText('button'))
          await act(() => vi.advanceTimersByTimeAsync(0))
          expect(screen.getByText('count: 1')).toBeInTheDocument()
          expect(extension.send).toBeCalledTimes(1)

          act(() =>
            (extensionSubscriber as (message: any) => void)({
              type: 'DISPATCH',
              payload: { type: 'JUMP_TO_ACTION' },
              state: JSON.stringify({ count: 0 }),
            }),
          )
          await act(() => vi.advanceTimersByTimeAsync(0))
          expect(screen.getByText('count: 0')).toBeInTheDocument()
          expect(extension.send).toBeCalledTimes(1)

          fireEvent.click(screen.getByText('button'))
          await act(() => vi.advanceTimersByTimeAsync(0))
          expect(screen.getByText('count: 1')).toBeInTheDocument()

          fireEvent.click(screen.getByText('button'))
          await act(() => vi.advanceTimersByTimeAsync(0))
          expect(screen.getByText('count: 2')).toBeInTheDocument()
          expect(extension.send).toBeCalledTimes(3)
        })
      })
    })
  })
})
