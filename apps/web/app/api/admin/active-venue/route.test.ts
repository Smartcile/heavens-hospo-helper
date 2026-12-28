import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession } = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn(), findFirst: vi.fn() },
  },
  getServerSession: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))

import { GET, POST } from './route'
import { ACTIVE_VENUE_COOKIE, ALL_VENUES } from '@/lib/active-venue'

const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }

function get(cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = `${ACTIVE_VENUE_COOKIE}=${cookie}`
  return new NextRequest('http://localhost/api/admin/active-venue', { headers })
}

function post(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/active-venue', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function setCookieHeaders(res: { headers: Headers }): string[] {
  const headers = res.headers as Headers & { getSetCookie?: () => string[] }
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie()
  const raw = headers.get('set-cookie') ?? ''
  return raw ? raw.split(/,(?=\s*[A-Za-z0-9_-]+=)/) : []
}

/** Assert the fresh root-path cookie AND the legacy /admin expiry, exactly. */
function expectActiveVenueCookies(res: { headers: Headers }, value: string) {
  const headers = setCookieHeaders(res)
  const fresh = headers.find((c) => c.startsWith(`admin-active-venue=${value};`))
  expect(fresh).toBeDefined()
  // `Path=/` exactly — `/Path=\/;?/` would also match the legacy `/admin`.
  expect(fresh?.split('; ')).toContain('Path=/')
  expect(fresh?.split('; ').some((part) => part.startsWith('Path=/admin'))).toBe(false)

  const legacy = headers.find((c) => c.startsWith('admin-active-venue=;'))
  expect(legacy).toBeDefined()
  expect(legacy?.split('; ')).toContain('Path=/admin')
  expect(legacy?.split('; ')).toContain('Max-Age=0')
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  prisma.venue.findUnique.mockResolvedValue({ id: 'v2', name: 'VENUE TWO' })
  prisma.venue.findFirst.mockResolvedValue({ id: 'v2' })
})

describe('GET /api/admin/active-venue', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(get())).status).toBe(401)
  })

  it('returns the stored ALL scope with no venue', async () => {
    const res = await GET(get(ALL_VENUES))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ mode: 'ALL', venueId: null, venueName: null })
    expect(prisma.venue.findUnique).not.toHaveBeenCalled()
  })

  it('returns the stored venue plus its name', async () => {
    const res = await GET(get('v2'))
    const body = await res.json()
    expect(body).toEqual({ mode: 'VENUE', venueId: 'v2', venueName: 'VENUE TWO' })
  })

  it('expires the legacy /admin cookie on read', async () => {
    const res = await GET(get('v2'))
    const headers = setCookieHeaders(res)
    const legacy = headers.find((c) => c.startsWith('admin-active-venue=;'))
    expect(legacy).toBeDefined()
    expect(legacy?.split('; ')).toContain('Path=/admin')
    expect(legacy?.split('; ')).toContain('Max-Age=0')
  })

  it("resolves a manager's unusable cookie to their home venue", async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.venue.findUnique.mockResolvedValue({ id: 'v1', name: 'HOME' })
    const res = await GET(get('v9'))
    expect(await res.json()).toEqual({ mode: 'VENUE', venueId: 'v1', venueName: 'HOME' })
  })
})

describe('POST /api/admin/active-venue', () => {
  it('writes ALL for an admin with an exact Path=/ and expires the legacy /admin cookie', async () => {
    const res = await POST(post({ mode: 'ALL' }))
    expect(res.status).toBe(200)
    expect(res.cookies.get(ACTIVE_VENUE_COOKIE)?.value).toBe(ALL_VENUES)
    expect(res.cookies.get(ACTIVE_VENUE_COOKIE)?.path).toBe('/')
    expectActiveVenueCookies(res, ALL_VENUES)
  })

  it('writes a validated venue for an admin', async () => {
    const res = await POST(post({ mode: 'VENUE', venueId: 'v2' }))
    expect(res.status).toBe(200)
    expect(res.cookies.get(ACTIVE_VENUE_COOKIE)?.value).toBe('v2')
    expectActiveVenueCookies(res, 'v2')
  })

  it('accepts the legacy venueId payload', async () => {
    const res = await POST(post({ venueId: 'v2' }))
    expect(res.cookies.get(ACTIVE_VENUE_COOKIE)?.value).toBe('v2')
  })

  it('refuses a venue outside the accessible venues', async () => {
    const res = await POST(post({ mode: 'VENUE', venueId: 'v9' }))
    expect(res.status).toBe(403)
    expect(res.cookies.get(ACTIVE_VENUE_COOKIE)).toBeUndefined()
  })

  it('refuses ALL VENUES for a single-venue manager', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(post({ mode: 'ALL' }))
    expect(res.status).toBe(403)
    expect(res.cookies.get(ACTIVE_VENUE_COOKIE)).toBeUndefined()
  })

  it('allows ALL VENUES for a multi-venue manager (#631)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const res = await POST(post({ mode: 'ALL' }))
    expect(res.status).toBe(200)
    expect(res.cookies.get(ACTIVE_VENUE_COOKIE)?.value).toBe(ALL_VENUES)
  })

  it('lets a multi-venue manager persist one of their venues', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const res = await POST(post({ mode: 'VENUE', venueId: 'v2' }))
    expect(res.status).toBe(200)
    expect(res.cookies.get(ACTIVE_VENUE_COOKIE)?.value).toBe('v2')
  })

  it('refuses a manager venue they do not hold', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    const res = await POST(post({ mode: 'VENUE', venueId: 'v2' }))
    expect(res.status).toBe(403)
  })
})
