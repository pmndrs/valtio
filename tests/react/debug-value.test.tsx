import { useDebugValue } from 'react'
import { render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { proxy, trackWhole, useSnapshot } from 'valtio'

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useDebugValue: vi.fn(),
}))

type State = {
  count: number
  user: { name: string; tags: string[] }
  items: { id: number }[]
  self?: State
}

it('[DEV-ONLY] shows the paths that a component read in React DevTools', () => {
  const state = proxy<State>({
    count: 0,
    user: { name: 'Ann', tags: ['a'] },
    items: [{ id: 1 }],
  })
  state.self = state

  const Component = () => {
    const tracked = useSnapshot(state)
    void tracked.count
    void ('missing' in tracked)
    void tracked.user.name
    void Object.keys(tracked.user)
    void trackWhole(tracked.items)
    void tracked.self?.self
    return null
  }

  render(<Component />)
  const [root, format] = vi.mocked(useDebugValue).mock.lastCall as [
    unknown,
    (root: unknown) => (string | symbol)[][],
  ]
  expect(format(root)).toEqual([
    ['count'],
    ['user'],
    ['user', 'name'],
    ['user', 'tags'],
    ['items'],
    ['missing'],
  ])
})
