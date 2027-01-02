'use client'

import { useEffect, useRef, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import { invoiceTotals, lineTotals } from '@/lib/purchasing-api'
import { allowedStatusTransitions } from '@/lib/invoice-status'
import { formatProductOption, type InvoiceProductItem } from '@/lib/invoice-product-search'

export interface EditableInvoiceLine {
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
}

export interface EditableDeliveryItem {
  id: string
  itemName: string
  qty: number | null
  unit: string | null
  purchaseOrderLineId: string | null
}

export interface EditableInvoiceDetail {
  id: string
  number: string
  invoiceDate: string | null
  dueDate?: string | null
  currency: string
  notes?: string | null
  status: string
  subtotal: number
  gst: number
  total: number
  pricesIncludeTax?: boolean
  purchaseOrderId?: string | null
  supplier: { id: string; name: string }
  purchaseOrder: { id: string; number: string; status: string } | null
  deliveries: { id: string; deliveredAt: string; items?: EditableDeliveryItem[] }[]
  lines: EditableInvoiceLine[]
}

interface PurchaseOrderOption {
  id: string
  number: string
  status: string
  supplier?: { id: string; name: string } | null
}

interface PurchaseOrderLineOption {
  id: string
  description: string
  qty: number
  unitPrice: number
  inventoryItemId?: string | null
}

interface EditableRow {
  key: string
  id?: string
  description: string
  supplierSku: string
  qty: string
  unitPrice: string
  uomId: string | null
  inventoryItemId: string
  purchaseOrderLineId: string
  deliveryItemId: string
  removed: boolean
  original?: EditableInvoiceLine
}

function ensureOption(
  options: { value: string; label: string }[],
  value: string,
  fallbackLabel: string,
): { value: string; label: string }[] {
  if (!value || options.some((option) => option.value === value)) return options
  return [...options, { value, label: fallbackLabel }]
}

function rowChanged(row: EditableRow): boolean {
  const original = row.original
  if (!original) return true
  return (
    row.description.trim() !== original.description ||
    (row.supplierSku.trim() || null) !== (original.supplierSku ?? null) ||
    Number(row.qty) !== original.qty ||
    Number(row.unitPrice) !== original.unitPrice ||
    (row.inventoryItemId || null) !== (original.inventoryItemId ?? null) ||
    (row.purchaseOrderLineId || null) !== (original.purchaseOrderLineId ?? null) ||
    (row.deliveryItemId || null) !== (original.deliveryItemId ?? null)
  )
}

export function SupplierInvoiceEditModal({
  isOpen,
  onClose,
  detail,
  items,
  venueId,
  onSaved,
}: {
  isOpen: boolean
  onClose: () => void
  detail: EditableInvoiceDetail
  items: InvoiceProductItem[]
  venueId: string
  onSaved: () => void
}) {
  const [number, setNumber] = useState('')
  const [invoiceDate, setInvoiceDate] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [currency, setCurrency] = useState('NZD')
  const [notes, setNotes] = useState('')
  const [purchaseOrderId, setPurchaseOrderId] = useState('')
  const [requestedStatus, setRequestedStatus] = useState('')
  const [rows, setRows] = useState<EditableRow[]>([])
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrderOption[]>([])
  const [poLines, setPoLines] = useState<PurchaseOrderLineOption[]>([])
  const [confirming, setConfirming] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [approvedConfirmed, setApprovedConfirmed] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const nextRowKey = useRef(1)

  useEffect(() => {
    if (!isOpen) return
    setNumber(detail.number)
    setInvoiceDate(detail.invoiceDate ? detail.invoiceDate.slice(0, 10) : '')
    setDueDate(detail.dueDate ? detail.dueDate.slice(0, 10) : '')
    setCurrency(detail.currency || 'NZD')
    setNotes(detail.notes ?? '')
    const initialPoId = detail.purchaseOrderId ?? detail.purchaseOrder?.id ?? ''
    setPurchaseOrderId(initialPoId)
    setRequestedStatus(detail.status)
    setRows(
      detail.lines.map((line) => ({
        key: line.id,
        id: line.id,
        description: line.description,
        supplierSku: line.supplierSku ?? '',
        qty: String(line.qty),
        unitPrice: String(line.unitPrice),
        uomId: line.uomId ?? null,
        inventoryItemId: line.inventoryItemId ?? '',
        // A legacy PO-line link without a linked PO can never be kept: clear it
        // on open so editing the line submits null instead of a foreign 400.
        purchaseOrderLineId: initialPoId ? line.purchaseOrderLineId ?? '' : '',
        deliveryItemId: line.deliveryItemId ?? '',
        removed: false,
        original: line,
      })),
    )
    setPoLines([])
    setConfirming(false)
    setConfirmDiscard(false)
    setApprovedConfirmed(false)
    setError('')
    setSaving(false)
    nextRowKey.current = 1
  }, [isOpen, detail])

  useEffect(() => {
    if (!isOpen) return
    let cancelled = false
    void (async () => {
      try {
        const params = new URLSearchParams({ venueId })
        const res = await fetch(`/api/admin/purchase-orders?${params.toString()}`)
        const body = await res.json().catch(() => [])
        if (cancelled || !res.ok || !Array.isArray(body)) return
        const list = (body as PurchaseOrderOption[]).slice().sort((a, b) => {
          const aOwn = a.supplier?.id === detail.supplier.id ? 0 : 1
          const bOwn = b.supplier?.id === detail.supplier.id ? 0 : 1
          return aOwn - bOwn || a.number.localeCompare(b.number)
        })
        setPurchaseOrders(list)
      } catch {
        /* purchase order list is optional */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [isOpen, venueId, detail.supplier.id])

  useEffect(() => {
    if (!isOpen || !purchaseOrderId) {
      setPoLines([])
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const params = new URLSearchParams({ venueId })
        const res = await fetch(
          `/api/admin/purchase-orders/${purchaseOrderId}?${params.toString()}`,
        )
        const body = await res.json().catch(() => null)
        if (cancelled || !res.ok || !body) return
        const lines = (body as { lines?: PurchaseOrderLineOption[] }).lines
        if (!Array.isArray(lines)) return
        setPoLines(
          lines.map((line) => ({
            id: line.id,
            description: line.description,
            qty: line.qty,
            unitPrice: line.unitPrice,
            inventoryItemId: line.inventoryItemId ?? null,
          })),
        )
      } catch {
        /* purchase order lines are optional */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [isOpen, purchaseOrderId, venueId])

  function patchRow(key: string, patch: Partial<EditableRow>) {
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  function addRow() {
    const key = `new-${nextRowKey.current}`
    nextRowKey.current += 1
    setRows((prev) => [
      ...prev,
      {
        key,
        description: '',
        supplierSku: '',
        qty: '1',
        unitPrice: '0',
        uomId: null,
        inventoryItemId: '',
        purchaseOrderLineId: '',
        deliveryItemId: '',
        removed: false,
      },
    ])
  }

  function changePurchaseOrder(nextId: string) {
    setPurchaseOrderId(nextId)
    setRows((prev) => prev.map((row) => ({ ...row, purchaseOrderLineId: '' })))
  }

  const activeRows = rows.filter((row) => !row.removed)
  const totals = invoiceTotals(
    activeRows.map((row) => ({
      qty: Number(row.qty) || 0,
      unitPrice: Number(row.unitPrice) || 0,
    })),
    { pricesIncludeTax: Boolean(detail.pricesIncludeTax) },
  )

  const initialPurchaseOrderId = detail.purchaseOrderId ?? detail.purchaseOrder?.id ?? null
  const headerChanges: Record<string, unknown> = {}
  const trimmedNumber = number.trim()
  if (trimmedNumber !== detail.number) headerChanges.number = trimmedNumber
  const originalInvoiceDate = detail.invoiceDate ? detail.invoiceDate.slice(0, 10) : null
  if ((invoiceDate || null) !== originalInvoiceDate) {
    headerChanges.invoiceDate = invoiceDate || null
  }
  const originalDueDate = detail.dueDate ? detail.dueDate.slice(0, 10) : null
  if ((dueDate || null) !== originalDueDate) {
    headerChanges.dueDate = dueDate || null
  }
  const nextCurrency = currency.trim() || 'NZD'
  if (nextCurrency !== detail.currency) headerChanges.currency = nextCurrency
  const nextNotes = notes.trim() ? notes : null
  if ((nextNotes ?? null) !== (detail.notes ?? null)) headerChanges.notes = nextNotes
  if ((purchaseOrderId || null) !== initialPurchaseOrderId) {
    headerChanges.purchaseOrderId = purchaseOrderId || null
  }

  const removedExisting = rows.some((row) => row.removed && row.id)
  const changedExisting = activeRows.filter((row) => row.id && rowChanged(row)).length
  const addedRows = activeRows.filter((row) => !row.id)
  const linesChanged =
    removedExisting || changedExisting > 0 || addedRows.length > 0
  const hasEditChanges = Object.keys(headerChanges).length > 0 || linesChanged
  const statusChanged = requestedStatus !== detail.status
  const hasChanges = hasEditChanges || statusChanged
  const approvedNeedsConfirm = detail.status === 'APPROVED' && hasEditChanges

  const statusOptions = [
    { value: detail.status, label: `${detail.status} (CURRENT)` },
    ...allowedStatusTransitions(detail.status)
      .filter((next) => next !== detail.status)
      .map((next) => ({ value: next, label: next })),
  ]

  const poLabel = (id: string | null) => {
    if (!id) return 'NOT LINKED'
    if (id === detail.purchaseOrder?.id) return detail.purchaseOrder.number
    return purchaseOrders.find((po) => po.id === id)?.number ?? id
  }

  const changes: string[] = []
  if (headerChanges.number !== undefined) {
    changes.push(`NUMBER: ${detail.number} → ${trimmedNumber || '(blank)'}`)
  }
  if (headerChanges.invoiceDate !== undefined) {
    changes.push(`INVOICE DATE: ${originalInvoiceDate ?? '—'} → ${invoiceDate || '—'}`)
  }
  if (headerChanges.dueDate !== undefined) {
    changes.push(`DUE DATE: ${originalDueDate ?? '—'} → ${dueDate || '—'}`)
  }
  if (headerChanges.currency !== undefined) {
    changes.push(`CURRENCY: ${detail.currency} → ${nextCurrency}`)
  }
  if (headerChanges.notes !== undefined) changes.push('NOTES CHANGED')
  if (headerChanges.purchaseOrderId !== undefined) {
    changes.push(`PURCHASE ORDER: ${poLabel(initialPurchaseOrderId)} → ${poLabel(purchaseOrderId || null)}`)
  }
  if (statusChanged) changes.push(`STATUS: ${detail.status} → ${requestedStatus}`)
  if (addedRows.length > 0) changes.push(`${addedRows.length} LINE ADDED`)
  if (removedExisting) {
    const removedCount = rows.filter((row) => row.removed && row.id).length
    changes.push(`${removedCount} LINE REMOVED`)
  }
  if (changedExisting > 0) changes.push(`${changedExisting} LINE CHANGED`)
  if (totals.total !== detail.total) {
    changes.push(`TOTAL: $${detail.total.toFixed(2)} → $${totals.total.toFixed(2)}`)
  }

  const itemOptions = [
    { value: '', label: 'UNMATCHED / NEW' },
    ...items.map((item) => ({ value: item.id, label: formatProductOption(item) })),
  ]
  const purchaseOrderOptions = [
    { value: '', label: 'NOT LINKED' },
    ...purchaseOrders.map((po) => ({
      value: po.id,
      label: `${po.number}${po.supplier?.name ? ` · ${po.supplier.name}` : ''}`,
    })),
  ]
  const deliveryItems = detail.deliveries.flatMap((delivery) =>
    (delivery.items ?? []).map((item) => ({
      value: item.id,
      label: `${item.itemName}${item.qty != null ? ` · ${item.qty}${item.unit ? ` ${item.unit}` : ''}` : ''}`,
    })),
  )
  const deliveryItemOptions = [{ value: '', label: 'NOT LINKED' }, ...deliveryItems]

  function review() {
    setError('')
    if (!trimmedNumber) {
      setError('INVOICE NUMBER IS REQUIRED')
      return
    }
    if (activeRows.length === 0) {
      setError('AN INVOICE NEEDS AT LEAST ONE LINE')
      return
    }
    for (const row of activeRows) {
      const qty = Number(row.qty)
      if (!row.qty.trim() || !Number.isFinite(qty) || qty <= 0) {
        setError('EVERY LINE NEEDS A QUANTITY GREATER THAN 0')
        return
      }
      const unitPrice = Number(row.unitPrice)
      if (!row.unitPrice.trim() || !Number.isFinite(unitPrice) || unitPrice < 0) {
        setError('EVERY LINE NEEDS A UNIT PRICE OF 0 OR MORE')
        return
      }
    }
    if (!hasChanges) {
      setError('NO CHANGES TO SAVE')
      return
    }
    setConfirming(true)
  }

  function buildPayload(): Record<string, unknown> {
    const body: Record<string, unknown> = { venueId, ...headerChanges }
    if (linesChanged) {
      body.lines = activeRows.map((row) => ({
        ...(row.id ? { id: row.id } : {}),
        description: row.description.trim(),
        supplierSku: row.supplierSku.trim() || null,
        qty: Number(row.qty),
        unitPrice: Number(row.unitPrice),
        uomId: row.uomId,
        inventoryItemId: row.inventoryItemId || null,
        purchaseOrderLineId: row.purchaseOrderLineId || null,
        deliveryItemId: row.deliveryItemId || null,
      }))
    }
    if (statusChanged) body.status = requestedStatus
    if (approvedNeedsConfirm && approvedConfirmed) body.confirmApprovedEdit = true
    return body
  }

  async function save() {
    if (approvedNeedsConfirm && !approvedConfirmed) {
      setError('TICK THE CONFIRMATION TO REOPEN THIS APPROVED INVOICE')
      return
    }
    setSaving(true)
    setError('')
    try {
      const res = await fetch(`/api/admin/supplier-invoices/${detail.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPayload()),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(String((body as { error?: string }).error ?? 'COULD NOT SAVE THE INVOICE'))
        return
      }
      onSaved()
      onClose()
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`EDIT INVOICE ${detail.number}`}
      size="xl"
      dirty={hasChanges}
    >
      <div className="space-y-4">
        {!confirming && (
          <>
            <div>
              <p className="font-mono text-2xs uppercase text-grey-light">
                {detail.supplier.name} · SUPPLIER CANNOT BE CHANGED
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              <Input
                label="INVOICE NUMBER"
                aria-label="INVOICE NUMBER"
                value={number}
                onChange={(e) => setNumber(e.target.value)}
              />
              <Input
                label="INVOICE DATE"
                aria-label="INVOICE DATE"
                type="date"
                value={invoiceDate}
                onChange={(e) => setInvoiceDate(e.target.value)}
              />
              <Input
                label="DUE DATE"
                aria-label="DUE DATE"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
              <Input
                label="CURRENCY"
                aria-label="CURRENCY"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
              />
              <Select
                label="PURCHASE ORDER"
                aria-label="PURCHASE ORDER"
                value={purchaseOrderId}
                onChange={(e) => changePurchaseOrder(e.target.value)}
                options={ensureOption(purchaseOrderOptions, purchaseOrderId, purchaseOrderId)}
              />
              <Select
                label="STATUS"
                aria-label="STATUS"
                value={requestedStatus}
                onChange={(e) => setRequestedStatus(e.target.value)}
                options={statusOptions}
              />
            </div>

            <Textarea
              label="NOTES"
              aria-label="NOTES"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="font-mono text-xs uppercase tracking-wider text-white">LINES</h3>
                <Button type="button" size="sm" variant="ghost" onClick={addRow}>
                  + ADD LINE
                </Button>
              </div>

              {rows.map((row, index) => {
                const lineNumber = index + 1
                const disabled = row.removed
                const rowCells = {
                  qty: Number(row.qty) || 0,
                  unitPrice: Number(row.unitPrice) || 0,
                }
                const lineItemOptions = ensureOption(itemOptions, row.inventoryItemId, row.inventoryItemId)
                const linePoOptions = ensureOption(
                  [
                    { value: '', label: purchaseOrderId ? 'NOT LINKED' : 'NO PURCHASE ORDER' },
                    ...poLines.map((line) => ({
                      value: line.id,
                      label: `${line.description} · ${line.qty} × $${Number(line.unitPrice).toFixed(2)}`,
                    })),
                  ],
                  row.purchaseOrderLineId,
                  `PO LINE ${row.purchaseOrderLineId}`,
                )
                const lineDeliveryOptions = ensureOption(
                  deliveryItemOptions,
                  row.deliveryItemId,
                  `RECEIPT LINE ${row.deliveryItemId}`,
                )
                return (
                  <div
                    key={row.key}
                    className={`border border-grey-mid p-2 space-y-2 ${
                      row.removed ? 'opacity-50' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-2xs uppercase text-grey-light">
                        LINE {lineNumber}
                        {row.id ? '' : ' · NEW'}
                        {row.removed ? ' · REMOVED' : ''}
                      </span>
                      {row.removed ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-label={`UNDO REMOVE LINE ${lineNumber}`}
                          onClick={() => patchRow(row.key, { removed: false })}
                        >
                          UNDO REMOVE
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-label={`REMOVE LINE ${lineNumber}`}
                          onClick={() => patchRow(row.key, { removed: true })}
                        >
                          REMOVE LINE
                        </Button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <Input
                        label="DESCRIPTION"
                        aria-label={`LINE ${lineNumber} DESCRIPTION`}
                        value={row.description}
                        disabled={disabled}
                        onChange={(e) => patchRow(row.key, { description: e.target.value })}
                      />
                      <Input
                        label="SUPPLIER SKU"
                        aria-label={`LINE ${lineNumber} SKU`}
                        value={row.supplierSku}
                        disabled={disabled}
                        onChange={(e) => patchRow(row.key, { supplierSku: e.target.value })}
                      />
                      <Input
                        label="QTY"
                        aria-label={`LINE ${lineNumber} QTY`}
                        type="number"
                        step="any"
                        value={row.qty}
                        disabled={disabled}
                        onChange={(e) => patchRow(row.key, { qty: e.target.value })}
                      />
                      <Input
                        label="UNIT PRICE"
                        aria-label={`LINE ${lineNumber} UNIT PRICE`}
                        type="number"
                        step="any"
                        value={row.unitPrice}
                        disabled={disabled}
                        onChange={(e) => patchRow(row.key, { unitPrice: e.target.value })}
                      />
                    </div>
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      LINE TOTAL: ${lineTotals(rowCells).toFixed(2)}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <Select
                        label="MATCH TO ITEM"
                        aria-label={`LINE ${lineNumber} ITEM`}
                        value={row.inventoryItemId}
                        disabled={disabled}
                        onChange={(e) => patchRow(row.key, { inventoryItemId: e.target.value })}
                        options={lineItemOptions}
                      />
                      <Select
                        label="PO LINE"
                        aria-label={`LINE ${lineNumber} PO LINE`}
                        value={row.purchaseOrderLineId}
                        disabled={disabled || !purchaseOrderId}
                        onChange={(e) => patchRow(row.key, { purchaseOrderLineId: e.target.value })}
                        options={linePoOptions}
                      />
                      <Select
                        label="RECEIPT LINE"
                        aria-label={`LINE ${lineNumber} RECEIPT LINE`}
                        value={row.deliveryItemId}
                        disabled={disabled}
                        onChange={(e) => patchRow(row.key, { deliveryItemId: e.target.value })}
                        options={lineDeliveryOptions}
                      />
                    </div>
                  </div>
                )
              })}

              {rows.length === 0 && (
                <p className="font-mono text-xs uppercase text-grey-light">NO LINES.</p>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2 border-y border-grey-mid py-2 font-mono uppercase">
              <div>
                <div className="text-2xs text-grey-light">SUBTOTAL</div>
                <div className="text-sm text-white">${totals.subtotal.toFixed(2)}</div>
              </div>
              <div>
                <div className="text-2xs text-grey-light">GST</div>
                <div className="text-sm text-white">${totals.gst.toFixed(2)}</div>
              </div>
              <div>
                <div className="text-2xs text-grey-light">TOTAL</div>
                <div className="text-sm text-white">${totals.total.toFixed(2)}</div>
              </div>
            </div>

            {hasChanges && (
              <div className="border border-grey-mid p-2 space-y-1">
                <h3 className="font-mono text-2xs uppercase text-grey-light">CHANGES</h3>
                {changes.map((change) => (
                  <p key={change} className="font-mono text-2xs uppercase text-white">
                    {change}
                  </p>
                ))}
              </div>
            )}

            {error && (
              <p className="font-mono text-xs text-danger border border-danger p-2" role="alert">
                {error}
              </p>
            )}

            <div className="border-t border-grey-mid pt-3 flex flex-wrap items-center gap-2">
              <Button type="button" onClick={review}>
                REVIEW CHANGES
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  if (hasChanges) setConfirmDiscard(true)
                  else onClose()
                }}
              >
                CANCEL
              </Button>
            </div>
          </>
        )}

        {confirming && (
          <div className="space-y-3">
            <h3 className="font-mono text-xs uppercase tracking-wider text-white">
              CONFIRM SAVING CHANGES TO {detail.number}
            </h3>
            <div className="border border-grey-mid p-2 space-y-1">
              {changes.map((change) => (
                <p key={change} className="font-mono text-2xs uppercase text-white">
                  {change}
                </p>
              ))}
              {changes.length === 0 && (
                <p className="font-mono text-2xs uppercase text-grey-light">NO CHANGES</p>
              )}
            </div>

            {approvedNeedsConfirm && (
              <label className="flex items-center gap-2 font-mono text-xs uppercase text-warning">
                <input
                  type="checkbox"
                  aria-label="I UNDERSTAND THIS REOPENS THE APPROVAL"
                  checked={approvedConfirmed}
                  onChange={(e) => setApprovedConfirmed(e.target.checked)}
                />
                I UNDERSTAND THIS REOPENS THE APPROVAL
              </label>
            )}

            {error && (
              <p className="font-mono text-xs text-danger border border-danger p-2" role="alert">
                {error}
              </p>
            )}

            <div className="border-t border-grey-mid pt-3 flex flex-wrap items-center gap-2">
              <Button type="button" onClick={() => void save()} loading={saving}>
                SAVE CHANGES
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setConfirming(false)
                  setError('')
                }}
              >
                BACK TO EDIT
              </Button>
            </div>
          </div>
        )}
      </div>

      {confirmDiscard && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfirmDiscard(false)
          }}
        >
          <div className="bg-grey-dark border border-grey-mid w-full max-w-sm p-4 space-y-4">
            <h2 className="font-mono font-semibold uppercase tracking-wider text-sm">
              DISCARD CHANGES?
            </h2>
            <p className="font-mono text-xs uppercase text-grey-light">
              YOU HAVE UNSAVED CHANGES. CLOSE WITHOUT SAVING?
            </p>
            <div className="flex gap-2">
              <Button size="sm" variant="danger" onClick={onClose}>
                DISCARD
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmDiscard(false)}>
                KEEP EDITING
              </Button>
            </div>
          </div>
        </div>
      )}
    </Modal>
  )
}
