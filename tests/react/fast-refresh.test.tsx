import { act, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { proxy, useSnapshot } from 'valtio'

// React DOM connects to the runtime only if it is injected before React DOM loads.
const RefreshRuntime = await vi.hoisted(async () => {
  // @ts-expect-error react-refresh has no type declarations
  const { default: runtime } = await import('react-refresh/runtime')
  runtime.injectIntoGlobalHook(window)
  return runtime
})

it('should keep re-rendering after Fast Refresh updates the component', async () => {
  const obj = proxy({ count: 0 })

  const CounterV1 = () => {
    const tracked = useSnapshot(obj)
    return <div>count: {tracked.count}</div>
  }
  RefreshRuntime.register(CounterV1, 'Counter')
  render(<CounterV1 />)
  expect(screen.getByText('count: 0')).toBeInTheDocument()

  const CounterV2 = () => {
    const tracked = useSnapshot(obj)
    return <div>updated count: {tracked.count}</div>
  }
  RefreshRuntime.register(CounterV2, 'Counter')
  await act(async () => {
    RefreshRuntime.performReactRefresh()
  })
  expect(screen.getByText('updated count: 0')).toBeInTheDocument()

  await act(async () => {
    obj.count = 1
  })
  expect(screen.getByText('updated count: 1')).toBeInTheDocument()
})
