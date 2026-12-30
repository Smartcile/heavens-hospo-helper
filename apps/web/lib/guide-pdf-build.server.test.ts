import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, buildTargetIndex, buildPdfTable, attachTargets } = vi.hoisted(() => ({
  prisma: { imageAnnotation: { findMany: vi.fn() } },
  buildTargetIndex: vi.fn(async () => new Map()),
  buildPdfTable: vi.fn(async () => null),
  attachTargets: vi.fn((links: { id: string; kind: string; note: string | null; qty: number | null }[]) =>
    links.map((link) => ({
      ...link,
      target: { id: 't1', label: 'CHECK FRIDGE TEMPERATURES', sub: null, imageUrl: null, missing: false },
    })),
  ),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/guide-links.server', () => ({ buildTargetIndex }))
vi.mock('@/lib/guide-links', () => ({ attachTargets }))
vi.mock('@/lib/reference-table.server', () => ({ buildPdfTable }))
vi.mock('@/lib/guide-pdf', () => ({ loadImageDataUrl: vi.fn(async () => null) }))

import { buildGuidePdfData, type GuidePdfSourceGuide } from './guide-pdf-build.server'

const guide: GuidePdfSourceGuide = {
  title: 'BOAT SHED DELIVERY',
  description: 'Where to go on arrival.',
  category: 'DELIVERY',
  guideType: 'SUPPLIER_INFO',
  deliveryLocation: 'BOAT SHED',
  bodyHtml: '<p>Report to reception.</p>',
  requiresSignOff: false,
  isTracked: false,
  tableColumns: null,
  venue: { name: 'AKARANA WATERFRONT' },
  steps: [
    {
      id: 's1',
      heading: 'ARRIVAL',
      content: 'Scan the QR code.',
      imageUrl: null,
      imageUrls: [],
      videoUrl: null,
      videoPath: null,
      links: [{ id: 'l1', kind: 'TASK', targetId: 't1', qty: null, note: null, order: 0 }],
    },
  ],
  tableRows: [],
}

describe('buildGuidePdfData', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prisma.imageAnnotation.findMany.mockResolvedValue([])
  })

  it('admin variant resolves step links and keeps tracking data', async () => {
    const [data] = await buildGuidePdfData([guide], 'admin')

    expect(buildTargetIndex).toHaveBeenCalled()
    expect(data.variant).toBe('admin')
    expect(data.deliveryLocation).toBe('BOAT SHED')
    expect(data.isTracked).toBe(false)
    expect(data.steps[0].links).toEqual([
      expect.objectContaining({ kind: 'TASK', label: 'CHECK FRIDGE TEMPERATURES' }),
    ])
    expect(data.body).toContain('Report to reception.')
  })

  it('supplier variant skips link resolution and leaves steps with no links', async () => {
    const [data] = await buildGuidePdfData([guide], 'supplier')

    expect(buildTargetIndex).not.toHaveBeenCalled()
    expect(attachTargets).not.toHaveBeenCalled()
    expect(data.variant).toBe('supplier')
    expect(data.deliveryLocation).toBe('BOAT SHED')
    expect(data.steps[0].links).toEqual([])
    expect(data.steps[0].content).toBe('Scan the QR code.')
  })

  it('loads step annotations for both variants', async () => {
    prisma.imageAnnotation.findMany.mockResolvedValue([
      { usageKey: 'guide-step:s1', imageUrl: '/api/upload/a.png', data: { shapes: [], texts: [] } },
    ])

    await buildGuidePdfData([guide], 'supplier')

    expect(prisma.imageAnnotation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null }),
      }),
    )
  })
})
