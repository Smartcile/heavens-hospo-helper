import { describe, it, expect, vi, beforeEach } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { db, getWorkerSession, workerGuideAccess, workerMayAssignTraining, previewGuideRetrain } = vi.hoisted(() => ({
  db: {
    guide: { findUnique: vi.fn(), update: vi.fn() },
    guideFolder: { findFirst: vi.fn() },
    supplier: { count: vi.fn() },
    guideStep: { findMany: vi.fn() },
    guideStepLink: {
      deleteMany: vi.fn(() => Promise.resolve({})),
      createMany: vi.fn(() => Promise.resolve({})),
    },
    $transaction: vi.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  },
  getWorkerSession: vi.fn(),
  workerGuideAccess: vi.fn(),
  workerMayAssignTraining: vi.fn(),
  previewGuideRetrain: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma: db }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-guide-access', () => ({ workerGuideAccess, workerMayAssignTraining }))
vi.mock('@/lib/guide-retrain.server', () => ({ previewGuideRetrain }))

import { GET, PUT } from '@/app/api/worker/guides/[id]/route'

const session = {
  staffId: 'staff1',
  venueId: 'venue1',
  firstName: 'ALEX',
  role: 'MANAGER',
}

const storedGuide = {
  id: 'g1',
  title: 'FOOD SAFETY',
  venueId: 'venue1',
  deletedAt: null,
  status: 'DRAFT',
  steps: [
    {
      id: 's1',
      order: 0,
      heading: null,
      content: 'Clean the probe.',
      imageUrl: null,
      imageUrls: [],
      videoUrl: null,
      videoPath: null,
      links: [{ id: 'l1', stepId: 's1', kind: 'ITEM', targetId: 'i1', qty: null, note: null, order: 0 }],
    },
  ],
  taskGuides: [],
  audiences: [{ kind: 'DEPARTMENT', targetId: 'd1' }],
  department: null,
}

function jsonRequest(body: unknown) {
  return { json: async () => body } as unknown as Parameters<typeof PUT>[0]
}

describe('/api/worker/guides/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getWorkerSession.mockResolvedValue(session)
    workerGuideAccess.mockResolvedValue({ canEdit: true, canPublish: true })
    db.guide.findUnique.mockResolvedValue(storedGuide)
    db.supplier.count.mockResolvedValue(0)
    db.guideStep.findMany.mockResolvedValue([{ id: 's1' }])
    db.guideFolder.findFirst.mockResolvedValue({ id: 'f2' })
    workerMayAssignTraining.mockResolvedValue(true)
    previewGuideRetrain.mockResolvedValue({ canSchedule: true })
    db.guide.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      ...data,
      id: 'g1',
      venueId: 'venue1',
      steps: [{ id: 's1' }],
    }))
  })

  it('returns existing step links on GET so an edit can round-trip them', async () => {
    const res = await GET({} as Parameters<typeof GET>[0], { params: { id: 'g1' } })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.steps[0].links).toEqual([
      { id: 'l1', stepId: 's1', kind: 'ITEM', targetId: 'i1', qty: null, note: null, order: 0 },
    ])
  })

  it('strips the share token from the worker guide GET and PUT payloads', async () => {
    db.guide.findUnique.mockResolvedValue({
      ...storedGuide,
      shareEnabled: true,
      shareToken: 'secret-share-token-123',
    })
    const getRes = await GET({} as Parameters<typeof GET>[0], { params: { id: 'g1' } })
    expect(await getRes.json()).not.toHaveProperty('shareToken')

    db.guide.update.mockResolvedValueOnce({
      ...storedGuide,
      shareEnabled: true,
      shareToken: 'secret-share-token-123',
    })
    const putRes = await PUT(jsonRequest({ title: 'RENAMED' }), { params: { id: 'g1' } })
    expect(await putRes.json()).not.toHaveProperty('shareToken')
  })

  it('replaces audiences and step links when supplied', async () => {
    const res = await PUT(
      jsonRequest({
        audiences: [{ kind: 'SECTION', targetId: 's1' }],
        steps: [{ id: 's1', content: 'Clean the probe.', links: [{ kind: 'ITEM', targetId: 'i1' }] }],
      }),
      { params: { id: 'g1' } },
    )

    expect(res.status).toBe(200)
    const data = db.guide.update.mock.calls[0][0].data as Record<string, unknown>
    expect(data.audiences).toEqual({
      deleteMany: {},
      create: [{ kind: 'SECTION', targetId: 's1' }],
    })
    expect(db.guideStepLink.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ stepId: 's1', kind: 'ITEM', targetId: 'i1', order: 0 })],
    })
  })

  it('persists worker template fields so saves do not wipe them', async () => {
    const res = await PUT(
      jsonRequest({
        steps: [{
          id: 's1',
          content: 'Clean the probe.',
          isTemplate: true,
          templateSubject: 'AKARANA COLLECTION',
          links: [{ kind: 'ITEM', targetId: 'i1' }],
        }],
      }),
      { params: { id: 'g1' } },
    )

    expect(res.status).toBe(200)
    const data = db.guide.update.mock.calls[0][0].data as Record<string, unknown>
    expect(data.steps).toMatchObject({
      update: [{
        where: { id: 's1' },
        data: { isTemplate: true, templateSubject: 'AKARANA COLLECTION' },
      }],
    })
    expect(await res.json()).toMatchObject({
      retrain: { significant: true, summaryText: 'STEP 1 TEMPLATE SUBJECT CHANGED' },
    })
  })

  it('leaves audiences untouched when the client omits them', async () => {
    const res = await PUT(jsonRequest({ title: 'NEW TITLE' }), { params: { id: 'g1' } })

    expect(res.status).toBe(200)
    const data = db.guide.update.mock.calls[0][0].data as Record<string, unknown>
    expect(data.title).toBe('NEW TITLE')
    expect('audiences' in data).toBe(false)
    expect(db.guideStepLink.createMany).not.toHaveBeenCalled()
  })

  const savedGuide = (over: Record<string, unknown> = {}) => ({
    id: 'g1',
    venueId: 'venue1',
    title: 'FOOD SAFETY',
    status: 'PUBLISHED',
    departmentId: null,
    isOnboarding: false,
    isTracked: true,
    audiences: [{ kind: 'SECTION', targetId: 's1' }],
    steps: [{ id: 's1' }],
    ...over,
  })

  it('stamps the content clock and prompts for a significant save', async () => {
    db.guide.update.mockResolvedValueOnce(savedGuide())

    const res = await PUT(
      jsonRequest({
        steps: [{ id: 's1', content: 'Scrub the probe, then rinse.', links: [{ kind: 'ITEM', targetId: 'i1' }] }],
      }),
      { params: { id: 'g1' } },
    )

    expect(res.status).toBe(200)
    const data = db.guide.update.mock.calls[0][0].data as Record<string, unknown>
    expect(data.lastContentChangeAt).toBeInstanceOf(Date)
    expect(data).not.toHaveProperty('version')
    expect(await res.json()).toMatchObject({
      retrain: { significant: true, canSchedule: true, summaryText: 'STEP 1 CONTENT CHANGED' },
    })
    expect(previewGuideRetrain).toHaveBeenCalledWith({ venueId: 'venue1', guideId: 'g1' })
  })

  it('does not stamp or prompt on a cosmetic save', async () => {
    db.guide.update.mockResolvedValueOnce(savedGuide())

    const res = await PUT(jsonRequest({ title: 'NEW TITLE' }), { params: { id: 'g1' } })

    const data = db.guide.update.mock.calls[0][0].data as Record<string, unknown>
    expect(data).not.toHaveProperty('lastContentChangeAt')
    expect(previewGuideRetrain).not.toHaveBeenCalled()
    expect(await res.json()).toMatchObject({
      retrain: { significant: false, canSchedule: false, summaryText: null },
    })
  })

  it('does not treat a stored guide PDF as removed on a cosmetic save', async () => {
    // The worker editor does not send pdfPath/pdfUrl, so omitting them from the
    // after-snapshot used to normalise to null and read as "PDF removed" on
    // EVERY save — opening the prompt and stamping the content clock.
    db.guide.findUnique.mockResolvedValue({
      ...storedGuide,
      pdfPath: '/api/upload/guide.pdf',
      pdfUrl: 'https://example.test/guide.pdf',
    })
    db.guide.update.mockResolvedValueOnce(
      savedGuide({ pdfPath: '/api/upload/guide.pdf', pdfUrl: 'https://example.test/guide.pdf' }),
    )

    const res = await PUT(jsonRequest({ title: 'NEW TITLE' }), { params: { id: 'g1' } })

    const data = db.guide.update.mock.calls[0][0].data as Record<string, unknown>
    expect(data.title).toBe('NEW TITLE')
    expect(data).not.toHaveProperty('lastContentChangeAt')
    expect(previewGuideRetrain).not.toHaveBeenCalled()
    expect(await res.json()).toMatchObject({
      retrain: { significant: false, canSchedule: false, summaryText: null },
    })
  })

  it('does not prompt on the folder drag-and-drop save of a guide with a stored PDF', async () => {
    db.guide.findUnique.mockResolvedValue({ ...storedGuide, pdfPath: '/api/upload/guide.pdf' })
    db.guide.update.mockResolvedValueOnce(savedGuide({ folderId: 'f2', pdfPath: '/api/upload/guide.pdf' }))

    const res = await PUT(jsonRequest({ folderId: 'f2' }), { params: { id: 'g1' } })

    const data = db.guide.update.mock.calls[0][0].data as Record<string, unknown>
    expect(data.folderId).toBe('f2')
    expect(data).not.toHaveProperty('lastContentChangeAt')
    expect(previewGuideRetrain).not.toHaveBeenCalled()
    expect(await res.json()).toMatchObject({ retrain: { significant: false } })
  })

  it('does not prompt a floor STAFF editor without the assign grant', async () => {
    getWorkerSession.mockResolvedValue({ ...session, role: 'STAFF' })
    workerMayAssignTraining.mockResolvedValue(false)
    db.guide.update.mockResolvedValueOnce(savedGuide())

    const res = await PUT(
      jsonRequest({ steps: [{ id: 's1', content: 'Scrub the probe.' }] }),
      { params: { id: 'g1' } },
    )

    expect(await res.json()).toMatchObject({ retrain: { significant: true, canSchedule: false } })
    expect(previewGuideRetrain).not.toHaveBeenCalled()
  })

  it('does not prompt for a DRAFT or untracked guide', async () => {
    db.guide.update.mockResolvedValueOnce(savedGuide({ status: 'DRAFT' }))
    let res = await PUT(jsonRequest({ steps: [{ id: 's1', content: 'X' }] }), { params: { id: 'g1' } })
    expect((await res.json()).retrain.canSchedule).toBe(false)

    db.guide.update.mockResolvedValueOnce(savedGuide({ isTracked: false }))
    res = await PUT(jsonRequest({ steps: [{ id: 's1', content: 'X' }] }), { params: { id: 'g1' } })
    expect((await res.json()).retrain.canSchedule).toBe(false)
    expect(previewGuideRetrain).not.toHaveBeenCalled()
  })

  it('keeps a stored SUPPLIER_INFO guide reference-only when the type is omitted', async () => {
    db.guide.findUnique.mockResolvedValue({ ...storedGuide, guideType: 'SUPPLIER_INFO' })

    const res = await PUT(jsonRequest({ title: 'BIDFOOD DROP-OFF', isTracked: true, requiresSignOff: true }), { params: { id: 'g1' } })

    expect(res.status).toBe(200)
    const data = db.guide.update.mock.calls[0][0].data as Record<string, unknown>
    expect(data.isTracked).toBe(false)
    expect(data.requiresSignOff).toBe(false)
  })

  it('refuses to re-type a guide that suppliers still point at', async () => {
    db.guide.findUnique.mockResolvedValue({ ...storedGuide, guideType: 'SUPPLIER_INFO' })
    db.supplier.count.mockResolvedValue(1)

    const res = await PUT(jsonRequest({ guideType: 'HOW_TO' }), { params: { id: 'g1' } })

    expect(res.status).toBe(409)
    expect(db.supplier.count).toHaveBeenCalledWith({ where: { dropOffGuideId: 'g1' } })
    expect(db.guide.update).not.toHaveBeenCalled()
  })

  it('allows a re-type when no supplier points at the guide', async () => {
    db.guide.findUnique.mockResolvedValue({ ...storedGuide, guideType: 'SUPPLIER_INFO' })
    db.supplier.count.mockResolvedValue(0)

    const res = await PUT(jsonRequest({ guideType: 'HOW_TO' }), { params: { id: 'g1' } })

    expect(res.status).toBe(200)
    expect(db.guide.update.mock.calls[0][0].data).toMatchObject({ guideType: 'HOW_TO' })
  })
})
