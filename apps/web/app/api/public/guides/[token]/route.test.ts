import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    guide: { findFirst: vi.fn() },
    imageAnnotation: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { GET } from './route'

const TOKEN = 'a'.repeat(48)

const GUIDE: Record<string, unknown> = {
  id: 'guide-secret-id',
  title: 'BOAT SHED DELIVERY',
  description: 'Where to go on arrival.',
  category: 'DELIVERY',
  guideType: 'SUPPLIER_INFO',
  status: 'PUBLISHED',
  deliveryLocation: 'BOAT SHED',
  bodyHtml: '<p>Report to reception.</p><script>alert(1)</script>',
  shareToken: TOKEN,
  shareEnabled: true,
  deletedAt: null,
  pdfPath: '/api/upload/internal-attachment.pdf',
  pdfUrl: 'https://example.com/internal.pdf',
  audiences: [{ kind: 'SECTION', targetId: 'section-secret' }],
  completions: [{ id: 'completion-secret' }],
  venue: { name: 'AKARANA WATERFRONT' },
  steps: [
    {
      id: 'step-secret-id',
      order: 0,
      heading: 'ARRIVAL',
      content: 'Scan the QR code.',
      imageUrl: '/api/upload/step.png',
      imageUrls: ['/api/upload/step.png'],
      videoUrl: null,
      videoPath: '/api/upload/internal-video.mp4',
      links: [{ id: 'link-secret', stepId: 'step-secret-id', kind: 'TASK', targetId: 'task-secret', qty: null, note: null, order: 0 }],
    },
  ],
  tableRows: [],
}

let guideFixture: Record<string, unknown> = { ...GUIDE }

function request(token = TOKEN) {
  return GET(new NextRequest(`http://localhost/api/public/guides/${token}`), { params: { token } })
}

beforeEach(() => {
  vi.clearAllMocks()
  guideFixture = { ...GUIDE }
  prisma.guide.findFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
    if (!guideFixture) return null
    if (where.shareToken !== guideFixture.shareToken) return null
    if (where.shareEnabled !== guideFixture.shareEnabled) return null
    if (where.status !== guideFixture.status) return null
    if (where.guideType !== guideFixture.guideType) return null
    if (where.deletedAt === null && guideFixture.deletedAt !== null) return null
    return guideFixture
  })
  prisma.imageAnnotation.findMany.mockResolvedValue([
    {
      usageKey: 'guide-step:step-secret-id',
      imageUrl: '/api/upload/step.png',
      data: { shapes: [], texts: [{ x: 0.2, y: 0.3, text: 'HERE', color: '#EF4444', size: 0.05 }] },
    },
  ])
})

describe('GET /api/public/guides/[token]', () => {
  it('serves a whitelisted, no-store public payload for a live shared SUPPLIER_INFO guide', async () => {
    const res = await request()
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')

    expect(prisma.guide.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          shareToken: TOKEN,
          shareEnabled: true,
          status: 'PUBLISHED',
          deletedAt: null,
          guideType: 'SUPPLIER_INFO',
        },
      }),
    )

    const body = await res.json()
    expect(body).toEqual({
      venueName: 'AKARANA WATERFRONT',
      title: 'BOAT SHED DELIVERY',
      description: 'Where to go on arrival.',
      category: 'DELIVERY',
      guideType: 'SUPPLIER_INFO',
      deliveryLocation: 'BOAT SHED',
      bodyHtml: '<p>Report to reception.</p>',
      steps: [
        {
          heading: 'ARRIVAL',
          content: 'Scan the QR code.',
          imageUrls: ['/api/upload/step.png'],
          videoUrl: null,
          imageAnnotations: [
            {
              imageUrl: '/api/upload/step.png',
              data: { shapes: [], texts: [{ x: 0.2, y: 0.3, text: 'HERE', color: '#EF4444', size: 0.05 }] },
            },
          ],
        },
      ],
    })

    const raw = JSON.stringify(body)
    for (const forbidden of [
      'shareToken',
      'share-secret',
      TOKEN,
      'links',
      'link-secret',
      'task-secret',
      'audiences',
      'section-secret',
      'completions',
      'completion-secret',
      'pdfPath',
      'internal-attachment.pdf',
      'pdfUrl',
      'internal.pdf',
      'videoPath',
      'internal-video.mp4',
      'guide-secret-id',
      'step-secret-id',
    ]) {
      expect(raw).not.toContain(forbidden)
    }
  })

  it('404s with no-store for a short token without hitting the database', async () => {
    const res = await request('short')
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ error: 'Not found' })
    expect(prisma.guide.findFirst).not.toHaveBeenCalled()
  })

  it.each([
    ['disabled', { shareEnabled: false }],
    ['draft', { status: 'DRAFT' }],
    ['soft-deleted', { deletedAt: new Date() }],
    ['re-typed', { guideType: 'HOW_TO' }],
    ['rotated token', { shareToken: 'b'.repeat(48) }],
  ])('404s with no-store when the guide is %s', async (_label, patch) => {
    guideFixture = { ...GUIDE, ...patch }

    const res = await request()
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json()
    expect(body).toEqual({ error: 'Not found' })
    expect(JSON.stringify(body)).not.toContain('BOAT SHED')
  })

  it('404s for an unknown token', async () => {
    guideFixture = {}
    const res = await request('z'.repeat(48))
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })
})
