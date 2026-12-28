import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, canAccess, previewGuideRetrain, scheduleGuideRetrain } =
  vi.hoisted(() => ({
    prisma: { guide: { findUnique: vi.fn() } },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    canAccess: vi.fn(),
    previewGuideRetrain: vi.fn(),
    scheduleGuideRetrain: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
vi.mock('@/lib/guide-retrain.server', () => ({ previewGuideRetrain, scheduleGuideRetrain }))

import { GET, POST } from './route'

const req = (body: unknown = {}) =>
  ({ json: async () => body, nextUrl: new URL('http://x/api/admin/guides/g1/retrain') } as unknown as NextRequest)

const preview = {
  guideId: 'g1',
  guideTitle: 'COFFEE MENU',
  guideStatus: 'PUBLISHED',
  isTracked: true,
  guideVersion: 2,
  changeAt: '2026-11-01T00:00:00.000Z',
  people: [],
  applicable: 4,
  willAsk: 2,
  alreadyCompleted: 1,
  alreadyRequested: 1,
  canSchedule: true,
  blockedReason: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  canAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) => key === 'training.playbook.assign')
  prisma.guide.findUnique.mockResolvedValue({ id: 'g1', venueId: 'v1', deletedAt: null })
  previewGuideRetrain.mockResolvedValue(preview)
  scheduleGuideRetrain.mockResolvedValue({
    ok: true,
    scheduled: 2,
    noticeId: 'n1',
    alreadyCompleted: 1,
    alreadyRequested: 1,
    message: null,
  })
})

describe('admin retrain route — venue + auth', () => {
  it('401s without a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req(), { params: { id: 'g1' } })).status).toBe(401)
  })

  it('404s a missing or deleted guide', async () => {
    prisma.guide.findUnique.mockResolvedValue(null)
    expect((await GET(req(), { params: { id: 'g1' } })).status).toBe(404)
    prisma.guide.findUnique.mockResolvedValue({ id: 'g1', venueId: 'v1', deletedAt: new Date() })
    expect((await GET(req(), { params: { id: 'g1' } })).status).toBe(404)
  })

  it('403s a manager acting on another venue', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v2' } })
    const res = await GET(req(), { params: { id: 'g1' } })
    expect(res.status).toBe(403)
    expect(previewGuideRetrain).not.toHaveBeenCalled()
  })

  it('passes the guide venue, not the session venue, to the preview', async () => {
    const res = await GET(req(), { params: { id: 'g1' } })
    expect(res.status).toBe(200)
    expect(previewGuideRetrain).toHaveBeenCalledWith({ venueId: 'v1', guideId: 'g1' })
    expect(await res.json()).toMatchObject({ willAsk: 2, canAssign: true })
  })
})

describe('admin retrain route — guards + scheduling', () => {
  it('403s the preview without the playbook view grant', async () => {
    guardAccess.mockResolvedValue(new Response(null, { status: 403 }))
    const res = await GET(req(), { params: { id: 'g1' } })
    expect(res.status).toBe(403)
    expect(previewGuideRetrain).not.toHaveBeenCalled()
  })

  it('403s scheduling without the assign grant', async () => {
    guardAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) =>
      key === 'training.playbook.assign' ? new Response(null, { status: 403 }) : null,
    )
    const res = await POST(req({ summary: 'NEW STEP' }), { params: { id: 'g1' } })
    expect(res.status).toBe(403)
    expect(scheduleGuideRetrain).not.toHaveBeenCalled()
  })

  it('schedules with the summary and the session staff id', async () => {
    const res = await POST(req({ summary: '  NEW RINSE STEP ' }), { params: { id: 'g1' } })
    expect(res.status).toBe(200)
    expect(scheduleGuideRetrain).toHaveBeenCalledWith({
      venueId: 'v1',
      guideId: 'g1',
      requestedById: 'u1',
      summary: '  NEW RINSE STEP ',
    })
    expect(await res.json()).toMatchObject({ ok: true, scheduled: 2, noticeId: 'n1' })
  })

  it('passes a refusal through with its status', async () => {
    scheduleGuideRetrain.mockResolvedValue({ ok: false, status: 409, error: 'THIS GUIDE CHANGED WHILE SCHEDULING — TRY AGAIN' })
    const res = await POST(req({}), { params: { id: 'g1' } })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'THIS GUIDE CHANGED WHILE SCHEDULING — TRY AGAIN' })
  })

  it('422s a draft guide', async () => {
    scheduleGuideRetrain.mockResolvedValue({ ok: false, status: 422, error: 'PUBLISH THE GUIDE BEFORE SCHEDULING RETRAINING' })
    const res = await POST(req({}), { params: { id: 'g1' } })
    expect(res.status).toBe(422)
  })
})
