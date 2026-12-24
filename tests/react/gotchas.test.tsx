import { memo, useEffect, useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { proxy, snapshot, subscribe, useSnapshot } from 'valtio'

// Behavior described in docs/how-tos/some-gotchas.mdx
describe('gotchas: property access decides the re-render scope', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('should re-render only for the leaf that was accessed', async () => {
    const state = proxy({ obj: { count: 0, text: 'hello' } })

    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      renderFn()
      return <div>count: {tracked.obj.count}</div>
    }

    render(<Component />)
    expect(renderFn).toBeCalledTimes(1)

    state.obj.text = 'world'
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(renderFn).toBeCalledTimes(1)

    state.obj.count += 1
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(renderFn).toBeCalledTimes(2)
  })

  it('should re-render for any inner change when only the object is accessed', async () => {
    const state = proxy({ obj: { count: 0, text: 'hello' } })

    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      const obj = tracked.obj
      renderFn()
      return <div>obj: {obj ? 'present' : 'absent'}</div>
    }

    render(<Component />)
    expect(renderFn).toBeCalledTimes(1)

    state.obj.text = 'world'
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(renderFn).toBeCalledTimes(2)

    state.obj.count += 1
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(renderFn).toBeCalledTimes(3)
  })

  it('should not re-render when nothing is read', async () => {
    const state = proxy({ obj: { count: 0, text: 'hello' } })

    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state.obj)
      renderFn()
      return <div>obj: {tracked ? 'present' : 'absent'}</div>
    }

    render(<Component />)
    expect(renderFn).toBeCalledTimes(1)

    // a render that reads nothing subscribes to nothing
    state.obj.text = 'world'
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(renderFn).toBeCalledTimes(1)
  })
})

describe('gotchas: state versus tracked', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('should mutate through the proxy from a callback while rendering from the snapshot', async () => {
    const state = proxy({ count: 0 })

    const Component = () => {
      const tracked = useSnapshot(state)
      return (
        <>
          <div>count: {tracked.count}</div>
          <button onClick={() => ++state.count}>button</button>
        </>
      )
    }

    render(<Component />)
    expect(screen.getByText('count: 0')).toBeInTheDocument()

    fireEvent.click(screen.getByText('button'))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByText('count: 1')).toBeInTheDocument()
  })

  it('should not re-render when the proxy is read directly instead of the snapshot', async () => {
    const state = proxy({ count: 0 })

    const renderFn = vi.fn()
    const Component = () => {
      const { count } = state
      renderFn()
      return <div>count: {count}</div>
    }

    render(<Component />)
    expect(screen.getByText('count: 0')).toBeInTheDocument()

    state.count += 1
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(renderFn).toBeCalledTimes(1)
    expect(screen.getByText('count: 0')).toBeInTheDocument()
  })

  it('should refuse writes to the tracked object, which other components share', () => {
    const state = proxy<{ user: { name?: string; age?: number } }>({
      user: { name: 'Ann' },
    })
    let tracked!: typeof state
    const Component = () => {
      tracked = useSnapshot(state) as typeof state
      return <div>name: {tracked.user.name}</div>
    }
    render(<Component />)

    expect(() => {
      tracked.user.age = 30
    }).toThrow(TypeError)
    expect(() => {
      delete tracked.user.name
    }).toThrow(TypeError)
    expect(snapshot(state)).toEqual({ user: { name: 'Ann' } })
  })

  it('should render a style object read from the snapshot', () => {
    const state = proxy({ style: { color: 'red' } })
    const Component = () => <div style={useSnapshot(state).style}>styled</div>
    render(<Component />)
    expect(screen.getByText('styled')).toHaveStyle({ color: 'rgb(255, 0, 0)' })
  })
})

describe('gotchas: synchronous updates', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('should update a controlled input within the same tick', () => {
    const state = proxy({ text: 'hello' })

    const Input = () => {
      const tracked = useSnapshot(state)
      return (
        <input
          aria-label="text"
          value={tracked.text}
          onChange={(e) => {
            state.text = e.target.value
          }}
        />
      )
    }

    render(<Input />)
    const input = screen.getByLabelText('text') as HTMLInputElement

    fireEvent.change(input, { target: { value: 'hello world' } })
    expect(input.value).toBe('hello world')
  })

  it('should render once for writes in the same tick', async () => {
    const state = proxy({ count: 0 })

    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      renderFn()
      return <div>count: {tracked.count}</div>
    }

    render(<Component />)
    expect(renderFn).toBeCalledTimes(1)

    state.count += 1
    state.count += 1

    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(renderFn).toBeCalledTimes(2)
    expect(screen.getByText('count: 2')).toBeInTheDocument()
  })
})

// The v1 caveat about React.memo and object props no longer applies in v2.
describe('gotchas: React.memo with object props', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('should update a memoized child that receives a snapshot object', async () => {
    const state = proxy({ obj: { title: 'a', description: 'b' } })

    const Child = memo(function ChildComponent({
      obj,
    }: {
      obj: { title: string }
    }) {
      return <div>title: {obj.title}</div>
    })

    const Parent = () => {
      const tracked = useSnapshot(state)
      return <Child obj={tracked.obj} />
    }

    render(<Parent />)
    expect(screen.getByText('title: a')).toBeInTheDocument()

    state.obj.title = 'c'
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByText('title: c')).toBeInTheDocument()
  })

  it('should retain reads when a memoized child receives the root snapshot', async () => {
    const state = proxy({ obj: { title: 'a' } })
    const childRender = vi.fn()

    const Child = memo(function ChildComponent({
      tracked,
    }: {
      tracked: { readonly obj: { readonly title: string } }
    }) {
      childRender()
      return <div>title: {tracked.obj.title}</div>
    })

    const Parent = () => {
      const [, rerender] = useState(0)
      const tracked = useSnapshot(state)
      return (
        <>
          <button onClick={() => rerender((value) => value + 1)}>
            rerender
          </button>
          <Child tracked={tracked} />
        </>
      )
    }

    render(<Parent />)
    fireEvent.click(screen.getByText('rerender'))
    expect(childRender).toHaveBeenCalledTimes(1)

    state.obj.title = 'b'
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByText('title: b')).toBeInTheDocument()
    expect(childRender).toHaveBeenCalledTimes(2)
  })

  it('should subscribe to keys read by an independently rendered child', async () => {
    const state = proxy({ first: 'a', second: 'b' })
    const parentRender = vi.fn()

    const Child = ({ tracked }: { tracked: typeof state }) => {
      const [key, setKey] = useState<'first' | 'second'>('first')
      return (
        <>
          <button onClick={() => setKey('second')}>switch</button>
          <div>value: {tracked[key]}</div>
        </>
      )
    }

    const Parent = () => {
      parentRender()
      const tracked = useSnapshot(state)
      return <Child tracked={tracked} />
    }

    render(<Parent />)
    fireEvent.click(screen.getByText('switch'))
    expect(screen.getByText('value: b')).toBeInTheDocument()
    expect(parentRender).toHaveBeenCalledTimes(1)

    // The write notifies synchronously, so make it inside act. On React 18,
    // a store update outside act renders once more in tests.
    await act(async () => {
      state.second = 'c'
    })
    expect(screen.getByText('value: c')).toBeInTheDocument()
    expect(parentRender).toHaveBeenCalledTimes(2)
  })

  it('should subscribe to proxies read by an independently rendered child', async () => {
    const state = proxy({
      first: { value: 'a' },
      second: { value: 'b' },
    })

    const Child = ({ tracked }: { tracked: typeof state }) => {
      const [key, setKey] = useState<'first' | 'second'>('first')
      return (
        <>
          <button onClick={() => setKey('second')}>switch</button>
          <div>value: {tracked[key].value}</div>
        </>
      )
    }

    const Parent = () => {
      const tracked = useSnapshot(state)
      return <Child tracked={tracked} />
    }

    render(<Parent />)
    fireEvent.click(screen.getByText('switch'))
    expect(screen.getByText('value: b')).toBeInTheDocument()

    state.second.value = 'c'
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByText('value: c')).toBeInTheDocument()
  })

  it('should update a memoized child that subscribes to the proxy it was passed', async () => {
    const state = proxy({
      objects: [
        { id: 1, label: 'foo' },
        { id: 2, label: 'bar' },
      ],
    })

    const renderFns = [vi.fn(), vi.fn()]

    const Item = memo(function ItemComponent({
      objectProxy,
      index,
    }: {
      objectProxy: { label: string }
      index: number
    }) {
      const tracked = useSnapshot(objectProxy)
      renderFns[index]!()
      return <div>label: {tracked.label}</div>
    })

    const List = () => {
      const tracked = useSnapshot(state)
      return (
        <>
          {Array.from({ length: tracked.objects.length }, (_, index) => (
            <Item
              key={state.objects[index]!.id}
              index={index}
              objectProxy={state.objects[index]!}
            />
          ))}
        </>
      )
    }

    render(<List />)
    expect(renderFns[0]).toBeCalledTimes(1)
    expect(renderFns[1]).toBeCalledTimes(1)

    state.objects[0]!.label = 'baz'
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(screen.getByText('label: baz')).toBeInTheDocument()
    expect(renderFns[0]).toBeCalledTimes(2)
    expect(renderFns[1]).toBeCalledTimes(1)
  })
})

// docs/how-tos/how-to-avoid-rerenders-manually.mdx
describe('gotchas: opting out of useSnapshot', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('should allow subscribing and setting local state conditionally', async () => {
    const state = proxy({ count: 0 })

    const Component = () => {
      const [count, setCount] = useState(state.count)
      useEffect(() => {
        const callback = () => {
          if (state.count % 2 === 0) {
            setCount(state.count)
          }
        }
        const unsubscribe = subscribe(state, callback)
        callback()
        return unsubscribe
      }, [])
      return <div>count: {count}</div>
    }

    render(<Component />)
    expect(screen.getByText('count: 0')).toBeInTheDocument()

    state.count = 1
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByText('count: 0')).toBeInTheDocument()

    state.count = 2
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByText('count: 2')).toBeInTheDocument()
  })
})
