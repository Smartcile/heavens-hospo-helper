'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import { useWorkerImmersive } from '@/components/worker/useWorkerImmersive'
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

interface Access {
  allowed: boolean
  canViewAll: boolean
  canCreate: boolean
  canResolve: boolean
  hasOwnRecord: boolean
}

interface Option {
  id: string
  name?: string
  title?: string
}

const DENIED: Access = {
  allowed: false,
  canViewAll: false,
  canCreate: false,
  canResolve: false,
  hasOwnRecord: false,
}

const SEVERITY_VARIANT: Record<string, 'default' | 'success' | 'warning' | 'danger'> = {
  MINOR: 'default',
  SERIOUS: 'warning',
  CRITICAL: 'danger',
}

type Mode = 'list' | 'detail' | 'new'

function emptyForm() {
  return {
    staffId: '',
    kind: 'ATTENDANCE',
    severity: 'MINOR',
    occurredOn: localDayKey(),
    summary: '',
    detail: '',
    linkedGuideId: '',
  }
}

/**
 * Phone view of the staff CONDUCT register. A manager records a breach against
 * another person and resolves it; floor staff see their OWN record and
 * acknowledge it. The tone is deliberately plain and non-punitive — the row is
 * a record, never a roster or pay action.
 */
export function WorkerBreachesClient({ initialStaffId }: { initialStaffId?: string } = {}) {
  const router = useRouter()
  /** Deep-link person filter (?staffId=) — managers only; the API enforces it too. */
  const [staffFilter, setStaffFilter] = useState(initialStaffId ?? '')
  const [access, setAccess] = useState<Access>(DENIED)
  const [items, setItems] = useState<BreachRow[]>([])
  const [staffOptions, setStaffOptions] = useState<Option[]>([])
  const [guideOptions, setGuideOptions] = useState<Option[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  /** The session person — ACK is only offered on a row that names them. */
  const [ownStaffId, setOwnStaffId] = useState('')
  /** Venue zone — ACK / RESOLVE instants are rendered in the venue's day. */
  const [timezone, setTimezone] = useState('')

  const [mode, setMode] = useState<Mode>('list')
  const [selected, setSelected] = useState<BreachRow | null>(null)
  const [filter, setFilter] = useState<'ALL' | 'OPEN'>('ALL')

  const [form, setForm] = useState(emptyForm)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)

  const [note, setNote] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)

  useWorkerImmersive(mode !== 'list')

  async function load() {
    const query = staffFilter ? `?staffId=${encodeURIComponent(staffFilter)}` : ''
    const r = await fetch(`/api/worker/breaches${query}`)
    if (r.status === 401) {
      router.push('/w/login')
      return
    }
    if (!r.ok) {
      setError(r.status === 403 ? 'NOTHING HAS BEEN RECORDED AGAINST YOU.' : 'COULD NOT LOAD STAFF BREACHES')
      setLoading(false)
      return
    }
    const data = await r.json()
    setAccess({ ...DENIED, ...(data.access ?? {}) })
    setItems(Array.isArray(data.items) ? data.items : [])
    setStaffOptions(Array.isArray(data.staffOptions) ? data.staffOptions : [])
    setGuideOptions(Array.isArray(data.guideOptions) ? data.guideOptions : [])
    setOwnStaffId(typeof data.ownStaffId === 'string' ? data.ownStaffId : '')
    setTimezone(typeof data.timezone === 'string' ? data.timezone : '')
    setError('')
    setLoading(false)
  }

  useEffect(() => {
    void load()
    // Reload when the manager changes or clears the person filter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staffFilter])

  function openRow(row: BreachRow) {
    setSelected(row)
    setNote('')
    setActionError('')
    setMode('detail')
  }

  function openNew() {
    setForm(emptyForm())
    setFormError('')
    setMode('new')
  }

  async function submitNew() {
    setSaving(true)
    setFormError('')
    const r = await fetch('/api/worker/breaches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(form),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setFormError(data.error ?? 'COULD NOT SAVE THE BREACH')
      setSaving(false)
      return
    }
    setSaving(false)
    setMode('list')
    setNotice(
      data.duplicate
        ? 'SAVED — AN OPEN BREACH OF THIS TYPE ALREADY EXISTS FOR THIS PERSON TODAY'
        : 'BREACH RECORDED',
    )
    await load()
  }

  async function act(action: 'ACK' | 'RESOLVE' | 'REOPEN') {
    if (!selected) return
    if (action === 'RESOLVE' && !note.trim()) {
      setActionError('ADD A NOTE EXPLAINING THE RESOLUTION')
      return
    }
    setBusy(true)
    setActionError('')
    const r = await fetch(`/api/worker/breaches/${selected.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, note }),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setActionError(data.error ?? 'COULD NOT SAVE')
      setBusy(false)
      return
    }
    setSelected(data.breach ?? selected)
    setNote('')
    setBusy(false)
    await load()
  }

  const visible = items.filter((row) => filter === 'ALL' || row.status === 'OPEN')

  if (loading) {
    return (
      <div className="min-h-screen bg-black p-4">
        <p className="font-mono text-sm text-grey-light loading-cursor">LOADING</p>
      </div>
    )
  }

  if (!access.allowed) {
    return (
      <div className="min-h-screen bg-black p-4 space-y-3">
        <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">STAFF BREACHES</h1>
        <p className="font-mono text-xs uppercase text-grey-light">
          {error || 'NOTHING HAS BEEN RECORDED AGAINST YOU.'}
        </p>
      </div>
    )
  }

  if (mode === 'new') {
    return (
      <div className="min-h-screen bg-black p-4 pb-28 space-y-3">
        <div className="flex items-center justify-between">
          <h1 className="font-mono text-base font-bold uppercase tracking-widest text-white">NEW BREACH</h1>
          <Button size="sm" variant="ghost" onClick={() => setMode('list')} disabled={saving}>
            ← BACK
          </Button>
        </div>

        <Select
          label="Staff member"
          aria-label="Staff member"
          value={form.staffId}
          onChange={(e) => setForm((prev) => ({ ...prev, staffId: e.target.value }))}
          placeholder="CHOOSE A PERSON"
          options={staffOptions.map((person) => ({ value: person.id, label: person.name ?? person.id }))}
        />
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
          onChange={(e) => setForm((prev) => ({ ...prev, severity: e.target.value }))}
          options={STAFF_BREACH_SEVERITIES.map((severity) => ({
            value: severity.key,
            label: severity.label,
          }))}
        />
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
          aria-label="Detail"
          value={form.detail}
          onChange={(e) => setForm((prev) => ({ ...prev, detail: e.target.value }))}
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
        <Button onClick={submitNew} loading={saving} className="w-full">
          SAVE BREACH
        </Button>
      </div>
    )
  }

  if (mode === 'detail' && selected) {
    const alreadyAcked = !!selected.acknowledgedAt
    // The server only accepts an ACK from the subject, so never offer the
    // button on someone else's row (a manager viewing the venue still sees it
    // on their OWN record).
    const isOwnRecord = !!ownStaffId && selected.staffId === ownStaffId
    return (
      <div className="min-h-screen bg-black p-4 pb-28 space-y-4">
        <div className="flex items-center justify-between">
          <h1 className="font-mono text-base font-bold uppercase tracking-widest text-white">
            {selected.staffActive ? selected.staffName ?? 'STAFF REMOVED' : 'STAFF REMOVED'}
          </h1>
          <Button size="sm" variant="ghost" onClick={() => setMode('list')}>
            ← BACK
          </Button>
        </div>

        <div className="flex flex-wrap gap-2">
          <Badge>{staffBreachKindLabel(selected.kind)}</Badge>
          <Badge variant={SEVERITY_VARIANT[selected.severity] ?? 'default'}>
            {staffBreachSeverityLabel(selected.severity)}
          </Badge>
          <Badge variant={selected.status === 'OPEN' ? 'warning' : 'success'}>
            {selected.status === 'OPEN' ? 'OPEN' : 'RESOLVED'}
          </Badge>
          <Badge variant={alreadyAcked ? 'success' : 'default'}>{staffBreachAckLabel(selected)}</Badge>
        </div>

        <p className="font-mono text-xs uppercase text-grey-light">{breachSummary(selected)}</p>

        <div className="border border-grey-mid p-3 space-y-3">
          <div>
            <div className="font-mono text-xs uppercase text-grey-light">SUMMARY</div>
            <p className="font-mono text-sm text-white break-words">{selected.summary}</p>
          </div>
          {selected.detail && (
            <div>
              <div className="font-mono text-xs uppercase text-grey-light">DETAIL</div>
              <p className="font-mono text-xs text-white whitespace-pre-wrap">{selected.detail}</p>
            </div>
          )}
          <div>
            <div className="font-mono text-xs uppercase text-grey-light">RECORDED BY</div>
            <p className="font-mono text-xs text-white">
              {selected.reportedByName || '-'} · {describeBreachDate(selected.occurredOn)}
            </p>
          </div>
          {selected.linkedGuideTitle && (
            <div>
              <div className="font-mono text-xs uppercase text-grey-light">CORRECTION GUIDE</div>
              <p className="font-mono text-xs text-white">{selected.linkedGuideTitle}</p>
            </div>
          )}
          {selected.status === 'RESOLVED' && (
            <div>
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
        </div>

        {actionError && <p className="font-mono text-xs uppercase text-danger">{actionError}</p>}

        {alreadyAcked ? (
          <p className="font-mono text-xs uppercase text-success">
            ACKNOWLEDGED
            {selected.acknowledgedAt
              ? ` · ${describeBreachInstant(selected.acknowledgedAt, timezone)}`
              : ''}
          </p>
        ) : isOwnRecord ? (
          <Button onClick={() => act('ACK')} loading={busy} className="w-full">
            I HAVE READ THIS
          </Button>
        ) : null}

        {access.canResolve && (
          <div className="border-t border-grey-mid pt-3 space-y-2">
            {selected.status === 'OPEN' ? (
              <>
                <Textarea
                  label="Resolution note (required)"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="What was discussed and what happens next"
                />
                <Button onClick={() => act('RESOLVE')} loading={busy} className="w-full">
                  RESOLVE
                </Button>
              </>
            ) : (
              <Button variant="ghost" onClick={() => act('REOPEN')} loading={busy} className="w-full">
                REOPEN
              </Button>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-black p-4 pb-28 space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">
            {access.canViewAll ? 'STAFF BREACHES' : 'MY RECORD'}
          </h1>
          <p className="font-mono text-xs text-grey-light mt-1 uppercase">
            {access.canViewAll ? 'CONDUCT REGISTER' : 'BREACHES RECORDED AGAINST YOU'}
          </p>
        </div>
        {access.canCreate && (
          <Button size="sm" onClick={openNew}>
            + NEW
          </Button>
        )}
      </div>

      {notice && <p className="font-mono text-xs uppercase text-success">{notice}</p>}
      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

      {access.canViewAll && staffFilter && (
        <div className="border border-info/60 px-3 py-2 flex items-center justify-between gap-2 flex-wrap">
          <span className="font-mono text-xs uppercase text-info">
            FILTERED TO {(visible[0]?.staffName ?? items[0]?.staffName ?? 'ONE PERSON').toUpperCase()}
          </span>
          <button
            type="button"
            onClick={() => setStaffFilter('')}
            className="font-mono text-xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:border-white hover:text-white transition-colors"
          >
            SHOW ALL
          </button>
        </div>
      )}

      <div className="flex gap-1">
        {(['ALL', 'OPEN'] as const).map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => setFilter(value)}
            className={`font-mono text-xs uppercase border px-3 py-1.5 transition-colors ${
              filter === value
                ? 'border-white text-white'
                : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
            }`}
          >
            {value}
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <p className="font-mono text-xs text-grey-light">
          {items.length === 0 ? 'NOTHING RECORDED.' : 'NO OPEN BREACHES.'}
        </p>
      ) : (
        <div className="space-y-2">
          {visible.map((row) => (
            <button
              key={row.id}
              type="button"
              onClick={() => openRow(row)}
              className="w-full text-left bg-grey-dark border border-grey-mid p-3 space-y-2 hover:border-white transition-colors"
            >
              <div className="flex items-center gap-2 flex-wrap">
                {access.canViewAll && (
                  <span className="font-mono text-xs font-semibold uppercase text-white">
                    {row.staffActive ? row.staffName ?? 'STAFF REMOVED' : 'STAFF REMOVED'}
                  </span>
                )}
                <Badge>{staffBreachKindLabel(row.kind)}</Badge>
                <Badge variant={SEVERITY_VARIANT[row.severity] ?? 'default'}>
                  {staffBreachSeverityLabel(row.severity)}
                </Badge>
                <Badge variant={row.status === 'OPEN' ? 'warning' : 'success'}>
                  {row.status === 'OPEN' ? 'OPEN' : 'RESOLVED'}
                </Badge>
                {!row.acknowledgedAt && <Badge variant="danger">NOT ACKED</Badge>}
              </div>
              <p className="font-mono text-xs text-white break-words">{row.summary}</p>
              <p className="font-mono text-xs uppercase text-grey-light">
                {describeBreachDate(row.occurredOn)}
              </p>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
