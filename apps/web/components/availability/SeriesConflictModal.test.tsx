import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { SeriesConflictModal, type SeriesConflictState } from '@/components/availability/SeriesConflictModal'

const conflict: SeriesConflictState = {
  needs: 'BOTH',
  conflicts: [
    { seriesId: 'b', dates: ['2026-01-08', '2026-01-15'], startDate: '2026-01-01', endDate: '2026-03-19', count: 2 },
  ],
  takeoverDates: ['2026-01-22'],
  locked: ['2026-01-29'],
}

afterEach(() => { vi.restoreAllMocks() })

describe('SeriesConflictModal', () => {
  it('names the conflicting series, the standalone days and the locked days', () => {
    render(
      <SeriesConflictModal
        isOpen
        state={conflict}
        canMerge
        canUnlock
        onAction={vi.fn()}
        onAdjust={vi.fn()}
      />,
    )

    expect(screen.getByText('OVERLAPPING SERIES + LOCKED DAYS')).toBeDefined()
    expect(screen.getByText('2 THURSDAYS, 01-01-2026 → 19-03-2026')).toBeDefined()
    expect(screen.getByText(/SHARED DAYS: THU 08-01-2026, THU 15-01-2026/)).toBeDefined()
    expect(screen.getByText('1 STANDALONE DAY IN RANGE')).toBeDefined()
    expect(screen.getByText('THU 22-01-2026')).toBeDefined()
    expect(screen.getByText('1 LOCKED DAY IN THIS EDIT')).toBeDefined()
    expect(screen.getByText('THU 29-01-2026')).toBeDefined()
  })

  it('offers MERGE, TAKE OVER and UNLOCK & CONTINUE to a manager', () => {
    const onAction = vi.fn()
    render(
      <SeriesConflictModal
        isOpen
        state={conflict}
        canMerge
        canUnlock
        onAction={onAction}
        onAdjust={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByText('MERGE + UNLOCK 1 DAY'))
    expect(onAction).toHaveBeenLastCalledWith('MERGE')
    fireEvent.click(screen.getByText('TAKE OVER + UNLOCK 1 DAY'))
    expect(onAction).toHaveBeenLastCalledWith('TAKE_OVER')
    fireEvent.click(screen.getByText('UNLOCK 1 DAY & CONTINUE'))
    expect(onAction).toHaveBeenLastCalledWith('UNLOCK')
  })

  it('gives a worker TAKE OVER / CANCEL only (no MERGE, no unlock)', () => {
    const onAction = vi.fn()
    render(
      <SeriesConflictModal
        isOpen
        state={{ ...conflict, needs: 'OVERLAP', locked: [] }}
        canMerge={false}
        canUnlock={false}
        onAction={onAction}
        onAdjust={vi.fn()}
      />,
    )

    expect(screen.queryByText(/MERGE/)).toBeNull()
    expect(screen.queryByText(/UNLOCK/)).toBeNull()
    fireEvent.click(screen.getByText('TAKE OVER'))
    expect(onAction).toHaveBeenCalledWith('TAKE_OVER')
  })

  it('sends a request on a locked-only worker edit and hides the unlock', () => {
    const onAction = vi.fn()
    render(
      <SeriesConflictModal
        isOpen
        state={{ ...conflict, needs: 'LOCKED', conflicts: [], takeoverDates: [] }}
        canMerge={false}
        canUnlock={false}
        onAction={onAction}
        onAdjust={vi.fn()}
      />,
    )

    expect(screen.getByText('SEND REQUEST')).toBeDefined()
    expect(screen.queryByRole('button', { name: /UNLOCK/ })).toBeNull()
    fireEvent.click(screen.getByText('SEND REQUEST'))
    expect(onAction).toHaveBeenCalledWith('TAKE_OVER')
  })

  it('works with no state (closed) and ADJUST closes', () => {
    const onAdjust = vi.fn()
    const { rerender } = render(
      <SeriesConflictModal isOpen={false} state={null} canMerge={false} canUnlock={false} onAction={vi.fn()} onAdjust={onAdjust} />,
    )
    expect(screen.queryByText('OVERLAPPING SERIES')).toBeNull()
    rerender(
      <SeriesConflictModal
        isOpen
        state={{ ...conflict, needs: 'OVERLAP', locked: [] }}
        canMerge
        canUnlock
        onAction={vi.fn()}
        onAdjust={onAdjust}
      />,
    )
    fireEvent.click(screen.getByText('ADJUST'))
    expect(onAdjust).toHaveBeenCalled()
  })
})
