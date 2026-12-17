'use client'

import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Modal } from '@/components/ui/Modal'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import { getActiveVenueId } from '@/lib/active-venue'
import { localDayKey } from '@/lib/date-nav'
import {
  STAFF_BREACH_KINDS,
  STAFF_BREACH_SEVERITIES,
  breachSummary,
  describeBreachDate,
  describeBreachInstant,
  staffBreachAckLabel,
  staffBreachKindLabel,
  staffBreachSeverityLabel,
  type StaffBreachSeverity,
} from '@/lib/staff-breach'

interface BreachRow {
  id: string
  staffId: string
  staffName: string | null
  staffActive: boolean
  kind: string
  severity: string
  occurredOn: string
  summary: string
  detail: string | null
  status: string
  source: string
  reportedByName: string | null
  linkedGuideId: string | null
  linkedGuideTitle: string | null
  acknowledgedAt: string | null
  acknowledgedByName: string | null
  resolvedByName: string | null
  resolvedAt: string | null
  resolutionNote: string | null
  createdAt: string
}

interface Option {
  id: string
  name?: string
  title?: string
}

export interface StaffBreachesPanelProps {
  role: string
  sessionVenueId: string
  defaultVenueId?: string
  /** `team.staffbreaches.view` — false renders the NO ACCESS state. */
  canView: boolean
  canCreate: boolean
  canResolve: boolean
  /** Deep-link prefill (?staffId=) — pre-selects the person filter once. */
  initialStaffId?: string
}

const SEVERITY_VARIANT: Record<string, 'default' | 'success' | 'warning' | 'danger'> = {
  MINOR: 'default',
  SERIOUS: 'warning',
  CRITICAL: 'danger',
}

type Filters = {
  status: string
  kind: string
  severity: string
  staffId: string
  from: string
  to: string
}

const EMPTY_FILTERS: Filters = { status: 'ALL', kind: 'ALL', severity: 'ALL', staffId: 'ALL', from: '', to: '' }

function emptyForm() {
  return {
    staffId: '',
    kind: 'ATTENDANCE',
    severity: 'MINOR' as StaffBreachSeverity,
    occurredOn: localDayKey(),
    summary: '',
    detail: '',
    linkedGuideId: '',
  }
}

/**
 * The staff CONDUCT register (Team hub → STAFF BREACHES). A manager records a
 * breach against another person, sees who has acknowledged it, resolves it with
 * a note, and can reopen a resolved record. Breach NOTICES (parking tickets)
 * live in the sibling BREACHES tab — different table, different workflow.
 */
export function StaffBreachesPanel({
  role,
  sessionVenueId,
  defaultVenueId,
  canView,
  canCreate,
  canResolve,
  initialStaffId,
}: StaffBreachesPanelProps) {
  const [items, setItems] = useState<BreachRow[]>([])
  const [staffOptions, setStaffOptions] = useState<Option[]>([])
  const [guideOptions, setGuideOptions] = useState<Option[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  /** Venue zone — ACK / RESOLVE instants are rendered in the venue's day. */
  const [timezone, setTimezone] = useState('')

  const [filters, setFilters] = useState<Filters>(() => ({
    ...EMPTY_FILTERS,
    staffId: initialStaffId || 'ALL',
  }))
  const [selected, setSelected] = useState<BreachRow | null>(null)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)

  const [note, setNote] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  function venueId(): string {
    return getActiveVenueId(role, sessionVenueId, defaultVenueId)
  }

  function query(): string {
    const params = new URLSearchParams()
    const active = venueId()
    if (active) params.set('venueId', active)
    if (filters.status !== 'ALL') params.set('status', filters.status)
    if (filters.kind !== 'ALL') params.set('kind', filters.kind)
    if (filters.severity !== 'ALL') params.set('severity', filters.severity)
    if (filters.staffId !== 'ALL') params.set('staffId', filters.staffId)
    if (filters.from) params.set('from', filters.from)
    if (filters.to) params.set('to', filters.to)
    return params.toString()
  }

  async function load() {
    const r = await fetch(`/api/admin/staff-breaches?${query()}`)
    if (!r.ok) {
      setError(r.status === 403 ? 'YOU DO NOT HAVE ACCESS TO STAFF BREACHES' : 'COULD NOT LOAD STAFF BREACHES')
      setItems([])
      setLoading(false)
      return
    }
    const data = await r.json()
    setItems(Array.isArray(data.items) ? data.items : [])
    setStaffOptions(Array.isArray(data.staffOptions) ? data.staffOptions : [])
    setGuideOptions(Array.isArray(data.guideOptions) ? data.guideOptions : [])
    setTimezone(typeof data.timezone === 'string' ? data.timezone : '')
    setError('')
    setLoading(false)
  }

  useEffect(() => {
    if (!canView) {
      setLoading(false)
      return
    }
    void load()
    // Filters are the only reload trigger; `load` closes over them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canView, filters])

  const openCounts = useMemo(() => {
    let open = 0
    let notAcked = 0
    for (const row of items) {
      if (row.status === 'OPEN') open += 1
      if (!row.acknowledgedAt) notAcked += 1
    }
    return { open, notAcked }
  }, [items])

  const staffFilterOptions = useMemo(
    () => [
      { value: 'ALL', label: 'ALL STAFF' },
      ...staffOptions.map((person) => ({ value: person.id, label: person.name ?? person.id })),
    ],
    [staffOptions],
  )

  function setFilter<K extends keyof Filters>(key: K, value: Filters[K]) {
    setFilters((prev) => ({ ...prev, [key]: value }))
  }

  function openNew() {
    setForm({ ...emptyForm(), occurredOn: localDayKey() })
    setFormError('')
    setCreating(true)
  }

  async function submitNew() {
    setSaving(true)
    setFormError('')
    const r = await fetch('/api/admin/staff-breaches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...form, venueId: venueId() }),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setFormError(data.error ?? 'COULD NOT SAVE THE BREACH')
      setSaving(false)
      return
    }
    setCreating(false)
    setSaving(false)
    setNotice(
      data.duplicate
        ? 'SAVED — AN OPEN BREACH OF THIS TYPE ALREADY EXISTS FOR THIS PERSON TODAY'
        : 'BREACH RECORDED',
    )
    await load()
  }

  function openRow(row: BreachRow) {
    setSelected(row)
    setNote('')
    setActionError('')
    setConfirmDelete(false)
  }

  async function act(action: 'RESOLVE' | 'REOPEN') {
    if (!selected) return
    if (action === 'RESOLVE' && !note.trim()) {
      setActionError('ADD A NOTE EXPLAINING THE RESOLUTION')
      return
    }
    setBusy(true)
    setActionError('')
    const r = await fetch(`/api/admin/staff-breaches/${selected.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, note, venueId: venueId() }),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setActionError(data.error ?? 'COULD NOT SAVE THE DECISION')
      setBusy(false)
      return
    }
    setSelected(data.breach ?? null)
    setNote('')
    setBusy(false)
    await load()
  }

  async function remove() {
    if (!selected) return
    setBusy(true)
    setActionError('')
    const r = await fetch(
      `/api/admin/staff-breaches/${selected.id}?venueId=${encodeURIComponent(venueId())}`,
      { method: 'DELETE' },
    )
    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      setActionError(data.error ?? 'COULD NOT DELETE THE BREACH')
      setBusy(false)
      return
    }
    setSelected(null)
    setConfirmDelete(false)
    setBusy(false)
    setNotice('BREACH DELETED')
    await load()
  }

  if (!canView) {
    return (
      <div className="border border-grey-mid p-6">
        <h2 className="font-mono text-lg font-bold uppercase tracking-widest">STAFF BREACHES</h2>
        <p className="font-mono text-xs uppercase text-grey-light mt-2">
          YOU DO NOT HAVE ACCESS TO THE STAFF BREACH REGISTER.
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-mono text-lg font-bold uppercase tracking-widest">STAFF BREACHES</h2>
          <p className="font-mono text-xs text-grey-light mt-1 uppercase">
            CONDUCT REGISTER — RECORDED BY A MANAGER, ACKNOWLEDGED BY THE PERSON
          </p>
        </div>
        {canCreate && (
          <Button size="sm" onClick={openNew}>
            + NEW BREACH
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[9rem]">
          <Select
            label="Status"
            aria-label="Status filter"
            value={filters.status}
            onChange={(e) => setFilter('status', e.target.value)}
            options={[
              { value: 'ALL', label: 'ALL STATUSES' },
              { value: 'OPEN', label: 'OPEN' },
              { value: 'RESOLVED', label: 'RESOLVED' },
            ]}
          />
        </div>
        <div className="min-w-[11rem]">
          <Select
            label="Kind"
            aria-label="Kind filter"
            value={filters.kind}
            onChange={(e) => setFilter('kind', e.target.value)}
            options={[
              { value: 'ALL', label: 'ALL KINDS' },
              ...STAFF_BREACH_KINDS.map((kind) => ({ value: kind.key, label: kind.label })),
            ]}
          />
        </div>
        <div className="min-w-[9rem]">
          <Select
            label="Severity"
            aria-label="Severity filter"
            value={filters.severity}
            onChange={(e) => setFilter('severity', e.target.value)}
            options={[
              { value: 'ALL', label: 'ALL SEVERITIES' },
              ...STAFF_BREACH_SEVERITIES.map((severity) => ({
                value: severity.key,
                label: severity.label,
              })),
            ]}
          />
        </div>
        <div className="min-w-[11rem]">
          <Select
            label="Staff"
            aria-label="Staff filter"
            value={filters.staffId}
            onChange={(e) => setFilter('staffId', e.target.value)}
            options={staffFilterOptions}
          />
        </div>
        <div className="w-[9.5rem]">
          <Input
            label="From"
            aria-label="From date"
            type="date"
            value={filters.from}
            onChange={(e) => setFilter('from', e.target.value)}
          />
        </div>
        <div className="w-[9.5rem]">
          <Input
            label="To"
            aria-label="To date"
            type="date"
            value={filters.to}
            onChange={(e) => setFilter('to', e.target.value)}
          />
        </div>
        <Button size="sm" variant="ghost" onClick={() => setFilters(EMPTY_FILTERS)}>
          CLEAR
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-3 font-mono text-xs uppercase text-grey-light">
        <span>{items.length} RECORD{items.length !== 1 ? 'S' : ''}</span>
        <span>· {openCounts.open} OPEN</span>
        <span>· {openCounts.notAcked} NOT ACKED</span>
      </div>

      {notice && <p className="font-mono text-xs uppercase text-success">{notice}</p>}
      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : items.length === 0 ? (
        <p className="font-mono text-xs text-grey-light">NO STAFF BREACHES MATCH THIS FILTER.</p>
      ) : (
        <div className="space-y-2">
          {items.map((row) => (
            <button
              key={row.id}
              type="button"
              onClick={() => openRow(row)}
              className="w-full text-left bg-grey-dark border border-grey-mid p-3 space-y-2 hover:border-white transition-colors"
            >
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-sm font-semibold uppercase text-white">
                      {row.staffActive ? row.staffName ?? 'STAFF REMOVED' : 'STAFF REMOVED'}
                    </span>
                    <Badge>{staffBreachKindLabel(row.kind)}</Badge>
                    <Badge variant={SEVERITY_VARIANT[row.severity] ?? 'default'}>
                      {staffBreachSeverityLabel(row.severity)}
                    </Badge>
                    <Badge variant={row.status === 'OPEN' ? 'warning' : 'success'}>
                      {row.status === 'OPEN' ? 'OPEN' : 'RESOLVED'}
                    </Badge>
                    <Badge variant={row.acknowledgedAt ? 'success' : 'default'}>
                      {staffBreachAckLabel(row)}
                    </Badge>
                  </div>
                  <p className="font-mono text-xs text-white mt-1 break-words">{row.summary}</p>
                  <p className="font-mono text-xs uppercase text-grey-light mt-1">
                    {describeBreachDate(row.occurredOn)}
                    {row.reportedByName ? ` · BY ${row.reportedByName}` : ''}
                    {row.linkedGuideTitle ? ` · GUIDE: ${row.linkedGuideTitle}` : ''}
                  </p>
                </div>
                <span className="font-mono text-xs text-grey-light">{row.source}</span>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* ── Detail / lifecycle ─────────────────────────────────────────── */}
      <Modal
        isOpen={!!selected}
        onClose={() => setSelected(null)}
        title={selected ? `STAFF BREACH — ${selected.staffName ?? 'STAFF REMOVED'}` : 'STAFF BREACH'}
        size="lg"
      >
        {selected && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge>{staffBreachKindLabel(selected.kind)}</Badge>
              <Badge variant={SEVERITY_VARIANT[selected.severity] ?? 'default'}>
                {staffBreachSeverityLabel(selected.severity)}
              </Badge>
              <Badge variant={selected.status === 'OPEN' ? 'warning' : 'success'}>
                {selected.status === 'OPEN' ? 'OPEN' : 'RESOLVED'}
              </Badge>
              <Badge variant={selected.acknowledgedAt ? 'success' : 'default'}>
                {staffBreachAckLabel(selected)}
              </Badge>
            </div>

            <p className="font-mono text-xs uppercase text-grey-light">{breachSummary(selected)}</p>

            <div className="grid grid-cols-2 gap-3">
              {[
                ['STAFF', selected.staffActive ? selected.staffName ?? '-' : 'STAFF REMOVED'],
                ['OCCURRED', describeBreachDate(selected.occurredOn)],
                ['RECORDED BY', selected.reportedByName || '-'],
                ['SOURCE', selected.source],
                ['CORRECTION GUIDE', selected.linkedGuideTitle || '-'],
                [
                  'ACKNOWLEDGED',
                  selected.acknowledgedAt
                    ? `${describeBreachInstant(selected.acknowledgedAt, timezone)}${
                        selected.acknowledgedByName ? ` · ${selected.acknowledgedByName}` : ''
                      }`
                    : 'NOT ACKED',
                ],
              ].map(([label, value]) => (
                <div key={label}>
                  <div className="font-mono text-xs uppercase text-grey-light">{label}</div>
                  <div className="font-mono text-xs text-white break-words">{value}</div>
                </div>
              ))}
            </div>

            <div className="border border-grey-mid p-3 space-y-3">
              <div>
                <div className="font-mono text-xs uppercase text-grey-light mb-1">SUMMARY</div>
                <p className="font-mono text-xs text-white break-words">{selected.summary}</p>
              </div>
              {selected.detail && (
                <div>
                  <div className="font-mono text-xs uppercase text-grey-light mb-1">DETAIL</div>
                  <p className="font-mono text-xs text-white whitespace-pre-wrap">{selected.detail}</p>
                </div>
              )}
            </div>

            {selected.status === 'RESOLVED' && (
              <div className="border-t border-grey-mid pt-3 space-y-1">
                <div className="font-mono text-xs uppercase text-grey-light">RESOLUTION</div>
                <p className="font-mono text-xs text-white">
                  {selected.resolvedByName || '-'}
                  {selected.resolvedAt ? ` · ${describeBreachInstant(selected.resolvedAt, timezone)}` : ''}
                </p>
                {selected.resolutionNote && (
                  <p className="font-mono text-xs text-white">NOTE: {selected.resolutionNote}</p>
                )}
              </div>
            )}

            {canResolve && (
              <div className="border-t border-grey-mid pt-3 space-y-2">
                {selected.status === 'OPEN' ? (
                  <>
                    <Textarea
                      label="Resolution note (required)"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="What was discussed and what happens next"
                    />
                    {actionError && <p className="font-mono text-xs uppercase text-danger">{actionError}</p>}
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => act('RESOLVE')} loading={busy}>
                        RESOLVE
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => setConfirmDelete(true)} disabled={busy}>
                        DELETE
                      </Button>
                    </div>
                  </>
                ) : (
                  <>
                    {actionError && <p className="font-mono text-xs uppercase text-danger">{actionError}</p>}
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="ghost" onClick={() => act('REOPEN')} loading={busy}>
                        REOPEN
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => setConfirmDelete(true)} disabled={busy}>
                        DELETE
                      </Button>
                    </div>
                  </>
                )}
                {confirmDelete && (
                  <div className="border border-danger p-3 space-y-2">
                    <p className="font-mono text-xs uppercase text-danger">
                      DELETE THIS BREACH? THE AUDIT ROW IS KEPT BUT IT DISAPPEARS FROM EVERY LIST.
                    </p>
                    <div className="flex gap-2">
                      <Button size="sm" variant="danger" onClick={remove} loading={busy}>
                        YES, DELETE
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)} disabled={busy}>
                        CANCEL
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* ── New breach ─────────────────────────────────────────────────── */}
      <Modal isOpen={creating} onClose={() => setCreating(false)} title="NEW STAFF BREACH" size="lg">
        <div className="space-y-3">
          <Select
            label="Staff member"
            aria-label="Staff member"
            value={form.staffId}
            onChange={(e) => setForm((prev) => ({ ...prev, staffId: e.target.value }))}
            placeholder="CHOOSE A PERSON"
            options={staffOptions.map((person) => ({
              value: person.id,
              label: person.name ?? person.id,
            }))}
          />
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Kind"
              aria-label="Kind"
              value={form.kind}
              onChange={(e) => setForm((prev) => ({ ...prev, kind: e.target.value }))}
              options={STAFF_BREACH_KINDS.map((kind) => ({ value: kind.key, label: kind.label }))}
            />
            <Select
              label="Severity"
              aria-label="Severity"
              value={form.severity}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, severity: e.target.value as StaffBreachSeverity }))
              }
              options={STAFF_BREACH_SEVERITIES.map((severity) => ({
                value: severity.key,
                label: severity.label,
              }))}
            />
          </div>
          <Input
            label="Occurred on"
            aria-label="Occurred on"
            type="date"
            value={form.occurredOn}
            onChange={(e) => setForm((prev) => ({ ...prev, occurredOn: e.target.value }))}
          />
          <Input
            label="Summary (one line)"
            aria-label="Summary"
            value={form.summary}
            maxLength={160}
            onChange={(e) => setForm((prev) => ({ ...prev, summary: e.target.value }))}
            placeholder="WHAT HAPPENED, IN ONE LINE"
          />
          <Textarea
            label="Detail (optional)"
            value={form.detail}
            onChange={(e) => setForm((prev) => ({ ...prev, detail: e.target.value }))}
            placeholder="Context, what was said, what happens next"
          />
          <Select
            label="Correction guide (optional)"
            aria-label="Correction guide"
            value={form.linkedGuideId}
            onChange={(e) => setForm((prev) => ({ ...prev, linkedGuideId: e.target.value }))}
            options={[
              { value: '', label: 'NO GUIDE' },
              ...guideOptions.map((guide) => ({ value: guide.id, label: guide.title ?? guide.id })),
            ]}
          />
          {formError && <p className="font-mono text-xs uppercase text-danger">{formError}</p>}
          <div className="border-t border-grey-mid pt-3 flex gap-2">
            <Button size="sm" onClick={submitNew} loading={saving}>
              SAVE BREACH
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setCreating(false)} disabled={saving}>
              CANCEL
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
