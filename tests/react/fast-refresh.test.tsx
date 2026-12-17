// @ts-expect-error react-refresh has no type declarations
import RefreshRuntime from 'react-refresh/runtime'
import { expect, it } from 'vitest'
import { proxy, useSnapshot } from 'valtio'

// React DOM finds the runtime when it loads, so it is imported in the test.
RefreshRuntime.injectIntoGlobalHook(window)

it('should keep re-rendering after Fast Refresh updates the component', async () => {
  const { act, render, screen } = await import('@testing-library/react')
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
