import { act, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { proxy, useSnapshot } from 'valtio'
import type { Unstable_Enhancer as Enhancer } from 'valtio'

// A defineProperty trap that notifies the key and the own keys. It doesn't
// link children, which this test doesn't need.
const definer: Enhancer = (blocks, globalState) => ({
  ...blocks,
  handler: {
    ...blocks.handler,
    defineProperty(target, key, desc) {
      const prev = Reflect.getOwnPropertyDescriptor(target, key)
      const result = Reflect.defineProperty(target, key, desc)
      if (result) {
        const proxyState = globalState.targetStates.get(target)!
        const { buildingBlocks } = proxyState
        buildingBlocks.notifyUpdate(
          buildingBlocks,
          proxyState,
          [key, globalState.ownKeysKey],
          [{ key, prev, next: Reflect.getOwnPropertyDescriptor(target, key) }],
        )
      }
      return result
    },
  },
})

describe('useSnapshot with enhancers', () => {
  it('should render Object.keys again after a change of enumerability alone, both ways', () => {
    const state = proxy({ a: 1, b: 2 }, { unstable_enhancers: [definer] })
    const Component = () => {
      const snap = useSnapshot(state)
      return <div>keys: {Object.keys(snap).join()}</div>
    }
    render(<Component />)
    expect(screen.getByText('keys: a,b')).toBeInTheDocument()
    act(() => {
      Object.defineProperty(state, 'b', { enumerable: false })
    })
    expect(screen.getByText('keys: a')).toBeInTheDocument()
    act(() => {
      Object.defineProperty(state, 'b', { enumerable: true })
    })
    expect(screen.getByText('keys: a,b')).toBeInTheDocument()
  })
})
