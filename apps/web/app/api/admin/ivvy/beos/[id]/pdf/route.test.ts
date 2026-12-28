import { mockFullStaffAccess } from '@/test-helpers/access'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { NextRequest } from 'next/server'

const { getServerSession, prisma } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    staff: { findUnique: vi.fn() },
    staffPermission: { findUnique: vi.fn() },
    ivvyBeo: { findFirst: vi.fn() },
    calendarEvent: { count: vi.fn() },
    areaVenue: { findMany: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))

import { GET } from './route'

const MANAGER = {
  user: { id: 'u2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}
const ADMIN = {
  user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}

const BEO = {
  id: 'b1',
  venueId: 'v1',
  ivvyBookingId: 55,
  ivvyBeoId: 11,
  beoNumber: 'BEO-001',
  filename: 'BEO-001.pdf',
  storagePath: join('ivvy', 'beo', 'v1', '55', 'BEO-001.pdf'),
  deletedAt: null,
}

let root: string

function get(query = '', cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(`http://localhost/api/admin/ivvy/beos/b1/pdf${query}`, { headers })
}

function params(id = 'b1') {
  return { params: { id } }
}

beforeEach(() => {
  vi.clearAllMocks()
  root = mkdtempSync(join(tmpdir(), 'ivvy-pdf-'))
  process.env.UPLOAD_PATH = root
  mkdirSync(join(root, 'ivvy', 'beo', 'v1', '55'), { recursive: true })
  writeFileSync(join(root, 'ivvy', 'beo', 'v1', '55', 'BEO-001.pdf'), '%PDF-1.4 cached')

  getServerSession.mockResolvedValue(ADMIN)
  prisma.staff.findUnique.mockResolvedValue(mockFullStaffAccess())
  prisma.staffPermission.findUnique.mockResolvedValue(null)
  prisma.ivvyBeo.findFirst.mockResolvedValue(BEO)
  prisma.calendarEvent.count.mockResolvedValue(1)
  prisma.areaVenue.findMany.mockResolvedValue([])
})

afterEach(() => {
  delete process.env.UPLOAD_PATH
  rmSync(root, { recursive: true, force: true })
})

describe('GET /api/admin/ivvy/beos/[id]/pdf', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(get(), params())).status).toBe(401)
  })

  it('streams the cached PDF as an attachment by default', async () => {
    const res = await GET(get(), params())
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('content-disposition')).toContain('attachment')
    expect(Buffer.from(await res.arrayBuffer()).toString()).toContain('%PDF-1.4')
  })

  it('serves inline for the in-app viewer', async () => {
    const res = await GET(get('?inline=1'), params())
    expect(res.headers.get('content-disposition')).toContain('inline')
  })

  it('404s an unknown BEO', async () => {
    prisma.ivvyBeo.findFirst.mockResolvedValue(null)
    expect((await GET(get(), params('nope'))).status).toBe(404)
  })

  it('refuses a manager whose venue cannot see the booking', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.calendarEvent.count.mockResolvedValue(0)
    expect((await GET(get(), params())).status).toBe(403)
  })

  it('allows a manager when the booking is visible through a shared-in room (#456)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.calendarEvent.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1)
    const res = await GET(get(), params())
    expect(res.status).toBe(200)
    expect(prisma.calendarEvent.count).toHaveBeenCalledTimes(2)
  })
})
