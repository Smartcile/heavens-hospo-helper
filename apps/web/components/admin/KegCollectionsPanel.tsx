'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Panel } from '@/components/ui/Panel'
import { Select } from '@/components/ui/Select'
import { PdfViewerModal, type PdfViewerTarget } from '@/components/ui/PdfViewerModal'
import { inlinePdfUrl } from '@/lib/pdf-actions'
import { buildCollectionRequestEmail } from '@/lib/collection-email'
import {
  canTransitionPickup,
  resolvePartnerContact,
  type CollectionPickupStatus,
} from '@/lib/collection-pickups'
import { formatKegSize, type KegTally } from '@/lib/keg-tally'

export interface KegPanelItem {
  id: string
  name: string
  unit: string
  kegSizeLitres?: number | null
  kegBrand?: string | null
  collectionPartnerId?: string | null
}

interface PanelSupplier {
  id: string
  name: string
}

interface PartnerGuide {
  id: string
  title: string
  status: string
  guideType?: string | null
  shareEnabled?: boolean
  shareUrl?: string | null
}

interface Partner {
  id: string
  name: string
  email: string | null
  phone: string | null
  portalUrl: string | null
  instructions: string | null
  supplierId: string | null
  guideId: string | null
  isActive: boolean
  supplier?: { id: string; name: string; email: string | null; repEmail: string | null } | null
  guide?: PartnerGuide | null
  pickupGuideUrl?: string | null
}

interface PickupLine {
  id: string
  inventoryItemId: string
  qty: number
  note: string | null
  inventoryItem: {
    id: string
    name: string
    unit: string
    kegSizeLitres: number | null
    kegBrand: string | null
    deletedAt: string | null
  }
}

interface Pickup {
  id: string
  partnerId: string
  status: CollectionPickupStatus
  pickupDate: string | null
  reference: string | null
  notes: string | null
  partner: Partner
  lines: PickupLine[]
  createdBy: { id: string; name: string } | null
}

interface GuideOption {
  id: string
  title: string
  status: string
}

interface BookingLine {
  inventoryItemId: string
  qty: string
}

const STATUS_CLASS: Record<string, string> = {
  REQUESTED: 'text-gold border-gold',
  BOOKED: 'text-info border-info',
  COLLECTED: 'text-success border-success',
  CANCELLED: 'text-grey-light border-grey-mid',
}

function emptyPartnerForm() {
  return {
    id: null as string | null,
    name: '',
    email: '',
    phone: '',
    portalUrl: '',
    instructions: '',
    supplierId: '',
    guideId: '',
    isActive: true,
  }
}

function formatPickupDate(value: string | null): string {
  if (!value) return 'NO DATE'
  return value.slice(0, 10)
}

function pickupLineText(line: PickupLine): string {
  const item = line.inventoryItem
  const size = item?.kegSizeLitres != null ? `${formatKegSize(item.kegSizeLitres)} ` : ''
  const name = item?.name ?? 'ITEM'
  const brand = item?.kegBrand
  const brandPrefix =
    brand && !name.toUpperCase().includes(brand.toUpperCase()) ? `${brand} ` : ''
  return `${line.qty} x ${size}${brandPrefix}${name}${item?.deletedAt ? ' (REMOVED)' : ''}`
}

export function KegCollectionsPanel({
  venueId,
  items,
  suppliers = [],
  canViewGuides = true,
}: {
  venueId: string | null
  items: KegPanelItem[]
  suppliers?: PanelSupplier[]
  canViewGuides?: boolean
}) {
  const [tally, setTally] = useState<KegTally | null>(null)
  const [partners, setPartners] = useState<Partner[]>([])
  const [pickups, setPickups] = useState<Pickup[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const [showBook, setShowBook] = useState(false)
  const [formPartnerId, setFormPartnerId] = useState('')
  const [formDate, setFormDate] = useState('')
  const [formReference, setFormReference] = useState('')
  const [formNotes, setFormNotes] = useState('')
  const [formLines, setFormLines] = useState<BookingLine[]>([{ inventoryItemId: '', qty: '1' }])
  const [bookingError, setBookingError] = useState('')
  const [savingBooking, setSavingBooking] = useState(false)

  const [showPartners, setShowPartners] = useState(false)
  const [guideOptions, setGuideOptions] = useState<GuideOption[]>([])
  const [partnerForm, setPartnerForm] = useState(emptyPartnerForm)
  const [partnerError, setPartnerError] = useState('')
  const [savingPartner, setSavingPartner] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const [pdfTarget, setPdfTarget] = useState<PdfViewerTarget | null>(null)

  function openGuidePdf(guide: PartnerGuide) {
    const downloadUrl = `/api/admin/guides/${guide.id}/pdf`
    setPdfTarget({
      url: inlinePdfUrl(downloadUrl),
      downloadUrl,
      filename: `${guide.title}.pdf`,
      title: guide.title,
    })
  }

  const loadAll = useCallback(async () => {
    if (!venueId) {
      setTally(null)
      setPartners([])
      setPickups([])
      return
    }
    setLoading(true)
    try {
      const q = `venueId=${encodeURIComponent(venueId)}`
      const [partnersRes, pickupsRes, tallyRes] = await Promise.all([
        fetch(`/api/admin/collection-partners?${q}`),
        fetch(`/api/admin/collection-pickups?${q}`),
        fetch(`/api/admin/keg-tally?${q}`),
      ])
      if (partnersRes.ok) {
        const data = await partnersRes.json().catch(() => [])
        setPartners(Array.isArray(data) ? (data as Partner[]) : [])
      }
      if (pickupsRes.ok) {
        const data = await pickupsRes.json().catch(() => [])
        setPickups(Array.isArray(data) ? (data as Pickup[]) : [])
      }
      if (tallyRes.ok) {
        const data = await tallyRes.json().catch(() => null)
        setTally(data && Array.isArray(data.sizes) ? (data as KegTally) : { sizes: [], grandTotal: 0 })
      }
    } finally {
      setLoading(false)
    }
  }, [venueId])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  const activePartners = useMemo(() => partners.filter((partner) => partner.isActive), [partners])

  const sortedItems = useMemo(() => {
    return [...items].sort((a, b) => {
      const kegA = a.kegSizeLitres != null ? 1 : 0
      const kegB = b.kegSizeLitres != null ? 1 : 0
      if (kegA !== kegB) return kegB - kegA
      return a.name.localeCompare(b.name)
    })
  }, [items])

  const selectedPartner = useMemo(
    () => partners.find((partner) => partner.id === formPartnerId) ?? null,
    [partners, formPartnerId],
  )

  const emailPreview = useMemo(() => {
    const lines = formLines
      .filter(
        (line) =>
          line.inventoryItemId && Number.isInteger(Number(line.qty)) && Number(line.qty) > 0,
      )
      .map((line) => {
        const item = items.find((row) => row.id === line.inventoryItemId)
        return {
          qty: Number(line.qty),
          name: item?.name ?? null,
          kegSizeLitres: item?.kegSizeLitres ?? null,
          kegBrand: item?.kegBrand ?? null,
        }
      })
    return buildCollectionRequestEmail({
      partner: selectedPartner,
      lines,
      pickupDate: formDate || null,
      reference: formReference,
      notes: formNotes,
      pickupGuideUrl: selectedPartner?.pickupGuideUrl ?? null,
    })
  }, [formLines, formDate, formReference, formNotes, items, selectedPartner])

  async function runAction(pickup: Pickup, action: 'BOOK' | 'COLLECT' | 'CANCEL') {
    setError('')
    const res = await fetch(`/api/admin/collection-pickups/${pickup.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, venueId }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => null)
      setError(data?.error ?? 'COULD NOT UPDATE THE PICKUP')
      return
    }
    await loadAll()
  }

  function openBook() {
    setFormPartnerId(activePartners[0]?.id ?? '')
    setFormDate('')
    setFormReference('')
    setFormNotes('')
    setFormLines([{ inventoryItemId: '', qty: '1' }])
    setBookingError('')
    setShowBook(true)
  }

  async function saveBooking() {
    setBookingError('')
    if (!venueId) {
      setBookingError('SELECT A VENUE IN THE LEFT PANEL')
      return
    }
    if (!formPartnerId) {
      setBookingError('SELECT A COLLECTION PARTNER')
      return
    }
    const lines = formLines
      .filter((line) => line.inventoryItemId)
      .map((line) => ({ inventoryItemId: line.inventoryItemId, qty: Number(line.qty) }))
      .filter((line) => Number.isInteger(line.qty) && line.qty >= 1)
    if (lines.length === 0) {
      setBookingError('ADD AT LEAST ONE ITEM')
      return
    }
    setSavingBooking(true)
    const res = await fetch('/api/admin/collection-pickups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId,
        partnerId: formPartnerId,
        pickupDate: formDate || null,
        reference: formReference.trim() || null,
        notes: formNotes.trim() || null,
        lines,
      }),
    })
    setSavingBooking(false)
    if (!res.ok) {
      const data = await res.json().catch(() => null)
      setBookingError(data?.error ?? 'COULD NOT BOOK THE PICKUP')
      return
    }
    setShowBook(false)
    await loadAll()
  }

  async function openPartners() {
    setPartnerError('')
    setPartnerForm(emptyPartnerForm())
    setShowPartners(true)
    if (venueId) {
      const res = await fetch(
        `/api/admin/suppliers/dropoff-guide-options?venueId=${encodeURIComponent(venueId)}`,
      )
      if (res.ok) {
        const data = await res.json().catch(() => [])
        setGuideOptions(Array.isArray(data) ? (data as GuideOption[]) : [])
      }
    }
  }

  function editPartner(partner: Partner) {
    setPartnerError('')
    setPartnerForm({
      id: partner.id,
      name: partner.name,
      email: partner.email ?? '',
      phone: partner.phone ?? '',
      portalUrl: partner.portalUrl ?? '',
      instructions: partner.instructions ?? '',
      supplierId: partner.supplierId ?? '',
      guideId: partner.guideId ?? '',
      isActive: partner.isActive,
    })
  }

  async function savePartner() {
    setPartnerError('')
    if (!venueId) {
      setPartnerError('SELECT A VENUE IN THE LEFT PANEL')
      return
    }
    if (!partnerForm.name.trim()) {
      setPartnerError('NAME IS REQUIRED')
      return
    }
    setSavingPartner(true)
    const body = {
      venueId,
      name: partnerForm.name.trim(),
      email: partnerForm.email.trim() || null,
      phone: partnerForm.phone.trim() || null,
      portalUrl: partnerForm.portalUrl.trim() || null,
      instructions: partnerForm.instructions.trim() || null,
      supplierId: partnerForm.supplierId || null,
      guideId: partnerForm.guideId || null,
      isActive: partnerForm.isActive,
    }
    const res = await fetch(
      partnerForm.id
        ? `/api/admin/collection-partners/${partnerForm.id}`
        : '/api/admin/collection-partners',
      {
        method: partnerForm.id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    )
    setSavingPartner(false)
    if (!res.ok) {
      const data = await res.json().catch(() => null)
      setPartnerError(data?.error ?? 'COULD NOT SAVE THE PARTNER')
      return
    }
    setPartnerForm(emptyPartnerForm())
    await loadAll()
  }

  async function deletePartner(id: string) {
    setPartnerError('')
    const res = await fetch(
      `/api/admin/collection-partners/${id}?venueId=${encodeURIComponent(venueId ?? '')}`,
      { method: 'DELETE' },
    )
    if (!res.ok) {
      const data = await res.json().catch(() => null)
      setPartnerError(data?.error ?? 'COULD NOT DELETE THE PARTNER')
      return
    }
    if (partnerForm.id === id) setPartnerForm(emptyPartnerForm())
    await loadAll()
  }

  async function copyText(text: string, key: string) {
    try {
      await navigator.clipboard?.writeText(text)
      setCopied(key)
    } catch {
      // Clipboard unavailable — the preview remains selectable.
    }
  }

  if (!venueId) {
    return (
      <Panel variant="outline" padding="lg">
        <p className="font-mono text-xs text-grey-light">SELECT A VENUE IN THE LEFT PANEL</p>
      </Panel>
    )
  }

  return (
    <div className="space-y-4">
      {error && <p className="font-mono text-xs text-danger">{error}</p>}

      <Panel variant="outline" padding="lg" className="space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="font-mono text-xs font-bold text-white uppercase tracking-widest">KEG TALLY</h2>
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={openBook}>+ BOOK PICKUP</Button>
            <Button size="sm" variant="ghost" onClick={openPartners}>MANAGE PARTNERS</Button>
          </div>
        </div>
        {loading && !tally && <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>}
        {tally && tally.sizes.length === 0 && (
          <p className="font-mono text-xs text-grey-light">
            NO KEGS TAGGED YET — SET A KEG SIZE ON A STOCK ITEM TO COUNT IT HERE.
          </p>
        )}
        {tally && tally.sizes.length > 0 && (
          <>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {tally.sizes.map((group) => (
                <Panel key={group.litres} variant="outline" padding="md" className="space-y-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-mono text-sm font-bold text-white uppercase">
                      {group.label} — {group.totalQty} KEGS
                    </span>
                  </div>
                  <div className="space-y-1">
                    {group.items.map((entry) => (
                      <div key={entry.id} className="font-mono text-xs text-grey-light">
                        <span className="text-white">
                          {entry.brand ?? 'NO BRAND'}
                          {entry.partnerName ? ` · ${entry.partnerName}` : ''}
                        </span>
                        <span className="block truncate text-grey-light">
                          {entry.name} — {entry.qty} {entry.unit}
                        </span>
                      </div>
                    ))}
                  </div>
                </Panel>
              ))}
            </div>
            <p className="font-mono text-xs uppercase text-gold">
              GRAND TOTAL — {tally.grandTotal} KEGS
            </p>
          </>
        )}
      </Panel>

      <Panel variant="outline" padding="lg" className="space-y-3">
        <h2 className="font-mono text-xs font-bold text-white uppercase tracking-widest">PICKUPS</h2>
        {pickups.length === 0 && (
          <p className="font-mono text-xs text-grey-light">NO PICKUPS BOOKED YET.</p>
        )}
        <div className="space-y-3">
          {pickups.map((pickup) => {
            const contact = resolvePartnerContact(pickup.partner, pickup.partner.supplier)
            return (
              <Panel key={pickup.id} variant="outline" padding="md" className="space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-xs font-bold text-white uppercase">
                      {pickup.partner?.name ?? 'PARTNER REMOVED'}
                    </span>
                    <span
                      className={`font-mono text-xs uppercase border px-1.5 py-0.5 ${
                        STATUS_CLASS[pickup.status] ?? 'text-grey-light border-grey-mid'
                      }`}
                    >
                      {pickup.status}
                    </span>
                    <span className="font-mono text-xs text-grey-light">
                      {formatPickupDate(pickup.pickupDate)}
                    </span>
                    {pickup.reference && (
                      <span className="font-mono text-xs text-grey-light">REF: {pickup.reference}</span>
                    )}
                    {pickup.createdBy && (
                      <span className="font-mono text-xs text-grey-light">
                        BY {pickup.createdBy.name}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {canTransitionPickup(pickup.status, 'BOOKED') && (
                      <Button size="sm" variant="ghost" onClick={() => runAction(pickup, 'BOOK')}>
                        BOOK
                      </Button>
                    )}
                    {canTransitionPickup(pickup.status, 'COLLECTED') && (
                      <Button size="sm" variant="ghost" onClick={() => runAction(pickup, 'COLLECT')}>
                        COLLECT
                      </Button>
                    )}
                    {canTransitionPickup(pickup.status, 'CANCELLED') && (
                      <Button size="sm" variant="ghost" onClick={() => runAction(pickup, 'CANCEL')}>
                        CANCEL
                      </Button>
                    )}
                  </div>
                </div>
                <div className="space-y-1">
                  {pickup.lines.map((line) => (
                    <div key={line.id} className="font-mono text-xs text-white">
                      {pickupLineText(line)}
                    </div>
                  ))}
                </div>
                {pickup.notes && <p className="font-mono text-xs text-grey-light">{pickup.notes}</p>}
                <div className="font-mono text-xs text-grey-light space-y-1">
                  <div>
                    CONTACT: {contact.email ?? 'NO EMAIL ON FILE'}
                    {pickup.partner?.phone ? ` · ${pickup.partner.phone}` : ''}
                  </div>
                  {contact.portalUrl && (
                    <a
                      href={contact.portalUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-gold underline break-all"
                    >
                      {contact.portalUrl}
                    </a>
                  )}
                  {pickup.partner?.instructions && (
                    <p className="text-grey-light whitespace-pre-wrap">{pickup.partner.instructions}</p>
                  )}
                </div>
              </Panel>
            )
          })}
        </div>
      </Panel>

      <Modal isOpen={showBook} onClose={() => setShowBook(false)} title="BOOK PICKUP" size="xl">
        <div className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <Select
              aria-label="COLLECTION PARTNER"
              label="COLLECTION PARTNER"
              value={formPartnerId}
              onChange={(e) => setFormPartnerId(e.target.value)}
              options={activePartners.map((partner) => ({ value: partner.id, label: partner.name }))}
              placeholder="—"
            />
            <Input
              aria-label="PICKUP DATE"
              label="PICKUP DATE"
              type="date"
              value={formDate}
              onChange={(e) => setFormDate(e.target.value)}
            />
            <Input
              aria-label="REFERENCE"
              label="REFERENCE"
              value={formReference}
              onChange={(e) => setFormReference(e.target.value)}
              placeholder="PO / BOOKING REF"
            />
          </div>
          <textarea
            aria-label="NOTES"
            value={formNotes}
            onChange={(e) => setFormNotes(e.target.value)}
            rows={2}
            placeholder="NOTES (OPTIONAL)"
            className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white placeholder:text-grey-light"
          />
          {selectedPartner && (
            <div className="font-mono text-xs text-grey-light space-y-1">
              <div>
                ROUTE:{' '}
                {resolvePartnerContact(selectedPartner, selectedPartner.supplier).email ?? 'NO EMAIL ON FILE'}
                {resolvePartnerContact(selectedPartner, selectedPartner.supplier).portalUrl
                  ? ` · ${resolvePartnerContact(selectedPartner, selectedPartner.supplier).portalUrl}`
                  : ''}
              </div>
              {selectedPartner.instructions && (
                <p className="whitespace-pre-wrap">{selectedPartner.instructions}</p>
              )}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs uppercase text-grey-light tracking-wider">ITEMS</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setFormLines((prev) => [...prev, { inventoryItemId: '', qty: '1' }])}
              >
                + ADD ITEM
              </Button>
            </div>
            {formLines.map((line, index) => (
              <div key={index} className="flex items-end gap-2">
                <div className="flex-1">
                  <Select
                    aria-label={`PICKUP ITEM ${index + 1}`}
                    value={line.inventoryItemId}
                    onChange={(e) =>
                      setFormLines((prev) =>
                        prev.map((row, i) =>
                          i === index ? { ...row, inventoryItemId: e.target.value } : row,
                        ),
                      )
                    }
                    options={sortedItems.map((item) => ({
                      value: item.id,
                      label: `${item.name}${
                        item.kegSizeLitres != null ? ` (${formatKegSize(item.kegSizeLitres)})` : ''
                      }`,
                    }))}
                    placeholder="— ITEM —"
                  />
                </div>
                <div className="w-24">
                  <Input
                    aria-label={`PICKUP QTY ${index + 1}`}
                    type="number"
                    min="1"
                    step="1"
                    value={line.qty}
                    onChange={(e) =>
                      setFormLines((prev) =>
                        prev.map((row, i) => (i === index ? { ...row, qty: e.target.value } : row)),
                      )
                    }
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setFormLines((prev) => prev.filter((_, i) => i !== index))}
                  className="font-mono text-xs uppercase text-grey-light hover:text-danger px-2 py-1.5"
                  aria-label={`REMOVE ITEM ${index + 1}`}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>

          <Panel variant="outline" padding="md" className="space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="font-mono text-xs uppercase text-grey-light tracking-wider">
                EMAIL TEMPLATE PREVIEW
              </span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onClick={() => copyText(emailPreview.subject, 'subject')}>
                  COPY SUBJECT
                </Button>
                <Button size="sm" variant="ghost" onClick={() => copyText(emailPreview.body, 'body')}>
                  COPY BODY
                </Button>
                {emailPreview.mailto ? (
                  <a
                    href={emailPreview.mailto}
                    className="font-mono text-xs uppercase border border-grey-mid px-2 py-1 text-gold hover:border-white hover:text-white"
                  >
                    OPEN IN MAIL
                  </a>
                ) : (
                  <Button size="sm" variant="ghost" disabled>
                    OPEN IN MAIL
                  </Button>
                )}
              </div>
            </div>
            <p className="font-mono text-xs text-grey-light">
              TO: {emailPreview.to ?? 'NO EMAIL ON PARTNER'}
            </p>
            <p className="font-mono text-xs text-white">SUBJECT: {emailPreview.subject}</p>
            <textarea
              aria-label="EMAIL BODY"
              readOnly
              value={emailPreview.body}
              rows={10}
              onFocus={(e) => e.target.select()}
              className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white resize-y"
            />
            {copied && (
              <p className="font-mono text-xs text-success">
                COPIED EMAIL {copied === 'subject' ? 'SUBJECT' : 'BODY'}
              </p>
            )}
          </Panel>

          {bookingError && <p className="font-mono text-xs text-danger">{bookingError}</p>}
          <div className="flex items-center gap-2">
            <Button onClick={saveBooking} disabled={savingBooking}>SAVE PICKUP</Button>
            <Button variant="ghost" onClick={() => setShowBook(false)}>CANCEL</Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showPartners}
        onClose={() => setShowPartners(false)}
        title="COLLECTION PARTNERS"
        size="xl"
      >
        <div className="space-y-3">
          <div className="space-y-2">
            {partners.length === 0 && (
              <p className="font-mono text-xs text-grey-light">NO COLLECTION PARTNERS YET.</p>
            )}
            {partners.map((partner) => (
              <Panel key={partner.id} variant="outline" padding="sm" className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-mono text-xs text-white">
                    <span className="font-bold uppercase">{partner.name}</span>
                    {!partner.isActive && (
                      <span className="ml-1 text-grey-light border border-grey-mid px-1">[INACTIVE]</span>
                    )}
                    {partner.guide && (
                      <span className="block text-grey-light">
                        GUIDE: {partner.guide.title} ({partner.guide.status})
                        {canViewGuides && (
                          <>
                            {' '}
                            <button
                              type="button"
                              onClick={() => openGuidePdf(partner.guide as PartnerGuide)}
                              className="text-gold underline"
                            >
                              PDF
                            </button>{' '}
                            <a href="/admin/training?tab=playbook" className="text-gold underline">
                              OPEN GUIDE
                            </a>
                          </>
                        )}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="ghost" onClick={() => editPartner(partner)}>EDIT</Button>
                    <Button size="sm" variant="ghost" onClick={() => deletePartner(partner.id)}>DLT</Button>
                  </div>
                </div>
                <div className="font-mono text-xs text-grey-light">
                  {partner.email ?? 'NO EMAIL'} · {partner.phone ?? 'NO PHONE'}
                  {partner.portalUrl ? ` · ${partner.portalUrl}` : ''}
                </div>
                {partner.instructions && (
                  <p className="font-mono text-xs text-grey-light whitespace-pre-wrap">
                    {partner.instructions}
                  </p>
                )}
              </Panel>
            ))}
          </div>

          <Panel variant="outline" padding="md" className="space-y-2">
            <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
              {partnerForm.id ? 'EDIT PARTNER' : 'NEW PARTNER'}
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <Input
                aria-label="PARTNER NAME"
                label="NAME"
                value={partnerForm.name}
                onChange={(e) =>
                  setPartnerForm((prev) => ({ ...prev, name: e.target.value.toUpperCase() }))
                }
              />
              <Input
                aria-label="PARTNER EMAIL"
                label="EMAIL"
                value={partnerForm.email}
                onChange={(e) => setPartnerForm((prev) => ({ ...prev, email: e.target.value }))}
              />
              <Input
                aria-label="PARTNER PHONE"
                label="PHONE"
                value={partnerForm.phone}
                onChange={(e) => setPartnerForm((prev) => ({ ...prev, phone: e.target.value }))}
              />
              <Input
                aria-label="PORTAL URL"
                label="PORTAL URL"
                value={partnerForm.portalUrl}
                onChange={(e) => setPartnerForm((prev) => ({ ...prev, portalUrl: e.target.value }))}
                placeholder="https://..."
              />
              <Select
                aria-label="LINKED SUPPLIER"
                label="LINKED SUPPLIER"
                value={partnerForm.supplierId}
                onChange={(e) => setPartnerForm((prev) => ({ ...prev, supplierId: e.target.value }))}
                options={suppliers.map((supplier) => ({ value: supplier.id, label: supplier.name }))}
                placeholder="— NONE —"
              />
              <Select
                aria-label="PARTNER GUIDE"
                label="GUIDE"
                value={partnerForm.guideId}
                onChange={(e) => setPartnerForm((prev) => ({ ...prev, guideId: e.target.value }))}
                options={guideOptions.map((guide) => ({
                  value: guide.id,
                  label: `${guide.title} (${guide.status})`,
                }))}
                placeholder="— NONE —"
              />
            </div>
            <textarea
              aria-label="PARTNER INSTRUCTIONS"
              value={partnerForm.instructions}
              onChange={(e) => setPartnerForm((prev) => ({ ...prev, instructions: e.target.value }))}
              rows={3}
              placeholder="COLLECTION INSTRUCTIONS / CONTACT ROUTE"
              className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white placeholder:text-grey-light"
            />
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={partnerForm.isActive}
                onChange={(e) => setPartnerForm((prev) => ({ ...prev, isActive: e.target.checked }))}
                className="accent-white"
              />
              <span className="font-mono text-xs uppercase text-grey-light">ACTIVE</span>
            </label>
            {partnerError && <p className="font-mono text-xs text-danger">{partnerError}</p>}
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={savePartner} disabled={savingPartner}>SAVE PARTNER</Button>
              <Button size="sm" variant="ghost" onClick={() => setPartnerForm(emptyPartnerForm())}>
                CLEAR
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setShowPartners(false)}>
                CLOSE
              </Button>
            </div>
          </Panel>
        </div>
      </Modal>

      {pdfTarget && <PdfViewerModal target={pdfTarget} onClose={() => setPdfTarget(null)} />}
    </div>
  )
}
