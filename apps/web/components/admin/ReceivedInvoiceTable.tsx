'use client'

import { Fragment, useEffect, useState } from 'react'
import { Select } from '@/components/ui/Select'
import { PdfViewerModal, type PdfViewerTarget } from '@/components/ui/PdfViewerModal'
import { inlinePdfUrl } from '@/lib/pdf-actions'
import { computePackConversion } from '@/lib/pack-size'
import { isInvoiceLocked } from '@/lib/invoice-status'
import {
  deriveInvoiceLineQuantities,
  deriveReceivedDate,
  invoiceLineTax,
  invoiceTotals,
} from '@/lib/purchasing-api'
import type { UomLike } from '@/lib/unit-convert'
import type { InvoiceProductItem } from '@/lib/invoice-product-search'

export interface ReceivedInvoiceUom {
  id: string
  name: string
  baseUnit: string
  conversionRatio: number
  kind?: string | null
}

export interface ReceivedInvoiceLine {
  id: string
  description: string
  supplierSku: string | null
  qty: number
  unitPrice: number
  lineTotal: number
  matchStatus: string
  inventoryItemId?: string | null
  purchaseOrderLineId: string | null
  deliveryItemId: string | null
  uomId?: string | null
  uom?: ReceivedInvoiceUom | null
  inventoryItem?: (InvoiceProductItem & { id: string; name: string }) | null
  purchaseOrderLine?: {
    id: string
    qty: number
    receivedQty: number
    unitPrice: number
    description: string
    uomId: string | null
  } | null
}

export interface ReceivedInvoiceDeliveryItem {
  id: string
  itemName: string
  qty: number | null
  unit: string | null
  purchaseOrderLineId: string | null
}

export interface ReceivedInvoiceDetail {
  id: string
  number: string
  invoiceDate: string | null
  dueDate?: string | null
  currency: string
  status: string
  subtotal: number
  gst: number
  total: number
  pricesIncludeTax?: boolean
  receivedDate?: string | null
  notes?: string | null
  fileUrl: string | null
  purchaseOrderId?: string | null
  supplier: { id: string; name: string }
  purchaseOrder: {
    id: string
    number: string
    status: string
    orderedAt?: string | null
    deliveries?: { id: string; deliveredAt: string }[]
  } | null
  deliveries: { id: string; deliveredAt: string; items?: ReceivedInvoiceDeliveryItem[] }[]
  lines: ReceivedInvoiceLine[]
  canEdit?: boolean
  canDelete?: boolean
}

const COLUMNS = [
  'CODE',
  'DESCRIPTION',
  'BRAND',
  'UNIT',
  'QTY ORDERED',
  'QTY RECEIVED',
  'UNIT COST',
  'TAX',
  'TOTAL COST',
] as const

function formatDate(value: string | null | undefined): string {
  return value ? String(value).slice(0, 10) : '—'
}

function matchClass(status: string): string {
  if (status === 'MATCHED') return 'text-success'
  if (status === 'VARIANCE') return 'text-danger'
  return 'text-warning'
}

export function ReceivedInvoiceTable({
  detail,
  items = [],
  uoms = [],
  uomsLoaded = true,
  venueId,
  onUpdated,
}: {
  detail: ReceivedInvoiceDetail
  items?: InvoiceProductItem[]
  uoms?: ReceivedInvoiceUom[]
  /** False when `/api/admin/uoms` is unavailable (e.g. no inventory view grant). */
  uomsLoaded?: boolean
  venueId: string
  onUpdated?: () => void
}) {
  const [taxIncluded, setTaxIncluded] = useState<boolean>(Boolean(detail.pricesIncludeTax))
  const [uomOverrides, setUomOverrides] = useState<Record<string, string | null>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [pdfTarget, setPdfTarget] = useState<PdfViewerTarget | null>(null)

  useEffect(() => {
    setTaxIncluded(Boolean(detail.pricesIncludeTax))
    setUomOverrides({})
    setError('')
  }, [detail])

  const locked = isInvoiceLocked(detail.status)
  const approved = detail.status === 'APPROVED'
  const controlsDisabled = locked || approved || saving
  const canEdit = Boolean(detail.canEdit)
  const totals = invoiceTotals(detail.lines, { pricesIncludeTax: taxIncluded })
  const itemById = new Map(items.map((item) => [item.id, item]))
  const poDeliveries = detail.purchaseOrder?.deliveries ?? []
  const receivedDate =
    detail.receivedDate ??
    deriveReceivedDate([...poDeliveries, ...detail.deliveries])
  const receiptDates = Array.from(
    new Set(
      [...poDeliveries, ...detail.deliveries]
        .map((delivery) => String(delivery.deliveredAt ?? '').slice(0, 10))
        .filter(Boolean),
    ),
  )
  const orderedAt = detail.purchaseOrder?.orderedAt
  const orderLabel = detail.purchaseOrder
    ? `${detail.purchaseOrder.number}${orderedAt ? ` · ${formatDate(orderedAt)}` : ''}`
    : 'NOT LINKED'

  const uomOptions = [
    { value: '', label: 'ITEM DEFAULT' },
    ...uoms.map((uom) => ({ value: uom.id, label: uom.name })),
  ]

  function findUom(id: string | null | undefined): ReceivedInvoiceUom | null {
    if (!id) return null
    const fromList = uoms.find((uom) => uom.id === id)
    if (fromList) return fromList
    const fromLine = detail.lines.find((line) => line.uom?.id === id)?.uom
    return fromLine ?? null
  }

  function effectiveUomId(line: ReceivedInvoiceLine): string | null {
    return Object.prototype.hasOwnProperty.call(uomOverrides, line.id)
      ? uomOverrides[line.id]
      : line.uomId ?? null
  }

  function buildLines(overrides: Record<string, string | null>) {
    return detail.lines.map((line) => ({
      id: line.id,
      inventoryItemId: line.inventoryItemId ?? null,
      supplierSku: line.supplierSku ?? null,
      description: line.description,
      qty: line.qty,
      unitPrice: line.unitPrice,
      matchStatus: line.matchStatus,
      purchaseOrderLineId: line.purchaseOrderLineId ?? null,
      deliveryItemId: line.deliveryItemId ?? null,
      uomId: Object.prototype.hasOwnProperty.call(overrides, line.id)
        ? overrides[line.id]
        : line.uomId ?? null,
    }))
  }

  async function persist(next: {
    pricesIncludeTax: boolean
    overrides: Record<string, string | null>
  }): Promise<boolean> {
    setSaving(true)
    setError('')
    try {
      const res = await fetch(`/api/admin/supplier-invoices/${detail.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId,
          pricesIncludeTax: next.pricesIncludeTax,
          lines: buildLines(next.overrides),
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(String((body as { error?: string }).error ?? 'COULD NOT SAVE THE INVOICE'))
        return false
      }
      return true
    } catch {
      setError('COULD NOT REACH THE SERVER')
      return false
    } finally {
      setSaving(false)
    }
  }

  async function handleToggleTax(next: boolean) {
    if (controlsDisabled) return
    const previous = taxIncluded
    setTaxIncluded(next)
    const ok = await persist({ pricesIncludeTax: next, overrides: uomOverrides })
    if (!ok) {
      setTaxIncluded(previous)
      return
    }
    onUpdated?.()
  }

  async function handleUomChange(lineId: string, value: string) {
    if (controlsDisabled) return
    const previous = uomOverrides
    const nextOverrides: Record<string, string | null> = { ...uomOverrides }
    const line = detail.lines.find((candidate) => candidate.id === lineId)
    const nextValue = value || null
    if (line && (line.uomId ?? null) === nextValue) delete nextOverrides[lineId]
    else nextOverrides[lineId] = nextValue
    setUomOverrides(nextOverrides)
    const ok = await persist({ pricesIncludeTax: taxIncluded, overrides: nextOverrides })
    if (!ok) {
      setUomOverrides(previous)
      return
    }
    onUpdated?.()
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 border border-grey-mid p-2">
        <HeaderField label="SUPPLIER" value={detail.supplier?.name ?? '—'} />
        <HeaderField label="ORDER NUMBER" value={orderLabel} />
        <HeaderField label="INVOICE NUMBER" value={detail.number} />
        <HeaderField label="INVOICE DATE" value={formatDate(detail.invoiceDate)} />
        <HeaderField label="DUE DATE" value={formatDate(detail.dueDate)} />
        <HeaderField label="RECEIVED DATE" value={formatDate(receivedDate)} />
        <HeaderField label="INVOICE TOTAL" value={`$${totals.total.toFixed(2)}`} />
      </div>

      <div className="grid grid-cols-3 gap-2 border-y border-grey-mid py-2">
        <Stat label="SUBTOTAL" value={`$${totals.subtotal.toFixed(2)}`} />
        <Stat label="GST" value={`$${totals.gst.toFixed(2)}`} />
        <Stat label="TOTAL" value={`$${totals.total.toFixed(2)}`} />
      </div>

      <div className="font-mono text-2xs uppercase text-grey-light space-y-1">
        <div>
          PURCHASE ORDER:{' '}
          <span className="text-white">{detail.purchaseOrder?.number ?? 'NOT LINKED'}</span>
        </div>
        <div>
          RECEIPTS:{' '}
          <span className="text-white">
            {receiptDates.length > 0 ? receiptDates.join(', ') : 'NONE'}
          </span>
        </div>
        <div>
          FILE:{' '}
          {detail.fileUrl ? (
            <button
              type="button"
              onClick={() => {
                const downloadUrl = detail.fileUrl as string
                setPdfTarget({
                  url: inlinePdfUrl(downloadUrl),
                  downloadUrl,
                  filename: `${detail.number}.pdf`,
                  title: `INVOICE ${detail.number}`,
                })
              }}
              className="text-white underline"
            >
              OPEN PDF
            </button>
          ) : (
            <span className="text-white">NONE</span>
          )}
        </div>
      </div>

      {canEdit && (
        <label className="flex items-center gap-2 font-mono text-2xs uppercase text-white">
          <input
            type="checkbox"
            aria-label="ITEM COSTS INCLUDE TAX"
            checked={taxIncluded}
            disabled={controlsDisabled}
            onChange={(e) => void handleToggleTax(e.target.checked)}
          />
          ITEM COSTS INCLUDE TAX
          {locked && <span className="text-warning">· LOCKED</span>}
          {approved && (
            <span className="text-warning">APPROVED — USE EDIT TO CONFIRM CHANGES</span>
          )}
        </label>
      )}

      {error && (
        <p className="font-mono text-xs text-danger border border-danger p-2" role="alert">
          {error}
        </p>
      )}

      <div className="overflow-x-auto border border-grey-mid">
        <table className="w-full border-collapse font-mono text-xs">
          <thead>
            <tr className="bg-grey-dark/40">
              {COLUMNS.map((column) => (
                <th
                  key={column}
                  className="text-left uppercase tracking-wider text-grey-light px-2 py-1.5 border-b border-grey-mid whitespace-nowrap"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {detail.lines.map((line, index) => {
              const item =
                line.inventoryItem ??
                (line.inventoryItemId ? itemById.get(line.inventoryItemId) ?? null : null)
              const selectedUomId = effectiveUomId(line)
              const selectedUom = findUom(selectedUomId)
              const itemUnit = String(item?.unit ?? '').trim()
              const unitLabel = selectedUom?.name ?? (itemUnit || '—')
              const targetUom: UomLike | null =
                selectedUomId && selectedUom ? selectedUom : null
              const conversion = computePackConversion({
                qty: line.qty,
                description: line.description,
                item: item ?? null,
                uoms: uoms as UomLike[],
                targetUom,
              })
              const { qtyOrdered, qtyReceived } = deriveInvoiceLineQuantities({
                qty: line.qty,
                purchaseOrderLine: line.purchaseOrderLine ?? null,
              })
              const variance =
                qtyOrdered !== qtyReceived ||
                (Boolean(line.purchaseOrderLine) && line.qty !== qtyOrdered)
              const tax = invoiceLineTax(
                { qty: line.qty, unitPrice: line.unitPrice },
                { pricesIncludeTax: taxIncluded },
              )
              const localUomOptions =
                selectedUomId && !uomOptions.some((option) => option.value === selectedUomId)
                  ? [
                      ...uomOptions,
                      { value: selectedUomId, label: line.uom?.name ?? selectedUomId },
                    ]
                  : uomOptions

              return (
                <Fragment key={line.id}>
                  <tr className="border-b border-grey-mid last:border-b-0 align-top">
                    <td className="px-2 py-1.5 text-grey-light whitespace-nowrap">
                      {line.supplierSku ?? '—'}
                    </td>
                    <td className="px-2 py-1.5 text-white">
                      <div>{line.description}</div>
                      <div className="font-mono text-2xs uppercase space-x-1">
                        <span className={matchClass(line.matchStatus)}>{line.matchStatus}</span>
                        {line.purchaseOrderLineId && <span className="text-grey-light">· PO LINE</span>}
                        {line.deliveryItemId && <span className="text-grey-light">· RECEIPT LINE</span>}
                      </div>
                    </td>
                    <td className="px-2 py-1.5 text-grey-light">—</td>
                    <td className="px-2 py-1.5 text-grey-light">
                      {canEdit && uomsLoaded ? (
                        <Select
                          aria-label={`LINE ${index + 1} LOCAL UNIT`}
                          value={selectedUomId ?? ''}
                          disabled={controlsDisabled}
                          onChange={(e) => void handleUomChange(line.id, e.target.value)}
                          options={localUomOptions}
                          className="min-w-[7rem]"
                        />
                      ) : (
                        <span className="text-white">{unitLabel}</span>
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-white tabular-nums whitespace-nowrap">
                      {qtyOrdered}
                    </td>
                    <td className="px-2 py-1.5 text-white tabular-nums whitespace-nowrap">
                      {qtyReceived}
                      {variance && (
                        <span className="ml-1 font-mono text-2xs uppercase text-danger">
                          QTY VARIANCE
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-white tabular-nums whitespace-nowrap">
                      ${line.unitPrice.toFixed(2)}
                    </td>
                    <td className="px-2 py-1.5 text-white tabular-nums whitespace-nowrap">
                      ${tax.tax.toFixed(2)}
                    </td>
                    <td className="px-2 py-1.5 text-white tabular-nums whitespace-nowrap">
                      ${tax.total.toFixed(2)}
                    </td>
                  </tr>
                  {conversion && (
                    <tr className="border-b border-grey-mid last:border-b-0">
                      <td colSpan={COLUMNS.length} className="px-2 pb-1.5 pt-0">
                        <span className="font-mono text-2xs uppercase text-grey-light">
                          PACK / VOLUME: {conversion.label}
                          {conversion.itemQty
                            ? ` → ${conversion.itemQty.qty} ${conversion.itemQty.unit}`
                            : ''}
                        </span>
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
            {detail.lines.length === 0 && (
              <tr>
                <td
                  colSpan={COLUMNS.length}
                  className="px-2 py-3 font-mono text-xs text-grey-light uppercase"
                >
                  NO LINES.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {pdfTarget && <PdfViewerModal target={pdfTarget} onClose={() => setPdfTarget(null)} />}
    </div>
  )
}

function HeaderField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="font-mono text-2xs uppercase text-grey-light">{label}</div>
      <div className="font-mono text-xs text-white">{value}</div>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="font-mono text-2xs uppercase text-grey-light mb-0.5">{label}</div>
      <div className="font-mono text-sm text-white">{value}</div>
    </div>
  )
}
