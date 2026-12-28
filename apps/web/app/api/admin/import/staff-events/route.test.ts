import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    department: { findMany: vi.fn() },
    section: { findMany: vi.fn() },
    position: { findMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    staffEvent: { findMany: vi.fn(), create: vi.fn() },
    staffEventInvite: { findMany: vi.fn(), updateMany: vi.fn(), upsert: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))

import { GET, POST } from './route'

const getReq = (url = 'http://localhost/api/admin/import/staff-events') => ({ nextUrl: new URL(url) } as unknown as NextRequest)
const cookieReq = (url: string, cookie: string) => new NextRequest(url, { headers: { cookie } })
const postReq = (body: unknown, cookie?: string) =>
  new NextRequest('http://localhost/api/admin/import/staff-events', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  })

function row(overrides: Record<string, unknown> = {}) {
  return {
    action: 'CREATE',
    values: {
      title: 'TEAM BRIEFING',
      date: '2026-11-12',
      startTime: '18:00',
      endTime: '20:00',
      allDay: false,
      location: 'FUNCTION ROOM',
      description: 'Monthly briefing.',
      attendanceRequired: true,
      allowMaybe: true,
      requireDeclineReason: false,
      audienceKind: 'DEPARTMENT',
      audienceName: 'KITCHEN',
    },
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
  })
  guardAccess.mockResolvedValue(null)
  prisma.department.findMany.mockResolvedValue([{ id: 'd1', name: 'KITCHEN' }])
  prisma.section.findMany.mockResolvedValue([])
  prisma.position.findMany.mockResolvedValue([])
  prisma.staff.findMany.mockResolvedValue([{ id: 'a', departmentId: 'd1', sections: [], positions: [] }])
  prisma.staffEvent.findMany.mockResolvedValue([{ id: 'e9', title: 'OLD BRIEFING', startsAt: new Date('2026-10-01T09:00:00Z') }])
  prisma.staffEvent.create.mockResolvedValue({
    id: 'e1', venueId: 'v1', title: 'TEAM BRIEFING', description: 'Monthly briefing.', location: 'FUNCTION ROOM',
    startsAt: new Date('2026-11-12T18:00:00Z'), endsAt: new Date('2026-11-12T20:00:00Z'),
    allDay: false, attendanceRequired: true, status: 'DRAFT',
  })
  prisma.staffEventInvite.findMany.mockResolvedValue([])
  prisma.staffEventInvite.updateMany.mockResolvedValue({ count: 0 })
  prisma.staffEventInvite.upsert.mockResolvedValue({})
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma))
})

describe('GET /api/admin/import/staff-events', () => {
  it('returns audience refs and existing events keyed by title and date', async () => {
    const res = await GET(getReq())
    const data = await res.json()
    expect(data.departments).toEqual([{ id: 'd1', name: 'KITCHEN' }])
    expect(data.events).toEqual([{ id: 'e9', name: 'OLD BRIEFING|2026-10-01' }])
  })

  it('locks a manager to their own venue', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'vm' } })
    await GET(getReq('http://localhost/api/admin/import/staff-events?venueId=other'))
    expect(prisma.department.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ venueId: 'vm' }) }))
  })

  it('returns 400 VENUE_REQUIRED under ALL VENUES', async () => {
    const res = await GET(
      cookieReq('http://localhost/api/admin/import/staff-events', 'admin-active-venue=all'),
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'SELECT A VENUE IN THE LEFT PANEL',
      code: 'VENUE_REQUIRED',
    })
    expect(prisma.department.findMany).not.toHaveBeenCalled()
  })

  it('uses a manager’s validated active venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'MANAGER', venueId: 'vm', availableVenueIds: ['vm', 'v2'] },
    })
    await GET(
      cookieReq('http://localhost/api/admin/import/staff-events?venueId=other', 'admin-active-venue=v2'),
    )
    expect(prisma.department.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })
})

describe('POST /api/admin/import/staff-events', () => {
  it('creates a DRAFT event and resolves the audience by name', async () => {
    const res = await POST(postReq({ rows: [row()] }))
    const data = await res.json()
    expect(res.status).toBe(200)
    expect(data.created).toBe(1)
    expect(prisma.staffEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        venueId: 'v1',
        title: 'TEAM BRIEFING',
        status: 'DRAFT',
        audiences: { create: [{ kind: 'DEPARTMENT', targetId: 'd1' }] },
      }),
    }))
    expect(prisma.staffEventInvite.upsert).not.toHaveBeenCalled()
    expect(data.warnings).toContain('IMPORTED STAFF EVENTS ARE DRAFT - PUBLISH THEM TO SEND THE NOTICE TO STAFF')
  })

  it('defaults a missing end time instead of skipping the row', async () => {
    const noEnd = row({ values: { ...row().values, endTime: '' } })
    const res = await POST(postReq({ rows: [noEnd] }))
    const data = await res.json()
    expect(data.created).toBe(1)
    expect(data.skipped).toBe(0)
    expect(prisma.staffEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        startsAt: new Date('2026-11-12T18:00:00Z'),
        endsAt: new Date('2026-11-12T19:00:00Z'),
      }),
    }))
    expect(data.warnings.some((w: string) => w.includes('DEFAULTED TO 19:00'))).toBe(true)
  })

  it('creates a multi-day event from the imported end date', async () => {
    const multi = row({ values: { ...row().values, endDate: '2026-11-14' } })
    await POST(postReq({ rows: [multi] }))
    expect(prisma.staffEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        startsAt: new Date('2026-11-12T18:00:00Z'),
        endsAt: new Date('2026-11-14T20:00:00Z'),
      }),
    }))
  })

  it('closes an all-day event on its imported end date', async () => {
    const allDay = row({ values: { ...row().values, allDay: true, startTime: '', endTime: '', endDate: '2026-11-13' } })
    await POST(postReq({ rows: [allDay] }))
    expect(prisma.staffEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        allDay: true,
        startsAt: new Date('2026-11-12T00:00:00Z'),
        endsAt: new Date('2026-11-13T23:59:00Z'),
      }),
    }))
  })

  it('creates a DRAFT with no invites and a loud warning when the audience is unknown', async () => {
    const unknown = row({ values: { ...row().values, audienceName: 'NOWHERE' } })
    const res = await POST(postReq({ rows: [unknown] }))
    const data = await res.json()
    expect(data.created).toBe(1)
    expect(prisma.staffEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ audiences: undefined }),
    }))
    expect(prisma.staffEventInvite.upsert).not.toHaveBeenCalled()
    expect(prisma.staffEventInvite.updateMany).not.toHaveBeenCalled()
    expect(data.warnings.some((w: string) => w.includes('NOBODY WILL BE INVITED'))).toBe(true)
  })

  it('rejects UPDATE rows because import only creates', async () => {
    const res = await POST(postReq({ rows: [row({ action: 'UPDATE', targetId: 'e9' })] }))
    const data = await res.json()
    expect(data.created).toBe(0)
    expect(data.skipped).toBe(1)
  })

  it('rejects an empty payload', async () => {
    const res = await POST(postReq({ rows: [] }))
    expect(res.status).toBe(400)
  })

  it('returns 400 VENUE_REQUIRED under ALL VENUES', async () => {
    const res = await POST(postReq({ rows: [row()] }, 'admin-active-venue=all'))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'SELECT A VENUE IN THE LEFT PANEL',
      code: 'VENUE_REQUIRED',
    })
    expect(prisma.staffEvent.create).not.toHaveBeenCalled()
  })

  it('writes into a manager’s validated active venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'MANAGER', venueId: 'vm', availableVenueIds: ['vm', 'v2'] },
    })

    const res = await POST(postReq({ venueId: 'v2', rows: [row()] }, 'admin-active-venue=v2'))

    expect(res.status).toBe(200)
    expect(prisma.staffEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })

  it('refuses a single-venue manager naming a venue that is not their active venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'MANAGER', venueId: 'vm', availableVenueIds: ['vm'] },
    })

    const res = await POST(postReq({ venueId: 'v2', rows: [row()] }, 'admin-active-venue=vm'))

    expect(res.status).toBe(403)
    expect(prisma.staffEvent.create).not.toHaveBeenCalled()
  })
})
