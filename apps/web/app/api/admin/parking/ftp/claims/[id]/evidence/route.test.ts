import { mockFullStaffAccess, mockNoStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, resolveScopedVenueId, claimFindFirst, readFile, staffFindUnique } =
  vi.hoisted(() => ({
    getServerSession: vi.fn(),
    resolveScopedVenueId: vi.fn(),
    claimFindFirst: vi.fn(),
    readFile: vi.fn(),
    staffFindUnique: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({
  prisma: {
    ftpClaim: { findFirst: claimFindFirst },
    staff: { findUnique: staffFindUnique },
  },
}))
vi.mock('node:fs/promises', () => ({ readFile }))

const { resolveFtpContext } = vi.hoisted(() => ({ resolveFtpContext: vi.fn() }))
vi.mock('@/lib/ftp-source.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ftp-source.server')>()
  return { ...actual, resolveFtpContext }
})

function ownFtpContext(venueId: string) {
  return {
    consumerVenueId: venueId,
    consumerVenueName: venueId,
    effectiveVenueId: venueId,
    effectiveVenueName: venueId,
    shared: false,
    sourceVenueId: null,
    sourceVenueName: null,
    sourceVenue: null,
    timezone: 'Pacific/Auckland',
    sharedFrom: null,
  }
}
import { GET } from './route'

function req(query = '?format=pdf') {
  return new NextRequest(`http://localhost/api/admin/parking/ftp/claims/c1/evidence${query}`)
}

const CLAIM = {
  id: 'c1',
  evidencePdfPath: 'evidence/ftp/c1/evidence.pdf',
  evidenceImagePath: 'evidence/ftp/c1/confirmation.png',
  evidenceHtmlPath: 'evidence/ftp/c1/confirmation.html',
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  claimFindFirst.mockResolvedValue(CLAIM)
  readFile.mockResolvedValue(Buffer.from('PDFDATA'))
  staffFindUnique.mockResolvedValue(mockFullStaffAccess())
})

describe('GET /api/admin/parking/ftp/claims/[id]/evidence', () => {
  it('requires a session and a claim', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req(), { params: { id: 'c1' } })).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
    claimFindFirst.mockResolvedValue(null)
    expect((await GET(req(), { params: { id: 'c1' } })).status).toBe(404)
  })

  it('404s when the requested format is missing', async () => {
    claimFindFirst.mockResolvedValue({ ...CLAIM, evidencePdfPath: null })
    const res = await GET(req('?format=pdf'), { params: { id: 'c1' } })
    expect(res.status).toBe(404)
  })

  it('serves the PDF privately', async () => {
    const res = await GET(req('?format=pdf'), { params: { id: 'c1' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('content-disposition')).toContain('inline')
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('PDFDATA')
    expect(readFile).toHaveBeenCalled()
  })

  it('serves the raw HTML as a text attachment', async () => {
    const res = await GET(req('?format=html'), { params: { id: 'c1' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/plain')
    expect(res.headers.get('content-disposition')).toContain('attachment')
  })

  it('forbids a restricted manager before reading evidence', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    staffFindUnique.mockResolvedValue(mockNoStaffAccess())

    expect((await GET(req(), { params: { id: 'c1' } })).status).toBe(403)
    expect(claimFindFirst).not.toHaveBeenCalled()
    expect(readFile).not.toHaveBeenCalled()
  })
})
