import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { VenueSharingClient } from './VenueSharingClient'

const SUMMARY = {
  venueId: 'v1',
  venueName: 'ONE',
  status: 'ACTIVE',
  sharingEnabled: true,
  scopes: { staff: true, products: false, rooms: true, woo: true, ivvy: true, swiftpos: false, location: false },
  outgoing: [
    {
      direction: 'OUTGOING',
      scope: 'PRODUCTS',
      venueId: 'v2',
      venueName: 'TWO',
      itemCount: 3,
      activeCount: 3,
      status: 'SCOPE_OFF',
      lastAction: 'GRANT',
      lastActionAt: '2026-12-10T09:00:00.000Z',
      lastActorName: 'ADMIN',
    },
  ],
  incoming: [
    {
      direction: 'INCOMING',
      scope: 'ROOMS',
      venueId: 'v2',
      venueName: 'TWO',
      itemCount: 2,
      activeCount: 0,
      status: 'MUTED',
      lastAction: 'MUTE',
      lastActionAt: '2026-12-10T10:00:00.000Z',
      lastActorName: 'ADMIN',
    },
    {
      direction: 'INCOMING',
      scope: 'STAFF',
      venueId: 'v3',
      venueName: 'THREE',
      itemCount: 1,
      activeCount: 1,
      status: 'ACTIVE',
      lastAction: 'GRANT',
      lastActionAt: '2026-12-10T11:00:00.000Z',
      lastActorName: 'ADMIN',
    },
    {
      direction: 'INCOMING',
      scope: 'WOO',
      venueId: 'v4',
      venueName: 'FOUR',
      itemCount: 1,
      activeCount: 1,
      status: 'ACTIVE',
      lastAction: 'GRANT',
      lastActionAt: '2026-12-10T12:00:00.000Z',
      lastActorName: 'ADMIN',
    },
  ],
  incomingGrants: [
    {
      id: 'g1',
      sourceVenueId: 'v2',
      sourceVenueName: 'TWO',
      scope: 'ROOMS',
      itemCount: 2,
      actorName: 'ADMIN',
      createdAt: '2026-12-10T10:00:00.000Z',
    },
  ],
  audit: [
    {
      id: 'a1',
      scope: 'ROOMS',
      action: 'MUTE',
      sourceVenueId: 'v2',
      sourceVenueName: 'TWO',
      targetVenueId: 'v1',
      targetVenueName: 'ONE',
      itemCount: 2,
      reason: null,
      actorName: 'ADMIN',
      createdAt: '2026-12-10T10:00:00.000Z',
    },
  ],
}

const VENUES = [
  { id: 'v1', name: 'ONE', sharedWooVenueId: null, sharedIvvyVenueId: null },
  { id: 'v2', name: 'TWO', sharedWooVenueId: null, sharedIvvyVenueId: null },
]

function jsonResponse(body: unknown, ok = true) {
  return Promise.resolve({ ok, json: async () => body } as Response)
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  window.sessionStorage.clear()
  fetchMock = vi.fn((url: string) => {
    if (url.startsWith('/api/admin/venue-shares?')) return jsonResponse(SUMMARY)
    if (url === '/api/admin/venues') return jsonResponse(VENUES)
    return jsonResponse(SUMMARY)
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('VenueSharingClient', () => {
  it('lists outgoing and incoming shares with counts and status', async () => {
    render(<VenueSharingClient venueId="v1" />)
    await screen.findByText('SHARING')
    expect(screen.getByText('OUTGOING')).toBeTruthy()
    expect(screen.getByText('INCOMING')).toBeTruthy()
    expect(screen.getAllByText('TWO').length).toBeGreaterThan(0)
    expect(screen.getByText('SCOPE OFF')).toBeTruthy()
    expect(screen.getByText('MUTED')).toBeTruthy()
    expect(screen.getByText('3')).toBeTruthy()
  })

  it('revokes an outgoing share through the action route', async () => {
    render(<VenueSharingClient venueId="v1" />)
    await screen.findByText('SHARING')
    fireEvent.click(screen.getAllByRole('button', { name: 'REVOKE' })[0])
    await waitFor(() => {
      const post = fetchMock.mock.calls.find((call) => call[1]?.method === 'POST')
      expect(post).toBeTruthy()
      const body = JSON.parse((post as [string, { body: string }])[1].body)
      expect(body).toMatchObject({
        venueId: 'v1',
        direction: 'OUTGOING',
        scope: 'PRODUCTS',
        otherVenueId: 'v2',
        action: 'REVOKE',
      })
    })
  })

  it('saves the master gate and per-scope switches', async () => {
    render(<VenueSharingClient venueId="v1" />)
    await screen.findByText('SHARING')
    fireEvent.click(screen.getByRole('button', { name: /PRODUCTS OFF/ }))
    fireEvent.click(screen.getByRole('button', { name: 'SAVE SHARING' }))
    await waitFor(() => {
      const put = fetchMock.mock.calls.find((call) => call[1]?.method === 'PUT')
      expect(put).toBeTruthy()
      const body = JSON.parse((put as [string, { body: string }])[1].body)
      expect(body).toMatchObject({
        venueId: 'v1',
        sharingEnabled: true,
        scopes: { products: true, staff: true, rooms: true, woo: true, ivvy: true },
      })
    })
  })

  it('shows the audit trail', async () => {
    render(<VenueSharingClient venueId="v1" />)
    await screen.findByText('AUDIT')
    expect(screen.getByText('MUTE')).toBeTruthy()
    expect(screen.getAllByText('2').length).toBeGreaterThan(0)
  })

  it('labels incoming STAFF as REVOKE and incoming WOO as DETACH (no fake mute)', async () => {
    render(<VenueSharingClient venueId="v1" />)
    await screen.findByText('SHARING')
    expect(screen.getAllByRole('button', { name: 'REVOKE' }).length).toBeGreaterThanOrEqual(2)
    expect(screen.getByRole('button', { name: 'DETACH' })).toBeTruthy()
  })

  it('shows SWIFTPOS and LOCATION toggles (default OFF) and saves them (#423)', async () => {
    render(<VenueSharingClient venueId="v1" />)
    await screen.findByText('SHARING')
    expect(screen.getByRole('button', { name: /SWIFTPOS OFF/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /LOCATION OFF/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /SWIFTPOS OFF/ }))
    fireEvent.click(screen.getByRole('button', { name: 'SAVE SHARING' }))
    await waitFor(() => {
      const put = fetchMock.mock.calls.find((call) => call[1]?.method === 'PUT')
      const body = JSON.parse((put as [string, { body: string }])[1].body)
      expect(body).toMatchObject({
        venueId: 'v1',
        scopes: { swiftpos: true, location: false },
      })
    })
  })

  it('saves SWIFTPOS and LOCATION source pointers through the venue PUT (#423)', async () => {
    render(<VenueSharingClient venueId="v1" />)
    await screen.findByText('SHARING')
    const comboboxes = screen.getAllByRole('combobox')
    // Source selectors render WOO, IVVY, SWIFTPOS, LOCATION in order.
    fireEvent.change(comboboxes[2], { target: { value: 'v2' } })
    fireEvent.change(comboboxes[3], { target: { value: 'v2' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE SWIFTPOS SOURCE' }))
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        (call) => call[1]?.method === 'PUT' && String(call[0]).includes('/api/admin/venues/v1'),
      )
      expect(put).toBeTruthy()
      const body = JSON.parse((put as [string, { body: string }])[1].body)
      expect(body).toEqual({ sharedSwiftPosVenueId: 'v2' })
    })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE LOCATION SOURCE' }))
    await waitFor(() => {
      const puts = fetchMock.mock.calls.filter(
        (call) => call[1]?.method === 'PUT' && String(call[0]).includes('/api/admin/venues/v1'),
      )
      const body = JSON.parse((puts[puts.length - 1] as [string, { body: string }])[1].body)
      expect(body).toEqual({ sharedLocationVenueId: 'v2' })
    })
  })

  it('shows the FTP toggle (default OFF), FTP source selector and detaches incoming FTP (#424)', async () => {
    const withFtp = {
      ...SUMMARY,
      scopes: { ...SUMMARY.scopes, ftp: false },
      incoming: [
        ...SUMMARY.incoming,
        {
          direction: 'INCOMING',
          scope: 'FTP',
          venueId: 'v7',
          venueName: 'SEVEN',
          itemCount: 1,
          activeCount: 1,
          status: 'ACTIVE',
          lastAction: 'GRANT',
          lastActionAt: '2026-12-10T15:00:00.000Z',
          lastActorName: 'ADMIN',
        },
      ],
    }
    const venuesWithFtp = [
      { ...VENUES[0], sharedFtpVenueId: null },
      { ...VENUES[1], sharedFtpVenueId: null },
    ]
    fetchMock.mockImplementation((url: string) => {
      if (url.startsWith('/api/admin/venue-shares?')) return jsonResponse(withFtp)
      if (url === '/api/admin/venues') return jsonResponse(venuesWithFtp)
      return jsonResponse(withFtp)
    })
    render(<VenueSharingClient venueId="v1" />)
    await screen.findByText('SHARING')
    expect(screen.getByRole('button', { name: /FREE THE PARKING OFF/ })).toBeTruthy()
    expect(screen.getAllByRole('combobox')).toHaveLength(5)
    expect(screen.getAllByRole('button', { name: 'DETACH' }).length).toBe(2)

    fireEvent.click(screen.getByRole('button', { name: /FREE THE PARKING OFF/ }))
    fireEvent.click(screen.getByRole('button', { name: 'SAVE SHARING' }))
    await waitFor(() => {
      const put = fetchMock.mock.calls.find((call) => call[1]?.method === 'PUT')
      expect(put).toBeTruthy()
      const body = JSON.parse((put as [string, { body: string }])[1].body)
      expect(body).toMatchObject({ venueId: 'v1', scopes: { ftp: true } })
    })

    const combos = screen.getAllByRole('combobox')
    fireEvent.change(combos[4], { target: { value: 'v2' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE FTP SOURCE' }))
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        (call) => call[1]?.method === 'PUT' && String(call[0]).includes('/api/admin/venues/v1'),
      )
      expect(put).toBeTruthy()
      const body = JSON.parse((put as [string, { body: string }])[1].body)
      expect(body).toEqual({ sharedFtpVenueId: 'v2' })
    })
  })

  it('labels incoming SWIFTPOS and LOCATION shares as DETACH (#423)', async () => {
    const withNew = {
      ...SUMMARY,
      incoming: [
        ...SUMMARY.incoming,
        {
          direction: 'INCOMING',
          scope: 'SWIFTPOS',
          venueId: 'v5',
          venueName: 'FIVE',
          itemCount: 1,
          activeCount: 1,
          status: 'ACTIVE',
          lastAction: 'GRANT',
          lastActionAt: '2026-12-10T13:00:00.000Z',
          lastActorName: 'ADMIN',
        },
        {
          direction: 'INCOMING',
          scope: 'LOCATION',
          venueId: 'v6',
          venueName: 'SIX',
          itemCount: 1,
          activeCount: 1,
          status: 'ACTIVE',
          lastAction: 'GRANT',
          lastActionAt: '2026-12-10T14:00:00.000Z',
          lastActorName: 'ADMIN',
        },
      ],
    }
    fetchMock.mockImplementation((url: string) => {
      if (url.startsWith('/api/admin/venue-shares?')) return jsonResponse(withNew)
      if (url === '/api/admin/venues') return jsonResponse(VENUES)
      return jsonResponse(withNew)
    })
    render(<VenueSharingClient venueId="v1" />)
    await screen.findByText('SHARING')
    expect(screen.getAllByRole('button', { name: 'DETACH' }).length).toBe(3)
  })

  it('groups what is shared with us by source venue with live counts and muted states (#455)', async () => {
    render(<VenueSharingClient venueId="v1" />)
    await screen.findByText('SHARED WITH US')
    // Two active groups (FOUR, THREE), each one live share / one item.
    expect(screen.getAllByText(/1 LIVE SHARE · 1 ITEM/).length).toBe(2)
    expect(screen.getByText('STAFF · 1 LIVE')).toBeTruthy()
    expect(screen.getByText('WOOCOMMERCE · 1 LIVE')).toBeTruthy()
    // TWO is muted: headline counts live only, muted row still visible.
    expect(screen.getByText('0 LIVE SHARES · 0 ITEMS')).toBeTruthy()
    expect(screen.getByText('ROOMS · MUTED')).toBeTruthy()
    expect(screen.getByText('SOURCE MUTED')).toBeTruthy()
    // Active groups sort before the muted group.
    const headings = screen.getAllByText(/^(FOUR|THREE|TWO)$/).map((el) => el.textContent)
    expect(headings.slice(0, 3)).toEqual(['FOUR', 'THREE', 'TWO'])
  })

  it('shows a disabled source group clearly (#455)', async () => {
    const withDisabled = {
      ...SUMMARY,
      incomingGrants: [],
      incoming: [
        ...SUMMARY.incoming,
        {
          direction: 'INCOMING',
          scope: 'IVVY',
          venueId: 'v5',
          venueName: 'FIVE',
          itemCount: 1,
          activeCount: 1,
          status: 'SOURCE_DISABLED',
          lastAction: 'GRANT',
          lastActionAt: '2026-12-10T13:00:00.000Z',
          lastActorName: 'ADMIN',
        },
      ],
    }
    fetchMock.mockImplementation((url: string) => {
      if (url.startsWith('/api/admin/venue-shares?')) return jsonResponse(withDisabled)
      if (url === '/api/admin/venues') return jsonResponse(VENUES)
      return jsonResponse(withDisabled)
    })
    render(<VenueSharingClient venueId="v1" />)
    await screen.findByText('SHARED WITH US')
    expect(screen.getAllByText('SOURCE DISABLED').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('IVVY · SOURCE DISABLED')).toBeTruthy()
    expect(screen.queryByText('NEW SHARES')).toBeNull()
  })

  it('renders the recent-share call-out and dismisses it for the session (#455)', async () => {
    const first = render(<VenueSharingClient venueId="v1" />)
    await screen.findByText('NEW SHARES')
    const callout = screen.getByText(/TWO SHARED 2 ROOMS WITH YOU/)
    expect(callout.textContent).toContain('10-12-2026')
    expect(callout.textContent).toContain('BY ADMIN')

    fireEvent.click(screen.getByRole('button', { name: 'DISMISS' }))
    await waitFor(() => expect(screen.queryByText('NEW SHARES')).toBeNull())
    expect(Object.keys(window.sessionStorage).some((key) => key.includes('v1') && key.includes('g1'))).toBe(true)

    // A fresh mount in the same session stays dismissed.
    first.unmount()
    render(<VenueSharingClient venueId="v1" />)
    await screen.findByText('SHARED WITH US')
    await waitFor(() => expect(screen.queryByText('NEW SHARES')).toBeNull())
  })

  it('shows the call-out again when a newer grant arrives (#455)', async () => {
    const dismissedOld = {
      ...SUMMARY,
      incomingGrants: [
        {
          id: 'g2',
          sourceVenueId: 'v3',
          sourceVenueName: 'THREE',
          scope: 'STAFF',
          itemCount: 1,
          actorName: 'ADMIN',
          createdAt: '2026-12-11T10:00:00.000Z',
        },
        ...(SUMMARY.incomingGrants ?? []),
      ],
    }
    window.sessionStorage.setItem('hospo-venue-sharing-grants-dismissed:v1:g1', '1')
    fetchMock.mockImplementation((url: string) => {
      if (url.startsWith('/api/admin/venue-shares?')) return jsonResponse(dismissedOld)
      if (url === '/api/admin/venues') return jsonResponse(VENUES)
      return jsonResponse(dismissedOld)
    })
    render(<VenueSharingClient venueId="v1" />)
    await screen.findByText('NEW SHARES')
    expect(screen.getByText(/THREE SHARED 1 STAFF MEMBER WITH YOU/)).toBeTruthy()
    expect(screen.getByText(/TWO SHARED 2 ROOMS WITH YOU/)).toBeTruthy()
  })
})
