'use client'

import { useCallback, useEffect, useState } from 'react'
import { describePlateStatus, describeRequestStatus, requestKind } from '@/lib/staff-parking'

interface StaffRef {
  firstName: string
  lastName: string
}

interface AreaRef {
  id: string
  name: string
}

interface StaffArea {
  id: string
  name: string
  notes: string | null
  isActive: boolean
  sortOrder: number
  plateCount: number
  pendingCount: number
}

interface StaffPlate {
  id: string
  staffId: string
  plate: string
  status: string
  enteredInSystem: boolean
  approvedAt: string | null
  createdAt: string
  staffParkingAreaId?: string | null
  area?: AreaRef | null
  staff?: StaffRef | null
}

interface StaffPlateRequest {
  id: string
  staffId: string
  plate: string
  previousPlate: string | null
  reason: string | null
  status: string
  reviewNote: string | null
  createdAt: string
  staffParkingAreaId?: string | null
  area?: AreaRef | null
  staff?: StaffRef | null
}

interface StaffPlatesData {
  requests: StaffPlateRequest[]
  plates: StaffPlate[]
  counts: { pending: number; toEnter: number; active: number }
  timezone: string
  /** #424: shared receiver flags + source label. */
  shared?: boolean
  canEdit?: boolean
  sharedFrom?: { venueId: string; venueName: string } | null
}

interface AreaForm {
  id?: string
  name: string
  notes: string
  isActive: boolean
  sortOrder: number
}

const EMPTY_AREA_FORM: AreaForm = {
  name: '',
  notes: '',
  isActive: true,
  sortOrder: 0,
}

function staffName(staff: StaffRef | null | undefined): string {
  if (!staff) return 'UNKNOWN'
  return `${staff.firstName} ${staff.lastName}`.trim()
}

function formatDate(value: string | null, timezone: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('en-NZ', {
    timeZone: timezone,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

function areaNameOf(row: { area?: AreaRef | null }): string {
  return row.area?.name ?? 'UNASSIGNED'
}

function groupByArea<T extends { id: string; area?: AreaRef | null }>(
  rows: T[],
): { key: string; name: string; rows: T[] }[] {
  const groups = new Map<string, { key: string; name: string; rows: T[] }>()
  for (const row of rows) {
    const key = row.area?.id ?? 'unassigned'
    const group = groups.get(key) ?? { key, name: areaNameOf(row), rows: [] }
    group.rows.push(row)
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name))
}

type PanelTab = 'approve' | 'enter' | 'all'

export function StaffPlatesPanel({
  venueId,
  readOnly: readOnlyProp = false,
}: {
  venueId: string
  /** #424: shared receiver — owner-only admin writes are disabled. */
  readOnly?: boolean
}) {
  const [data, setData] = useState<StaffPlatesData | null>(null)
  const [areas, setAreas] = useState<StaffArea[]>([])
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<PanelTab>('approve')
  const [areaFilter, setAreaFilter] = useState('ALL')
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [areaForm, setAreaForm] = useState<AreaForm | null>(null)
  const [deleteAreaId, setDeleteAreaId] = useState<string | null>(null)
  const [movePlateId, setMovePlateId] = useState<string | null>(null)
  const [moveTarget, setMoveTarget] = useState('')

  const readOnly =
    readOnlyProp || data?.shared === true || data?.canEdit === false
  const sharedName = data?.sharedFrom?.venueName ?? null
  const sharedBanner =
    readOnly && sharedName
      ? `SHARED FROM ${sharedName} - MANAGE FREE THE PARKING IN ${sharedName}`
      : null

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [platesRes, areasRes] = await Promise.all([
        fetch(`/api/admin/parking/staff-plates?venueId=${encodeURIComponent(venueId)}`),
        fetch(`/api/admin/parking/staff-areas?venueId=${encodeURIComponent(venueId)}`),
      ])
      if (!platesRes.ok || !areasRes.ok) {
        setError('COULD NOT LOAD STAFF PLATES')
        return
      }
      const platesBody = (await platesRes.json()) as StaffPlatesData
      const areasBody = (await areasRes.json()) as { areas?: StaffArea[] }
      setData(platesBody)
      setAreas(areasBody.areas ?? [])
      setError('')
    } catch {
      setError('COULD NOT LOAD STAFF PLATES')
    } finally {
      setLoading(false)
    }
  }, [venueId])

  useEffect(() => {
    void load()
  }, [load])

  async function review(id: string, action: 'APPROVE' | 'REJECT') {
    if (readOnly) return
    setBusy(id)
    setError('')
    setMessage('')
    try {
      const res = await fetch(`/api/admin/parking/staff-plates/${id}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, note: notes[id] || undefined }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error || 'COULD NOT SAVE THAT DECISION')
        return
      }
      setMessage(action === 'APPROVE' ? 'PLATE APPROVED' : 'REQUEST REJECTED')
      await load()
    } catch {
      setError('COULD NOT CONNECT — TRY AGAIN')
    } finally {
      setBusy(null)
    }
  }

  async function toggleEntered(plate: StaffPlate) {
    if (readOnly) return
    setBusy(plate.id)
    setError('')
    setMessage('')
    try {
      const res = await fetch(`/api/admin/parking/staff-plates/${plate.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enteredInSystem: !plate.enteredInSystem }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error || 'COULD NOT UPDATE THAT PLATE')
        return
      }
      await load()
    } catch {
      setError('COULD NOT CONNECT — TRY AGAIN')
    } finally {
      setBusy(null)
    }
  }

  async function saveArea() {
    if (readOnly || !areaForm) return
    setBusy('area')
    setError('')
    setMessage('')
    try {
      const res = await fetch(
        areaForm.id
          ? `/api/admin/parking/staff-areas/${areaForm.id}`
          : '/api/admin/parking/staff-areas',
        {
          method: areaForm.id ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            venueId,
            name: areaForm.name,
            notes: areaForm.notes || null,
            isActive: areaForm.isActive,
            sortOrder: areaForm.sortOrder,
          }),
        },
      )
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error || 'COULD NOT SAVE THAT AREA')
        return
      }
      setAreaForm(null)
      setMessage(areaForm.id ? 'AREA SAVED' : 'AREA ADDED')
      await load()
    } catch {
      setError('COULD NOT CONNECT — TRY AGAIN')
    } finally {
      setBusy(null)
    }
  }

  async function deleteArea(id: string) {
    if (readOnly) return
    setBusy('area')
    setError('')
    setMessage('')
    try {
      const res = await fetch(`/api/admin/parking/staff-areas/${id}`, { method: 'DELETE' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error || 'COULD NOT DELETE THAT AREA')
        return
      }
      setDeleteAreaId(null)
      setMessage('AREA DELETED')
      await load()
    } catch {
      setError('COULD NOT CONNECT — TRY AGAIN')
    } finally {
      setBusy(null)
    }
  }

  async function movePlate(id: string) {
    if (readOnly || !moveTarget) return
    setBusy(id)
    setError('')
    setMessage('')
    try {
      const res = await fetch(`/api/admin/parking/staff-plates/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ staffParkingAreaId: moveTarget }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error || 'COULD NOT MOVE THAT PLATE')
        return
      }
      setMovePlateId(null)
      setMoveTarget('')
      setMessage('PLATE MOVED')
      await load()
    } catch {
      setError('COULD NOT CONNECT — TRY AGAIN')
    } finally {
      setBusy(null)
    }
  }

  const requests = data?.requests ?? []
  const plates = data?.plates ?? []
  const inFilter = (row: { area?: AreaRef | null }) =>
    areaFilter === 'ALL' || row.area?.id === areaFilter
  const pending = requests.filter((row) => row.status === 'PENDING' && inFilter(row))
  const toEnter = plates.filter(
    (row) => row.status === 'ACTIVE' && !row.enteredInSystem && inFilter(row),
  )
  const visiblePlates = plates.filter(inFilter)
  const visibleRequests = requests.filter(inFilter)
  const timezone = data?.timezone || 'Pacific/Auckland'
  const moveOptions = areas.filter((area) => area.isActive)

  function renderMove(plate: StaffPlate) {
    // Retired rows keep their historical area.
    if (plate.status !== 'ACTIVE') return null
    if (readOnly) return null
    if (movePlateId !== plate.id) {
      const hasOther = moveOptions.some((area) => area.id !== plate.area?.id)
      if (!hasOther) return null
      return (
        <button
          type="button"
          onClick={() => {
            const first = moveOptions.find((area) => area.id !== plate.area?.id)
            if (!first) return
            setMovePlateId(plate.id)
            setMoveTarget(first.id)
            setError('')
            setMessage('')
          }}
          className="shrink-0 border border-grey-mid px-2 py-1 font-mono text-2xs uppercase text-grey-light hover:border-white hover:text-white"
        >
          MOVE
        </button>
      )
    }

    return (
      <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-grey-mid pt-2">
        <select
          value={moveTarget}
          onChange={(e) => setMoveTarget(e.target.value)}
          aria-label={`MOVE ${plate.plate} TO AREA`}
          className="border border-grey-mid bg-black px-2 py-1 font-mono text-xs text-white outline-none focus:border-white"
        >
          {moveOptions
            .filter((area) => area.id !== plate.area?.id)
            .map((area) => (
              <option key={area.id} value={area.id}>
                {area.name}
              </option>
            ))}
        </select>
        <button
          type="button"
          disabled={busy === plate.id || !moveTarget}
          onClick={() => void movePlate(plate.id)}
          className="border border-white bg-white px-2 py-1 font-mono text-2xs font-bold uppercase text-black disabled:opacity-40"
        >
          SAVE MOVE
        </button>
        <button
          type="button"
          onClick={() => {
            setMovePlateId(null)
            setMoveTarget('')
          }}
          className="border border-grey-mid px-2 py-1 font-mono text-2xs uppercase text-grey-light"
        >
          CANCEL
        </button>
      </div>
    )
  }

  return (
    <div className="space-y-3" id="staff-plates-panel">
      {sharedBanner && (
        <div
          data-testid="staff-plates-shared-banner"
          className="border border-warning/50 bg-warning/10 px-3 py-2 font-mono text-xs uppercase text-warning"
        >
          {sharedBanner}
        </div>
      )}
      <div className="flex items-center gap-2 flex-wrap">
        <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">
          STAFF NUMBER PLATES
        </h3>
        <span className="border border-warning/40 px-2 py-0.5 font-mono text-2xs uppercase text-warning">
          {data?.counts.pending ?? 0} TO APPROVE
        </span>
        <span className="border border-grey-mid px-2 py-0.5 font-mono text-2xs uppercase text-grey-light">
          {data?.counts.toEnter ?? 0} TO ENTER
        </span>
      </div>

      {/* AREAS */}
      <div className="border border-grey-mid p-3 space-y-2">
        <div className="flex items-center gap-2">
          <h4 className="flex-1 font-mono text-2xs uppercase tracking-wider text-grey-light">
            PARKING AREAS ({areas.length})
          </h4>
          <button
            type="button"
            disabled={readOnly}
            onClick={() => {
              setAreaForm({ ...EMPTY_AREA_FORM })
              setError('')
              setMessage('')
            }}
            className="border border-grey-mid px-2 py-1 font-mono text-2xs uppercase text-white hover:border-white disabled:opacity-40"
          >
            + ADD AREA
          </button>
        </div>
        <p className="font-mono text-2xs uppercase text-grey-light">
          A PLATE BELONGS TO ONE AREA. STAFF PICK THEIR AREA WHEN THEY ADD A PLATE. USE MOVE TO
          SPLIT PLATES THE BOOT BACKFILL PUT IN ONE DEFAULT AREA.
        </p>

        {areas.length === 0 ? (
          <p className="font-mono text-xs text-grey-light">
            NO AREAS YET. ADD ONE SO STAFF CAN REGISTER A PLATE.
          </p>
        ) : (
          <div className="divide-y divide-grey-mid border border-grey-mid">
            {areas.map((area) => (
              <div key={area.id} className="px-3 py-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono text-sm text-white">
                      {area.name}
                      {!area.isActive && (
                        <span className="ml-2 border border-grey-mid px-1.5 py-0.5 font-mono text-2xs uppercase text-grey-light">
                          INACTIVE
                        </span>
                      )}
                    </p>
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      {area.plateCount} PLATE(S) · {area.pendingCount} PENDING · SORT{' '}
                      {area.sortOrder}
                    </p>
                    {area.notes && (
                      <p className="font-mono text-2xs text-grey-light">{area.notes}</p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => {
                        setAreaForm({
                          id: area.id,
                          name: area.name,
                          notes: area.notes ?? '',
                          isActive: area.isActive,
                          sortOrder: area.sortOrder,
                        })
                        setError('')
                        setMessage('')
                      }}
                      className="border border-grey-mid px-2 py-1 font-mono text-2xs uppercase text-white hover:border-white disabled:opacity-40"
                    >
                      EDIT
                    </button>
                    {deleteAreaId === area.id ? (
                      <>
                        <button
                          type="button"
                          disabled={busy === 'area'}
                          onClick={() => void deleteArea(area.id)}
                          className="border border-danger px-2 py-1 font-mono text-2xs font-bold uppercase text-danger disabled:opacity-40"
                        >
                          CONFIRM DELETE
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteAreaId(null)}
                          className="border border-grey-mid px-2 py-1 font-mono text-2xs uppercase text-grey-light"
                        >
                          CANCEL
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={readOnly}
                        onClick={() => setDeleteAreaId(area.id)}
                        className="border border-grey-mid px-2 py-1 font-mono text-2xs uppercase text-danger hover:border-danger disabled:opacity-40"
                      >
                        DELETE
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {areaForm && (
          <div className="space-y-2 border border-grey-mid p-3">
            <p className="font-mono text-2xs uppercase tracking-wider text-white">
              {areaForm.id ? 'EDIT PARKING AREA' : 'NEW PARKING AREA'}
            </p>
            <input
              value={areaForm.name}
              disabled={readOnly}
              onChange={(e) =>
                setAreaForm((current) => (current ? { ...current, name: e.target.value } : current))
              }
              placeholder="BACK LOT"
              className="w-full border border-grey-mid bg-black px-2 py-1.5 font-mono text-xs text-white outline-none focus:border-white disabled:opacity-40"
            />
            <input
              value={areaForm.notes}
              onChange={(e) =>
                setAreaForm((current) =>
                  current ? { ...current, notes: e.target.value } : current,
                )
              }
              placeholder="NOTE FOR STAFF (OPTIONAL)"
              className="w-full border border-grey-mid bg-black px-2 py-1.5 font-mono text-xs text-white outline-none focus:border-white"
            />
            <div className="flex items-center gap-3 flex-wrap">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={areaForm.isActive}
                  onChange={(e) =>
                    setAreaForm((current) =>
                      current ? { ...current, isActive: e.target.checked } : current,
                    )
                  }
                  className="h-4 w-4 accent-white"
                />
                <span className="font-mono text-2xs uppercase text-white">ACTIVE</span>
              </label>
              <label className="flex items-center gap-2">
                <span className="font-mono text-2xs uppercase text-grey-light">SORT</span>
                <input
                  type="number"
                  value={areaForm.sortOrder}
                  onChange={(e) =>
                    setAreaForm((current) =>
                      current ? { ...current, sortOrder: Number(e.target.value) } : current,
                    )
                  }
                  className="w-20 border border-grey-mid bg-black px-2 py-1 text-right font-mono text-xs text-white outline-none focus:border-white"
                />
              </label>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={readOnly || busy === 'area' || !areaForm.name.trim()}
                onClick={() => void saveArea()}
                className="border border-white bg-white px-3 py-1.5 font-mono text-2xs font-bold uppercase text-black disabled:opacity-40"
              >
                SAVE AREA
              </button>
              <button
                type="button"
                onClick={() => setAreaForm(null)}
                className="border border-grey-mid px-3 py-1.5 font-mono text-2xs uppercase text-white"
              >
                CANCEL
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="flex border border-grey-mid">
        {(
          [
            ['approve', `TO APPROVE (${pending.length})`],
            ['enter', `TO ENTER (${toEnter.length})`],
            ['all', 'ALL PLATES'],
          ] as [PanelTab, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`flex-1 border-r border-grey-mid px-2 py-2 font-mono text-2xs uppercase tracking-wider last:border-r-0 ${
              tab === id ? 'bg-white text-black' : 'text-grey-light'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <label className="flex items-center gap-2">
        <span className="font-mono text-2xs uppercase text-grey-light">AREA</span>
        <select
          value={areaFilter}
          onChange={(e) => setAreaFilter(e.target.value)}
          className="border border-grey-mid bg-black px-2 py-1 font-mono text-xs text-white outline-none focus:border-white"
        >
          <option value="ALL">ALL AREAS</option>
          {areas.map((area) => (
            <option key={area.id} value={area.id}>
              {area.name}
            </option>
          ))}
        </select>
      </label>

      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : (
        <>
          {(tab === 'approve' || tab === 'all') && (
            <div className="space-y-2">
              {pending.length === 0 ? (
                <p className="font-mono text-xs text-grey-light">NOTHING WAITING FOR APPROVAL.</p>
              ) : (
                groupByArea(pending).map((group) => (
                  <div key={group.key} className="space-y-2">
                    <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">
                      AREA: {group.name}
                    </p>
                    {group.rows.map((row) => (
                      <div key={row.id} className="border border-grey-mid p-3 space-y-2">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-mono text-sm text-white">
                              {staffName(row.staff)} · {row.plate}
                            </p>
                            <p className="font-mono text-2xs uppercase text-grey-light">
                              {requestKind(row.previousPlate)}
                              {row.previousPlate ? ` FROM ${row.previousPlate}` : ''} ·{' '}
                              {formatDate(row.createdAt, timezone)}
                            </p>
                          </div>
                          <span className="shrink-0 border border-warning/40 px-2 py-0.5 font-mono text-2xs uppercase text-warning">
                            {describeRequestStatus(row.status)}
                          </span>
                        </div>
                        {row.reason && (
                          <p className="font-mono text-xs text-white">REASON: {row.reason}</p>
                        )}
                        <input
                          value={notes[row.id] ?? ''}
                          disabled={readOnly}
                          onChange={(e) =>
                            setNotes((current) => ({ ...current, [row.id]: e.target.value }))
                          }
                          placeholder="NOTE (OPTIONAL)"
                          className="w-full border border-grey-mid bg-black px-2 py-1.5 font-mono text-xs text-white outline-none focus:border-white disabled:opacity-40"
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => void review(row.id, 'APPROVE')}
                            disabled={readOnly || busy === row.id}
                            className="border border-success py-2 font-mono text-xs font-bold uppercase text-success disabled:opacity-40"
                          >
                            APPROVE
                          </button>
                          <button
                            type="button"
                            onClick={() => void review(row.id, 'REJECT')}
                            disabled={readOnly || busy === row.id}
                            className="border border-danger py-2 font-mono text-xs font-bold uppercase text-danger disabled:opacity-40"
                          >
                            REJECT
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ))
              )}
            </div>
          )}

          {(tab === 'enter' || tab === 'all') && (
            <div className="border border-grey-mid">
              {toEnter.length === 0 && tab === 'enter' ? (
                <p className="px-3 py-3 font-mono text-xs text-grey-light">
                  EVERY APPROVED PLATE HAS BEEN ENTERED.
                </p>
              ) : (
                <div className="divide-y divide-grey-mid">
                  {groupByArea(tab === 'enter' ? toEnter : visiblePlates).map((group) => (
                    <div key={group.key}>
                      <div className="border-b border-grey-mid bg-grey-dark/30 px-3 py-1.5">
                        <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">
                          AREA: {group.name}
                        </p>
                      </div>
                      {group.rows.map((plate) => (
                        <div key={plate.id} className="px-3 py-2">
                          <div className="flex items-center gap-3">
                            <input
                              type="checkbox"
                              checked={plate.enteredInSystem}
                              onChange={() => void toggleEntered(plate)}
                              disabled={readOnly || busy === plate.id || plate.status !== 'ACTIVE'}
                              className="h-5 w-5 accent-white disabled:opacity-40"
                              aria-label={`ENTERED ${plate.plate}`}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block font-mono text-sm text-white">
                                {plate.plate} · {staffName(plate.staff)}
                              </span>
                              <span className="block font-mono text-2xs uppercase text-grey-light">
                                {describePlateStatus(plate.status)} ·{' '}
                                {plate.enteredInSystem
                                  ? 'IN THE SYSTEM'
                                  : 'NOT IN THE SYSTEM YET'}
                              </span>
                            </span>
                            {renderMove(plate)}
                          </div>
                        </div>
                      ))}
                    </div>
                  ))}
                  {(tab === 'enter' ? toEnter : visiblePlates).length === 0 && (
                    <p className="px-3 py-3 font-mono text-xs text-grey-light">NO PLATES YET.</p>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'all' && (
            <div className="border border-grey-mid">
              <div className="border-b border-grey-mid px-3 py-2">
                <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">
                  EVERY REQUEST
                </p>
              </div>
              <div className="divide-y divide-grey-mid">
                {visibleRequests.length === 0 && (
                  <p className="px-3 py-3 font-mono text-xs text-grey-light">NONE YET.</p>
                )}
                {groupByArea(visibleRequests).map((group) => (
                  <div key={group.key}>
                    <div className="border-b border-grey-mid bg-grey-dark/30 px-3 py-1.5">
                      <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">
                        AREA: {group.name}
                      </p>
                    </div>
                    {group.rows.map((row) => (
                      <div key={row.id} className="px-3 py-2">
                        <p className="font-mono text-xs text-white">
                          {staffName(row.staff)} · {row.plate}
                          {row.previousPlate ? ` (WAS ${row.previousPlate})` : ''}
                        </p>
                        <p className="font-mono text-2xs uppercase text-grey-light">
                          {describeRequestStatus(row.status)} ·{' '}
                          {formatDate(row.createdAt, timezone)}
                          {row.reason ? ` · ${row.reason}` : ''}
                        </p>
                        {row.reviewNote && (
                          <p className="font-mono text-2xs text-grey-light">
                            NOTE: {row.reviewNote}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {message && <p className="font-mono text-xs text-success">{message}</p>}
      {error && <p className="font-mono text-xs text-danger">{error}</p>}
    </div>
  )
}
