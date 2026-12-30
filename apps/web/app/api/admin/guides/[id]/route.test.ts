import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, canAccess, previewGuideRetrain, loadGuideTemplateContext } = vi.hoisted(() => ({
  prisma: {
    guide: { findUnique: vi.fn(), update: vi.fn() },
    guideStep: { findMany: vi.fn(async () => [{ id: 's1' }]) },
    guideTableRow: { findMany: vi.fn(async () => []) },
    guideAreaLink: { deleteMany: vi.fn(async () => ({ count: 1 })) },
    supplier: { updateMany: vi.fn(), count: vi.fn() },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  previewGuideRetrain: vi.fn(),
  loadGuideTemplateContext: vi.fn(async (): Promise<Record<string, unknown> | null> => null),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
vi.mock('@/lib/guide-retrain.server', () => ({ previewGuideRetrain }))
vi.mock('@/lib/guide-templates.server', () => ({ loadGuideTemplateContext }))
vi.mock('@/lib/guide-links.server', () => ({ resolveStepLinks: vi.fn(async () => []) }))
vi.mock('@/lib/reference-table.server', () => ({ loadMenuItemIndex: vi.fn(async () => new Map()) }))
vi.mock('@/lib/guides.server', () => ({
  cleanAudiences: vi.fn((a: unknown) => a),
  cleanBodyHtml: vi.fn((v: unknown) => v),
  cleanGuideSteps: vi.fn((s: unknown) => s),
  cleanTableColumns: vi.fn((c: unknown) => c ?? []),
  cleanTableRows: vi.fn((r: unknown) => r),
  cleanTaskGuides: vi.fn((t: unknown) => t),
  guideStepsWrite: vi.fn(() => ({})),
  guideTypeValue: vi.fn((v: unknown) => v),
  loadStepAnnotations: vi.fn(async () => new Map()),
  scopedFolderId: vi.fn(),
  scopedMenuId: vi.fn(),
  stepAnnotationsFor: vi.fn(() => []),
  stepsManageLinks: vi.fn(() => false),
  syncStepLinks: vi.fn(),
  tableRowsWrite: vi.fn(() => ({})),
}))

import { DELETE, GET, PUT } from './route'
import { guideStepsWrite } from '@/lib/guides.server'

const req = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)

const existing = {
  id: 'g1',
  venueId: 'v1',
  title: 'FOOD SAFETY',
  status: 'PUBLISHED',
  departmentId: null,
  isOnboarding: false,
  isTracked: true,
  bodyHtml: null,
  pdfPath: null,
  pdfUrl: null,
  steps: [{ id: 's1', heading: null, content: 'Grind the beans', imageUrls: [], videoUrl: null, videoPath: null, links: [] }],
  deletedAt: null,
}

let saved: Record<string, unknown>

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  previewGuideRetrain.mockResolvedValue({ canSchedule: true })
  prisma.guide.findUnique.mockResolvedValue(existing)
  saved = {
    ...existing,
    audiences: [{ kind: 'SECTION', targetId: 's1' }],
  }
  prisma.guide.update.mockImplementation(async () => saved)
  prisma.supplier.updateMany.mockResolvedValue({ count: 1 })
  prisma.supplier.count.mockResolvedValue(0)
})

describe('PUT /api/admin/guides/[id] content clock + retraining prompt', () => {
  it('stamps the content clock and reports a significant change for a changed step', async () => {
    const res = await PUT(
      req({ steps: [{ id: 's1', content: 'Grind the beans finely' }] }),
      { params: { id: 'g1' } },
    )

    expect(res.status).toBe(200)
    const call = prisma.guide.update.mock.calls[0][0]
    expect(call.data.lastContentChangeAt).toBeInstanceOf(Date)
    expect(call.data).not.toHaveProperty('version')
    const body = await res.json()
    expect(body.retrain).toEqual({
      significant: true,
      canSchedule: true,
      summaryText: 'STEP 1 CONTENT CHANGED',
    })
    expect(previewGuideRetrain).toHaveBeenCalledWith({ venueId: 'v1', guideId: 'g1' })
  })

  it('never schedules anything by itself (no version bump, no notice)', async () => {
    await PUT(
      req({ requireRetrain: true, changeSummary: 'Added rinse step', steps: [{ id: 's1', content: 'NEW' }] }),
      { params: { id: 'g1' } },
    )
    const call = prisma.guide.update.mock.calls[0][0]
    expect(call.data).not.toHaveProperty('version')
  })

  it('persists template step fields and flags a template subject change as significant', async () => {
    await PUT(
      req({
        steps: [{
          id: 's1',
          content: 'Grind the beans',
          isTemplate: true,
          templateSubject: '  BOOKING REQUEST  ',
        }],
      }),
      { params: { id: 'g1' } },
    )

    expect(guideStepsWrite).toHaveBeenCalledWith(
      [expect.objectContaining({ isTemplate: true, templateSubject: '  BOOKING REQUEST  ' })],
      ['s1'],
    )
    const body = await (await PUT(
      req({ steps: [{ id: 's1', content: 'Grind the beans', isTemplate: true, templateSubject: 'BOOKING REQUEST' }] }),
      { params: { id: 'g1' } },
    )).json()
    expect(body.retrain).toMatchObject({
      significant: true,
      summaryText: 'STEP 1 TEMPLATE SUBJECT CHANGED',
    })
  })

  it('does not stamp the clock or prompt on a cosmetic save', async () => {
    const res = await PUT(
      req({ title: 'NEW TITLE', audiences: [{ kind: 'SECTION', targetId: 's2' }] }),
      { params: { id: 'g1' } },
    )

    const call = prisma.guide.update.mock.calls[0][0]
    expect(call.data).not.toHaveProperty('lastContentChangeAt')
    expect(previewGuideRetrain).not.toHaveBeenCalled()
    const body = await res.json()
    expect(body.retrain).toEqual({ significant: false, canSchedule: false, summaryText: null })
  })

  it('never prompts for a DRAFT or an untracked guide', async () => {
    saved = { ...saved, status: 'DRAFT' }
    let res = await PUT(req({ steps: [{ id: 's1', content: 'NEW' }] }), { params: { id: 'g1' } })
    expect((await res.json()).retrain.canSchedule).toBe(false)

    saved = { ...saved, status: 'PUBLISHED', isTracked: false }
    res = await PUT(req({ steps: [{ id: 's1', content: 'NEW' }] }), { params: { id: 'g1' } })
    expect((await res.json()).retrain.canSchedule).toBe(false)
    expect(previewGuideRetrain).not.toHaveBeenCalled()
  })

  it('does not prompt someone who cannot schedule retraining', async () => {
    canAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) => key !== 'training.playbook.assign')

    const res = await PUT(req({ steps: [{ id: 's1', content: 'NEW' }] }), { params: { id: 'g1' } })

    expect((await res.json()).retrain).toEqual({
      significant: true,
      canSchedule: false,
      summaryText: 'STEP 1 CONTENT CHANGED',
    })
    expect(previewGuideRetrain).not.toHaveBeenCalled()
  })

  it('keeps a stored guide PDF in the diff: cosmetic is silent, a real swap is significant', async () => {
    prisma.guide.findUnique.mockResolvedValue({ ...existing, pdfPath: '/api/upload/old.pdf' })

    // A cosmetic save does not send pdfPath — the stored one must be carried.
    let res = await PUT(req({ title: 'NEW TITLE' }), { params: { id: 'g1' } })
    expect((await res.json()).retrain.significant).toBe(false)
    expect(prisma.guide.update.mock.calls[0][0].data).not.toHaveProperty('lastContentChangeAt')

    saved = { ...saved, pdfPath: '/api/upload/new.pdf' }
    res = await PUT(req({ pdfPath: '/api/upload/new.pdf' }), { params: { id: 'g1' } })
    expect((await res.json()).retrain).toMatchObject({
      significant: true,
      summaryText: 'GUIDE PDF CHANGED',
    })
  })
})

describe('PUT /api/admin/guides/[id] reference-only supplier guides', () => {
  it('forces track/sign-off off when the type changes to SUPPLIER_INFO', async () => {
    await PUT(req({ guideType: 'SUPPLIER_INFO', isTracked: true, requiresSignOff: true }), { params: { id: 'g1' } })

    const call = prisma.guide.update.mock.calls[0][0]
    expect(call.data).toMatchObject({ guideType: 'SUPPLIER_INFO', isTracked: false, requiresSignOff: false })
  })

  it('falls back to the stored guideType when the save omits it', async () => {
    prisma.guide.findUnique.mockResolvedValue({ ...existing, guideType: 'SUPPLIER_INFO' })

    await PUT(req({ title: 'BIDFOOD DROP-OFF', isTracked: true, requiresSignOff: true }), { params: { id: 'g1' } })

    const call = prisma.guide.update.mock.calls[0][0]
    expect(call.data).toMatchObject({ isTracked: false, requiresSignOff: false })
    expect(call.data).not.toHaveProperty('guideType')
  })

  it('refuses to re-type a guide that suppliers still point at', async () => {
    prisma.guide.findUnique.mockResolvedValue({ ...existing, guideType: 'SUPPLIER_INFO' })
    prisma.supplier.count.mockResolvedValue(2)

    const res = await PUT(req({ guideType: 'HOW_TO' }), { params: { id: 'g1' } })

    expect(res.status).toBe(409)
    expect(prisma.supplier.count).toHaveBeenCalledWith({ where: { dropOffGuideId: 'g1' } })
    expect(prisma.guide.update).not.toHaveBeenCalled()
  })

  it('allows a re-type when no supplier points at the guide and clears sharing', async () => {
    prisma.guide.findUnique.mockResolvedValue({ ...existing, guideType: 'SUPPLIER_INFO' })
    prisma.supplier.count.mockResolvedValue(0)

    const res = await PUT(req({ guideType: 'HOW_TO' }), { params: { id: 'g1' } })

    expect(res.status).toBe(200)
    expect(prisma.guide.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ shareEnabled: false, shareToken: null }),
      }),
    )
  })

  it('saves the delivery location uppercased and trimmed', async () => {
    saved = { ...saved, deliveryLocation: 'KITCHEN — UNDER THE STAIRS' }
    await PUT(req({ deliveryLocation: '  kitchen   — under the stairs ' }), { params: { id: 'g1' } })

    expect(prisma.guide.update.mock.calls[0][0].data.deliveryLocation).toBe('KITCHEN — UNDER THE STAIRS')
  })

  it('never returns the raw share token and builds the shareUrl server-side', async () => {
    saved = { ...saved, shareEnabled: true, shareToken: 'secret-share-token-123' }
    const res = await PUT(req({ title: 'NEW TITLE' }), { params: { id: 'g1' } })
    const body = await res.json()

    expect(body).not.toHaveProperty('shareToken')
    expect(body.shareEnabled).toBe(true)
    expect(body.shareUrl).toMatch(/\/g\/secret-share-token-123$/)
  })
})

describe('GET /api/admin/guides/[id] share metadata', () => {
  it('strips the share token and returns the server-built shareUrl', async () => {
    prisma.guide.findUnique.mockResolvedValue({
      ...existing,
      guideType: 'SUPPLIER_INFO',
      deliveryLocation: 'BOAT SHED',
      shareEnabled: true,
      shareToken: 'secret-share-token-123',
      steps: [],
      tableRows: [],
      taskGuides: [],
      audiences: [],
      department: null,
    })

    const res = await GET({} as NextRequest, { params: { id: 'g1' } })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).not.toHaveProperty('shareToken')
    expect(body.shareEnabled).toBe(true)
    expect(body.shareUrl).toMatch(/\/g\/secret-share-token-123$/)
    expect(loadGuideTemplateContext).not.toHaveBeenCalled()
    expect(body.templateContext).toBeNull()
  })

  it('returns templateContext when the guide has a template step', async () => {
    prisma.guide.findUnique.mockResolvedValue({
      ...existing,
      steps: [
        {
          ...existing.steps[0],
          isTemplate: true,
          templateSubject: 'BOOKING REQUEST',
        },
      ],
      tableRows: [],
      taskGuides: [],
      audiences: [],
      department: null,
    })
    loadGuideTemplateContext.mockResolvedValueOnce({
      venue: { name: 'HARBOUR', address: '1 QUAY ST', email: 'hi@harbour.example', hours: null },
      suppliers: [],
      today: '2026-12-30',
    })

    const res = await GET({} as NextRequest, { params: { id: 'g1' } })
    const body = await res.json()

    expect(loadGuideTemplateContext).toHaveBeenCalledWith('g1', 'v1')
    expect(body.steps[0]).toMatchObject({ isTemplate: true, templateSubject: 'BOOKING REQUEST' })
    expect(body.templateContext.venue.name).toBe('HARBOUR')
  })
})

describe('DELETE /api/admin/guides/[id]', () => {
  it('clears supplier drop-off links in the same transaction as the soft delete', async () => {
    const res = await DELETE({} as NextRequest, { params: { id: 'g1' } })

    expect(res.status).toBe(200)
    expect(prisma.supplier.updateMany).toHaveBeenCalledWith({
      where: { dropOffGuideId: 'g1' },
      data: { dropOffGuideId: null },
    })
    expect(prisma.guideAreaLink.deleteMany).toHaveBeenCalledWith({
      where: { guideId: 'g1' },
    })
    expect(prisma.guide.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          deletedAt: expect.any(Date),
          shareEnabled: false,
          shareToken: null,
        }),
      }),
    )
    expect(prisma.$transaction).toHaveBeenCalled()
  })
})
