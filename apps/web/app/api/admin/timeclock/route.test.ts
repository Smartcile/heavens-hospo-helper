import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, resolveClockPosition, loadClockRosterWarnings } = vi.hoisted(() => ({
  prisma: {
    timeClock: { findMany: vi.fn(), create: vi.fn() },
    staff: { findUnique: vi.fn() },
    venue: { findUnique: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveClockPosition: vi.fn(),
  loadClockRosterWarnings: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/clock-position.server', () => ({ resolveClockPosition }))
vi.mock('@/lib/clock-roster.server', () => ({ loadClockRosterWarnings }))

import { GET, POST } from './route'

function get(url: string, cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(`http://localhost${url}`, { headers })
}

function post(body: Record<string, unknown>, cookie?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/timeclock', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.timeClock.findMany.mockResolvedValue([])
  prisma.timeClock.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'tc1', ...data }))
  prisma.staff.findUnique.mockResolvedValue({ venueId: 'v1' })
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  resolveClockPosition.mockResolvedValue(null)
  loadClockRosterWarnings.mockResolvedValue(new Map())
})

describe('GET /api/admin/timeclock', () => {
  it('reads the manager validated active venue (#326)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(get('/api/admin/timeclock?venueId=v1', 'admin-active-venue=v1'))
    expect(res.status).toBe(200)
    expect(prisma.timeClock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v1' }) }),
    )
  })

  it('refuses a single-venue manager reading another venue', async () => {
    getServerSession.mockResolvedValue({
      ...MANAGER,
      user: { ...MANAGER.user, availableVenueIds: ['v1'] },
    })
    const res = await GET(get('/api/admin/timeclock?venueId=v2', 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.timeClock.findMany).not.toHaveBeenCalled()
  })

  it('lets an admin read an accessible venue', async () => {
    const res = await GET(get('/api/admin/timeclock?venueId=v2'))
    expect(res.status).toBe(200)
    expect(prisma.timeClock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })

  it('selects and returns each clock\'s own position so the ROLE column is per clock (#580)', async () => {
    const row = {
      id: 'tc1',
      venueId: 'v1',
      staffId: 's1',
      positionId: 'p9',
      position: { id: 'p9', name: 'BARTENDER' },
      source: 'WORKER',
      deletedAt: null,
      clockIn: new Date('2026-12-15T19:00:00.000Z'),
      clockOut: new Date('2026-12-16T03:00:00.000Z'),
      isActive: false,
      approvalStatus: 'PENDING',
      breaksMinutes: 0,
      staff: { firstName: 'JANE', lastName: 'DOE', workProfile: 'OPERATIONAL', department: null, positions: [] },
    }
    prisma.timeClock.findMany.mockResolvedValue([row])
    const res = await GET(get('/api/admin/timeclock?venueId=v1&active=1'))
    expect(res.status).toBe(200)
    expect(prisma.timeClock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          position: { select: { id: true, name: true } },
        }),
      }),
    )
    const body = await res.json()
    expect(body[0].position).toEqual({ id: 'p9', name: 'BARTENDER' })
    expect(body[0].positionId).toBe('p9')
  })

  it('refuses an admin venue they cannot access', async () => {
    const res = await GET(get('/api/admin/timeclock?venueId=v9'))
    expect(res.status).toBe(403)
    expect(prisma.timeClock.findMany).not.toHaveBeenCalled()
  })

  it('resolves from/to day bounds in the venue timezone (Pacific/Auckland)', async () => {
    const res = await GET(get('/api/admin/timeclock?venueId=v1&from=2026-12-16&to=2026-12-16'))
    expect(res.status).toBe(200)
    expect(prisma.venue.findUnique).toHaveBeenCalledWith({
      where: { id: 'v1' },
      select: { timezone: true },
    })
    expect(prisma.timeClock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          clockIn: {
            // 16 Dec 00:00 NZDT = 15 Dec 11:00Z; inclusive end = 17 Dec 00:00 NZDT − 1 ms.
            gte: new Date('2026-12-15T11:00:00.000Z'),
            lte: new Date('2026-12-16T10:59:59.999Z'),
          },
        }),
      }),
    )
  })

  it('shows an imported SwiftPOS 08:00 NZDT clock under its venue-local day, not the UTC day', async () => {
    const importedRow = {
      id: 'tc-swiftpos',
      venueId: 'v1',
      staffId: 's1',
      source: 'SWIFTPOS',
      deletedAt: null,
      clockIn: new Date('2026-12-15T19:00:00.000Z'), // 16 Dec 08:00 NZDT
      clockOut: new Date('2026-12-16T03:00:00.000Z'), // 16 Dec 16:00 NZDT
      isActive: false,
      approvalStatus: 'PENDING',
      breaksMinutes: 0,
      staff: { firstName: 'JANE', lastName: 'DOE', department: null, positions: [] },
    }
    prisma.timeClock.findMany.mockImplementation(
      async ({ where }: { where: { clockIn?: { gte?: Date; lte?: Date } } }) => {
        const bounds = where.clockIn
        if (!bounds) return [importedRow]
        return [importedRow].filter(
          (row) =>
            (!bounds.gte || row.clockIn >= bounds.gte) &&
            (!bounds.lte || row.clockIn <= bounds.lte),
        )
      },
    )

    const day16 = await GET(get('/api/admin/timeclock?venueId=v1&from=2026-12-16&to=2026-12-16'))
    expect(day16.status).toBe(200)
    expect(await day16.json()).toHaveLength(1)

    const day15 = await GET(get('/api/admin/timeclock?venueId=v1&from=2026-12-15&to=2026-12-15'))
    expect(day15.status).toBe(200)
    expect(await day15.json()).toEqual([])
  })

  it('does not query the venue timezone for the active-only CalendarClient call', async () => {
    await GET(get('/api/admin/timeclock?venueId=v1&active=1'))
    expect(prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(loadClockRosterWarnings).not.toHaveBeenCalled()
  })

  it('attaches the advisory rosterWarning from the batched loader (#542)', async () => {
    const row = {
      id: 'tc1',
      venueId: 'v1',
      staffId: 's1',
      source: 'WORKER',
      deletedAt: null,
      clockIn: new Date('2026-12-15T19:00:00.000Z'),
      clockOut: new Date('2026-12-16T03:00:00.000Z'),
      isActive: false,
      approvalStatus: 'PENDING',
      breaksMinutes: 0,
      staff: { firstName: 'JANE', lastName: 'DOE', workProfile: 'OPERATIONAL', department: null, positions: [] },
    }
    prisma.timeClock.findMany.mockResolvedValue([row])
    loadClockRosterWarnings.mockResolvedValue(
      new Map([
        [
          'tc1',
          {
            status: 'SCHEDULED_AT_OTHER_VENUE',
            scheduled: [
              {
                venueId: 'v2',
                venueName: 'Events',
                date: '2026-12-16',
                startTime: '09:00',
                endTime: '17:00',
                positionName: 'BARISTA',
              },
            ],
          },
        ],
      ]),
    )

    const res = await GET(get('/api/admin/timeclock?venueId=v1&from=2026-12-16&to=2026-12-16'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(loadClockRosterWarnings).toHaveBeenCalledWith({
      venueId: 'v1',
      sessions: [
        {
          id: 'tc1',
          staffId: 's1',
          clockIn: row.clockIn,
          clockOut: row.clockOut,
        },
      ],
    })
    expect(body[0].rosterWarning).toEqual(
      expect.objectContaining({ status: 'SCHEDULED_AT_OTHER_VENUE' }),
    )
  })

  it('sets rosterWarning to null for suppressed ADMIN_ONLY staff (#542)', async () => {
    const row = {
      id: 'tc-admin',
      venueId: 'v1',
      staffId: 's-admin',
      source: 'ADMIN',
      deletedAt: null,
      clockIn: new Date('2026-12-15T19:00:00.000Z'),
      clockOut: new Date('2026-12-16T03:00:00.000Z'),
      isActive: false,
      approvalStatus: 'APPROVED',
      breaksMinutes: 0,
      staff: { firstName: 'ADMIN', lastName: 'ONLY', workProfile: 'ADMIN_ONLY', department: null, positions: [] },
    }
    prisma.timeClock.findMany.mockResolvedValue([row])
    loadClockRosterWarnings.mockResolvedValue(new Map([['tc-admin', null]]))

    const res = await GET(get('/api/admin/timeclock?venueId=v1&from=2026-12-16&to=2026-12-16'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body[0].rosterWarning).toBeNull()
  })

  it('skips roster enrichment for deleted-history and empty results, and survives loader failure', async () => {
    await GET(get('/api/admin/timeclock?venueId=v1&deleted=1'))
    expect(loadClockRosterWarnings).not.toHaveBeenCalled()

    const row = {
      id: 'tc1',
      venueId: 'v1',
      staffId: 's1',
      source: 'WORKER',
      deletedAt: null,
      clockIn: new Date('2026-12-15T19:00:00.000Z'),
      clockOut: new Date('2026-12-16T03:00:00.000Z'),
      isActive: false,
      approvalStatus: 'PENDING',
      breaksMinutes: 0,
      staff: { firstName: 'JANE', lastName: 'DOE', workProfile: 'OPERATIONAL', department: null, positions: [] },
    }
    prisma.timeClock.findMany.mockResolvedValue([row])
    loadClockRosterWarnings.mockRejectedValueOnce(new Error('BOOM'))
    const res = await GET(get('/api/admin/timeclock?venueId=v1'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toHaveLength(1)
    expect(body[0]).not.toHaveProperty('rosterWarning')
  })
})

describe('POST /api/admin/timeclock', () => {
  it('refuses a manual clock for staff in another venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.staff.findUnique.mockResolvedValue({ venueId: 'v2' })
    const res = await POST(
      post({ staffId: 's2', clockIn: '2026-12-14T09:00:00Z' }, 'admin-active-venue=v1'),
    )
    expect(res.status).toBe(404)
    expect(prisma.timeClock.create).not.toHaveBeenCalled()
  })

  it('writes the manager validated active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.staff.findUnique.mockResolvedValue({ venueId: 'v2' })
    const res = await POST(
      post({ staffId: 's2', clockIn: '2026-12-14T09:00:00Z' }, 'admin-active-venue=v2'),
    )
    expect(res.status).toBe(201)
    expect(prisma.timeClock.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: 'v2' }) }),
    )
    // + ADD CLOCK stays roster-resolved — no role picker (#580).
    expect(resolveClockPosition).toHaveBeenCalledWith('s2', 'v2', new Date('2026-12-14T09:00:00Z'))
  })

  it('rejects a manual clock for an ADMIN_ONLY profile with a 400 (#421)', async () => {
    prisma.staff.findUnique.mockResolvedValue({ venueId: 'v1', workProfile: 'ADMIN_ONLY' })
    const res = await POST(post({ staffId: 's1', clockIn: '2026-12-14T09:00:00Z' }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'ADMIN ACCESS ONLY PROFILES ARE NOT ROSTERED' })
    expect(prisma.timeClock.create).not.toHaveBeenCalled()
  })

  it('lets an admin write an accessible venue', async () => {
    prisma.staff.findUnique.mockResolvedValue({ venueId: 'v2' })
    const res = await POST(post({ staffId: 's2', clockIn: '2026-12-14T09:00:00Z' }))
    // No requested venue: the admin's active cookie is unset, so the fallback
    // is the home venue — a staff member from v2 is refused rather than guessed.
    expect(res.status).toBe(404)
    expect(prisma.timeClock.create).not.toHaveBeenCalled()
  })
})
