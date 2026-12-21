// A5 / A4 voucher + detachable stub PDF renderer (#538).
//
// Pure layout: no DB, no filesystem. The route passes an image loader for
// uploaded raster blocks (print-media.server) and QR codes are generated
// locally with `qrcode`. Every drawn string goes through `pdfSafe`; all
// content is laid out inside the panel bounds and clipped to the panel so
// nothing can cross the dotted cut line.

import { jsPDF } from 'jspdf'
import QRCode from 'qrcode'
import { pdfSafe } from '@/lib/pdf-safe'
import {
  buildPrintTokenData,
  formatPrintField,
  renderPrintTokens,
  resolvePrintBranding,
  type PrintBlock,
  type PrintCardSource,
  type PrintImageAsset,
  type PrintTextStyle,
  type PrintVenueSource,
} from '@/lib/print-blocks'
import {
  sheetGeometry,
  type PrintGeometry,
  type PrintProfileSpec,
  type PrintRect,
} from '@/lib/print-profiles'

const PT_TO_MM = 0.352778
const BLOCK_GAP_MM = 2.5

export type PrintImageLoader = (file: string) => Promise<PrintImageAsset | null>
export type PrintQrMaker = (value: string) => Promise<string | null>

export interface PrintSheetInput {
  profile: PrintProfileSpec
  venue?: PrintVenueSource | null
  card: PrintCardSource
  loadImage?: PrintImageLoader
  makeQr?: PrintQrMaker
}

export type FontStyle = 'normal' | 'bold' | 'italic' | 'bolditalic'

interface TextStyle {
  fontSize: number
  fontStyle: FontStyle
  color: number
}

const STYLE_SPECS: Record<PrintTextStyle, TextStyle> = {
  HEADING: { fontSize: 17, fontStyle: 'bold', color: 10 },
  BODY: { fontSize: 10, fontStyle: 'normal', color: 30 },
  ACCENT: { fontSize: 12, fontStyle: 'bold', color: 20 },
  SMALL: { fontSize: 7.5, fontStyle: 'normal', color: 80 },
}

async function defaultQr(value: string): Promise<string> {
  return QRCode.toDataURL(value, {
    width: 512,
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#000000', light: '#FFFFFF' },
  })
}

export async function safeLoadImage(
  loader: PrintImageLoader | undefined,
  file: string,
): Promise<PrintImageAsset | null> {
  if (!loader) return null
  try {
    return await loader(file)
  } catch {
    return null
  }
}

async function safeMakeQr(maker: PrintQrMaker | undefined, value: string): Promise<string | null> {
  try {
    return await (maker ?? defaultQr)(value)
  } catch {
    return null
  }
}

function textWidth(doc: jsPDF, text: string): number {
  try {
    return doc.getTextWidth(text)
  } catch {
    return text.length * 2
  }
}

/** Wrap text to a mm width, breaking long tokens by character. Caller sets the font. */
function wrapText(doc: jsPDF, raw: string, maxWidthMm: number): string[] {
  const safe = pdfSafe(raw)
  const paragraphs = safe.replace(/\r\n?/g, '\n').split('\n')
  const lines: string[] = []
  const maxW = Math.max(1, maxWidthMm)

  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push('')
      continue
    }
    const words = para.split(/\s+/).filter(Boolean)
    let line = ''
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word
      if (textWidth(doc, candidate) <= maxW) {
        line = candidate
        continue
      }
      if (line) {
        lines.push(line)
        line = ''
      }
      if (textWidth(doc, word) <= maxW) {
        line = word
        continue
      }
      let chunk = ''
      for (const ch of word) {
        if (textWidth(doc, chunk + ch) <= maxW) {
          chunk += ch
        } else {
          if (chunk) lines.push(chunk)
          chunk = ch
        }
      }
      line = chunk
    }
    if (line) lines.push(line)
  }
  return lines
}

export interface WrappedDrawOptions {
  x: number
  /** Top edge of the first line (mm from page top). */
  top: number
  maxW: number
  /** Bottom limit; no line is drawn past this y. */
  maxBottom: number
  fontSize: number
  fontStyle?: FontStyle
  align?: 'left' | 'center' | 'right'
  color?: number
  maxLines?: number
}

/** Draw wrapped, pdfSafe text bounded by `maxBottom`; returns the next top y. */
export function drawWrapped(doc: jsPDF, raw: string | null | undefined, opts: WrappedDrawOptions): number {
  if (!raw || !raw.trim()) return opts.top
  const lineH = opts.fontSize * PT_TO_MM * 1.25
  if (opts.top + lineH > opts.maxBottom + 0.001) return opts.top
  doc.setFont('helvetica', opts.fontStyle ?? 'normal')
  doc.setFontSize(opts.fontSize)
  doc.setTextColor(opts.color ?? 20)
  const lines = wrapText(doc, raw, opts.maxW)
  let top = opts.top
  let drawn = 0
  for (const line of lines) {
    if (opts.maxLines !== undefined && drawn >= opts.maxLines) break
    if (top + lineH > opts.maxBottom + 0.001) break
    const baseline = top + lineH * 0.8
    const align = opts.align ?? 'left'
    const x =
      align === 'center'
        ? opts.x + opts.maxW / 2
        : align === 'right'
          ? opts.x + opts.maxW
          : opts.x
    if (align === 'left') doc.text(line, x, baseline)
    else doc.text(line, x, baseline, { align })
    top += lineH
    drawn += 1
  }
  return top
}

/** Fit a pixel-sized image into a mm box while preserving aspect ratio. */
export function fitPrintImageSize(
  width: number,
  height: number,
  maxW: number,
  maxH: number,
): { w: number; h: number } {
  const pw = Math.max(1, width)
  const ph = Math.max(1, height)
  const ratio = Math.min(Math.max(0.0001, maxW) / pw, Math.max(0.0001, maxH) / ph)
  return { w: Math.max(0.1, pw * ratio), h: Math.max(0.1, ph * ratio) }
}

function drawImageFit(
  doc: jsPDF,
  asset: PrintImageAsset,
  x: number,
  y: number,
  maxW: number,
  maxH: number,
  center: boolean,
): { w: number; h: number } {
  const { w, h } = fitPrintImageSize(asset.width, asset.height, maxW, maxH)
  const dx = center ? x + (maxW - w) / 2 : x
  doc.addImage(asset.dataUrl, asset.format, dx, y, w, h)
  return { w, h }
}

export function withPanelClip(doc: jsPDF, rect: PrintRect, draw: () => void): void {
  doc.saveGraphicsState()
  doc.rect(rect.x, rect.y, rect.w, rect.h)
  doc.clip()
  doc.discardPath()
  try {
    draw()
  } finally {
    doc.restoreGraphicsState()
  }
}

export function contactLine(parts: (string | null | undefined)[]): string {
  return parts
    .map((p) => (p ?? '').trim())
    .filter(Boolean)
    .join('  ·  ')
}

export function drawStub(
  doc: jsPDF,
  geo: PrintGeometry,
  branding: ReturnType<typeof resolvePrintBranding>,
  data: ReturnType<typeof buildPrintTokenData>,
  logo: PrintImageAsset | null,
): void {
  const inner = geo.stubInner
  const bottom = inner.y + inner.h
  let top = inner.y

  if (logo) {
    const maxLogoH = Math.min(14, inner.h * 0.22)
    const size = drawImageFit(doc, logo, inner.x, top, inner.w, maxLogoH, true)
    top += size.h + 2
  }

  if (branding.name) {
    top = drawWrapped(doc, branding.name, {
      x: inner.x,
      top,
      maxW: inner.w,
      maxBottom: bottom,
      fontSize: 11,
      fontStyle: 'bold',
      align: 'center',
      color: 10,
      maxLines: 2,
    })
    top += 0.8
  }

  top = drawWrapped(doc, 'GIFT VOUCHER', {
    x: inner.x,
    top,
    maxW: inner.w,
    maxBottom: bottom,
    fontSize: 7,
    fontStyle: 'bold',
    align: 'center',
    color: 90,
  })
  top += 1.5

  top = drawWrapped(doc, data['card.amount'], {
    x: inner.x,
    top,
    maxW: inner.w,
    maxBottom: bottom,
    fontSize: 20,
    fontStyle: 'bold',
    align: 'center',
    color: 0,
  })
  top += 1.5

  top = drawWrapped(doc, `VOUCHER NO. ${data['card.number']}`, {
    x: inner.x,
    top,
    maxW: inner.w,
    maxBottom: bottom,
    fontSize: 8,
    fontStyle: 'bold',
    align: 'center',
    color: 20,
  })
  if (data['card.issueDate']) {
    top = drawWrapped(doc, `ISSUED ${data['card.issueDate']}`, {
      x: inner.x,
      top,
      maxW: inner.w,
      maxBottom: bottom,
      fontSize: 7,
      fontStyle: 'normal',
      align: 'center',
      color: 70,
    })
  }
  if (data['card.customer']) {
    top += 0.5
    top = drawWrapped(doc, `FOR ${data['card.customer']}`, {
      x: inner.x,
      top,
      maxW: inner.w,
      maxBottom: bottom,
      fontSize: 8,
      fontStyle: 'bold',
      align: 'center',
      color: 30,
    })
  }
  if (data['card.message']) {
    top += 1
    top = drawWrapped(doc, data['card.message'], {
      x: inner.x,
      top,
      maxW: inner.w,
      maxBottom: bottom,
      fontSize: 7,
      fontStyle: 'italic',
      align: 'center',
      color: 60,
    })
  }

  const contact = contactLine([branding.phone, branding.email, branding.website])
  if (contact) {
    const lineH = 6 * PT_TO_MM * 1.25
    let contactTop = bottom - lineH
    if (contactTop > top + 1) {
      contactTop = drawWrapped(doc, contact, {
        x: inner.x,
        top: contactTop,
        maxW: inner.w,
        maxBottom: bottom,
        fontSize: 6,
        fontStyle: 'normal',
        align: 'center',
        color: 90,
      })
    }
  }
}

function drawPlaceholder(doc: jsPDF, x: number, top: number, w: number, bottom: number, label: string, preferredH: number): number {
  const boxH = Math.min(preferredH, bottom - top)
  if (boxH <= 5) return top
  doc.setDrawColor(140)
  doc.setLineWidth(0.2)
  doc.setLineDashPattern([1, 1], 0)
  doc.rect(x, top, w, boxH)
  doc.setLineDashPattern([], 0)
  const textH = 7 * PT_TO_MM * 1.25
  drawWrapped(doc, label, {
    x,
    top: top + Math.max(0, boxH / 2 - textH / 2),
    maxW: w,
    maxBottom: top + boxH,
    fontSize: 7,
    fontStyle: 'normal',
    align: 'center',
    color: 120,
  })
  return top + boxH + BLOCK_GAP_MM
}

function drawAdvertBlocks(
  doc: jsPDF,
  geo: PrintGeometry,
  blocks: PrintBlock[],
  data: ReturnType<typeof buildPrintTokenData>,
  prepared: Map<number, PrintImageAsset | string | null>,
): void {
  const inner = geo.remainderInner
  const bottom = inner.y + inner.h
  let top = inner.y
  const x = inner.x
  const width = inner.w

  for (let i = 0; i < blocks.length; i++) {
    if (top >= bottom) break
    const block = blocks[i]

    if (block.type === 'TEXT') {
      const text = renderPrintTokens(block.text, data)
      if (!text.trim()) continue
      const style = STYLE_SPECS[block.style] ?? STYLE_SPECS.BODY
      top = drawWrapped(doc, text, {
        x,
        top,
        maxW: width,
        maxBottom: bottom,
        fontSize: style.fontSize,
        fontStyle: style.fontStyle,
        color: style.color,
      })
      top += BLOCK_GAP_MM
      continue
    }

    if (block.type === 'FIELD') {
      const value = formatPrintField(block.key, data)
      if (!value) continue
      if (block.label) {
        top = drawWrapped(doc, block.label, {
          x,
          top,
          maxW: width,
          maxBottom: bottom,
          fontSize: 6.5,
          fontStyle: 'bold',
          color: 100,
        })
      }
      const style = STYLE_SPECS[block.style] ?? STYLE_SPECS.BODY
      top = drawWrapped(doc, value, {
        x,
        top,
        maxW: width,
        maxBottom: bottom,
        fontSize: style.fontSize,
        fontStyle: style.fontStyle,
        color: style.color,
      })
      top += BLOCK_GAP_MM
      continue
    }

    if (block.type === 'OFFER') {
      top = drawWrapped(doc, block.title, {
        x,
        top,
        maxW: width,
        maxBottom: bottom,
        fontSize: 13,
        fontStyle: 'bold',
        color: 10,
      })
      if (block.body) {
        top = drawWrapped(doc, block.body, {
          x,
          top,
          maxW: width,
          maxBottom: bottom,
          fontSize: 9,
          fontStyle: 'normal',
          color: 40,
        })
      }
      if (block.validUntil) {
        top = drawWrapped(doc, `VALID UNTIL: ${block.validUntil}`, {
          x,
          top,
          maxW: width,
          maxBottom: bottom,
          fontSize: 7.5,
          fontStyle: 'bold',
          color: 80,
        })
      }
      if (block.terms) {
        top = drawWrapped(doc, block.terms, {
          x,
          top,
          maxW: width,
          maxBottom: bottom,
          fontSize: 6.5,
          fontStyle: 'normal',
          color: 100,
        })
      }
      top += BLOCK_GAP_MM
      continue
    }

    if (block.type === 'URL') {
      if (block.label) {
        top = drawWrapped(doc, block.label, {
          x,
          top,
          maxW: width,
          maxBottom: bottom,
          fontSize: 9.5,
          fontStyle: 'bold',
          color: 10,
        })
      }
      top = drawWrapped(doc, block.url, {
        x,
        top,
        maxW: width,
        maxBottom: bottom,
        fontSize: 8.5,
        fontStyle: 'normal',
        color: 60,
      })
      top += BLOCK_GAP_MM
      continue
    }

    if (block.type === 'IMAGE') {
      const asset = prepared.get(i)
      if (asset && typeof asset !== 'string') {
        const maxH = Math.min(44, bottom - top)
        if (maxH > 4) {
          const size = drawImageFit(doc, asset, x, top, width, maxH, true)
          top += size.h + 1.5
          if (block.caption) {
            top = drawWrapped(doc, block.caption, {
              x,
              top,
              maxW: width,
              maxBottom: bottom,
              fontSize: 7,
              fontStyle: 'italic',
              align: 'center',
              color: 90,
            })
          }
          top += BLOCK_GAP_MM
        }
      } else {
        top = drawPlaceholder(doc, x, top, width, bottom, 'IMAGE UNAVAILABLE', 14)
      }
      continue
    }

    if (block.type === 'QR') {
      const dataUrl = prepared.get(i)
      if (dataUrl && typeof dataUrl === 'string') {
        const available = bottom - top
        const size = Math.min(26, width, Math.max(0, available - 1.5))
        if (size > 6) {
          const qx = x + (width - size) / 2
          doc.addImage(dataUrl, 'PNG', qx, top, size, size)
          top += size + 1.5
          if (block.label) {
            top = drawWrapped(doc, block.label, {
              x,
              top,
              maxW: width,
              maxBottom: bottom,
              fontSize: 7,
              fontStyle: 'bold',
              align: 'center',
              color: 40,
            })
          }
          top += BLOCK_GAP_MM
        }
      } else {
        top = drawPlaceholder(doc, x, top, width, bottom, 'QR UNAVAILABLE', 18)
      }
    }
  }
}

function drawVoucherRemainder(
  doc: jsPDF,
  geo: PrintGeometry,
  branding: ReturnType<typeof resolvePrintBranding>,
  data: ReturnType<typeof buildPrintTokenData>,
): void {
  const inner = geo.remainderInner
  const bottom = inner.y + inner.h
  let top = inner.y
  if (branding.name) {
    top = drawWrapped(doc, branding.name, {
      x: inner.x,
      top,
      maxW: inner.w,
      maxBottom: bottom,
      fontSize: 14,
      fontStyle: 'bold',
      align: 'center',
      color: 10,
      maxLines: 2,
    })
    top += 2
  }
  top = drawWrapped(doc, 'GIFT VOUCHER', {
    x: inner.x,
    top,
    maxW: inner.w,
    maxBottom: bottom,
    fontSize: 8,
    fontStyle: 'bold',
    align: 'center',
    color: 90,
  })
  top += 3
  top = drawWrapped(doc, data['card.amount'], {
    x: inner.x,
    top,
    maxW: inner.w,
    maxBottom: bottom,
    fontSize: 26,
    fontStyle: 'bold',
    align: 'center',
    color: 0,
  })
  top += 3
  top = drawWrapped(doc, `VOUCHER NO. ${data['card.number']}`, {
    x: inner.x,
    top,
    maxW: inner.w,
    maxBottom: bottom,
    fontSize: 10,
    fontStyle: 'bold',
    align: 'center',
    color: 20,
  })
  if (data['card.issueDate']) {
    top = drawWrapped(doc, `ISSUED ${data['card.issueDate']}`, {
      x: inner.x,
      top,
      maxW: inner.w,
      maxBottom: bottom,
      fontSize: 8,
      fontStyle: 'normal',
      align: 'center',
      color: 70,
    })
  }
  if (data['card.customer']) {
    top += 1
    top = drawWrapped(doc, `FOR ${data['card.customer']}`, {
      x: inner.x,
      top,
      maxW: inner.w,
      maxBottom: bottom,
      fontSize: 9,
      fontStyle: 'bold',
      align: 'center',
      color: 30,
    })
  }
  if (data['card.message']) {
    top += 2
    top = drawWrapped(doc, data['card.message'], {
      x: inner.x,
      top,
      maxW: inner.w,
      maxBottom: bottom,
      fontSize: 9,
      fontStyle: 'italic',
      align: 'center',
      color: 60,
    })
  }
  const contact = contactLine([branding.phone, branding.email, branding.website])
  if (contact) {
    drawWrapped(doc, contact, {
      x: inner.x,
      top: Math.max(top + 2, bottom - 6 * PT_TO_MM * 1.25),
      maxW: inner.w,
      maxBottom: bottom,
      fontSize: 6.5,
      fontStyle: 'normal',
      align: 'center',
      color: 90,
    })
  }
}

function drawMessageRemainder(
  doc: jsPDF,
  geo: PrintGeometry,
  branding: ReturnType<typeof resolvePrintBranding>,
  data: ReturnType<typeof buildPrintTokenData>,
): void {
  const inner = geo.remainderInner
  const bottom = inner.y + inner.h
  let top = inner.y
  if (branding.name) {
    top = drawWrapped(doc, branding.name, {
      x: inner.x,
      top,
      maxW: inner.w,
      maxBottom: bottom,
      fontSize: 15,
      fontStyle: 'bold',
      align: 'center',
      color: 10,
      maxLines: 2,
    })
    top += 4
  }
  const message = data['card.message'] || 'THANK YOU FOR YOUR SUPPORT'
  top = drawWrapped(doc, message, {
    x: inner.x,
    top,
    maxW: inner.w,
    maxBottom: bottom,
    fontSize: 13,
    fontStyle: 'italic',
    align: 'center',
    color: 30,
  })
  const contact = contactLine([branding.phone, branding.email, branding.website, branding.address])
  if (contact) {
    drawWrapped(doc, contact, {
      x: inner.x,
      top: Math.max(top + 4, bottom - 6.5 * PT_TO_MM * 1.25),
      maxW: inner.w,
      maxBottom: bottom,
      fontSize: 6.5,
      fontStyle: 'normal',
      align: 'center',
      color: 90,
    })
  }
}

/** Build the voucher sheet PDF document. Never mutates any card data. */
export async function generatePrintSheetPdf(input: PrintSheetInput): Promise<jsPDF> {
  const geo = sheetGeometry(input.profile)
  const branding = resolvePrintBranding(input.venue)
  const data = buildPrintTokenData({ venue: input.venue, card: input.card })
  const doc = new jsPDF({
    unit: 'mm',
    format: [geo.pageW, geo.pageH],
    orientation: geo.pageW >= geo.pageH ? 'landscape' : 'portrait',
  })

  const logo = branding.logoFile ? await safeLoadImage(input.loadImage, branding.logoFile) : null

  const prepared = new Map<number, PrintImageAsset | string | null>()
  if (input.profile.remainderKind === 'ADVERT') {
    for (let i = 0; i < input.profile.blocks.length; i++) {
      const block = input.profile.blocks[i]
      if (block.type === 'IMAGE') {
        prepared.set(i, await safeLoadImage(input.loadImage, block.file))
      } else if (block.type === 'QR') {
        prepared.set(i, await safeMakeQr(input.makeQr, block.value))
      }
    }
  }

  withPanelClip(doc, { x: geo.stubX, y: 0, w: geo.stubW, h: geo.pageH }, () => {
    drawStub(doc, geo, branding, data, logo)
  })

  withPanelClip(doc, { x: geo.remainderX, y: 0, w: geo.remainderW, h: geo.pageH }, () => {
    if (input.profile.remainderKind === 'ADVERT') {
      drawAdvertBlocks(doc, geo, input.profile.blocks, data, prepared)
    } else if (input.profile.remainderKind === 'VOUCHER') {
      drawVoucherRemainder(doc, geo, branding, data)
    } else if (input.profile.remainderKind === 'MESSAGE') {
      drawMessageRemainder(doc, geo, branding, data)
    }
    // BLANK draws nothing.
  })

  // Dotted cut line along the stub boundary.
  doc.setDrawColor(90)
  doc.setLineWidth(0.3)
  doc.setLineDashPattern([1.2, 1.2], 0)
  doc.line(geo.cutX, 0, geo.cutX, geo.pageH)
  doc.setLineDashPattern([], 0)

  return doc
}

export function printSheetToBuffer(doc: jsPDF): Buffer {
  return Buffer.from(doc.output('arraybuffer'))
}

/** Generate and serialise the sheet in one call. */
export async function renderPrintSheetPdf(input: PrintSheetInput): Promise<Buffer> {
  const doc = await generatePrintSheetPdf(input)
  return printSheetToBuffer(doc)
}
