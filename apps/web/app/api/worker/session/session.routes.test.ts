import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  clearWorkerSessionCookie: vi.fn(),
  createWorkerSession: vi.fn(),
  setWorkerSessionCookie: vi.fn(),
  venueFindFirst: vi.fn(),
  venueFindMany: vi.fn(),
  staffFindFirst: vi.fn(),
}))

vi.mock('@/lib/worker-session', () => ({
  getWorkerSession: mocks.getWorkerSession,
  clearWorkerSessionCookie: mocks.clearWorkerSessionCookie,
  createWorkerSession: mocks.createWorkerSession,
  setWorkerSessionCookie: mocks.setWorkerSessionCookie,
}))

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    venue: { findFirst: mocks.venueFindFirst, findMany: mocks.venueFindMany },
    staff: { findFirst: mocks.staffFindFirst },
  },
}))

import { GET as getSession } from './route'
import { POST as refreshSession } from './refresh/route'

type StaffRow = {
  id: string
  venueId: string
  departmentId: string | null
  firstName: string
  role: string
  isActive: boolean
  deletedAt: Date | null
  workProfile?: string
  staffVenues: { venueId: string; deletedAt?: Date | null }[]
}

let staffRow: StaffRow | null = null

function setStaff(overrides: Partial<StaffRow> = {}) {
  staffRow = {
    id: 'staff-1',
    venueId: 'venue-1',
    departmentId: 'dept-1',
    firstName: 'TAYLOR',
    role: 'STAFF',
    isActive: true,
    deletedAt: null,
    workProfile: 'OPERATIONAL',
    staffVenues: [],
    ...overrides,
  }
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    staffId: 'staff-1',
    venueId: 'venue-1',
    departmentId: 'dept-1',
    firstName: 'TAYLOR',
    role: 'MANAGER',
    expiresAt: Date.now() - 1,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  setStaff()
  mocks.getWorkerSession.mockResolvedValue(session())
  mocks.createWorkerSession.mockResolvedValue('new-token')
  mocks.venueFindFirst.mockResolvedValue({
    isActive: true,
    workerSessionTimeoutMinutes: 30,
  })
  mocks.venueFindMany.mockResolvedValue([
    {
      id: 'venue-2',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: null,
    },
  ])

  // Minimal in-memory evaluation of the route's staff query so the negative
  // cases (inactive / deleted / wrong venue / revoked link / source gate off)
  // really exercise the where clause rather than a blanket null.
  mocks.staffFindFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
    const row = staffRow
    if (!row || row.id !== where.id) return null
    if (where.deletedAt === null && row.deletedAt !== null) return null
    if (where.isActive === true && !row.isActive) return null
    if (where.workProfile && row.workProfile !== where.workProfile) return null

    const or = (where.OR ?? []) as Record<string, unknown>[]
    const matches = (filter: unknown, id: string) => {
      if (filter === undefined) return false
      if (typeof filter === 'string') return id === filter
      if (filter && typeof filter === 'object' && 'in' in filter) {
        return ((filter as { in?: string[] }).in ?? []).includes(id)
      }
      return false
    }
    const linked = or.some((branch) => {
      const homeFilter = branch.venueId
      if (homeFilter !== undefined) return matches(homeFilter, row.venueId)
      const some = (branch.staffVenues as { some?: {
        venueId?: unknown
        deletedAt?: Date | null
        staff?: { venueId?: unknown; workProfile?: string }
      } } | undefined)?.some
      if (!some || !matches(some.venueId, session().venueId)) return false
      if (some.staff?.workProfile === 'ADMIN_ONLY' && row.workProfile !== 'ADMIN_ONLY') return false
      if (some.staff?.venueId !== undefined && !matches(some.staff.venueId, row.venueId)) return false
      return row.staffVenues.some(
        (v) => matches(some.venueId, v.venueId) && !(some.deletedAt === null && v.deletedAt != null),
      )
    })

    return linked ? row : null
  })
})

describe.each([
  ['GET /api/worker/session', () => getSession()],
  ['POST /api/worker/session/refresh', () => refreshSession()],
])('%s staff re-validation', (_name, call) => {
  it('returns 401 for an inactive staff member', async () => {
    setStaff({ isActive: false })
    const res = await call()
    expect(res.status).toBe(401)
    expect(mocks.clearWorkerSessionCookie).toHaveBeenCalled()
    expect(mocks.createWorkerSession).not.toHaveBeenCalled()
  })

  it('returns 401 for a deleted staff member', async () => {
    setStaff({ deletedAt: new Date() })
    const res = await call()
    expect(res.status).toBe(401)
    expect(mocks.clearWorkerSessionCookie).toHaveBeenCalled()
    expect(mocks.createWorkerSession).not.toHaveBeenCalled()
  })

  it('returns 401 when the staff member has no link to the session venue', async () => {
    setStaff({ venueId: 'venue-2', staffVenues: [] })
    const res = await call()
    expect(res.status).toBe(401)
    expect(mocks.clearWorkerSessionCookie).toHaveBeenCalled()
    expect(mocks.createWorkerSession).not.toHaveBeenCalled()
  })

  it('accepts a staff member linked through StaffVenue', async () => {
    setStaff({ venueId: 'venue-2', staffVenues: [{ venueId: 'venue-1' }] })
    const res = await call()
    expect(res.status).toBe(200)
    expect(mocks.clearWorkerSessionCookie).not.toHaveBeenCalled()
  })

  it('returns 401 when the shared link is soft-revoked', async () => {
    setStaff({ venueId: 'venue-2', staffVenues: [{ venueId: 'venue-1', deletedAt: new Date() }] })
    const res = await call()
    expect(res.status).toBe(401)
    expect(mocks.clearWorkerSessionCookie).toHaveBeenCalled()
  })

  it('returns 401 when the HOME venue no longer shares STAFF', async () => {
    setStaff({ venueId: 'venue-2', staffVenues: [{ venueId: 'venue-1' }] })
    mocks.venueFindMany.mockResolvedValue([])
    const res = await call()
    expect(res.status).toBe(401)
    expect(mocks.clearWorkerSessionCookie).toHaveBeenCalled()
  })

  it('returns 401 for a staff member switched to ADMIN_ONLY (#421)', async () => {
    setStaff({ workProfile: 'ADMIN_ONLY' })
    const res = await call()
    expect(res.status).toBe(401)
    expect(mocks.clearWorkerSessionCookie).toHaveBeenCalled()
    expect(mocks.createWorkerSession).not.toHaveBeenCalled()
  })
})

describe('POST /api/worker/session/refresh re-mint', () => {
  it('re-mints with the current staff role and department so a demotion sticks', async () => {
    setStaff({ role: 'STAFF', departmentId: 'dept-2', firstName: 'NEW NAME' })
    mocks.getWorkerSession.mockResolvedValue(
      session({ role: 'MANAGER', departmentId: 'dept-1', firstName: 'TAYLOR' })
    )

    const res = await refreshSession()
    expect(res.status).toBe(200)

    expect(mocks.createWorkerSession).toHaveBeenCalledWith(
      {
        staffId: 'staff-1',
        venueId: 'venue-1',
        departmentId: 'dept-2',
        firstName: 'NEW NAME',
        role: 'STAFF',
      },
      30
    )
    expect(mocks.setWorkerSessionCookie).toHaveBeenCalledWith('new-token', 30)
    const body = await res.json()
    expect(body.refreshed).toBe(true)
  })

  it('does not mint a new token while the current one is still fresh', async () => {
    mocks.getWorkerSession.mockResolvedValue(session({ expiresAt: Date.now() + 30 * 60_000 }))

    const res = await refreshSession()
    expect(res.status).toBe(200)
    expect(mocks.createWorkerSession).not.toHaveBeenCalled()
    const body = await res.json()
    expect(body.refreshed).toBe(false)
  })
})
