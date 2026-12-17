import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { RoomsPanel } from '@/components/admin/RoomsPanel'

function json(data: unknown): Response {
  return { ok: true, json: async () => data } as Response
}

const AREAS = [
  {
    id: 'a1',
    name: 'FUNCTION ROOM',
    colour: null,
    capacity: 22,
    floorPlanId: 'p1',
    notes: null,
    sortOrder: 0,
    isActive: true,
    feedCount: 1,
    eventCount: 2,
  },
  {
    id: 'a2',
    name: 'BAR',
    colour: null,
    capacity: null,
    floorPlanId: null,
    notes: null,
    sortOrder: 1,
    isActive: true,
    feedCount: 0,
    eventCount: 0,
  },
]

const FEEDS = [
  {
    id: 'f1',
    areaId: 'a1',
    name: 'ROOM CALENDAR',
    url: 'https://example.com/a.ics',
    source: 'ICAL',
    colour: null,
    floorPlanId: null,
    sortOrder: 0,
    isActive: true,
    lastSyncedAt: null,
    roomDismissed: false,
  },
  {
    id: 'f2',
    areaId: null,
    name: 'SIDE CALENDAR',
    url: 'https://example.com/b.ics',
    source: 'ICAL',
    colour: '#112233',
    floorPlanId: null,
    sortOrder: 1,
    isActive: true,
    lastSyncedAt: null,
    roomDismissed: true,
  },
]

const JUNK = [
  { id: 'j1', name: '3f9a2b7c8d1e4f5a6b7c8d9e0f1a2b3c', feedCount: 1, eventCount: 0 },
]

const COMBINED_AREAS = [
  {
    id: 'a1',
    name: 'RESTAURANT',
    colour: null,
    capacity: 120,
    floorPlanId: null,
    notes: null,
    sortOrder: 0,
    isActive: true,
    feedCount: 0,
    eventCount: 0,
    components: [
      { id: 'c1', name: 'MAIN DINING', colour: null, isActive: true },
      { id: 'c2', name: 'BAR', colour: null, isActive: true },
    ],
    usedIn: [],
  },
  {
    id: 'c1',
    name: 'MAIN DINING',
    colour: null,
    capacity: 60,
    floorPlanId: null,
    notes: null,
    sortOrder: 1,
    isActive: true,
    feedCount: 0,
    eventCount: 0,
    components: [],
    usedIn: [{ id: 'a1', name: 'RESTAURANT' }],
  },
  {
    id: 'c2',
    name: 'BAR',
    colour: null,
    capacity: null,
    floorPlanId: null,
    notes: null,
    sortOrder: 2,
    isActive: true,
    feedCount: 0,
    eventCount: 0,
    components: [],
    usedIn: [{ id: 'a1', name: 'RESTAURANT' }],
  },
  {
    id: 'c3',
    name: 'DECK',
    colour: null,
    capacity: null,
    floorPlanId: null,
    notes: null,
    sortOrder: 3,
    isActive: true,
    feedCount: 0,
    eventCount: 0,
    components: [],
    usedIn: [],
  },
]

function installFetchMock(areas: Array<Record<string, unknown>> = AREAS) {
  const posts: { url: string; method: string; body: unknown }[] = []
  const mock = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url.startsWith('/api/admin/calendar-feeds') && method === 'GET') {
      return json({
        areas,
        feeds: FEEDS,
        floorPlans: [{ id: 'p1', name: 'MAIN PLAN' }],
        venues: [
          { id: 'v1', name: 'VENUE ONE' },
          { id: 'v9', name: 'VENUE NINE' },
        ],
      })
    }
    if (url.startsWith('/api/admin/areas/cleanup') && method === 'GET') {
      return json({ rooms: JUNK })
    }
    if (method !== 'GET') {
      posts.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null })
      return json({ ok: true })
    }
    return json({})
  })
  return { mock, posts }
}

function roomsTable() {
  return within(screen.getByRole('table'))
}

describe('RoomsPanel (Settings rooms)', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('renders rooms as a compact table instead of expanded inline editors', async () => {
    installFetchMock()
    render(<RoomsPanel venueId="v1" />)

    expect(await screen.findByText('ROOMS (2)')).toBeTruthy()
    expect(roomsTable().getByText('FUNCTION ROOM')).toBeTruthy()
    expect(roomsTable().getByText('MAIN PLAN')).toBeTruthy()
    expect(roomsTable().getByText('1')).toBeTruthy()
    // No always-expanded form: the room name is not an editable input.
    expect(screen.queryByPlaceholderText('FUNCTION ROOM')).toBeNull()
  })

  it('edits a room in a modal and saves it', async () => {
    const { posts } = installFetchMock()
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (2)')
    const row = roomsTable().getByText('FUNCTION ROOM').closest('tr') as HTMLElement
    fireEvent.click(within(row).getByText('EDIT'))

    fireEvent.change(screen.getByPlaceholderText('FUNCTION ROOM'), { target: { value: 'ballroom' } })
    fireEvent.click(screen.getByText('SAVE ROOM'))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({
      url: '/api/admin/areas/a1',
      method: 'PUT',
      body: expect.objectContaining({ name: 'BALLROOM', capacity: 22, floorPlanId: 'p1' }),
    })
  })

  it('lists every live venue in the room share picker and saves the selection (#456)', async () => {
    const { posts } = installFetchMock()
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (2)')
    const row = roomsTable().getByText('FUNCTION ROOM').closest('tr') as HTMLElement
    fireEvent.click(within(row).getByText('EDIT'))
    expect(screen.queryByLabelText('Share with VENUE ONE')).toBeNull()
    const shareCheckbox = screen.getByLabelText('Share with VENUE NINE')
    fireEvent.click(shareCheckbox)
    fireEvent.click(screen.getByText('SAVE ROOM'))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({
      url: '/api/admin/areas/a1',
      method: 'PUT',
      body: expect.objectContaining({ sharedVenueIds: ['v9'] }),
    })
  })

  it('creates a room from the modal', async () => {
    const { posts } = installFetchMock()
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (2)')
    fireEvent.click(screen.getByTestId('add-room'))
    fireEvent.change(screen.getByPlaceholderText('FUNCTION ROOM'), { target: { value: 'the hall' } })
    fireEvent.click(screen.getByText('SAVE ROOM'))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({
      url: '/api/admin/areas',
      method: 'POST',
      body: expect.objectContaining({ venueId: 'v1', name: 'THE HALL' }),
    })
  })

  it('reorders rooms through the existing areas reorder route', async () => {
    const { posts } = installFetchMock()
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (2)')
    fireEvent.click(screen.getByLabelText('Move FUNCTION ROOM down'))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({
      url: '/api/admin/areas/reorder',
      method: 'POST',
      body: { venueId: 'v1', order: ['a2', 'a1'] },
    })
  })

  it('requires an explicit room and prefills the calendar name from a Google link', async () => {
    const { posts } = installFetchMock()
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (2)')
    const addButton = screen.getByText('+ ADD CALENDAR') as HTMLButtonElement
    expect(addButton.disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('New calendar link'), {
      target: { value: 'https://calendar.google.com/calendar/ical/hmsccomms%40gmail.com/public/basic.ics' },
    })
    expect((screen.getByLabelText('New calendar name') as HTMLInputElement).value).toBe('HMSCCOMMS')
    // Still no room selected, so the button stays disabled.
    expect(addButton.disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('New calendar room'), { target: { value: '__unassigned__' } })
    expect(addButton.disabled).toBe(false)
    fireEvent.click(addButton)

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({
      url: '/api/admin/calendar-feeds',
      method: 'POST',
      body: expect.objectContaining({ venueId: 'v1', name: 'HMSCCOMMS', areaId: null }),
    })
  })

  it('keeps a calendar colour and table plan editable and saves them', async () => {
    const { posts } = installFetchMock()
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (2)')
    fireEvent.change(screen.getByLabelText('Calendar f1 colour'), { target: { value: '#abcdef' } })
    fireEvent.change(screen.getByLabelText('Calendar f1 table plan'), { target: { value: 'p1' } })
    const card = screen.getByLabelText('Calendar f1 colour').closest('div.border') as HTMLElement
    fireEvent.click(within(card).getByText('SAVE'))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({
      url: '/api/admin/calendar-feeds/f1',
      method: 'PUT',
      body: expect.objectContaining({ colour: '#abcdef', floorPlanId: 'p1' }),
    })
  })

  it('reorders calendars through the existing feed reorder route', async () => {
    const { posts } = installFetchMock()
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (2)')
    fireEvent.click(screen.getByLabelText('Move calendar f1 down'))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({
      url: '/api/admin/calendar-feeds/reorder',
      method: 'POST',
      body: { venueId: 'v1', orderedIds: ['f2', 'f1'] },
    })
  })

  it('shows why a dismissed calendar stays unassigned', async () => {
    installFetchMock()
    render(<RoomsPanel venueId="v1" />)

    expect(await screen.findByText(/ROOM REMOVED — THIS CALENDAR STAYS UNASSIGNED/)).toBeTruthy()
  })

  it('explains what happens to feeds and events before removing a room', async () => {
    const { posts } = installFetchMock()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (2)')
    const row = roomsTable().getByText('FUNCTION ROOM').closest('tr') as HTMLElement
    fireEvent.click(within(row).getByText('✕'))

    expect(confirmSpy).toHaveBeenCalledTimes(1)
    const text = String(confirmSpy.mock.calls[0][0])
    expect(text).toContain('1 CALENDAR')
    expect(text).toContain('2 EVENTS')
    expect(posts).toHaveLength(0)
  })

  it('lists junk rooms and confirms before re-homing one', async () => {
    const { posts } = installFetchMock()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<RoomsPanel venueId="v1" />)

    expect(await screen.findByText('LIKELY JUNK ROOMS (1)')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Junk room target'), { target: { value: 'a1' } })
    fireEvent.click(screen.getByText('RE-HOME'))

    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(String(confirmSpy.mock.calls[0][0])).toContain('1 CALENDAR')
    expect(posts).toHaveLength(0)

    confirmSpy.mockReturnValue(true)
    fireEvent.click(screen.getByText('RE-HOME'))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({
      url: '/api/admin/areas/cleanup',
      method: 'POST',
      body: expect.objectContaining({ areaId: 'j1', action: 'REHOME', targetAreaId: 'a1' }),
    })
  })

  it('badges a combined room with its components and marks its component rooms', async () => {
    installFetchMock(COMBINED_AREAS)
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (4)')
    const combinedRow = roomsTable().getByText('RESTAURANT').closest('tr') as HTMLElement
    expect(within(combinedRow).getByText('COMBINED')).toBeTruthy()
    expect(within(combinedRow).getByText('MAIN DINING + BAR')).toBeTruthy()

    const componentRow = roomsTable().getByText('MAIN DINING').closest('tr') as HTMLElement
    expect(within(componentRow).getByText('PART OF RESTAURANT')).toBeTruthy()
  })

  it('warns when a combination has dropped to one room', async () => {
    installFetchMock([
      {
        ...COMBINED_AREAS[1],
        id: 'incomplete',
        name: 'HALF ROOM',
        usedIn: [],
        components: [{ id: 'c1', name: 'MAIN DINING', colour: null, isActive: true }],
      },
      COMBINED_AREAS[1],
    ])
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (2)')
    const row = roomsTable().getByText('HALF ROOM').closest('tr') as HTMLElement
    expect(within(row).getByText('INCOMPLETE — 1 ROOM')).toBeTruthy()
  })

  it('edits the component set and sends componentAreaIds', async () => {
    const { posts } = installFetchMock(COMBINED_AREAS)
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (4)')
    const combinedRow = roomsTable().getByText('RESTAURANT').closest('tr') as HTMLElement
    fireEvent.click(within(combinedRow).getByText('EDIT COMPONENTS'))

    const bar = screen.getByLabelText('Combine with BAR') as HTMLInputElement
    const deck = screen.getByLabelText('Combine with DECK') as HTMLInputElement
    expect(bar.checked).toBe(true)
    expect(deck.checked).toBe(false)

    fireEvent.click(bar)
    fireEvent.click(deck)
    fireEvent.click(screen.getByText('SAVE ROOM'))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({
      url: '/api/admin/areas/a1',
      method: 'PUT',
      body: expect.objectContaining({ componentAreaIds: ['c1', 'c3'] }),
    })
  })

  it('creates a combined room with its components', async () => {
    const { posts } = installFetchMock(COMBINED_AREAS)
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (4)')
    fireEvent.click(screen.getByTestId('add-room'))
    fireEvent.change(screen.getByPlaceholderText('FUNCTION ROOM'), { target: { value: 'the hall' } })
    fireEvent.click(screen.getByLabelText('Combine with MAIN DINING'))
    fireEvent.click(screen.getByLabelText('Combine with BAR'))
    fireEvent.click(screen.getByText('SAVE ROOM'))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({
      url: '/api/admin/areas',
      method: 'POST',
      body: expect.objectContaining({ venueId: 'v1', name: 'THE HALL', componentAreaIds: ['c1', 'c2'] }),
    })
  })

  it('lets an admin drop an existing component that is no longer available', async () => {
    const withUnavailable = COMBINED_AREAS.map((area) =>
      area.id === 'a1'
        ? {
            ...area,
            components: [
              ...area.components,
              { id: 'gone', name: 'OLD TERRACE', colour: null, isActive: true },
            ],
          }
        : area,
    )
    const { posts } = installFetchMock(withUnavailable)
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (4)')
    const combinedRow = roomsTable().getByText('RESTAURANT').closest('tr') as HTMLElement
    fireEvent.click(within(combinedRow).getByText('EDIT COMPONENTS'))

    expect(screen.getByLabelText('Remove OLD TERRACE')).toBeTruthy()
    expect(screen.getByText('UNAVAILABLE')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Remove OLD TERRACE'))
    fireEvent.click(screen.getByText('SAVE ROOM'))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({
      url: '/api/admin/areas/a1',
      method: 'PUT',
      body: expect.objectContaining({ componentAreaIds: ['c1', 'c2'] }),
    })
  })

  it('names the combinations a removed room belongs to', async () => {
    installFetchMock(COMBINED_AREAS)
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (4)')
    const combinedRow = roomsTable().getByText('RESTAURANT').closest('tr') as HTMLElement
    fireEvent.click(within(combinedRow).getByText('✕'))
    expect(String(confirmSpy.mock.calls[0][0])).toContain('THIS COMBINATION HAS 2 COMPONENTS')

    const componentRow = roomsTable().getByText('MAIN DINING').closest('tr') as HTMLElement
    fireEvent.click(within(componentRow).getByText('✕'))
    expect(String(confirmSpy.mock.calls[1][0])).toContain('PART OF RESTAURANT')
  })
})

// ── Room ownership transfer (#458) ─────────────────────────────────────────

const TRANSFER_AREAS = [
  {
    ...AREAS[0],
    ownerVenueId: 'v1',
    ownerVenueName: 'VENUE ONE',
    isOwner: true,
  },
  {
    ...AREAS[1],
    ownerVenueId: 'v1',
    ownerVenueName: 'VENUE ONE',
    isOwner: true,
  },
  {
    id: 'a3',
    name: 'SHARED HALL',
    colour: null,
    capacity: null,
    floorPlanId: null,
    notes: null,
    sortOrder: 2,
    isActive: true,
    feedCount: 0,
    ownerVenueId: 'v9',
    ownerVenueName: 'VENUE NINE',
    isOwner: false,
  },
]

const TRANSFER_PLAN = {
  summary:
    'TRANSFER FUNCTION ROOM FROM VENUE ONE TO VENUE NINE.\nVENUE NINE BECOMES OWNER. VENUE ONE LOSES ACCESS.',
  warnings: [] as string[],
  blockers: [] as { code: string; message: string }[],
  ivvy: {
    spaceId: null as number | null,
    decision: 'NONE',
    conflictRoomId: null,
    conflictRoomName: null,
    staleTargetRoomId: null,
  },
  sourceVenue: { id: 'v1', name: 'VENUE ONE' },
  targetVenue: { id: 'v9', name: 'VENUE NINE' },
}

function installTransferFetchMock(opts: {
  preview?: (url: URL) => unknown
  post?: { ok: boolean; body: unknown }
} = {}) {
  const previewCalls: string[] = []
  const posts: { url: string; method: string; body: unknown }[] = []
  const mock = vi.spyOn(global, 'fetch').mockImplementation(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/admin/calendar-feeds') && method === 'GET') {
        return json({
          areas: TRANSFER_AREAS,
          feeds: FEEDS,
          floorPlans: [{ id: 'p1', name: 'MAIN PLAN' }],
          venues: [
            { id: 'v1', name: 'VENUE ONE' },
            { id: 'v9', name: 'VENUE NINE' },
          ],
        })
      }
      if (url.startsWith('/api/admin/areas/cleanup') && method === 'GET') {
        return json({ rooms: [] })
      }
      if (url.startsWith('/api/admin/areas/a1/transfer') && method === 'GET') {
        previewCalls.push(url)
        const parsed = new URL(url, 'http://localhost')
        const plan = opts.preview ? opts.preview(parsed) : TRANSFER_PLAN
        return json({ plan })
      }
      if (method !== 'GET') {
        posts.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null })
        const response = opts.post ?? { ok: true, body: { success: true } }
        return { ok: response.ok, json: async () => response.body } as Response
      }
      return json({})
    },
  )
  return { mock, posts, previewCalls }
}

async function openTransferModal() {
  await screen.findByText('ROOMS (3)')
  const row = roomsTable().getByText('FUNCTION ROOM').closest('tr') as HTMLElement
  fireEvent.click(within(row).getByText('EDIT'))
  fireEvent.click(screen.getByText('TRANSFER OWNERSHIP →'))
  await screen.findByText('TRANSFER FUNCTION ROOM')
}

describe('RoomsPanel — transfer room ownership (#458)', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('hides TRANSFER OWNERSHIP from a non-ADMIN', async () => {
    installTransferFetchMock()
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (3)')
    const row = roomsTable().getByText('FUNCTION ROOM').closest('tr') as HTMLElement
    fireEvent.click(within(row).getByText('EDIT'))
    expect(screen.queryByText('TRANSFER OWNERSHIP →')).toBeNull()
  })

  it('shows TRANSFER OWNERSHIP for an ADMIN owner and never on a shared-in room', async () => {
    installTransferFetchMock()
    render(<RoomsPanel venueId="v1" role="ADMIN" />)

    await screen.findByText('ROOMS (3)')
    const sharedRow = roomsTable().getByText('SHARED HALL').closest('tr') as HTMLElement
    expect(within(sharedRow).queryByText('EDIT')).toBeNull()
    expect(screen.queryByText('TRANSFER OWNERSHIP →')).toBeNull()

    const row = roomsTable().getByText('FUNCTION ROOM').closest('tr') as HTMLElement
    fireEvent.click(within(row).getByText('EDIT'))
    expect(screen.getByText('TRANSFER OWNERSHIP →')).toBeTruthy()
  })

  it('previews, posts the transfer body and reloads on success', async () => {
    const { posts, previewCalls, mock } = installTransferFetchMock()
    render(<RoomsPanel venueId="v1" role="ADMIN" />)

    await openTransferModal()
    fireEvent.change(screen.getByLabelText('Transfer target venue'), { target: { value: 'v9' } })

    expect(await screen.findByText(/VENUE NINE BECOMES OWNER/)).toBeTruthy()
    expect(previewCalls.some((url) => url.includes('targetVenueId=v9'))).toBe(true)
    fireEvent.click(screen.getByText('CONFIRM TRANSFER'))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({
      url: '/api/admin/areas/a1/transfer',
      method: 'POST',
      body: { targetVenueId: 'v9', keepSourceAsShare: false, clearIvvyMapping: false },
    })
    await waitFor(() => expect(screen.getByText('ROOM TRANSFERRED')).toBeTruthy())
    expect(screen.queryByText('CONFIRM TRANSFER')).toBeNull()
    const feedLoads = mock.mock.calls.filter(
      (call) =>
        String(call[0]).startsWith('/api/admin/calendar-feeds') &&
        ((call[1] as RequestInit | undefined)?.method ?? 'GET') === 'GET',
    )
    expect(feedLoads.length).toBeGreaterThanOrEqual(2)
  })

  it('shows the server error inline when the transfer fails', async () => {
    installTransferFetchMock({
      post: {
        ok: false,
        body: { error: 'SPACE #5 IS ALREADY MAPPED TO BALLROOM IN VENUE NINE' },
      },
    })
    render(<RoomsPanel venueId="v1" role="ADMIN" />)

    await openTransferModal()
    fireEvent.change(screen.getByLabelText('Transfer target venue'), { target: { value: 'v9' } })
    await screen.findByText(/VENUE NINE BECOMES OWNER/)
    fireEvent.click(screen.getByText('CONFIRM TRANSFER'))

    expect(
      await screen.findByText('SPACE #5 IS ALREADY MAPPED TO BALLROOM IN VENUE NINE'),
    ).toBeTruthy()
    expect(screen.getByText('CONFIRM TRANSFER')).toBeTruthy()
  })

  it('disables confirm while blocked and sends keep/clear flags when checked', async () => {
    const { posts } = installTransferFetchMock({
      preview: (url) => {
        if (url.searchParams.get('clearIvvyMapping') === '1') {
          return {
            ...TRANSFER_PLAN,
            blockers: [],
            ivvy: { ...TRANSFER_PLAN.ivvy, spaceId: 5, decision: 'CLEAR' },
          }
        }
        return {
          ...TRANSFER_PLAN,
          blockers: [
            {
              code: 'IVVY_SPACE_CONFLICT',
              message: 'SPACE #5 IS ALREADY MAPPED TO BALLROOM IN VENUE NINE',
            },
          ],
          ivvy: { ...TRANSFER_PLAN.ivvy, spaceId: 5, decision: 'CONFLICT' },
        }
      },
    })
    render(<RoomsPanel venueId="v1" role="ADMIN" />)

    await openTransferModal()
    fireEvent.change(screen.getByLabelText('Transfer target venue'), { target: { value: 'v9' } })
    expect(
      await screen.findByText('SPACE #5 IS ALREADY MAPPED TO BALLROOM IN VENUE NINE'),
    ).toBeTruthy()
    const confirm = () => screen.getByText('CONFIRM TRANSFER') as HTMLButtonElement
    expect(confirm().disabled).toBe(true)

    fireEvent.click(screen.getByLabelText('CLEAR IVVY MAPPING (SPACE #5)'))
    fireEvent.click(screen.getByLabelText('KEEP VENUE ONE AS A SHARED VENUE'))
    await waitFor(() => expect(confirm().disabled).toBe(false))
    fireEvent.click(confirm())

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].body).toEqual({
      targetVenueId: 'v9',
      keepSourceAsShare: true,
      clearIvvyMapping: true,
    })
  })
})

// ── Per-room SHARE on the room row (#457) ──────────────────────────────────

const SHARE_VENUES = [
  { id: 'v1', name: 'VENUE ONE' },
  { id: 'v9', name: 'VENUE NINE' },
]

const SHARED_ROOM_AREAS = [
  {
    ...AREAS[0],
    ownerVenueId: 'v1',
    ownerVenueName: 'VENUE ONE',
    isOwner: true,
    sharedWith: [{ venueId: 'v9', name: 'VENUE NINE' }],
  },
  {
    ...AREAS[1],
    ownerVenueId: 'v1',
    ownerVenueName: 'VENUE ONE',
    isOwner: true,
  },
]

function installShareFetchMock(opts: {
  areas?: Array<Record<string, unknown>>
  venues?: { id: string; name: string }[]
  putResponse?: { ok: boolean; body: unknown }
} = {}) {
  const posts: { url: string; method: string; body: unknown }[] = []
  let feedLoads = 0
  const mock = vi.spyOn(global, 'fetch').mockImplementation(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/admin/calendar-feeds') && method === 'GET') {
        feedLoads += 1
        return json({
          areas: opts.areas ?? AREAS,
          feeds: FEEDS,
          floorPlans: [{ id: 'p1', name: 'MAIN PLAN' }],
          venues: opts.venues ?? SHARE_VENUES,
        })
      }
      if (url.startsWith('/api/admin/areas/cleanup') && method === 'GET') {
        return json({ rooms: [] })
      }
      if (method !== 'GET') {
        posts.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null })
        const response = opts.putResponse ?? { ok: true, body: { area: {} } }
        return { ok: response.ok, json: async () => response.body } as Response
      }
      return json({})
    },
  )
  return { mock, posts, feedLoadCount: () => feedLoads }
}

describe('RoomsPanel — per-room SHARE on the room row (#457)', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('opens the row SHARE picker, excludes the owner venue, saves only sharedVenueIds and reloads', async () => {
    const { posts, feedLoadCount } = installShareFetchMock()
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (2)')
    const row = roomsTable().getByText('FUNCTION ROOM').closest('tr') as HTMLElement
    fireEvent.click(within(row).getByText('SHARE'))

    expect(await screen.findByText('SHARE FUNCTION ROOM')).toBeTruthy()
    expect(screen.queryByLabelText('Share with VENUE ONE')).toBeNull()
    const checkbox = screen.getByLabelText('Share with VENUE NINE') as HTMLInputElement
    expect(checkbox.checked).toBe(false)
    fireEvent.click(checkbox)
    fireEvent.click(screen.getByText('SAVE SHARING'))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({ url: '/api/admin/areas/a1', method: 'PUT' })
    expect(posts[0].body).toEqual({ sharedVenueIds: ['v9'] })
    expect(feedLoadCount()).toBeGreaterThanOrEqual(2)
    await waitFor(() => expect(screen.queryByText('SAVE SHARING')).toBeNull())
  })

  it('labels a shared row SHARED (n), pre-ticks it and confirms before un-sharing', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const { posts } = installShareFetchMock({ areas: SHARED_ROOM_AREAS })
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (2)')
    const row = roomsTable().getByText('FUNCTION ROOM').closest('tr') as HTMLElement
    expect(within(row).getByText('SHARED WITH VENUE NINE')).toBeTruthy()
    fireEvent.click(within(row).getByText('SHARED (1)'))

    const checkbox = (await screen.findByLabelText('Share with VENUE NINE')) as HTMLInputElement
    expect(checkbox.checked).toBe(true)

    fireEvent.click(checkbox)
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(String(confirmSpy.mock.calls[0][0])).toContain('STOP SHARING THIS ROOM WITH VENUE NINE?')
    expect(checkbox.checked).toBe(true)
    expect(posts).toHaveLength(0)

    confirmSpy.mockReturnValue(true)
    fireEvent.click(checkbox)
    expect(checkbox.checked).toBe(false)
    fireEvent.click(screen.getByText('SAVE SHARING'))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({ url: '/api/admin/areas/a1', method: 'PUT' })
    expect(posts[0].body).toEqual({ sharedVenueIds: [] })
  })

  it('shows a shared-in room read-only with no SHARE, EDIT, COMBINE or remove', async () => {
    installShareFetchMock({
      areas: [
        {
          id: 'a3',
          name: 'SHARED HALL',
          colour: null,
          capacity: null,
          floorPlanId: null,
          notes: null,
          sortOrder: 0,
          isActive: true,
          feedCount: 0,
          ownerVenueId: 'v9',
          ownerVenueName: 'VENUE NINE',
          isOwner: false,
        },
      ],
    })
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (1)')
    const row = roomsTable().getByText('SHARED HALL').closest('tr') as HTMLElement
    expect(within(row).getByText('SHARED FROM VENUE NINE')).toBeTruthy()
    expect(within(row).queryByText('SHARE')).toBeNull()
    expect(within(row).queryByText(/^SHARED \(/)).toBeNull()
    expect(within(row).queryByText('EDIT')).toBeNull()
    expect(within(row).queryByText('COMBINE')).toBeNull()
    expect(within(row).queryByText('✕')).toBeNull()
  })

  it('shows the server error uppercased in the share modal and keeps it open', async () => {
    const { posts } = installShareFetchMock({
      putResponse: { ok: false, body: { error: 'rooms sharing is off for this venue' } },
    })
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (2)')
    const row = roomsTable().getByText('FUNCTION ROOM').closest('tr') as HTMLElement
    fireEvent.click(within(row).getByText('SHARE'))
    fireEvent.click(await screen.findByLabelText('Share with VENUE NINE'))
    fireEvent.click(screen.getByText('SAVE SHARING'))

    expect(await screen.findByText('ROOMS SHARING IS OFF FOR THIS VENUE')).toBeTruthy()
    expect(screen.getByText('SAVE SHARING')).toBeTruthy()
    await waitFor(() => expect(posts).toHaveLength(1))
  })

  it('hides SHARE when there are no other live venues to share with', async () => {
    installShareFetchMock({ venues: [{ id: 'v1', name: 'VENUE ONE' }] })
    render(<RoomsPanel venueId="v1" />)

    await screen.findByText('ROOMS (2)')
    const row = roomsTable().getByText('FUNCTION ROOM').closest('tr') as HTMLElement
    expect(within(row).queryByText('SHARE')).toBeNull()
    expect(within(row).queryByText(/^SHARED \(/)).toBeNull()
    expect(within(row).getByText('EDIT')).toBeTruthy()
  })
})
