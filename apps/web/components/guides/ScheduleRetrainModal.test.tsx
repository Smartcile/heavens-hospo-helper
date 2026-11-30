import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { ScheduleRetrainModal } from './ScheduleRetrainModal'

const preview = (over: Record<string, unknown> = {}) => ({
  guideId: 'g1',
  guideTitle: 'COFFEE MENU',
  guideStatus: 'PUBLISHED',
  isTracked: true,
  changeAt: '2026-11-01T00:00:00.000Z',
  applicable: 9,
  willAsk: 4,
  alreadyCompleted: 3,
  alreadyRequested: 2,
  canSchedule: true,
  blockedReason: null,
  ...over,
})

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function props(over: Record<string, unknown> = {}) {
  return {
    guideTitle: 'COFFEE MENU',
    endpoint: '/api/admin/guides/g1/retrain',
    initialSummary: 'STEP 2 CONTENT CHANGED',
    onClose: vi.fn(),
    onScheduled: vi.fn(),
    ...over,
  }
}

describe('ScheduleRetrainModal', () => {
  it('shows the applicable counts and the date of the change', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => preview() })
    render(<ScheduleRetrainModal {...props()} />)

    await waitFor(() => expect(screen.getByText('WILL BE ASKED')).toBeTruthy())
    expect(screen.getByText('4')).toBeTruthy()
    expect(screen.getByText('3')).toBeTruthy()
    expect(screen.getByText('2')).toBeTruthy()
    expect(screen.getByText(/CHANGE DATED 1 NOV 2026/)).toBeTruthy()
  })

  it('NOT NOW closes without writing anything', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => preview() })
    const onClose = vi.fn()
    const onScheduled = vi.fn()
    render(<ScheduleRetrainModal {...props({ onClose, onScheduled })} />)
    await waitFor(() => expect(screen.getByText('WILL BE ASKED')).toBeTruthy())

    fireEvent.click(screen.getByText('NOT NOW'))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onScheduled).not.toHaveBeenCalled()
    // Only the preview GET — no POST.
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('SCHEDULE RETRAINING posts the edited summary and reports the result', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => preview() })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ scheduled: 4, noticeId: 'n1', message: null }),
      })
    const onScheduled = vi.fn()
    render(<ScheduleRetrainModal {...props({ onScheduled })} />)
    await waitFor(() => expect(screen.getByText('WILL BE ASKED')).toBeTruthy())

    const summary = screen.getByPlaceholderText(/NEW GLASS-RINSE STEP/)
    fireEvent.change(summary, { target: { value: 'NEW RINSE STEP' } })

    fireEvent.click(screen.getByRole('button', { name: 'SCHEDULE RETRAINING' }))
    await waitFor(() => expect(onScheduled).toHaveBeenCalledTimes(1))

    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(url).toBe('/api/admin/guides/g1/retrain')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual({ summary: 'NEW RINSE STEP' })
    expect(screen.getByText(/RETRAINING SCHEDULED FOR 4 PEOPLE/)).toBeTruthy()
  })

  it('disables scheduling and shows the reason when the guide cannot be scheduled', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => preview({ canSchedule: false, blockedReason: 'PUBLISH THE GUIDE BEFORE SCHEDULING RETRAINING' }),
    })
    render(<ScheduleRetrainModal {...props()} />)

    await waitFor(() => expect(screen.getByText(/PUBLISH THE GUIDE/)).toBeTruthy())
    const button = screen.getByRole('button', { name: 'SCHEDULE RETRAINING' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
  })

  it('warns when everyone is already current', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => preview({ willAsk: 0 }) })
    render(<ScheduleRetrainModal {...props()} />)
    await waitFor(() => expect(screen.getByText(/NOBODY NEEDS ASKING/)).toBeTruthy())
  })

  it('blocks scheduling for someone without the assign grant', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => preview({ canAssign: false }) })
    render(<ScheduleRetrainModal {...props()} />)

    await waitFor(() => expect(screen.getByText(/CANNOT SCHEDULE RETRAINING/)).toBeTruthy())
    const button = screen.getByRole('button', { name: 'SCHEDULE RETRAINING' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
  })

  it('surfaces a scheduling failure inline', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => preview() })
      .mockResolvedValueOnce({
        ok: false,
        json: async () => ({ error: 'THIS GUIDE CHANGED WHILE SCHEDULING — TRY AGAIN' }),
      })
    render(<ScheduleRetrainModal {...props()} />)
    await waitFor(() => expect(screen.getByText('WILL BE ASKED')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'SCHEDULE RETRAINING' }))
    await waitFor(() => expect(screen.getByText(/TRY AGAIN/)).toBeTruthy())
  })
})
