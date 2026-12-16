import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest } from 'next/server'

const {
  getWorkerSession,
  workerStaffBreachAccess,
  listStaffBreaches,
  createStaffBreach,
  staffBreachPickers,
  prisma,
} = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  workerStaffBreachAccess: vi.fn(),
  listStaffBreaches: vi.fn(),
  createStaffBreach: vi.fn(),
  staffBreachPickers: vi.fn(),
  prisma: { venue: { findUnique: vi.fn() } },
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-staff-breach-access.server', () => ({ workerStaffBreachAccess }))
vi.mock('@/lib/staff-breach.server', () => ({
  listStaffBreaches,
  createStaffBreach,
  staffBreachPickers,
}))
vi.mock('@hospo-ops/db', () => ({ prisma }))

import { GET, POST } from './route'

const manager = {
  allowed: true,
  canViewAll: true,
  canCreate: true,
  canResolve: true,
  hasOwnRecord: false,
}
const floor = {
  allowed: true,
  canViewAll: false,
  canCreate: false,
  canResolve: false,
  hasOwnRecord: true,
}

const getReq = (qs = '') =>
  ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)
const postReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'MANAGER' })
  workerStaffBreachAccess.mockResolvedValue(manager)
  listStaffBreaches.mockResolvedValue([])
  createStaffBreach.mockResolvedValue({ ok: true, breach: { id: 'b1' }, duplicate: false })
  staffBreachPickers.mockResolvedValue({
    staffOptions: [{ id: 's2', name: 'JANE DOE' }],
    guideOptions: [{ id: 'g1', title: 'SAFE FRYER USE' }],
  })
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
})

describe('GET /api/worker/breaches', () => {
  it('requires a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
  })

  it('403s when the person may not open the screen', async () => {
    workerStaffBreachAccess.mockResolvedValue({ ...floor, allowed: false, hasOwnRecord: false })
    const res = await GET(getReq())
    expect(res.status).toBe(403)
    expect(listStaffBreaches).not.toHaveBeenCalled()
  })

  it('forces a floor staff member to their own rows whatever the query says', async () => {
    workerStaffBreachAccess.mockResolvedValue(floor)
    await GET(getReq('staffId=s9&status=OPEN'))
    expect(listStaffBreaches).toHaveBeenCalledWith('v1', { status: 'OPEN', staffId: 's1' })
  })

  it('lets a manager filter the venue and returns the pickers', async () => {
    const data = await (await GET(getReq('staffId=s2&kind=SAFETY'))).json()
    expect(listStaffBreaches).toHaveBeenCalledWith('v1', { staffId: 's2', kind: 'SAFETY' })
    expect(data).toMatchObject({
      access: manager,
      staffOptions: [{ id: 's2', name: 'JANE DOE' }],
      guideOptions: [{ id: 'g1', title: 'SAFE FRYER USE' }],
      ownStaffId: 's1',
      timezone: 'Pacific/Auckland',
    })
    // The session person is never offered as a subject.
    expect(staffBreachPickers).toHaveBeenCalledWith('v1', { excludeStaffId: 's1' })
  })

  it('does not send the person picker to a view-only manager', async () => {
    workerStaffBreachAccess.mockResolvedValue({ ...manager, canCreate: false })
    const data = await (await GET(getReq())).json()
    expect(staffBreachPickers).not.toHaveBeenCalled()
    expect(data.staffOptions).toEqual([])
  })
})

describe('POST /api/worker/breaches', () => {
  it('requires a session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await POST(postReq({ staffId: 's2' }))).status).toBe(401)
  })

  it('refuses a floor staff member even with a spoofed body', async () => {
    workerStaffBreachAccess.mockResolvedValue(floor)
    const res = await POST(postReq({ staffId: 's2', source: 'ADMIN' }))
    expect(res.status).toBe(403)
    expect(createStaffBreach).not.toHaveBeenCalled()
  })

  it('stamps source WORKER and the session person on the session venue', async () => {
    const res = await POST(
      postReq({
        staffId: 's2',
        kind: 'SAFETY',
        severity: 'MINOR',
        occurredOn: '2026-11-20',
        summary: 'NO GLOVES',
        source: 'ADMIN',
        reportedById: 'someone',
        venueId: 'v9',
      }),
    )
    expect(res.status).toBe(201)
    expect(createStaffBreach).toHaveBeenCalledWith(
      expect.objectContaining({
        venueId: 'v1',
        reportedById: 's1',
        source: 'WORKER',
        input: expect.objectContaining({ staffId: 's2' }),
        today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      }),
    )
  })

  it('passes a duplicate flag and failures through', async () => {
    createStaffBreach.mockResolvedValue({ ok: true, breach: { id: 'b1' }, duplicate: true })
    expect((await (await POST(postReq({ staffId: 's2' }))).json()).duplicate).toBe(true)

    createStaffBreach.mockResolvedValue({ ok: false, status: 422, error: 'YOU CANNOT RECORD A BREACH AGAINST YOURSELF' })
    const res = await POST(postReq({ staffId: 's1' }))
    expect(res.status).toBe(422)
  })
})
