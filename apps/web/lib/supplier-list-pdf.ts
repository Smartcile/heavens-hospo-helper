// Printable supplier directory (#656). A4 landscape, same jsPDF + pdfSafe
// pattern as food-safety-report-pdf.ts: venue header, repeated column header,
// multi-page rows and a page-numbered footer.

import { jsPDF } from 'jspdf'
import { pdfSafe } from '@/lib/pdf-safe'
import {
  describeDeliveryMethod,
  describeDeliveryWindow,
  describeFreightTerms,
  describeLeadTime,
  describeOrderCutoff,
  describeOrderingMethods,
  describeWeekdays,
  type SupplierTermsLike,
} from '@/lib/supplier-terms'

export interface SupplierListPdfRow extends SupplierTermsLike {
  name: string
  isActive: boolean
  contact: string | null
  email: string | null
  phone: string | null
  repName: string | null
  repRole: string | null
  repEmail: string | null
  repPhone: string | null
  groups?: { name: string }[]
}

export interface SupplierListPdfModel {
  venueName: string
  generatedAt: string
  suppliers: SupplierListPdfRow[]
}

// Total width stays 273 mm (A4 landscape minus 12 mm margins).
const COLUMNS: { label: string; width: number }[] = [
  { label: 'SUPPLIER', width: 35 },
  { label: 'MASTER GROUP', width: 24 },
  { label: 'CONTACT', width: 30 },
  { label: 'LEAD TIME', width: 18 },
  { label: 'DELIVERS', width: 22 },
  { label: 'WINDOW', width: 17 },
  { label: 'ORDERS', width: 27 },
  { label: 'MIN SPEND', width: 16 },
  { label: 'MIN QTY', width: 12 },
  { label: 'FREIGHT', width: 27 },
  { label: 'REPRESENTATIVE', width: 45 },
]

export function supplierListFileName(day: string): string {
  return `supplier-list-${day}.pdf`
}

function formatGenerated(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toISOString().slice(0, 16).replace('T', ' ')
}

function money(value: number): string {
  return `$${value.toFixed(2)}`
}

function cellLines(row: SupplierListPdfRow): string[][] {
  const contact = [row.contact, row.phone, row.email].filter(
    (value): value is string => Boolean(value && value.trim()),
  )
  const leadTime = describeLeadTime(row.leadTimeDays) ?? '-'
  const window = describeDeliveryWindow(row.deliveryWindowFrom, row.deliveryWindowTo) ?? '-'
  const deliveryLines: string[] = []
  if (row.deliveryDays && row.deliveryDays.length > 0) {
    deliveryLines.push(describeWeekdays(row.deliveryDays))
  }
  const method = describeDeliveryMethod(row.deliveryMethod)
  if (method) deliveryLines.push(method)
  if (deliveryLines.length === 0) deliveryLines.push('-')
  const orderingLines: string[] = []
  if (row.orderingDays && row.orderingDays.length > 0) {
    orderingLines.push(describeWeekdays(row.orderingDays))
  }
  const cutoff = describeOrderCutoff(row.orderCutoffDay, row.orderCutoffTime)
  if (cutoff) orderingLines.push(`CUT-OFF ${cutoff}`)
  const orderingMethods = describeOrderingMethods(row.orderingMethods)
  if (orderingMethods) orderingLines.push(`VIA ${orderingMethods}`)
  if (orderingLines.length === 0) orderingLines.push('-')
  const minSpend = row.minimumDeliverySpend != null ? money(row.minimumDeliverySpend) : '-'
  const minQty = row.minimumOrderQty != null ? String(row.minimumOrderQty) : '-'
  const freight = (describeFreightTerms(row) ?? '-').split(' · ')
  const rep: string[] = []
  if (row.repName || row.repRole) {
    rep.push([row.repName, row.repRole].filter(Boolean).join(' · '))
  }
  if (row.repPhone) rep.push(row.repPhone)
  if (row.repEmail) rep.push(row.repEmail)
  const groupNames = (row.groups ?? [])
    .map((group) => group.name)
    .filter((name): name is string => Boolean(name && name.trim()))
  return [
    [row.name + (row.isActive ? '' : ' [INACTIVE]')],
    [groupNames.length > 0 ? groupNames.join(' · ') : '-'],
    contact.length > 0 ? contact : ['-'],
    [leadTime],
    deliveryLines,
    [window],
    orderingLines,
    [minSpend],
    [minQty],
    freight,
    rep.length > 0 ? rep : ['-'],
  ]
}

export function generateSupplierListPdf(model: SupplierListPdfModel): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const margin = 12
  const bottomLimit = pageH - 16
  let y = 14

  const drawTableHeader = () => {
    doc.setFillColor(240, 240, 240)
    doc.rect(margin, y - 3.5, pageW - margin * 2, 5, 'F')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(6.5)
    doc.setTextColor(60, 60, 60)
    let x = margin + 1
    for (const col of COLUMNS) {
      doc.text(pdfSafe(col.label), x, y)
      x += col.width
    }
    y += 4
  }

  const ensureSpace = (needed: number) => {
    if (y + needed > bottomLimit) {
      doc.addPage()
      y = 14
      drawTableHeader()
    }
  }

  // Header
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(110, 110, 110)
  doc.text(pdfSafe(model.venueName.toUpperCase()), margin, y)
  y += 7

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(16)
  doc.setTextColor(0, 0, 0)
  doc.text('SUPPLIER LIST', margin, y)
  y += 6

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  doc.setTextColor(70, 70, 70)
  doc.text(
    pdfSafe(`GENERATED ${formatGenerated(model.generatedAt)}  -  SUPPLIERS: ${model.suppliers.length}`),
    margin,
    y,
  )
  y += 4
  doc.setDrawColor(0, 0, 0)
  doc.setLineWidth(0.5)
  doc.line(margin, y, pageW - margin, y)
  y += 4

  drawTableHeader()

  if (model.suppliers.length === 0) {
    doc.setFont('helvetica', 'italic')
    doc.setFontSize(8)
    doc.setTextColor(110, 110, 110)
    doc.text('NO SUPPLIERS RECORDED', margin, y + 2)
  } else {
    for (const supplier of model.suppliers) {
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(7)
      const cells = cellLines(supplier).map((lines, colIndex) =>
        lines.flatMap(
          (line) => doc.splitTextToSize(pdfSafe(line), COLUMNS[colIndex].width - 2) as string[],
        ),
      )
      const maxLines = Math.max(...cells.map((cell) => cell.length), 1)
      const lineH = 3.2
      const rowH = maxLines * lineH + 2.5
      ensureSpace(rowH)
      const topY = y
      let x = margin + 1
      cells.forEach((lines, colIndex) => {
        const isName = colIndex === 0
        doc.setFont('helvetica', isName ? 'bold' : 'normal')
        doc.setFontSize(7)
        if (isName && !supplier.isActive) doc.setTextColor(150, 20, 20)
        else if (isName) doc.setTextColor(0, 0, 0)
        else doc.setTextColor(40, 40, 40)
        let lineY = topY
        for (const line of lines) {
          doc.text(line, x, lineY)
          lineY += lineH
        }
        x += COLUMNS[colIndex].width
      })
      doc.setDrawColor(220, 220, 220)
      doc.setLineWidth(0.15)
      doc.line(margin, topY + rowH - 1.5, pageW - margin, topY + rowH - 1.5)
      y = topY + rowH
    }
  }

  // Footer on every page
  const footerY = pageH - 8
  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i += 1) {
    doc.setPage(i)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7)
    doc.setTextColor(140, 140, 140)
    doc.text(pdfSafe(`HOSPO OPS - ${model.venueName} - SUPPLIER LIST`), margin, footerY)
    doc.text(`${i} / ${pages}`, pageW - margin, footerY, { align: 'right' })
  }

  return doc
}

export function supplierListPdfToBuffer(doc: jsPDF): ArrayBuffer {
  return doc.output('arraybuffer')
}
