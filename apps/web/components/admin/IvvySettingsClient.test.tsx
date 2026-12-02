import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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
  { id: 'a2', name: 'SHARED', ivvySpaceId: null, shared: true, colour: null },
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
    await waitFor(() => expect(screen.getAllByRole('combobox').length).toBe(2))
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
