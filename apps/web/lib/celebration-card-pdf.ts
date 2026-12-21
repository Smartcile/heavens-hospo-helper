// Celebration-card PDF renderer (#538 PR 2).
//
// Server-side only (jsPDF). Reuses the PR 1 print-profile geometry, venue
// branding and voucher-stub drawing from `lib/print-a5.ts`: an attached gift
// voucher sits on the detachable stub and the celebration card fills the
// remainder. Stateless: no DB writes, no card mutations, no stored snapshot.
// Every drawn string goes through `pdfSafe` (inside `drawWrapped`) and content
// is clipped to its panel so nothing crosses the dotted cut line.

import { jsPDF } from 'jspdf'
import {
  buildPrintTokenData,
  resolvePrintBranding,
  type PrintCardSource,
  type PrintImageAsset,
  type PrintVenueSource,
} from '@/lib/print-blocks'
import {
  contactLine,
  drawStub,
  drawWrapped,
  fitPrintImageSize,
  safeLoadImage,
  withPanelClip,
  type PrintImageLoader,
} from '@/lib/print-a5'
import { sheetGeometry, type PrintGeometry, type PrintProfileSpec } from '@/lib/print-profiles'
import {
  celebrationHeading,
  celebrationOccasionLabel,
  formatCelebrationDate,
  type CelebrationOccasion,
} from '@/lib/celebration-card'

const PT_TO_MM = 0.352778

export interface CelebrationCardContent {
  occasion: CelebrationOccasion
  customOccasion?: string | null
  recipientName: string
  /** Validated `YYYY-MM-DD` date. */
  date: string
  message: string
  /** Optional event name for the reserved `{{celebration.event}}` token. */
  eventName?: string | null
}

export interface CelebrationCardPdfInput {
  profile: PrintProfileSpec
  venue?: PrintVenueSource | null
  celebration: CelebrationCardContent
  /** Existing ISSUED/SENT voucher attached to the stub; null = card only. */
  voucher?: PrintCardSource | null
  loadImage?: PrintImageLoader
}

function drawCenteredLogo(
  doc: jsPDF,
  logo: PrintImageAsset,
  x: number,
  top: number,
  maxW: number,
  maxH: number,
): { w: number; h: number } {
  const { w, h } = fitPrintImageSize(logo.width, logo.height, maxW, maxH)
  doc.addImage(logo.dataUrl, logo.format, x + (maxW - w) / 2, top, w, h)
  return { w, h }
}

/** Stub shown when no voucher is attached: brand + occasion + recipient. */
function drawCelebrationStub(
  doc: jsPDF,
  geo: PrintGeometry,
  branding: ReturnType<typeof resolvePrintBranding>,
  content: CelebrationCardContent,
  logo: PrintImageAsset | null,
): void {
  const inner = geo.stubInner
  const bottom = inner.y + inner.h
  let top = inner.y

  if (logo) {
    const maxLogoH = Math.min(14, inner.h * 0.22)
    const size = drawCenteredLogo(doc, logo, inner.x, top, inner.w, maxLogoH)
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

  top = drawWrapped(doc, 'CELEBRATION CARD', {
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

  top = drawWrapped(doc, celebrationHeading(content.occasion, content.customOccasion), {
    x: inner.x,
    top,
    maxW: inner.w,
    maxBottom: bottom,
    fontSize: 11,
    fontStyle: 'bold',
    align: 'center',
    color: 10,
  })
  top += 1

  top = drawWrapped(doc, `FOR ${content.recipientName}`, {
    x: inner.x,
    top,
    maxW: inner.w,
    maxBottom: bottom,
    fontSize: 8,
    fontStyle: 'bold',
    align: 'center',
    color: 30,
  })

  const date = formatCelebrationDate(content.date)
  if (date) {
    top = drawWrapped(doc, date, {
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

  const contact = contactLine([branding.phone, branding.email, branding.website])
  if (contact) {
    const lineH = 6 * PT_TO_MM * 1.25
    const contactTop = bottom - lineH
    if (contactTop > top + 1) {
      drawWrapped(doc, contact, {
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

/** Celebration card in the remainder panel. */
function drawCelebrationRemainder(
  doc: jsPDF,
  geo: PrintGeometry,
  branding: ReturnType<typeof resolvePrintBranding>,
  content: CelebrationCardContent,
  logo: PrintImageAsset | null,
): void {
  const inner = geo.remainderInner
  const bottom = inner.y + inner.h
  let top = inner.y

  if (logo) {
    const maxLogoH = Math.min(20, inner.h * 0.18)
    const size = drawCenteredLogo(doc, logo, inner.x, top, inner.w, maxLogoH)
    top += size.h + 2
  }

  if (branding.name) {
    top = drawWrapped(doc, branding.name, {
      x: inner.x,
      top,
      maxW: inner.w,
      maxBottom: bottom,
      fontSize: 12,
      fontStyle: 'bold',
      align: 'center',
      color: 10,
      maxLines: 2,
    })
    top += 2
  }

  top = drawWrapped(doc, celebrationHeading(content.occasion, content.customOccasion), {
    x: inner.x,
    top,
    maxW: inner.w,
    maxBottom: bottom,
    fontSize: 22,
    fontStyle: 'bold',
    align: 'center',
    color: 0,
    maxLines: 2,
  })
  top += 2

  top = drawWrapped(doc, `DEAR ${content.recipientName},`, {
    x: inner.x,
    top,
    maxW: inner.w,
    maxBottom: bottom,
    fontSize: 13,
    fontStyle: 'bold',
    align: 'center',
    color: 20,
  })

  const date = formatCelebrationDate(content.date)
  if (date) {
    top = drawWrapped(doc, date, {
      x: inner.x,
      top,
      maxW: inner.w,
      maxBottom: bottom,
      fontSize: 8.5,
      fontStyle: 'normal',
      align: 'center',
      color: 80,
    })
  }
  top += 3

  const contact = contactLine([
    branding.phone,
    branding.email,
    branding.website,
    branding.address,
  ])
  const contactH = 6.5 * PT_TO_MM * 1.25
  const messageBottom = contact ? Math.max(top, bottom - contactH - 1) : bottom
  top = drawWrapped(doc, content.message, {
    x: inner.x,
    top,
    maxW: inner.w,
    maxBottom: messageBottom,
    fontSize: 11.5,
    fontStyle: 'italic',
    align: 'center',
    color: 30,
  })

  if (contact) {
    const contactTop = bottom - contactH
    if (contactTop > top + 1) {
      drawWrapped(doc, contact, {
        x: inner.x,
        top: contactTop,
        maxW: inner.w,
        maxBottom: bottom,
        fontSize: 6.5,
        fontStyle: 'normal',
        align: 'center',
        color: 90,
      })
    }
  }
}

/** Build the celebration card PDF document. Never mutates any card data. */
export async function generateCelebrationCardPdf(input: CelebrationCardPdfInput): Promise<jsPDF> {
  const geo = sheetGeometry(input.profile)
  const branding = resolvePrintBranding(input.venue)
  const data = buildPrintTokenData({
    venue: input.venue,
    card: input.voucher ?? null,
    celebration: {
      occasion: celebrationOccasionLabel(input.celebration.occasion, input.celebration.customOccasion),
      date: formatCelebrationDate(input.celebration.date),
      recipient: input.celebration.recipientName,
      event: input.celebration.eventName ?? '',
    },
  })
  const doc = new jsPDF({
    unit: 'mm',
    format: [geo.pageW, geo.pageH],
    orientation: geo.pageW >= geo.pageH ? 'landscape' : 'portrait',
  })

  const logo = branding.logoFile
    ? await safeLoadImage(input.loadImage, branding.logoFile)
    : null

  withPanelClip(doc, { x: geo.stubX, y: 0, w: geo.stubW, h: geo.pageH }, () => {
    if (input.voucher) drawStub(doc, geo, branding, data, logo)
    else drawCelebrationStub(doc, geo, branding, input.celebration, logo)
  })

  withPanelClip(doc, { x: geo.remainderX, y: 0, w: geo.remainderW, h: geo.pageH }, () => {
    drawCelebrationRemainder(doc, geo, branding, input.celebration, logo)
  })

  // Dotted cut line along the stub boundary (same geometry as the voucher sheet).
  doc.setDrawColor(90)
  doc.setLineWidth(0.3)
  doc.setLineDashPattern([1.2, 1.2], 0)
  doc.line(geo.cutX, 0, geo.cutX, geo.pageH)
  doc.setLineDashPattern([], 0)

  return doc
}

export function celebrationCardToBuffer(doc: jsPDF): Buffer {
  return Buffer.from(doc.output('arraybuffer'))
}

/** Generate and serialise the celebration card sheet in one call. */
export async function renderCelebrationCardPdf(input: CelebrationCardPdfInput): Promise<Buffer> {
  const doc = await generateCelebrationCardPdf(input)
  return celebrationCardToBuffer(doc)
}
