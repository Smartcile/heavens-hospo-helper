import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  getFoodSafetyRecord,
  updateFoodSafetyRecord,
  softDeleteFoodSafetyRecord,
  foodSafetyTodayForVenue,
  raiseRecordFailEscalation,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  getFoodSafetyRecord: vi.fn(),
  updateFoodSafetyRecord: vi.fn(),
  softDeleteFoodSafetyRecord: vi.fn(),
  foodSafetyTodayForVenue: vi.fn(),
  raiseRecordFailEscalation: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/food-safety-records.server', () => ({
  getFoodSafetyRecord,
  updateFoodSafetyRecord,
  softDeleteFoodSafetyRecord,
  foodSafetyTodayForVenue,
  raiseRecordFailEscalation,
}))

import { DELETE, GET, PUT } from './route'

const params = { params: { id: 'r1' } }
const req = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)
const putReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

const RECORD = {
  id: 'r1',
  venueId: 'v1',
  type: 'FRIDGE_TEMP',
  recordDate: '2026-12-10',
  result: 'PASS',
  title: 'FRIDGE',
  summary: '3°C',
  temperatureC: 3,
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', name: 'Admin User' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  getFoodSafetyRecord.mockResolvedValue({ ok: true, record: RECORD })
  updateFoodSafetyRecord.mockResolvedValue({ ok: true, record: RECORD, previousResult: 'PASS' })
  softDeleteFoodSafetyRecord.mockResolvedValue({ ok: true })
  foodSafetyTodayForVenue.mockResolvedValue('2026-12-15')
  raiseRecordFailEscalation.mockResolvedValue(undefined)
})

describe('GET /api/admin/food-safety/records/[id]', () => {
  it('requires a session, view grant and scoped venue', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req(), params)).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(req(), params)).status).toBe(403)
    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(req(), params)).status).toBe(403)
  })

  it('returns the record or passes through 404', async () => {
    const res = await GET(req('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(getFoodSafetyRecord).toHaveBeenCalledWith({ id: 'r1', venueId: 'v1' })
    getFoodSafetyRecord.mockResolvedValue({ ok: false, status: 404, error: 'RECORD NOT FOUND' })
    expect((await GET(req(), params)).status).toBe(404)
  })
})

describe('PUT /api/admin/food-safety/records/[id]', () => {
  it('requires the edit grant and a valid body', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PUT(putReq({}), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'compliance.records.edit')
    guardAccess.mockResolvedValue(null)
    expect((await PUT({ json: async () => null } as unknown as NextRequest, params)).status).toBe(400)
  })

  it('updates with the scoped venue and session actor (no body attribution, no today default), and does not alert on a non-FAIL or unchanged FAIL', async () => {
    const res = await PUT(putReq({
      venueId: 'v1',
      type: 'FRIDGE_TEMP',
      recordedById: 'spoofed-user',
      recordedByName: 'SPOOFED NAME',
    }), params)
    expect(res.status).toBe(200)
    expect(updateFoodSafetyRecord).toHaveBeenCalledWith(expect.objectContaining({
      id: 'r1',
      venueId: 'v1',
      actorId: 'u1',
      actorName: 'Admin User',
    }))
    const call = updateFoodSafetyRecord.mock.calls[0][0] as { input: Record<string, unknown>; defaultDate?: string }
    expect(call.input).not.toHaveProperty('recordedById')
    expect(call.input).not.toHaveProperty('recordedByName')
    expect(call.defaultDate).toBeUndefined()
    expect(raiseRecordFailEscalation).not.toHaveBeenCalled()

    updateFoodSafetyRecord.mockResolvedValue({ ok: true, record: { ...RECORD, result: 'FAIL' }, previousResult: 'FAIL' })
    await PUT(putReq({ venueId: 'v1' }), params)
    expect(raiseRecordFailEscalation).not.toHaveBeenCalled()
  })

  it('escalates when a record transitions to FAIL', async () => {
    const failed = { ...RECORD, result: 'FAIL', temperatureC: 9, summary: 'FRIDGE 1 · 9°C' }
    updateFoodSafetyRecord.mockResolvedValue({
      ok: true,
      record: failed,
      previousResult: 'PASS',
    })
    const res = await PUT(putReq({ venueId: 'v1' }), params)
    expect(res.status).toBe(200)
    expect(raiseRecordFailEscalation).toHaveBeenCalledWith({
      record: failed,
      actorId: 'u1',
      actorName: 'Admin User',
    })
  })

  it('does not escalate a non-FAIL edit and still returns 200 when escalation rejects', async () => {
    updateFoodSafetyRecord.mockResolvedValue({ ok: true, record: RECORD, previousResult: 'FAIL' })
    expect((await PUT(putReq({ venueId: 'v1' }), params)).status).toBe(200)
    expect(raiseRecordFailEscalation).not.toHaveBeenCalled()

    updateFoodSafetyRecord.mockResolvedValue({
      ok: true,
      record: { ...RECORD, result: 'FAIL' },
      previousResult: 'NA',
    })
    raiseRecordFailEscalation.mockRejectedValue(new Error('db down'))
    expect((await PUT(putReq({ venueId: 'v1' }), params)).status).toBe(200)
  })

  it('passes through errors', async () => {
    updateFoodSafetyRecord.mockResolvedValue({ ok: false, status: 404, error: 'RECORD NOT FOUND' })
    expect((await PUT(putReq({ venueId: 'v1' }), params)).status).toBe(404)
  })
})

describe('DELETE /api/admin/food-safety/records/[id]', () => {
  it('requires the delete grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(req(), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'compliance.records.delete')
  })

  it('soft-deletes through the scoped venue', async () => {
    const res = await DELETE(req('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(softDeleteFoodSafetyRecord).toHaveBeenCalledWith({ id: 'r1', venueId: 'v1' })
    softDeleteFoodSafetyRecord.mockResolvedValue({ ok: false, status: 404, error: 'RECORD NOT FOUND' })
    expect((await DELETE(req(), params)).status).toBe(404)
  })
})
