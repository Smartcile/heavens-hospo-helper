'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { PdfCanvasViewer } from '@/components/ui/PdfCanvasViewer'
import { PdfDocumentView } from '@/components/ui/PdfDocumentView'
import {
  CELEBRATION_LIMITS,
  CELEBRATION_OCCASIONS,
  celebrationCardFilename,
  defaultCelebrationMessage,
  type CelebrationOccasion,
  type CelebrationSubjectType,
} from '@/lib/celebration-card'
import { BUILTIN_PRINT_PROFILE_ID } from '@/lib/print-profiles'

export interface CelebrationCardSubject {
  type: CelebrationSubjectType
  id: string
  venueId: string
  name?: string | null
  contactName?: string | null
  email?: string | null
  eventDate?: string | null
  eventType?: string | null
}

interface PrintProfileOption {
  id: string
  name: string
  isDefault: boolean
}

interface VoucherOption {
  id: string
  number: string
  amount: number
  customerName: string | null
  status: string
}

type VoucherMode = 'NONE' | 'EXISTING' | 'ISSUE_NEW'

function releaseBlobUrl(url: string | null | undefined): void {
  if (!url) return
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url)
  }
}

function dateOnly(iso: string): string {
  return String(iso ?? '').slice(0, 10)
}

function localToday(): string {
  const d = new Date()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${month}-${day}`
}

function initialOccasion(eventType: string | null | undefined): {
  occasion: CelebrationOccasion
  customOccasion: string
} {
  const raw = (eventType ?? '').trim()
  const upper = raw.toUpperCase()
  if (upper.includes('WEDDING')) return { occasion: 'WEDDING', customOccasion: '' }
  if (upper.includes('BIRTHDAY')) return { occasion: 'BIRTHDAY', customOccasion: '' }
  if (upper.includes('ANNIVERSARY')) return { occasion: 'ANNIVERSARY', customOccasion: '' }
  if (raw) return { occasion: 'OTHER', customOccasion: raw }
  return { occasion: 'BIRTHDAY', customOccasion: '' }
}

function defaultRecipient(
  type: CelebrationSubjectType | undefined,
  name: string | null | undefined,
  contactName: string | null | undefined,
): string {
  if (type === 'EVENT') return (contactName ?? '').trim() || (name ?? '').trim()
  return (name ?? '').trim()
}

/**
 * Celebration card modal (#538 PR 2): editable occasion/recipient/date/message,
 * optional existing ISSUED/SENT voucher or an explicit ISSUE NEW + ATTACH step
 * (existing issue-next endpoint), saved print-profile geometry, debounced live
 * preview and the in-app `PdfDocumentView` for print/share/download.
 */
export function CelebrationCardModal({
  isOpen,
  onClose,
  subject,
}: {
  isOpen: boolean
  onClose: () => void
  subject: CelebrationCardSubject | null
}) {
  const subjectType = subject?.type
  const subjectId = subject?.id
  const subjectVenueId = subject?.venueId
  const subjectName = subject?.name ?? ''
  const subjectContactName = subject?.contactName ?? ''
  const subjectEmail = subject?.email ?? ''
  const subjectEventDate = subject?.eventDate ?? ''
  const subjectEventType = subject?.eventType ?? ''

  const [occasion, setOccasion] = useState<CelebrationOccasion>('BIRTHDAY')
  const [customOccasion, setCustomOccasion] = useState('')
  const [recipientName, setRecipientName] = useState('')
  const [date, setDate] = useState('')
  const [message, setMessage] = useState('')
  const [profiles, setProfiles] = useState<PrintProfileOption[]>([])
  const [profileId, setProfileId] = useState(BUILTIN_PRINT_PROFILE_ID)
  const [cards, setCards] = useState<VoucherOption[]>([])
  const [voucherMode, setVoucherMode] = useState<VoucherMode>('NONE')
  const [voucherId, setVoucherId] = useState('')
  const [newVoucher, setNewVoucher] = useState({
    amount: '',
    customerName: '',
    customerEmail: '',
    message: '',
  })
  const [issuing, setIssuing] = useState(false)
  const [issueError, setIssueError] = useState('')
  const [optionsLoaded, setOptionsLoaded] = useState(false)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [previewing, setPreviewing] = useState(false)
  const [viewerOpen, setViewerOpen] = useState(false)
  const previewSeq = useRef(0)
  const previewUrlRef = useRef<string | null>(null)

  useEffect(() => {
    previewUrlRef.current = previewUrl
  }, [previewUrl])

  useEffect(
    () => () => {
      previewSeq.current += 1
      releaseBlobUrl(previewUrlRef.current)
    },
    [],
  )

  // Reset the form + load venue profiles and issued/sent vouchers when opened.
  useEffect(() => {
    if (!isOpen || !subjectType || !subjectId || !subjectVenueId) return
    // Invalidate any in-flight preview from a prior open/subject and release
    // the previous blob so a stale response can never land on the new form.
    previewSeq.current += 1
    setPreviewUrl((old) => {
      releaseBlobUrl(old)
      return null
    })
    setPreviewing(false)
    const occ = initialOccasion(subjectEventType)
    const recipient = defaultRecipient(subjectType, subjectName, subjectContactName)
    setOccasion(occ.occasion)
    setCustomOccasion(occ.customOccasion)
    setRecipientName(recipient)
    setDate(subjectEventDate ? dateOnly(subjectEventDate) : localToday())
    setMessage(defaultCelebrationMessage(occ.occasion, recipient))
    setProfiles([])
    setProfileId(BUILTIN_PRINT_PROFILE_ID)
    setCards([])
    setVoucherMode('NONE')
    setVoucherId('')
    setNewVoucher({
      amount: '',
      customerName: recipient,
      customerEmail: subjectEmail,
      message: '',
    })
    setIssuing(false)
    setIssueError('')
    setViewerOpen(false)
    setPreviewError('')
    setOptionsLoaded(false)

    let cancelled = false
    const query = `venueId=${encodeURIComponent(subjectVenueId)}`
    void Promise.all([
      fetch(`/api/admin/print-profiles?${query}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`/api/admin/gift-cards?${query}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]).then(([profileRows, cardRows]) => {
      if (cancelled) return
      if (Array.isArray(profileRows)) {
        const usable = profileRows
          .filter(
            (p): p is { id: string; name: string; isDefault?: boolean } =>
              Boolean(p) && typeof p.id === 'string' && typeof p.name === 'string',
          )
          .map((p) => ({ id: p.id, name: p.name, isDefault: p.isDefault === true }))
        setProfiles(usable)
        const chosen = usable.find((p) => p.isDefault) ?? usable[0]
        setProfileId(chosen?.id ?? BUILTIN_PRINT_PROFILE_ID)
      }
      if (Array.isArray(cardRows)) {
        const usable = cardRows
          .filter(
            (c): c is VoucherOption =>
              Boolean(c) &&
              typeof c.id === 'string' &&
              typeof c.number === 'string' &&
              (c.status === 'ISSUED' || c.status === 'SENT'),
          )
          .map((c) => ({
            id: c.id,
            number: c.number,
            amount: Number(c.amount ?? 0),
            customerName: c.customerName ?? null,
            status: c.status,
          }))
        setCards(usable)
      }
      setOptionsLoaded(true)
    })

    return () => {
      cancelled = true
    }
  }, [
    isOpen,
    subjectType,
    subjectId,
    subjectVenueId,
    subjectName,
    subjectContactName,
    subjectEmail,
    subjectEventDate,
    subjectEventType,
  ])

  // Release the preview blob and close the viewer when the modal closes.
  useEffect(() => {
    if (isOpen) return
    previewSeq.current += 1
    setViewerOpen(false)
    setPreviewing(false)
    setPreviewError('')
    setPreviewUrl((old) => {
      releaseBlobUrl(old)
      return null
    })
  }, [isOpen])

  const requestBody = useMemo(() => {
    if (!subjectType || !subjectId) return null
    return {
      subjectType,
      subjectId,
      occasion,
      customOccasion: occasion === 'OTHER' ? customOccasion : '',
      recipientName,
      date,
      message,
      profileId,
      voucherId: voucherMode === 'EXISTING' ? voucherId : '',
    }
  }, [
    subjectType,
    subjectId,
    occasion,
    customOccasion,
    recipientName,
    date,
    message,
    profileId,
    voucherMode,
    voucherId,
  ])

  // Debounced live preview (stateless POST render; never issues/mutates).
  useEffect(() => {
    if (!isOpen || !subjectVenueId || !requestBody || !optionsLoaded) return
    const seq = ++previewSeq.current
    setPreviewing(true)
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/admin/celebrations/card-pdf?venueId=${encodeURIComponent(subjectVenueId)}&inline=1`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(requestBody),
          },
        )
        if (seq !== previewSeq.current) return
        if (!res.ok) {
          const data = await res.json().catch(() => null)
          setPreviewUrl((old) => {
            releaseBlobUrl(old)
            return null
          })
          setPreviewError(String(data?.error ?? 'PREVIEW UNAVAILABLE'))
          setPreviewing(false)
          return
        }
        const blob = await res.blob()
        if (seq !== previewSeq.current) return
        setPreviewError('')
        setPreviewUrl((old) => {
          releaseBlobUrl(old)
          return URL.createObjectURL(blob)
        })
        setPreviewing(false)
      } catch {
        if (seq === previewSeq.current) {
          setPreviewUrl((old) => {
            releaseBlobUrl(old)
            return null
          })
          setPreviewError('PREVIEW FAILED')
          setPreviewing(false)
        }
      }
    }, 350)
    return () => clearTimeout(timer)
  }, [isOpen, subjectVenueId, requestBody, optionsLoaded])

  function changeOccasion(next: CelebrationOccasion) {
    const previousDefault = defaultCelebrationMessage(occasion, recipientName)
    setOccasion(next)
    if (!message.trim() || message === previousDefault) {
      setMessage(defaultCelebrationMessage(next, recipientName))
    }
    if (next !== 'OTHER') setCustomOccasion('')
  }

  function changeRecipient(next: string) {
    const previousDefault = defaultCelebrationMessage(occasion, recipientName)
    setRecipientName(next)
    if (!message.trim() || message === previousDefault) {
      setMessage(defaultCelebrationMessage(occasion, next))
    }
  }

  function changeVoucherMode(mode: VoucherMode) {
    setVoucherMode(mode)
    setIssueError('')
    if (mode !== 'EXISTING') setVoucherId('')
    if (mode === 'EXISTING' && !voucherId && cards.length > 0) setVoucherId(cards[0].id)
    if (mode === 'ISSUE_NEW') {
      const fallback = recipientName.trim() || defaultRecipient(subjectType, subjectName, subjectContactName)
      setNewVoucher((v) => ({
        ...v,
        customerName: v.customerName || fallback,
        customerEmail: v.customerEmail || subjectEmail,
      }))
    }
  }

  // Explicit user action only: issues the next premade voucher via the existing
  // issue-next flow (existing permissions/venue scope), then attaches it.
  async function issueAndAttach() {
    const amount = parseFloat(newVoucher.amount)
    if (!amount || amount <= 0) {
      setIssueError('AMOUNT IS REQUIRED')
      return
    }
    setIssuing(true)
    setIssueError('')
    try {
      // Pass the subject's venue explicitly so ALL VENUES / cross-venue ADMIN
      // deep links issue into the celebration's venue, never the active cookie.
      const venueQuery = subjectVenueId ? `?venueId=${encodeURIComponent(subjectVenueId)}` : ''
      const res = await fetch(`/api/admin/gift-cards/issue-next${venueQuery}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount,
          customerName:
            newVoucher.customerName.trim() ||
            recipientName.trim() ||
            defaultRecipient(subjectType, subjectName, subjectContactName) ||
            null,
          customerEmail: newVoucher.customerEmail.trim() || null,
          message: newVoucher.message.trim() || null,
          isInternal: false,
        }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setIssueError(String(data?.error ?? 'ISSUE FAILED'))
        return
      }
      const card = data as Partial<VoucherOption> | null
      if (!card || typeof card.id !== 'string') {
        setIssueError('ISSUE FAILED')
        return
      }
      const issued: VoucherOption = {
        id: card.id,
        number: typeof card.number === 'string' ? card.number : '—',
        amount: Number(card.amount ?? amount),
        customerName: card.customerName ?? null,
        status: typeof card.status === 'string' ? card.status : 'ISSUED',
      }
      setCards((prev) => [issued, ...prev])
      setVoucherId(issued.id)
      setVoucherMode('EXISTING')
      setNewVoucher((v) => ({ ...v, amount: '', message: '' }))
    } catch {
      setIssueError('COULD NOT CONNECT')
    } finally {
      setIssuing(false)
    }
  }

  if (!isOpen || !subject) return null

  const fallbackRecipient = defaultRecipient(
    subjectType,
    subjectName,
    subjectContactName,
  )
  const filename = celebrationCardFilename({
    occasion,
    customOccasion,
    recipientName: recipientName.trim() || fallbackRecipient || 'GUEST',
  })

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="CELEBRATION CARD"
      size="xl"
      zClassName="z-[60]"
    >
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="space-y-3">
          <div className="border border-grey-mid p-3 space-y-3">
            <p className="font-mono text-xs uppercase text-grey-light tracking-wider">CARD DETAILS</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="font-mono text-xs uppercase text-grey-light block mb-1">OCCASION</label>
                <select
                  aria-label="Occasion"
                  value={occasion}
                  onChange={(e) => changeOccasion(e.target.value as CelebrationOccasion)}
                  className="field w-full"
                >
                  {CELEBRATION_OCCASIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="font-mono text-xs uppercase text-grey-light block mb-1">DATE</label>
                <Input
                  aria-label="Celebration date"
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </div>
              {occasion === 'OTHER' && (
                <div className="md:col-span-2">
                  <label className="font-mono text-xs uppercase text-grey-light block mb-1">CUSTOM OCCASION</label>
                  <Input
                    aria-label="Custom occasion"
                    value={customOccasion}
                    maxLength={CELEBRATION_LIMITS.customOccasionMax}
                    onChange={(e) => setCustomOccasion(e.target.value)}
                    placeholder="DIWALI / GRADUATION / RETIREMENT"
                  />
                </div>
              )}
              <div className="md:col-span-2">
                <label className="font-mono text-xs uppercase text-grey-light block mb-1">RECIPIENT NAME</label>
                <Input
                  aria-label="Recipient name"
                  value={recipientName}
                  maxLength={CELEBRATION_LIMITS.recipientMax}
                  onChange={(e) => changeRecipient(e.target.value)}
                  placeholder="RECIPIENT NAME"
                />
              </div>
              <div className="md:col-span-2">
                <label className="font-mono text-xs uppercase text-grey-light block mb-1">MESSAGE</label>
                <textarea
                  aria-label="Celebration message"
                  value={message}
                  rows={5}
                  maxLength={CELEBRATION_LIMITS.messageMax}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="YOUR MESSAGE"
                  className="w-full bg-black border border-grey-mid text-white font-sans text-sm px-3 py-2 outline-none focus:border-white placeholder:text-grey-light resize-none"
                />
              </div>
            </div>
          </div>

          <div className="border border-grey-mid p-3 space-y-2">
            <p className="font-mono text-xs uppercase text-grey-light tracking-wider">PRINT LAYOUT</p>
            <select
              aria-label="Print profile"
              value={profileId}
              onChange={(e) => setProfileId(e.target.value)}
              className="field w-full"
            >
              <option value={BUILTIN_PRINT_PROFILE_ID}>BUILT-IN A5 DEFAULT</option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}{p.isDefault ? ' — DEFAULT' : ''}
                </option>
              ))}
            </select>
            <p className="font-mono text-2xs uppercase text-grey-light">
              VOUCHER ON THE DETACHABLE STUB · CELEBRATION CARD IN THE REMAINDER.
            </p>
          </div>

          <div className="border border-grey-mid p-3 space-y-2">
            <p className="font-mono text-xs uppercase text-grey-light tracking-wider">
              ATTACHED GIFT VOUCHER (OPTIONAL)
            </p>
            <select
              aria-label="Voucher option"
              value={voucherMode}
              onChange={(e) => changeVoucherMode(e.target.value as VoucherMode)}
              className="field w-full"
            >
              <option value="NONE">NO VOUCHER</option>
              <option value="EXISTING">EXISTING VOUCHER</option>
              <option value="ISSUE_NEW">ISSUE NEW + ATTACH</option>
            </select>

            {voucherMode === 'EXISTING' && (
              cards.length === 0 ? (
                <p className="font-mono text-xs uppercase text-grey-light">
                  NO ISSUED VOUCHERS AT THIS VENUE — USE ISSUE NEW + ATTACH OR NO VOUCHER.
                </p>
              ) : (
                <select
                  aria-label="Voucher"
                  value={voucherId}
                  onChange={(e) => setVoucherId(e.target.value)}
                  className="field w-full"
                >
                  <option value="">CHOOSE A VOUCHER…</option>
                  {cards.map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.number} · ${Number(c.amount).toFixed(2)}
                      {c.customerName ? ` · ${c.customerName}` : ''}
                    </option>
                  ))}
                </select>
              )
            )}

            {voucherMode === 'ISSUE_NEW' && (
              <div className="space-y-2 border-t border-grey-mid pt-2">
                <p className="font-mono text-xs uppercase text-warning">
                  ISSUING A NEW VOUCHER CREATES AND ISSUES A GIFT CARD AT THIS VENUE. IT ONLY HAPPENS WHEN
                  YOU CLICK ISSUE NEW + ATTACH.
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  <div>
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">AMOUNT ($)</label>
                    <Input
                      aria-label="New voucher amount"
                      type="number"
                      value={newVoucher.amount}
                      onChange={(e) => setNewVoucher({ ...newVoucher, amount: e.target.value })}
                      placeholder="0.00"
                      className="text-right"
                    />
                  </div>
                  <div>
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">CUSTOMER NAME</label>
                    <Input
                      aria-label="New voucher customer name"
                      value={newVoucher.customerName}
                      onChange={(e) => setNewVoucher({ ...newVoucher, customerName: e.target.value })}
                      placeholder="CUSTOMER NAME"
                    />
                  </div>
                  <div>
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">CUSTOMER EMAIL</label>
                    <Input
                      aria-label="New voucher customer email"
                      value={newVoucher.customerEmail}
                      onChange={(e) => setNewVoucher({ ...newVoucher, customerEmail: e.target.value })}
                      placeholder="email@example.com"
                    />
                  </div>
                  <div>
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">VOUCHER MESSAGE</label>
                    <Input
                      aria-label="New voucher message"
                      value={newVoucher.message}
                      onChange={(e) => setNewVoucher({ ...newVoucher, message: e.target.value })}
                      placeholder="Something special just for you..."
                    />
                  </div>
                </div>
                {issueError && <p className="font-mono text-xs text-danger">{issueError}</p>}
                <Button size="sm" onClick={() => void issueAndAttach()} loading={issuing} disabled={issuing}>
                  ISSUE NEW + ATTACH
                </Button>
              </div>
            )}
          </div>
        </div>

        <div className="border border-grey-mid p-3 flex flex-col gap-2 min-h-[360px]">
          <div className="flex items-center justify-between gap-2">
            <p className="font-mono text-xs uppercase text-grey-light tracking-wider">CELEBRATION CARD PREVIEW</p>
            <span className="font-mono text-2xs uppercase text-grey-light/70">
              {previewing ? 'RENDERING…' : voucherMode === 'EXISTING' && voucherId ? 'WITH VOUCHER STUB' : 'CARD ONLY'}
            </span>
          </div>
          {previewError && <p className="font-mono text-xs uppercase text-danger">{previewError}</p>}
          {previewUrl ? (
            <div className="flex-1 min-h-[300px] h-[44vh] border border-grey-mid flex flex-col">
              <PdfCanvasViewer url={previewUrl} title="CELEBRATION CARD PREVIEW" />
            </div>
          ) : (
            <div className="flex-1 min-h-[300px] flex items-center justify-center border border-grey-mid">
              <p className="font-mono text-xs uppercase text-grey-light">
                {previewError ? 'NO PREVIEW' : 'RENDERING PREVIEW…'}
              </p>
            </div>
          )}
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              size="sm"
              onClick={() => setViewerOpen(true)}
              disabled={!previewUrl}
            >
              OPEN / PRINT PDF
            </Button>
            <Button size="sm" variant="ghost" onClick={onClose}>
              CLOSE
            </Button>
          </div>
        </div>
      </div>

      {viewerOpen && previewUrl && (
        <div className="fixed inset-0 z-[70] bg-black" onClick={(e) => e.stopPropagation()}>
          <PdfDocumentView
            url={previewUrl}
            downloadUrl={previewUrl}
            filename={filename}
            title="CELEBRATION CARD"
            onBack={() => setViewerOpen(false)}
          />
        </div>
      )}
    </Modal>
  )
}
