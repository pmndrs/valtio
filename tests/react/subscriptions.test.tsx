import {
  Activity,
  StrictMode,
  Suspense,
  memo,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useState,
  useSyncExternalStore,
} from 'react'
import type { ReactNode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { batch, proxy, ref, subscribe, useSnapshot } from 'valtio'
import { getGlobalState } from '../test-utils.js'

const globalState = getGlobalState()

// Counts snapshot() calls, also those that valtio/react makes, which import
// the same module.
const onSnapshot = vi.hoisted(() => ({
  current: undefined as ((proxyObject: object) => void) | undefined,
}))
vi.mock(import('valtio/vanilla'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    snapshot: ((proxyObject: object) => {
      onSnapshot.current?.(proxyObject)
      return actual.snapshot(proxyObject)
    }) as typeof actual.snapshot,
  }
})

type Item = { count: number }

// The item-hook pattern: an item follows its key on the parent.
// Keep in sync with docs/api/basic/useSnapshot.mdx
const useItem = <T extends object>(parent: Record<string, T>, key: string) => {
  const subscribeKey = useCallback(
    (callback: () => void) => subscribe(parent, callback, { keys: [key] }),
    [parent, key],
  )
  const getItem = () => parent[key]!
  const item = useSyncExternalStore(subscribeKey, getItem, getItem)
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  useLayoutEffect(() => {
    const unsubscribe = subscribe(parent, rerender, { keys: [key] })
    if (parent[key] !== item) {
      rerender()
    }
    return unsubscribe
  }, [parent, key, item])
  return useSnapshot(item)
}

// Renders and commits synchronously, with the updates that the commit
// schedules synchronously. That is what the first paint shows.
const renderBeforePaint = (element: ReactNode): string => {
  const env = globalThis as {
    IS_REACT_ACT_ENVIRONMENT?: boolean | undefined
  }
  const prev = env.IS_REACT_ACT_ENVIRONMENT
  env.IS_REACT_ACT_ENVIRONMENT = false
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    flushSync(() => root.render(element))
    return container.textContent || ''
  } finally {
    root.unmount()
    env.IS_REACT_ACT_ENVIRONMENT = prev
  }
}

// Renders in a transition, which no React version commits synchronously, and
// returns the text when the task that commits ends, which is what a paint then
// shows.
const renderBeforePaintInTransition = async (
  element: ReactNode,
): Promise<string> => {
  const env = globalThis as {
    IS_REACT_ACT_ENVIRONMENT?: boolean | undefined
  }
  const prev = env.IS_REACT_ACT_ENVIRONMENT
  env.IS_REACT_ACT_ENVIRONMENT = false
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    return await new Promise<string>((resolve) => {
      const EndOfTask = () => {
        useLayoutEffect(() => {
          // Outlasts the time slice of the scheduler, so that every React
          // version runs the passive effects, where it subscribes, in a later
          // task.
          const end = performance.now() + 10
          while (performance.now() < end) {
            // spin
          }
          queueMicrotask(() => resolve(container.textContent || ''))
        }, [])
        return null
      }
      startTransition(() =>
        root.render(
          <>
            {element}
            <EndOfTask />
          </>,
        ),
      )
    })
  } finally {
    root.unmount()
    env.IS_REACT_ACT_ENVIRONMENT = prev
  }
}

// Counts the listeners on a proxy that are still there: one for each
// subscription, whether it hears the subtree or keys.
const countListeners = (p: object) => () => {
  const { listeners, keyListeners } = globalState.proxyStates.get(p)!
  const all = new Set(listeners)
  keyListeners.forEach((keyListenerSet) =>
    keyListenerSet.forEach((listener) => all.add(listener)),
  )
  return all.size
}

describe('subscriptions', () => {
  it('should wake only the component that read a value', () => {
    const state = proxy({
      items: Object.fromEntries(
        Array.from({ length: 100 }, (_, i) => [`k${i}`, { count: 0 }]),
      ) as Record<string, Item>,
    })
    const renders = new Map<string, number>()
    const Row = ({ id }: { id: string }) => {
      const tracked = useSnapshot(state)
      renders.set(id, (renders.get(id) || 0) + 1)
      return <div>{`${id}: ${tracked.items[id]!.count}`}</div>
    }
    render(
      <>
        {Object.keys(state.items).map((id) => (
          <Row key={id} id={id} />
        ))}
      </>,
    )
    renders.clear()

    act(() => {
      state.items.k5!.count++
    })
    expect(screen.getByText('k5: 1')).toBeInTheDocument()
    expect([...renders]).toEqual([['k5', 1]])
  })

  it('should keep a list parent quiet on item writes and item replacement', () => {
    const state = proxy({
      items: { a: { count: 0 }, b: { count: 0 } } as Record<string, Item>,
    })
    const parentRender = vi.fn()
    const itemRender = vi.fn()
    const Row = ({ id }: { id: string }) => {
      const tracked = useItem(state.items, id)
      itemRender(id)
      return <div>{`${id}: ${tracked.count}`}</div>
    }
    const List = () => {
      const tracked = useSnapshot(state)
      parentRender()
      return (
        <>
          {Object.keys(tracked.items).map((id) => (
            <Row key={id} id={id} />
          ))}
        </>
      )
    }
    render(<List />)
    parentRender.mockClear()
    itemRender.mockClear()

    act(() => {
      state.items.a!.count++
    })
    expect(screen.getByText('a: 1')).toBeInTheDocument()
    expect(parentRender).not.toHaveBeenCalled()
    expect(itemRender.mock.calls).toEqual([['a']])

    itemRender.mockClear()
    const oldB = state.items.b!
    act(() => {
      state.items.b = { count: 5 }
    })
    expect(screen.getByText('b: 5')).toBeInTheDocument()
    expect(parentRender).not.toHaveBeenCalled()
    expect(itemRender.mock.calls.every(([id]) => id === 'b')).toBe(true)

    // the row follows the new item, not the old one
    itemRender.mockClear()
    act(() => {
      oldB.count++
    })
    expect(itemRender).not.toHaveBeenCalled()
    act(() => {
      state.items.b!.count++
    })
    expect(screen.getByText('b: 6')).toBeInTheDocument()
    expect(itemRender.mock.calls).toEqual([['b']])

    act(() => {
      state.items.c = { count: 7 }
    })
    expect(screen.getByText('c: 7')).toBeInTheDocument()
    expect(parentRender).toHaveBeenCalledTimes(1)
  })

  it('should take snapshots of the item only for item writes and replacements', () => {
    const snapshotted: PropertyKey[][] = []
    onSnapshot.current = (proxyObject) => {
      snapshotted.push(Reflect.ownKeys(proxyObject))
    }
    try {
      const state = proxy({
        items: { a: { count: 0 }, b: { count: 0 } } as Record<string, Item>,
      })
      const Row = ({ id }: { id: string }) => {
        const tracked = useItem(state.items, id)
        return <div>{`${id}: ${tracked.count}`}</div>
      }
      const List = () => {
        const tracked = useSnapshot(state)
        return (
          <>
            {Object.keys(tracked.items).map((id) => (
              <Row key={id} id={id} />
            ))}
          </>
        )
      }
      render(<List />)
      snapshotted.length = 0

      act(() => {
        state.items.a!.count++
      })
      act(() => {
        state.items.b = { count: 5 }
      })
      expect(screen.getByText('a: 1')).toBeInTheDocument()
      expect(screen.getByText('b: 5')).toBeInTheDocument()
      // no snapshot of the root or of the collection, only of items
      expect(snapshotted.length).toBeGreaterThan(0)
      expect(snapshotted.every((keys) => keys.join() === 'count')).toBe(true)
    } finally {
      onSnapshot.current = undefined
    }
  })

  it('should follow a replaced collection in memoized rows that are passed the parent', () => {
    const state = proxy({ items: { a: { count: 0 } } as Record<string, Item> })
    const Row = memo(function RowComponent({
      parent,
      id,
    }: {
      parent: Record<string, Item>
      id: string
    }) {
      const tracked = useItem(parent, id)
      return <div>{`${id}: ${tracked.count}`}</div>
    })
    const List = () => {
      const tracked = useSnapshot(state)
      return (
        <>
          {Object.keys(tracked.items).map((id) => (
            <Row key={id} parent={state.items} id={id} />
          ))}
        </>
      )
    }
    render(<List />)

    act(() => {
      state.items = { a: { count: 5 } }
    })
    expect(screen.getByText('a: 5')).toBeInTheDocument()
    act(() => {
      state.items.a!.count++
    })
    expect(screen.getByText('a: 6')).toBeInTheDocument()
  })

  it('should re-render a list parent once when an item is deleted, and unmount its row', () => {
    const state = proxy({
      items: { a: { count: 0 }, b: { count: 0 } } as Record<string, Item>,
    })
    const parentRender = vi.fn()
    const Row = ({ id }: { id: string }) => {
      const tracked = useItem(state.items, id)
      return <div>{`${id}: ${tracked.count}`}</div>
    }
    const List = () => {
      const tracked = useSnapshot(state)
      parentRender()
      return (
        <>
          {Object.keys(tracked.items).map((id) => (
            <Row key={id} id={id} />
          ))}
        </>
      )
    }
    render(<List />)
    parentRender.mockClear()

    act(() => {
      delete state.items.a
    })
    expect(screen.queryByText('a: 0')).not.toBeInTheDocument()
    expect(screen.getByText('b: 0')).toBeInTheDocument()
    expect(parentRender).toHaveBeenCalledTimes(1)
  })

  it('should follow an item that is replaced while Suspense hides it', async () => {
    const state = proxy({
      items: { a: { label: 'one', pending: false } } as Record<
        string,
        { label: string; pending: boolean }
      >,
    })
    const Row = () => {
      const tracked = useItem(state.items, 'a')
      if (tracked.pending) {
        throw new Promise(() => {})
      }
      return <div>{tracked.label}</div>
    }
    render(
      <Suspense fallback="loading">
        <Row />
      </Suspense>,
    )
    await act(async () => {
      state.items.a!.pending = true
    })
    expect(screen.getByText('loading')).toBeInTheDocument()
    await act(async () => {
      state.items.a = { label: 'two', pending: false }
    })
    expect(screen.getByText('two')).toBeVisible()
    expect(screen.queryByText('loading')).not.toBeInTheDocument()
  })

  it('should render an item replaced in a suspended transition at once, as a write to it', async () => {
    const state = proxy({
      items: { a: { label: 'one' } } as Record<string, { label: string }>,
    })
    const Slow = () => {
      throw new Promise(() => {})
    }
    const Row = () => <div>{useItem(state.items, 'a').label}</div>
    const App = () => {
      const [show, setShow] = useState(false)
      return (
        <Suspense fallback="loading">
          <Row />
          {show && <Slow />}
          <button
            onClick={() =>
              startTransition(() => {
                state.items.a = { label: 'two' }
                setShow(true)
              })
            }
          >
            replace
          </button>
        </Suspense>
      )
    }
    render(<App />)
    fireEvent.click(screen.getByText('replace'))
    await act(() => Promise.resolve())
    expect(screen.getByText('two')).toBeVisible()
    expect(screen.queryByText('loading')).not.toBeInTheDocument()
  })

  it('should follow a replaced array item, with its index as a string', () => {
    const state = proxy({ items: [{ count: 0 }, { count: 0 }] })
    const parentRender = vi.fn()
    const itemRender = vi.fn()
    const Row = ({ index }: { index: number }) => {
      const tracked = useItem(
        state.items as unknown as Record<string, Item>,
        String(index),
      )
      itemRender(index)
      return <div>{`${index}: ${tracked.count}`}</div>
    }
    const List = () => {
      const tracked = useSnapshot(state)
      parentRender()
      return (
        <>
          {Array.from({ length: tracked.items.length }, (_, index) => (
            <Row key={index} index={index} />
          ))}
        </>
      )
    }
    render(<List />)
    parentRender.mockClear()
    itemRender.mockClear()

    act(() => {
      state.items[1] = { count: 5 }
    })
    expect(screen.getByText('1: 5')).toBeInTheDocument()
    expect(parentRender).not.toHaveBeenCalled()
    expect(itemRender.mock.calls.every(([index]) => index === 1)).toBe(true)
  })

  it('should follow the items at their indices after a splice', () => {
    const state = proxy({ items: [{ count: 0 }, { count: 1 }, { count: 2 }] })
    const Row = ({ index }: { index: number }) => {
      const tracked = useItem(
        state.items as unknown as Record<string, Item>,
        String(index),
      )
      return <div>{`${index}: ${tracked.count}`}</div>
    }
    const List = () => {
      const tracked = useSnapshot(state)
      return (
        <>
          {Array.from({ length: tracked.items.length }, (_, index) => (
            <Row key={index} index={index} />
          ))}
        </>
      )
    }
    render(<List />)

    act(() => {
      state.items.splice(0, 1)
    })
    expect(screen.getByText('0: 1')).toBeInTheDocument()
    expect(screen.getByText('1: 2')).toBeInTheDocument()
    expect(screen.queryByText('2: 2')).not.toBeInTheDocument()
  })

  it('should show an item replaced in a layout effect before paint', () => {
    const state = proxy({ items: { a: { count: 0 } } as Record<string, Item> })
    // A child's layout effect runs before the row subscribes.
    const Writer = () => {
      useLayoutEffect(() => {
        state.items.a = { count: 1 }
      }, [])
      return null
    }
    const Row = () => {
      const tracked = useItem(state.items, 'a')
      return (
        <div>
          {`a: ${tracked.count}`}
          <Writer />
        </div>
      )
    }
    expect(renderBeforePaint(<Row />)).toBe('a: 1')
  })

  it.each(['child', 'later sibling'])(
    "should show a write from a %s's layout effect to a key read for the first time before paint",
    (writer) => {
      const state = proxy({ count: 0 })
      // A child's layout effect runs before the reader subscribes, and a
      // later sibling's after.
      const Writer = () => {
        useLayoutEffect(() => {
          state.count = 1
        }, [])
        return null
      }
      const Reader = () => {
        const tracked = useSnapshot(state)
        return (
          <div>
            {`count: ${tracked.count}`}
            {writer === 'child' && <Writer />}
          </div>
        )
      }
      expect(
        renderBeforePaint(
          <>
            <Reader />
            {writer === 'later sibling' && <Writer />}
          </>,
        ),
      ).toBe('count: 1')
    },
  )

  it.each(['child', 'later sibling'])(
    "should show a write from a %s's layout effect before paint when the render isn't synchronous",
    async (writer) => {
      const state = proxy({ count: 0 })
      const Writer = () => {
        useLayoutEffect(() => {
          state.count = 1
        }, [])
        return null
      }
      const Reader = () => {
        const tracked = useSnapshot(state)
        return (
          <div>
            {`count: ${tracked.count}`}
            {writer === 'child' && <Writer />}
          </div>
        )
      }
      expect(
        await renderBeforePaintInTransition(
          <>
            <Reader />
            {writer === 'later sibling' && <Writer />}
          </>,
        ),
      ).toBe('count: 1')
    },
  )

  it("should commit a write in a transition from a later sibling's layout effect once", () => {
    const state = proxy({ count: 0 })
    let commits = 0
    let childRenders = 0
    const Child = () => {
      childRenders++
      return null
    }
    const Reader = () => {
      const tracked = useSnapshot(state)
      useLayoutEffect(() => {
        commits++
      })
      return (
        <div>
          {`count: ${tracked.count}`}
          <Child />
        </div>
      )
    }
    // The reader has subscribed its keys by then, and React subscribes later.
    const Writer = () => {
      useLayoutEffect(() => {
        startTransition(() => {
          state.count = 1
        })
      }, [])
      return null
    }
    render(
      <>
        <Reader />
        <Writer />
      </>,
    )
    expect(screen.getByText('count: 1')).toBeInTheDocument()
    // One for the mount and one for the write. React renders the write before
    // the transition, which then finds the same snapshot and commits nothing.
    expect(commits).toBe(2)
    expect(childRenders).toBe(2)
  })

  it('should re-render an in reader only when the key is added or deleted', () => {
    const state = proxy<{ value?: number }>({})
    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      renderFn()
      return <div>{'value' in tracked ? 'yes' : 'no'}</div>
    }
    render(<Component />)

    act(() => {
      state.value = 1
    })
    expect(screen.getByText('yes')).toBeInTheDocument()
    expect(renderFn).toHaveBeenCalledTimes(2)

    act(() => {
      state.value = 2
    })
    expect(renderFn).toHaveBeenCalledTimes(2)

    act(() => {
      delete state.value
    })
    expect(screen.getByText('no')).toBeInTheDocument()
    expect(renderFn).toHaveBeenCalledTimes(3)
  })

  it('should not loop on a getter that returns a new object', async () => {
    const state = proxy({
      count: 0,
      get box() {
        return { count: this.count }
      },
    })
    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      renderFn()
      return <div>box: {tracked.box.count}</div>
    }
    render(<Component />)
    await act(() => Promise.resolve())
    expect(renderFn).toHaveBeenCalledTimes(1)

    act(() => {
      state.count = 1
    })
    expect(screen.getByText('box: 1')).toBeInTheDocument()
    expect(renderFn).toHaveBeenCalledTimes(2)
  })

  it('should subscribe to a key read in an event handler until the snapshot changes', async () => {
    const state = proxy({ count: 0, other: 0 })
    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      renderFn()
      return (
        <button
          onClick={() => {
            // a late read
            void tracked.other
          }}
        >
          count: {tracked.count}
        </button>
      )
    }
    render(<Component />)
    fireEvent.click(screen.getByText('count: 0'))
    await act(() => Promise.resolve())

    act(() => {
      state.other = 1
    })
    expect(renderFn).toHaveBeenCalledTimes(2)

    act(() => {
      state.other = 2
    })
    expect(renderFn).toHaveBeenCalledTimes(2)
  })

  it('should take one snapshot for a burst of writes', () => {
    let snapshots = 0
    onSnapshot.current = () => {
      ++snapshots
    }
    try {
      const state = proxy({ items: Array.from({ length: 100 }, () => 0) })
      const Component = () => {
        const tracked = useSnapshot(state)
        return <div>length: {tracked.items.length}</div>
      }
      render(<Component />)
      snapshots = 0
      act(() => {
        for (let i = 0; i < 100; i++) {
          state.items[i] = 1
        }
        state.items.push(1)
      })
      expect(screen.getByText('length: 101')).toBeInTheDocument()
      // one render, which takes the snapshot twice in development, and checks
      // that the items it reads are their proxy's current snapshot, a cached one
      expect(snapshots).toBe(3)
    } finally {
      onSnapshot.current = undefined
    }
  })

  it('should not check late reads again for each write of a burst', () => {
    let snapshots = 0
    onSnapshot.current = () => {
      ++snapshots
    }
    try {
      const state = proxy({
        count: 0,
        items: Array.from({ length: 10 }, () => ({ done: false })),
      })
      const Component = () => {
        const tracked = useSnapshot(state)
        return (
          <button
            onClick={() => {
              // late reads, each checked by its snapshot until it is subscribed
              tracked.items.forEach(() => {})
              snapshots = 0
              for (let i = 0; i < 100; i++) {
                ++state.count
              }
            }}
          >
            count: {tracked.count}
          </button>
        )
      }
      render(<Component />)
      fireEvent.click(screen.getByText('count: 0'))
      expect(screen.getByText('count: 100')).toBeInTheDocument()
      expect(snapshots).toBeLessThan(100)
    } finally {
      onSnapshot.current = undefined
    }
  })

  it('should take no snapshot of a proxy marked with ref that it reads', () => {
    let snapshots = 0
    onSnapshot.current = () => {
      ++snapshots
    }
    try {
      const child = proxy({ items: [{ count: 0 }] })
      const state = proxy({ child: ref(child) })
      const Component = () => {
        const tracked = useSnapshot(state)
        return <div>length: {tracked.child.items.length}</div>
      }
      render(<Component />)
      expect(screen.getByText('length: 1')).toBeInTheDocument()
      // the snapshot of state only, which React asks for twice in development
      expect(snapshots).toBe(2)
    } finally {
      onSnapshot.current = undefined
    }
  })

  it('should re-render for a non-enumerable symbol key', () => {
    const COUNT = Symbol('count')
    const state = proxy(
      Object.defineProperty({}, COUNT, {
        value: 0,
        writable: true,
        configurable: true,
      }) as { [COUNT]: number },
    )
    const Component = () => <div>count: {useSnapshot(state)[COUNT]}</div>
    render(<Component />)
    act(() => {
      state[COUNT] = 1
    })
    expect(screen.getByText('count: 1')).toBeInTheDocument()
  })

  it('should re-render for a late read of a non-enumerable symbol key that was deleted', async () => {
    const COUNT = Symbol('count')
    const state = proxy(
      Object.defineProperty({}, COUNT, {
        value: 0,
        writable: true,
        configurable: true,
      }) as { [COUNT]?: number },
    )
    const Child = memo(function ChildComponent({
      tracked,
    }: {
      tracked: { [COUNT]?: number }
    }) {
      const [shown, setShown] = useState(false)
      return (
        <button onClick={() => setShown(true)}>
          {shown ? `count: ${String(tracked[COUNT])}` : 'hidden'}
        </button>
      )
    })
    const Parent = () => <Child tracked={useSnapshot(state)} />
    render(<Parent />)
    act(() => {
      delete state[COUNT]
    })
    // the child renders on its own, on the snapshot that its parent took
    fireEvent.click(screen.getByText('hidden'))
    await act(() => Promise.resolve())
    expect(screen.getByText('count: undefined')).toBeInTheDocument()
  })

  it('should not keep a binding that a late read made to another proxy', async () => {
    const shared = proxy({ count: 0 })
    const state = proxy({ a: shared, b: shared, show: false })
    const Component = () => {
      const tracked = useSnapshot(state)
      return (
        <button
          onClick={() => {
            // a late read, made after state.a became another proxy
            void tracked.a.count
          }}
        >
          {tracked.show ? `b: ${tracked.b.count}` : 'hidden'}
        </button>
      )
    }
    render(<Component />)
    act(() => {
      state.a = { count: 0 }
    })
    fireEvent.click(screen.getByText('hidden'))
    await act(() => Promise.resolve())

    act(() => {
      state.show = true
    })
    act(() => {
      state.b.count = 1
    })
    expect(screen.getByText('b: 1')).toBeInTheDocument()
  })

  it('should keep the tracked object of a shared snapshot when a late read finds another proxy', async () => {
    const shared = proxy({ count: 0 })
    const state = proxy({ a: shared, b: shared, other: 0 })
    const received: unknown[] = []
    const Child = memo(function ChildComponent({
      b,
    }: {
      b: { count: number }
    }) {
      received.push(b)
      return <div>b: {b.count}</div>
    })
    const Component = () => {
      const tracked = useSnapshot(state)
      return (
        <button
          onClick={() => {
            // a late read, made after state.a became another proxy
            void tracked.a.count
          }}
        >
          other: {tracked.other}
          <Child b={tracked.b} />
        </button>
      )
    }
    render(<Component />)
    act(() => {
      state.a = { count: 0 }
    })
    fireEvent.click(screen.getByText('other: 0'))
    await act(() => Promise.resolve())

    act(() => {
      state.other = 1
    })
    expect(screen.getByText('other: 1')).toBeInTheDocument()
    expect(received).toHaveLength(1)
  })

  it('should re-render when a getter is replaced by a value', () => {
    const state = proxy<{ value: number }>({
      get value() {
        return 1
      },
    })
    const Component = () => <div>value: {useSnapshot(state).value}</div>
    render(<Component />)
    act(() => {
      batch(() => {
        Reflect.deleteProperty(state, 'value')
        Object.assign(state, { value: 2 })
      })
    })
    expect(screen.getByText('value: 2')).toBeInTheDocument()
  })

  it("should show a getter that a setter defines anew in a child's layout effect before paint", () => {
    const state = proxy({
      get label() {
        return 'a'
      },
      set label(value: string) {
        Object.defineProperty(this, 'label', {
          get: () => value,
          set: Object.getOwnPropertyDescriptor(this, 'label')!.set!,
          enumerable: true,
          configurable: true,
        })
      },
    })
    const Writer = () => {
      useLayoutEffect(() => {
        state.label = 'b'
      }, [])
      return null
    }
    const Reader = () => {
      const tracked = useSnapshot(state)
      return (
        <>
          <div>label: {tracked.label}</div>
          <Writer />
        </>
      )
    }
    expect(renderBeforePaint(<Reader />)).toBe('label: b')
  })

  it('should re-render when an own property shadows an inherited one', () => {
    class State {
      label() {
        return 'before'
      }
    }
    const state = proxy(new State())
    const Component = () => <div>label: {useSnapshot(state).label()}</div>
    render(<Component />)
    act(() => {
      state.label = () => 'after'
    })
    expect(screen.getByText('label: after')).toBeInTheDocument()
  })

  it('should show an inherited method shadowed by undefined in a layout effect before paint', () => {
    class State {
      label() {
        return 'before'
      }
    }
    const state = proxy(new State())
    // A child's layout effect runs before the reader subscribes.
    const Writer = () => {
      useLayoutEffect(() => {
        ;(state as { label?: unknown }).label = undefined
      }, [])
      return null
    }
    const Reader = () => {
      const tracked = useSnapshot(state)
      return (
        <div>
          {`label: ${typeof tracked.label}`}
          <Writer />
        </div>
      )
    }
    expect(renderBeforePaint(<Reader />)).toBe('label: undefined')
  })

  it('should re-render for a late read of an object that was replaced', async () => {
    const state = proxy({
      item: {
        get label() {
          return 'old'
        },
      },
    })
    const Child = memo(function ChildComponent({
      tracked,
    }: {
      tracked: { item: { label: string } }
    }) {
      const [shown, setShown] = useState(false)
      return (
        <button onClick={() => setShown(true)}>
          {shown ? `label: ${tracked.item.label}` : 'hidden'}
        </button>
      )
    })
    const Parent = () => <Child tracked={useSnapshot(state)} />
    render(<Parent />)
    act(() => {
      state.item = {
        get label() {
          return 'new'
        },
      }
    })
    // the child renders on its own, on the snapshot that its parent took
    fireEvent.click(screen.getByText('hidden'))
    await act(() => Promise.resolve())
    expect(screen.getByText('label: new')).toBeInTheDocument()
  })

  it('should not wrap an object that is not a snapshot of the proxy now there', async () => {
    const item = ref({ count: 0 })
    const state = proxy<{ at: object; item: object }>({
      at: new Date(0),
      item,
    })
    let read: unknown[] = []
    const Component = () => {
      const tracked = useSnapshot(state)
      return (
        <button
          onClick={() => {
            // the Date and the ref of the old snapshot, where the state has
            // proxies now
            read = [(tracked.at as Date).getTime(), tracked.item]
          }}
        >
          button
        </button>
      )
    }
    render(<Component />)
    act(() => {
      state.at = { time: 1 }
      state.item = { count: 1 }
    })
    fireEvent.click(screen.getByText('button'))
    await act(() => Promise.resolve())
    expect(read[0]).toBe(0)
    expect(read[1]).toBe(item)
  })

  it("should show a setter that assigns a new object in a child's layout effect before paint", () => {
    const state = proxy({
      date: new Date(0),
      get timestamp() {
        return this.date.getTime()
      },
      set timestamp(value: number) {
        this.date = new Date(value)
      },
    })
    const Writer = () => {
      useLayoutEffect(() => {
        state.timestamp = 1000
      }, [])
      return null
    }
    const Reader = () => {
      const tracked = useSnapshot(state)
      return (
        <div>
          {`time: ${tracked.timestamp}`}
          <Writer />
        </div>
      )
    }
    expect(renderBeforePaint(<Reader />)).toBe('time: 1000')
  })

  it("should not re-render for an unrelated write from a child's layout effect", () => {
    const state = proxy({
      item: { count: 0, unrelated: 0 },
      unrelated: 0,
      get double() {
        return this.item.count * 2
      },
    })
    const renders = vi.fn()
    const Writer = () => {
      useLayoutEffect(() => {
        state.item.unrelated++
        state.unrelated++
      })
      return null
    }
    const Reader = () => {
      const tracked = useSnapshot(state)
      renders()
      return (
        <>
          <div>{`count: ${tracked.item.count}, double: ${tracked.double}`}</div>
          <Writer />
        </>
      )
    }
    render(<Reader />)
    expect(screen.getByText('count: 0, double: 0')).toBeInTheDocument()
    expect(renders).toHaveBeenCalledTimes(1)
  })

  it('[DEV-ONLY] should not warn for a getter that reads an object through this', () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const state = proxy({
      items: [{ count: 1 }],
      get first() {
        return this.items[0]!.count
      },
    })
    const Component = () => <div>first: {useSnapshot(state).first}</div>
    render(<Component />)
    expect(screen.getByText('first: 1')).toBeInTheDocument()
    expect(consoleWarn).not.toHaveBeenCalled()
    consoleWarn.mockRestore()
  })

  it('should not re-render a reader of a key with only a setter for a write to another key', () => {
    const state = proxy({
      count: 0,
      set value(_value: number) {},
    })
    const renders = vi.fn()
    const Writer = () => {
      useLayoutEffect(() => {
        state.count++
      })
      return null
    }
    const Reader = () => {
      const tracked = useSnapshot(state) as { value?: number }
      renders()
      return (
        <>
          <div>{`value: ${String(tracked.value)}`}</div>
          <Writer />
        </>
      )
    }
    render(<Reader />)
    expect(screen.getByText('value: undefined')).toBeInTheDocument()
    expect(renders).toHaveBeenCalledTimes(1)
  })

  it('should subscribe a late read after listing the keys of a large object', async () => {
    const state = proxy<Record<string, number>>(
      Object.fromEntries(
        Array.from({ length: 150_000 }, (_, i) => [`k${i}`, i]),
      ),
    )
    const renders = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      renders()
      return (
        <button onClick={() => void tracked.k1}>
          {`keys: ${Object.keys(tracked).length}`}
        </button>
      )
    }
    render(<Component />)
    // a late read, after a descriptor read of each key
    fireEvent.click(screen.getByText('keys: 150000'))
    await act(() => Promise.resolve())
    act(() => {
      state.k1 = -1
    })
    expect(renders).toHaveBeenCalledTimes(2)
  }, 20_000)

  it('should render again when Suspense shows the fallback and a pending promise is replaced', async () => {
    const state = proxy<{ value: number | Promise<number> }>({ value: 0 })
    const Reader = () => {
      const { value } = useSnapshot(state)
      if (value instanceof Promise) {
        throw value
      }
      return <div>value: {value}</div>
    }
    render(
      <Suspense fallback="loading">
        <Reader />
      </Suspense>,
    )
    await act(async () => {
      state.value = new Promise<number>(() => {})
    })
    expect(screen.getByText('loading')).toBeInTheDocument()
    await act(async () => {
      state.value = 1
    })
    expect(screen.getByText('value: 1')).toBeInTheDocument()
  })

  it('should subscribe a key that a suspended transition reads for the first time', async () => {
    const state = proxy({ label: 'a', other: 0, ready: false })
    const Reader = () => {
      const [show, setShow] = useState(false)
      const tracked = useSnapshot(state)
      if (show && !tracked.ready) {
        throw new Promise(() => {})
      }
      return (
        <button onClick={() => startTransition(() => setShow(true))}>
          {`${tracked.label}${show ? ' ready' : ''}`}
        </button>
      )
    }
    render(
      <Suspense fallback="loading">
        <Reader />
      </Suspense>,
    )
    // a change that the component didn't read, so the next render takes
    // a new snapshot that no commit installed
    act(() => {
      state.other = 1
    })
    fireEvent.click(screen.getByText('a'))
    await act(() => Promise.resolve())
    expect(screen.getByText('a')).toBeInTheDocument()
    await act(async () => {
      state.ready = true
    })
    expect(screen.getByText('a ready')).toBeInTheDocument()
  })

  type State = { count: number; item: { done: boolean } }
  it.each<[string, (state: State) => void, [number, boolean]]>([
    ['a value', (state) => void (state.count = 1), [1, false]],
    ['an object', (state) => void (state.item.done = true), [0, true]],
  ])(
    'should commit the current state when %s changes after a transition rendered it',
    (_, write, expected) => {
      const state = proxy({ count: 0, item: { done: false } })
      const committed: [number, boolean][] = []
      const Reader = () => {
        // Reads nothing under `item` in render, so the commit uses it whole.
        const { count, item } = useSnapshot(state)
        useLayoutEffect(() => {
          committed.push([count, item.done])
        })
        return <div>count: {count}</div>
      }
      // Writes after the reader has rendered. The reader subscribes only at
      // the commit, so the write doesn't notify it.
      const Writer = () => {
        useState(() => write(state))
        return null
      }
      const App = () => {
        const [show, setShow] = useState(false)
        return show ? (
          <>
            <Reader />
            <Writer />
          </>
        ) : (
          <button onClick={() => startTransition(() => setShow(true))}>
            show
          </button>
        )
      }
      render(<App />)
      fireEvent.click(screen.getByText('show'))
      expect(committed).toEqual([expected])
    },
  )

  it('should commit the current value when it changes after a transition read its key for the first time', () => {
    const state = proxy({ count: 0 })
    const committed: (number | string)[] = []
    const Reader = ({ show }: { show: boolean }) => {
      const tracked = useSnapshot(state)
      const count = show ? tracked.count : 'none'
      useLayoutEffect(() => {
        committed.push(count)
      })
      return <div>count: {count}</div>
    }
    // Writes after the reader has rendered. The mounted reader hasn't
    // subscribed to the key yet, so the write doesn't notify it.
    const Writer = () => {
      useState(() => {
        state.count = 1
      })
      return null
    }
    const App = () => {
      const [show, setShow] = useState(false)
      return (
        <>
          <button onClick={() => startTransition(() => setShow(true))}>
            show
          </button>
          <Reader show={show} />
          {show && <Writer />}
        </>
      )
    }
    render(<App />)
    fireEvent.click(screen.getByText('show'))
    expect(committed).toEqual(['none', 1])
  })

  it('should render a suspended transition for a key that it read after a commit that it interrupted', async () => {
    const state = proxy({ label: 'a', ready: false })
    const Reader = () => {
      const [show, setShow] = useState(false)
      const tracked = useSnapshot(state)
      if (show && !tracked.ready) {
        throw new Promise(() => {})
      }
      return (
        <button onClick={() => startTransition(() => setShow(true))}>
          {`${tracked.label}${show ? ' ready' : ''}`}
        </button>
      )
    }
    render(
      <Suspense fallback="loading">
        <Reader />
      </Suspense>,
    )
    fireEvent.click(screen.getByText('a'))
    await act(() => Promise.resolve())
    // a commit without the transition, of a new snapshot
    await act(async () => {
      state.label = 'b'
    })
    expect(screen.getByText('b')).toBeInTheDocument()
    await act(async () => {
      state.ready = true
    })
    expect(screen.getByText('b ready')).toBeInTheDocument()
  })

  it('should subscribe a suspended transition to another proxy, also after a commit of the old one', async () => {
    const a = proxy({ x: 'a', ready: true })
    const b = proxy({ x: 'b', ready: false })
    const aListeners = countListeners(a)
    let readerCalls = 0
    const Reader = ({ p }: { p: { x: string; ready: boolean } }) => {
      readerCalls++
      const tracked = useSnapshot(p)
      if (!tracked.ready) {
        throw new Promise(() => {})
      }
      return <div>x: {tracked.x}</div>
    }
    const App = () => {
      const [p, setP] = useState(a)
      return (
        <>
          <button onClick={() => startTransition(() => setP(b))}>switch</button>
          <Suspense fallback="loading">
            <Reader p={p} />
          </Suspense>
        </>
      )
    }
    render(<App />)
    fireEvent.click(screen.getByText('switch'))
    await act(() => Promise.resolve())
    // A commit of the old proxy removes the subscriptions of the other one,
    // and the transition, which React renders again, reads nothing new.
    await act(async () => {
      a.x = 'a2'
    })
    expect(screen.getByText('x: a2')).toBeInTheDocument()
    await act(async () => {
      b.ready = true
    })
    expect(screen.getByText('x: b')).toBeInTheDocument()
    expect(aListeners()).toBe(0)
    const before = readerCalls
    await act(async () => {
      a.x = 'a3'
    })
    expect(readerCalls).toBe(before)
  })

  it('should not use an object that a late read only reaches as a whole', async () => {
    const state = proxy({ label: 'a', item: { name: 'n', age: 0 } })
    const renders = vi.fn()
    let reached: unknown
    const Component = () => {
      const tracked = useSnapshot(state)
      renders()
      return (
        <button onClick={() => (reached = tracked.item)}>
          {tracked.label}
        </button>
      )
    }
    render(<Component />)
    // a read after the commit, which reaches the item and reads nothing
    // under it, as a render that is still going on can before its child
    fireEvent.click(screen.getByText('a'))
    await act(() => Promise.resolve())
    expect(reached).toBeDefined()
    act(() => {
      state.item.age++
    })
    expect(renders).toHaveBeenCalledTimes(1)
  })

  it('should render the children for an update to the same state after a key that it does not read changed', () => {
    const state = proxy({ count: 0, other: 0 })
    const childRender = vi.fn()
    const Child = () => {
      childRender()
      return null
    }
    const Component = () => {
      const [, update] = useReducer((n: number) => n, 0)
      const tracked = useSnapshot(state)
      return (
        <button onClick={update}>
          count: {tracked.count}
          <Child />
        </button>
      )
    }
    render(<Component />)
    fireEvent.click(screen.getByText('count: 0'))
    expect(childRender).toHaveBeenCalledTimes(1)

    act(() => {
      state.other = 1
    })
    expect(childRender).toHaveBeenCalledTimes(1)
    // The hook returns the current snapshot, which is another object now.
    fireEvent.click(screen.getByText('count: 0'))
    expect(childRender).toHaveBeenCalledTimes(2)
  })

  it('should render once for a write to an object that left the state, and remove the subscriptions of a late read to it', async () => {
    const state = proxy({ obj: { x: 0, y: 0 } })
    const oldObj = state.obj
    const oldObjListeners = countListeners(oldObj)
    const renderFn = vi.fn()
    const commitFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      const [first] = useState(tracked)
      renderFn()
      useEffect(commitFn)
      return (
        <button
          onClick={() => {
            // a late read, on the snapshot of the object that left the state
            void first.obj.y
          }}
        >
          x: {tracked.obj.x}
        </button>
      )
    }
    render(<Component />)
    act(() => {
      state.obj = { x: 1, y: 1 }
    })
    expect(oldObjListeners()).toBe(0)
    fireEvent.click(screen.getByText('x: 1'))
    await act(() => Promise.resolve())
    // x and y of the old object
    expect(oldObjListeners()).toBe(2)
    renderFn.mockClear()
    commitFn.mockClear()

    act(() => {
      oldObj.y = 2
    })
    // React commits, though the snapshot of the state is the same one.
    expect(renderFn).toHaveBeenCalledTimes(1)
    expect(commitFn).toHaveBeenCalledTimes(1)
    expect(oldObjListeners()).toBe(0)

    act(() => {
      oldObj.y = 3
    })
    expect(renderFn).toHaveBeenCalledTimes(1)
  })

  it('should remove the subscription of a key it stops reading, and every subscription on unmount', () => {
    const state = proxy({ count: 0, obj: { x: 0 } })
    const rootListeners = countListeners(state)
    const objListeners = countListeners(state.obj)
    const Component = ({ show }: { show: boolean }) => {
      const tracked = useSnapshot(state)
      return (
        <div>
          {show && tracked.count} {String('extra' in tracked)}{' '}
          {String(!!tracked.obj)}
        </div>
      )
    }
    const { rerender, unmount } = render(<Component show />)
    // count, obj and the presence of extra on the root, and obj as a whole
    expect(rootListeners()).toBe(3)
    expect(objListeners()).toBe(1)
    rerender(<Component show={false} />)
    // The reads are kept until the snapshot changes.
    act(() => {
      state.obj.x = 1
    })
    expect(rootListeners()).toBe(2)
    expect(objListeners()).toBe(1)
    unmount()
    expect(rootListeners()).toBe(0)
    expect(objListeners()).toBe(0)
  })

  it('should share a subscription between the components that read a key', () => {
    const state = proxy({ count: 0, other: 0 })
    const listeners = countListeners(state)
    const Reader = () => {
      const tracked = useSnapshot(state)
      return (
        <div>
          {tracked.count} {String('extra' in tracked)}
        </div>
      )
    }
    const { container, rerender, unmount } = render(
      <>
        <Reader key="a" />
        <Reader key="b" />
      </>,
    )
    // count, and the presence of extra
    expect(listeners()).toBe(2)
    rerender(
      <>
        <Reader key="b" />
      </>,
    )
    expect(listeners()).toBe(2)
    act(() => {
      state.count = 1
    })
    expect(container).toHaveTextContent('1 false')
    act(() => {
      Object.assign(state, { extra: 0 })
    })
    expect(container).toHaveTextContent('1 true')
    unmount()
    expect(listeners()).toBe(0)
  })

  it('should re-render the other components that read a key when React throws for one of them, and throw from batch', async () => {
    const env = globalThis as {
      IS_REACT_ACT_ENVIRONMENT?: boolean | undefined
    }
    const prev = env.IS_REACT_ACT_ENVIRONMENT
    env.IS_REACT_ACT_ENVIRONMENT = false
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      const state = proxy({ count: 0 })
      const errors: unknown[] = []
      const Reader = () => <div>{useSnapshot(state).count},</div>
      // More updates in a row than React allows, so it throws for the first
      // component that is notified after the last allowed one.
      const Writer = () => {
        const tracked = useSnapshot(state)
        useLayoutEffect(() => {
          if (state.count > 0 && state.count < 80) {
            try {
              batch(() => {
                ++state.count
              })
            } catch (error) {
              errors.push(error)
            }
          }
        })
        return <div>{tracked.count}</div>
      }
      flushSync(() =>
        root.render(
          <>
            <Reader />
            <Writer />
          </>,
        ),
      )
      state.count = 1
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(container).toHaveTextContent('80,80')
      expect(errors).toEqual([expect.any(AggregateError)])
    } finally {
      root.unmount()
      env.IS_REACT_ACT_ENVIRONMENT = prev
    }
  })

  it('should keep a notification that a batch holds when a commit in the batch reads more keys', () => {
    const env = globalThis as {
      IS_REACT_ACT_ENVIRONMENT?: boolean | undefined
    }
    const prev = env.IS_REACT_ACT_ENVIRONMENT
    env.IS_REACT_ACT_ENVIRONMENT = false
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      const state = proxy({ a: 0, b: 0 })
      const Writer = () => {
        useLayoutEffect(() => {
          state.a = 1
        }, [])
        return null
      }
      const Reader = ({ extra }: { extra: boolean }) => {
        const tracked = useSnapshot(state)
        return (
          <>
            <div>{tracked.a}</div>
            {extra && <div>{tracked.b}</div>}
            {extra && <Writer />}
          </>
        )
      }
      flushSync(() => root.render(<Reader extra={false} />))
      // The write to a is held by the batch while the commit subscribes b.
      batch(() => {
        flushSync(() => root.render(<Reader extra />))
      })
      flushSync(() => {})
      expect(container).toHaveTextContent('10')
    } finally {
      root.unmount()
      env.IS_REACT_ACT_ENVIRONMENT = prev
    }
  })

  it('should keep a memoized child current when it bails out', () => {
    const state = proxy({ a: { x: 0 }, b: 0 })
    const childRender = vi.fn()
    const Child = memo(function ChildComponent({ a }: { a: { x: number } }) {
      childRender()
      return <div>x: {a.x}</div>
    })
    const Parent = () => {
      const tracked = useSnapshot(state)
      return (
        <>
          <div>b: {tracked.b}</div>
          <Child a={tracked.a} />
        </>
      )
    }
    render(<Parent />)
    act(() => {
      state.b = 1
    })
    expect(childRender).toHaveBeenCalledTimes(1)

    act(() => {
      state.a.x = 1
    })
    expect(screen.getByText('x: 1')).toBeInTheDocument()
  })

  it.skipIf(typeof Activity === 'undefined')(
    'should show writes made while hidden in the first visible commit',
    () => {
      const state = proxy({ count: 0 })
      const painted = vi.fn()
      const Reader = () => {
        const tracked = useSnapshot(state)
        useEffect(() => {
          painted(tracked.count)
        })
        return <div>count: {tracked.count}</div>
      }
      const App = () => {
        const [visible, setVisible] = useState(true)
        return (
          <>
            <button onClick={() => setVisible((v) => !v)}>toggle</button>
            <Activity mode={visible ? 'visible' : 'hidden'}>
              <Reader />
            </Activity>
          </>
        )
      }
      render(<App />)
      fireEvent.click(screen.getByText('toggle'))
      act(() => {
        state.count = 1
      })
      painted.mockClear()
      fireEvent.click(screen.getByText('toggle'))
      expect(screen.getByText('count: 1')).toBeInTheDocument()
      expect(painted).toHaveBeenLastCalledWith(1)
    },
  )

  it.skipIf(typeof Activity === 'undefined')(
    'should keep its subscriptions through Strict Mode, Suspense and Activity, and remove them on unmount',
    async () => {
      const state = proxy({ count: 0, promise: null as Promise<void> | null })
      const listeners = countListeners(state)
      const Reader = () => {
        const tracked = useSnapshot(state)
        if (tracked.promise) {
          throw tracked.promise
        }
        return <div>count: {tracked.count}</div>
      }
      const App = () => {
        const [visible, setVisible] = useState(true)
        return (
          <>
            <button onClick={() => setVisible((v) => !v)}>toggle</button>
            <Activity mode={visible ? 'visible' : 'hidden'}>
              <Suspense fallback="loading">
                <Reader />
              </Suspense>
            </Activity>
          </>
        )
      }
      const { unmount } = render(
        <StrictMode>
          <App />
        </StrictMode>,
      )
      // count and promise
      expect(listeners()).toBe(2)
      for (let i = 1; i <= 3; i++) {
        fireEvent.click(screen.getByText('toggle'))
        expect(listeners()).toBe(0)
        act(() => {
          state.count = i
        })
        fireEvent.click(screen.getByText('toggle'))
        expect(screen.getByText(`count: ${i}`)).toBeInTheDocument()
        expect(listeners()).toBe(2)
      }
      let resolve!: () => void
      await act(async () => {
        state.promise = new Promise<void>((r) => (resolve = r))
      })
      expect(screen.getByText('loading')).toBeInTheDocument()
      await act(async () => {
        resolve()
        state.promise = null
        state.count = 10
      })
      expect(screen.getByText('count: 10')).toBeInTheDocument()
      expect(listeners()).toBe(2)
      unmount()
      expect(listeners()).toBe(0)
    },
  )
})
