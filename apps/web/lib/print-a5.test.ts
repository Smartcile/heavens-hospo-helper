import { describe, expect, it } from 'vitest'
import QRCode from 'qrcode'
import {
  fitPrintImageSize,
  generatePrintSheetPdf,
  renderPrintSheetPdf,
  printSheetToBuffer,
  type PrintSheetInput,
} from './print-a5'
import {
  DEFAULT_PRINT_PROFILE,
  PRINT_PREVIEW_CARD,
  sheetGeometry,
  type PrintProfileSpec,
} from './print-profiles'
import type { PrintBlock, PrintImageAsset } from './print-blocks'

function profile(overrides: Partial<PrintProfileSpec> = {}): PrintProfileSpec {
  return { ...DEFAULT_PRINT_PROFILE, ...overrides }
}

const VENUE = {
  name: 'HARBOUR BAR',
  address: '1 WHARF ST',
  brandPhone: '09 555 0000',
  brandEmail: 'hello@harbour.nz',
}

function baseInput(overrides: Partial<PrintSheetInput> = {}): PrintSheetInput {
  return {
    profile: profile({ remainderKind: 'ADVERT', blocks: [] }),
    venue: VENUE,
    card: PRINT_PREVIEW_CARD,
    ...overrides,
  }
}

async function fakeImage(): Promise<PrintImageAsset> {
  const dataUrl = await QRCode.toDataURL('image-fixture', { width: 64, margin: 0 })
  return { dataUrl, format: 'PNG', width: 64, height: 64 }
}

interface PdfTextItem {
  str: string
  xMm: number
  /** Distance from the top of the page to the text baseline, in mm. */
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
    getPage: (n: number) => Promise<{
      getTextContent: () => Promise<{ items: unknown[] }>
    }>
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

describe('A5 voucher sheet geometry + cut line', () => {
  it('renders A5 landscape at 210 x 148 mm', async () => {
    const doc = await generatePrintSheetPdf(baseInput())
    expect(doc.internal.pageSize.getWidth()).toBeCloseTo(210, 3)
    expect(doc.internal.pageSize.getHeight()).toBeCloseTo(148, 3)
  })

  it('supports A4 and portrait paper sizes from the profile', async () => {
    const a4 = await generatePrintSheetPdf(
      baseInput({ profile: profile({ paper: 'A4', orientation: 'LANDSCAPE' }) }),
    )
    expect(a4.internal.pageSize.getWidth()).toBeCloseTo(297, 3)
    expect(a4.internal.pageSize.getHeight()).toBeCloseTo(210, 3)

    const portrait = await generatePrintSheetPdf(
      baseInput({ profile: profile({ paper: 'A5', orientation: 'PORTRAIT' }) }),
    )
    expect(portrait.internal.pageSize.getWidth()).toBeCloseTo(148, 3)
    expect(portrait.internal.pageSize.getHeight()).toBeCloseTo(210, 3)
  })

  it('draws a dotted cut line at the left or right stub boundary', async () => {
    const left = sheetGeometry(profile({ stubSide: 'LEFT', stubRatio: 0.3 }))
    const leftPdf = printSheetToBuffer(await generatePrintSheetPdf(baseInput())).toString('latin1')
    expect(leftPdf).toMatch(/\[[\d.]+ [\d.]+\] 0\. d/)
    expect(leftPdf).toContain('[] 0. d')
    expect(cutLineXmm(leftPdf)).toBeCloseTo(left.cutX, 2)

    const right = sheetGeometry(profile({ stubSide: 'RIGHT', stubRatio: 0.3 }))
    const rightPdf = printSheetToBuffer(
      await generatePrintSheetPdf(baseInput({ profile: profile({ stubSide: 'RIGHT', stubRatio: 0.3 }) })),
    ).toString('latin1')
    expect(cutLineXmm(rightPdf)).toBeCloseTo(right.cutX, 2)
    expect(right.cutX).toBe(147)
  })
})

describe('A5 voucher sheet content', () => {
  it('prints voucher details on the stub and renders every advert block in the remainder', async () => {
    const png = await fakeImage()
    const blocks: PrintBlock[] = [
      { id: 't1', type: 'TEXT', text: 'HELLO {{card.customer}} — {{brand.name}}', style: 'HEADING' },
      { id: 't2', type: 'TEXT', text: 'Gift {{card.amount}} for voucher {{card.number}}', style: 'BODY' },
      { id: 'f1', type: 'FIELD', key: 'card.issueDate', label: 'ISSUED ON', style: 'BODY' },
      {
        id: 'o1',
        type: 'OFFER',
        title: 'WEEKEND SPECIAL',
        body: 'TWO FOR ONE COCKTAILS',
        validUntil: '31 DEC 2026',
        terms: 'ONE PER TABLE',
      },
      { id: 'u1', type: 'URL', label: 'BOOK NOW', url: 'https://harbour.example/book' },
      { id: 'i1', type: 'IMAGE', file: 'print-photo.png', caption: 'OUR DINING ROOM' },
      { id: 'q1', type: 'QR', value: 'https://harbour.example/menu', label: 'SCAN FOR MENU' },
    ]
    const input = baseInput({
      // A4 gives the advert stack enough height for every block type in one render.
      profile: profile({ paper: 'A4', orientation: 'LANDSCAPE', remainderKind: 'ADVERT', blocks }),
      loadImage: async () => png,
      makeQr: async () => (await QRCode.toDataURL('https://harbour.example/menu', { width: 128, margin: 0 })),
    })
    const { extractPdfText } = await import('./pdf-text.server')
    const doc = await generatePrintSheetPdf(input)
    const buffer = printSheetToBuffer(doc)
    const { text, pages } = await extractPdfText(buffer)

    expect(pages).toBe(1)
    // Stub
    expect(text).toContain('HARBOUR BAR')
    expect(text).toContain('GIFT VOUCHER')
    expect(text).toContain('$100.00')
    expect(text).toContain('VOUCHER NO. 20260001')
    expect(text).toContain('FOR SAMPLE CUSTOMER')
    expect(text).toContain('09 555 0000')
    // Advert blocks (tokens resolved)
    expect(text).toContain('HELLO SAMPLE CUSTOMER')
    expect(text).toContain('Gift $100.00 for voucher 20260001')
    expect(text).toContain('ISSUED ON')
    expect(text).toContain('WEEKEND SPECIAL')
    expect(text).toContain('TWO FOR ONE COCKTAILS')
    expect(text).toContain('VALID UNTIL: 31 DEC 2026')
    expect(text).toContain('ONE PER TABLE')
    expect(text).toContain('BOOK NOW')
    expect(text).toContain('https://harbour.example/book')
    expect(text).toContain('OUR DINING ROOM')
    expect(text).toContain('SCAN FOR MENU')
  })

  it('keeps stub text on the stub side and remainder blocks off the cut line (left vs right)', async () => {
    const blocks: PrintBlock[] = [
      { id: 't1', type: 'TEXT', text: 'ADVERT REMAINDER COPY', style: 'BODY' },
    ]
    const leftBuffer = await renderPrintSheetPdf(
      baseInput({ profile: profile({ remainderKind: 'ADVERT', blocks }) }),
    )
    const leftItems = await pdfTextItems(leftBuffer)
    const advert = leftItems.find((c) => c.str.includes('ADVERT REMAINDER COPY'))
    expect(advert).toBeTruthy()
    expect(advert!.xMm).toBeGreaterThanOrEqual(71) // remainder inner starts at 63 + 8
    const stub = leftItems.find((c) => c.str === 'GIFT VOUCHER')
    expect(stub).toBeTruthy()
    expect(stub!.xMm + 20).toBeLessThan(63) // stub text lies inside the left stub

    const rightBuffer = await renderPrintSheetPdf(
      baseInput({
        profile: profile({ remainderKind: 'ADVERT', blocks, stubSide: 'RIGHT' }),
      }),
    )
    const rightItems = await pdfTextItems(rightBuffer)
    const rightAdvert = rightItems.find((c) => c.str.includes('ADVERT REMAINDER COPY'))
    expect(rightAdvert!.xMm).toBeGreaterThanOrEqual(8)
    expect(rightAdvert!.xMm).toBeLessThan(147)
    const rightStub = rightItems.find((c) => c.str === 'GIFT VOUCHER')
    expect(rightStub!.xMm).toBeGreaterThan(147)
    expect(rightStub!.xMm).toBeLessThan(202)
  })

  it('clips long advert copy inside the remainder panel so it never draws past the page edge', async () => {
    const longBlock: PrintBlock = {
      id: 'long',
      type: 'TEXT',
      // Long enough to overflow the 132mm remainder height several times over.
      text: `${'LONG LINE OF ADVERT COPY '.repeat(120)}FINAL-SENTINEL-WORD`,
      style: 'HEADING',
    }
    const buffer = await renderPrintSheetPdf(
      baseInput({ profile: profile({ remainderKind: 'ADVERT', blocks: [longBlock] }) }),
    )
    const items = await pdfTextItems(buffer)
    expect(items.some((c) => c.str.includes('LONG LINE OF ADVERT COPY'))).toBe(true)
    expect(items.some((c) => c.str.includes('FINAL-SENTINEL-WORD'))).toBe(false)
    for (const item of items) {
      expect(item.baselineFromTopMm).toBeGreaterThanOrEqual(8)
      expect(item.baselineFromTopMm).toBeLessThanOrEqual(140)
    }
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-')
  })

  it('runs all drawn text through pdfSafe and replaces unicode glyphs', async () => {
    const blocks: PrintBlock[] = [
      { id: 't1', type: 'TEXT', text: 'Café → Special — Offer • “Today”', style: 'BODY' },
    ]
    const { extractPdfText } = await import('./pdf-text.server')
    const buffer = await renderPrintSheetPdf(
      baseInput({ profile: profile({ remainderKind: 'ADVERT', blocks }), venue: { name: 'Café → Bar' } }),
    )
    const { text } = await extractPdfText(buffer)
    expect(text).toContain('Caf? -> Special - Offer - "Today"')
    expect(text).toContain('Caf? -> Bar')
    expect(text).not.toContain('→')
  })

  it('renders the VOUCHER, MESSAGE and BLANK remainder presets', async () => {
    const { extractPdfText } = await import('./pdf-text.server')

    const voucherBuffer = await renderPrintSheetPdf(
      baseInput({ profile: profile({ remainderKind: 'VOUCHER' }), card: { ...PRINT_PREVIEW_CARD, amount: 75 } }),
    )
    const voucherText = (await extractPdfText(voucherBuffer)).text
    expect(voucherText.match(/GIFT VOUCHER/g)?.length).toBeGreaterThanOrEqual(2)
    expect(voucherText.match(/\$75\.00/g)?.length).toBeGreaterThanOrEqual(2)

    const messageBuffer = await renderPrintSheetPdf(
      baseInput({
        profile: profile({ remainderKind: 'MESSAGE' }),
        card: { ...PRINT_PREVIEW_CARD, message: 'HAPPY DAY' },
      }),
    )
    const messageText = (await extractPdfText(messageBuffer)).text
    expect(messageText).toContain('HAPPY DAY')
    // The brand appears on both the stub and the MESSAGE remainder panel.
    expect(messageText.match(/HARBOUR BAR/g)?.length).toBeGreaterThanOrEqual(2)

    const blankBuffer = await renderPrintSheetPdf(
      baseInput({
        profile: profile({ remainderKind: 'BLANK' }),
        card: { ...PRINT_PREVIEW_CARD, message: 'HAPPY DAY' },
      }),
    )
    const blankText = (await extractPdfText(blankBuffer)).text
    expect(blankText).toContain('GIFT VOUCHER')
    expect(blankText).toContain('VOUCHER NO. 20260001')
    // BLANK renders no remainder: the brand appears only on the stub.
    expect(blankText.match(/HARBOUR BAR/g)?.length).toBe(1)
  })

  it('falls back to venue name/address when brand fields are blank, and never leaks Akarana copy', async () => {
    const { extractPdfText } = await import('./pdf-text.server')
    const buffer = await renderPrintSheetPdf(
      baseInput({
        profile: profile({ remainderKind: 'MESSAGE' }),
        venue: { name: 'NORTH SHORE BISTRO', address: '5 QUEEN ST' },
      }),
    )
    const { text } = await extractPdfText(buffer)
    expect(text).toContain('NORTH SHORE BISTRO')
    expect(text).toContain('5 QUEEN ST')
    expect(text.toUpperCase()).not.toContain('AKARANA')
  })

  it('renders a placeholder for missing images and handles oversized image metadata', async () => {
    const missingBlocks: PrintBlock[] = [
      { id: 'i1', type: 'IMAGE', file: 'print-missing.png', caption: '' },
    ]
    const doc = await generatePrintSheetPdf(
      baseInput({
        profile: profile({ remainderKind: 'ADVERT', blocks: missingBlocks }),
        loadImage: async () => null,
      }),
    )
    const { extractPdfText } = await import('./pdf-text.server')
    const { text } = await extractPdfText(printSheetToBuffer(doc))
    expect(text).toContain('IMAGE UNAVAILABLE')

    const png = await fakeImage()
    const oversizedBlocks: PrintBlock[] = [
      { id: 'i2', type: 'IMAGE', file: 'print-huge.png', caption: '' },
    ]
    const oversizedBuffer = await renderPrintSheetPdf(
      baseInput({
        profile: profile({ remainderKind: 'ADVERT', blocks: oversizedBlocks }),
        loadImage: async () => ({ ...png, width: 8000, height: 4000 }),
      }),
    )
    expect(oversizedBuffer.toString('latin1')).toContain('/Subtype /Image')
    // Fit inside the 131 x 44 mm image box without overflowing the panel.
    const fitted = fitPrintImageSize(8000, 4000, 131, 44)
    expect(fitted.w).toBeLessThanOrEqual(131)
    expect(fitted.h).toBeLessThanOrEqual(44)
    expect(fitted.w / fitted.h).toBeCloseTo(2, 3)
    expect(fitPrintImageSize(1, 1, 131, 44)).toEqual({ w: 44, h: 44 })
  })

  it('renders an empty ADVERT block stack without throwing', async () => {
    const buffer = await renderPrintSheetPdf(
      baseInput({ profile: profile({ remainderKind: 'ADVERT', blocks: [] }) }),
    )
    expect(buffer.length).toBeGreaterThan(100)
  })
})
