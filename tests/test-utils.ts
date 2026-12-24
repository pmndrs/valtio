import { useEffect, useRef } from 'react'
import { proxy } from 'valtio'
import type { Unstable_GlobalState as GlobalState } from 'valtio'

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

export function useCommitCount(initialCount = 0): number {
  const commitCountRef = useRef(initialCount)
  useEffect(() => {
    commitCountRef.current += 1
  })
  // eslint-disable-next-line react-hooks/refs
  return commitCountRef.current
}

// The global state, which an enhancer gets as its second argument.
export function getGlobalState(): GlobalState {
  let globalState: GlobalState | undefined
  proxy(
    {},
    {
      unstable_enhancers: [
        (blocks, state) => {
          globalState = state
          return blocks
        },
      ],
    },
  )
  return globalState!
}
