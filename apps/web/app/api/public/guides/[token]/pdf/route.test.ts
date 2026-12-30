import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { guideByShareToken, buildGuidePdfData, generateGuidePdf, guidePdfToBuffer, guidePdfFilename } =
  vi.hoisted(() => ({
    guideByShareToken: vi.fn(),
    buildGuidePdfData: vi.fn(),
    generateGuidePdf: vi.fn(() => ({})),
    guidePdfToBuffer: vi.fn(() => Buffer.from('%PDF-1.4')),
    guidePdfFilename: vi.fn(() => 'BOAT SHED DELIVERY.pdf'),
  }))

vi.mock('@/lib/guide-share.server', () => ({ guideByShareToken }))
vi.mock('@/lib/guide-pdf-build.server', () => ({ buildGuidePdfData }))
vi.mock('@/lib/guide-pdf', () => ({ generateGuidePdf, guidePdfToBuffer, guidePdfFilename }))

import { GET } from './route'

const TOKEN = 'a'.repeat(48)

const GUIDE = {
  id: 'g1',
  title: 'BOAT SHED DELIVERY',
  pdfPath: '/api/upload/internal-attachment.pdf',
}

function call(query = '') {
  return GET(new NextRequest(`http://localhost/api/public/guides/${TOKEN}/pdf${query}`), {
    params: { token: TOKEN },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  guideByShareToken.mockResolvedValue(GUIDE)
  buildGuidePdfData.mockResolvedValue([{ venueName: 'AKARANA', title: 'BOAT SHED DELIVERY', steps: [] }])
})

describe('GET /api/public/guides/[token]/pdf', () => {
  it('404s with no-store for an invalid or revoked token', async () => {
    guideByShareToken.mockResolvedValue(null)
    const res = await call()
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ error: 'Not found' })
    expect(buildGuidePdfData).not.toHaveBeenCalled()
  })

  it('builds the supplier PDF variant and serves it as an attachment by default', async () => {
    const res = await call()
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="BOAT SHED DELIVERY.pdf"')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(buildGuidePdfData).toHaveBeenCalledWith([GUIDE], 'supplier')
    expect(await res.text()).toContain('%PDF-1.4')
  })

  it('serves inline when ?inline=1', async () => {
    const res = await call('?inline=1')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toBe('inline; filename="BOAT SHED DELIVERY.pdf"')
  })
})
