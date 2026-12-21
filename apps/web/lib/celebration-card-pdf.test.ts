import { describe, expect, it } from 'vitest'
import QRCode from 'qrcode'
import {
  celebrationCardToBuffer,
  generateCelebrationCardPdf,
  renderCelebrationCardPdf,
  type CelebrationCardPdfInput,
} from './celebration-card-pdf'
import { DEFAULT_PRINT_PROFILE, sheetGeometry, type PrintProfileSpec } from './print-profiles'
import type { PrintImageAsset } from './print-blocks'

function profile(overrides: Partial<PrintProfileSpec> = {}): PrintProfileSpec {
  return { ...DEFAULT_PRINT_PROFILE, ...overrides }
}

const VENUE = {
  name: 'Harbour Bar',
  address: '1 Wharf St',
  brandName: 'HARBOUR',
  brandPhone: '09 555 0000',
  brandEmail: 'hello@harbour.nz',
  brandWebsite: 'harbour.nz',
}

const CELEBRATION: CelebrationCardPdfInput['celebration'] = {
  occasion: 'BIRTHDAY',
  customOccasion: '',
  recipientName: 'Sue Lane',
  date: '2026-11-14',
  message: 'Have a wonderful day - see you soon!',
}

function baseInput(overrides: Partial<CelebrationCardPdfInput> = {}): CelebrationCardPdfInput {
  return {
    profile: profile(),
    venue: VENUE,
    celebration: CELEBRATION,
    ...overrides,
  }
}

interface PdfTextItem {
  str: string
  xMm: number
  baselineFromTopMm: number
}

async function pdfTextItems(buffer: Buffer): Promise<PdfTextItem[]> {
  const mod = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as {
    getDocument?: (src: unknown) => { promise: Promise<unknown> }
    default?: { getDocument: (src: unknown) => { promise: Promise<unknown> } }
  }
  const pdfjs = (mod.default ?? mod) as {
    getDocument: (src: unknown) => { promise: Promise<unknown> }
  }
  const doc = (await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useWorkerFetch: false,
    isEvalSupported: false,
    disableFontFace: true,
  }).promise) as {
    getPage: (n: number) => Promise<{ getTextContent: () => Promise<{ items: unknown[] }> }>
  }
  const page = await doc.getPage(1)
  const content = await page.getTextContent()
  const items: PdfTextItem[] = []
  for (const raw of content.items) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as { str?: unknown; transform?: unknown }
    if (typeof item.str !== 'string' || !Array.isArray(item.transform)) continue
    const xPt = Number(item.transform[4] ?? 0)
    const yPt = Number(item.transform[5] ?? 0)
    items.push({
      str: item.str,
      xMm: (xPt * 25.4) / 72,
      baselineFromTopMm: 148 - (yPt * 25.4) / 72,
    })
  }
  return items
}

function cutLineXmm(pdf: string): number {
  const match = /([\d.]+) ([\d.]+) m\n([\d.]+) ([\d.]+) l/.exec(pdf)
  if (!match) throw new Error('no line segment found in PDF content stream')
  return (Number(match[1]) * 25.4) / 72
}

describe('celebration card PDF geometry', () => {
  it('renders A5 landscape at 210 x 148 mm', async () => {
    const doc = await generateCelebrationCardPdf(baseInput())
    expect(doc.internal.pageSize.getWidth()).toBeCloseTo(210, 3)
    expect(doc.internal.pageSize.getHeight()).toBeCloseTo(148, 3)
  })

  it('follows the print profile paper/orientation', async () => {
    const a4 = await generateCelebrationCardPdf(
      baseInput({ profile: profile({ paper: 'A4', orientation: 'LANDSCAPE' }) }),
    )
    expect(a4.internal.pageSize.getWidth()).toBeCloseTo(297, 3)
    expect(a4.internal.pageSize.getHeight()).toBeCloseTo(210, 3)

    const portrait = await generateCelebrationCardPdf(
      baseInput({ profile: profile({ paper: 'A5', orientation: 'PORTRAIT' }) }),
    )
    expect(portrait.internal.pageSize.getWidth()).toBeCloseTo(148, 3)
    expect(portrait.internal.pageSize.getHeight()).toBeCloseTo(210, 3)
  })

  it('draws a dotted cut line at the profile stub boundary (left and right)', async () => {
    const leftGeo = sheetGeometry(profile({ stubSide: 'LEFT', stubRatio: 0.3 }))
    const leftPdf = celebrationCardToBuffer(await generateCelebrationCardPdf(baseInput())).toString('latin1')
    expect(leftPdf).toMatch(/\[[\d.]+ [\d.]+\] 0\. d/)
    expect(leftPdf).toContain('[] 0. d')
    expect(cutLineXmm(leftPdf)).toBeCloseTo(leftGeo.cutX, 2)

    const rightGeo = sheetGeometry(profile({ stubSide: 'RIGHT', stubRatio: 0.3 }))
    const rightPdf = celebrationCardToBuffer(
      await generateCelebrationCardPdf(baseInput({ profile: profile({ stubSide: 'RIGHT', stubRatio: 0.3 }) })),
    ).toString('latin1')
    expect(cutLineXmm(rightPdf)).toBeCloseTo(rightGeo.cutX, 2)
    expect(rightGeo.cutX).toBe(147)
  })

  it('respects a non-default stub ratio', async () => {
    const geo = sheetGeometry(profile({ stubRatio: 0.25 }))
    const pdf = celebrationCardToBuffer(
      await generateCelebrationCardPdf(baseInput({ profile: profile({ stubRatio: 0.25 }) })),
    ).toString('latin1')
    expect(cutLineXmm(pdf)).toBeCloseTo(geo.cutX, 2)
    expect(geo.cutX).toBeCloseTo(52.5, 3)
  })
})

describe('celebration card PDF content', () => {
  it('renders the celebration card in the remainder and an attached voucher on the stub', async () => {
    const voucher = {
      number: '20260009',
      amount: 50,
      customerName: 'Voucher Buyer',
      issueDate: '01-09-2026',
      message: 'Enjoy a treat on us',
    }
    const buffer = await renderCelebrationCardPdf(baseInput({ voucher }))
    const { extractPdfText } = await import('./pdf-text.server')
    const { text, pages } = await extractPdfText(buffer)

    expect(pages).toBe(1)
    // Stub — existing voucher details (never altered).
    expect(text).toContain('GIFT VOUCHER')
    expect(text).toContain('$50.00')
    expect(text).toContain('VOUCHER NO. 20260009')
    expect(text).toContain('ISSUED 01-09-2026')
    expect(text).toContain('FOR Voucher Buyer')
    expect(text).toContain('Enjoy a treat on us')
    // Remainder — celebration card.
    expect(text).toContain('HARBOUR')
    expect(text).toContain('HAPPY BIRTHDAY')
    expect(text).toContain('DEAR Sue Lane,')
    expect(text).toContain('14 NOVEMBER 2026')
    expect(text).toContain('Have a wonderful day - see you soon!')
    expect(text).toContain('09 555 0000')
  })

  it('renders a card-only sheet with a branded celebration stub when no voucher is attached', async () => {
    const buffer = await renderCelebrationCardPdf(baseInput())
    const { extractPdfText } = await import('./pdf-text.server')
    const { text } = await extractPdfText(buffer)

    expect(text).toContain('CELEBRATION CARD')
    expect(text).toContain('FOR Sue Lane')
    expect(text).toContain('HAPPY BIRTHDAY')
    expect(text).toContain('DEAR Sue Lane,')
    expect(text).not.toContain('GIFT VOUCHER')
    expect(text).not.toContain('VOUCHER NO.')
  })

  it('renders every occasion heading plus custom occasion copy', async () => {
    const { extractPdfText } = await import('./pdf-text.server')
    for (const [occasion, expected] of [
      ['ANNIVERSARY', 'HAPPY ANNIVERSARY'],
      ['WEDDING', 'HAPPY WEDDING DAY'],
    ] as const) {
      const buffer = await renderCelebrationCardPdf(
        baseInput({ celebration: { ...CELEBRATION, occasion } }),
      )
      const { text } = await extractPdfText(buffer)
      expect(text).toContain(expected)
    }

    const custom = await renderCelebrationCardPdf(
      baseInput({
        celebration: {
          ...CELEBRATION,
          occasion: 'OTHER',
          customOccasion: 'Diwali → Lights',
          message: 'Best wishes — “Sue”',
        },
      }),
    )
    const { text } = await extractPdfText(custom)
    expect(text).toContain('Diwali -> Lights')
    expect(text).toContain('Best wishes - "Sue"')
    expect(text).not.toContain('→')
    expect(text).not.toContain('—')
  })

  it('keeps stub text left of the cut line and remainder text right of it (left stub)', async () => {
    const geo = sheetGeometry(profile())
    const buffer = await renderCelebrationCardPdf(
      baseInput({
        voucher: {
          number: '20260009',
          amount: 50,
          customerName: 'Voucher Buyer',
          issueDate: '01-09-2026',
          message: null,
        },
      }),
    )
    const items = await pdfTextItems(buffer)
    const voucherNo = items.find((i) => i.str.includes('VOUCHER NO.'))
    const heading = items.find((i) => i.str.includes('HAPPY BIRTHDAY'))
    expect(voucherNo).toBeTruthy()
    expect(heading).toBeTruthy()
    expect(voucherNo!.xMm).toBeLessThan(geo.cutX)
    expect(heading!.xMm).toBeGreaterThan(geo.cutX)
    for (const item of items) {
      expect(item.xMm).toBeGreaterThanOrEqual(0)
      expect(item.xMm).toBeLessThanOrEqual(geo.pageW)
    }
  })

  it('places the voucher stub on the right short edge when the profile says RIGHT', async () => {
    const geo = sheetGeometry(profile({ stubSide: 'RIGHT', stubRatio: 0.3 }))
    const buffer = await renderCelebrationCardPdf(
      baseInput({
        profile: profile({ stubSide: 'RIGHT', stubRatio: 0.3 }),
        voucher: {
          number: '20260009',
          amount: 50,
          customerName: 'Voucher Buyer',
          issueDate: '01-09-2026',
          message: null,
        },
      }),
    )
    const items = await pdfTextItems(buffer)
    const voucherNo = items.find((i) => i.str.includes('VOUCHER NO.'))
    const heading = items.find((i) => i.str.includes('HAPPY BIRTHDAY'))
    expect(voucherNo).toBeTruthy()
    expect(heading).toBeTruthy()
    expect(voucherNo!.xMm).toBeGreaterThan(geo.cutX)
    expect(heading!.xMm).toBeLessThan(geo.cutX)
  })

  it('clips a long message inside the remainder panel (never below the margin or across the cut)', async () => {
    const geo = sheetGeometry(profile())
    const longMessage = Array.from({ length: 40 }, (_, i) => `LINE ${i + 1} WISHES FOR YOU`).join('\n')
    const buffer = await renderCelebrationCardPdf(
      baseInput({
        celebration: { ...CELEBRATION, message: longMessage },
      }),
    )
    const items = await pdfTextItems(buffer)
    expect(items.length).toBeGreaterThan(0)
    for (const item of items) {
      // Bottom margin of the A5 landscape sheet is 8mm (baseline <= 140mm).
      expect(item.baselineFromTopMm).toBeLessThanOrEqual(148 - geo.margin + 0.01)
      expect(item.xMm).toBeGreaterThanOrEqual(0)
      expect(item.xMm).toBeLessThanOrEqual(geo.pageW)
    }
    expect(items.some((i) => i.str.includes('HAPPY BIRTHDAY'))).toBe(true)
  })

  it('loads the venue logo via the image loader and tolerates a missing image', async () => {
    const dataUrl = await QRCode.toDataURL('logo-fixture', { width: 64, margin: 0 })
    const logo: PrintImageAsset = { dataUrl, format: 'PNG', width: 64, height: 64 }
    const seen: string[] = []
    const withLogo = await generateCelebrationCardPdf(
      baseInput({
        venue: { ...VENUE, brandLogoFile: 'print-logo.png' },
        loadImage: async (file) => {
          seen.push(file)
          return logo
        },
      }),
    )
    expect(seen).toEqual(['print-logo.png'])
    expect(withLogo.internal.pageSize.getWidth()).toBeCloseTo(210, 3)

    const missing = await generateCelebrationCardPdf(
      baseInput({
        venue: { ...VENUE, brandLogoFile: 'missing.png' },
        loadImage: async () => null,
      }),
    )
    expect(missing.internal.pageSize.getWidth()).toBeCloseTo(210, 3)
  })

  it('falls back to the venue name when no brand name is set', async () => {
    const buffer = await renderCelebrationCardPdf(
      baseInput({
        venue: { name: 'Harbour Bar', address: '1 Wharf St' },
      }),
    )
    const { extractPdfText } = await import('./pdf-text.server')
    const { text } = await extractPdfText(buffer)
    expect(text).toContain('Harbour Bar')
    expect(text).toContain('HAPPY BIRTHDAY')
  })
})
