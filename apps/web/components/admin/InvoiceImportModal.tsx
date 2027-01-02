'use client'

import { useEffect, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import { SupplierSettingsLink } from '@/components/admin/SupplierSettingsLink'
import { InvoiceLineMatchPicker } from '@/components/admin/InvoiceLineMatchPicker'
import {
  InvoiceCreateProductForm,
  type InvoiceCreateProductResult,
} from '@/components/admin/InvoiceCreateProductForm'
import { computePackConversion, type PackConversion } from '@/lib/pack-size'
import {
  describeInvoiceLineMatch,
  type InvoiceProductItem,
} from '@/lib/invoice-product-search'

interface SupplierOption {
  id: string
  name: string
}

type ItemOption = InvoiceProductItem

interface TemplateOption {
  id: string
  name: string
  version: number
  status: string
}

interface ParsedLine {
  description: string
  supplierSku: string | null
  qty: number
  unit: string | null
  unitPrice: number
  lineTotal: number
  conversion?: PackConversion | null
  match: { inventoryItemId?: string | null; status?: string; reason?: string }
  poLine: { id: string } | null
}

interface PreviewPayload {
  fileUrl: string | null
  template: { id: string; name: string; version: number }
  header: {
    invoiceNumber?: string
    invoiceDate?: string
    dueDate?: string
    subtotal?: number
    gst?: number
    total?: number
  }
  lines: ParsedLine[]
  issues: string[]
  purchaseOrderId: string | null
}

interface EditableLine {
  key: string
  description: string
  supplierSku: string | null
  qty: number
  unit: string | null
  unitPrice: number
  inventoryItemId: string
  purchaseOrderLineId: string | null
  serverMatchItemId: string
  matchStatus: string
  matchReason: string
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

export function InvoiceImportModal({
  isOpen,
  onClose,
  suppliers,
  inventoryItems,
  role: _role,
  venueId,
  onDone,
  canSaveAsChangeSet = false,
  onItemCreated,
}: {
  isOpen: boolean
  onClose: () => void
  suppliers: SupplierOption[]
  inventoryItems: ItemOption[]
  role: string
  venueId: string
  onDone: () => void
  canSaveAsChangeSet?: boolean
  onItemCreated?: (item: ItemOption) => void
}) {
  const [supplierId, setSupplierId] = useState('')
  const [templates, setTemplates] = useState<TemplateOption[]>([])
  const [templateId, setTemplateId] = useState('')
  const [mode, setMode] = useState<'file' | 'text'>('file')
  const [fileBase64, setFileBase64] = useState('')
  const [fileName, setFileName] = useState('')
  const [text, setText] = useState('')

  const [extracting, setExtracting] = useState(false)
  const [extractError, setExtractError] = useState('')

  const [preview, setPreview] = useState<PreviewPayload | null>(null)
  const [number, setNumber] = useState('')
  const [invoiceDate, setInvoiceDate] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [subtotal, setSubtotal] = useState('')
  const [gst, setGst] = useState('')
  const [total, setTotal] = useState('')
  const [lines, setLines] = useState<EditableLine[]>([])
  const [confirmItemCodes, setConfirmItemCodes] = useState(true)
  const [confirmAliases, setConfirmAliases] = useState(true)
  const [createdItems, setCreatedItems] = useState<ItemOption[]>([])
  const [createLineKey, setCreateLineKey] = useState<string | null>(null)

  const [committing, setCommitting] = useState(false)
  const [commitError, setCommitError] = useState('')
  const [savingChangeSet, setSavingChangeSet] = useState(false)
  const [changeSetMessage, setChangeSetMessage] = useState('')

  useEffect(() => {
    if (!isOpen) return
    if (!supplierId) {
      setTemplates([])
      setTemplateId('')
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const params = new URLSearchParams({ supplierId, venueId })
        const res = await fetch(`/api/admin/supplier-templates?${params.toString()}`)
        const body = await res.json().catch(() => [])
        if (cancelled || !res.ok || !Array.isArray(body)) return
        const usable = (body as TemplateOption[]).filter(
          (t) => t.status === 'ACTIVE' || t.status === 'DRAFT',
        )
        setTemplates(usable)
        const active = usable.find((t) => t.status === 'ACTIVE') ?? usable[0]
        setTemplateId(active?.id ?? '')
      } catch {
        /* template list is optional */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [isOpen, supplierId, venueId])

  function reset() {
    setSupplierId('')
    setTemplates([])
    setTemplateId('')
    setMode('file')
    setFileBase64('')
    setFileName('')
    setText('')
    setExtracting(false)
    setExtractError('')
    setPreview(null)
    setNumber('')
    setInvoiceDate('')
    setDueDate('')
    setSubtotal('')
    setGst('')
    setTotal('')
    setLines([])
    setConfirmItemCodes(true)
    setConfirmAliases(true)
    setCreatedItems([])
    setCreateLineKey(null)
    setCommitting(false)
    setCommitError('')
    setSavingChangeSet(false)
    setChangeSetMessage('')
  }

  function handleClose() {
    reset()
    onClose()
  }

  function handleFile(file: File | null) {
    setExtractError('')
    if (!file) {
      setFileBase64('')
      setFileName('')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result ?? '')
      const base64 = result.includes(',') ? result.split(',')[1] : result
      setFileBase64(base64)
      setFileName(file.name)
    }
    reader.readAsDataURL(file)
  }

  async function extract() {
    if (!supplierId) {
      setExtractError('CHOOSE A SUPPLIER FIRST')
      return
    }
    if (mode === 'file' && !fileBase64) {
      setExtractError('CHOOSE A PDF OR PASTE TEXT')
      return
    }
    if (mode === 'text' && !text.trim()) {
      setExtractError('PASTE THE INVOICE TEXT FIRST')
      return
    }
    setExtracting(true)
    setExtractError('')
    setCommitError('')
    try {
      const payload =
        mode === 'file'
          ? { venueId, supplierId, templateId, fileBase64, fileName }
          : { venueId, supplierId, templateId, text }
      const res = await fetch('/api/admin/supplier-invoices/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        const detail = typeof body.detail === 'string' && body.detail ? ` — ${body.detail}` : ''
        setExtractError(`${String(body.error ?? 'COULD NOT READ THE INVOICE')}${detail}`)
        return
      }
      applyPreview(body as PreviewPayload)
    } catch {
      setExtractError('COULD NOT REACH THE SERVER')
    } finally {
      setExtracting(false)
    }
  }

  function applyPreview(body: PreviewPayload) {
    setPreview(body)
    setNumber(body.header?.invoiceNumber ?? '')
    setInvoiceDate(body.header?.invoiceDate ?? '')
    setDueDate(body.header?.dueDate ?? '')
    setSubtotal(body.header?.subtotal != null ? String(body.header.subtotal) : '')
    setGst(body.header?.gst != null ? String(body.header.gst) : '')
    setTotal(body.header?.total != null ? String(body.header.total) : '')
    setLines(
      (body.lines ?? []).map((line, index) => ({
        key: `${index}-${line.description}`,
        description: line.description,
        supplierSku: line.supplierSku ?? null,
        qty: line.qty,
        unit: line.unit ?? null,
        unitPrice: line.unitPrice,
        inventoryItemId: line.match?.inventoryItemId ?? '',
        purchaseOrderLineId: line.poLine?.id ?? null,
        serverMatchItemId: line.match?.inventoryItemId ?? '',
        matchStatus: line.match?.status ?? '',
        matchReason: line.match?.reason ?? '',
      })),
    )
  }

  function patchLine(key: string, patch: Partial<EditableLine>) {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)))
  }

  function buildInvoiceBody() {
    return {
      venueId,
      supplierId,
      purchaseOrderId: preview?.purchaseOrderId ?? null,
      fileUrl: preview?.fileUrl ?? null,
      header: {
        invoiceNumber: number.trim(),
        invoiceDate: invoiceDate || null,
        dueDate: dueDate || null,
        currency: 'NZD',
      },
      lines: lines.map((line) => {
        const qty = Number(line.qty) || 0
        const unitPrice = Number(line.unitPrice) || 0
        return {
          description: line.description,
          supplierSku: line.supplierSku,
          qty,
          unitPrice,
          lineTotal: round2(qty * unitPrice),
          inventoryItemId: line.inventoryItemId || null,
          purchaseOrderLineId: line.purchaseOrderLineId,
        }
      }),
      confirmItemCodes,
      confirmAliases,
    }
  }

  async function commit() {
    if (!supplierId || !preview) return
    if (!number.trim()) {
      setCommitError('INVOICE NUMBER IS REQUIRED')
      return
    }
    setCommitting(true)
    setCommitError('')
    try {
      const res = await fetch('/api/admin/supplier-invoices/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildInvoiceBody()),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setCommitError(String(body.error ?? 'IMPORT FAILED'))
        return
      }
      reset()
      onDone()
      onClose()
    } catch {
      setCommitError('COULD NOT REACH THE SERVER')
    } finally {
      setCommitting(false)
    }
  }

  /**
   * SAVE AS CHANGE SET (#231 Phase A bridge). Sends the same reviewed preview
   * to the automation route, which persists it for review. It deliberately
   * does NOT create the invoice — the manual COMMIT INVOICE path is unchanged.
   */
  async function saveAsChangeSet() {
    if (!supplierId || !preview) return
    if (!number.trim()) {
      setCommitError('INVOICE NUMBER IS REQUIRED')
      return
    }
    setSavingChangeSet(true)
    setCommitError('')
    setChangeSetMessage('')
    try {
      const res = await fetch('/api/admin/automation/change-sets/from-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildInvoiceBody()),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setCommitError(String((body as { error?: string }).error ?? 'COULD NOT SAVE THE CHANGE SET'))
        return
      }
      const created = (body as { changeSet?: { title?: string } }).changeSet
      setChangeSetMessage(
        `SAVED AS CHANGE SET — ${created?.title ?? 'MANUAL IMPORT'}. NO INVOICE WAS CREATED.`,
      )
    } catch {
      setCommitError('COULD NOT REACH THE SERVER')
    } finally {
      setSavingChangeSet(false)
    }
  }

  const dirty = Boolean(supplierId || text || fileBase64 || preview)
  const allItems = [
    ...inventoryItems,
    ...createdItems.filter((created) => !inventoryItems.some((item) => item.id === created.id)),
  ]
  const itemById = new Map(allItems.map((item) => [item.id, item]))
  const conversionFor = (line: EditableLine): PackConversion | null => {
    const item = line.inventoryItemId ? itemById.get(line.inventoryItemId) : undefined
    return computePackConversion({
      qty: Number(line.qty) || 0,
      description: line.description,
      unit: line.unit,
      item: item ?? null,
    })
  }
  const createLine = createLineKey
    ? (lines.find((line) => line.key === createLineKey) ?? null)
    : null
  const supplierName = suppliers.find((supplier) => supplier.id === supplierId)?.name ?? ''

  function handleProductCreated(created: InvoiceCreateProductResult) {
    if (!createLine) return
    const item = created.item as ItemOption
    setCreatedItems((prev) =>
      prev.some((existing) => existing.id === item.id) ? prev : [...prev, item],
    )
    patchLine(createLine.key, { inventoryItemId: item.id })
    onItemCreated?.(item)
    setCreateLineKey(null)
  }

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title="IMPORT SUPPLIER INVOICE" size="xl" dirty={dirty}>
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <Select
              label="SUPPLIER"
              aria-label="SUPPLIER"
              value={supplierId}
              onChange={(e) => {
                setSupplierId(e.target.value)
                setPreview(null)
              }}
              options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
              placeholder="CHOOSE SUPPLIER"
            />
            <SupplierSettingsLink />
          </div>
          <Select
            label="TEMPLATE"
            aria-label="TEMPLATE"
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
            options={templates.map((t) => ({
              value: t.id,
              label: `${t.name} · V${t.version} · ${t.status}`,
            }))}
            placeholder={templates.length ? 'CHOOSE TEMPLATE' : 'NO TEMPLATE FOR THIS SUPPLIER'}
            disabled={!supplierId || templates.length === 0}
          />
        </div>

        {!preview && (
          <>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant={mode === 'file' ? 'primary' : 'ghost'}
                onClick={() => setMode('file')}
              >
                PDF FILE
              </Button>
              <Button
                size="sm"
                variant={mode === 'text' ? 'primary' : 'ghost'}
                onClick={() => setMode('text')}
              >
                PASTE TEXT
              </Button>
            </div>

            {mode === 'file' ? (
              <div className="space-y-1">
                <label className="font-mono text-xs uppercase text-grey-light">INVOICE PDF</label>
                <input
                  type="file"
                  accept="application/pdf"
                  aria-label="INVOICE PDF"
                  onChange={(e) => handleFile(e.target.files?.[0] ?? null)}
                  className="font-mono text-xs text-white"
                />
                {fileName && (
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    {fileName} READY
                  </p>
                )}
              </div>
            ) : (
              <Textarea
                label="INVOICE TEXT"
                aria-label="INVOICE TEXT"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="PASTE THE INVOICE TEXT HERE..."
                className="min-h-[10rem]"
              />
            )}

            {extractError && (
              <p className="font-mono text-xs text-danger border border-danger p-2">{extractError}</p>
            )}

            <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
              <Button onClick={() => void extract()} loading={extracting}>
                EXTRACT &amp; PREVIEW
              </Button>
              <Button variant="ghost" onClick={handleClose}>
                CANCEL
              </Button>
            </div>
          </>
        )}

        {preview && (
          <>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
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
                label="SUBTOTAL"
                aria-label="SUBTOTAL"
                value={subtotal}
                onChange={(e) => setSubtotal(e.target.value)}
                className="text-right"
              />
              <Input
                label="GST"
                aria-label="GST"
                value={gst}
                onChange={(e) => setGst(e.target.value)}
                className="text-right"
              />
              <Input
                label="TOTAL"
                aria-label="TOTAL"
                value={total}
                onChange={(e) => setTotal(e.target.value)}
                className="text-right"
              />
            </div>

            {preview.issues.length > 0 && (
              <div className="border border-warning p-2 space-y-0.5">
                <p className="font-mono text-xs uppercase text-warning">
                  {preview.issues.length} LINE ISSUE(S)
                </p>
                {preview.issues.map((issue, i) => (
                  <p key={`${issue}-${i}`} className="font-mono text-2xs uppercase text-grey-light">
                    {issue}
                  </p>
                ))}
              </div>
            )}

            <div className="overflow-x-auto border border-grey-mid">
              <table className="w-full border-collapse font-mono text-xs">
                <thead>
                  <tr className="bg-grey-dark/40">
                    {['DESCRIPTION', 'SKU', 'QTY', 'PACK / VOLUME', 'UNIT PRICE', 'LINE TOTAL', 'MATCH TO ITEM'].map((h) => (
                      <th
                        key={h}
                        className="text-left uppercase tracking-wider text-grey-light px-3 py-1.5 border-b border-grey-mid whitespace-nowrap"
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, index) => {
                    const conversion = conversionFor(line)
                    return (
                      <tr key={line.key} className="border-b border-grey-mid last:border-b-0 text-white">
                        <td className="px-3 py-2 min-w-[12rem]">{line.description}</td>
                        <td className="px-3 py-2 text-grey-light">{line.supplierSku ?? '—'}</td>
                        <td className="px-3 py-2 tabular-nums">{line.qty}</td>
                        <td className="px-3 py-2 min-w-[13rem] text-grey-light">
                          {conversion ? (
                            <>
                              <div className="text-white">{conversion.label}</div>
                              {conversion.itemQty && (
                                <div className="text-2xs uppercase">
                                  → {conversion.itemQty.qty} {conversion.itemQty.unit}
                                </div>
                              )}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="px-3 py-2 tabular-nums">${line.unitPrice.toFixed(2)}</td>
                        <td className="px-3 py-2 tabular-nums">
                          ${(Number(line.qty) * Number(line.unitPrice)).toFixed(2)}
                        </td>
                        <td className="px-3 py-2 min-w-[16rem]">
                          <InvoiceLineMatchPicker
                            lineNumber={index + 1}
                            line={{
                              description: line.description,
                              supplierSku: line.supplierSku,
                            }}
                            items={allItems}
                            value={line.inventoryItemId}
                            badge={describeInvoiceLineMatch({
                              status: line.matchStatus,
                              reason: line.matchReason,
                              serverItemId: line.serverMatchItemId,
                              inventoryItemId: line.inventoryItemId,
                            })}
                            onChange={(itemId) =>
                              patchLine(line.key, { inventoryItemId: itemId })
                            }
                            onCreateProduct={() => setCreateLineKey(line.key)}
                          />
                        </td>
                      </tr>
                    )
                  })}
                  {lines.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-3 py-2 font-mono text-xs text-grey-light uppercase">
                        NO LINES PARSED.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 font-mono text-xs uppercase text-grey-light">
                <input
                  type="checkbox"
                  aria-label="CONFIRM SKUS"
                  checked={confirmItemCodes}
                  onChange={(e) => setConfirmItemCodes(e.target.checked)}
                />
                CONFIRM SKUs
              </label>
              <label className="flex items-center gap-2 font-mono text-xs uppercase text-grey-light">
                <input
                  type="checkbox"
                  aria-label="CONFIRM ALIASES"
                  checked={confirmAliases}
                  onChange={(e) => setConfirmAliases(e.target.checked)}
                />
                CONFIRM ALIASES
              </label>
            </div>

            {changeSetMessage && (
              <p className="font-mono text-xs text-success border border-success p-2">{changeSetMessage}</p>
            )}

            {commitError && (
              <p className="font-mono text-xs text-danger border border-danger p-2">{commitError}</p>
            )}

            <div className="border-t border-grey-mid pt-3 flex flex-wrap items-center gap-2">
              <Button onClick={() => void commit()} loading={committing}>
                COMMIT INVOICE
              </Button>
              {canSaveAsChangeSet && (
                <Button
                  variant="ghost"
                  onClick={() => void saveAsChangeSet()}
                  loading={savingChangeSet}
                >
                  SAVE AS CHANGE SET
                </Button>
              )}
              <Button
                variant="ghost"
                onClick={() => {
                  setPreview(null)
                  setCommitError('')
                  setChangeSetMessage('')
                }}
              >
                BACK
              </Button>
              <Button variant="ghost" onClick={handleClose}>
                CANCEL
              </Button>
            </div>
          </>
        )}

        {preview && createLine && supplierId && (
          <InvoiceCreateProductForm
            key={createLine.key}
            venueId={venueId}
            supplierId={supplierId}
            supplierName={supplierName}
            line={{
              description: createLine.description,
              supplierSku: createLine.supplierSku,
              unit: createLine.unit,
              unitPrice: createLine.unitPrice,
              qty: createLine.qty,
            }}
            existingItems={allItems}
            onCancel={() => setCreateLineKey(null)}
            onCreated={handleProductCreated}
          />
        )}
      </div>
    </Modal>
  )
}
