import { describe, it, expect, vi, beforeEach } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { db, getWorkerSession, workerGuideAccess, workerMayAssignTraining, resolveStaffGuides } = vi.hoisted(() => ({
  db: {
    guide: { create: vi.fn() },
    guideFolder: { findMany: vi.fn(async () => []) },
    guideRetrainRequest: { findMany: vi.fn(async () => []) },
  },
  getWorkerSession: vi.fn(),
  workerGuideAccess: vi.fn(),
  workerMayAssignTraining: vi.fn(async () => false),
  resolveStaffGuides: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma: db }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-guide-access', () => ({ workerGuideAccess, workerMayAssignTraining }))
vi.mock('@/lib/guides', () => ({ resolveStaffGuides }))
vi.mock('@/lib/worker-task-access.server', () => ({ workerTaskAccess: vi.fn() }))

import { GET, POST } from '@/app/api/worker/guides/route'

const session = {
  staffId: 'staff1',
  venueId: 'venue1',
  firstName: 'ALEX',
  role: 'MANAGER',
}

function jsonRequest(body: unknown) {
  return { json: async () => body } as unknown as Parameters<typeof POST>[0]
}

describe('POST /api/worker/guides', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getWorkerSession.mockResolvedValue(session)
    workerGuideAccess.mockResolvedValue({ canEdit: true, canPublish: true })
    db.guide.create.mockResolvedValue({ id: 'g1' })
  })

  it('creates audiences and step links', async () => {
    const res = await POST(
      jsonRequest({
        title: 'FOOD SAFETY',
        steps: [{ content: 'Clean the probe.', links: [{ kind: 'ITEM', targetId: 'i1' }] }],
        audiences: [{ kind: 'DEPARTMENT', targetId: 'd1' }],
      }),
    )

    expect(res.status).toBe(201)
    expect(db.guide.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          audiences: { create: [{ kind: 'DEPARTMENT', targetId: 'd1' }] },
          steps: {
            create: [
              expect.objectContaining({
                links: { create: [expect.objectContaining({ kind: 'ITEM', targetId: 'i1', order: 0 })] },
              }),
            ],
          },
        }),
      }),
    )
  })

  it('keeps a SUPPLIER_INFO guide reference-only', async () => {
    await POST(
      jsonRequest({
        title: 'BIDFOOD DROP-OFF',
        guideType: 'SUPPLIER_INFO',
        isTracked: true,
        requiresSignOff: true,
        steps: [{ content: 'Use the back door.' }],
      }),
    )

    expect(db.guide.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ guideType: 'SUPPLIER_INFO', isTracked: false, requiresSignOff: false }),
      }),
    )
  })

  it('never returns the raw share token from a created guide', async () => {
    db.guide.create.mockResolvedValue({
      id: 'g1',
      shareEnabled: true,
      shareToken: 'secret-share-token-123',
    })
    const res = await POST(jsonRequest({ title: 'BOAT SHED', guideType: 'SUPPLIER_INFO' }))
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body).not.toHaveProperty('shareToken')
  })
})

describe('GET /api/worker/guides template context', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getWorkerSession.mockResolvedValue(session)
    workerGuideAccess.mockResolvedValue({ canEdit: false, canPublish: false })
    workerMayAssignTraining.mockResolvedValue(false)
    db.guideFolder.findMany.mockResolvedValue([])
    db.guideRetrainRequest.findMany.mockResolvedValue([])
  })

  it('returns each guide templateContext and template step fields', async () => {
    const templateContext = {
      venue: { name: 'HARBOUR', address: '1 QUAY ST', email: 'hi@harbour.example', hours: null },
      suppliers: [],
      today: '2026-12-30',
    }
    resolveStaffGuides.mockResolvedValue({
      staffId: 'staff1',
      items: [{
        id: 'g1',
        title: 'COLLECTION EMAIL',
        description: null,
        category: null,
        guideType: 'HOW_TO',
        bodyHtml: null,
        pdfPath: null,
        pdfUrl: null,
        requiresSignOff: false,
        isOnboarding: false,
        folderId: null,
        folder: null,
        updatedAt: new Date('2026-12-30T00:00:00.000Z'),
        lastSignificantChangeAt: null,
        source: 'ASSIGNED',
        assignmentReason: null,
        completed: false,
        completion: null,
        department: null,
        tableColumns: [],
        tableRows: [],
        templateContext,
        steps: [{
          id: 's1',
          order: 0,
          heading: null,
          content: 'Collect {{item_qty}}',
          imageUrl: null,
          imageUrls: [],
          videoUrl: null,
          videoPath: null,
          links: [],
          imageAnnotations: [],
          isTemplate: true,
          templateSubject: 'AKARANA COLLECTION',
        }],
      }],
      reference: [],
    })

    const res = await GET({ nextUrl: { searchParams: new URLSearchParams() } } as Parameters<typeof GET>[0])
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.items[0].templateContext).toEqual(templateContext)
    expect(body.items[0].steps[0]).toMatchObject({
      isTemplate: true,
      templateSubject: 'AKARANA COLLECTION',
    })
  })
})
