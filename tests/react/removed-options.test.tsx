import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { proxy, useSnapshot } from 'valtio'

describe('removed options', () => {
  it('should throw when useSnapshot receives an options argument', () => {
    const state = proxy({ count: 0 })
    expect(() => (useSnapshot as any)(state, { sync: true })).toThrow(
      'useSnapshot() no longer accepts an options argument. Updates are synchronous.',
    )
  })

  it('should accept an explicit undefined', () => {
    const state = proxy({ count: 0 })
    const Component = () => {
      const tracked = (useSnapshot as any)(state, undefined)
      return <div>count: {tracked.count}</div>
    }
    render(<Component />)
    expect(screen.getByText('count: 0')).toBeInTheDocument()
  })
})
