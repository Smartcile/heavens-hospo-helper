import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, generateStaffEventAttendancePdf, staffEventPdfToBuffer } = vi.hoisted(() => ({
  prisma: {
    staffEvent: { findFirst: vi.fn() },
    department: { findMany: vi.fn() },
    section: { findMany: vi.fn() },
    position: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  generateStaffEventAttendancePdf: vi.fn(() => ({ doc: true })),
  staffEventPdfToBuffer: vi.fn(() => new ArrayBuffer(32)),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/staff-event-pdf', () => ({ generateStaffEventAttendancePdf, staffEventPdfToBuffer }))

import { GET } from './route'

const params = { params: { id: 'e1' } }
const req = (url = 'http://localhost/api/admin/staff-events/e1/pdf') => ({ nextUrl: new URL(url) } as unknown as NextRequest)

const event = {
  id: 'e1',
  venueId: 'v1',
  title: 'TEAM BRIEFING',
  description: null,
  location: 'FUNCTION ROOM',
  startsAt: new Date('2026-11-12T18:00:00Z'),
  endsAt: new Date('2026-11-12T20:00:00Z'),
  allDay: false,
  attendanceRequired: true,
  allowMaybe: true,
  requireDeclineReason: false,
  responseDeadline: null,
  notes: null,
  status: 'PUBLISHED',
  reminderSentAt: null,
  createdBy: { firstName: 'ADA', lastName: 'MANAGER' },
  venue: { name: 'THE EATERY', timezone: 'Pacific/Auckland' },
  audiences: [
    { kind: 'DEPARTMENT', targetId: 'd1' },
    { kind: 'SECTION', targetId: 'gone' },
  ],
  invites: [
    {
      id: 'i1',
      staffId: 's1',
      response: 'ACCEPTED',
      respondedAt: new Date('2026-11-01T00:00:00Z'),
      reason: null,
      staff: {
        firstName: 'JANE',
        lastName: 'DOE',
        department: { name: 'KITCHEN' },
        positions: [
          { position: { name: 'CHEF' } },
          { position: { name: 'BARISTA' } },
        ],
      },
    },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  prisma.staffEvent.findFirst.mockResolvedValue(event)
  prisma.department.findMany.mockResolvedValue([{ id: 'd1', name: 'KITCHEN' }])
  prisma.section.findMany.mockResolvedValue([])
  prisma.position.findMany.mockResolvedValue([])
})

describe('GET /api/admin/staff-events/[id]/pdf', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await GET(req(), params)
    expect(res.status).toBe(401)
  })

  it('404s a missing or deleted event', async () => {
    prisma.staffEvent.findFirst.mockResolvedValue(null)
    const res = await GET(req(), params)
    expect(res.status).toBe(404)
  })

  it('blocks a manager from another venue', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'vm' } })
    const res = await GET(req(), params)
    expect(res.status).toBe(403)
    expect(generateStaffEventAttendancePdf).not.toHaveBeenCalled()
  })

  it('renders the report with resolved audience labels, roles and the response instant', async () => {
    const res = await GET(req(), params)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(res.headers.get('Content-Disposition')).toContain('attachment')
    expect(res.headers.get('Content-Disposition')).toContain('Staff event attendance - TEAM BRIEFING.pdf')

    expect(generateStaffEventAttendancePdf).toHaveBeenCalledWith(expect.objectContaining({
      venueName: 'THE EATERY',
      venueTimezone: 'Pacific/Auckland',
      title: 'TEAM BRIEFING',
      organiserName: 'ADA MANAGER',
      audienceLabels: ['DEPARTMENT: KITCHEN', 'SECTION: REMOVED'],
      invites: [
        {
          name: 'JANE DOE',
          department: 'KITCHEN',
          positions: ['CHEF', 'BARISTA'],
          response: 'ACCEPTED',
          respondedAt: new Date('2026-11-01T00:00:00Z'),
          reason: null,
        },
      ],
    }))
    expect(prisma.department.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ venueId: 'v1', deletedAt: null }),
    }))
  })

  it('serves inline when the viewer asks for it', async () => {
    const res = await GET(req('http://localhost/api/admin/staff-events/e1/pdf?inline=1'), params)
    expect(res.headers.get('Content-Disposition')).toContain('inline')
  })
})
