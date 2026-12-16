import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { WorkerPermissionChecklist } from './WorkerPermissionChecklist'

function Harness({ initial = [] as string[], onChange }: { initial?: string[]; onChange?: (keys: string[]) => void }) {
  const [keys, setKeys] = useState(initial)
  return (
    <WorkerPermissionChecklist
      selected={keys}
      onChange={(next) => {
        setKeys(next)
        onChange?.(next)
      }}
    />
  )
}

describe('WorkerPermissionChecklist', () => {
  it('ticking an action implies its area view; unticking view clears the whole area', () => {
    const changes: string[][] = []
    render(<Harness onChange={(keys) => changes.push(keys)} />)

    fireEvent.click(screen.getByLabelText('KITCHEN UPDATE KITCHEN LINE STATUS'))
    expect(changes[changes.length - 1]).toEqual(['worker.kitchen.view', 'worker.kitchen.status'])

    fireEvent.click(screen.getByLabelText('KITCHEN VIEW THE KITCHEN PASS'))
    expect(changes[changes.length - 1]).toEqual([])
  })
})
