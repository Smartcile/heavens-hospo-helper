// Printable A4 licence register report (#417 PR 1). Same jsPDF + pdfSafe
// pattern as food-safety-report-pdf.ts: multi-page, page-numbered footer,
// venue header, generated date + filters line and status-tinted rows.

import { jsPDF } from 'jspdf'
import { pdfSafe } from '@/lib/pdf-safe'
import { formatDateDMY } from '@/lib/date-nav'
import { licenceDayKey, type LicenceStatus } from '@/lib/licences'
import type { LicenceReportModel, LicenceReportRow } from '@/lib/licence-report'
import { venueLicenceTypeSummary } from '@/lib/venue-licences'

function formatGenerated(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toISOString().slice(0, 16).replace('T', ' ')
}

function formatDay(value: string | null): string {
  const key = licenceDayKey(value)
  return key ? formatDateDMY(key) : '—'
}

function statusTint(status: LicenceStatus): {
  fill: [number, number, number] | null
  text: [number, number, number]
  badgeFill: [number, number, number] | null
  badgeText: [number, number, number]
} {
  switch (status) {
    case 'EXPIRED':
      return {
        fill: [254, 226, 226],
        text: [153, 27, 27],
        badgeFill: [220, 38, 38],
        badgeText: [255, 255, 255],
      }
    case 'EXPIRES_TODAY':
    case 'EXPIRING':
      return {
        fill: [254, 243, 199],
        text: [146, 64, 14],
        badgeFill: [250, 204, 21],
        badgeText: [0, 0, 0],
      }
    case 'VALID':
      return {
        fill: [240, 253, 244],
        text: [22, 101, 52],
        badgeFill: [220, 252, 231],
        badgeText: [22, 101, 52],
      }
    default:
      return {
        fill: [243, 244, 246],
        text: [75, 85, 99],
        badgeFill: [229, 231, 235],
        badgeText: [55, 65, 81],
      }
  }
}

export function generateLicenceReportPdf(model: LicenceReportModel): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const margin = 15
  const innerW = pageW - margin * 2
  const bottomLimit = pageH - 20
  let y = 18

  const ensureSpace = (needed: number) => {
    if (y + needed > bottomLimit) {
      doc.addPage()
      y = 18
    }
  }

  const writeWrapped = (
    text: string,
    opts: {
      size?: number
      style?: 'normal' | 'bold' | 'italic'
      color?: [number, number, number]
      x?: number
      width?: number
      lineH?: number
    } = {},
  ): number => {
    const size = opts.size ?? 8
    const style = opts.style ?? 'normal'
    const color = opts.color ?? [0, 0, 0]
    const x = opts.x ?? margin
    const width = opts.width ?? innerW
    const lineH = opts.lineH ?? size * 0.42
    doc.setFont('helvetica', style)
    doc.setFontSize(size)
    doc.setTextColor(color[0], color[1], color[2])
    const lines = doc.splitTextToSize(pdfSafe(text), width) as string[]
    for (const line of lines) {
      ensureSpace(lineH + 0.5)
      doc.text(line, x, y)
      y += lineH
    }
    return lines.length
  }

  // Header
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(110, 110, 110)
  doc.text(pdfSafe(model.venueName.toUpperCase()), margin, y)
  y += 8

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(17)
  doc.setTextColor(0, 0, 0)
  doc.text(pdfSafe(model.title.toUpperCase()), margin, y)
  y += 7

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(70, 70, 70)
  doc.text(pdfSafe(`GENERATED ${formatGenerated(model.generatedAt)}`), margin, y)
  y += 4
  doc.text(pdfSafe(`FILTERS: ${model.filtersLabel}`), margin, y)
  y += 4
  doc.text(pdfSafe(`LICENCES: ${model.total}`), margin, y)
  y += 4
  doc.setDrawColor(0, 0, 0)
  doc.setLineWidth(0.5)
  doc.line(margin, y, pageW - margin, y)
  y += 4

  const drawBlock = (
    heading: string,
    meta: string,
    status: LicenceStatus,
    statusLabel: string,
  ) => {
    const tint = statusTint(status)

    const headingWidth = innerW - 26
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8)
    const headingLines = doc.splitTextToSize(pdfSafe(heading), headingWidth) as string[]
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7)
    const metaLines = doc.splitTextToSize(pdfSafe(meta), innerW - 4) as string[]

    const headingH = headingLines.length * 3.7
    const metaH = metaLines.length * 3.3
    const blockH = Math.max(headingH + metaH + 4, 10)
    ensureSpace(blockH)
    const startY = y

    if (tint.fill) {
      doc.setFillColor(tint.fill[0], tint.fill[1], tint.fill[2])
      doc.rect(margin - 2, startY - 3.5, innerW + 4, blockH, 'F')
    }

    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8)
    doc.setTextColor(tint.text[0], tint.text[1], tint.text[2])
    for (const line of headingLines) {
      doc.text(line, margin, y)
      y += 3.7
    }

    // Status badge at the right edge of the heading line.
    const badgeY = startY - 2.4
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(6.5)
    const badgeW = doc.getTextWidth(statusLabel) + 4
    if (tint.badgeFill) {
      doc.setFillColor(tint.badgeFill[0], tint.badgeFill[1], tint.badgeFill[2])
      doc.rect(pageW - margin - badgeW, badgeY, badgeW, 4.2, 'F')
    }
    doc.setTextColor(tint.badgeText[0], tint.badgeText[1], tint.badgeText[2])
    doc.text(pdfSafe(statusLabel), pageW - margin - 2, badgeY + 3, { align: 'right' })

    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7)
    doc.setTextColor(60, 60, 60)
    for (const line of metaLines) {
      doc.text(line, margin + 1, y)
      y += 3.3
    }

    y = startY + blockH
    if (status === 'EXPIRED') {
      doc.setDrawColor(248, 180, 180)
      doc.setLineWidth(0.15)
      doc.line(margin, y - 1, pageW - margin, y - 1)
    }
    y += 1.5
  }

  const drawRow = (row: LicenceReportRow) => {
    const heading = `${row.holder} — ${row.typeName} (${row.categoryLabel})`
    const meta = [
      `NUMBER ${row.licenceNumber || '—'}`,
      `ISSUED ${formatDay(row.issuedOn)}`,
      `EXPIRES ${formatDay(row.expiresOn)}`,
      `RECORDED ${row.recordedVenue}`,
    ].join('  |  ')
    drawBlock(heading, meta, row.status, row.statusLabel)
  }

  // Venue-wide liquor licences (#431) sit ABOVE the staff table.
  const venueRows = model.venueLicences ?? []
  if (venueRows.length > 0) {
    ensureSpace(14)
    writeWrapped(`VENUE LICENCES (${venueRows.length})`, { size: 9, style: 'bold' })
    const summary = model.venueLicenceSummary ?? venueLicenceTypeSummary(venueRows)
    writeWrapped(
      `BY TYPE: ${summary.map((entry) => `${entry.label} ${entry.total}`).join(' · ')}`,
      { size: 7.5, color: [70, 70, 70] },
    )
    y += 1
    for (const row of venueRows) {
      const heading = `VENUE — ${row.licenceType}`
      const meta = [
        `NUMBER ${row.licenceNumber || '—'}`,
        `LICENSEE ${row.licenseeName || '—'}`,
        `PREMISES ${row.premisesName || '—'}`,
        `ISSUED ${formatDay(row.issuedOn)}`,
        `EXPIRES ${formatDay(row.expiresOn)}`,
      ].join('  |  ')
      drawBlock(heading, meta, row.status, row.statusLabel)
    }
    y += 2
    writeWrapped(`STAFF LICENCES (${model.rows.length})`, { size: 9, style: 'bold' })
  }

  if (model.rows.length === 0) {
    writeWrapped(
      venueRows.length === 0
        ? 'NO LICENCES MATCH THESE FILTERS'
        : 'NO STAFF LICENCES MATCH THESE FILTERS',
      { size: 9, style: 'italic', color: [110, 110, 110] },
    )
  } else {
    for (const row of model.rows) drawRow(row)
  }

  if (model.truncated) {
    writeWrapped(
      `SHOWING THE FIRST ${model.total} LICENCES - NARROW THE FILTERS FOR THE FULL LISTING`,
      { size: 8, style: 'bold', color: [180, 60, 20] },
    )
  }

  // Footer on every page
  const footerY = pageH - 12
  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i += 1) {
    doc.setPage(i)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7)
    doc.setTextColor(140, 140, 140)
    doc.text(
      `HOSPO OPS - ${pdfSafe(model.venueName).toUpperCase()} - ${pdfSafe(model.title).toUpperCase()}`,
      margin,
      footerY,
    )
    doc.text(`${i} / ${pages}`, pageW - margin, footerY, { align: 'right' })
  }

  return doc
}

export function licenceReportPdfToBuffer(doc: jsPDF): ArrayBuffer {
  return doc.output('arraybuffer')
}
