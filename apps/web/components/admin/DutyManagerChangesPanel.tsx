'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import { getActiveVenueId } from '@/lib/active-venue'
import { formatDateDMY, localDayKey } from '@/lib/date-nav'
import {
  MANAGER_CHANGE_KINDS,
  buildManagerChangeEmail,
  deriveDutyManagerStates,
  dutyManagerStateLabel,
  managerChangeKindLabel,
  managerChangeRequiresEffectiveTo,
  type ManagerChangeKind,
  type ManagerChangeRecipient,
  type NotificationDeadlineStatus,
} from '@/lib/manager-changes'

interface ManagerChangeNotification {
  recipient: ManagerChangeRecipient
  notifiedAt: string | null
  notifiedByName: string | null
  method: string | null
  reference: string | null
  note: string | null
}

interface ManagerChangeRow {
  id: string
  venueId: string
  staffId: string
  staffName: string
  staffActive: boolean
  kind: ManagerChangeKind
  effectiveFrom: string
  effectiveTo: string | null
  replacedStaffId: string | null
  replacedStaffName: string | null
  replacesName: string | null
  reason: string | null
  licenceId: string | null
  certificateNumber: string | null
  certificateExpiry: string | null
  notes: string | null
  recordedByName: string | null
  createdAt: string
  notifications: ManagerChangeNotification[]
  outstanding: ManagerChangeRecipient[]
  deadline: string | null
  deadlineStatus: NotificationDeadlineStatus
  deadlineLabel: string
  /** Edit-gated detail only — never present in the list payload. */
  dateOfBirth?: string | null
  residentialAddress?: string | null
}

interface StaffOption {
  id: string
  name: string
}

interface LicenceOption {
  id: string
  staffId: string
  label: string
}

interface ChangeForm {
  kind: ManagerChangeKind
  staffId: string
  effectiveFrom: string
  effectiveTo: string
  replacedStaffId: string
  replacesName: string
  reason: string
  licenceId: string
  certificateNumber: string
  certificateExpiry: string
  dateOfBirth: string
  residentialAddress: string
  notes: string
}

function emptyForm(): ChangeForm {
  return {
    kind: 'NEW_CERTIFICATE_HOLDER',
    staffId: '',
    effectiveFrom: '',
    effectiveTo: '',
    replacedStaffId: '',
    replacesName: '',
    reason: '',
    licenceId: '',
    certificateNumber: '',
    certificateExpiry: '',
    dateOfBirth: '',
    residentialAddress: '',
    notes: '',
  }
}

function formFromRow(row: ManagerChangeRow): ChangeForm {
  return {
    kind: row.kind,
    staffId: row.staffId,
    effectiveFrom: row.effectiveFrom ?? '',
    effectiveTo: row.effectiveTo ?? '',
    replacedStaffId: row.replacedStaffId ?? '',
    replacesName: row.replacesName ?? '',
    reason: row.reason ?? '',
    licenceId: row.licenceId ?? '',
    certificateNumber: row.certificateNumber ?? '',
    certificateExpiry: row.certificateExpiry ?? '',
    dateOfBirth: row.dateOfBirth ?? '',
    residentialAddress: row.residentialAddress ?? '',
    notes: row.notes ?? '',
  }
}

function describeDate(key: string | null | undefined): string {
  if (!key) return '—'
  return formatDateDMY(key.slice(0, 10))
}

function describeDateTime(iso: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const day = `${String(date.getDate()).padStart(2, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${date.getFullYear()}`
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return `${day} ${time}`
}

function deadlineVariant(status: NotificationDeadlineStatus): 'default' | 'success' | 'warning' | 'danger' {
  switch (status) {
    case 'OVERDUE':
      return 'danger'
    case 'DUE':
      return 'warning'
    default:
      return 'success'
  }
}

export interface DutyManagerChangesPanelProps {
  role: string
  sessionVenueId: string
  defaultVenueId?: string
  /** `team.licences.edit` — record/edit/delete/notify writes. */
  canEdit: boolean
}

/**
 * Duty manager changes section on Team → LICENCES (#418 Phase 1 + #434 PR A).
 * Records the management-change events, derives who is currently a duty
 * manager, tracks the DLC / police notifications and the 2-working-day
 * deadline, downloads the prefilled council Notice of Management Change PDF
 * and offers a copyable email template. Nothing is sent automatically; the
 * downloaded form is attached to the email manually.
 */
export function DutyManagerChangesPanel({
  role,
  sessionVenueId,
  defaultVenueId,
  canEdit,
}: DutyManagerChangesPanelProps) {
  const searchParams = useSearchParams()
  const [items, setItems] = useState<ManagerChangeRow[]>([])
  const [staffOptions, setStaffOptions] = useState<StaffOption[]>([])
  const [licenceOptions, setLicenceOptions] = useState<LicenceOption[]>([])
  const [notificationEmails, setNotificationEmails] = useState<{
    dlc: string | null
    police: string | null
  }>({ dlc: null, police: null })
  const [venueInfo, setVenueInfo] = useState<{
    name: string | null
    address: string | null
  }>({ name: null, address: null })
  const [today, setToday] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [filter, setFilter] = useState<'ALL' | 'OUTSTANDING' | 'OVERDUE'>('ALL')

  /** The `?change=` deep link already opened in this mount (never reopen). */
  const deepLinkHandled = useRef<string | null>(null)
  const deepLink = searchParams.get('change')

  const [selected, setSelected] = useState<ManagerChangeRow | null>(null)
  const [editingRow, setEditingRow] = useState(false)
  const [detailBusy, setDetailBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [rowBusy, setRowBusy] = useState(false)
  const [rowError, setRowError] = useState('')

  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState<ChangeForm>(emptyForm)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)

  const [notifyTarget, setNotifyTarget] = useState<ManagerChangeRecipient | null>(null)
  const [notifyForm, setNotifyForm] = useState({ method: 'EMAIL', reference: '', note: '' })
  const [notifyError, setNotifyError] = useState('')
  const [notifyBusy, setNotifyBusy] = useState(false)

  const [emailRecipient, setEmailRecipient] = useState<ManagerChangeRecipient>('DLC')
  const [copied, setCopied] = useState<'subject' | 'body' | null>(null)
  const [copyError, setCopyError] = useState('')

  const [councilBusy, setCouncilBusy] = useState(false)
  const [councilError, setCouncilError] = useState('')
  const [councilMissing, setCouncilMissing] = useState<string[]>([])
  const [councilNotice, setCouncilNotice] = useState('')

  function venueId(): string {
    return getActiveVenueId(role, sessionVenueId, defaultVenueId)
  }

  async function load() {
    const active = venueId()
    const params = new URLSearchParams()
    if (active) params.set('venueId', active)
    const r = await fetch(`/api/admin/manager-changes?${params.toString()}`)
    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      setError(
        r.status === 403
          ? 'YOU DO NOT HAVE ACCESS TO DUTY MANAGER CHANGES'
          : String(data?.error ?? 'COULD NOT LOAD DUTY MANAGER CHANGES').toUpperCase(),
      )
      setItems([])
      setLoading(false)
      return
    }
    const data = await r.json().catch(() => ({}))
    setItems(Array.isArray(data.items) ? (data.items as ManagerChangeRow[]) : [])
    setStaffOptions(Array.isArray(data.staffOptions) ? (data.staffOptions as StaffOption[]) : [])
    setLicenceOptions(Array.isArray(data.licenceOptions) ? (data.licenceOptions as LicenceOption[]) : [])
    setToday(typeof data.today === 'string' ? data.today : localDayKey())
    const emails =
      data.notificationEmails && typeof data.notificationEmails === 'object'
        ? (data.notificationEmails as Record<string, unknown>)
        : {}
    setNotificationEmails({
      dlc: typeof emails.dlc === 'string' ? emails.dlc : null,
      police: typeof emails.police === 'string' ? emails.police : null,
    })
    const venue =
      data.venue && typeof data.venue === 'object' ? (data.venue as Record<string, unknown>) : {}
    setVenueInfo({
      name: typeof venue.name === 'string' ? venue.name : null,
      address: typeof venue.address === 'string' ? venue.address : null,
    })
    setError('')
    setLoading(false)
  }

  useEffect(() => {
    void load()
    // The venue is fixed for the life of the panel (same pattern as the
    // licence register and venue licence panels).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Deep link from the calendar day modal (`?tab=licences&change=<id>`): open
  // the change ONCE per deep link. Closing the modal must not reopen it on the
  // next list reload; a different `?change=` (new navigation) opens again;
  // unknown/soft-deleted/cross-venue ids silently no-op.
  useEffect(() => {
    if (!deepLink || loading) return
    if (deepLinkHandled.current === deepLink) return
    const row = items.find((item) => item.id === deepLink)
    if (row) {
      deepLinkHandled.current = deepLink
      openDetail(row)
    }
  }, [deepLink, items, loading])

  const visible = useMemo(() => {
    return items.filter((row) => {
      if (filter === 'OUTSTANDING') return row.outstanding.length > 0
      if (filter === 'OVERDUE') return row.outstanding.length > 0 && row.deadlineStatus === 'OVERDUE'
      return true
    })
  }, [items, filter])

  const states = useMemo(
    () => deriveDutyManagerStates(items, today || localDayKey()),
    [items, today],
  )

  const outstandingCount = items.filter((row) => row.outstanding.length > 0).length
  const overdueCount = items.filter((row) => row.deadlineStatus === 'OVERDUE').length

  function openNew() {
    setForm(emptyForm())
    setFormError('')
    setCreating(true)
  }

  function closeNew() {
    setCreating(false)
  }

  function openDetail(row: ManagerChangeRow) {
    setSelected(row)
    setEditingRow(false)
    setDetailBusy(false)
    setConfirmDelete(false)
    setRowError('')
    setNotifyTarget(null)
    setNotifyError('')
    setEmailRecipient('DLC')
    setCopied(null)
    setCopyError('')
    setCouncilBusy(false)
    setCouncilError('')
    setCouncilMissing([])
    setCouncilNotice('')
  }

  async function startEdit() {
    if (!selected) return
    setDetailBusy(true)
    setRowError('')
    const active = venueId()
    const params = new URLSearchParams()
    if (active) params.set('venueId', active)
    const r = await fetch(`/api/admin/manager-changes/${selected.id}?${params.toString()}`)
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setRowError(String(data?.error ?? 'COULD NOT LOAD THE CHANGE').toUpperCase())
      setDetailBusy(false)
      return
    }
    const detail = ({ ...selected, ...(data.change ?? {}) } as ManagerChangeRow)
    setSelected(detail)
    setForm(formFromRow(detail))
    setEditingRow(true)
    setDetailBusy(false)
  }

  function formBody(editingId: string | null): Record<string, unknown> {
    const body: Record<string, unknown> = {
      venueId: venueId(),
      kind: form.kind,
      staffId: form.staffId,
      effectiveFrom: form.effectiveFrom,
      effectiveTo: form.effectiveTo || null,
      replacedStaffId: form.replacedStaffId || null,
      replacesName: form.replacesName,
      reason: form.reason,
      licenceId: form.licenceId || null,
      certificateNumber: form.certificateNumber,
      certificateExpiry: form.certificateExpiry || null,
      notes: form.notes,
    }
    // Sensitive fields are only edited on an existing change; the create form
    // never sends them.
    if (editingId) {
      body.dateOfBirth = form.dateOfBirth || null
      body.residentialAddress = form.residentialAddress
    }
    return body
  }

  async function submitNew() {
    if (!form.staffId) {
      setFormError('CHOOSE A STAFF MEMBER')
      return
    }
    if (!form.effectiveFrom) {
      setFormError('CHOOSE AN EFFECTIVE DATE')
      return
    }
    setSaving(true)
    setFormError('')
    const r = await fetch('/api/admin/manager-changes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(formBody(null)),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setFormError(String(data?.error ?? 'COULD NOT SAVE THE CHANGE').toUpperCase())
      setSaving(false)
      return
    }
    setSaving(false)
    closeNew()
    setNotice('CHANGE RECORDED')
    await load()
  }

  async function saveEdit() {
    if (!selected) return
    setSaving(true)
    setFormError('')
    const r = await fetch(`/api/admin/manager-changes/${selected.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(formBody(selected.id)),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setFormError(String(data?.error ?? 'COULD NOT SAVE THE CHANGE').toUpperCase())
      setSaving(false)
      return
    }
    setSaving(false)
    setEditingRow(false)
    if (data.change) setSelected(data.change as ManagerChangeRow)
    setNotice('CHANGE UPDATED')
    await load()
  }

  async function deleteChange() {
    if (!selected) return
    setRowBusy(true)
    setRowError('')
    const r = await fetch(
      `/api/admin/manager-changes/${selected.id}?venueId=${encodeURIComponent(venueId())}`,
      { method: 'DELETE' },
    )
    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      setRowError(String(data?.error ?? 'COULD NOT DELETE THE CHANGE').toUpperCase())
      setRowBusy(false)
      return
    }
    setSelected(null)
    setConfirmDelete(false)
    setRowBusy(false)
    setNotice('CHANGE DELETED')
    await load()
  }

  function openNotify(recipient: ManagerChangeRecipient) {
    setNotifyTarget(recipient)
    setNotifyForm({ method: 'EMAIL', reference: '', note: '' })
    setNotifyError('')
  }

  async function submitNotify() {
    if (!selected || !notifyTarget) return
    setNotifyBusy(true)
    setNotifyError('')
    const recipient = notifyTarget
    const r = await fetch(`/api/admin/manager-changes/${selected.id}/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId: venueId(),
        recipient,
        method: notifyForm.method,
        reference: notifyForm.reference,
        note: notifyForm.note,
      }),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setNotifyError(String(data?.error ?? 'COULD NOT RECORD THE NOTIFICATION').toUpperCase())
      setNotifyBusy(false)
      return
    }
    setNotifyBusy(false)
    setNotifyTarget(null)
    if (data.change) setSelected(data.change as ManagerChangeRow)
    setNotice(`${recipient} NOTIFIED`)
    await load()
  }

  async function downloadCouncilForm() {
    if (!selected) return
    setCouncilBusy(true)
    setCouncilError('')
    setCouncilMissing([])
    setCouncilNotice('')
    const active = venueId()
    const params = new URLSearchParams()
    if (active) params.set('venueId', active)
    try {
      const r = await fetch(
        `/api/admin/manager-changes/${selected.id}/notice.pdf?${params.toString()}`,
      )
      if (!r.ok) {
        const data = await r.json().catch(() => ({}))
        if (
          r.status === 422 &&
          data?.error === 'MISSING FORM FIELDS' &&
          Array.isArray(data?.missing)
        ) {
          setCouncilMissing(data.missing.map((label: unknown) => String(label)))
        } else {
          setCouncilError(
            String(data?.error ?? 'COULD NOT DOWNLOAD THE COUNCIL FORM').toUpperCase(),
          )
        }
        setCouncilBusy(false)
        return
      }
      const blob = await r.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const disposition = r.headers.get('Content-Disposition') ?? ''
      const match = disposition.match(/filename="(.+)"/)
      // pdf-download-ok: council form download for manual email attachment
      a.download = match?.[1] ?? 'notice-of-management-change.pdf'
      a.click()
      URL.revokeObjectURL(url)
      setCouncilNotice('COUNCIL FORM DOWNLOADED')
    } catch {
      setCouncilError('COULD NOT DOWNLOAD THE COUNCIL FORM')
    }
    setCouncilBusy(false)
  }

  async function copyText(value: string, which: 'subject' | 'body') {
    setCopyError('')
    try {
      await navigator.clipboard.writeText(value)
      setCopied(which)
      setTimeout(() => setCopied((current) => (current === which ? null : current)), 1500)
    } catch {
      setCopyError('COULD NOT COPY - SELECT THE TEXT MANUALLY')
    }
  }

  const selectedEmail = useMemo(() => {
    if (!selected) return null
    return buildManagerChangeEmail({
      recipient: emailRecipient,
      change: {
        kind: selected.kind,
        staffName: selected.staffName,
        effectiveFrom: selected.effectiveFrom,
        effectiveTo: selected.effectiveTo,
        replacedStaffName: selected.replacedStaffName,
        replacesName: selected.replacesName,
        reason: selected.reason,
        certificateNumber: selected.certificateNumber,
        certificateExpiry: selected.certificateExpiry,
      },
      venue: venueInfo,
      emails: notificationEmails,
    })
  }, [selected, emailRecipient, venueInfo, notificationEmails])

  const linkedLicenceLabel = (licenceId: string | null): string => {
    if (!licenceId) return '—'
    return licenceOptions.find((option) => option.id === licenceId)?.label ?? 'LINKED LICENCE'
  }

  function notificationFor(recipient: ManagerChangeRecipient): ManagerChangeNotification | null {
    if (!selected) return null
    const row = selected.notifications.find((n) => n.recipient === recipient && n.notifiedAt)
    return row ?? null
  }

  function renderFormFields(editingExisting: boolean) {
    const needsEnd = managerChangeRequiresEffectiveTo(form.kind)
    const optionsStaff =
      form.staffId && !staffOptions.some((person) => person.id === form.staffId)
        ? [...staffOptions, { id: form.staffId, name: selected?.staffName ?? 'CURRENT STAFF' }]
        : staffOptions
    const staffLicenceOptions = licenceOptions.filter((option) => option.staffId === form.staffId)
    return (
      <div className="space-y-3">
        <Select
          label="Change type"
          aria-label="Change type"
          value={form.kind}
          onChange={(e) => setForm((prev) => ({ ...prev, kind: e.target.value as ManagerChangeKind }))}
          options={MANAGER_CHANGE_KINDS.map((kind) => ({ value: kind.key, label: kind.label }))}
        />
        <Select
          label="Staff member"
          aria-label="Staff member"
          value={form.staffId}
          disabled={editingExisting}
          onChange={(e) => setForm((prev) => ({ ...prev, staffId: e.target.value, licenceId: '' }))}
          placeholder="CHOOSE A PERSON"
          options={optionsStaff.map((person) => ({ value: person.id, label: person.name }))}
        />
        <div className="grid grid-cols-2 gap-3">
          <Input
            label="Effective from"
            aria-label="Effective from"
            type="date"
            value={form.effectiveFrom}
            onChange={(e) => setForm((prev) => ({ ...prev, effectiveFrom: e.target.value }))}
          />
          <Input
            label={needsEnd ? 'Effective to (required)' : 'Effective to (optional)'}
            aria-label="Effective to"
            type="date"
            value={form.effectiveTo}
            onChange={(e) => setForm((prev) => ({ ...prev, effectiveTo: e.target.value }))}
          />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Select
            label="Replacing staff member (optional)"
            aria-label="Replacing staff member"
            value={form.replacedStaffId}
            onChange={(e) => setForm((prev) => ({ ...prev, replacedStaffId: e.target.value }))}
            options={[
              { value: '', label: 'NONE' },
              ...staffOptions.map((person) => ({ value: person.id, label: person.name })),
            ]}
          />
          <Input
            label="Replacing name (optional)"
            aria-label="Replacing name"
            value={form.replacesName}
            onChange={(e) => setForm((prev) => ({ ...prev, replacesName: e.target.value }))}
            placeholder="WHO THEY ARE REPLACING"
          />
        </div>
        <Textarea
          label={needsEnd ? 'Reason (required)' : 'Reason (optional)'}
          aria-label="Reason"
          value={form.reason}
          onChange={(e) => setForm((prev) => ({ ...prev, reason: e.target.value }))}
        />
        {form.staffId ? (
          <Select
            label="Linked licence (optional)"
            aria-label="Linked licence"
            value={form.licenceId}
            onChange={(e) => setForm((prev) => ({ ...prev, licenceId: e.target.value }))}
            options={[
              { value: '', label: 'NO LINKED LICENCE' },
              ...staffLicenceOptions.map((option) => ({ value: option.id, label: option.label })),
            ]}
          />
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <Input
            label="Certificate number (optional)"
            aria-label="Certificate number"
            value={form.certificateNumber}
            onChange={(e) => setForm((prev) => ({ ...prev, certificateNumber: e.target.value }))}
            placeholder="AS ISSUED"
          />
          <Input
            label="Certificate expiry (optional)"
            aria-label="Certificate expiry"
            type="date"
            value={form.certificateExpiry}
            onChange={(e) => setForm((prev) => ({ ...prev, certificateExpiry: e.target.value }))}
          />
        </div>
        {editingExisting ? (
          <div className="border border-grey-mid p-3 space-y-3">
            <p className="font-mono text-2xs uppercase text-grey-light">
              DATE OF BIRTH AND RESIDENTIAL ADDRESS ARE PRIVATE — ONLY RETURNED TO EDITORS AND NEVER SHOWN IN THE
              CHANGE LIST.
            </p>
            <Input
              label="Date of birth (private)"
              aria-label="Date of birth"
              type="date"
              value={form.dateOfBirth}
              onChange={(e) => setForm((prev) => ({ ...prev, dateOfBirth: e.target.value }))}
            />
            <Input
              label="Residential address (private)"
              aria-label="Residential address"
              value={form.residentialAddress}
              onChange={(e) => setForm((prev) => ({ ...prev, residentialAddress: e.target.value }))}
              placeholder="STREET, SUBURB, CITY"
            />
          </div>
        ) : null}
        <Textarea
          label="Notes (optional)"
          aria-label="Notes"
          value={form.notes}
          onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
        />
        {formError && <p className="font-mono text-xs uppercase text-danger">{formError}</p>}
      </div>
    )
  }

  return (
    <div className="border border-grey-mid p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-mono text-lg font-bold uppercase tracking-widest">DUTY MANAGERS / CHANGES</h2>
          <p className="font-mono text-xs text-grey-light uppercase mt-1">
            NOTICE OF MANAGEMENT CHANGE (SALE AND SUPPLY OF ALCOHOL ACT 2012, s.231) — RECORDS ONLY; NOTHING IS SENT
            AUTOMATICALLY.
          </p>
        </div>
        {canEdit && (
          <Button size="sm" onClick={openNew} disabled={loading}>
            + NEW CHANGE
          </Button>
        )}
      </div>

      {notice && <p className="font-mono text-xs uppercase text-success">{notice}</p>}
      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

      {/* ── Current appointments / employment state ─────────────────── */}
      <div className="space-y-2">
        <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">CURRENT DUTY MANAGERS</h3>
        {loading ? (
          <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
        ) : states.length === 0 ? (
          <p className="font-mono text-xs text-grey-light">NO DUTY MANAGERS RECORDED YET.</p>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
            {states.map((state) => (
              <div key={state.staffId} className="border border-grey-mid p-3 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-semibold uppercase text-white">{state.staffName}</span>
                  <Badge variant={state.stillEmployed ? 'success' : state.status === 'TERMINATED' ? 'danger' : 'default'}>
                    {dutyManagerStateLabel(state.status)}
                  </Badge>
                </div>
                <div className="font-mono text-2xs uppercase text-grey-light">
                  {state.stillEmployed
                    ? 'STILL EMPLOYED AS DUTY MANAGER'
                    : state.status === 'TERMINATED' && state.terminatedOn
                      ? `LEFT ${describeDate(state.terminatedOn)}`
                      : 'NOT CURRENTLY APPOINTED'}
                </div>
                <div className="font-mono text-2xs uppercase text-grey-light">
                  {managerChangeKindLabel(state.kind)}
                  {state.effectiveFrom ? ` · FROM ${describeDate(state.effectiveFrom)}` : ''}
                  {state.effectiveTo ? ` · TO ${describeDate(state.effectiveTo)}` : ''}
                  {state.certificateNumber ? ` · CERT ${state.certificateNumber}` : ''}
                  {state.certificateExpiry ? ` · EXPIRES ${describeDate(state.certificateExpiry)}` : ''}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── Change history ─────────────────────────────────────────── */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">CHANGE HISTORY</h3>
          <div className="min-w-[13rem]">
            <Select
              label="Change filter"
              aria-label="Change filter"
              value={filter}
              onChange={(e) => setFilter(e.target.value as 'ALL' | 'OUTSTANDING' | 'OVERDUE')}
              options={[
                { value: 'ALL', label: 'ALL CHANGES' },
                { value: 'OUTSTANDING', label: 'OUTSTANDING NOTIFICATIONS' },
                { value: 'OVERDUE', label: 'OVERDUE DEADLINES' },
              ]}
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3 font-mono text-xs uppercase text-grey-light">
          <span>
            {visible.length} CHANGE{visible.length === 1 ? '' : 'S'}
          </span>
          <span>· {outstandingCount} OUTSTANDING</span>
          <span>· {overdueCount} OVERDUE</span>
          {today && <span>· TODAY {describeDate(today)}</span>}
        </div>

        {loading ? (
          <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
        ) : visible.length === 0 ? (
          <p className="font-mono text-xs text-grey-light">
            NO DUTY MANAGER CHANGES MATCH THIS FILTER.{canEdit ? ' ADD ONE WITH + NEW CHANGE.' : ''}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border border-grey-mid">
              <thead>
                <tr className="border-b border-grey-mid">
                  {['MANAGER', 'CHANGE', 'EFFECTIVE', 'REPLACES', 'CERTIFICATE', 'NOTIFICATIONS', 'DEADLINE'].map((h) => (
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
                    <td className="px-3 py-2 font-mono text-xs uppercase text-white">
                      {managerChangeKindLabel(row.kind)}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-grey-light">
                      {describeDate(row.effectiveFrom)}
                      {row.effectiveTo ? ` → ${describeDate(row.effectiveTo)}` : ''}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-grey-light">
                      {row.replacedStaffName ?? row.replacesName ?? '—'}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-grey-light">
                      {row.certificateNumber || '—'}
                      {row.certificateExpiry ? (
                        <div className="font-mono text-2xs uppercase text-grey-light">
                          EXP {describeDate(row.certificateExpiry)}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        {(['DLC', 'POLICE'] as const).map((recipient) => {
                          const outstanding = row.outstanding.includes(recipient)
                          const variant = !outstanding
                            ? 'success'
                            : row.deadlineStatus === 'OVERDUE'
                              ? 'danger'
                              : 'warning'
                          return (
                            <Badge key={recipient} variant={variant}>
                              {recipient} {outstanding ? 'OUTSTANDING' : 'NOTIFIED'}
                            </Badge>
                          )
                        })}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <Badge variant={deadlineVariant(row.deadlineStatus)}>{row.deadlineLabel}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── Detail / edit modal ────────────────────────────────────── */}
      <Modal
        isOpen={!!selected}
        onClose={() => setSelected(null)}
        title={selected ? `${managerChangeKindLabel(selected.kind)} — ${selected.staffName}` : 'MANAGEMENT CHANGE'}
        size="lg"
      >
        {selected && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge>{managerChangeKindLabel(selected.kind)}</Badge>
              <Badge variant={deadlineVariant(selected.deadlineStatus)}>{selected.deadlineLabel}</Badge>
              {!selected.staffActive && <Badge variant="danger">STAFF INACTIVE</Badge>}
            </div>

            {editingRow ? (
              <div className="space-y-3">
                {renderFormFields(true)}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={saveEdit} loading={saving}>
                    SAVE CHANGE
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setEditingRow(false)
                      setFormError('')
                    }}
                    disabled={saving}
                  >
                    CANCEL
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3">
                  {[
                    ['MANAGER', selected.staffName],
                    ['CHANGE', managerChangeKindLabel(selected.kind)],
                    ['EFFECTIVE FROM', describeDate(selected.effectiveFrom)],
                    ['EFFECTIVE TO', describeDate(selected.effectiveTo)],
                    [
                      'REPLACING',
                      selected.replacedStaffName && selected.replacesName
                        ? `${selected.replacedStaffName} (${selected.replacesName})`
                        : selected.replacedStaffName ?? selected.replacesName ?? '—',
                    ],
                    ['REASON', selected.reason || '—'],
                    ['CERTIFICATE NUMBER', selected.certificateNumber || '—'],
                    ['CERTIFICATE EXPIRY', describeDate(selected.certificateExpiry)],
                    ['LINKED LICENCE', linkedLicenceLabel(selected.licenceId)],
                    ['RECORDED BY', selected.recordedByName || '—'],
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

                {/* ── Notifications ──────────────────────────────── */}
                <div className="border-t border-grey-mid pt-3 space-y-3">
                  <div className="font-mono text-xs uppercase tracking-wider text-grey-light">
                    DLC / POLICE NOTIFICATIONS
                  </div>
                  {(['DLC', 'POLICE'] as const).map((recipient) => {
                    const notified = notificationFor(recipient)
                    const outstanding = selected.outstanding.includes(recipient)
                    return (
                      <div key={recipient} className="border border-grey-mid p-3 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant={outstanding ? 'warning' : 'success'}>
                            {recipient} {outstanding ? 'OUTSTANDING' : 'NOTIFIED'}
                          </Badge>
                          {notified ? (
                            <span className="font-mono text-2xs uppercase text-grey-light">
                              {describeDateTime(notified.notifiedAt)}
                              {notified.notifiedByName ? ` · BY ${notified.notifiedByName}` : ''}
                              {notified.method ? ` · ${notified.method}` : ''}
                              {notified.reference ? ` · REF ${notified.reference}` : ''}
                              {notified.note ? ` · ${notified.note}` : ''}
                            </span>
                          ) : (
                            <span className="font-mono text-2xs uppercase text-grey-light">
                              NOT YET NOTIFIED — DUE WITHIN 2 WORKING DAYS OF THE CHANGE
                            </span>
                          )}
                        </div>
                        {canEdit && outstanding && notifyTarget !== recipient && (
                          <Button size="sm" variant="ghost" onClick={() => openNotify(recipient)}>
                            MARK {recipient} NOTIFIED
                          </Button>
                        )}
                        {canEdit && outstanding && notifyTarget === recipient && (
                          <div className="space-y-2 border-t border-grey-mid pt-2">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                              <Input
                                label="Notification method"
                                aria-label="Notification method"
                                value={notifyForm.method}
                                onChange={(e) =>
                                  setNotifyForm((prev) => ({ ...prev, method: e.target.value }))
                                }
                                placeholder="EMAIL"
                              />
                              <Input
                                label="Email reference"
                                aria-label="Email reference"
                                value={notifyForm.reference}
                                onChange={(e) =>
                                  setNotifyForm((prev) => ({ ...prev, reference: e.target.value }))
                                }
                                placeholder="OPTIONAL"
                              />
                            </div>
                            <Textarea
                              label="Notification note (optional)"
                              aria-label="Notification note"
                              value={notifyForm.note}
                              onChange={(e) => setNotifyForm((prev) => ({ ...prev, note: e.target.value }))}
                            />
                            {notifyError && (
                              <p className="font-mono text-xs uppercase text-danger">{notifyError}</p>
                            )}
                            <div className="flex flex-wrap gap-2">
                              <Button size="sm" onClick={submitNotify} loading={notifyBusy}>
                                CONFIRM NOTIFIED
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setNotifyTarget(null)}
                                disabled={notifyBusy}
                              >
                                CANCEL
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>

                {/* ── Council form download (manual attach) ──────── */}
                <div className="border-t border-grey-mid pt-3 space-y-2">
                  <div className="font-mono text-xs uppercase tracking-wider text-grey-light">
                    COUNCIL FORM
                  </div>
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    DOWNLOAD THE PREFILLED NOTICE OF MANAGEMENT CHANGE PDF (SALE AND SUPPLY OF ALCOHOL ACT 2012, s.231)
                    AND ATTACH IT TO YOUR EMAIL MANUALLY. NOTHING IS SENT OR ATTACHED AUTOMATICALLY. VENUE CONTACT,
                    SIGNATORY AND LICENCE DETAILS COME FROM SETTINGS → GENERAL → ALCOHOL / LICENSING AND THE CURRENT
                    VENUE LICENCE.
                  </p>
                  <Button size="sm" onClick={downloadCouncilForm} loading={councilBusy}>
                    DOWNLOAD COUNCIL FORM
                  </Button>
                  {councilNotice && <p className="font-mono text-xs uppercase text-success">{councilNotice}</p>}
                  {councilError && <p className="font-mono text-xs uppercase text-danger">{councilError}</p>}
                  {councilMissing.length > 0 && (
                    <div className="border border-danger p-2 space-y-1">
                      <p className="font-mono text-xs uppercase text-danger">
                        MISSING FORM FIELDS — COMPLETE THESE BEFORE DOWNLOADING:
                      </p>
                      <ul className="font-mono text-xs uppercase text-danger space-y-0.5">
                        {councilMissing.map((label) => (
                          <li key={label}>· {label}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                {/* ── Email template (copy / mailto only) ────────── */}
                <div className="border-t border-grey-mid pt-3 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-mono text-xs uppercase tracking-wider text-grey-light">
                      EMAIL TEMPLATE
                    </div>
                    <div className="flex gap-1">
                      {(['DLC', 'POLICE'] as const).map((recipient) => (
                        <button
                          key={recipient}
                          type="button"
                          aria-pressed={emailRecipient === recipient}
                          onClick={() => {
                            setEmailRecipient(recipient)
                            setCopied(null)
                            setCopyError('')
                          }}
                          className={`font-mono text-xs uppercase px-3 py-1.5 border transition-colors ${
                            emailRecipient === recipient
                              ? 'border-white bg-white text-black'
                              : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
                          }`}
                        >
                          {recipient}
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    NOTHING IS SENT FROM THE APP. COPY THE TEXT OR OPEN IT IN YOUR EMAIL APP — ADDRESSES COME FROM
                    SETTINGS → GENERAL → LICENCE NOTIFICATIONS (COUNCIL / POLICE DEFAULTS APPLY WHEN BLANK). ATTACH THE
                    DOWNLOADED COUNCIL FORM MANUALLY — THE MAILTO LINK CANNOT ATTACH FILES.
                  </p>
                  {selectedEmail && (
                    <div className="space-y-2">
                      <div className="border border-grey-mid p-2">
                        <div className="font-mono text-xs uppercase text-grey-light">TO</div>
                        <div className="font-mono text-xs text-white break-all mt-1">{selectedEmail.to}</div>
                      </div>
                      <div className="space-y-1">
                        <label
                          className="block font-mono text-xs uppercase text-grey-light"
                          htmlFor="manager-change-email-subject"
                        >
                          SUBJECT
                        </label>
                        <textarea
                          id="manager-change-email-subject"
                          aria-label="Manager change email subject"
                          readOnly
                          value={selectedEmail.subject}
                          rows={2}
                          className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none resize-none"
                        />
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => copyText(selectedEmail.subject, 'subject')}
                        >
                          {copied === 'subject' ? 'COPIED' : 'COPY SUBJECT'}
                        </Button>
                      </div>
                      <div className="space-y-1">
                        <label
                          className="block font-mono text-xs uppercase text-grey-light"
                          htmlFor="manager-change-email-body"
                        >
                          BODY
                        </label>
                        <textarea
                          id="manager-change-email-body"
                          aria-label="Manager change email body"
                          readOnly
                          value={selectedEmail.body}
                          rows={12}
                          className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none resize-y"
                        />
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => copyText(selectedEmail.body, 'body')}
                          >
                            {copied === 'body' ? 'COPIED' : 'COPY BODY'}
                          </Button>
                          <a
                            href={selectedEmail.mailto}
                            className="font-mono text-xs font-semibold uppercase tracking-wider border border-grey-mid px-3 py-1.5 text-white hover:border-white transition-colors"
                          >
                            MAILTO
                          </a>
                        </div>
                      </div>
                      {copyError && <p className="font-mono text-xs uppercase text-danger">{copyError}</p>}
                    </div>
                  )}
                </div>

                {/* ── Actions ────────────────────────────────────── */}
                {canEdit && (
                  <div className="border-t border-grey-mid pt-3 space-y-2">
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={startEdit} loading={detailBusy}>
                        EDIT
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => setConfirmDelete(true)}
                        disabled={rowBusy}
                      >
                        DELETE
                      </Button>
                    </div>
                    {rowError && <p className="font-mono text-xs uppercase text-danger">{rowError}</p>}
                    {confirmDelete && (
                      <div className="border border-danger p-3 space-y-2">
                        <p className="font-mono text-xs uppercase text-danger">
                          DELETE THIS MANAGEMENT CHANGE? THE AUDIT ROW AND NOTIFICATIONS ARE KEPT BUT IT DISAPPEARS
                          FROM THE LIST.
                        </p>
                        <div className="flex gap-2">
                          <Button size="sm" variant="danger" onClick={deleteChange} loading={rowBusy}>
                            YES, DELETE
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setConfirmDelete(false)}
                            disabled={rowBusy}
                          >
                            CANCEL
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </Modal>

      {/* ── New change modal ───────────────────────────────────────── */}
      <Modal isOpen={creating} onClose={closeNew} title="NEW MANAGEMENT CHANGE" size="lg">
        <div className="space-y-3">
          {renderFormFields(false)}
          <div className="border-t border-grey-mid pt-3 flex gap-2">
            <Button size="sm" onClick={submitNew} loading={saving}>
              SAVE CHANGE
            </Button>
            <Button size="sm" variant="ghost" onClick={closeNew} disabled={saving}>
              CANCEL
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
