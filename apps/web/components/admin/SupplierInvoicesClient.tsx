'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { getActiveVenueId } from '@/lib/active-venue'
import { InvoiceImportModal } from '@/components/admin/InvoiceImportModal'
import { SupplierInvoiceEditModal } from '@/components/admin/SupplierInvoiceEditModal'
import { PriceMovementsPanel } from '@/components/admin/PriceMovementsPanel'
import {
  ReceivedInvoiceTable,
  type ReceivedInvoiceDetail,
  type ReceivedInvoiceUom,
} from '@/components/admin/ReceivedInvoiceTable'
import { isInvoiceLocked } from '@/lib/invoice-status'
import type { InvoiceProductItem } from '@/lib/invoice-product-search'

interface InvoiceRow {
  id: string
  number: string
  invoiceDate: string | null
  status: string
  total: number
  supplier: { id: string; name: string }
  lineCount: number
}

type InvoiceDetail = ReceivedInvoiceDetail & {
  lineCount?: number
}

interface SupplierOption {
  id: string
  name: string
}

type ItemOption = InvoiceProductItem

const STATUS_FILTERS = [
  'ALL',
  'DRAFT',
  'PENDING_MATCH',
  'MATCHED',
  'VARIANCE',
  'APPROVED',
  'PAID',
  'CANCELLED',
]

function statusClass(status: string): string {
  switch (status) {
    case 'MATCHED':
    case 'APPROVED':
    case 'PAID':
      return 'text-success'
    case 'VARIANCE':
      return 'text-danger'
    case 'PENDING_MATCH':
      return 'text-warning'
    default:
      return 'text-grey-light'
  }
}

export function SupplierInvoicesClient({
  role,
  sessionVenueId,
  defaultVenueId,
  canSaveAsChangeSet = false,
}: {
  role: string
  sessionVenueId: string
  defaultVenueId?: string | null
  canSaveAsChangeSet?: boolean
}) {
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  const [invoices, setInvoices] = useState<InvoiceRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('ALL')
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<InvoiceDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([])
  const [items, setItems] = useState<ItemOption[]>([])
  const [uoms, setUoms] = useState<ReceivedInvoiceUom[]>([])
  const [uomsLoaded, setUomsLoaded] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [deleting, setDeleting] = useState(false)

  const loadInvoices = useCallback(async () => {
    if (!venueId) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ venueId })
      if (status !== 'ALL') params.set('status', status)
      const res = await fetch(`/api/admin/supplier-invoices?${params.toString()}`)
      const body = await res.json().catch(() => [])
      if (!res.ok) {
        setInvoices([])
        setError(String((body as { error?: string }).error ?? 'COULD NOT LOAD INVOICES'))
        return
      }
      setInvoices(Array.isArray(body) ? body : [])
    } catch {
      setInvoices([])
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setLoading(false)
    }
  }, [venueId, status])

  const loadOptions = useCallback(async () => {
    if (!venueId) return
    const params = new URLSearchParams({ venueId })
    const [supplierRes, inventoryRes, uomRes] = await Promise.all([
      fetch(`/api/admin/suppliers?${params.toString()}`),
      fetch(`/api/admin/inventory?${params.toString()}`),
      fetch(`/api/admin/uoms?${params.toString()}`),
    ])
    if (supplierRes.ok) {
      const body = await supplierRes.json().catch(() => [])
      if (Array.isArray(body)) setSuppliers(body)
    }
    if (inventoryRes.ok) {
      const body = await inventoryRes.json().catch(() => [])
      if (Array.isArray(body)) {
        setItems(
          body.map(
            (item: {
              id: string
              name: string
              unit?: string | null
              storageType?: string | null
              densityGramsPerMl?: number | null
              weightPerUnitGrams?: number | null
              countingUnit?: InvoiceProductItem['countingUnit']
              orderingUnit?: InvoiceProductItem['orderingUnit']
              category?: { id?: string; name?: string | null; tab?: string | null } | null
              barcodes?: InvoiceProductItem['barcodes']
            }) => ({
              id: item.id,
              name: item.name,
              unit: item.unit ?? null,
              storageType: item.storageType ?? null,
              densityGramsPerMl: item.densityGramsPerMl ?? null,
              weightPerUnitGrams: item.weightPerUnitGrams ?? null,
              countingUnit: item.countingUnit ?? null,
              orderingUnit: item.orderingUnit ?? null,
              category: item.category ?? null,
              barcodes: item.barcodes ?? null,
            }),
          ),
        )
      }
    }
    if (uomRes.ok) {
      const body = await uomRes.json().catch(() => [])
      if (Array.isArray(body)) {
        setUoms(
          body.map(
            (uom: {
              id: string
              name: string
              baseUnit?: string | null
              conversionRatio?: number | null
              kind?: string | null
            }) => ({
              id: uom.id,
              name: uom.name,
              baseUnit: uom.baseUnit ?? '',
              conversionRatio: Number(uom.conversionRatio) || 1,
              kind: uom.kind ?? null,
            }),
          ),
        )
        setUomsLoaded(true)
      }
    } else {
      // Purchasing-only users lack ops.inventory.view: keep read-only unit labels.
      setUomsLoaded(false)
    }
  }, [venueId])

  useEffect(() => {
    void loadInvoices()
  }, [loadInvoices])

  useEffect(() => {
    void loadOptions()
  }, [loadOptions])

  const loadDetail = useCallback(
    async (id: string) => {
      if (!venueId) return
      setDetailLoading(true)
      try {
        const params = new URLSearchParams({ venueId })
        const res = await fetch(`/api/admin/supplier-invoices/${id}?${params.toString()}`)
        const body = await res.json().catch(() => ({}))
        if (res.ok) setDetail(body as InvoiceDetail)
        else setDetail(null)
      } catch {
        setDetail(null)
      } finally {
        setDetailLoading(false)
      }
    },
    [venueId],
  )

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId)
    else setDetail(null)
  }, [selectedId, loadDetail])

  useEffect(() => {
    setEditOpen(false)
    setDeleteOpen(false)
    setDeleteError('')
  }, [selectedId])

  async function deleteInvoice() {
    if (!detail || !venueId) return
    setDeleting(true)
    setDeleteError('')
    try {
      const params = new URLSearchParams({ venueId })
      if (detail.status === 'APPROVED') params.set('confirmApproved', 'true')
      const res = await fetch(
        `/api/admin/supplier-invoices/${detail.id}?${params.toString()}`,
        { method: 'DELETE' },
      )
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setDeleteError(String((body as { error?: string }).error ?? 'COULD NOT DELETE THE INVOICE'))
        return
      }
      setDeleteOpen(false)
      setSelectedId(null)
      setDetail(null)
      void loadInvoices()
    } catch {
      setDeleteError('COULD NOT REACH THE SERVER')
    } finally {
      setDeleting(false)
    }
  }

  const visible = useMemo(() => {
    const needle = search.trim().toUpperCase()
    if (!needle) return invoices
    return invoices.filter((invoice) =>
      `${invoice.number} ${invoice.supplier?.name ?? ''}`.toUpperCase().includes(needle),
    )
  }, [invoices, search])

  if (!venueId) {
    return <p className="font-mono text-xs text-grey-light uppercase">SELECT A VENUE.</p>
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="font-mono text-xl font-bold uppercase tracking-widest text-white">
            SUPPLIER INVOICES
          </h1>
          <p className="font-mono text-2xs uppercase text-grey-light mt-0.5">
            DETERMINISTIC PDF IMPORT — NO CLOUD LLM AT IMPORT TIME.
          </p>
        </div>
        <Button onClick={() => setImportOpen(true)}>+ IMPORT INVOICE</Button>
      </div>

      {error && <p className="font-mono text-xs text-danger border border-danger p-2">{error}</p>}

      <div className="flex flex-wrap items-end gap-3 border border-grey-mid p-3">
        <Input
          aria-label="SEARCH INVOICES"
          placeholder="SEARCH NUMBER / SUPPLIER"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="flex-1 min-w-[14rem]"
        />
        <div className="min-w-[12rem]">
          <Select
            aria-label="FILTER BY STATUS"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            options={STATUS_FILTERS.map((s) => ({ value: s, label: s }))}
          />
        </div>
        <Button size="sm" variant="ghost" onClick={() => void loadInvoices()} loading={loading}>
          ↻ REFRESH
        </Button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5">
          <div className="border border-grey-mid overflow-x-auto">
            <table className="w-full border-collapse font-mono text-xs">
              <thead>
                <tr className="bg-grey-dark/40">
                  {['NUMBER', 'SUPPLIER', 'DATE', 'STATUS', 'TOTAL'].map((h) => (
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
                {visible.map((invoice) => (
                  <tr
                    key={invoice.id}
                    onClick={() => setSelectedId(invoice.id)}
                    className={`border-b border-grey-mid last:border-b-0 cursor-pointer ${
                      selectedId === invoice.id ? 'bg-grey-dark/60' : 'hover:bg-grey-dark/30'
                    }`}
                  >
                    <td className="px-3 py-2 text-white whitespace-nowrap">{invoice.number}</td>
                    <td className="px-3 py-2 text-grey-light">{invoice.supplier?.name ?? '—'}</td>
                    <td className="px-3 py-2 text-grey-light whitespace-nowrap">
                      {invoice.invoiceDate?.slice(0, 10) ?? '—'}
                    </td>
                    <td className={`px-3 py-2 whitespace-nowrap ${statusClass(invoice.status)}`}>
                      {invoice.status}
                    </td>
                    <td className="px-3 py-2 text-white tabular-nums whitespace-nowrap">
                      ${invoice.total.toFixed(2)}
                    </td>
                  </tr>
                ))}
                {!loading && visible.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-3 font-mono text-xs text-grey-light uppercase">
                      NO INVOICES YET.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="lg:col-span-7">
          <div className="border border-grey-mid p-3 space-y-3">
            {!selectedId && (
              <p className="font-mono text-xs text-grey-light uppercase">
                SELECT AN INVOICE TO REVIEW THE MATCH.
              </p>
            )}
            {selectedId && detailLoading && (
              <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
            )}
            {selectedId && detail && !detailLoading && (
              <InvoiceDetailView
                detail={detail}
                items={items}
                uoms={uoms}
                uomsLoaded={uomsLoaded}
                venueId={venueId}
                onEdit={() => setEditOpen(true)}
                onDelete={() => {
                  setDeleteError('')
                  setDeleteOpen(true)
                }}
                onUpdated={() => {
                  void loadDetail(detail.id)
                  void loadInvoices()
                }}
              />
            )}
          </div>
        </div>
      </div>

      <PriceMovementsPanel venueId={venueId} />

      {detail && (
        <SupplierInvoiceEditModal
          isOpen={editOpen}
          onClose={() => setEditOpen(false)}
          detail={detail}
          items={items}
          venueId={venueId}
          onSaved={() => {
            void loadDetail(detail.id)
            void loadInvoices()
          }}
        />
      )}

      {detail && (
        <Modal
          isOpen={deleteOpen}
          onClose={() => setDeleteOpen(false)}
          title="DELETE INVOICE"
          size="sm"
        >
          <div className="space-y-3">
            <p className="font-mono text-xs uppercase text-white">
              DELETE {detail.number} — {detail.supplier?.name} · ${detail.total.toFixed(2)}?
            </p>
            <p className="font-mono text-2xs uppercase text-grey-light">
              THIS IS A SOFT DELETE. THE INVOICE NUMBER STAYS RESERVED AND CANNOT BE REUSED.
              {detail.status === 'APPROVED'
                ? ' THIS INVOICE IS APPROVED — DELETING IT ALSO REMOVES THE APPROVAL.'
                : ''}
            </p>
            {deleteError && (
              <p className="font-mono text-xs text-danger border border-danger p-2" role="alert">
                {deleteError}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="danger" onClick={() => void deleteInvoice()} loading={deleting}>
                DELETE INVOICE
              </Button>
              <Button variant="ghost" onClick={() => setDeleteOpen(false)}>
                CANCEL
              </Button>
            </div>
          </div>
        </Modal>
      )}

      <InvoiceImportModal
        isOpen={importOpen}
        onClose={() => setImportOpen(false)}
        suppliers={suppliers}
        inventoryItems={items}
        role={role}
        venueId={venueId}
        canSaveAsChangeSet={canSaveAsChangeSet}
        onDone={() => {
          void loadInvoices()
          if (selectedId) void loadDetail(selectedId)
        }}
        onItemCreated={(item) =>
          setItems((prev) =>
            prev.some((existing) => existing.id === item.id)
              ? prev
              : [...prev, item].sort((a, b) => a.name.localeCompare(b.name)),
          )
        }
      />
    </div>
  )
}

function InvoiceDetailView({
  detail,
  items,
  uoms,
  uomsLoaded,
  venueId,
  onEdit,
  onDelete,
  onUpdated,
}: {
  detail: InvoiceDetail
  items: ItemOption[]
  uoms: ReceivedInvoiceUom[]
  uomsLoaded: boolean
  venueId: string
  onEdit: () => void
  onDelete: () => void
  onUpdated: () => void
}) {
  const locked = isInvoiceLocked(detail.status)
  const showActions = Boolean(detail.canEdit || detail.canDelete)
  return (
    <div className="space-y-3">
      <div>
        <h2 className="font-mono text-sm uppercase tracking-wider text-white">
          {detail.number}
        </h2>
        <p className="font-mono text-2xs uppercase text-grey-light">
          {detail.supplier?.name} · {detail.invoiceDate?.slice(0, 10) ?? 'NO DATE'} · {detail.currency}
        </p>
        <p className={`font-mono text-xs uppercase mt-1 ${statusClass(detail.status)}`}>
          {detail.status}
        </p>
      </div>

      {showActions && (
        <div className="flex flex-wrap items-center gap-2">
          {detail.canEdit && (
            <Button size="sm" variant="ghost" disabled={locked} onClick={onEdit}>
              EDIT
            </Button>
          )}
          {detail.canDelete && detail.status !== 'PAID' && (
            <Button size="sm" variant="danger" onClick={onDelete}>
              DELETE
            </Button>
          )}
          {locked && (
            <span className="font-mono text-2xs uppercase text-warning">
              LOCKED: {detail.status} — NO EDITS
            </span>
          )}
        </div>
      )}

      <ReceivedInvoiceTable
        detail={detail}
        items={items}
        uoms={uoms}
        uomsLoaded={uomsLoaded}
        venueId={venueId}
        onUpdated={onUpdated}
      />
    </div>
  )
}
