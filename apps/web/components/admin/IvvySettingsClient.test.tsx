import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { IvvySettingsClient } from './IvvySettingsClient'

interface Call {
  url: string
  method: string
  body: Record<string, unknown> | null
}

const CONFIG = {
  host: 'api.ap-southeast-2.ivvy.com',
  ivvyVenueId: 10,
  apiKey: 'LONG…',
  hasSecret: true,
  isActive: true,
  syncPastDays: 30,
  syncFutureDays: 365,
  includeStatuses: [2, 3],
  lastSyncAt: '2026-12-02T03:00:00.000Z',
  lastError: null,
}

const ROOMS = [
  { id: 'a1', name: 'BALLROOM', ivvySpaceId: 7, shared: false, colour: null },
  {
    id: 'a2',
    name: 'SHARED ROOM',
    ivvySpaceId: 8,
    shared: true,
    colour: null,
    ownerVenueId: 'v2',
    ownerVenueName: 'VENUE TWO',
  },
]

const SPACES = [
  { id: 7, name: 'Ballroom' },
  { id: 9, name: 'Terrace' },
]

function setup(
  handler: (call: Call) => { status?: number; body: unknown },
) {
  const calls: Call[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null
    const call = { url, method, body }
    calls.push(call)
    const result = handler(call)
    return new Response(JSON.stringify(result.body), {
      status: result.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  })
  vi.stubGlobal('fetch', fetchMock)
  return calls
}

function defaults(call: Call): { status?: number; body: unknown } {
  if (call.url.startsWith('/api/admin/areas') && call.method === 'GET') {
    return { body: { floorPlans: [{ id: 'p1', name: 'MAIN PLAN' }] } }
  }
  if (call.url.startsWith('/api/admin/ivvy/rooms')) {
    return {
      body: {
        canEdit: true,
        rooms: call.url.includes('spaces=1')
          ? ROOMS
          : ROOMS,
        spaces: call.url.includes('spaces=1') ? [{ id: 7, name: 'Ballroom' }] : null,
        spaceError: null,
      },
    }
  }
  if (call.url.startsWith('/api/admin/ivvy') && call.method === 'GET') {
    return {
      body: {
        venue: { id: 'v1', name: 'VENUE ONE' },
        sourceVenue: null,
        shared: false,
        canEdit: true,
        config: CONFIG,
      },
    }
  }
  return { body: {} }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('IvvySettingsClient', () => {
  it('loads the connection, shows the masked secret state and the last sync', async () => {
    setup(defaults)
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('api.ap-southeast-2.ivvy.com')).toBeTruthy())
    expect(screen.getByDisplayValue('10')).toBeTruthy()
    const credentialInputs = screen.getAllByPlaceholderText('•••••• (SET — LEAVE BLANK TO KEEP)')
    expect(credentialInputs).toHaveLength(2)
    for (const input of credentialInputs) expect((input as HTMLInputElement).value).toBe('')
    expect(screen.getByText('2026-12-02 03:00')).toBeTruthy()
    expect(screen.getByText('ENABLED')).toBeTruthy()
  })

  it('saves only non-empty credentials', async () => {
    const calls = setup((call) => {
      if (call.method === 'PUT') return { body: { config: { ...CONFIG, ivvyVenueId: 11 } } }
      return defaults(call)
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SAVE CONNECTION')).toBeTruthy())
    fireEvent.change(screen.getByDisplayValue('10'), { target: { value: '11' } })
    fireEvent.click(screen.getByText('SAVE CONNECTION'))
    await waitFor(() => expect(screen.getByText('SAVED')).toBeTruthy())
    const put = calls.find((c) => c.method === 'PUT')
    expect(put?.body).toMatchObject({ venueId: 'v1', ivvyVenueId: 11 })
    expect(put?.body).not.toHaveProperty('apiSecret')
    expect(put?.body).not.toHaveProperty('apiKey')
  })

  it('tests the connection and surfaces the venue name', async () => {
    const calls = setup((call) => {
      if (call.url === '/api/admin/ivvy/test') {
        return { body: { ok: true, venueId: 10, venueName: 'THE GRAND', venues: [{ id: 10, name: 'THE GRAND' }] } }
      }
      return defaults(call)
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('TEST CONNECTION')).toBeTruthy())
    fireEvent.click(screen.getByText('TEST CONNECTION'))
    await waitFor(() => expect(screen.getByText('CONNECTED · THE GRAND (10)')).toBeTruthy())
    expect(calls.some((c) => c.url === '/api/admin/ivvy/test')).toBe(true)
  })

  it('syncs and shows unmapped-space warnings', async () => {
    setup((call) => {
      if (call.url === '/api/admin/ivvy/sync') {
        return {
          body: {
            ok: true,
            imported: 2,
            removed: 0,
            bookings: 1,
            sessions: 2,
            blockouts: 0,
            beosDownloaded: 1,
            beosSkipped: 0,
            roomsMapped: true,
            unmappedSpaces: [{ id: 9, name: 'Terrace' }],
            roomClashes: { open: 2, created: 1, resolved: 1 },
            errors: [],
          },
        }
      }
      return defaults(call)
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SYNC NOW')).toBeTruthy())
    fireEvent.click(screen.getByText('SYNC NOW'))
    await waitFor(() => expect(screen.getByText('SYNC RESULT')).toBeTruthy())
    expect(screen.getByText('IMPORTED')).toBeTruthy()
    expect(screen.getAllByText('2').length).toBeGreaterThan(0)
    expect(screen.getByText('1 SPACE NOT MAPPED')).toBeTruthy()
    expect(screen.getByText('Terrace (#9)')).toBeTruthy()
    expect(screen.getByText('ROOM CLASHES')).toBeTruthy()
    expect(screen.getByText('2 OPEN · +1 / -1')).toBeTruthy()
  })

  it('reports duplicate sessions dropped when the sync count is above zero (#376)', async () => {
    setup((call) => {
      if (call.url === '/api/admin/ivvy/sync') {
        return {
          body: {
            ok: true,
            imported: 2,
            removed: 0,
            bookings: 1,
            sessions: 2,
            duplicateSessions: 2,
            blockouts: 0,
            beosDownloaded: 0,
            beosSkipped: 0,
            roomsMapped: true,
            unmappedSpaces: [],
            errors: [],
          },
        }
      }
      return defaults(call)
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SYNC NOW')).toBeTruthy())
    fireEvent.click(screen.getByText('SYNC NOW'))
    await waitFor(() => expect(screen.getByText('SYNC RESULT')).toBeTruthy())
    expect(screen.getByText('2 DUPLICATE SESSIONS DROPPED')).toBeTruthy()
  })

  it('loads iVvy spaces and saves the room map with APPLY ALL', async () => {
    const calls = setup((call) => {
      if (call.url.startsWith('/api/admin/ivvy/rooms') && call.method === 'PUT') {
        return { body: { ok: true, updated: 1 } }
      }
      return defaults(call)
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('BALLROOM')).toBeTruthy())
    fireEvent.click(screen.getByText('LOAD IVVY SPACES'))
    // Only the own room gets a <select>; the shared-in room is read-only text.
    await waitFor(() => expect(screen.getAllByRole('combobox').length).toBe(1))
    const roomSelect = screen.getAllByRole('combobox')[0]
    fireEvent.change(roomSelect, { target: { value: '' } })
    fireEvent.click(screen.getByText('APPLY ALL'))
    await waitFor(() => expect(screen.getByText('SAVED 1 ROOM MAPPING')).toBeTruthy())
    const put = calls.find((c) => c.method === 'PUT' && c.url.startsWith('/api/admin/ivvy/rooms'))
    expect(put?.body).toEqual({
      venueId: 'v1',
      mapping: [{ areaId: 'a1', ivvySpaceId: null }],
    })
  })

  it('shows shared-in rooms with the owner name and the owner mapping read-only (#456)', async () => {
    setup(defaults)
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SHARED')).toBeTruthy())
    expect(screen.getByText('SHARED FROM VENUE TWO')).toBeTruthy()
    expect(screen.getByText('MAPPED TO SPACE #8')).toBeTruthy()
    expect(screen.queryByText('NOT MAPPED')).toBeNull()
    // Even after loading spaces the shared row has no <select> — only own rooms do.
    fireEvent.click(screen.getByText('LOAD IVVY SPACES'))
    await waitFor(() => expect(screen.getAllByRole('combobox').length).toBe(1))
    expect(screen.getByText('MAPPED TO SPACE #8')).toBeTruthy()
  })

  it('labels an unmapped shared-in room by its owner', async () => {
    setup((call) => {
      if (call.url.startsWith('/api/admin/ivvy/rooms')) {
        return {
          body: {
            canEdit: true,
            rooms: [
              {
                id: 'a2',
                name: 'SHARED ROOM',
                ivvySpaceId: null,
                shared: true,
                colour: null,
                ownerVenueId: 'v2',
                ownerVenueName: 'VENUE TWO',
              },
            ],
            spaces: null,
            spaceError: null,
          },
        }
      }
      return defaults(call)
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('NOT MAPPED BY VENUE TWO')).toBeTruthy())
    expect(screen.getByText('SHARED FROM VENUE TWO')).toBeTruthy()
  })

  it('hints to load iVvy spaces, then lists the unmapped ones', async () => {
    setup((call) => {
      if (call.url.startsWith('/api/admin/ivvy/rooms')) {
        return {
          body: {
            rooms: ROOMS,
            spaces: call.url.includes('spaces=1') ? SPACES : null,
            spaceError: null,
          },
        }
      }
      return defaults(call)
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('BALLROOM')).toBeTruthy())
    expect(
      screen.getByText('PRESS LOAD IVVY SPACES TO SEE WHICH SPACES HAVE NO ROOM.'),
    ).toBeTruthy()
    expect(screen.queryAllByTestId('ivvy-unmapped-space')).toHaveLength(0)
    fireEvent.click(screen.getByText('LOAD IVVY SPACES'))
    await waitFor(() => expect(screen.getByText('IVVY SPACES NOT MAPPED')).toBeTruthy())
    const rows = screen.getAllByTestId('ivvy-unmapped-space')
    expect(rows).toHaveLength(1)
    expect(within(rows[0]).getByText('Terrace (#9)')).toBeTruthy()
    expect(within(rows[0]).getByText('CREATE ROOM')).toBeTruthy()
  })

  it('opens the room form from an unmapped space, creates the room and reloads the room map', async () => {
    let created = false
    const calls = setup((call) => {
      if (call.url === '/api/admin/areas' && call.method === 'POST') {
        created = true
        return { status: 201, body: { area: { id: 'a3', name: 'TERRACE ROOM', ivvySpaceId: 9 } } }
      }
      if (call.url.startsWith('/api/admin/ivvy/rooms')) {
        return {
          body: {
            rooms: created
              ? [...ROOMS, { id: 'a3', name: 'TERRACE ROOM', ivvySpaceId: 9, shared: false, colour: '#ff0000' }]
              : ROOMS,
            spaces: call.url.includes('spaces=1') ? SPACES : null,
            spaceError: null,
          },
        }
      }
      return defaults(call)
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('BALLROOM')).toBeTruthy())
    fireEvent.click(screen.getByText('LOAD IVVY SPACES'))
    await waitFor(() => expect(screen.getAllByTestId('ivvy-unmapped-space')).toHaveLength(1))
    fireEvent.click(screen.getByTestId('create-room-9'))

    // Modal opens with the space name prefilled in uppercase and the floor plans loaded.
    expect(screen.getByText('NEW ROOM — SPACE #9')).toBeTruthy()
    expect(screen.getByText('SPACE #9')).toBeTruthy()
    expect((screen.getByPlaceholderText('FUNCTION ROOM') as HTMLInputElement).value).toBe('TERRACE')
    await waitFor(() =>
      expect(screen.getByDisplayValue('NO FLOOR PLAN').querySelector('option[value="p1"]')).toBeTruthy(),
    )
    expect(calls.some((c) => c.method === 'GET' && c.url === '/api/admin/areas?venueId=v1')).toBe(true)

    // Customise every field, then submit.
    fireEvent.change(screen.getByPlaceholderText('FUNCTION ROOM'), { target: { value: 'terrace room' } })
    fireEvent.change(screen.getByPlaceholderText('OPTIONAL'), { target: { value: '80' } })
    fireEvent.change(screen.getByLabelText('Colour'), { target: { value: '#ff0000' } })
    fireEvent.change(screen.getByDisplayValue('NO FLOOR PLAN'), { target: { value: 'p1' } })
    fireEvent.change(screen.getByPlaceholderText('HOW THE ROOM IS SET UP'), { target: { value: 'long tables' } })
    fireEvent.click(screen.getByText('SAVE ROOM'))

    await waitFor(() => expect(screen.getByText('CREATED TERRACE ROOM')).toBeTruthy())
    const post = calls.find((c) => c.url === '/api/admin/areas' && c.method === 'POST')
    expect(post?.body).toEqual({
      venueId: 'v1',
      name: 'TERRACE ROOM',
      colour: '#ff0000',
      capacity: 80,
      floorPlanId: 'p1',
      notes: 'long tables',
      ivvySpaceId: 9,
    })
    expect(screen.queryByText('NEW ROOM — SPACE #9')).toBeNull()
    await waitFor(() => expect(screen.queryAllByTestId('ivvy-unmapped-space')).toHaveLength(0))
    expect(screen.getByText('TERRACE ROOM')).toBeTruthy()
    const roomReloads = calls.filter(
      (c) =>
        c.method === 'GET' &&
        c.url.startsWith('/api/admin/ivvy/rooms') &&
        !c.url.includes('spaces=1'),
    )
    expect(roomReloads).toHaveLength(2)
  })

  it('cancels the new-room form without posting', async () => {
    const calls = setup((call) => {
      if (call.url.startsWith('/api/admin/ivvy/rooms')) {
        return {
          body: {
            rooms: ROOMS,
            spaces: call.url.includes('spaces=1') ? SPACES : null,
            spaceError: null,
          },
        }
      }
      return defaults(call)
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('BALLROOM')).toBeTruthy())
    fireEvent.click(screen.getByText('LOAD IVVY SPACES'))
    await waitFor(() => expect(screen.getAllByTestId('ivvy-unmapped-space')).toHaveLength(1))
    fireEvent.click(screen.getByTestId('create-room-9'))
    expect(screen.getByText('NEW ROOM — SPACE #9')).toBeTruthy()
    fireEvent.click(screen.getByText('CANCEL'))
    expect(screen.queryByText('NEW ROOM — SPACE #9')).toBeNull()
    expect(calls.some((c) => c.url === '/api/admin/areas' && c.method === 'POST')).toBe(false)
    expect(screen.getAllByTestId('ivvy-unmapped-space')).toHaveLength(1)
  })

  it('sends null for untouched optional room fields', async () => {
    const calls = setup((call) => {
      if (call.url === '/api/admin/areas' && call.method === 'POST') {
        return { status: 201, body: { area: { id: 'a3', name: 'TERRACE', ivvySpaceId: 9 } } }
      }
      if (call.url.startsWith('/api/admin/ivvy/rooms')) {
        return {
          body: {
            rooms: ROOMS,
            spaces: call.url.includes('spaces=1') ? SPACES : null,
            spaceError: null,
          },
        }
      }
      return defaults(call)
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('BALLROOM')).toBeTruthy())
    fireEvent.click(screen.getByText('LOAD IVVY SPACES'))
    await waitFor(() => expect(screen.getAllByTestId('ivvy-unmapped-space')).toHaveLength(1))
    fireEvent.click(screen.getByTestId('create-room-9'))
    await waitFor(() =>
      expect(screen.getByDisplayValue('NO FLOOR PLAN').querySelector('option[value="p1"]')).toBeTruthy(),
    )
    // Leave the colour picker untouched — it displays a default swatch but must send null.
    fireEvent.click(screen.getByText('SAVE ROOM'))
    await waitFor(() => expect(screen.getByText('CREATED TERRACE')).toBeTruthy())
    const post = calls.find((c) => c.url === '/api/admin/areas' && c.method === 'POST')
    expect(post?.body).toEqual({
      venueId: 'v1',
      name: 'TERRACE',
      colour: null,
      capacity: null,
      floorPlanId: null,
      notes: null,
      ivvySpaceId: 9,
    })
  })

  it('shows a create-room error inside the modal and keeps it open (409 / 422)', async () => {
    let status = 409
    let error = 'space #9 is already mapped to ballroom'
    setup((call) => {
      if (call.url === '/api/admin/areas' && call.method === 'POST') {
        return { status, body: { error } }
      }
      if (call.url.startsWith('/api/admin/ivvy/rooms')) {
        return {
          body: {
            rooms: ROOMS,
            spaces: call.url.includes('spaces=1') ? SPACES : null,
            spaceError: null,
          },
        }
      }
      return defaults(call)
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('BALLROOM')).toBeTruthy())
    fireEvent.click(screen.getByText('LOAD IVVY SPACES'))
    await waitFor(() => expect(screen.getAllByTestId('ivvy-unmapped-space')).toHaveLength(1))
    fireEvent.click(screen.getByTestId('create-room-9'))
    fireEvent.click(screen.getByText('SAVE ROOM'))

    await waitFor(() =>
      expect(screen.getByText('SPACE #9 IS ALREADY MAPPED TO BALLROOM')).toBeTruthy(),
    )
    // The modal stays open so the cause is actionable.
    expect(screen.getByText('NEW ROOM — SPACE #9')).toBeTruthy()

    // A 422 from the server also surfaces inline in the same modal.
    status = 422
    error = 'unknown floor plan'
    fireEvent.click(screen.getByText('SAVE ROOM'))
    await waitFor(() => expect(screen.getByText('UNKNOWN FLOOR PLAN')).toBeTruthy())
    expect(screen.getByText('NEW ROOM — SPACE #9')).toBeTruthy()
  })

  it('requires a room name in the new-room form without posting', async () => {
    const calls = setup((call) => {
      if (call.url.startsWith('/api/admin/ivvy/rooms')) {
        return {
          body: {
            rooms: ROOMS,
            spaces: call.url.includes('spaces=1') ? SPACES : null,
            spaceError: null,
          },
        }
      }
      return defaults(call)
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('BALLROOM')).toBeTruthy())
    fireEvent.click(screen.getByText('LOAD IVVY SPACES'))
    await waitFor(() => expect(screen.getAllByTestId('ivvy-unmapped-space')).toHaveLength(1))
    fireEvent.click(screen.getByTestId('create-room-9'))
    fireEvent.change(screen.getByPlaceholderText('FUNCTION ROOM'), { target: { value: '   ' } })
    fireEvent.click(screen.getByText('SAVE ROOM'))
    await waitFor(() => expect(screen.getByText('A ROOM NAME IS REQUIRED')).toBeTruthy())
    expect(screen.getByText('NEW ROOM — SPACE #9')).toBeTruthy()
    expect(calls.some((c) => c.url === '/api/admin/areas' && c.method === 'POST')).toBe(false)
  })

  it('shows COMBINED rooms and creates a combination from an unmapped space', async () => {
    const COMBINED = [
      ...ROOMS,
      {
        id: 'a4',
        name: 'RESTAURANT',
        ivvySpaceId: null,
        shared: false,
        colour: null,
        components: [
          { id: 'a1', name: 'BALLROOM' },
          { id: 'a5', name: 'DECK' },
        ],
      },
      { id: 'a5', name: 'DECK', ivvySpaceId: null, shared: false, colour: null, components: [] },
    ]
    const calls = setup((call) => {
      if (call.url.startsWith('/api/admin/ivvy/rooms')) {
        return {
          body: {
            rooms: COMBINED,
            spaces: call.url.includes('spaces=1') ? [{ id: 7, name: 'Ballroom' }, { id: 9, name: 'Terrace' }] : null,
            spaceError: null,
          },
        }
      }
      if (call.url === '/api/admin/areas' && call.method === 'POST') {
        return { status: 201, body: { area: { id: 'a6', name: 'TERRACE' } } }
      }
      return defaults(call)
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('RESTAURANT')).toBeTruthy())
    expect(screen.getByText('COMBINED · BALLROOM + DECK')).toBeTruthy()

    fireEvent.click(screen.getByText('LOAD IVVY SPACES'))
    await waitFor(() => expect(screen.getByTestId('create-combination-9')).toBeTruthy())
    fireEvent.click(screen.getByTestId('create-combination-9'))

    // Name prefilled from the space; the picker offers plain rooms only.
    const nameInput = screen.getByDisplayValue('TERRACE')
    fireEvent.change(nameInput, { target: { value: 'terrace combined' } })
    expect(screen.queryByLabelText('Combine with RESTAURANT')).toBeNull()
    fireEvent.click(screen.getByLabelText('Combine with BALLROOM'))
    fireEvent.click(screen.getByLabelText('Combine with DECK'))
    fireEvent.click(screen.getByText('SAVE COMBINATION'))

    await waitFor(() => expect(screen.getByText('CREATED TERRACE COMBINED')).toBeTruthy())
    const post = calls.find((c) => c.url === '/api/admin/areas' && c.method === 'POST')
    expect(post?.body).toEqual({
      venueId: 'v1',
      name: 'TERRACE COMBINED',
      ivvySpaceId: 9,
      componentAreaIds: ['a1', 'a5'],
    })
  })

  it('shows a create-combination failure inside the modal', async () => {
    const PLAIN = [
      { id: 'a1', name: 'BALLROOM', ivvySpaceId: null, shared: false, colour: null, components: [] },
      { id: 'a5', name: 'DECK', ivvySpaceId: null, shared: false, colour: null, components: [] },
    ]
    setup((call) => {
      if (call.url.startsWith('/api/admin/ivvy/rooms')) {
        return {
          body: {
            rooms: PLAIN,
            spaces: call.url.includes('spaces=1') ? [{ id: 9, name: 'Terrace' }] : null,
            spaceError: null,
          },
        }
      }
      if (call.url === '/api/admin/areas' && call.method === 'POST') {
        return { status: 422, body: { error: 'ROOM INACTIVE — ACTIVATE IT FIRST' } }
      }
      return defaults(call)
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('BALLROOM')).toBeTruthy())
    fireEvent.click(screen.getByText('LOAD IVVY SPACES'))
    await waitFor(() => expect(screen.getByTestId('create-combination-9')).toBeTruthy())
    fireEvent.click(screen.getByTestId('create-combination-9'))
    fireEvent.click(screen.getByLabelText('Combine with BALLROOM'))
    fireEvent.click(screen.getByLabelText('Combine with DECK'))
    fireEvent.click(screen.getByText('SAVE COMBINATION'))

    await waitFor(() =>
      expect(screen.getByText('ROOM INACTIVE — ACTIVATE IT FIRST')).toBeTruthy(),
    )
    // The modal stays open so the cause is actionable.
    expect(screen.getByText('SAVE COMBINATION')).toBeTruthy()
  })

  it('hides CREATE ROOM and CREATE COMBINATION without edit access', async () => {
    setup((call) => {
      if (call.url.startsWith('/api/admin/ivvy/rooms')) {
        return {
          body: {
            rooms: ROOMS,
            spaces: call.url.includes('spaces=1') ? SPACES : null,
            spaceError: null,
          },
        }
      }
      if (call.url.startsWith('/api/admin/ivvy') && call.method === 'GET') {
        return {
          body: {
            venue: { id: 'v1', name: 'VENUE ONE' },
            sourceVenue: null,
            shared: false,
            canEdit: false,
            config: CONFIG,
          },
        }
      }
      return { body: {} }
    })
    render(<IvvySettingsClient role="MANAGER" venueId="v1" />)
    await waitFor(() => expect(screen.getByText('BALLROOM')).toBeTruthy())
    fireEvent.click(screen.getByText('LOAD IVVY SPACES'))
    await waitFor(() => expect(screen.getAllByTestId('ivvy-unmapped-space')).toHaveLength(1))
    expect(screen.queryByText('CREATE ROOM')).toBeNull()
    expect(screen.queryByText('CREATE COMBINATION')).toBeNull()
  })

  it('warns loudly when no booking status is selected', async () => {
    setup((call) => {
      if (call.url.startsWith('/api/admin/ivvy/rooms')) {
        return { body: { rooms: ROOMS, spaces: null, spaceError: null } }
      }
      return {
        body: {
          venue: { id: 'v1', name: 'VENUE ONE' },
          sourceVenue: null,
          shared: false,
          canEdit: true,
          config: { ...CONFIG, includeStatuses: [] },
        },
      }
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v1" />)
    await waitFor(() =>
      expect(
        screen.getByText(
          'NO BOOKING STATUSES SELECTED — NOTHING WILL IMPORT AND EXISTING IVVY CALENDAR ROWS WILL BE REMOVED ON THE NEXT CLEAN SYNC.',
        ),
      ).toBeTruthy(),
    )
  })

  it('is read-only for a shared consumer', async () => {
    setup((call) => {
      if (call.url.startsWith('/api/admin/ivvy/rooms')) {
        return { body: { rooms: ROOMS, spaces: null, spaceError: null } }
      }
      return {
        body: {
          venue: { id: 'v2', name: 'VENUE TWO' },
          sourceVenue: { id: 'v1', name: 'VENUE ONE' },
          shared: true,
          canEdit: false,
          config: CONFIG,
        },
      }
    })
    render(<IvvySettingsClient role="ADMIN" venueId="v2" />)
    await waitFor(() =>
      expect(screen.getByText('SHARED FROM VENUE ONE — CREDENTIALS AND SYNC SETTINGS ARE READ-ONLY HERE.')).toBeTruthy(),
    )
    expect(screen.queryByText('SAVE CONNECTION')).toBeNull()
    // The consumer can still test and sync into its own calendar.
    expect(screen.getByText('SYNC NOW')).toBeTruthy()
    expect(screen.getByText('TEST CONNECTION')).toBeTruthy()
  })
})
