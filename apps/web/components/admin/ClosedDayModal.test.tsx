import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ClosedDayModal } from '@/components/admin/ClosedDayModal'

const IMPACT = {
  date: '2026-12-25',
  tasksDue: 2,
  shifts: 3,
  publishedShifts: 2,
  openShifts: 1,
  budgetDay: { exists: true, revenue: 2500, pinnedAmount: null, year: 2026, month: 12 },
}

function mockPreview(ok = true) {
  vi.spyOn(global, 'fetch').mockImplementation(async () => ({
    ok,
    status: ok ? 200 : 500,
    json: async () => (ok ? { closure: null, impact: IMPACT } : {}),
  } as Response))
}

beforeEach(() => {
  vi.clearAllMocks()
  mockPreview()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ClosedDayModal', () => {
  it('closes a day with all areas checked by default and lands the impact preview', async () => {
    const onConfirm = vi.fn()
    render(
      <ClosedDayModal
        isOpen
        mode="CLOSE"
        venueId="v1"
        date="2026-12-25"
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )
    for (const label of ['TASKS', 'CALENDAR', 'ROSTER', 'BUDGET']) {
      const box = screen.getByLabelText(`AFFECT ${label}`) as HTMLInputElement
      expect(box.checked).toBe(true)
      expect(box.disabled).toBe(false)
    }
    expect(await screen.findByText('2 TASKS DUE ON THIS DAY WILL NOT BE REQUIRED.')).toBeInTheDocument()
    expect(screen.getByText(/3 SHIFTS ROSTERED \(2 PUBLISHED\)/)).toBeInTheDocument()
    expect(screen.getByText(/BUDGET DAY IS SET UP WITH \$2,500 REVENUE/)).toBeInTheDocument()
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/admin/closed-days/preview?venueId=v1&date=2026-12-25',
    )
    // Consequence copy is shown beside each area.
    expect(screen.getByText(/do not count as missed or overdue/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('CLOSED DAY LABEL'), { target: { value: ' christmas ' } })
    fireEvent.click(screen.getByLabelText('AFFECT ROSTER'))
    expect((screen.getByLabelText('AFFECT ROSTER') as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'CLOSE DAY' }))

    expect(onConfirm).toHaveBeenCalledWith({
      label: 'CHRISTMAS',
      areas: { tasks: true, calendar: true, roster: false, budget: true },
    })
  })

  it('locks BUDGET checked when opened from the budget grid', () => {
    render(
      <ClosedDayModal
        isOpen
        mode="CLOSE"
        venueId="v1"
        date="2026-12-25"
        initialAreas={{ tasks: true, calendar: true, roster: true, budget: false }}
        lockBudget
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    )
    const budget = screen.getByLabelText('AFFECT BUDGET') as HTMLInputElement
    expect(budget.checked).toBe(true)
    expect(budget.disabled).toBe(true)
    expect(screen.getByText('(LOCKED FOR BUDGET)')).toBeInTheDocument()
  })

  it('edits the areas and label of an existing closure', async () => {
    const onConfirm = vi.fn()
    render(
      <ClosedDayModal
        isOpen
        mode="EDIT"
        venueId="v1"
        date="2026-12-25"
        initialLabel="STOCKTAKE"
        initialAreas={{ tasks: true, calendar: true, roster: false, budget: true }}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )
    expect((screen.getByLabelText('CLOSED DAY LABEL') as HTMLInputElement).value).toBe('STOCKTAKE')
    expect((screen.getByLabelText('AFFECT ROSTER') as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByLabelText('AFFECT TASKS'))
    fireEvent.click(screen.getByRole('button', { name: 'SAVE CHANGES' }))
    expect(onConfirm).toHaveBeenCalledWith({
      label: 'STOCKTAKE',
      areas: { tasks: false, calendar: true, roster: false, budget: true },
    })
  })

  it('shows the reversal preview and keeps everything checked read-only on REOPEN', async () => {
    const onConfirm = vi.fn()
    const onClose = vi.fn()
    render(
      <ClosedDayModal
        isOpen
        mode="REOPEN"
        venueId="v1"
        date="2026-12-25"
        initialLabel="CHRISTMAS"
        initialAreas={{ tasks: true, calendar: true, roster: false, budget: true }}
        onClose={onClose}
        onConfirm={onConfirm}
      />,
    )
    expect(screen.getByText(/SHIFTS AND TASK COMPLETIONS ARE KEPT/)).toBeInTheDocument()
    expect(screen.getByText(/BUDGET AMOUNTS ARE NOT RESTORED AUTOMATICALLY/)).toBeInTheDocument()
    expect(screen.queryByLabelText('CLOSED DAY LABEL')).toBeNull()
    const roster = screen.getByLabelText('AFFECT ROSTER') as HTMLInputElement
    expect(roster.disabled).toBe(true)
    expect(roster.checked).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'REOPEN DAY' }))
    expect(onConfirm).toHaveBeenCalledWith({
      label: 'CHRISTMAS',
      areas: { tasks: true, calendar: true, roster: false, budget: true },
    })
    fireEvent.click(screen.getByRole('button', { name: 'CANCEL' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('shows a preview error but still allows confirming', async () => {
    mockPreview(false)
    const onConfirm = vi.fn()
    render(
      <ClosedDayModal
        isOpen
        mode="CLOSE"
        venueId="v1"
        date="2026-12-25"
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )
    expect(await screen.findByText('COULD NOT LOAD THE IMPACT PREVIEW')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'CLOSE DAY' }))
    await waitFor(() => expect(onConfirm).toHaveBeenCalled())
  })
})
