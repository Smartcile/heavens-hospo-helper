// BEO PDF export — same jsPDF pattern as guide-pdf.ts / checklist-pdf.ts.
// Pure and sync: the route builds the data and hands it in.
//
// Three variants:
//   FULL    — the internal banquet event order (everything except the activity log)
//   CLIENT  — the customer-facing copy (no staffing, no working notes, no internal notes)
//   KITCHEN — the back-of-house copy: dietary, run sheet, dish totals, notes

import { jsPDF } from 'jspdf'
import { blockDef, type BlockLibrary } from '@/lib/beo-blocks'
import { pdfSafe } from '@/lib/pdf-safe'
import { describeLineUnit, type LineChoice, type PricingUnit } from '@/lib/event-pricing'
import { formatEquipmentQty, type EventEquipmentRow } from '@/lib/event-equipment'

export type BeoPdfVariant = 'FULL' | 'CLIENT' | 'KITCHEN'

export interface BeoPdfBlock {
  type: string
  title: string | null
  config: Record<string, unknown>
}

export interface BeoPdfLine {
  name: string
  qty: number
  total: number
  /** EACH / PER_PERSON / PER_PLATTER (#192). Absent reads as EACH. */
  unit?: PricingUnit
  servesMin?: number
  servesMax?: number
  /** Unit price (per head / per platter) when the reader may show money. */
  unitPrice?: number
  /** Choice-group picks with their additive upcharges (#192). */
  choices?: LineChoice[]
}

export interface BeoPdfData {
  venueName: string
  eventName: string
  eventType: string | null
  status: string
  eventDate: string
  startTime: string | null
  endTime: string | null
  guestCount: number
  diningStyle: string | null
  contactName: string | null
  contactEmail: string | null
  contactPhone: string | null
  menuName: string | null
  setupName: string | null
  notes: string | null
  internalNotes: string | null
  blocks: BeoPdfBlock[]
  menuItems: { id: string; name: string }[]
  /** Derived equipment / packing rows (#463) — printed at the PACKING_LIST block. */
  equipment?: EventEquipmentRow[]
  totals: {
    subtotal: number
    deposit: number
    balance: number
    byUnit?: Record<PricingUnit, number>
    lines: BeoPdfLine[]
  }
}

const VARIANT_TITLE: Record<BeoPdfVariant, string> = {
  FULL: 'BANQUET EVENT ORDER',
  CLIENT: 'BANQUET EVENT ORDER — CLIENT COPY',
  KITCHEN: 'BANQUET EVENT ORDER — KITCHEN COPY',
}

/** The kitchen copy leads with dietary, then the run sheet and dish blocks. */
const KITCHEN_ORDER = [
  'DIETARY',
  'TIMELINE',
  'MENU_SELECTION',
  'DRINKS_SELECTION',
  'ROOM_SETUP',
  'PACKING_LIST',
  'NOTES',
  'STAFFING',
]

/** Blocks each variant prints. `null` = everything except the activity log. */
const VARIANT_BLOCKS: Record<BeoPdfVariant, string[] | null> = {
  FULL: null,
  CLIENT: [
    'CUSTOMER_DETAILS', 'DINING_STYLE', 'MENU_SELECTION', 'DRINKS_SELECTION',
    'DIETARY', 'ROOM_SETUP', 'TIMELINE', 'VENDORS', 'TRANSPORT', 'PAYMENT', 'CUSTOM_TEXT',
  ],
  KITCHEN: KITCHEN_ORDER,
}

/** Blocks never printed — the activity log is not a document. */
const ALWAYS_SKIP = ['HISTORY']

/**
 * A block config with the app's reserved (`__`-prefixed) working keys removed,
 * e.g. `__state`. These are never part of the printed BEO.
 */
export function pdfBlockConfig(config: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(config ?? {})) {
    if (!key.startsWith('__')) out[key] = value
  }
  return out
}

/**
 * The blocks a variant prints. FULL and CLIENT keep the operator's authored
 * order; KITCHEN is re-sorted so dietary always leads.
 */
export function blocksForVariant(blocks: BeoPdfBlock[], variant: BeoPdfVariant): BeoPdfBlock[] {
  const allowed = VARIANT_BLOCKS[variant]
  const kept = blocks.filter((b) => {
    if (ALWAYS_SKIP.includes(b.type)) return false
    return allowed === null ? true : allowed.includes(b.type)
  })
  if (variant !== 'KITCHEN') return kept
  return kept.sort((a, b) => KITCHEN_ORDER.indexOf(a.type) - KITCHEN_ORDER.indexOf(b.type))
}

function money(n: number): string {
  return `$${n.toFixed(2)}`
}

/** Only FULL + CLIENT print money; KITCHEN is quantities only (#192). */
export function beoPdfShowsMoney(variant: BeoPdfVariant): boolean {
  return variant !== 'KITCHEN'
}

export interface BeoPdfPackingRow {
  name: string
  total: number
  qtyText: string
  sourceText: string
}

/**
 * The EQUIPMENT / PACKING rows, pure so the block position + row layout are
 * testable without parsing a PDF (#463). Advisory packing counts only.
 */
export function packingRows(equipment: EventEquipmentRow[] | null | undefined): BeoPdfPackingRow[] {
  return (Array.isArray(equipment) ? equipment : []).map((row) => {
    const total = Number(row?.totalQty) || 0
    const sourceText = (Array.isArray(row?.sources) ? row.sources : [])
      .map(
        (source) =>
          `${source.menuItemName} × ${formatEquipmentQty(Number(source.qty) || 0)}${
            source.note ? ` — ${source.note}` : ''
          }`,
      )
      .join(' · ')
    return {
      name: String(row?.name ?? ''),
      total,
      qtyText: `× ${formatEquipmentQty(total)}`,
      sourceText,
    }
  })
}

export interface BeoPdfSummaryRow {
  name: string
  qtyText: string
  total: number
  /** Picked choices; `upcharge` is null when money must not be printed. */
  choices?: { label: string; upcharge: number | null }[]
}

export interface BeoPdfSummaryGroup {
  label: string
  amount: number
}

/**
 * The ORDER SUMMARY / DISH TOTALS rows, pure so the unit + yield readout, the
 * per-head price, the picked choices and the per-unit subtotal grouping are
 * testable without parsing a PDF (#192). Choices are customer-visible; the
 * upcharge is only carried when the variant may print money.
 */
export function summaryRows(
  totals: BeoPdfData['totals'],
  opts: { showMoney?: boolean } = {},
): {
  lines: BeoPdfSummaryRow[]
  groups: BeoPdfSummaryGroup[]
} {
  const showMoney = opts.showMoney !== false
  const lines = (totals.lines ?? []).map((line) => {
    let qtyText = line.unit
      ? describeLineUnit({
          unit: line.unit,
          qty: line.qty,
          servesMin: line.servesMin,
          servesMax: line.servesMax,
        })
      : `× ${line.qty}`
    if (showMoney && line.unit === 'PER_PERSON' && Number(line.unitPrice) > 0) {
      qtyText = `${qtyText} · ${money(Number(line.unitPrice))}/HEAD`
    }
    const row: BeoPdfSummaryRow = { name: line.name, qtyText, total: line.total }
    if (line.choices && line.choices.length > 0) {
      row.choices = line.choices.map((c) => ({
        label: c.groupName ? `${c.groupName}: ${c.choiceName}` : c.choiceName,
        upcharge: showMoney && Number(c.priceDelta) > 0 ? Number(c.priceDelta) : null,
      }))
    }
    return row
  })

  const groups: BeoPdfSummaryGroup[] = []
  const byUnit = totals.byUnit
  if (byUnit) {
    const order: [PricingUnit, string][] = [
      ['PER_PERSON', 'PER PERSON'],
      ['PER_PLATTER', 'PER PLATTER'],
      ['EACH', 'EACH'],
    ]
    for (const [unit, label] of order) {
      if (byUnit[unit] > 0) groups.push({ label, amount: byUnit[unit] })
    }
  }
  return { lines, groups }
}

function drawBeo(doc: jsPDF, data: BeoPdfData, variant: BeoPdfVariant, library?: BlockLibrary) {
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const margin = 15
  const innerW = pageW - margin * 2
  const isKitchen = variant === 'KITCHEN'
  const showMoney = beoPdfShowsMoney(variant)

  let y = 20
  const ensure = (needed: number) => {
    if (y + needed > pageH - 20) {
      doc.addPage()
      y = 20
    }
  }

  // ── Header ──
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(120)
  doc.text(pdfSafe(data.venueName).toUpperCase(), margin, y)
  y += 9

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(16)
  doc.setTextColor(0)
  const titleLines = doc.splitTextToSize(pdfSafe(VARIANT_TITLE[variant]), innerW) as string[]
  doc.text(titleLines, margin, y)
  y += titleLines.length * 6.5

  doc.setFontSize(18)
  const nameLines = doc.splitTextToSize(pdfSafe(data.eventName).toUpperCase(), innerW) as string[]
  doc.text(nameLines, margin, y)
  y += nameLines.length * 7 + 1

  const when = [
    data.eventDate,
    data.startTime ? `${data.startTime}${data.endTime ? `–${data.endTime}` : ''}` : null,
    data.guestCount ? `${data.guestCount} GUESTS` : null,
    data.diningStyle ? data.diningStyle.toUpperCase() : null,
    data.eventType ? data.eventType.toUpperCase() : null,
  ].filter(Boolean).join(' · ')

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(60)
  doc.text(pdfSafe(when), margin, y)
  y += 5

  doc.setFontSize(8)
  doc.setTextColor(120)
  const meta = [
    `STATUS: ${data.status}`,
    data.menuName ? `MENU: ${data.menuName.toUpperCase()}` : null,
    data.setupName ? `LAYOUT: ${data.setupName.toUpperCase()}` : null,
  ].filter(Boolean).join(' · ')
  doc.text(pdfSafe(meta), margin, y)
  y += 5

  if (!isKitchen && data.contactName) {
    const contact = [data.contactName, data.contactPhone, data.contactEmail].filter(Boolean).join(' · ')
    const lines = doc.splitTextToSize(pdfSafe(`CONTACT: ${contact}`), innerW) as string[]
    doc.text(lines, margin, y)
    y += lines.length * 4
  }

  y += 3
  doc.setLineWidth(0.3)
  doc.setDrawColor(0)
  doc.line(margin, y, pageW - margin, y)
  y += 8

  // ── Blocks ──
  const blocks = blocksForVariant(data.blocks, variant)

  const nameOf = (id: string) => data.menuItems.find((m) => m.id === id)?.name ?? 'ITEM'

  for (const block of blocks) {
    const def = blockDef(block.type, library)
    const label = pdfSafe(block.title?.trim() || def?.label || block.type).toUpperCase()
    const cfg = pdfBlockConfig(block.config)

    ensure(14)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10.5)
    doc.setTextColor(0)
    doc.text(label, margin, y)
    y += 6

    const rows = Array.isArray(cfg.rows) ? (cfg.rows as Record<string, unknown>[]) : null
    const items = Array.isArray(cfg.items)
      ? (cfg.items as {
          menuItemId?: string
          packageId?: string
          qty: number
          unit?: PricingUnit
          servesMin?: number
          servesMax?: number
        }[])
      : null

    // Scalar text fields.
    for (const [key, value] of Object.entries(cfg)) {
      if (key === 'rows' || key === 'items') continue
      if (typeof value !== 'string' || !value.trim()) continue
      const fieldLabel = def?.fields.find((f) => f.key === key)?.label ?? key.toUpperCase()
      ensure(8)
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(9.5)
      doc.setTextColor(30)
      const lines = doc.splitTextToSize(pdfSafe(`${fieldLabel}: ${value}`), innerW - 4) as string[]
      doc.text(lines, margin + 4, y)
      y += lines.length * 4.5
    }

    if (items && items.length > 0) {
      for (const it of items) {
        ensure(6)
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(9.5)
        doc.setTextColor(30)
        const itemUnit = it.unit ?? 'EACH'
        // Blocks bind a menu item OR a package; PER_PERSON quantities follow
        // the guest count, matching the priced summary (#192).
        const itemQty = itemUnit === 'PER_PERSON' ? data.guestCount : it.qty
        const qtyText = it.unit
          ? describeLineUnit({
              unit: itemUnit,
              qty: itemQty,
              servesMin: it.servesMin,
              servesMax: it.servesMax,
            })
          : `× ${it.qty}`
        doc.text(
          pdfSafe(`▪ ${nameOf(it.menuItemId || it.packageId || '')} — ${qtyText}`),
          margin + 4,
          y,
        )
        y += 4.5
      }
    }

    if (rows && rows.length > 0) {
      for (const row of rows) {
        const parts = Object.entries(row)
          .filter(([, v]) => String(v ?? '').trim() !== '')
          .map(([k, v]) => (k === 'count' ? `× ${String(v)}` : String(v)))
        if (parts.length === 0) continue
        ensure(6)
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(9.5)
        doc.setTextColor(30)
        const lines = doc.splitTextToSize(pdfSafe(`▪ ${parts.join(' — ')}`), innerW - 4) as string[]
        doc.text(lines, margin + 4, y)
        y += lines.length * 4.5
      }
    }

    // EQUIPMENT / PACKING — derived from the ordered dishes' equipment links.
    if (block.type === 'PACKING_LIST') {
      const packing = packingRows(data.equipment)
      if (packing.length === 0) {
        ensure(6)
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(9)
        doc.setTextColor(120)
        doc.text('NO EQUIPMENT OR CONSUMABLES LISTED.', margin + 4, y)
        y += 4.5
      } else {
        for (const row of packing) {
          ensure(6)
          doc.setFont('helvetica', 'normal')
          doc.setFontSize(9.5)
          doc.setTextColor(30)
          doc.text(pdfSafe(`▪ ${row.name} — ${row.qtyText}`), margin + 4, y)
          y += 4.5
          if (row.sourceText) {
            ensure(5)
            doc.setFont('helvetica', 'normal')
            doc.setFontSize(8.5)
            doc.setTextColor(90)
            const sourceLines = doc.splitTextToSize(
              pdfSafe(`· ${row.sourceText}`),
              innerW - 8,
            ) as string[]
            doc.text(sourceLines, margin + 8, y)
            y += sourceLines.length * 4
          }
        }
      }
    }

    y += 4
  }

  // ── Dish totals (kitchen) / pricing (full + client) ──
  if (data.totals.lines.length > 0 && (isKitchen || showMoney)) {
    ensure(16)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10.5)
    doc.setTextColor(0)
    doc.text(isKitchen ? 'DISH TOTALS' : 'ORDER SUMMARY', margin, y)
    y += 6

    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9.5)
    doc.setTextColor(30)
    const summary = summaryRows(data.totals, { showMoney })
    for (const line of summary.lines) {
      ensure(6)
      const textLines = doc.splitTextToSize(pdfSafe(`▪ ${line.name} — ${line.qtyText}`), innerW - 30) as string[]
      doc.text(textLines, margin + 4, y)
      if (showMoney) doc.text(money(line.total), pageW - margin, y, { align: 'right' })
      y += textLines.length * 4.5
      for (const choice of line.choices ?? []) {
        ensure(5)
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(8.5)
        doc.setTextColor(90)
        const suffix = choice.upcharge != null ? ` (+${money(choice.upcharge)})` : ''
        doc.text(pdfSafe(`· ${choice.label}${suffix}`), margin + 8, y)
        y += 4
      }
      doc.setFontSize(9.5)
      doc.setTextColor(30)
    }

    if (showMoney) {
      y += 2
      ensure(18)
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(9)
      doc.setTextColor(90)
      for (const group of summary.groups) {
        ensure(6)
        doc.text(`${group.label}: ${money(group.amount)}`, margin + 4, y)
        y += 4.5
      }
      ensure(18)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(10)
      doc.setTextColor(0)
      doc.text(`SUBTOTAL: ${money(data.totals.subtotal)}`, margin + 4, y); y += 5
      doc.text(`DEPOSIT: ${money(data.totals.deposit)}`, margin + 4, y); y += 5
      doc.text(`BALANCE: ${money(data.totals.balance)}`, margin + 4, y); y += 5
    }
    y += 4
  }

  // ── Notes ──
  if (data.notes) {
    ensure(14)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10.5)
    doc.setTextColor(0)
    doc.text('NOTES', margin, y)
    y += 6
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9.5)
    doc.setTextColor(30)
    const lines = doc.splitTextToSize(pdfSafe(data.notes), innerW) as string[]
    doc.text(lines, margin, y)
    y += lines.length * 4.5 + 4
  }

  // Internal notes are for the venue, never the client copy.
  if (data.internalNotes && variant !== 'CLIENT') {
    ensure(14)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10.5)
    doc.setTextColor(0)
    doc.text('INTERNAL NOTES', margin, y)
    y += 6
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9.5)
    doc.setTextColor(30)
    const lines = doc.splitTextToSize(pdfSafe(data.internalNotes), innerW) as string[]
    doc.text(lines, margin, y)
    y += lines.length * 4.5
  }
}

export function generateBeoPdf(
  data: BeoPdfData,
  variant: BeoPdfVariant = 'FULL',
  library?: BlockLibrary,
): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  drawBeo(doc, data, variant, library)
  stampFooter(doc, data.venueName)
  return doc
}

function stampFooter(doc: jsPDF, venueName: string) {
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const footerY = pageH - 12
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(7)
  doc.setTextColor(140)
  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i)
    doc.text(`HOSPO OPS — ${pdfSafe(venueName).toUpperCase()}`, pageW / 2, footerY, { align: 'center' })
    doc.text(`${i} / ${pages}`, pageW / 2, footerY - 4, { align: 'center' })
  }
}

export function beoPdfToBuffer(doc: jsPDF): ArrayBuffer {
  return doc.output('arraybuffer')
}

/** Sanitised filename for a BEO PDF, suffixed by variant. */
export function beoPdfFilename(eventName: string, variant: BeoPdfVariant = 'FULL'): string {
  const clean = eventName
    .toUpperCase()
    .replace(/[^A-Z0-9 \-_]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const suffix = variant === 'FULL' ? '' : ` - ${variant}`
  return `BEO - ${clean || 'EVENT'}${suffix}.pdf`
}
