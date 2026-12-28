import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  canAccess,
  resolveScopedVenueId,
  listFoodSafetyRecords,
  createFoodSafetyRecord,
  loadFoodSafetyRecordOptions,
  foodSafetyTodayForVenue,
  raiseRecordFailEscalation,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  listFoodSafetyRecords: vi.fn(),
  createFoodSafetyRecord: vi.fn(),
  loadFoodSafetyRecordOptions: vi.fn(),
  foodSafetyTodayForVenue: vi.fn(),
  raiseRecordFailEscalation: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/food-safety-records.server', () => ({
  listFoodSafetyRecords,
  createFoodSafetyRecord,
  loadFoodSafetyRecordOptions,
  foodSafetyTodayForVenue,
  raiseRecordFailEscalation,
}))

import { GET, POST } from './route'

const getReq = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)
const postReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

const RECORD = {
  id: 'r1',
  venueId: 'v1',
  type: 'FRIDGE_TEMP',
  recordDate: '2026-12-10',
  result: 'PASS',
  title: 'FRIDGE / CHILLER TEMPERATURE CHECK',
  summary: 'FRIDGE 1 · 3°C',
  temperatureC: 3,
}
const OPTIONS = { suppliers: [], staff: [], menuItems: [], inventoryItems: [], methods: [] }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', name: 'Admin User' } })
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  listFoodSafetyRecords.mockResolvedValue([RECORD])
  createFoodSafetyRecord.mockResolvedValue({ ok: true, record: RECORD })
  loadFoodSafetyRecordOptions.mockResolvedValue(OPTIONS)
  foodSafetyTodayForVenue.mockResolvedValue('2026-12-15')
  raiseRecordFailEscalation.mockResolvedValue(undefined)
})

describe('GET /api/admin/food-safety/records', () => {
  it('requires a session and the view grant', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'compliance.records.view')
  })

  it('403s a venue the session cannot scope to', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(getReq('venueId=v2'))).status).toBe(403)
  })

  it('returns records, options and grant flags with parsed filters', async () => {
    const res = await GET(getReq('venueId=v1&category=TEMPERATURES&result=fail&from=2026-12-01'))
    expect(res.status).toBe(200)
    expect(listFoodSafetyRecords).toHaveBeenCalledWith({
      venueId: 'v1',
      filters: { category: 'TEMPERATURES', result: 'FAIL', from: '2026-12-01' },
    })
    expect(await res.json()).toEqual({
      records: [RECORD],
      options: OPTIONS,
      today: '2026-12-15',
      canCreate: true,
      canEdit: true,
      canDelete: true,
    })
  })

  it('reports false flags for a view-only manager', async () => {
    canAccess.mockResolvedValue(false)
    const data = await (await GET(getReq())).json()
    expect(data.canCreate).toBe(false)
    expect(data.canEdit).toBe(false)
    expect(data.canDelete).toBe(false)
  })
})

describe('POST /api/admin/food-safety/records', () => {
  it('requires the create grant and a valid body', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq({ type: 'FRIDGE_TEMP' }))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'compliance.records.create')
    guardAccess.mockResolvedValue(null)
    expect((await POST({ json: async () => null } as unknown as NextRequest)).status).toBe(400)
  })

  it('creates the record with the session actor and default venue today, ignoring spoofed attribution', async () => {
    const res = await POST(postReq({
      venueId: 'v1',
      type: 'FRIDGE_TEMP',
      recordedById: 'spoofed-user',
      recordedByName: 'SPOOFED NAME',
      data: { fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 3 },
    }))
    expect(res.status).toBe(201)
    expect(createFoodSafetyRecord).toHaveBeenCalledWith(expect.objectContaining({
      venueId: 'v1',
      actorId: 'u1',
      actorName: 'Admin User',
      defaultDate: '2026-12-15',
    }))
    const call = createFoodSafetyRecord.mock.calls[0][0] as { input: Record<string, unknown> }
    expect(call.input).not.toHaveProperty('recordedById')
    expect(call.input).not.toHaveProperty('recordedByName')
    expect(raiseRecordFailEscalation).not.toHaveBeenCalled()
  })

  it('escalates a FAIL record with the saved record and session actor', async () => {
    const failed = { ...RECORD, id: 'r2', result: 'FAIL', temperatureC: 8, summary: 'FRIDGE 1 · 8°C' }
    createFoodSafetyRecord.mockResolvedValue({ ok: true, record: failed })
    const res = await POST(postReq({ venueId: 'v1', type: 'FRIDGE_TEMP' }))
    expect(res.status).toBe(201)
    expect(raiseRecordFailEscalation).toHaveBeenCalledWith({
      record: failed,
      actorId: 'u1',
      actorName: 'Admin User',
    })
  })

  it('does not escalate a non-FAIL record', async () => {
    createFoodSafetyRecord.mockResolvedValue({ ok: true, record: { ...RECORD, result: 'NA' } })
    expect((await POST(postReq({ venueId: 'v1' }))).status).toBe(201)
    expect(raiseRecordFailEscalation).not.toHaveBeenCalled()
  })

  it('still returns 201 when the escalation rejects', async () => {
    createFoodSafetyRecord.mockResolvedValue({ ok: true, record: { ...RECORD, result: 'FAIL' } })
    raiseRecordFailEscalation.mockRejectedValue(new Error('db down'))
    expect((await POST(postReq({ venueId: 'v1' }))).status).toBe(201)
  })

  it('passes through validation errors', async () => {
    createFoodSafetyRecord.mockResolvedValue({ ok: false, status: 422, error: 'CHOOSE A RECORD TYPE' })
    const res = await POST(postReq({ venueId: 'v1' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('CHOOSE A RECORD TYPE')
  })

  it('403s an out-of-scope venue', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await POST(postReq({ venueId: 'v2' }))).status).toBe(403)
  })
})
