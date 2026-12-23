'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Panel } from '@/components/ui/Panel'
import { GiftCardModal } from '@/components/admin/GiftCardModal'
import { IssueGiftCardModal } from '@/components/admin/IssueGiftCardModal'
import { GiftCardPosLinkPanel } from '@/components/admin/GiftCardPosLinkPanel'
import { GiftCardPosReconcilePanel } from '@/components/admin/GiftCardPosReconcilePanel'
import { GiftCardPosMissingPanel } from '@/components/admin/GiftCardPosMissingPanel'
import { GiftCardPosSyncPanel } from '@/components/admin/GiftCardPosSyncPanel'
import { GiftCardGuidesPanel } from '@/components/admin/GiftCardGuidesPanel'
import { GiftCardWooSettingsPanel } from '@/components/admin/GiftCardWooSettingsPanel'
import { GiftCardWooPurchasesPanel } from '@/components/admin/GiftCardWooPurchasesPanel'
import { PrintProfilesPanel } from '@/components/admin/PrintProfilesPanel'
import { PdfDocumentView } from '@/components/ui/PdfDocumentView'
import { giftCardCreateYears } from '@/lib/gift-card-numbers'
import { remainingBalance } from '@/lib/gift-card-redemption'
import type {
  GiftCardWooCardState,
  GiftCardWooPurchaseSummary,
} from '@/lib/gift-card-woo-purchases'

interface GiftCard {
  id: string
  number: string
  amount: number
  redeemedAmount?: number | null
  customerName: string | null
  customerEmail: string | null
  message: string | null
  status: string
  isInternal: boolean
  wooOrderId: string | null
  wooOrderNumber: string | null
  issuedAt: string | null
  sentAt: string | null
  expiresAt: string | null
  pdfPath: string | null
  notes: string | null
  swiftPosReconciledAt?: string | null
  swiftPosReconciledSource?: string | null
  createdAt: string
  // WooCommerce purchase link + derived SwiftPOS credit state (#609).
  wooPurchase?: GiftCardWooPurchaseSummary | null
  wooCreditState?: GiftCardWooCardState | null
}

interface GiftCardMapping {
  pdfField: string
  dataKey: string
  format?: string
}

interface GiftCardTemplate {
  id: string
  name: string
  filePath: string | null
  fieldMapping: GiftCardMapping[]
  isActive: boolean
  fields: { name: string; type: string }[]
}

const DATA_KEY_OPTIONS = [
  { key: 'number', label: 'VOUCHER NUMBER' },
  { key: 'amount', label: 'VALUE / AMOUNT' },
  { key: 'customerName', label: 'CUSTOMER NAME' },
  { key: 'issueDate', label: 'DATE OF ISSUE' },
  { key: 'message', label: 'MESSAGE' },
]

const SETTINGS_HREF = '/admin/settings?tab=swiftpos'

type GiftCardPopup = 'guides' | 'link' | 'reconcile' | 'woo' | 'purchases'

const AMOUNT_FORMAT_OPTIONS = [
  { value: '2dp', label: '$50.00' },
  { value: '0dp', label: '$50' },
]

const STATUS_COLORS: Record<string, string> = {
  DRAFT: 'text-grey-light',
  ISSUED: 'text-info',
  SENT: 'text-warning',
  REDEEMED: 'text-success',
  VOIDED: 'text-danger',
  EXPIRED: 'text-danger',
}

export function GiftCardsClient({ defaultYear, venueId }: { defaultYear?: string; venueId: string }) {
  const fallbackYear = new Date().getFullYear()
  const currentVenueYear = parseInt(defaultYear ?? String(fallbackYear), 10) || fallbackYear
  const createYears = giftCardCreateYears(currentVenueYear)

  const [cards, setCards] = useState<GiftCard[]>([])
  const [templates, setTemplates] = useState<GiftCardTemplate[]>([])
  const [loading, setLoading] = useState(true)
  const [openCardId, setOpenCardId] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [anchorId, setAnchorId] = useState<string | null>(null)
  const [createMode, setCreateMode] = useState<'single' | 'bulk' | null>(null)

  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  // Default to the CURRENT year (computed server-side in the active venue's
  // timezone) so a refresh always shows this year's cards; ALL is one click away.
  const [yearFilter, setYearFilter] = useState(defaultYear ?? String(fallbackYear))
  // The next premade card (server-authoritative — independent of the list
  // filters above). `nextNumber` previews the current-year number that will be
  // premade when no eligible draft remains (e.g. 20260201 when the 2026 series
  // is exhausted and only 2027 drafts exist).
  const [nextDraft, setNextDraft] = useState<{ id: string; number: string } | null>(null)
  const [nextNumber, setNextNumber] = useState<string | null>(null)

  const [issueOpen, setIssueOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [openPopup, setOpenPopup] = useState<GiftCardPopup | null>(null)

  const [saving, setSaving] = useState(false)

  const [bulkCount, setBulkCount] = useState('10')
  const [createYear, setCreateYear] = useState(String(currentVenueYear))

  const [templateFile, setTemplateFile] = useState<File | null>(null)
  const [templateName, setTemplateName] = useState('')
  const [templateError, setTemplateError] = useState('')
  const [uploading, setUploading] = useState(false)
  const [mappingTemplate, setMappingTemplate] = useState<GiftCardTemplate | null>(null)
  const [mappingError, setMappingError] = useState('')
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewError, setPreviewError] = useState('')
  const previewSeq = useRef(0)
  const cardsSeq = useRef(0)
  // In-app template preview (the row's PREVIEW button) — never a browser tab.
  const [templatePreview, setTemplatePreview] = useState<GiftCardTemplate | null>(null)
  const [bulkError, setBulkError] = useState('')
  const [bulkNotice, setBulkNotice] = useState('')

  // Debounce the search so typing does not fire one request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 250)
    return () => clearTimeout(timer)
  }, [search])

  const loadCards = useCallback(async () => {
    const seq = ++cardsSeq.current
    setLoading(true)
    const params = new URLSearchParams({ venueId })
    if (statusFilter) params.set('status', statusFilter)
    if (debouncedSearch) params.set('search', debouncedSearch)
    if (yearFilter) params.set('year', yearFilter)
    try {
      const res = await fetch(`/api/admin/gift-cards?${params}`)
      if (seq !== cardsSeq.current) return
      if (res.ok) {
        const data = await res.json()
        if (seq !== cardsSeq.current) return
        const rows: GiftCard[] = Array.isArray(data) ? data : []
        setCards(rows)
        // The list changed (filter/search/reload): old shift-click anchors are
        // stale and any selected card no longer visible is dropped.
        setAnchorId(null)
        setSelectedIds((prev) => {
          if (prev.size === 0) return prev
          const visible = new Set(rows.map((c) => c.id))
          const next = new Set([...prev].filter((id) => visible.has(id)))
          return next.size === prev.size ? prev : next
        })
      }
    } catch {
      // Keep the last good list on a transient failure.
    } finally {
      if (seq === cardsSeq.current) setLoading(false)
    }
  }, [debouncedSearch, statusFilter, yearFilter, venueId])

  const loadMeta = useCallback(async () => {
    const venueParam = `?venueId=${encodeURIComponent(venueId)}`
    const [templatesRes, nextRes] = await Promise.all([
      fetch(`/api/admin/gift-card-templates${venueParam}`),
      fetch(`/api/admin/gift-cards/next-number${venueParam}`),
    ])
    if (templatesRes.ok) {
      const rows = await templatesRes.json().catch(() => null)
      if (Array.isArray(rows)) setTemplates(rows)
    }
    if (nextRes.ok) {
      const d = await nextRes.json().catch(() => null)
      setNextDraft(d?.draft ?? null)
      setNextNumber(typeof d?.nextNumber === 'string' ? d.nextNumber : null)
    }
  }, [venueId])

  const refreshAll = useCallback(() => {
    void loadCards()
    void loadMeta()
  }, [loadCards, loadMeta])

  useEffect(() => { void loadCards() }, [loadCards])
  useEffect(() => { void loadMeta() }, [loadMeta])

  // Live preview for the mapping editor: every change to the draft mapping
  // re-renders the filled sample PDF (debounced) into the right-hand panel.
  useEffect(() => {
    if (!mappingTemplate?.id || !mappingTemplate.filePath) {
      setPreviewUrl(null)
      return
    }
    const seq = ++previewSeq.current
    setPreviewError('')
    const timer = setTimeout(async () => {
      try {
        const r = await fetch(`/api/admin/gift-card-templates/${mappingTemplate.id}/preview`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fieldMapping: mappingTemplate.fieldMapping }),
        })
        if (seq !== previewSeq.current) return
        if (!r.ok) { setPreviewUrl(null); setPreviewError('PREVIEW UNAVAILABLE'); return }
        const blob = await r.blob()
        if (seq !== previewSeq.current) return
        setPreviewError('')
        setPreviewUrl((old) => {
          if (old) URL.revokeObjectURL(old)
          return URL.createObjectURL(blob)
        })
      } catch (err) {
        if (seq === previewSeq.current) { setPreviewUrl(null); setPreviewError('PREVIEW FAILED') }
      }
    }, 350)
    return () => clearTimeout(timer)
  }, [mappingTemplate?.id, mappingTemplate?.filePath, mappingTemplate?.fieldMapping])

  const previewUrlRef = useRef<string | null>(null)
  useEffect(() => { previewUrlRef.current = previewUrl }, [previewUrl])
  useEffect(() => () => { if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current) }, [])

  const activeTemplate = templates.find((t) => t.isActive) ?? null

  function clearSelection() {
    setSelectedIds(new Set())
    setAnchorId(null)
  }

  function afterCreate(createdYear: number) {
    setCreateMode(null)
    clearSelection()
    if (yearFilter !== String(createdYear)) setYearFilter(String(createdYear))
    else void loadCards()
    void loadMeta()
  }

  async function handleCreateBlank() {
    const year = parseInt(createYear, 10)
    setBulkError('')
    setBulkNotice('')
    setSaving(true)
    try {
      const r = await fetch('/api/admin/gift-cards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ year }),
      })
      if (r.ok) {
        afterCreate(year)
      } else {
        const err = await r.json().catch(() => null)
        setBulkError(err?.error ?? 'CREATE FAILED')
      }
    } catch {
      setBulkError('CREATE FAILED')
    } finally {
      setSaving(false)
    }
  }

  function handleCreateChosen(action: 'single' | 'bulk') {
    setCreateOpen(false)
    setCreateYear(String(currentVenueYear))
    setBulkError('')
    setBulkNotice('')
    setCreateMode(action)
  }

  async function handleBulkCreate() {
    const count = parseInt(bulkCount, 10)
    const year = parseInt(createYear, 10)
    if (!Number.isFinite(count) || count < 1) {
      setBulkError('COUNT MUST BE AT LEAST 1')
      return
    }
    setBulkError('')
    setBulkNotice('')
    setSaving(true)
    try {
      const r = await fetch('/api/admin/gift-cards/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count, year }),
      })
      if (r.ok) {
        afterCreate(year)
      } else {
        const err = await r.json().catch(() => null)
        setBulkError(err?.error ?? 'CREATE FAILED')
      }
    } catch {
      setBulkError('CREATE FAILED')
    } finally {
      setSaving(false)
    }
  }

  function toggleSelected(id: string, shiftKey = false) {
    // Shift+click selects the inclusive range in the currently displayed
    // order when the anchor is still selected; otherwise it falls back to a
    // normal single toggle and starts a fresh anchor at the clicked card.
    if (shiftKey && anchorId && anchorId !== id && selectedIds.has(anchorId)) {
      const anchorIndex = cards.findIndex((c) => c.id === anchorId)
      const clickedIndex = cards.findIndex((c) => c.id === id)
      if (anchorIndex !== -1 && clickedIndex !== -1) {
        const start = Math.min(anchorIndex, clickedIndex)
        const end = Math.max(anchorIndex, clickedIndex)
        setSelectedIds((prev) => {
          const next = new Set(prev)
          for (let i = start; i <= end; i++) next.add(cards[i].id)
          return next
        })
        return
      }
    }
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    setAnchorId(id)
  }

  function selectAllDraft() {
    const draftIds = cards.filter((c) => c.status === 'DRAFT').map((c) => c.id)
    if (draftIds.length === 0) return
    setSelectedIds(new Set(draftIds))
    setAnchorId(null)
  }

  function isDeletableCard(card: GiftCard): boolean {
    return card.status === 'DRAFT' || card.status === 'VOIDED'
  }

  async function handleBulkDelete() {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    const selectedCards = cards.filter((c) => selectedIds.has(c.id))
    const deletable = selectedCards.filter(isDeletableCard).length
    const skipped = selectedCards.length - deletable
    const confirmText = [
      `DELETE ${ids.length} SELECTED CARD${ids.length === 1 ? '' : 'S'}?`,
      '',
      `DELETABLE (DRAFT / VOIDED): ${deletable}`,
      `SKIPPED (ISSUED / SENT / REDEEMED / EXPIRED): ${skipped}`,
      '',
      'ONLY DRAFT AND VOIDED CARDS ARE DELETED. NUMBERS ARE NOT REUSED — THEY STAY RETIRED AND HISTORY IS KEPT. LINKED MEMBERS ARE DEACTIVATED.',
    ].join('\n')
    if (!window.confirm(confirmText)) return
    setBulkError('')
    setBulkNotice('')
    setSaving(true)
    try {
      const r = await fetch('/api/admin/gift-cards/bulk-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cardIds: ids }),
      })
      if (r.ok) {
        const result = await r.json().catch(() => null)
        const deleted = Number(result?.deleted ?? 0)
        const skippedRows: { number?: string; status?: string }[] = Array.isArray(result?.skipped)
          ? result.skipped
          : []
        clearSelection()
        if (skippedRows.length > 0) {
          setBulkNotice(
            `DELETED ${deleted} CARD${deleted === 1 ? '' : 'S'} — SKIPPED ${skippedRows.length}: ${skippedRows
              .map((s) => `#${s.number} (${s.status})`)
              .join(', ')}`,
          )
        } else {
          setBulkNotice(`DELETED ${deleted} CARD${deleted === 1 ? '' : 'S'}`)
        }
        await loadCards()
        void loadMeta()
      } else {
        const err = await r.json().catch(() => null)
        setBulkError(err?.error ?? 'DELETE FAILED')
      }
    } catch {
      setBulkError('DELETE FAILED')
    } finally {
      setSaving(false)
    }
  }

  async function handleBulkPrint() {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    setBulkError('')
    setBulkNotice('')
    setSaving(true)
    const r = await fetch('/api/admin/gift-cards/bulk-pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardIds: ids }),
    })
    if (r.ok) {
      const blob = await r.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      // pdf-download-ok: gift card bulk print
      a.download = `Gift Cards - ${ids.length} cards.pdf`
      a.click()
      URL.revokeObjectURL(url)
      clearSelection()
    } else {
      const err = await r.json().catch(() => null)
      setBulkError(err?.error ?? 'Print failed')
    }
    setSaving(false)
  }

  async function handleExportSelected() {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    setBulkError('')
    setBulkNotice('')
    setSaving(true)
    try {
      const params = new URLSearchParams({ venueId })
      const r = await fetch(`/api/admin/gift-cards/export?${params.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cardIds: ids }),
      })
      if (r.ok) {
        const blob = await r.blob()
        const url = URL.createObjectURL(blob)
        const disposition = r.headers?.get?.('Content-Disposition') ?? ''
        const filename =
          /filename="([^"]+)"/.exec(disposition)?.[1] ??
          `gift-cards-swiftpos-${new Date().toISOString().slice(0, 10)}.csv`
        const a = document.createElement('a')
        a.href = url
        // csv-download-ok: gift card SwiftPOS selected export
        a.download = filename
        a.click()
        URL.revokeObjectURL(url)
      } else {
        const err = await r.json().catch(() => null)
        setBulkError(err?.error ?? 'EXPORT FAILED')
      }
    } catch {
      setBulkError('EXPORT FAILED')
    } finally {
      setSaving(false)
    }
  }

  async function handleUpload() {
    if (!templateFile) return
    setTemplateError('')
    setUploading(true)
    const fd = new FormData()
    fd.append('file', templateFile)
    fd.append('name', templateName)
    const r = await fetch('/api/admin/gift-card-templates', { method: 'POST', body: fd })
    if (r.ok) {
      const created = await r.json()
      setTemplateFile(null)
      setTemplateName('')
      refreshAll()
      setMappingTemplate(created)
    } else {
      const err = await r.json().catch(() => null)
      setTemplateError(err?.error ?? 'Upload failed')
    }
    setUploading(false)
  }

  function openMapping(t: GiftCardTemplate) {
    const fieldNames = new Set(t.fields.map((f) => f.name))
    const mapping = t.fieldMapping.filter((m) => fieldNames.has(m.pdfField))
    setMappingError('')
    setMappingTemplate({ ...t, fieldMapping: mapping })
  }

  function updateMappingRow(index: number, patch: Partial<GiftCardMapping>) {
    if (!mappingTemplate) return
    const rows = mappingTemplate.fieldMapping.map((m, i) => (i === index ? { ...m, ...patch } : m))
    setMappingTemplate({ ...mappingTemplate, fieldMapping: rows })
  }

  async function saveMapping() {
    if (!mappingTemplate) return
    setMappingError('')
    const r = await fetch(`/api/admin/gift-card-templates/${mappingTemplate.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fieldMapping: mappingTemplate.fieldMapping }),
    })
    if (r.ok) {
      setMappingTemplate(null)
      refreshAll()
    } else {
      const err = await r.json().catch(() => null)
      setMappingError(err?.error ?? 'Save failed')
    }
  }

  async function setActive(t: GiftCardTemplate) {
    await fetch(`/api/admin/gift-card-templates/${t.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: true }),
    })
    refreshAll()
  }

  async function handleDeleteTemplate(t: GiftCardTemplate) {
    if (!window.confirm(`DELETE TEMPLATE "${t.name}"?`)) return
    await fetch(`/api/admin/gift-card-templates/${t.id}`, { method: 'DELETE' })
    refreshAll()
  }

  async function handleReplaceFile(t: GiftCardTemplate, file: File) {
    if (!file) return
    setTemplateError('')
    setUploading(true)
    const fd = new FormData()
    fd.append('file', file)
    const r = await fetch(`/api/admin/gift-card-templates/${t.id}/file`, { method: 'PUT', body: fd })
    if (r.ok) {
      const updated = await r.json()
      // Refresh the list and open the mapping editor so the new file's fields
      // can be confirmed against the (auto-adapted) mapping with live preview.
      setTemplates((prev) => [updated, ...prev.filter((x) => x.id !== t.id)])
      setMappingError('')
      setMappingTemplate(updated)
      refreshAll()
    } else {
      const err = await r.json().catch(() => null)
      setTemplateError(err?.error ?? 'Replace failed')
    }
    setUploading(false)
  }

  async function handleRemoveFile(t: GiftCardTemplate) {
    const warn = t.isActive
      ? `REMOVE THE PDF FROM ACTIVE TEMPLATE "${t.name}"?\n\nTHIS TEMPLATE IS ACTIVE — NEW CARDS WILL USE THE BUILT-IN DESIGN UNTIL YOU UPLOAD A REPLACEMENT.`
      : `REMOVE THE PDF FROM TEMPLATE "${t.name}"?\n\nNEW CARDS WILL USE THE BUILT-IN DESIGN UNTIL YOU UPLOAD A REPLACEMENT. ALREADY-ISSUED CARD PDFS ARE UNAFFECTED.`
    if (!window.confirm(warn)) return
    const r = await fetch(`/api/admin/gift-card-templates/${t.id}/file`, { method: 'DELETE' })
    if (r.ok) {
      const updated = await r.json()
      setTemplates((prev) => prev.map((x) => (x.id === t.id ? { ...x, filePath: null, fields: [] } : x)))
      setTemplateError('')
    } else {
      const err = await r.json().catch(() => null)
      setTemplateError(err?.error ?? 'Remove failed')
    }
  }

  const draftCount = cards.filter((c) => c.status === 'DRAFT').length
  const yearFilterOptions = Array.from(
    new Set<number>([
      currentVenueYear - 1,
      ...createYears,
      ...(Number.isFinite(parseInt(yearFilter, 10)) ? [parseInt(yearFilter, 10)] : []),
    ]),
  ).sort((a, b) => a - b)
  const exportParams = new URLSearchParams({ venueId })
  if (statusFilter) exportParams.set('status', statusFilter)
  if (debouncedSearch) exportParams.set('search', debouncedSearch)
  if (yearFilter) exportParams.set('year', yearFilter)
  const exportHref = `/api/admin/gift-cards/export?${exportParams.toString()}`

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h1 className="font-mono text-xl font-bold uppercase tracking-widest text-white">GIFT CARDS</h1>
          {selectedIds.size > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={handleExportSelected}
              disabled={saving}
              title="EXPORT THE SELECTED CARDS AS A SWIFT POS GIFT-CARD CSV"
            >
              SWIFT POS CSV
            </Button>
          ) : (
            <a
              href={exportHref}
              className="btn btn-sm btn-ghost"
              title="EXPORT THE FILTERED CARDS AS A SWIFT POS GIFT-CARD CSV"
            >
              SWIFT POS CSV
            </a>
          )}
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setOpenPopup('guides')}
            title="OPEN THE VENUE PLAYBOOK GUIDES ATTACHED TO GIFT CARDS"
          >
            GIFT CARD GUIDES
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setOpenPopup('link')}
            title="OPEN THE READ-ONLY SWIFT POS LINK REPORT"
          >
            SWIFT POS LINK
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setOpenPopup('reconcile')}
            title="OPEN THE SWIFT POS USED-NUMBER RECONCILE PREVIEW"
          >
            SWIFT POS RECONCILE
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setOpenPopup('woo')}
            title="OPEN THE WOOCOMMERCE GIFT-CARD CATEGORY LINK"
          >
            WOOCOMMERCE
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setOpenPopup('purchases')}
            title="OPEN THE WOOCOMMERCE GIFT-CARD PURCHASES (ISSUE / VOID)"
          >
            WOO PURCHASES
          </Button>
          <a
            href={SETTINGS_HREF}
            className="btn btn-sm btn-ghost"
            title="OPEN SETTINGS - SWIFT POS - GIFT CARDS"
          >
            GIFT CARD SETTINGS
          </a>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column — Issue */}
        <div className="lg:col-span-4 space-y-4">

          {/* Issue Box */}
          <Panel variant="outline" padding="lg" className="space-y-4">
            <h2 className="font-mono text-xs uppercase text-grey-light tracking-wider">
              ISSUE GIFT CARD {draftCount > 0 && <span className="text-white">({draftCount} AVAILABLE)</span>}
            </h2>

            <div className="flex items-center gap-3 flex-wrap">
              <span className="font-mono text-sm text-white">NEXT CARD: {nextDraft?.number ?? nextNumber ?? '—'}</span>
              {activeTemplate && (
                <span className="font-mono text-xs uppercase border border-info text-info px-1.5 py-0.5">
                  TEMPLATE: {activeTemplate.name}
                </span>
              )}
            </div>
            <p className="font-mono text-xs text-grey-light leading-relaxed">
              OPENS THE ISSUE POPUP — CUSTOMER DETAILS, AMOUNT, MESSAGE AND A PREVIEW OF THE CARD DESIGN BEFORE CONFIRMING.
              {!nextDraft &&
                (nextNumber
                  ? ` NO BLANK CARDS EXIST — ${nextNumber} WILL BE PREMADE AUTOMATICALLY WHEN YOU ISSUE.`
                  : ' NO BLANK CARDS EXIST — ONE WILL BE PREMADE AUTOMATICALLY WHEN YOU ISSUE.')}
            </p>
            <div className="border-t border-grey-mid pt-3">
              <Button size="sm" onClick={() => setIssueOpen(true)}>
                ISSUE GIFT CARD
              </Button>
            </div>
          </Panel>

          {/* Issue popup */}
          {issueOpen && (
            <IssueGiftCardModal
              cardId={nextDraft?.id ?? null}
              cardNumber={nextDraft?.number ?? nextNumber ?? '—'}
              templates={templates}
              activeTemplateId={activeTemplate?.id ?? null}
              onClose={() => setIssueOpen(false)}
              onIssued={() => { setIssueOpen(false); refreshAll() }}
            />
          )}

          {/* Template Box */}
          <Panel variant="outline" padding="lg" className="space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h2 className="font-mono text-xs uppercase text-grey-light tracking-wider">
                GIFT CARD TEMPLATE
              </h2>
              {activeTemplate && (
                <span className="font-mono text-xs uppercase text-info">
                  ACTIVE: {activeTemplate.name}
                </span>
              )}
            </div>

            {templates.map((t) => (
              <Panel key={t.id} variant="outline" padding="md" className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs text-white truncate">{t.name}</span>
                  <span className="flex items-center gap-1 shrink-0">
                    {t.isActive && (
                      <span className="font-mono text-xs uppercase border border-info text-info px-1.5 py-0.5">ACTIVE</span>
                    )}
                    {!t.filePath && (
                      <span className="font-mono text-xs uppercase border border-warning text-warning px-1.5 py-0.5" title="THE PDF WAS REMOVED — NEW CARDS USE THE BUILT-IN DESIGN">NO FILE</span>
                    )}
                  </span>
                </div>
                <div className="flex items-center gap-1 flex-wrap">
                  <Button size="sm" variant="ghost" onClick={() => openMapping(t)} disabled={!t.filePath}>MAPPING</Button>
                  <Button size="sm" variant="ghost" onClick={() => setTemplatePreview(t)} disabled={!t.filePath}>PREVIEW</Button>
                  {!t.isActive && (
                    <Button size="sm" variant="ghost" onClick={() => setActive(t)}>SET ACTIVE</Button>
                  )}
                  <label className="font-mono text-xs uppercase border border-grey-mid px-2 py-1.5 text-grey-light hover:text-white hover:border-white transition-colors cursor-pointer" title="UPLOAD A NEW PDF ONTO THIS TEMPLATE — KEEPS NAME, MAPPING (ADAPTED TO THE NEW FIELDS) AND ACTIVE STATE">
                    {t.filePath ? 'REPLACE FILE' : 'UPLOAD FILE'}
                    <input
                      type="file"
                      accept="application/pdf,.pdf"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0]
                        e.target.value = ''
                        if (f) handleReplaceFile(t, f)
                      }}
                    />
                  </label>
                  {t.filePath && (
                    <Button size="sm" variant="danger" onClick={() => handleRemoveFile(t)}>REMOVE FILE</Button>
                  )}
                  <Button size="sm" variant="danger" onClick={() => handleDeleteTemplate(t)}>DELETE</Button>
                </div>
              </Panel>
            ))}

            <div className="border-t border-grey-mid pt-3 space-y-2">
              <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">UPLOAD PDF TEMPLATE</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                <Input value={templateName} onChange={(e) => setTemplateName(e.target.value)} placeholder="TEMPLATE NAME" />
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  onChange={(e) => setTemplateFile(e.target.files?.[0] ?? null)}
                  className="font-mono text-xs text-grey-light file:mr-2 file:px-2 file:py-1 file:bg-grey-dark file:border file:border-grey-mid file:text-white file:font-mono file:text-xs file:uppercase file:cursor-pointer"
                />
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" onClick={handleUpload} disabled={uploading || !templateFile}>
                  {uploading ? 'UPLOADING' : 'UPLOAD TEMPLATE'}
                </Button>
                {templateFile && (
                  <span className="font-mono text-xs text-grey-light truncate">{templateFile.name}</span>
                )}
              </div>
              {templateError && <p className="font-mono text-xs text-danger">{templateError}</p>}
              <p className="font-mono text-xs text-grey-light leading-relaxed">
                PDF MUST CONTAIN FILLABLE FORM FIELDS. AFTER UPLOAD, MAP EACH FIELD TO A GIFT CARD VALUE.
              </p>
            </div>
          </Panel>

        </div>

        {/* Right Column — Cards List */}
        <div className="lg:col-span-8">
          <Panel variant="outline" padding="lg">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-mono text-xs font-bold text-white uppercase">
                CARDS ({cards.length})
              </h2>
              <div className="flex items-center gap-1 flex-wrap justify-end">
                {/* Create Gift Cards — split control: main part = SINGLE,
                    the ▾ to the right opens SINGLE / BULK choices */}
                <div className="relative">
                  <div className="flex">
                    <Button size="sm" onClick={() => handleCreateChosen('single')} disabled={saving} title="CREATE ONE BLANK CARD">
                      CREATE GIFT CARDS
                    </Button>
                    <button
                      onClick={() => setCreateOpen((v) => !v)}
                      title="CREATE SINGLE OR BULK"
                      className="ml-px font-mono text-xs uppercase bg-grey-dark text-grey-light hover:text-white border border-grey-mid px-1.5"
                    >
                      ▾
                    </button>
                  </div>
                  {createOpen && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={() => setCreateOpen(false)} aria-hidden />
                      <Panel padding="none" className="absolute right-0 mt-1 z-50 shadow-xl min-w-[150px]">
                        <button
                          onClick={() => handleCreateChosen('single')}
                          disabled={saving}
                          className="w-full text-left px-3 py-2 font-mono text-xs uppercase tracking-wider text-grey-light hover:text-white hover:bg-black/40 disabled:opacity-40"
                        >
                          + SINGLE
                        </button>
                        <button
                          onClick={() => handleCreateChosen('bulk')}
                          className="w-full text-left px-3 py-2 font-mono text-xs uppercase tracking-wider text-grey-light hover:text-white hover:bg-black/40"
                        >
                          BULK
                        </button>
                      </Panel>
                    </>
                  )}
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={selectAllDraft}
                  disabled={saving || draftCount === 0}
                  title="SELECT EVERY LOADED DRAFT CARD"
                >
                  SELECT ALL DRAFT
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleBulkPrint}
                  disabled={saving || selectedIds.size === 0}
                  title="PRINT SELECTED CARDS AS ONE PDF"
                >
                  BULK PRINT ({selectedIds.size})
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={handleBulkDelete}
                  disabled={saving || selectedIds.size === 0}
                  title="SOFT-DELETE SELECTED DRAFT / VOIDED CARDS — NUMBERS STAY RETIRED"
                >
                  BULK DELETE ({selectedIds.size})
                </Button>
              </div>
            </div>

            {bulkError && <p className="font-mono text-xs text-danger mb-2">{bulkError}</p>}
            {bulkNotice && <p className="font-mono text-xs text-warning mb-2">{bulkNotice}</p>}

            <div className="space-y-2 mb-3">
              <Input
                placeholder="SEARCH..."
                value={search}
                onChange={(e) => { setSearch(e.target.value); clearSelection() }}
                className="text-xs"
              />
              <div className="flex gap-2">
                <select
                  value={statusFilter}
                  onChange={(e) => { setStatusFilter(e.target.value); clearSelection() }}
                  className="bg-grey-dark border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white flex-1"
                >
                  <option value="">ALL</option>
                  <option value="DRAFT">DRAFT</option>
                  <option value="ISSUED">ISSUED</option>
                  <option value="SENT">SENT</option>
                  <option value="REDEEMED">REDEEMED</option>
                  <option value="VOIDED">VOIDED</option>
                  <option value="EXPIRED">EXPIRED</option>
                </select>
                <select
                  value={yearFilter}
                  onChange={(e) => { setYearFilter(e.target.value); clearSelection() }}
                  title={yearFilter ? `SHOWING CARDS NUMBERED ${yearFilter}####` : 'SHOWING CARDS FROM EVERY YEAR'}
                  className="bg-grey-dark border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                >
                  <option value="">ALL</option>
                  {yearFilterOptions.map((y) => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-0.5 max-h-[70vh] overflow-y-auto">
              {loading && (
                <p className="font-mono text-xs text-grey-light px-2 py-1 loading-cursor">LOADING</p>
              )}
              {cards.map((c) => {
                const remaining = remainingBalance(c)
                const hasRedemptions = Number(c.redeemedAmount ?? 0) > 0
                const wooState = c.wooCreditState ?? null
                const wooActive =
                  wooState !== null &&
                  (wooState.creditState === 'AWAITING_SWIFT_POS_CREDIT' ||
                    wooState.creditState === 'SWIFT_POS_CONFIRMED')
                return (
                <button
                  key={c.id}
                  onClick={(e) => { e.stopPropagation(); setOpenCardId(c.id) }}
                  title={`OPEN ${c.number}`}
                  className="w-full text-left px-2 py-1.5 border border-success hover:border-white flex items-center gap-2 transition-colors"
                >
                  <input
                    type="checkbox"
                    checked={selectedIds.has(c.id)}
                    onChange={() => {}}
                    onClick={(e) => {
                      e.stopPropagation()
                      toggleSelected(c.id, e.shiftKey)
                    }}
                    className="bg-grey-dark border border-grey-mid accent-white shrink-0"
                  />
                  <span className="flex-1 min-w-0">
                    <span className="flex items-center justify-between">
                      <span className="font-mono text-xs text-white">{c.number}</span>
                      <span className="flex items-center gap-2">
                        {c.wooOrderNumber && (
                          <span className="font-mono text-xs uppercase text-info">WOO #{c.wooOrderNumber}</span>
                        )}
                        {hasRedemptions && (
                          <span className="font-mono text-2xs uppercase text-grey-light">
                            OF ${c.amount.toFixed(2)}
                          </span>
                        )}
                        {wooActive && wooState ? (
                          <span
                            className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${
                              wooState.swiftPosConfirmed
                                ? 'border-success text-success'
                                : 'border-warning text-warning'
                            }`}
                            title={wooState.blocked ? 'SWIFTPOS CONTROLS THIS CARD — REDEEM IN SWIFT POS' : undefined}
                          >
                            {wooState.detail}
                          </span>
                        ) : (
                          <span className={`font-mono text-xs border px-1.5 py-0.5 ${remaining === 0 ? 'border-warning text-warning' : 'border-danger text-danger'}`}>
                            ${remaining.toFixed(2)} LEFT
                          </span>
                        )}
                      </span>
                    </span>
                    <span className="flex items-center justify-between mt-0.5">
                      <span className="flex items-center gap-1.5">
                        <span className={`font-mono text-xs uppercase ${STATUS_COLORS[c.status] || 'text-grey-light'}`}>
                          {c.status}
                        </span>
                        {c.swiftPosReconciledAt && (
                          <span className="font-mono text-2xs uppercase border border-warning text-warning px-1 py-0.5">
                            USED IN SWIFT POS
                          </span>
                        )}
                      </span>
                      <span className="font-sans text-xs text-grey-light truncate max-w-[200px]">
                        {c.customerName || (c.isInternal ? 'INTERNAL' : '')}
                      </span>
                    </span>
                  </span>
                </button>
                )
              })}
              {!loading && cards.length === 0 && (
                <p className="font-mono text-xs text-grey-light px-2 py-1">No gift cards. Click CREATE GIFT CARDS to make some.</p>
              )}
            </div>
          </Panel>
        </div>
      </div>

      {/* A5 voucher print profiles + advert page builder (#538) */}
      <PrintProfilesPanel venueId={venueId} />

      {/* SwiftPOS missing cards discover → create (#568 Phase 4) */}
      <GiftCardPosMissingPanel venueId={venueId} onCreated={refreshAll} />

      {/* SwiftPOS gift-card activity sync (#568 Phase 3, #595) */}
      <GiftCardPosSyncPanel venueId={venueId} onSynced={refreshAll} />

      {/* Gift-card guides / Swift POS link / Swift POS reconcile popups (#604):
          lazy-mounted one at a time so each panel only loads when opened. */}
      <Modal isOpen={openPopup !== null} onClose={() => setOpenPopup(null)} size="xl">
        <div className="space-y-3">
          <div className="flex justify-end">
            <Button size="sm" variant="ghost" onClick={() => setOpenPopup(null)}>
              CLOSE
            </Button>
          </div>
          {openPopup === 'guides' && <GiftCardGuidesPanel venueId={venueId} bare />}
          {openPopup === 'link' && <GiftCardPosLinkPanel venueId={venueId} bare />}
          {openPopup === 'reconcile' && (
            <GiftCardPosReconcilePanel venueId={venueId} onReconciled={refreshAll} bare />
          )}
          {openPopup === 'woo' && <GiftCardWooSettingsPanel venueId={venueId} bare />}
          {openPopup === 'purchases' && (
            <GiftCardWooPurchasesPanel venueId={venueId} bare onChanged={refreshAll} />
          )}
        </div>
      </Modal>

      {/* Single / Bulk Create Modal */}
      {createMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70" onClick={() => setCreateMode(null)}>
          <Panel padding="xl" className="w-full max-w-sm space-y-4" onClick={(e) => e.stopPropagation()}>
            <h2 className="font-mono text-sm uppercase tracking-widest text-white">
              {createMode === 'single' ? 'CREATE GIFT CARD' : 'BULK CREATE'}
            </h2>
            <p className="font-mono text-xs text-grey-light">
              {createMode === 'single'
                ? "CREATES ONE BLANK DRAFT CARD CONTINUING THE SELECTED YEAR'S SERIES — DELETED NUMBERS ARE NEVER REUSED."
                : "CONTINUES THE SELECTED YEAR'S SERIES AFTER THE HIGHEST NUMBER — DELETED NUMBERS ARE NEVER REUSED."}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div className={createMode === 'single' ? 'col-span-2' : ''}>
                <label htmlFor="gift-card-create-year" className="font-mono text-xs uppercase text-grey-light block mb-1">YEAR</label>
                <select
                  id="gift-card-create-year"
                  value={createYear}
                  onChange={(e) => setCreateYear(e.target.value)}
                  className="bg-grey-dark border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white w-full"
                >
                  {createYears.map((y) => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </div>
              {createMode === 'bulk' && (
                <div>
                  <label htmlFor="gift-card-create-count" className="font-mono text-xs uppercase text-grey-light block mb-1">COUNT</label>
                  <Input id="gift-card-create-count" type="number" value={bulkCount} onChange={(e) => setBulkCount(e.target.value)} className="text-right" />
                </div>
              )}
            </div>
            {bulkError && <p className="font-mono text-xs text-danger">{bulkError}</p>}
            <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
              <Button
                size="sm"
                onClick={createMode === 'single' ? handleCreateBlank : handleBulkCreate}
                disabled={saving || (createMode === 'bulk' && !bulkCount)}
              >
                {saving ? 'CREATING' : 'CREATE'}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setCreateMode(null)}>CANCEL</Button>
            </div>
          </Panel>
        </div>
      )}

      {/* Field Mapping Modal */}
      {mappingTemplate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70" onClick={() => setMappingTemplate(null)}>
          <Panel padding="lg" className="w-full max-w-6xl space-y-4 max-h-[92vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h2 className="font-mono text-sm uppercase tracking-widest text-white">FIELD MAPPING</h2>
              <span className="font-mono text-xs text-grey-light truncate">{mappingTemplate.name}</span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-[1fr_minmax(300px,360px)] gap-4 min-h-0 flex-1">
              {/* Left — the mapping rows */}
              <div className="space-y-2 overflow-y-auto pr-1">
                {mappingTemplate.fieldMapping.length === 0 && (
                  <p className="border border-grey-mid p-3 font-mono text-xs text-grey-light">
                    NO MAPPED FIELDS{mappingTemplate.filePath ? ' — SET EACH PDF FIELD TO A GIFT CARD VALUE.' : ' — THIS TEMPLATE HAS NO PDF FILE. UPLOAD A FILE FIRST.'}
                  </p>
                )}
                {mappingTemplate.fieldMapping.map((m, i) => (
                  <Panel key={m.pdfField} variant="outline" padding="xs" className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center">
                    <div className="md:col-span-4">
                      <div className="font-mono text-xs text-white truncate">{m.pdfField}</div>
                      <div className="font-mono text-xs uppercase text-grey-light">{mappingTemplate.fields.find((f) => f.name === m.pdfField)?.type ?? ''}</div>
                    </div>
                    <div className="md:col-span-5">
                      <select
                        value={m.dataKey}
                        onChange={(e) => updateMappingRow(i, { dataKey: e.target.value, ...(e.target.value === 'amount' ? {} : { format: undefined }) })}
                        className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white w-full"
                      >
                        <option value="">— BLANK —</option>
                        {DATA_KEY_OPTIONS.map((k) => (
                          <option key={k.key} value={k.key}>{k.label}</option>
                        ))}
                      </select>
                    </div>
                    <div className="md:col-span-3">
                      {m.dataKey === 'amount' ? (
                        <select
                          value={m.format ?? '2dp'}
                          onChange={(e) => updateMappingRow(i, { format: e.target.value })}
                          className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white w-full"
                        >
                          {AMOUNT_FORMAT_OPTIONS.map((f) => (
                            <option key={f.value} value={f.value}>{f.label}</option>
                          ))}
                        </select>
                      ) : (
                        <span className="font-mono text-xs uppercase text-grey-light">FORMAT: AUTO</span>
                      )}
                    </div>
                  </Panel>
                ))}

                {mappingError && <p className="font-mono text-xs text-danger">{mappingError}</p>}

                <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
                  <Button size="sm" onClick={saveMapping}>SAVE MAPPING</Button>
                  <Button variant="ghost" size="sm" onClick={() => setMappingTemplate(null)}>CLOSE</Button>
                </div>
              </div>

              {/* Right — live preview of the filled sample card */}
              <Panel variant="outline" padding="none" className="flex flex-col min-h-[420px] min-w-0">
                <div className="px-3 py-2 border-b border-grey-mid flex items-center justify-between gap-2">
                  <span className="font-mono text-xs uppercase tracking-widest text-white">LIVE PREVIEW</span>
                  <span className="font-mono text-xs uppercase text-grey-light">REFRESHES AS YOU MAP</span>
                </div>
                {previewUrl ? (
                  <PdfDocumentView url={previewUrl} filename="gift-card-preview.pdf" title="GIFT CARD PREVIEW" />
                ) : (
                  <div className="flex-1 flex items-center justify-center p-4">
                    <p className={`font-mono text-xs uppercase ${previewError ? 'text-danger' : 'text-grey-light'}`}>
                      {mappingTemplate.filePath
                        ? (previewError || 'PREPARING PREVIEW...')
                        : 'NO PDF FILE — PREVIEW UNAVAILABLE'}
                    </p>
                  </div>
                )}
              </Panel>
            </div>
          </Panel>
        </div>
      )}

      {/* Card popup — edit details, statuses, private notes, the linked
          WooCommerce order and the full history/app↔store activity feed */}
      {openCardId && (
        <GiftCardModal
          cardId={openCardId}
          venueId={venueId}
          onClose={() => setOpenCardId(null)}
          onChanged={() => refreshAll()}
        />
      )}

      {/* In-app template preview — the OS share/print bar is the way out */}
      {templatePreview && (
        <div className="fixed inset-0 z-50 bg-black">
          <PdfDocumentView
            url={`/api/admin/gift-card-templates/${templatePreview.id}/preview`}
            filename={`Gift Card - ${templatePreview.name} - Preview.pdf`}
            title={`GIFT CARD - ${templatePreview.name}`}
            onBack={() => setTemplatePreview(null)}
          />
        </div>
      )}
    </div>
  )
}
