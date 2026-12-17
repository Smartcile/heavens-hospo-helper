'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import { Modal } from '@/components/ui/Modal'
import { Drawer } from '@/components/ui/Drawer'
import { ImportModal } from '@/components/import/ImportModal'
import { LicenceEmailTemplateModal } from '@/components/admin/LicenceEmailTemplateModal'
import { VenueLicencePanel } from '@/components/admin/VenueLicencePanel'
import { DutyManagerChangesPanel } from '@/components/admin/DutyManagerChangesPanel'
import { getActiveVenueId } from '@/lib/active-venue'
import { localDayKey } from '@/lib/date-nav'
import { matchUniqueLicenceOption, type LicenceExtraction } from '@/lib/licence-extract'
import {
  buildLicenceImportPrompt,
  collectLicenceImportIssues,
  licenceImportRefsToExisting,
  licenceImportRowSummary,
  matchLicenceImportRows,
  parseLicenceImportAnswer,
  resolveLicenceImportRefs,
  type LicenceImportRefsWithExisting,
  type LicenceImportValues,
} from '@/lib/import/licence'
import {
  LICENCE_CATEGORIES,
  SUGGESTED_LICENCE_TYPES,
  describeLicenceDate,
  describeLicenceDaysLeft,
  filterLicences,
  licenceCategoryLabel,
  licenceStatusLabel,
  licenceStatusVariant,
  sortLicencesByExpiry,
  type LicenceCategory,
  type LicenceStatus,
  type LicenceSummary,
} from '@/lib/licences'

interface LicenceRow {
  id: string
  venueId: string
  staffId: string
  staffName: string
  staffActive: boolean
  licenceTypeId: string
  typeName: string
  typeCategory: LicenceCategory
  requiresExpiry: boolean
  reminderDays: number
  licenceNumber: string | null
  issuedOn: string | null
  expiresOn: string | null
  daysLeft: number | null
  status: LicenceStatus
  filePath: string | null
  fileName: string | null
  notes: string | null
  verifiedByName: string | null
  verifiedAt: string | null
  createdAt: string
  writable: boolean
}

interface StaffOption {
  id: string
  name: string
}

interface TypeOption {
  id: string
  name: string
  category: LicenceCategory
  requiresExpiry: boolean
  reminderDays: number
  isActive: boolean
  licenceCount: number
}

interface LicenceTypeRow extends TypeOption {
  venueId: string
  issuingAuthority: string | null
  sortOrder: number
}

type Filters = { staffId: string; licenceTypeId: string; status: string }

const EMPTY_FILTERS: Filters = { staffId: 'ALL', licenceTypeId: 'ALL', status: 'ALL' }

function emptyLicenceForm() {
  return {
    staffId: '',
    licenceTypeId: '',
    licenceNumber: '',
    issuedOn: '',
    expiresOn: '',
    notes: '',
  }
}

function emptyTypeForm() {
  return {
    id: null as string | null,
    name: '',
    category: 'ALCOHOL',
    issuingAuthority: '',
    requiresExpiry: true,
    reminderDays: '30',
    isActive: true,
  }
}

export interface LicenceRegisterClientProps {
  role: string
  sessionVenueId: string
  defaultVenueId?: string
  /** `team.licences.view` - false renders the NO ACCESS state. */
  canView: boolean
  /** `team.licences.edit` - catalogue + record writes. */
  canEdit: boolean
  /** Deep-link prefill (?staffId=) - pre-selects the person filter once. */
  initialStaffId?: string
}

/**
 * Staff licence register (Team hub → LICENCES). Records personal credentials
 * with an optional expiry and a private certificate PDF. EXPIRY-SOONEST is the
 * default order so the most urgent row is always first. Role requirements are
 * deliberately not part of this phase.
 */
export function LicenceRegisterClient({
  role,
  sessionVenueId,
  defaultVenueId,
  canView,
  canEdit,
  initialStaffId,
}: LicenceRegisterClientProps) {
  const searchParams = useSearchParams()
  const [items, setItems] = useState<LicenceRow[]>([])
  const [summary, setSummary] = useState<LicenceSummary | null>(null)
  const [staffOptions, setStaffOptions] = useState<StaffOption[]>([])
  const [typeOptions, setTypeOptions] = useState<TypeOption[]>([])
  const [today, setToday] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [filters, setFilters] = useState<Filters>(() => ({
    ...EMPTY_FILTERS,
    staffId: initialStaffId || 'ALL',
  }))
  const [sort, setSort] = useState<'EXPIRY' | 'PERSON'>('EXPIRY')
  /** Venue-licence type facet (controlled by VenueLicencePanel, also sent to the report). */
  const [venueLicenceType, setVenueLicenceType] = useState('')

  const [types, setTypes] = useState<LicenceTypeRow[]>([])
  const [typesOpen, setTypesOpen] = useState(false)
  const [typeForm, setTypeForm] = useState(emptyTypeForm)
  const [typesError, setTypesError] = useState('')
  const [typesNotice, setTypesNotice] = useState('')
  const [typesBusy, setTypesBusy] = useState(false)
  /** The `?licence=` deep link already opened in this mount (never reopen). */
  const deepLinkHandled = useRef<string | null>(null)

  const [selected, setSelected] = useState<LicenceRow | null>(null)
  const [editingRow, setEditingRow] = useState(false)
  const [rowForm, setRowForm] = useState(emptyLicenceForm)
  const [rowError, setRowError] = useState('')
  const [rowBusy, setRowBusy] = useState(false)
  const [confirmDeleteRow, setConfirmDeleteRow] = useState(false)

  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState(emptyLicenceForm)
  const [formFile, setFormFile] = useState<File | null>(null)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [extracting, setExtracting] = useState(false)
  const [extractNotice, setExtractNotice] = useState('')
  const [extractError, setExtractError] = useState('')
  const extractTokenRef = useRef(0)

  const [notificationEmails, setNotificationEmails] = useState<{
    dlc: string | null
    police: string | null
  }>({ dlc: null, police: null })
  const [venueInfo, setVenueInfo] = useState<{
    name: string | null
    address: string | null
  }>({ name: null, address: null })
  const [emailTemplateOpen, setEmailTemplateOpen] = useState(false)

  const [importOpen, setImportOpen] = useState(false)
  const [importRefs, setImportRefs] = useState<LicenceImportRefsWithExisting | null>(null)

  const deepLink = searchParams.get('licence')

  function venueId(): string {
    return getActiveVenueId(role, sessionVenueId, defaultVenueId)
  }

  async function load() {
    const active = venueId()
    const params = new URLSearchParams()
    if (active) params.set('venueId', active)
    const r = await fetch(`/api/admin/licences?${params.toString()}`)
    if (!r.ok) {
      setError(r.status === 403 ? 'YOU DO NOT HAVE ACCESS TO THE LICENCE REGISTER' : 'COULD NOT LOAD LICENCES')
      setItems([])
      setSummary(null)
      setLoading(false)
      return
    }
    const data = await r.json()
    setItems(Array.isArray(data.items) ? data.items : [])
    setSummary(data.summary ?? null)
    setStaffOptions(Array.isArray(data.staffOptions) ? data.staffOptions : [])
    setTypeOptions(Array.isArray(data.typeOptions) ? data.typeOptions : [])
    setToday(typeof data.today === 'string' ? data.today : localDayKey())
    const emails = data.notificationEmails && typeof data.notificationEmails === 'object'
      ? (data.notificationEmails as Record<string, unknown>)
      : null
    setNotificationEmails({
      dlc: typeof emails?.dlc === 'string' ? emails.dlc : null,
      police: typeof emails?.police === 'string' ? emails.police : null,
    })
    const venue = data.venue && typeof data.venue === 'object'
      ? (data.venue as Record<string, unknown>)
      : null
    setVenueInfo({
      name: typeof venue?.name === 'string' ? venue.name : null,
      address: typeof venue?.address === 'string' ? venue.address : null,
    })
    setError('')
    setLoading(false)
  }

  async function loadTypes() {
    const active = venueId()
    const r = await fetch(`/api/admin/licence-types?venueId=${encodeURIComponent(active)}`)
    if (!r.ok) return
    const data = await r.json()
    setTypes(Array.isArray(data.items) ? data.items : [])
  }

  useEffect(() => {
    if (!canView) {
      setLoading(false)
      return
    }
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canView])

  // Deep link from the calendar day modal (`?tab=licences&licence=<id>`): open
  // the row ONCE per deep link. Closing the modal must not reopen it on the
  // next register reload; a different `?licence=` (new navigation) opens again.
  // Filters are client-side over the full list, so the row is always present.
  useEffect(() => {
    if (!deepLink || !canView) return
    if (deepLinkHandled.current === deepLink) return
    const row = items.find((item) => item.id === deepLink)
    if (row) {
      deepLinkHandled.current = deepLink
      setSelected(row)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLink, items, canView])

  const visible = useMemo(() => {
    const filtered = filterLicences(items, {
      staffId: filters.staffId === 'ALL' ? undefined : filters.staffId,
      licenceTypeId: filters.licenceTypeId === 'ALL' ? undefined : filters.licenceTypeId,
      status: filters.status === 'ALL' ? undefined : (filters.status as LicenceStatus),
    })
    if (sort === 'PERSON') {
      return [...filtered].sort((a, b) => a.staffName.localeCompare(b.staffName) || a.typeName.localeCompare(b.typeName))
    }
    return sortLicencesByExpiry(filtered)
  }, [items, filters, sort])

  const expiringCount = (summary?.expiring ?? 0) + (summary?.expiresToday ?? 0)

  function activeTypes(): TypeOption[] {
    return typeOptions.filter((type) => type.isActive)
  }

  function requiresExpiry(typeId: string): boolean {
    return typeOptions.find((type) => type.id === typeId)?.requiresExpiry ?? true
  }

  async function uploadFile(
    licenceId: string,
    file: File,
  ): Promise<{ ok: true; filePath: string; fileName: string } | { ok: false; error: string }> {
    const fd = new FormData()
    fd.append('file', file)
    const r = await fetch(
      `/api/admin/licences/${licenceId}/attachment?venueId=${encodeURIComponent(venueId())}`,
      { method: 'POST', body: fd },
    )
    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      return { ok: false, error: data.error ?? 'COULD NOT UPLOAD THE PDF' }
    }
    const data = await r.json().catch(() => ({}))
    return {
      ok: true,
      filePath: typeof data.filePath === 'string' ? data.filePath : null,
      fileName: typeof data.fileName === 'string' ? data.fileName : file.name,
    }
  }

  function setFilter<K extends keyof Filters>(key: K, value: Filters[K]) {
    setFilters((prev) => ({ ...prev, [key]: value }))
  }

  function openNew() {
    extractTokenRef.current += 1
    setForm(emptyLicenceForm())
    setFormFile(null)
    setFormError('')
    setExtracting(false)
    setExtractNotice('')
    setExtractError('')
    setCreating(true)
  }

  function closeNew() {
    extractTokenRef.current += 1
    setExtracting(false)
    setCreating(false)
  }

  async function extractFromFile(file: File) {
    const token = ++extractTokenRef.current
    const active = venueId()
    setExtracting(true)
    setExtractNotice('')
    setExtractError('')
    try {
      const fd = new FormData()
      fd.append('file', file)
      const r = await fetch(`/api/admin/licences/extract?venueId=${encodeURIComponent(active)}`, {
        method: 'POST',
        body: fd,
      })
      const data = await r.json().catch(() => ({}))
      if (token !== extractTokenRef.current) return
      if (!r.ok) {
        setExtractError(String(data.error ?? 'COULD NOT READ THE PDF').toUpperCase())
        return
      }
      const extraction = data.extraction as Partial<LicenceExtraction> | undefined
      if (!extraction || typeof extraction !== 'object') {
        setExtractError('COULD NOT READ THE PDF')
        return
      }
      // Match only a unique normalised name — ambiguous or missing stays blank.
      const staffMatch = matchUniqueLicenceOption(staffOptions, extraction.holderName)
      const typeMatch = matchUniqueLicenceOption(activeTypes(), extraction.licenceTypeName)
      // Prefill ONLY still-empty fields against the latest form state, so a
      // slow extract can never overwrite values typed while waiting.
      setForm((prev) => {
        const next = { ...prev }
        if (!prev.licenceNumber.trim() && typeof extraction.licenceNumber === 'string') {
          next.licenceNumber = extraction.licenceNumber
        }
        if (!prev.issuedOn && typeof extraction.issuedOn === 'string') {
          next.issuedOn = extraction.issuedOn
        }
        if (!prev.expiresOn && typeof extraction.expiresOn === 'string') {
          next.expiresOn = extraction.expiresOn
        }
        if (!prev.staffId && staffMatch) next.staffId = staffMatch.id
        if (!prev.licenceTypeId && typeMatch) next.licenceTypeId = typeMatch.id
        return next
      })
      setExtractNotice('READ FROM PDF — CHECK BEFORE SAVING')
    } catch {
      if (token === extractTokenRef.current) {
        setExtractError('COULD NOT CONNECT - ENTER THE DETAILS MANUALLY')
      }
    } finally {
      if (token === extractTokenRef.current) setExtracting(false)
    }
  }

  function handleNewFile(file: File | null) {
    setFormFile(file)
    setExtractNotice('')
    setExtractError('')
    if (!file) {
      extractTokenRef.current += 1
      setExtracting(false)
      return
    }
    void extractFromFile(file)
  }

  async function openImport() {
    if (!canEdit) return
    const active = venueId()
    setError('')
    if (!active) {
      setError('SELECT A VENUE IN THE LEFT PANEL')
      return
    }
    const r = await fetch(`/api/admin/import/licences?venueId=${encodeURIComponent(active)}`)
    if (!r.ok) {
      const j = await r.json().catch(() => null)
      setError(String(j?.error ?? 'COULD NOT OPEN THE IMPORTER').toUpperCase())
      return
    }
    setImportRefs(await r.json())
    setImportOpen(true)
  }

  async function submitNew() {
    if (!form.staffId) {
      setFormError('CHOOSE A STAFF MEMBER')
      return
    }
    if (!form.licenceTypeId) {
      setFormError('CHOOSE A LICENCE TYPE')
      return
    }
    setSaving(true)
    setFormError('')
    const r = await fetch('/api/admin/licences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId: venueId(),
        staffId: form.staffId,
        licenceTypeId: form.licenceTypeId,
        licenceNumber: form.licenceNumber,
        issuedOn: form.issuedOn || null,
        expiresOn: form.expiresOn || null,
        notes: form.notes,
      }),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setFormError(data.error ?? 'COULD NOT SAVE THE LICENCE')
      setSaving(false)
      return
    }
    if (formFile && data.licence?.id) {
      const upload = await uploadFile(data.licence.id, formFile)
      if (!upload.ok) {
        setSaving(false)
        closeNew()
        setNotice(`LICENCE SAVED — CERTIFICATE NOT UPLOADED: ${upload.error}`)
        await load()
        return
      }
    }
    setSaving(false)
    closeNew()
    setNotice('LICENCE RECORDED')
    await load()
  }

  function openDetail(row: LicenceRow) {
    setSelected(row)
    setEmailTemplateOpen(false)
    setEditingRow(false)
    setRowForm({
      staffId: row.staffId,
      licenceTypeId: row.licenceTypeId,
      licenceNumber: row.licenceNumber ?? '',
      issuedOn: row.issuedOn ?? '',
      expiresOn: row.expiresOn ?? '',
      notes: row.notes ?? '',
    })
    setRowError('')
    setConfirmDeleteRow(false)
  }

  async function saveRow() {
    if (!selected) return
    setRowBusy(true)
    setRowError('')
    const r = await fetch(`/api/admin/licences/${selected.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId: venueId(),
        licenceTypeId: rowForm.licenceTypeId,
        licenceNumber: rowForm.licenceNumber,
        issuedOn: rowForm.issuedOn || null,
        expiresOn: rowForm.expiresOn || null,
        notes: rowForm.notes,
      }),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setRowError(data.error ?? 'COULD NOT SAVE THE LICENCE')
      setRowBusy(false)
      return
    }
    setSelected(data.licence ?? null)
    setEditingRow(false)
    setRowBusy(false)
    setNotice('LICENCE UPDATED')
    await load()
  }

  async function deleteRow() {
    if (!selected) return
    setRowBusy(true)
    setRowError('')
    const r = await fetch(
      `/api/admin/licences/${selected.id}?venueId=${encodeURIComponent(venueId())}`,
      { method: 'DELETE' },
    )
    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      setRowError(data.error ?? 'COULD NOT DELETE THE LICENCE')
      setRowBusy(false)
      return
    }
    setSelected(null)
    setConfirmDeleteRow(false)
    setRowBusy(false)
    setNotice('LICENCE DELETED')
    await load()
  }

  async function attachToSelected(file: File) {
    if (!selected) return
    setRowBusy(true)
    setRowError('')
    const result = await uploadFile(selected.id, file)
    if (!result.ok) {
      setRowError(result.error)
      setRowBusy(false)
      return
    }
    setSelected({ ...selected, filePath: result.filePath, fileName: result.fileName })
    setRowBusy(false)
    setNotice('CERTIFICATE UPLOADED')
    await load()
  }

  async function removeAttachment() {
    if (!selected) return
    setRowBusy(true)
    setRowError('')
    const r = await fetch(
      `/api/admin/licences/${selected.id}/attachment?venueId=${encodeURIComponent(venueId())}`,
      { method: 'DELETE' },
    )
    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      setRowError(data.error ?? 'COULD NOT REMOVE THE CERTIFICATE')
      setRowBusy(false)
      return
    }
    setRowBusy(false)
    setSelected({ ...selected, filePath: null, fileName: null })
    setNotice('CERTIFICATE REMOVED FROM THE RECORD')
    await load()
  }

  function openTypes() {
    setTypesError('')
    setTypesNotice('')
    setTypeForm(emptyTypeForm())
    setTypesOpen(true)
    void loadTypes()
  }

  function editType(type: LicenceTypeRow) {
    setTypeForm({
      id: type.id,
      name: type.name,
      category: type.category,
      issuingAuthority: type.issuingAuthority ?? '',
      requiresExpiry: type.requiresExpiry,
      reminderDays: String(type.reminderDays),
      isActive: type.isActive,
    })
    setTypesError('')
    setTypesNotice('')
  }

  async function saveType() {
    if (!typeForm.name.trim()) {
      setTypesError('ADD A LICENCE TYPE NAME')
      return
    }
    setTypesBusy(true)
    setTypesError('')
    setTypesNotice('')
    const body = {
      venueId: venueId(),
      name: typeForm.name,
      category: typeForm.category,
      issuingAuthority: typeForm.issuingAuthority,
      requiresExpiry: typeForm.requiresExpiry,
      // A blank field means "use the default lead time" — not a zero-day
      // reminder. The server applies the same fallback.
      reminderDays:
        typeForm.reminderDays.trim() === '' ? 30 : Number(typeForm.reminderDays),
      isActive: typeForm.isActive,
    }
    const r = await fetch(
      typeForm.id ? `/api/admin/licence-types/${typeForm.id}` : '/api/admin/licence-types',
      {
        method: typeForm.id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    )
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setTypesError(data.error ?? 'COULD NOT SAVE THE LICENCE TYPE')
      setTypesBusy(false)
      return
    }
    setTypeForm(emptyTypeForm())
    setTypesBusy(false)
    await loadTypes()
    await load()
  }

  async function deleteType(type: LicenceTypeRow) {
    if (!confirm(`DELETE THE LICENCE TYPE "${type.name}"?`)) return
    setTypesBusy(true)
    setTypesError('')
    const r = await fetch(
      `/api/admin/licence-types/${type.id}?venueId=${encodeURIComponent(venueId())}`,
      { method: 'DELETE' },
    )
    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      setTypesError(data.error ?? 'COULD NOT DELETE THE LICENCE TYPE')
      setTypesBusy(false)
      return
    }
    setTypesBusy(false)
    await loadTypes()
  }

  async function addSuggestedTypes() {
    setTypesBusy(true)
    setTypesError('')
    setTypesNotice('')
    let added = 0
    let skipped = 0
    const failures: string[] = []
    for (const suggested of SUGGESTED_LICENCE_TYPES) {
      if (types.some((type) => type.name === suggested.name)) {
        skipped += 1
        continue
      }
      const r = await fetch('/api/admin/licence-types', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId: venueId(),
          name: suggested.name,
          category: suggested.category,
          issuingAuthority: suggested.issuingAuthority ?? '',
          requiresExpiry: true,
          reminderDays: suggested.reminderDays,
          isActive: true,
        }),
      })
      if (r.ok) {
        added += 1
      } else {
        const data = await r.json().catch(() => ({}))
        failures.push(`${suggested.name}: ${data.error ?? `HTTP ${r.status}`}`)
      }
    }
    setTypesBusy(false)
    await loadTypes()
    await load()
    if (failures.length > 0) {
      setTypesNotice(`ADDED ${added} / SKIPPED ${skipped} / FAILED ${failures.length}`)
      setTypesError(failures.join(' · '))
    } else {
      setTypesNotice(`ADDED ${added} / SKIPPED ${skipped}`)
    }
  }

  if (!canView) {
    return (
      <div className="border border-grey-mid p-6">
        <h2 className="font-mono text-lg font-bold uppercase tracking-widest">LICENCES</h2>
        <p className="font-mono text-xs uppercase text-grey-light mt-2">
          YOU DO NOT HAVE ACCESS TO THE STAFF LICENCE REGISTER.
        </p>
      </div>
    )
  }

  const activeVenueId = venueId()
  const pdfParams = new URLSearchParams()
  if (activeVenueId) pdfParams.set('venueId', activeVenueId)
  if (filters.staffId !== 'ALL') pdfParams.set('staffId', filters.staffId)
  if (filters.licenceTypeId !== 'ALL') pdfParams.set('licenceTypeId', filters.licenceTypeId)
  if (filters.status !== 'ALL') pdfParams.set('status', filters.status)
  if (venueLicenceType) pdfParams.set('venueLicenceType', venueLicenceType)
  const pdfHref = `/api/admin/licences/report/pdf?${pdfParams.toString()}`

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-mono text-lg font-bold uppercase tracking-widest">LICENCES</h2>
          <p className="font-mono text-xs text-grey-light mt-1 uppercase">
            STAFF CERTIFICATE REGISTER — EXPIRY TRACKING. RECORDS ONLY; THE APP DOES NOT VERIFY COMPLIANCE.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canEdit && (
            <Button size="sm" variant="ghost" onClick={() => void openImport()} disabled={!activeVenueId}>
              ⬆ IMPORT
            </Button>
          )}
          <a
            href={pdfHref}
            download
            className="font-mono text-xs font-semibold uppercase tracking-wider border border-grey-mid px-3 py-1.5 text-white hover:border-white transition-colors"
          >
            ⬇ PDF
          </a>
          {canEdit && (
            <Button size="sm" variant="ghost" onClick={openTypes}>
              MANAGE TYPES
            </Button>
          )}
          {canEdit && (
            <Button size="sm" onClick={openNew}>
              + NEW LICENCE
            </Button>
          )}
        </div>
      </div>

      <VenueLicencePanel
        role={role}
        sessionVenueId={sessionVenueId}
        defaultVenueId={defaultVenueId}
        canEdit={canEdit}
        typeFilter={venueLicenceType}
        onTypeFilterChange={setVenueLicenceType}
      />

      <DutyManagerChangesPanel
        role={role}
        sessionVenueId={sessionVenueId}
        defaultVenueId={defaultVenueId}
        canEdit={canEdit}
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { label: 'EXPIRED', value: summary?.expired ?? 0, tone: 'text-danger' },
          { label: 'EXPIRING', value: expiringCount, tone: 'text-[#FACC15]' },
          { label: 'VALID', value: summary?.valid ?? 0, tone: 'text-success' },
          { label: 'NO EXPIRY', value: summary?.noExpiry ?? 0, tone: 'text-white' },
        ].map((stat) => (
          <div key={stat.label} className="border border-grey-mid p-3">
            <div className="font-mono text-xs uppercase text-grey-light">{stat.label}</div>
            <div className={`font-mono text-lg ${stat.tone}`}>{stat.value}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[11rem]">
          <Select
            label="Person"
            aria-label="Person filter"
            value={filters.staffId}
            onChange={(e) => setFilter('staffId', e.target.value)}
            options={[
              { value: 'ALL', label: 'ALL STAFF' },
              ...staffOptions.map((person) => ({ value: person.id, label: person.name })),
            ]}
          />
        </div>
        <div className="min-w-[11rem]">
          <Select
            label="Type"
            aria-label="Type filter"
            value={filters.licenceTypeId}
            onChange={(e) => setFilter('licenceTypeId', e.target.value)}
            options={[
              { value: 'ALL', label: 'ALL TYPES' },
              ...typeOptions.map((type) => ({ value: type.id, label: type.name })),
            ]}
          />
        </div>
        <div className="min-w-[10rem]">
          <Select
            label="Status"
            aria-label="Status filter"
            value={filters.status}
            onChange={(e) => setFilter('status', e.target.value)}
            options={[
              { value: 'ALL', label: 'ALL STATUSES' },
              { value: 'EXPIRED', label: 'EXPIRED' },
              { value: 'EXPIRES_TODAY', label: 'EXPIRES TODAY' },
              { value: 'EXPIRING', label: 'EXPIRING' },
              { value: 'VALID', label: 'VALID' },
              { value: 'NO_EXPIRY', label: 'NO EXPIRY' },
            ]}
          />
        </div>
        <div className="min-w-[11rem]">
          <Select
            label="Sort"
            aria-label="Sort"
            value={sort}
            onChange={(e) => setSort(e.target.value as 'EXPIRY' | 'PERSON')}
            options={[
              { value: 'EXPIRY', label: 'EXPIRING SOONEST' },
              { value: 'PERSON', label: 'PERSON' },
            ]}
          />
        </div>
        <Button size="sm" variant="ghost" onClick={() => setFilters(EMPTY_FILTERS)}>
          CLEAR
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-3 font-mono text-xs uppercase text-grey-light">
        <span>
          {visible.length} LICENCE{visible.length === 1 ? '' : 'S'}
        </span>
        {summary && <span>· {summary.total} RECORDED</span>}
        {today && <span>· TODAY {describeLicenceDate(today)}</span>}
      </div>

      {notice && <p className="font-mono text-xs uppercase text-success">{notice}</p>}
      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : visible.length === 0 ? (
        <p className="font-mono text-xs text-grey-light">
          NO LICENCES MATCH THIS FILTER.{canEdit ? ' ADD ONE WITH + NEW LICENCE.' : ''}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border border-grey-mid">
            <thead>
              <tr className="border-b border-grey-mid">
                {['PERSON', 'TYPE', 'NUMBER', 'ISSUED', 'EXPIRES', 'DAYS LEFT', 'STATUS', 'PDF'].map((h) => (
                  <th key={h} className="px-3 py-2 font-mono text-xs uppercase text-grey-light text-left">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-grey-mid">
              {visible.map((row) => (
                <tr
                  key={row.id}
                  className="hover:bg-black/20 transition-colors cursor-pointer"
                  onClick={() => openDetail(row)}
                >
                  <td className="px-3 py-2 font-mono text-xs font-semibold uppercase text-white">
                    {row.staffActive ? row.staffName : `${row.staffName} (INACTIVE)`}
                  </td>
                  <td className="px-3 py-2">
                    <div className="font-mono text-xs uppercase text-white">{row.typeName}</div>
                    <div className="font-mono text-2xs uppercase text-grey-light">
                      {licenceCategoryLabel(row.typeCategory)}
                      {!row.writable ? ' · OTHER VENUE' : ''}
                    </div>
                  </td>
                  <td className="px-3 py-2 font-mono text-xs text-grey-light">{row.licenceNumber || '—'}</td>
                  <td className="px-3 py-2 font-mono text-xs text-grey-light">
                    {describeLicenceDate(row.issuedOn)}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs text-grey-light">
                    {describeLicenceDate(row.expiresOn)}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs text-grey-light">
                    {describeLicenceDaysLeft(row.daysLeft)}
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant={licenceStatusVariant(row.status)}>{licenceStatusLabel(row.status)}</Badge>
                  </td>
                  <td className="px-3 py-2">
                    {row.filePath ? (
                      <a
                        href={`/api/admin/licences/${row.id}/file?venueId=${encodeURIComponent(venueId())}&inline=1`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`Open certificate PDF for ${row.staffName}`}
                        className="font-mono text-xs uppercase text-accent hover:text-white transition-colors"
                      >
                        PDF ↗
                      </a>
                    ) : (
                      <span className="font-mono text-xs text-grey-light">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ── Detail / edit ─────────────────────────────────────────────── */}
      <Modal
        isOpen={!!selected}
        onClose={() => {
          setSelected(null)
          setEmailTemplateOpen(false)
        }}
        title={selected ? `${selected.typeName} — ${selected.staffName}` : 'LICENCE'}
        size="lg"
      >
        {selected && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={licenceStatusVariant(selected.status)}>
                {licenceStatusLabel(selected.status)}
              </Badge>
              <Badge>{licenceCategoryLabel(selected.typeCategory)}</Badge>
              {!selected.writable && <Badge variant="warning">RECORDED AT ANOTHER VENUE</Badge>}
              {!selected.staffActive && <Badge variant="danger">STAFF INACTIVE</Badge>}
            </div>

            {!editingRow ? (
              <div className="grid grid-cols-2 gap-3">
                {[
                  ['PERSON', selected.staffName],
                  ['TYPE', selected.typeName],
                  ['NUMBER', selected.licenceNumber || '—'],
                  ['ISSUED', describeLicenceDate(selected.issuedOn)],
                  ['EXPIRES', describeLicenceDate(selected.expiresOn)],
                  ['DAYS LEFT', describeLicenceDaysLeft(selected.daysLeft)],
                  ['VERIFIED BY', selected.verifiedByName || '—'],
                  ['CERTIFICATE', selected.fileName || '—'],
                ].map(([label, value]) => (
                  <div key={label}>
                    <div className="font-mono text-xs uppercase text-grey-light">{label}</div>
                    <div className="font-mono text-xs text-white break-words">{value}</div>
                  </div>
                ))}
                {selected.notes && (
                  <div className="col-span-2">
                    <div className="font-mono text-xs uppercase text-grey-light">NOTES</div>
                    <p className="font-mono text-xs text-white whitespace-pre-wrap">{selected.notes}</p>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <Select
                  label="Licence type"
                  aria-label="Licence type"
                  value={rowForm.licenceTypeId}
                  onChange={(e) => setRowForm((prev) => ({ ...prev, licenceTypeId: e.target.value }))}
                  options={typeOptions.map((type) => ({
                    value: type.id,
                    label: type.isActive ? type.name : `${type.name} (INACTIVE)`,
                  }))}
                />
                <Input
                  label="Licence number"
                  value={rowForm.licenceNumber}
                  onChange={(e) => setRowForm((prev) => ({ ...prev, licenceNumber: e.target.value }))}
                  placeholder="AS ISSUED"
                />
                <div className="grid grid-cols-2 gap-3">
                  <Input
                    label="Issued on"
                    type="date"
                    value={rowForm.issuedOn}
                    onChange={(e) => setRowForm((prev) => ({ ...prev, issuedOn: e.target.value }))}
                  />
                  <Input
                    label={requiresExpiry(rowForm.licenceTypeId) ? 'Expires on (required)' : 'Expires on (optional)'}
                    type="date"
                    value={rowForm.expiresOn}
                    onChange={(e) => setRowForm((prev) => ({ ...prev, expiresOn: e.target.value }))}
                  />
                </div>
                <Textarea
                  label="Notes"
                  value={rowForm.notes}
                  onChange={(e) => setRowForm((prev) => ({ ...prev, notes: e.target.value }))}
                  placeholder="Anything worth remembering about this certificate"
                />
                {rowError && <p className="font-mono text-xs uppercase text-danger">{rowError}</p>}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={saveRow} loading={rowBusy}>
                    SAVE
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setEditingRow(false)}
                    disabled={rowBusy}
                  >
                    CANCEL
                  </Button>
                </div>
              </div>
            )}

            {canEdit && selected.writable && (
              <div className="border-t border-grey-mid pt-3 space-y-2">
                <div className="font-mono text-xs uppercase tracking-wider text-grey-light">CERTIFICATE PDF</div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex">
                    <input
                      type="file"
                      accept="application/pdf"
                      aria-label="Upload certificate PDF"
                      className="font-mono text-xs text-grey-light file:mr-2 file:border file:border-grey-mid file:bg-transparent file:px-2 file:py-1 file:font-mono file:text-xs file:uppercase file:text-white hover:file:border-white"
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        if (file) void attachToSelected(file)
                        e.target.value = ''
                      }}
                    />
                  </label>
                  {selected.filePath && (
                    <Button size="sm" variant="danger" onClick={removeAttachment} disabled={rowBusy}>
                      REMOVE PDF
                    </Button>
                  )}
                </div>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  PDF ONLY, 25MB MAX. STORED PRIVATELY — ONLY MANAGERS WITH LICENCE ACCESS CAN OPEN IT.
                </p>
                {rowError && <p className="font-mono text-xs uppercase text-danger">{rowError}</p>}
              </div>
            )}

            {canEdit && selected.writable && (
              <div className="border-t border-grey-mid pt-3 space-y-2">
                {!editingRow && (
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => { setRowError(''); setEditingRow(true) }}>
                      EDIT
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => setConfirmDeleteRow(true)} disabled={rowBusy}>
                      DELETE
                    </Button>
                  </div>
                )}
                {confirmDeleteRow && (
                  <div className="border border-danger p-3 space-y-2">
                    <p className="font-mono text-xs uppercase text-danger">
                      DELETE THIS LICENCE? THE AUDIT ROW IS KEPT BUT IT DISAPPEARS FROM THE REGISTER. A RENEWAL
                      SHOULD BE ADDED AS A NEW LICENCE INSTEAD.
                    </p>
                    <div className="flex gap-2">
                      <Button size="sm" variant="danger" onClick={deleteRow} loading={rowBusy}>
                        YES, DELETE
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirmDeleteRow(false)} disabled={rowBusy}>
                        CANCEL
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="border-t border-grey-mid pt-3">
              <Button size="sm" variant="ghost" onClick={() => setEmailTemplateOpen(true)}>
                EMAIL TEMPLATE
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {emailTemplateOpen && selected && (
        <LicenceEmailTemplateModal
          licence={{
            staffName: selected.staffName,
            typeName: selected.typeName,
            licenceNumber: selected.licenceNumber,
            issuedOn: selected.issuedOn,
            expiresOn: selected.expiresOn,
          }}
          venue={venueInfo}
          notificationEmails={notificationEmails}
          onClose={() => setEmailTemplateOpen(false)}
        />
      )}

      {/* ── New licence ───────────────────────────────────────────────── */}
      <Modal isOpen={creating} onClose={closeNew} title="NEW LICENCE" size="lg">
        <div className="space-y-3">
          {activeTypes().length === 0 ? (
            <p className="font-mono text-xs uppercase text-warning">
              NO ACTIVE LICENCE TYPES YET. USE MANAGE TYPES → ADD SUGGESTED TYPES FIRST.
            </p>
          ) : null}
          <Select
            label="Staff member"
            aria-label="Staff member"
            value={form.staffId}
            onChange={(e) => setForm((prev) => ({ ...prev, staffId: e.target.value }))}
            placeholder="CHOOSE A PERSON"
            options={staffOptions.map((person) => ({ value: person.id, label: person.name }))}
          />
          <Select
            label="Licence type"
            aria-label="Licence type"
            value={form.licenceTypeId}
            onChange={(e) => setForm((prev) => ({ ...prev, licenceTypeId: e.target.value }))}
            placeholder="CHOOSE A TYPE"
            options={activeTypes().map((type) => ({ value: type.id, label: type.name }))}
          />
          <Input
            label="Licence number (optional)"
            aria-label="Licence number"
            value={form.licenceNumber}
            onChange={(e) => setForm((prev) => ({ ...prev, licenceNumber: e.target.value }))}
            placeholder="AS ISSUED — NOT UPPERCASED"
          />
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Issued on (optional)"
              aria-label="Issued on"
              type="date"
              value={form.issuedOn}
              onChange={(e) => setForm((prev) => ({ ...prev, issuedOn: e.target.value }))}
            />
            <Input
              label={
                form.licenceTypeId && !requiresExpiry(form.licenceTypeId)
                  ? 'Expires on (optional)'
                  : 'Expires on'
              }
              aria-label="Expires on"
              type="date"
              value={form.expiresOn}
              onChange={(e) => setForm((prev) => ({ ...prev, expiresOn: e.target.value }))}
            />
          </div>
          <Textarea
            label="Notes (optional)"
            value={form.notes}
            onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
            placeholder="Anything worth remembering about this certificate"
          />
          <div>
            <div className="font-mono text-xs uppercase text-grey-light tracking-wider mb-1">Certificate PDF (optional)</div>
            <input
              type="file"
              accept="application/pdf"
              aria-label="Certificate PDF"
              className="font-mono text-xs text-grey-light file:mr-2 file:border file:border-grey-mid file:bg-transparent file:px-2 file:py-1 file:font-mono file:text-xs file:uppercase file:text-white hover:file:border-white"
              onChange={(e) => {
                handleNewFile(e.target.files?.[0] ?? null)
              }}
            />
            <p className="font-mono text-2xs uppercase text-grey-light mt-1">
              PDF ONLY, 25MB MAX. STORED PRIVATELY. PICKING A PDF READS THE DETAILS FOR REVIEW — NOTHING IS SAVED UNTIL SAVE LICENCE.
            </p>
            {extracting && (
              <p className="font-mono text-2xs uppercase text-grey-light mt-1 loading-cursor">READING PDF</p>
            )}
            {extractNotice && (
              <div className="border border-warning p-2 mt-2 font-mono text-xs uppercase text-warning">
                {extractNotice}
              </div>
            )}
            {extractError && (
              <p className="font-mono text-xs uppercase text-danger mt-2">{extractError}</p>
            )}
          </div>
          {formError && <p className="font-mono text-xs uppercase text-danger">{formError}</p>}
          <div className="border-t border-grey-mid pt-3 flex gap-2">
            <Button size="sm" onClick={submitNew} loading={saving}>
              SAVE LICENCE
            </Button>
            <Button size="sm" variant="ghost" onClick={closeNew} disabled={saving}>
              CANCEL
            </Button>
          </div>
        </div>
      </Modal>

      {importOpen && importRefs && (
        <ImportModal<LicenceImportValues>
          title="IMPORT STAFF LICENCES"
          prompt={buildLicenceImportPrompt({ venueName: venueInfo.name ?? undefined })}
          existing={licenceImportRefsToExisting(importRefs)}
          endpoint="/api/admin/import/licences"
          venueId={activeVenueId}
          fields={[
            { key: 'licenceNumber', label: 'Licence number', placeholder: 'AS ISSUED' },
            { key: 'issuedOn', label: 'Issued on', placeholder: 'YYYY-MM-DD' },
            { key: 'expiresOn', label: 'Expires on', placeholder: 'YYYY-MM-DD' },
            { key: 'notes', label: 'Notes', kind: 'textarea' },
          ]}
          renderSummary={licenceImportRowSummary}
          parse={(text, existing) => {
            const parsed = parseLicenceImportAnswer(text)
            if ('error' in parsed) return parsed
            let rows = matchLicenceImportRows(parsed.rows, existing)
            rows = resolveLicenceImportRefs(rows, importRefs)
            return { rows, issues: collectLicenceImportIssues(rows) }
          }}
          onClose={() => setImportOpen(false)}
          onImported={() => {
            void load()
          }}
        />
      )}

      {/* ── Manage types ──────────────────────────────────────────────── */}
      <Drawer isOpen={typesOpen} onClose={() => setTypesOpen(false)} title="MANAGE LICENCE TYPES" width="lg">
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={addSuggestedTypes} disabled={typesBusy}>
              ADD SUGGESTED TYPES
            </Button>
            <Button size="sm" onClick={() => setTypeForm(emptyTypeForm())} disabled={typesBusy}>
              + NEW TYPE
            </Button>
          </div>
          <p className="font-mono text-2xs uppercase text-grey-light">
            PLAIN CERTIFICATE LABELS. THE APP RECORDS WHAT YOU ENTER — IT DOES NOT VERIFY LEGAL COMPLIANCE.
          </p>

          <div className="space-y-2">
            {types.length === 0 ? (
              <p className="font-mono text-xs text-grey-light">NO LICENCE TYPES YET.</p>
            ) : (
              types.map((type) => (
                <div key={type.id} className="border border-grey-mid p-3 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold uppercase text-white">{type.name}</span>
                      <Badge>{licenceCategoryLabel(type.category)}</Badge>
                      {!type.isActive && <Badge variant="warning">INACTIVE</Badge>}
                    </div>
                    <div className="font-mono text-2xs uppercase text-grey-light mt-1">
                      {type.issuingAuthority ? `${type.issuingAuthority} · ` : ''}
                      {type.requiresExpiry ? `EXPIRY REQUIRED · ${type.reminderDays} DAY REMINDER` : 'NO EXPIRY'}
                      {` · ${type.licenceCount} LICENCE${type.licenceCount === 1 ? '' : 'S'}`}
                    </div>
                  </div>
                  <div className="flex gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => editType(type)}
                      className="font-mono text-xs uppercase text-grey-light hover:text-white transition-colors"
                    >
                      EDIT
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteType(type)}
                      className="font-mono text-xs uppercase text-grey-light hover:text-danger transition-colors"
                    >
                      DELETE
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="border border-grey-mid p-3 space-y-3">
            <div className="font-mono text-xs uppercase tracking-wider text-grey-light">
              {typeForm.id ? 'EDIT TYPE' : 'NEW TYPE'}
            </div>
            <Input
              label="Name (stored ALL CAPS)"
              aria-label="Type name"
              value={typeForm.name}
              onChange={(e) => setTypeForm((prev) => ({ ...prev, name: e.target.value }))}
              placeholder="E.G. NZ MANAGERS CERTIFICATE"
            />
            <div className="grid grid-cols-2 gap-3">
              <Select
                label="Category"
                value={typeForm.category}
                onChange={(e) => setTypeForm((prev) => ({ ...prev, category: e.target.value }))}
                options={LICENCE_CATEGORIES.map((c) => ({ value: c.key, label: c.label }))}
              />
              <Input
                label="Issuing authority (optional)"
                value={typeForm.issuingAuthority}
                onChange={(e) => setTypeForm((prev) => ({ ...prev, issuingAuthority: e.target.value }))}
                placeholder="AS WRITTEN ON THE CERTIFICATE"
              />
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <Input
                label="Reminder days"
                type="number"
                min="0"
                max="365"
                value={typeForm.reminderDays}
                onChange={(e) => setTypeForm((prev) => ({ ...prev, reminderDays: e.target.value }))}
              />
              <label className="flex items-center gap-2 font-mono text-xs uppercase text-grey-light cursor-pointer pb-2">
                <input
                  type="checkbox"
                  checked={typeForm.requiresExpiry}
                  onChange={(e) => setTypeForm((prev) => ({ ...prev, requiresExpiry: e.target.checked }))}
                  className="accent-white"
                />
                REQUIRES AN EXPIRY DATE
              </label>
              <label className="flex items-center gap-2 font-mono text-xs uppercase text-grey-light cursor-pointer pb-2">
                <input
                  type="checkbox"
                  checked={typeForm.isActive}
                  onChange={(e) => setTypeForm((prev) => ({ ...prev, isActive: e.target.checked }))}
                  className="accent-white"
                />
                ACTIVE
              </label>
            </div>
            {typesNotice && <p className="font-mono text-xs uppercase text-success">{typesNotice}</p>}
            {typesError && <p className="font-mono text-xs uppercase text-danger">{typesError}</p>}
            <div className="flex gap-2">
              <Button size="sm" onClick={saveType} loading={typesBusy}>
                {typeForm.id ? 'SAVE TYPE' : 'ADD TYPE'}
              </Button>
              {typeForm.id && (
                <Button size="sm" variant="ghost" onClick={() => setTypeForm(emptyTypeForm())} disabled={typesBusy}>
                  CANCEL EDIT
                </Button>
              )}
            </div>
          </div>
        </div>
      </Drawer>
    </div>
  )
}
