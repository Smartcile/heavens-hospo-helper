// Printable A4 food-safety inspection report (#398). Runs through the same
// jsPDF + pdfSafe pattern as checklist-pdf.ts: multi-page, page-numbered
// footer, FAIL rows tinted red and long sections truncated with a notice.

import { jsPDF } from 'jspdf'
import { pdfSafe } from '@/lib/pdf-safe'
import { formatDateDMY } from '@/lib/date-nav'
import type { FoodSafetyReportModel, ReportRow, ReportSection } from '@/lib/food-safety-report'

function formatGenerated(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toISOString().slice(0, 16).replace('T', ' ')
}

export function generateFoodSafetyReportPdf(model: FoodSafetyReportModel): jsPDF {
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
    opts: { size?: number; style?: 'normal' | 'bold' | 'italic'; color?: [number, number, number]; x?: number; width?: number; lineH?: number } = {},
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

  const drawSectionHeading = (title: string) => {
    ensureSpace(12)
    y += 3
    doc.setDrawColor(30, 30, 30)
    doc.setLineWidth(0.4)
    doc.line(margin, y - 1.5, pageW - margin, y - 1.5)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(11)
    doc.setTextColor(0, 0, 0)
    doc.text(pdfSafe(title.toUpperCase()), margin, y + 4)
    y += 9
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
  doc.text(
    pdfSafe(`PERIOD ${formatDateDMY(model.from)} TO ${formatDateDMY(model.to)}  -  GENERATED ${formatGenerated(model.generatedAt)}`),
    margin,
    y,
  )
  y += 4
  doc.text(pdfSafe(`RECORDS IN PERIOD: ${model.recordCount}`), margin, y)
  y += 4
  doc.setDrawColor(0, 0, 0)
  doc.setLineWidth(0.5)
  doc.line(margin, y, pageW - margin, y)
  y += 4

  const drawRecordRow = (row: ReportRow) => {
    const detailsLine = row.details.length
      ? row.details.map((d) => `${d.label}: ${d.value}`).join('  |  ')
      : ''
    const heading = `${formatDateDMY(row.date)}${row.time ? ` ${row.time}` : ''}  ${row.typeLabel}${row.isProof ? '  [PROOF RUN]' : ''}`
    const summary = row.summary || row.title
    // Estimate height conservatively, then tint a failed row.
    const startY = y
    ensureSpace(12)
    if (row.failed) {
      doc.setFillColor(254, 226, 226)
      doc.rect(margin - 2, startY - 3.5, innerW + 4, 10, 'F')
    }
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7)
    doc.setTextColor(row.failed ? 150 : 110, row.failed ? 20 : 110, row.failed ? 20 : 110)
    doc.text(pdfSafe(heading), margin, y)
    // Result badge at the right edge
    const badge = row.result === 'PASS' || row.result === 'FAIL' ? row.result : 'N/A'
    if (badge === 'FAIL') {
      doc.setFillColor(220, 38, 38)
      doc.rect(pageW - margin - 11, y - 3.1, 11, 4.1, 'F')
      doc.setTextColor(255, 255, 255)
    } else if (badge === 'PASS') {
      doc.setTextColor(22, 101, 52)
    } else {
      doc.setTextColor(120, 120, 120)
    }
    doc.setFont('helvetica', 'bold')
    doc.text(badge, pageW - margin - 2, y, { align: 'right' })
    y += 4

    writeWrapped(summary, { size: 8, style: 'bold', width: innerW - 14 })
    if (detailsLine) {
      writeWrapped(detailsLine, { size: 7, color: [80, 80, 80] })
    }
    const meta: string[] = []
    if (row.recordedBy) meta.push(`BY ${row.recordedBy}`)
    if (row.methodName) meta.push(`METHOD ${row.methodName}`)
    if (meta.length) writeWrapped(meta.join('  |  '), { size: 7, color: [110, 110, 110] })
    if (row.notes) writeWrapped(`NOTES: ${row.notes}`, { size: 7, style: 'italic', color: [90, 90, 90], width: innerW - 6 })
    if (row.failed) {
      // thin separator under the tinted row
      doc.setDrawColor(248, 180, 180)
      doc.setLineWidth(0.15)
      doc.line(margin, y - 1, pageW - margin, y - 1)
    }
    y += 2.5
  }

  const drawSection = (section: ReportSection) => {
    drawSectionHeading(section.title)
    if (section.kind === 'records') {
      const rows = section.rows ?? []
      if (rows.length === 0) {
        writeWrapped('NO RECORDS RECORDED IN THIS PERIOD', { size: 8, style: 'italic', color: [110, 110, 110] })
      } else {
        for (const row of rows) drawRecordRow(row)
      }
      if (section.truncatedCount) {
        writeWrapped(
          `... ${section.truncatedCount} MORE RECORD${section.truncatedCount === 1 ? '' : 'S'} NOT SHOWN - NARROW THE DATE RANGE FOR THE FULL LISTING`,
          { size: 8, style: 'bold', color: [180, 60, 20] },
        )
      }
      return
    }
    if (section.kind === 'methods') {
      const methods = section.methods ?? []
      if (methods.length === 0) {
        writeWrapped('NO PROVEN METHODS RECORDED', { size: 8, style: 'italic', color: [110, 110, 110] })
        return
      }
      for (const m of methods) {
        ensureSpace(10)
        writeWrapped(`${m.name}  -  ${m.typeLabel}`, { size: 8, style: 'bold' })
        const due = m.batchDueOn ? `  |  NEXT CHECK ${formatDateDMY(m.batchDueOn)}` : ''
        const last = m.lastCheckOn ? `  |  LAST CHECK ${formatDateDMY(m.lastCheckOn)}` : ''
        writeWrapped(`DISH: ${m.dish}  |  STATUS: ${m.label}${last}${due}`, {
          size: 7,
          color: m.attention ? [180, 60, 20] : [80, 80, 80],
        })
        y += 1.5
      }
      return
    }
    if (section.kind === 'suppliers') {
      const suppliers = section.suppliers ?? []
      if (suppliers.length === 0) {
        writeWrapped('NO SUPPLIERS RECORDED', { size: 8, style: 'italic', color: [110, 110, 110] })
        return
      }
      for (const s of suppliers) {
        ensureSpace(10)
        writeWrapped(`${s.name}`, { size: 8, style: 'bold' })
        const contact = [s.contact, s.phone, s.email].filter(Boolean).join('  |  ')
        writeWrapped(
          `${contact ? `${contact}  |  ` : ''}CERTIFICATES: ${s.certificateCount}`,
          { size: 7, color: [80, 80, 80] },
        )
        y += 1.5
      }
      return
    }
    if (section.kind === 'certificates') {
      const certs = section.certificates ?? []
      if (certs.length === 0) {
        writeWrapped('NO SUPPLIER CERTIFICATES RECORDED', { size: 8, style: 'italic', color: [110, 110, 110] })
      } else {
        for (const c of certs) {
          ensureSpace(11)
          writeWrapped(`${c.supplierName}  -  ${c.title}  [${c.statusLabel}]`, {
            size: 8,
            style: 'bold',
            color: c.status === 'EXPIRED' ? [180, 20, 20] : c.status === 'EXPIRING' || c.status === 'EXPIRES_TODAY' ? [180, 110, 20] : [0, 0, 0],
          })
          const bits = [
            `TYPE ${c.kindLabel}`,
            c.reference ? `REF ${c.reference}` : '',
            c.expires && c.expires !== '—' ? `EXPIRES ${c.expires}` : 'NO EXPIRY',
            c.hasFile ? 'FILE STORED' : 'NO FILE',
          ].filter(Boolean)
          writeWrapped(bits.join('  |  '), { size: 7, color: [80, 80, 80] })
          if (c.sourceUrl) writeWrapped(`SOURCE: ${c.sourceUrl}`, { size: 6, color: [110, 110, 110] })
          y += 1.5
        }
      }
      if (section.truncatedCount) {
        writeWrapped(
          `... ${section.truncatedCount} MORE CERTIFICATE${section.truncatedCount === 1 ? '' : 'S'} NOT SHOWN`,
          { size: 8, style: 'bold', color: [180, 60, 20] },
        )
      }
      return
    }
    if (section.kind === 'alerts') {
      const alerts = section.alerts ?? { openWarning: 0, openCritical: 0, resolved: 0, openItems: [] }
      writeWrapped(
        `OPEN CRITICAL: ${alerts.openCritical}  |  OPEN WARNING: ${alerts.openWarning}  |  RESOLVED (ALL TIME): ${alerts.resolved}`,
        { size: 8, style: 'bold' },
      )
      const items = alerts.openItems.slice(0, 20)
      for (const item of items) {
        writeWrapped(`${item.severity} - ${item.kind}: ${item.message}`, {
          size: 7,
          color: item.severity === 'CRITICAL' ? [180, 20, 20] : [80, 80, 80],
        })
      }
      if (alerts.openItems.length > items.length) {
        writeWrapped(`... ${alerts.openItems.length - items.length} MORE OPEN ALERTS`, { size: 7, color: [110, 110, 110] })
      }
      return
    }
    if (section.kind === 'text') {
      for (const line of section.lines ?? []) {
        writeWrapped(line, { size: 8, color: [80, 80, 80] })
      }
    }
  }

  for (const section of model.sections) drawSection(section)

  if (model.sections.length === 0) {
    writeWrapped('NO DATA FOR THIS REPORT', { size: 9, style: 'italic', color: [110, 110, 110] })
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

export function foodSafetyReportPdfToBuffer(doc: jsPDF): ArrayBuffer {
  return doc.output('arraybuffer')
}
