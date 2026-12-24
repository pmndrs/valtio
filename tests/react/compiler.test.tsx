import { version } from 'react'
import { act, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { proxy } from 'valtio'

// Compiled code imports react/compiler-runtime, which React 19 added.
describe.skipIf(parseInt(version) < 19)(
  'useSnapshot with React Compiler',
  () => {
    let useSnapshot: typeof import('valtio').useSnapshot

    beforeAll(async () => {
      // vitest.config.mts compiles this module, and fails if the compiler can't.
      ;({ useSnapshot } = await import('compiler:valtio/react' as string))
    })

    it('should be compiled', () => {
      // Compiled code keeps what it memoizes in an array that it names $.
      expect(String(useSnapshot)).toContain('$[0]')
    })

    it('should re-render for a key that it reads, and not for another', () => {
      const state = proxy({ count: 0, other: 0 })
      const renderFn = vi.fn()
      const Component = () => {
        const tracked = useSnapshot(state)
        renderFn()
        return <div>count: {tracked.count}</div>
      }
      render(<Component />)
      act(() => {
        state.other = 1
      })
      expect(renderFn).toHaveBeenCalledTimes(1)

      act(() => {
        state.count = 1
      })
      expect(screen.getByText('count: 1')).toBeInTheDocument()
    })

    it('should read the current value of a key that a later render reads first', () => {
      const state = proxy({ count: 0, other: 0 })
      const Component = ({ showOther }: { showOther: boolean }) => {
        const tracked = useSnapshot(state)
        return (
          <div>
            {showOther ? `other: ${tracked.other}` : `count: ${tracked.count}`}
          </div>
        )
      }
      const { rerender } = render(<Component showOther={false} />)
      act(() => {
        state.other = 1
      })
      rerender(<Component showOther />)
      expect(screen.getByText('other: 1')).toBeInTheDocument()
    })
  },
)
