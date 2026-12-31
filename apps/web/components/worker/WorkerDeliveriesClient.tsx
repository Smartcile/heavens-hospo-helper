'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { deliveryLineVerdict, vehicleVerdict, verdictLabel, type Verdict } from '@/lib/food-safety'
import { cn } from '@/lib/utils'
import { useWorkerImmersive } from '@/components/worker/useWorkerImmersive'
import { GuidePopup } from '@/components/GuidePopup'
import { DELIVERY_CAPTURE_MAX_PHOTOS, deliveryCapturePhotoUrl } from '@/lib/delivery-captures'
import {
  describeSupplierTerms,
  type SupplierDeliveryMethod,
  type SupplierOrderingMethod,
} from '@/lib/supplier-terms'
import { WorkerSupplierCards } from '@/components/worker/WorkerSupplierCards'
import type { SupplierGroupRef } from '@/lib/supplier-groups'

interface SupplierOption {
  id: string
  name: string
  deliveryDays?: number[] | null
  orderingDays?: number[] | null
  minimumDeliverySpend?: number | null
  minimumOrderQty?: number | null
  freightCharge?: number | null
  freightFreeThreshold?: number | null
  leadTimeDays?: number | null
  deliveryWindowFrom?: string | null
  deliveryWindowTo?: string | null
  deliveryMethod?: SupplierDeliveryMethod | null
  orderCutoffDay?: number | null
  orderCutoffTime?: string | null
  orderingMethods?: SupplierOrderingMethod[] | null
  orderingUrl?: string | null
  orderingNotes?: string | null
  groups?: SupplierGroupRef[] | null
  contact?: string | null
  email?: string | null
  phone?: string | null
  repName?: string | null
  repRole?: string | null
  repEmail?: string | null
  repPhone?: string | null
  dropOffGuide: { id: string; title: string; status: string } | null
}

interface CatalogItem {
  id: string
  name: string
  storageType: string
  unit: string
}

interface WorkerDeliveryItem {
  id: string
  itemName: string
  storageType: string
  qty: number | null
  unit: string | null
  temp: number | null
  verdict: string
  disposition: string
}

interface WorkerDelivery {
  id: string
  supplierName: string
  deliveredAt: string
  vehicleTemp: number | null
  vehicleVerdict: string
  receivedBy: { id: string; firstName: string; lastName: string } | null
  items: WorkerDeliveryItem[]
}

interface WorkerDeliveryData {
  deliveries: WorkerDelivery[]
  catalog: CatalogItem[]
  suppliers: SupplierOption[]
  canViewSupplierContacts?: boolean
  captures?: WorkerCapture[]
  firstName: string
}

interface WorkerCapture {
  id: string
  capturedAt: string
  supplierName: string | null
  supplier: { id: string; name: string } | null
  staff: { id: string; firstName: string; lastName: string } | null
  note: string | null
  status: string
  photoCount: number
}

interface LineForm {
  inventoryItemId: string
  itemName: string
  storageType: string
  unit: string
  qty: string
  temp: string
  disposition: 'ACCEPTED' | 'REJECTED'
}

const EMPTY_LINE: LineForm = {
  inventoryItemId: '',
  itemName: '',
  storageType: 'AMBIENT',
  unit: '',
  qty: '',
  temp: '',
  disposition: 'ACCEPTED',
}

function fmtTime(d: string) {
  return new Date(d).toLocaleString('en-NZ', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export function WorkerDeliveriesClient() {
  const [data, setData] = useState<WorkerDeliveryData | null>(null)
  const [loading, setLoading] = useState(true)
  const [open, setOpen] = useState(false)
  const [supplierId, setSupplierId] = useState('')
  const [supplierName, setSupplierName] = useState('')
  const [vehicleTemp, setVehicleTemp] = useState('')
  const [invoiceRef, setInvoiceRef] = useState('')
  const [lines, setLines] = useState<LineForm[]>([])
  const [itemSearch, setItemSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [guideId, setGuideId] = useState<string | null>(null)

  // Photo-only quick log (#316) — the camera flow lives beside the full receive
  // form. A capture creates a PENDING goods-in log only; a manager completes it.
  const [captureOpen, setCaptureOpen] = useState(false)
  const [captureFiles, setCaptureFiles] = useState<File[]>([])
  const [capturePreviews, setCapturePreviews] = useState<(string | null)[]>([])
  const [captureSupplierId, setCaptureSupplierId] = useState('')
  const [captureSupplierName, setCaptureSupplierName] = useState('')
  const [captureNote, setCaptureNote] = useState('')
  const [captureSaving, setCaptureSaving] = useState(false)
  const [captureError, setCaptureError] = useState('')
  const [captureSent, setCaptureSent] = useState(false)
  const photoInputRef = useRef<HTMLInputElement | null>(null)

  useWorkerImmersive(open || !!guideId || captureOpen)

  useEffect(() => {
    if (captureFiles.length === 0) {
      setCapturePreviews([])
      return
    }
    const canPreview = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
    if (!canPreview) {
      setCapturePreviews(captureFiles.map(() => null))
      return
    }
    const urls = captureFiles.map((file) => URL.createObjectURL(file))
    setCapturePreviews(urls)
    return () => urls.forEach((url) => URL.revokeObjectURL(url))
  }, [captureFiles])

  const load = useCallback(async () => {
    const r = await fetch('/api/worker/deliveries')
    if (r.ok) setData(await r.json())
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  const addLine = (item: CatalogItem) => {
    setLines((ls) => [...ls, { ...EMPTY_LINE, inventoryItemId: item.id, itemName: item.name, storageType: item.storageType, unit: item.unit }])
    setItemSearch('')
  }

  const updateLine = (idx: number, patch: Partial<LineForm>) => {
    setLines((ls) => ls.map((l, i) => (i === idx ? { ...l, ...patch } : l)))
  }

  const removeLine = (idx: number) => {
    setLines((ls) => ls.filter((_, i) => i !== idx))
  }

  const submit = async () => {
    const cleanLines = lines.filter((l) => l.inventoryItemId)
    if (cleanLines.length === 0) {
      setError('ADD AT LEAST ONE PRODUCT')
      return
    }
    setSaving(true)
    setError('')
    const r = await fetch('/api/worker/deliveries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        supplierId: supplierId || null,
        supplierName: supplierId ? undefined : (supplierName.trim() || null),
        vehicleTemp: vehicleTemp !== '' ? Number(vehicleTemp) : null,
        invoiceRef: invoiceRef.trim() || null,
        items: cleanLines.map((l) => ({
          inventoryItemId: l.inventoryItemId,
          itemName: l.itemName,
          storageType: l.storageType,
          qty: l.qty !== '' ? Number(l.qty) : null,
          unit: l.unit || null,
          temp: l.temp !== '' ? Number(l.temp) : null,
          disposition: l.disposition,
        })),
      }),
    })
    setSaving(false)
    if (!r.ok) {
      const j = await r.json().catch(() => null)
      setError(j?.error ?? 'SAVE FAILED')
      return
    }
    setOpen(false)
    setLines([])
    setSupplierId('')
    setSupplierName('')
    setVehicleTemp('')
    setInvoiceRef('')
    load()
  }

  const openCapture = () => {
    setCaptureOpen(true)
    setCaptureFiles([])
    setCaptureSupplierId('')
    setCaptureSupplierName('')
    setCaptureNote('')
    setCaptureError('')
    setCaptureSent(false)
  }

  const addCapturePhotos = (files: File[]) => {
    setCaptureError('')
    setCaptureFiles((prev) => {
      const images = files.filter((f) => f.type.startsWith('image/'))
      const next = [...prev, ...images]
      if (next.length > DELIVERY_CAPTURE_MAX_PHOTOS) {
        setCaptureError(`UP TO ${DELIVERY_CAPTURE_MAX_PHOTOS} PHOTOS AT A TIME`)
      }
      return next.slice(0, DELIVERY_CAPTURE_MAX_PHOTOS)
    })
  }

  const submitCapture = async () => {
    if (captureFiles.length === 0) {
      setCaptureError('TAKE AT LEAST ONE PHOTO')
      return
    }
    setCaptureSaving(true)
    setCaptureError('')
    const form = new FormData()
    for (const file of captureFiles) form.append('photos', file)
    if (captureSupplierId) form.append('supplierId', captureSupplierId)
    else if (captureSupplierName.trim()) form.append('supplierName', captureSupplierName.trim())
    if (captureNote.trim()) form.append('note', captureNote.trim())
    try {
      const r = await fetch('/api/worker/delivery-captures', { method: 'POST', body: form })
      if (!r.ok) {
        const j = await r.json().catch(() => null)
        setCaptureError(j?.error ?? 'UPLOAD FAILED')
        return
      }
      setCaptureSent(true)
      setCaptureFiles([])
      setCaptureSupplierId('')
      setCaptureSupplierName('')
      setCaptureNote('')
      load()
    } catch {
      setCaptureError('COULD NOT CONNECT — TRY AGAIN')
    } finally {
      setCaptureSaving(false)
    }
  }

  const itemMatches = useMemo(() => {
    const q = itemSearch.trim().toUpperCase()
    if (!q) return []
    return (data?.catalog ?? []).filter((c) => c.name.toUpperCase().includes(q)).slice(0, 6)
  }, [itemSearch, data])

  const liveLineVerdict = (l: LineForm) => deliveryLineVerdict(l.temp !== '' ? Number(l.temp) : null, l.storageType)
  const vehicleVerdictValue = vehicleVerdict(vehicleTemp !== '' ? Number(vehicleTemp) : null, lines.map((l) => l.storageType))
  const selectedSupplier = (data?.suppliers ?? []).find((s) => s.id === supplierId) ?? null
  const selectedSupplierTerms = selectedSupplier ? describeSupplierTerms(selectedSupplier) : []

  return (
    <div className="min-h-screen bg-black">
      <div className="px-4 pt-6 pb-2">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-mono text-xl font-bold uppercase tracking-widest">DELIVERIES</h1>
            <p className="font-mono text-xs text-grey-light mt-0.5">RECEIVE STOCK · CHECK TEMPS</p>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={openCapture}>📷 QUICK LOG</Button>
            <Button size="sm" onClick={() => { setOpen(true); setError(''); setLines([EMPTY_LINE]); setItemSearch('') }}>
              + RECEIVE
            </Button>
          </div>
        </div>
      </div>

      <div className="px-4 py-4 space-y-3">
        {loading && <p className="font-mono text-xs text-grey-light text-center py-8">LOADING…</p>}

        {(data?.captures?.length ?? 0) > 0 && (
          <div className="border border-warning/60">
            <div className="px-3 py-2 border-b border-grey-mid bg-grey-dark/30 flex items-center justify-between">
              <span className="font-mono text-xs uppercase tracking-wider text-warning">
                PENDING CAPTURES ({data?.captures?.length})
              </span>
              <span className="font-mono text-xs text-grey-light">A MANAGER COMPLETES THESE</span>
            </div>
            <div className="divide-y divide-grey-mid">
              {data?.captures?.map((c) => (
                <div key={c.id} className="px-3 py-2 flex items-center gap-2">
                  <div className="flex gap-1 shrink-0">
                    {Array.from({ length: Math.min(c.photoCount, 3) }).map((_, i) => (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        key={i}
                        src={deliveryCapturePhotoUrl(c.id, i, 'worker')}
                        alt={`Capture photo ${i + 1}`}
                        loading="lazy"
                        decoding="async"
                        className="h-10 w-10 border border-grey-mid object-cover"
                      />
                    ))}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="font-mono text-xs text-white uppercase truncate">
                      {c.supplier?.name ?? c.supplierName ?? 'NO SUPPLIER'}
                      {c.photoCount > 3 && <span className="text-grey-light"> +{c.photoCount - 3}</span>}
                    </div>
                    <div className="font-mono text-xs text-grey-light truncate">
                      {c.staff ? `${c.staff.firstName} ${c.staff.lastName} · ` : ''}{fmtTime(c.capturedAt)}
                    </div>
                    {c.note && <div className="font-mono text-xs text-grey-light truncate">{c.note}</div>}
                  </div>
                  <span className="font-mono text-xs text-warning border border-warning/50 px-1.5 py-0.5 shrink-0">
                    PENDING
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {!loading && (data?.suppliers?.length ?? 0) > 0 && (
          <WorkerSupplierCards
            suppliers={data?.suppliers ?? []}
            canViewSupplierContacts={!!data?.canViewSupplierContacts}
          />
        )}

        {!loading && (data?.deliveries.length ?? 0) === 0 && (
          <div className="border border-grey-mid p-8 text-center font-mono text-xs text-grey-light">
            NO DELIVERIES YET — TAP + RECEIVE OR QUICK LOG
          </div>
        )}
        {data?.deliveries.map((d) => {
          const failed = d.items.filter((i) => i.verdict === 'FAIL')
          return (
            <div key={d.id} className="border border-grey-mid">
              <div className="px-3 py-2 bg-grey-dark/30 border-b border-grey-mid flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-mono text-xs text-white uppercase truncate">{d.supplierName}</div>
                  <div className="font-mono text-xs text-grey-light">{fmtTime(d.deliveredAt)}</div>
                </div>
                {failed.length > 0 ? (
                  <span className="font-mono text-xs text-danger border border-danger/50 px-1.5 py-0.5 shrink-0">
                    {failed.length} FAILED
                  </span>
                ) : (
                  <span className="font-mono text-xs text-success shrink-0">ALL PASS</span>
                )}
              </div>
              <div className="divide-y divide-grey-mid">
                {d.items.map((i) => (
                  <div key={i.id} className="px-3 py-2 flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="font-mono text-xs text-white truncate">{i.itemName}</div>
                      <div className="font-mono text-xs text-grey-light">
                        {i.qty != null ? `${i.qty} ${i.unit ?? ''} · ` : ''}{i.temp != null ? `${i.temp}°C` : 'NO TEMP'}
                      </div>
                    </div>
                    <span className={cn('font-mono text-xs border px-1.5 py-0.5 shrink-0', i.verdict === 'PASS' ? 'text-success border-success/50' : i.verdict === 'FAIL' ? 'text-danger border-danger/50' : 'text-grey-light border-grey-mid')}>
                      {verdictLabel(i.verdict as Verdict)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )
        })}
      </div>

      {/* Receive modal */}
      {open && (
        <div className="fixed inset-0 z-50 bg-black flex flex-col">
          <div className="flex items-center justify-between px-4 py-4 border-b border-grey-mid">
            <button onClick={() => setOpen(false)} className="font-mono text-xs uppercase text-grey-light hover:text-white border border-grey-mid px-3 py-2 hover:border-white transition-colors">
              ← BACK
            </button>
            <span className="font-mono text-xs text-grey-light">RECEIVE DELIVERY</span>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
            <Select
              label="SUPPLIER"
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
              options={[{ value: '', label: 'OTHER / UNLISTED' }, ...(data?.suppliers ?? []).map((s) => ({ value: s.id, label: s.name }))]}
            />
            {!supplierId && (
              <Input label="SUPPLIER NAME" value={supplierName} onChange={(e) => setSupplierName(e.target.value)} placeholder="E.G. BIDFOOD" />
            )}
            {selectedSupplier && selectedSupplierTerms.length > 0 && (
              <div className="border border-grey-mid px-3 py-2 space-y-0.5">
                <span className="block font-mono text-xs uppercase tracking-wider text-grey-light">SUPPLIER TERMS</span>
                {selectedSupplierTerms.map((line) => (
                  <span key={line} className="block font-mono text-xs text-white uppercase">{line}</span>
                ))}
              </div>
            )}
            {selectedSupplier?.dropOffGuide?.status === 'PUBLISHED' && (
              <button
                type="button"
                onClick={() => setGuideId(selectedSupplier.dropOffGuide!.id)}
                className="w-full border border-grey-mid px-3 py-3 text-left hover:border-white transition-colors"
              >
                <span className="block font-mono text-xs uppercase tracking-wider text-grey-light">DROP-OFF INSTRUCTIONS</span>
                <span className="block font-mono text-sm text-white truncate">{selectedSupplier.dropOffGuide.title} →</span>
              </button>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Input label="VEHICLE TEMP (°C)" type="number" inputMode="decimal" value={vehicleTemp} onChange={(e) => setVehicleTemp(e.target.value)} />
              <div className="flex flex-col gap-1">
                <span className="font-mono text-xs uppercase text-grey-light tracking-wider">VEHICLE</span>
                <span className={cn('font-mono text-xs border px-2 py-1.5 mt-0.5', vehicleVerdictValue === 'PASS' ? 'text-success border-success/50' : vehicleVerdictValue === 'FAIL' ? 'text-danger border-danger/50' : 'text-grey-light border-grey-mid')}>
                  {verdictLabel(vehicleVerdictValue)}
                </span>
              </div>
            </div>
            <Input label="INVOICE REF" value={invoiceRef} onChange={(e) => setInvoiceRef(e.target.value)} />

            <div>
              <label className="font-mono text-xs uppercase text-grey-light tracking-wider">ADD PRODUCT</label>
              <div className="relative mt-1">
                <Input placeholder="SEARCH PRODUCTS…" value={itemSearch} onChange={(e) => setItemSearch(e.target.value)} />
                {itemSearch.trim() !== '' && (
                  <div className="absolute top-full left-0 right-0 z-10 bg-grey-dark border border-grey-mid max-h-48 overflow-y-auto">
                    {itemMatches.length === 0 && <div className="px-3 py-2 font-mono text-xs text-grey-light">NO MATCHES</div>}
                    {itemMatches.map((c) => (
                      <button key={c.id} onClick={() => addLine(c)} className="w-full text-left px-3 py-2 font-mono text-xs text-white hover:bg-grey-mid flex items-center gap-2">
                        {c.name}
                        <span className="text-grey-light ml-auto">{c.storageType} · {c.unit}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-2">
              {lines.length === 0 && <p className="font-mono text-xs text-grey-light">NO PRODUCTS YET</p>}
              {lines.map((l, idx) => (
                <div key={idx} className="border border-grey-mid p-3 space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-white truncate flex-1">{l.itemName}</span>
                    <span className={cn('font-mono text-xs border px-1.5 py-0.5 shrink-0', liveLineVerdict(l) === 'PASS' ? 'text-success border-success/50' : liveLineVerdict(l) === 'FAIL' ? 'text-danger border-danger/50' : 'text-grey-light border-grey-mid')}>
                      {verdictLabel(liveLineVerdict(l))}
                    </span>
                    <button onClick={() => removeLine(idx)} className="font-mono text-xs text-danger shrink-0">✕</button>
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    <Input type="number" inputMode="decimal" placeholder="QTY" value={l.qty} onChange={(e) => updateLine(idx, { qty: e.target.value })} />
                    <Input type="number" inputMode="decimal" placeholder="TEMP °C" value={l.temp} onChange={(e) => updateLine(idx, { temp: e.target.value })} />
                    <Select
                      value={l.storageType}
                      onChange={(e) => updateLine(idx, { storageType: e.target.value })}
                      options={[
                        { value: 'AMBIENT', label: 'AMBIENT' },
                        { value: 'CHILLED', label: 'CHILLED' },
                        { value: 'FROZEN', label: 'FROZEN' },
                      ]}
                    />
                    <Select
                      value={l.disposition}
                      onChange={(e) => updateLine(idx, { disposition: e.target.value as 'ACCEPTED' | 'REJECTED' })}
                      options={[
                        { value: 'ACCEPTED', label: 'ACCEPT' },
                        { value: 'REJECTED', label: 'REJECT' },
                      ]}
                    />
                  </div>
                </div>
              ))}
            </div>

            {error && <p className="font-mono text-xs text-danger">{error}</p>}
          </div>

          <div className="px-4 pb-8 pt-4 border-t border-grey-mid">
            <button
              onClick={submit}
              disabled={saving}
              className="w-full h-14 bg-success text-black font-mono font-bold text-sm uppercase tracking-widest hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {saving ? 'SAVING_' : 'RECORD DELIVERY'}
            </button>
          </div>
        </div>
      )}

      {/* Photo-only quick log (#316) */}
      {captureOpen && (
        <div className="fixed inset-0 z-50 bg-black flex flex-col">
          <div className="flex items-center justify-between px-4 py-4 border-b border-grey-mid">
            <button onClick={() => setCaptureOpen(false)} className="font-mono text-xs uppercase text-grey-light hover:text-white border border-grey-mid px-3 py-2 hover:border-white transition-colors">
              ← BACK
            </button>
            <span className="font-mono text-xs text-grey-light">QUICK LOG · PHOTO ONLY</span>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
            {captureSent ? (
              <div className="border border-success/60 p-6 text-center space-y-2">
                <div className="font-mono text-sm font-bold uppercase tracking-widest text-success">CAPTURE SENT</div>
                <p className="font-mono text-xs text-grey-light">
                  A MANAGER WILL ENTER THE DELIVERY DETAILS. THE PHOTOS ARE H&S EVIDENCE — NO TEMPERATURE OR VERDICT IS RECORDED YET.
                </p>
              </div>
            ) : (
              <>
                <p className="font-mono text-xs text-grey-light">
                  PHOTOGRAPH THE DOCKET OR PACKING SLIP. ONE OR MORE PAGES — UP TO {DELIVERY_CAPTURE_MAX_PHOTOS}.
                </p>

                <input
                  ref={photoInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  multiple
                  aria-label="DELIVERY PHOTOS"
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? [])
                    e.target.value = ''
                    if (files.length) addCapturePhotos(files)
                  }}
                />
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  className="w-full h-28 border-2 border-dashed border-grey-mid flex flex-col items-center justify-center gap-1 hover:border-white transition-colors"
                >
                  {captureFiles.length > 0 ? (
                    <div className="text-center">
                      <div className="font-mono text-xs text-success uppercase">{captureFiles.length} PHOTO{captureFiles.length > 1 ? 'S' : ''} READY</div>
                      <div className="font-mono text-xs text-grey-light mt-0.5">TAP TO ADD MORE</div>
                    </div>
                  ) : (
                    <>
                      <span className="font-mono text-xl text-grey-light">📷</span>
                      <span className="font-mono text-xs uppercase text-grey-light">TAP TO TAKE PHOTOS</span>
                    </>
                  )}
                </button>

                {captureFiles.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {captureFiles.map((file, i) => (
                      <div key={`${file.name}-${i}`} className="relative h-20 w-20 border border-grey-mid">
                        {capturePreviews[i] && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={capturePreviews[i]!} alt={`Delivery photo ${i + 1}`} className="h-full w-full object-cover" />
                        )}
                        <span className="absolute bottom-0 left-0 bg-black/70 px-1 font-mono text-xs text-white">{i + 1}</span>
                        <button
                          type="button"
                          aria-label={`Remove photo ${i + 1}`}
                          onClick={() => setCaptureFiles((prev) => prev.filter((_, idx) => idx !== i))}
                          className="absolute -top-2 -right-2 h-5 w-5 border border-grey-mid bg-black font-mono text-xs leading-none text-grey-light hover:text-danger"
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <Select
                  label="SUPPLIER (OPTIONAL)"
                  value={captureSupplierId}
                  onChange={(e) => setCaptureSupplierId(e.target.value)}
                  options={[{ value: '', label: 'OTHER / UNLISTED' }, ...(data?.suppliers ?? []).map((s) => ({ value: s.id, label: s.name }))]}
                />
                {!captureSupplierId && (
                  <Input label="SUPPLIER NAME (OPTIONAL)" value={captureSupplierName} onChange={(e) => setCaptureSupplierName(e.target.value)} placeholder="E.G. BIDFOOD" />
                )}
                <div className="space-y-2">
                  <label className="font-mono text-xs uppercase text-grey-light tracking-wider">NOTE (OPTIONAL)</label>
                  <textarea
                    value={captureNote}
                    onChange={(e) => setCaptureNote(e.target.value)}
                    placeholder="E.G. 3 BOXES, ONE CRUSHED..."
                    className="w-full bg-grey-dark border border-grey-mid text-white font-sans text-sm px-3 py-3 outline-none focus:border-white min-h-[90px] resize-none placeholder:text-grey-light"
                  />
                </div>

                {captureError && <p className="font-mono text-xs text-danger">{captureError}</p>}
              </>
            )}
          </div>

          <div className="px-4 pb-8 pt-4 border-t border-grey-mid">
            {captureSent ? (
              <button
                onClick={() => setCaptureOpen(false)}
                className="w-full h-14 bg-white text-black font-mono font-bold text-sm uppercase tracking-widest hover:opacity-90 transition-opacity"
              >
                DONE
              </button>
            ) : (
              <button
                onClick={submitCapture}
                disabled={captureSaving}
                className="w-full h-14 bg-success text-black font-mono font-bold text-sm uppercase tracking-widest hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {captureSaving ? 'UPLOADING_' : 'SEND CAPTURE'}
              </button>
            )}
          </div>
        </div>
      )}

      <GuidePopup guideId={guideId} variant="worker" onClose={() => setGuideId(null)} />
    </div>
  )
}
