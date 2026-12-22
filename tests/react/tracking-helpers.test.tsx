import { useEffect } from 'react'
import { act, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { proxy, snapshot } from 'valtio'
import { trackWhole, useSnapshot } from 'valtio/react'

describe('trackWhole', () => {
  const setup = (track: boolean) => {
    const state = proxy({ obj: { a: 0, b: 0 } })
    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      if (track) {
        trackWhole(tracked.obj)
      }
      renderFn(tracked.obj.a)
      return null
    }
    render(<Component />)
    return { state, renderFn }
  }

  it('should not re-render for an unread property without it', () => {
    const { state, renderFn } = setup(false)
    act(() => {
      state.obj.b += 1
    })
    expect(renderFn).toBeCalledTimes(1)
  })

  it('should re-render for any change under the object', () => {
    const { state, renderFn } = setup(true)
    act(() => {
      state.obj.b += 1
    })
    expect(renderFn).toBeCalledTimes(2)
  })

  it('should re-render for any change under the snapshot that useSnapshot returns', () => {
    const state = proxy({ obj: { count: 0 } })
    const renderFn = vi.fn()
    const Component = () => {
      trackWhole(useSnapshot(state))
      renderFn()
      return null
    }
    render(<Component />)
    act(() => {
      state.obj.count += 1
    })
    expect(renderFn).toBeCalledTimes(2)
  })

  it('should run an effect that reads nothing under the object for any change under it', () => {
    const run = (track: boolean) => {
      const state = proxy({ items: [{ name: 'Apple' }, { name: 'Banana' }] })
      const effectFn = vi.fn()
      const Component = () => {
        const tracked = useSnapshot(state)
        const items = track ? trackWhole(tracked.items) : tracked.items
        useEffect(() => {
          effectFn(snapshot(state).items)
        }, [items])
        return <div>{items[0]!.name}</div>
      }
      render(<Component />)
      act(() => {
        state.items[1]!.name = 'Cherry'
      })
      return effectFn.mock.calls.length
    }
    expect(run(false)).toBe(1)
    expect(run(true)).toBe(2)
  })

  it('should not track the object that its argument inherits from', () => {
    const state = proxy({ obj: { a: 0, b: 0 } })
    const renderFn = vi.fn()
    const Component = () => {
      const tracked = useSnapshot(state)
      const heir = Object.create(tracked.obj) as typeof tracked.obj
      renderFn(trackWhole(heir).a)
      return null
    }
    render(<Component />)
    act(() => {
      state.obj.b += 1
    })
    expect(renderFn).toBeCalledTimes(1)
  })

  it('should return what it is given', () => {
    const state = proxy({ obj: { a: 0 } })
    let tracked!: { obj: { a: number } }
    const Component = () => {
      tracked = useSnapshot(state)
      return null
    }
    render(<Component />)
    expect(trackWhole(tracked.obj)).toBe(tracked.obj)
    const snap = snapshot(state)
    expect(trackWhole(snap)).toBe(snap)
    expect(trackWhole(1)).toBe(1)
    expect(trackWhole(null)).toBe(null)
    expect(trackWhole(undefined)).toBe(undefined)
  })
})
