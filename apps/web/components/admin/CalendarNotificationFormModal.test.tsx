import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CalendarNotificationFormModal } from './CalendarNotificationFormModal'

const PICKERS: Record<string, unknown> = {
  '/api/admin/departments': [{ id: 'd1', name: 'BAR', venueId: 'v1' }],
  '/api/admin/sections': [{ id: 's1', name: 'FRONT', venueId: 'v1' }],
  '/api/admin/positions': [{ id: 'p1', name: 'BARISTA', venueId: 'v1' }],
  '/api/admin/staff': [
    { id: 'admin', firstName: 'ADA', lastName: 'ADMIN', venueId: 'v1', accessTier: 'ADMIN' },
    { id: 'mgr', firstName: 'MIA', lastName: 'MANAGER', venueId: 'v1', accessTier: 'MANAGER' },
    { id: 'floor', firstName: 'FLO', lastName: 'FLOOR', venueId: 'v1', accessTier: 'STAFF' },
  ],
}

function mockFetch(saveOk = true) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url.includes('/api/admin/calendar-notifications')) {
      return { ok: saveOk, status: saveOk ? 201 : 400, json: async () => saveOk ? { id: 'cal-1' } : { error: 'SAVE FAILED' } } as Response
    }
    const key = Object.keys(PICKERS).find((k) => url.includes(k))
    return { ok: true, status: 200, json: async () => (key ? PICKERS[key] : []) } as Response
  })
}

afterEach(() => { vi.restoreAllMocks() })

describe('CalendarNotificationFormModal', () => {
  it('posts a one-off notification payload', async () => {
    const fetchSpy = mockFetch()
    const onSaved = vi.fn()
    render(
      <CalendarNotificationFormModal
        venueId="v1"
        role="ADMIN"
        defaultDate="2026-11-12"
        onClose={() => {}}
        onSaved={onSaved}
      />,
    )

    fireEvent.change(screen.getByPlaceholderText('BAR ROAD CLOSURE'), { target: { value: 'ROAD CLOSURE' } })
    fireEvent.change(screen.getByPlaceholderText('What staff need to know...'), { target: { value: 'USE THE SIDE ENTRANCE' } })
    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    const call = fetchSpy.mock.calls.find(([url]) => String(url).includes('/api/admin/calendar-notifications'))
    expect(call).toBeTruthy()
    const init = call![1] as RequestInit
    expect(init.method).toBe('POST')
    const payload = JSON.parse(String(init.body))
    expect(payload).toMatchObject({
      venueId: 'v1',
      kind: 'ACCESS_CLOSURE',
      title: 'ROAD CLOSURE',
      body: 'USE THE SIDE ENTRANCE',
      date: '2026-11-12',
      visibility: 'EVERYONE',
      recurrenceRule: null,
    })
  })

  it('serialises a weekly repeat from the builder', async () => {
    const fetchSpy = mockFetch()
    render(
      <CalendarNotificationFormModal
        venueId="v1"
        role="ADMIN"
        defaultDate="2026-11-12"
        onClose={() => {}}
        onSaved={() => {}}
      />,
    )

    fireEvent.change(screen.getByPlaceholderText('BAR ROAD CLOSURE'), { target: { value: 'ROAD CLOSURE' } })
    fireEvent.change(screen.getByPlaceholderText('What staff need to know...'), { target: { value: 'WEEKLY' } })
    const repeatSelect = screen.getByText('DOES NOT REPEAT').closest('select')!
    fireEvent.change(repeatSelect, { target: { value: 'WEEKLY' } })
    // 12 Nov 2026 is a Thursday — the builder starts on the date's weekday.
    expect(await screen.findByText(/EVERY WEEK ON THU/)).toBeInTheDocument()
    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      const call = fetchSpy.mock.calls.find(([url]) => String(url).includes('/api/admin/calendar-notifications'))
      expect(call).toBeTruthy()
      const payload = JSON.parse(String((call![1] as RequestInit).body))
      expect(payload.recurrenceRule).toBe('FREQ=WEEKLY;BYDAY=TH')
    })
  })

  it('offers ADMIN visibility only to an admin and drops ineligible people on switch', async () => {
    mockFetch()
    const { rerender } = render(
      <CalendarNotificationFormModal venueId="v1" role="MANAGER" onClose={() => {}} onSaved={() => {}} />,
    )
    const managerOptions = screen.getAllByRole('combobox')[1].querySelectorAll('option')
    expect([...managerOptions].map((o) => o.value)).toEqual(['EVERYONE', 'MANAGERS'])

    rerender(
      <CalendarNotificationFormModal venueId="v1" role="ADMIN" onClose={() => {}} onSaved={() => {}} />,
    )
    const adminOptions = screen.getAllByRole('combobox')[1].querySelectorAll('option')
    expect([...adminOptions].map((o) => o.value)).toEqual(['EVERYONE', 'MANAGERS', 'ADMIN'])
  })

  it('shows a validation error without posting', async () => {
    const fetchSpy = mockFetch()
    render(
      <CalendarNotificationFormModal venueId="v1" role="ADMIN" onClose={() => {}} onSaved={() => {}} />,
    )
    fireEvent.click(screen.getByText('SAVE'))
    expect(await screen.findByText('TITLE IS REQUIRED')).toBeInTheDocument()
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes('/api/admin/calendar-notifications'))).toBe(false)
  })
})
