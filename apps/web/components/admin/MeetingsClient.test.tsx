import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}))

import { MeetingsClient } from '@/components/admin/MeetingsClient'

const SNAPSHOT = {
  capturedAt: '2026-12-09T01:00:00.000Z',
  period: { from: '2026-12-03', to: '2026-12-09' },
  groups: [
    {
      key: 'ROSTER',
      label: 'ROSTER / LABOUR',
      capturedAt: '2026-12-09T01:00:00.000Z',
      status: 'OK',
      values: [
        { key: 'paidHours', label: 'PAID HOURS', value: 40, unit: 'hours' },
        { key: 'labourCost', label: 'LABOUR COST', value: 900, unit: 'money' },
      ],
    },
    {
      key: 'BUDGET',
      label: 'BUDGETED REVENUE',
      capturedAt: '2026-12-09T01:00:00.000Z',
      status: 'SKIPPED',
      values: [],
      note: 'NOT CAPTURED — YOU DO NOT HAVE ACCESS TO THIS FIGURE',
    },
  ],
}

const LIST = {
  venueId: 'v1',
  canManage: true,
  canCreateTask: true,
  staff: [
    { id: 'manager', name: 'MANAGER, BOH', role: 'MANAGER' },
    { id: 'admin', name: 'ADMIN, BOSS', role: 'ADMIN' },
  ],
  templates: [
    {
      id: 'tpl-1',
      venueId: null,
      isBuiltIn: true,
      name: 'WEEKLY MANAGERS',
      description: null,
      blocks: [],
      defaultAttendees: { audiences: [], staffIds: [] },
      defaultDurationMinutes: 60,
      sortOrder: 0,
      isActive: true,
      meetingCount: 0,
    },
  ],
  meetings: [
    {
      id: 'm1',
      title: 'WEEKLY MANAGERS',
      description: null,
      location: 'OFFICE',
      startsAt: '2099-12-09T09:00:00.000Z',
      endsAt: '2099-12-09T10:00:00.000Z',
      allDay: false,
      status: 'SCHEDULED',
      completedAt: null,
      templateId: 'tpl-1',
      templateName: 'WEEKLY MANAGERS',
      attendeeCount: 2,
      actionCount: 1,
      openActionCount: 1,
    },
    {
      id: 'm0',
      title: 'OLD MEETING',
      description: null,
      location: null,
      startsAt: '2000-01-01T09:00:00.000Z',
      endsAt: null,
      allDay: false,
      status: 'COMPLETED',
      completedAt: '2000-01-01T10:00:00.000Z',
      templateId: null,
      templateName: null,
      attendeeCount: 1,
      actionCount: 0,
      openActionCount: 0,
    },
  ],
}

const DETAIL = {
  meeting: {
    id: 'm1',
    venueId: 'v1',
    title: 'WEEKLY MANAGERS',
    description: 'STANDARD WEEK',
    location: 'OFFICE',
    startsAt: '2099-12-09T09:00:00.000Z',
    endsAt: '2099-12-09T10:00:00.000Z',
    allDay: false,
    status: 'SCHEDULED',
    templateId: 'tpl-1',
    templateName: 'WEEKLY MANAGERS',
    minutes: 'ALL GOOD',
    createdById: 'admin',
    completedAt: null,
    blocks: [
      { id: 'b-attendees', type: 'ATTENDEES', title: null, config: {}, sortOrder: 0 },
      { id: 'b-metrics', type: 'METRICS', title: null, config: SNAPSHOT, sortOrder: 1 },
      { id: 'b-agenda', type: 'AGENDA', title: null, config: { rows: [{ topic: 'ROSTER', presenter: 'BOH', minutes: '10' }] }, sortOrder: 2 },
      { id: 'b-actions', type: 'ACTIONS', title: null, config: {}, sortOrder: 3 },
    ],
    attendees: [
      { staffId: 'manager', name: 'MANAGER, BOH', present: true, note: null },
      { staffId: 'admin', name: 'ADMIN, BOSS', present: null, note: null },
    ],
    actions: [
      {
        id: 'a1',
        meetingId: 'm1',
        venueId: 'v1',
        text: 'ORDER NEW GLASSES',
        ownerStaffId: 'manager',
        ownerName: 'BOH MANAGER',
        dueDate: '2099-12-15',
        status: 'OPEN',
        completedAt: null,
        taskId: null,
        taskRemoved: false,
        taskTitle: null,
        createdAt: '2099-12-01T00:00:00.000Z',
      },
    ],
  },
  canManage: true,
  canCreateTask: true,
}

interface Call { url: string; method: string; body?: unknown }

function mockFetch(overrides?: (call: Call) => { status?: number; body: unknown } | undefined) {
  const calls: Call[] = []
  vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }
    calls.push(call)
    const override = overrides?.(call)
    let body: unknown = { ok: true }
    if (override) body = override.body
    else if (call.url.includes('/metrics-preview')) body = { preview: SNAPSHOT }
    else if (call.url === '/api/admin/meetings' && call.method === 'POST') body = { id: 'm1' }
    else if (call.url.match(/\/api\/admin\/meetings\/[^/?]+$/)) body = DETAIL
    else if (call.url.startsWith('/api/admin/meetings?')) body = LIST
    const status = override?.status ?? 200
    return { ok: status < 400, status, json: async () => body } as Response
  })
  return calls
}

const props = {
  role: 'MANAGER',
  sessionVenueId: 'v1',
  canManage: true,
}

describe('MeetingsClient', () => {
  afterEach(() => vi.restoreAllMocks())

  it('lists upcoming and past meetings, then opens the editor with metrics', async () => {
    mockFetch()
    render(<MeetingsClient {...props} />)
    expect(await screen.findByText('WEEKLY MANAGERS')).toBeInTheDocument()
    expect(screen.getByText('OLD MEETING')).toBeInTheDocument()

    fireEvent.click(screen.getByText('WEEKLY MANAGERS'))
    expect(await screen.findByText('ROSTER / LABOUR')).toBeInTheDocument()
    expect(screen.getByText('40 HRS')).toBeInTheDocument()
    expect(screen.getByText('$900.00')).toBeInTheDocument()
    expect(screen.getAllByText('CAPTURED 09-12-2026').length).toBeGreaterThan(0)
    expect(screen.getByText('SKIPPED')).toBeInTheDocument()
    expect(screen.getByText('REFRESH DATA')).toBeInTheDocument()
    expect(screen.getByText('ORDER NEW GLASSES')).toBeInTheDocument()
    expect(screen.getByText('SAVE MEETING')).toBeInTheDocument()
    expect(screen.getByDisplayValue('ROSTER')).toBeInTheDocument()
  })

  it('refreshes a METRICS block and reloads the meeting', async () => {
    const calls = mockFetch()
    render(<MeetingsClient {...props} />)
    fireEvent.click(await screen.findByText('WEEKLY MANAGERS'))
    fireEvent.click(await screen.findByText('REFRESH DATA'))
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/refresh-metrics'))).toBe(true))
    const refresh = calls.find((c) => c.url.endsWith('/refresh-metrics'))!
    expect(refresh).toEqual({
      url: '/api/admin/meetings/m1/refresh-metrics',
      method: 'POST',
      body: { blockId: 'b-metrics' },
    })
  })

  it('saves the meeting fields, blocks and attendance', async () => {
    const calls = mockFetch()
    render(<MeetingsClient {...props} />)
    fireEvent.click(await screen.findByText('WEEKLY MANAGERS'))
    const title = await screen.findByDisplayValue('WEEKLY MANAGERS')
    fireEvent.change(title, { target: { value: 'WEEKLY WRAP' } })
    fireEvent.click(screen.getByText('SAVE MEETING'))
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    const put = calls.find((c) => c.method === 'PUT')!
    const body = put.body as Record<string, unknown>
    expect(body.title).toBe('WEEKLY WRAP')
    expect(body.minutes).toBe('ALL GOOD')
    expect((body.blocks as { id: string }[]).map((b) => b.id)).toEqual([
      'b-attendees',
      'b-metrics',
      'b-agenda',
      'b-actions',
    ])
    expect(body.attendees).toEqual([
      { staffId: 'manager', present: true, note: null },
      { staffId: 'admin', present: null, note: null },
    ])
  })

  it('marks the meeting completed after confirmation', async () => {
    const calls = mockFetch()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<MeetingsClient {...props} />)
    fireEvent.click(await screen.findByText('WEEKLY MANAGERS'))
    fireEvent.click(await screen.findByText('MARK COMPLETED'))
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/complete'))).toBe(true))
    expect(calls.find((c) => c.url.endsWith('/complete'))?.method).toBe('POST')
  })

  it('previews metrics for a new meeting', async () => {
    const calls = mockFetch()
    render(<MeetingsClient {...props} />)
    fireEvent.click(await screen.findByText('+ NEW MEETING'))
    fireEvent.click(screen.getByText('PREVIEW DATA'))
    await waitFor(() => expect(calls.some((c) => c.url.includes('/metrics-preview'))).toBe(true))
    expect(await screen.findByText('ROSTER / LABOUR')).toBeInTheDocument()
  })

  it('creates a meeting from the new form', async () => {
    const calls = mockFetch()
    render(<MeetingsClient {...props} />)
    fireEvent.click(await screen.findByText('+ NEW MEETING'))
    fireEvent.change(screen.getByPlaceholderText('MEETING TITLE'), { target: { value: 'weekly managers' } })
    fireEvent.click(screen.getByText('CREATE MEETING'))
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/admin/meetings')).toBe(true))
    const post = calls.find((c) => c.method === 'POST' && c.url === '/api/admin/meetings')!
    expect(post.body).toMatchObject({ venueId: 'v1', title: 'weekly managers' })
  })

  it('renders the template panel from the toolbar', async () => {
    mockFetch()
    render(<MeetingsClient {...props} />)
    await screen.findByText('WEEKLY MANAGERS')
    fireEvent.click(screen.getByText('TEMPLATES'))
    expect(await screen.findByText('+ NEW TEMPLATE')).toBeInTheDocument()
  })

  it('shows SELECT A VENUE instead of home meetings under ALL VENUES', async () => {
    mockFetch()
    const spy = vi.mocked(global.fetch)
    render(<MeetingsClient {...props} defaultVenueId="" />)
    expect(screen.getByText(/SELECT A VENUE IN THE LEFT PANEL TO VIEW MEETINGS/)).toBeInTheDocument()
    expect(spy).not.toHaveBeenCalled()
  })
})
