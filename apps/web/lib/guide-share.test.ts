import { describe, expect, it } from 'vitest'
import {
  buildPublicGuideView,
  cleanDeliveryLocation,
  guideShareUrl,
  withoutGuideShareToken,
  type PublicGuideSource,
} from './guide-share'
import type { ImageAnnotationLayer } from './image-annotations'

const annotation: ImageAnnotationLayer = {
  imageUrl: '/api/upload/step.png',
  data: { shapes: [], texts: [{ x: 0.2, y: 0.3, text: 'HERE', color: '#EF4444', size: 0.05 }] },
}

const source = {
  id: 'guide-secret-id',
  shareToken: 'share-secret-token-1234567890',
  audiences: [{ kind: 'SECTION', targetId: 'section-secret' }],
  pdfPath: '/api/upload/internal-attachment.pdf',
  pdfUrl: 'https://example.com/internal.pdf',
  title: 'BOAT SHED DELIVERY',
  description: 'Where to go on arrival.',
  category: 'DELIVERY',
  guideType: 'SUPPLIER_INFO',
  deliveryLocation: 'BOAT SHED',
  bodyHtml: '<p>Report to reception.</p><script>alert(1)</script>',
  venue: { name: 'AKARANA WATERFRONT' },
  steps: [
    {
      id: 'step-secret-id',
      heading: 'ARRIVAL',
      content: 'Scan the QR code.',
      imageUrl: '/api/upload/step.png',
      imageUrls: [],
      videoUrl: 'https://example.com/video',
      links: [{ kind: 'TASK', targetId: 'task-secret' }],
    },
  ],
} as unknown as PublicGuideSource

describe('buildPublicGuideView', () => {
  it('whitelists the public fields and drops internal data', () => {
    const view = buildPublicGuideView(
      source,
      new Map([
        ['step-secret-id', [annotation, { imageUrl: '/api/upload/other.png', data: { shapes: [], texts: [] } }]],
      ]),
    )

    expect(view).toEqual({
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
          videoUrl: 'https://example.com/video',
          imageAnnotations: [annotation],
        },
      ],
    })

    const raw = JSON.stringify(view)
    for (const forbidden of [
      'shareToken',
      'share-secret-token',
      'audiences',
      'section-secret',
      'pdfPath',
      'internal-attachment.pdf',
      'pdfUrl',
      'internal.pdf',
      'links',
      'task-secret',
      'guide-secret-id',
      'step-secret-id',
      '"id"',
    ]) {
      expect(raw).not.toContain(forbidden)
    }
  })

  it('drops an empty or script-only body', () => {
    const view = buildPublicGuideView({ ...source, bodyHtml: '<script>alert(1)</script>' })
    expect(view.bodyHtml).toBeNull()
  })
})

describe('cleanDeliveryLocation', () => {
  it('trims, collapses whitespace, uppercases and caps length', () => {
    expect(cleanDeliveryLocation('  kitchen   — under the stairs  ')).toBe('KITCHEN — UNDER THE STAIRS')
    expect(cleanDeliveryLocation('   ')).toBeNull()
    expect(cleanDeliveryLocation(null)).toBeNull()
    expect(cleanDeliveryLocation(42)).toBeNull()
    expect(cleanDeliveryLocation('a'.repeat(200))?.length).toBe(120)
  })
})

describe('guideShareUrl', () => {
  it('builds the public /g/<token> URL on a base with or without a trailing slash', () => {
    expect(guideShareUrl('abc123', 'https://hospo.example.com')).toBe('https://hospo.example.com/g/abc123')
    expect(guideShareUrl('abc123', 'https://hospo.example.com/')).toBe('https://hospo.example.com/g/abc123')
  })
})

describe('withoutGuideShareToken', () => {
  it('removes the raw token but keeps the rest of the row', () => {
    const cleaned = withoutGuideShareToken({ id: 'g1', shareToken: 'secret', shareEnabled: true })
    expect(cleaned).toEqual({ id: 'g1', shareEnabled: true })
    expect('shareToken' in cleaned).toBe(false)
  })
})
