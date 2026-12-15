'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { pushToast } from '@/components/ui/Toast'
import { formatDateDMY, localDayKey } from '@/lib/date-nav'
import {
  forecastLinkPin,
  planBulkLinkPairs,
  validClerkPin,
} from '@/lib/swiftpos-staff'

interface StaffRef {
  id: string
  firstName: string
  lastName: string
  swiftPosId: string | null
  isActive: boolean
  email?: string | null
  employeeNumber?: string | null
  hasPin?: boolean
}

interface ClerkRow {
  clerkId: string
  name: string
  email?: string | null
  employeeNumber?: string | null
  status: 'LINKED' | 'SUGGESTED' | 'NEW'
  staffId: string | null
  staffName: string | null
  suggestedStaffId: string | null
  suggestedStaffName: string | null
  suggestConfidence: 'HIGH' | 'MEDIUM' | null
  suggestReason: string | null
  suggestNote: string | null
}

interface SyncChanges {
  added: { clerkId: string; name: string }[]
  renamed: { clerkId: string; name: string; previousName: string }[]
  missing: { clerkId: string; name: string }[]
}

interface SyncRun {
  id: string
  source: string
  status: string
  actorId: string | null
  clerkCount: number
  newCount: number
  renamedCount: number
  missingCount: number
  error: string | null
  changes: SyncChanges | null
  startedAt: string
  finishedAt: string | null
}

interface LinkEvent {
  id: string
  action: string
  staffId: string | null
  staffName: string | null
  clerkId: string | null
  clerkName: string | null
  actorId: string | null
  actorName: string | null
  pinSet: boolean
  note: string | null
  createdAt: string
}

interface StaffPayload {
  venueName: string
  baseUrl: string
  rows: ClerkRow[]
  staff: StaffRef[]
  lastRun?: SyncRun | null
  runs?: SyncRun[]
  recentEvents?: LinkEvent[]
}

interface BulkLinkRow {
  clerkId: string
  status: 'LINKED' | 'SKIPPED'
  reason?: string
  pinWarning?: string
}

interface BulkLinkResponse {
  ok?: boolean
  linked?: number
  skipped?: number
  results?: BulkLinkRow[]
  error?: string
}

const STATUS_CLASS: Record<ClerkRow['status'], string> = {
  LINKED: 'text-success',
  SUGGESTED: 'text-accent',
  NEW: 'text-grey-light',
}

function formatWhen(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const day = formatDateDMY(localDayKey(date))
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${day} ${hh}:${mm}`
}

function hasRunChanges(run: SyncRun): boolean {
  const changes = run.changes
  return Boolean(
    changes && (changes.added.length || changes.renamed.length || changes.missing.length),
  )
}

export function SwiftPosStaffSync({ venueId }: { venueId: string }) {
  const [data, setData] = useState<StaffPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [selected, setSelected] = useState<Record<string, string>>({})
  const [pins, setPins] = useState<Record<string, string>>({})
  const [showRunDetails, setShowRunDetails] = useState(false)
  const [showBulk, setShowBulk] = useState(false)
  const [bulkBusy, setBulkBusy] = useState(false)

  const load = useCallback(async () => {
    if (!venueId) return
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`/api/admin/swiftpos/staff?venueId=${encodeURIComponent(venueId)}`)
      const body = (await res.json().catch(() => ({}))) as Partial<StaffPayload> & { error?: string }
      if (!res.ok) {
        setError(String(body.error ?? 'COULD NOT LOAD SWIFTPOS STAFF'))
        // The server keeps the run history on a vendor failure so the LAST SYNC
        // panel and RECENT CHANGES still render.
        if (body.lastRun !== undefined || body.recentEvents !== undefined || body.staff !== undefined) {
          setData((prev) => ({
            venueName: body.venueName ?? prev?.venueName ?? '',
            baseUrl: body.baseUrl ?? prev?.baseUrl ?? '',
            rows: body.rows ?? prev?.rows ?? [],
            staff: body.staff ?? prev?.staff ?? [],
            lastRun: body.lastRun ?? prev?.lastRun ?? null,
            runs: body.runs ?? prev?.runs ?? [],
            recentEvents: body.recentEvents ?? prev?.recentEvents ?? [],
          }))
        } else {
          setData(null)
        }
        return
      }
      setData(body as StaffPayload)
      setSelected(
        Object.fromEntries((body.rows ?? []).map((r) => [r.clerkId, r.suggestedStaffId ?? ''])),
      )
      setPins(
        Object.fromEntries(
          (body.rows ?? [])
            .filter((r) => r.status !== 'LINKED' && validClerkPin(r.clerkId))
            .map((r) => [r.clerkId, r.clerkId]),
        ),
      )
    } catch {
      setData(null)
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setLoading(false)
    }
  }, [venueId])

  useEffect(() => {
    load()
  }, [load])

  async function refreshNow() {
    setBusy('REFRESH')
    setError('')
    try {
      const res = await fetch('/api/admin/swiftpos/staff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId, action: 'REFRESH' }),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        pushToast(String(body.error ?? 'REFRESH FAILED'), 'error')
      } else {
        pushToast('CLERKS REFRESHED', 'success')
      }
    } catch {
      pushToast('COULD NOT REACH THE SERVER', 'error')
    } finally {
      setBusy('')
      await load()
    }
  }

  async function act(row: ClerkRow, action: 'LINK' | 'UNLINK' | 'CREATE') {
    setBusy(`${action}:${row.clerkId}`)
    const res = await fetch('/api/admin/swiftpos/staff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId,
        action,
        clerkId: row.clerkId,
        clerkName: row.name,
        staffId: action === 'UNLINK' ? row.staffId : selected[row.clerkId] || undefined,
        pin: action === 'UNLINK' ? undefined : pins[row.clerkId] || row.clerkId,
      }),
    })
    const body = await res.json().catch(() => ({}))
    setBusy('')
    if (!res.ok) {
      pushToast(String(body.error ?? 'ACTION FAILED'), 'error')
      return
    }
    if (action === 'LINK') {
      const warning = typeof body.pinWarning === 'string' ? body.pinWarning : ''
      pushToast(
        body.pinSet ? 'STAFF LINKED — PIN SET FROM CLERK ID' : warning ? `STAFF LINKED — ${warning}` : 'STAFF LINKED',
        body.pinSet || !warning ? 'success' : 'info',
      )
    } else {
      pushToast(action === 'UNLINK' ? 'STAFF UNLINKED' : 'STAFF CREATED', 'success')
    }
    await load()
  }

  async function confirmBulkLink() {
    if (bulkPlan.pairs.length === 0) return
    setBulkBusy(true)
    setError('')
    try {
      const res = await fetch('/api/admin/swiftpos/staff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId,
          action: 'BULK_LINK',
          clerkIds: bulkPlan.pairs.map((pair) => pair.clerkId),
        }),
      })
      const body = (await res.json().catch(() => ({}))) as BulkLinkResponse
      if (!res.ok) {
        pushToast(String(body.error ?? 'BULK LINK FAILED'), 'error')
        return
      }
      const linked = body.linked ?? 0
      const skipped = body.skipped ?? 0
      pushToast(
        skipped > 0 ? `LINKED ${linked} STAFF — ${skipped} SKIPPED` : `LINKED ${linked} STAFF`,
        linked > 0 ? 'success' : 'info',
      )
      const results = Array.isArray(body.results) ? body.results : []
      for (const row of results) {
        if (row.status === 'SKIPPED') {
          pushToast(`CLERK ${row.clerkId} SKIPPED — ${row.reason ?? 'NOT SUGGESTED'}`, 'info')
        } else if (row.pinWarning) {
          pushToast(`CLERK ${row.clerkId} — ${row.pinWarning}`, 'info')
        }
      }
      setShowBulk(false)
    } catch {
      pushToast('COULD NOT REACH THE SERVER', 'error')
    } finally {
      setBulkBusy(false)
      await load()
    }
  }

  if (loading && !data) {
    return <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
  }

  const staffOptions = (data?.staff ?? [])
    .filter((s) => !s.swiftPosId)
    .map((s) => ({
      value: s.id,
      label: `${s.firstName} ${s.lastName}`.trim() + (s.isActive ? '' : ' · INACTIVE'),
    }))

  const linked = data?.rows.filter((r) => r.status === 'LINKED').length ?? 0
  const bulkPlan = planBulkLinkPairs(data?.rows ?? [])
  const staffById = new Map((data?.staff ?? []).map((s) => [s.id, s]))
  const lastRun = data?.lastRun ?? null
  const recentEvents = data?.recentEvents ?? []

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-mono text-sm uppercase tracking-widest text-white">SWIFTPOS STAFF</h2>
          <p className="font-mono text-2xs uppercase text-grey-light mt-0.5">
            PULL CLERKS FROM SWIFTDOSNET AND LINK THEM TO VENUE STAFF — OR CREATE A FLOOR PROFILE.
            THE DAILY REFRESH ONLY SNAPSHOTS CLERKS — IT NEVER LINKS, CREATES OR UNLINKS STAFF.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setShowBulk(true)}
            disabled={bulkPlan.pairs.length === 0}
          >
            LINK ALL SUGGESTED ({bulkPlan.pairs.length})
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={refreshNow}
            loading={busy === 'REFRESH'}
          >
            ↻ REFRESH NOW
          </Button>
        </div>
      </div>

      {error && <p className="font-mono text-xs text-danger border border-danger p-2">{error}</p>}

      {data && (
        <>
          <div className="border border-grey-mid p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">LAST SYNC</h3>
              <span className="font-mono text-2xs uppercase text-grey-light">
                {lastRun ? formatWhen(lastRun.startedAt) : 'NEVER'}
              </span>
            </div>
            {lastRun ? (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <Stat label="SOURCE" value={lastRun.source} />
                  <Stat
                    label="STATUS"
                    value={lastRun.status}
                    tone={lastRun.status === 'FAILED' ? 'danger' : 'success'}
                  />
                  <Stat label="CLERKS" value={String(lastRun.clerkCount)} />
                  <Stat
                    label="CHANGES"
                    value={`NEW ${lastRun.newCount} · RENAMED ${lastRun.renamedCount} · NO LONGER LISTED ${lastRun.missingCount}`}
                  />
                </div>
                {lastRun.status === 'FAILED' && (
                  <p className="font-mono text-xs text-danger">{lastRun.error ?? 'SYNC FAILED'}</p>
                )}
                {lastRun.status === 'OK' && lastRun.changes === null && (
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    BASELINE SAVED — FUTURE RUNS REPORT NEW, RENAMED AND NO LONGER LISTED CLERKS.
                  </p>
                )}
                {lastRun.status === 'OK' && lastRun.changes !== null && (
                  <>
                    {hasRunChanges(lastRun) ? (
                      <Button size="sm" variant="ghost" onClick={() => setShowRunDetails(!showRunDetails)}>
                        {showRunDetails ? 'HIDE DETAILS' : 'SHOW DETAILS'}
                      </Button>
                    ) : (
                      <p className="font-mono text-2xs uppercase text-grey-light">
                        NO CHANGES SINCE THE LAST RUN.
                      </p>
                    )}
                    {showRunDetails && lastRun.changes && (
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 border-t border-grey-mid pt-2">
                        <RunList title="NEW" rows={lastRun.changes.added.map((r) => `${r.clerkId} · ${r.name || '—'}`)} />
                        <RunList
                          title="RENAMED"
                          rows={lastRun.changes.renamed.map(
                            (r) => `${r.clerkId} · ${r.previousName || '—'} → ${r.name || '—'}`,
                          )}
                        />
                        <RunList title="NO LONGER LISTED" rows={lastRun.changes.missing.map((r) => `${r.clerkId} · ${r.name || '—'}`)} />
                      </div>
                    )}
                  </>
                )}
              </>
            ) : (
              <p className="font-mono text-2xs uppercase text-grey-light">NO SYNC HAS RUN YET.</p>
            )}
          </div>

          <div className="grid grid-cols-3 gap-3 border border-grey-mid p-3">
            <Stat label="CLERKS" value={String(data.rows.length)} />
            <Stat label="LINKED" value={`${linked} / ${data.rows.length}`} />
            <Stat label="UNLINKED" value={String(data.rows.length - linked)} />
          </div>

          <div className="border border-grey-mid">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse font-mono text-xs">
                <thead>
                  <tr className="bg-grey-dark/40">
                    {['CLERK', 'NAME', 'STATUS', 'STAFF', 'PIN', 'ACTION'].map((h) => (
                      <th key={h} className="text-left uppercase tracking-wider text-grey-light px-3 py-1.5 border-b border-grey-mid whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-3 py-3 text-grey-light uppercase">NO CLERKS RETURNED BY SWIFTDOSNET.</td>
                    </tr>
                  )}
                  {data.rows.map((row) => {
                    const pin = pins[row.clerkId] ?? ''
                    const rowBusy = busy.endsWith(`:${row.clerkId}`)
                    return (
                      <tr key={row.clerkId} className="border-b border-grey-mid last:border-b-0 text-white">
                        <td className="px-3 py-2 align-middle">{row.clerkId}</td>
                        <td className="px-3 py-2 align-middle">{row.name || '—'}</td>
                        <td className={`px-3 py-2 align-middle uppercase ${STATUS_CLASS[row.status]}`}>
                          <span>{row.status}</span>
                          {row.status === 'SUGGESTED' && row.suggestReason && (
                            <span className="ml-2 inline-block border border-grey-mid px-1 py-0.5 text-2xs text-accent">
                              {row.suggestConfidence ?? 'HIGH'} · {row.suggestReason}
                            </span>
                          )}
                          {row.suggestNote && (
                            <span className="ml-2 inline-block border border-danger px-1 py-0.5 text-2xs text-danger">
                              {row.suggestNote}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 align-middle min-w-[12rem]">
                          {row.status === 'LINKED' ? (
                            <span className="uppercase">{row.staffName?.trim() || 'LINKED STAFF'}</span>
                          ) : (
                            <Select
                              aria-label={`STAFF FOR CLERK ${row.clerkId}`}
                              value={selected[row.clerkId] ?? ''}
                              onChange={(e) => setSelected({ ...selected, [row.clerkId]: e.target.value })}
                              options={staffOptions}
                              placeholder="CHOOSE STAFF"
                            />
                          )}
                        </td>
                        <td className="px-3 py-2 align-middle">
                          {row.status !== 'LINKED' ? (
                            <Input
                              aria-label={`PIN FOR CLERK ${row.clerkId}`}
                              value={pin}
                              onChange={(e) => setPins({ ...pins, [row.clerkId]: e.target.value })}
                              maxLength={4}
                              inputMode="numeric"
                              className="w-20"
                            />
                          ) : (
                            <span className="text-grey-mid">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2 align-middle">
                          <div className="flex flex-wrap items-center gap-2">
                            {row.status === 'LINKED' ? (
                              <Button
                                size="sm"
                                variant="danger"
                                aria-label={`UNLINK CLERK ${row.clerkId}`}
                                onClick={() => act(row, 'UNLINK')}
                                loading={rowBusy}
                              >
                                UNLINK
                              </Button>
                            ) : (
                              <>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  aria-label={`LINK CLERK ${row.clerkId}`}
                                  disabled={!selected[row.clerkId]}
                                  onClick={() => act(row, 'LINK')}
                                  loading={rowBusy}
                                >
                                  LINK
                                </Button>
                                <Button
                                  size="sm"
                                  aria-label={`CREATE STAFF FOR CLERK ${row.clerkId}`}
                                  disabled={!validClerkPin(pin)}
                                  title={validClerkPin(pin) ? undefined : 'PIN MUST BE 1–4 DIGITS'}
                                  onClick={() => act(row, 'CREATE')}
                                  loading={rowBusy}
                                >
                                  CREATE
                                </Button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {recentEvents.length > 0 && (
            <div className="border border-grey-mid">
              <div className="px-3 py-1.5 bg-grey-dark/30 border-b border-grey-mid">
                <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">RECENT CHANGES</h3>
              </div>
              <ul className="divide-y divide-grey-mid">
                {recentEvents.slice(0, 10).map((event) => (
                  <li key={event.id} className="px-3 py-2 font-mono text-xs text-white">
                    <span className={event.action === 'UNLINK' ? 'text-danger' : 'text-success'}>
                      {event.action}
                    </span>{' '}
                    <span className="uppercase">{event.staffName ?? event.staffId ?? 'UNKNOWN STAFF'}</span>
                    {event.clerkId ? ` · CLERK ${event.clerkId}` : ''}
                    {event.pinSet ? ' · PIN SET' : ''}
                    {' · '}
                    <span className="text-grey-light uppercase">
                      {event.actorName ?? event.actorId ?? 'SYSTEM'} · {formatWhen(event.createdAt)}
                    </span>
                    {event.note ? ` · ${event.note}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
            CREATING A PROFILE MAKES A FLOOR-STAFF MEMBER IN THIS VENUE AND USES THE CLERK NUMBER AS THE
            1–4 DIGIT WORKER PIN. THE PIN CAN BE CHANGED LATER. UNLINKING KEEPS THE STAFF PROFILE.
            A CLERK MISSING FROM THE FEED IS NEVER AUTO-UNLINKED.
          </p>
        </>
      )}

      <Modal isOpen={showBulk} onClose={() => setShowBulk(false)} title="LINK SUGGESTED PAIRS" size="lg">
        <div className="space-y-4">
          <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
            THESE PAIRS WERE SUGGESTED FROM EMAIL, EMPLOYEE NUMBER OR AN EXACT NAME. NOTHING IS
            LINKED UNTIL YOU CONFIRM, AND THE SERVER RE-CHECKS EVERY SUGGESTION FIRST.
          </p>
          <div className="divide-y divide-grey-mid border border-grey-mid">
            {bulkPlan.pairs.map((pair) => {
              const staff = staffById.get(pair.staffId)
              return (
                <div key={pair.clerkId} className="px-3 py-2 space-y-0.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs uppercase text-white">
                      {pair.staffName ||
                        `${staff?.firstName ?? ''} ${staff?.lastName ?? ''}`.trim() ||
                        'UNKNOWN STAFF'}
                    </span>
                    <span className="font-mono text-2xs uppercase text-grey-light">
                      CLERK {pair.clerkId} · {pair.clerkName || '—'}
                    </span>
                  </div>
                  <div className="font-mono text-2xs uppercase text-accent">
                    {pair.confidence ?? 'HIGH'} · {pair.reason ?? 'SUGGESTED'}
                  </div>
                  <div className="font-mono text-2xs uppercase text-grey-light">
                    {staff
                      ? forecastLinkPin(Boolean(staff.hasPin), pair.clerkId)
                      : 'PIN OUTCOME UNKNOWN — STAFF MISSING'}
                  </div>
                </div>
              )
            })}
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={confirmBulkLink} loading={bulkBusy}>
              APPLY
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setShowBulk(false)}>
              CANCEL
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone?: 'success' | 'danger'
}) {
  return (
    <div>
      <div className="font-mono text-2xs uppercase text-grey-light mb-0.5">{label}</div>
      <div
        className={`font-mono text-sm ${tone === 'danger' ? 'text-danger' : tone === 'success' ? 'text-success' : 'text-white'}`}
      >
        {value}
      </div>
    </div>
  )
}

function RunList({ title, rows }: { title: string; rows: string[] }) {
  return (
    <div>
      <div className="font-mono text-2xs uppercase text-grey-light mb-1">{title}</div>
      {rows.length === 0 ? (
        <div className="font-mono text-2xs uppercase text-grey-light">—</div>
      ) : (
        <ul className="space-y-0.5">
          {rows.map((row) => (
            <li key={row} className="font-mono text-2xs uppercase text-white">
              {row}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
