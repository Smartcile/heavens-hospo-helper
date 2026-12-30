'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useWorkerImmersive } from '@/components/worker/useWorkerImmersive'
import { StaffSummaryPanel } from '@/components/admin/StaffSummaryPanel'
import {
  buildStaffDirectoryGroups,
  type StaffDirectoryPayload,
  type StaffDirectoryTile,
  type StaffSummary,
} from '@/lib/staff-directory'

function initials(staff: StaffDirectoryTile): string {
  const first = staff.firstName.trim().charAt(0)
  const last = staff.lastName.trim().charAt(0)
  return `${first}${last}`.toUpperCase() || '?'
}

/**
 * Manager-only staff directory in the worker app (/w/team). Square tiles of
 * all operational staff at the session venue (home + live shared-in),
 * grouped by derived Position. Tapping a person opens their summary screen
 * with the shared StaffSummaryPanel boxes.
 */
export function WorkerStaffDirectoryClient() {
  const router = useRouter()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [payload, setPayload] = useState<StaffDirectoryPayload | null>(null)
  const [selected, setSelected] = useState<StaffDirectoryTile | null>(null)
  const [summary, setSummary] = useState<StaffSummary | null>(null)
  const [summaryLoading, setSummaryLoading] = useState(false)
  const [summaryError, setSummaryError] = useState('')

  useWorkerImmersive(!!selected)

  useEffect(() => {
    let cancelled = false
    async function load() {
      const r = await fetch('/api/worker/staff-directory').catch(() => null)
      if (cancelled) return
      if (!r) {
        setError('COULD NOT LOAD THE STAFF DIRECTORY')
        setLoading(false)
        return
      }
      if (r.status === 401) {
        router.push('/w/login')
        return
      }
      if (!r.ok) {
        const body = await r.json().catch(() => null)
        setError(body?.error ?? (r.status === 403 ? 'ACCESS DENIED' : 'COULD NOT LOAD THE STAFF DIRECTORY'))
        setLoading(false)
        return
      }
      const data = (await r.json()) as StaffDirectoryPayload
      setPayload(data)
      setLoading(false)
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [router])

  const groups = useMemo(
    () => (payload ? buildStaffDirectoryGroups(payload.staff, payload.positions) : []),
    [payload],
  )

  async function openSummary(person: StaffDirectoryTile) {
    setSelected(person)
    setSummary(null)
    setSummaryError('')
    setSummaryLoading(true)
    const r = await fetch(`/api/worker/staff-directory/${person.id}`).catch(() => null)
    if (!r) {
      setSummaryError('COULD NOT LOAD THE SUMMARY')
      setSummaryLoading(false)
      return
    }
    if (r.status === 401) {
      router.push('/w/login')
      return
    }
    if (!r.ok) {
      const body = await r.json().catch(() => null)
      setSummaryError(body?.error ?? 'COULD NOT LOAD THE SUMMARY')
      setSummaryLoading(false)
      return
    }
    const data = (await r.json()) as StaffSummary
    setSummary(data)
    setSummaryLoading(false)
  }

  async function refreshSummary() {
    if (!selected) return
    const r = await fetch(`/api/worker/staff-directory/${selected.id}`).catch(() => null)
    if (!r || !r.ok) return
    const data = (await r.json()) as StaffSummary
    setSummary(data)
  }

  function backToList() {
    setSelected(null)
    setSummary(null)
    setSummaryError('')
    setSummaryLoading(false)
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-black p-4">
        <p className="font-mono text-sm text-grey-light loading-cursor">LOADING</p>
      </div>
    )
  }

  if (error) {
    return (
      <div className="min-h-screen bg-black p-4 space-y-3">
        <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">STAFF DIRECTORY</h1>
        <p className="font-mono text-xs uppercase text-danger">{error}</p>
      </div>
    )
  }

  if (selected) {
    return (
      <div className="min-h-screen bg-black p-4 pb-28 space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white truncate">
              {selected.name}
            </h1>
            <p className="font-mono text-xs text-grey-light uppercase">
              {selected.positions.map((p) => p.name).join(' · ') || 'NO POSITION'}
              {selected.shared ? ` · SHARED FROM ${selected.venueName ?? 'HOME VENUE'}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={backToList}
            className="font-mono text-xs uppercase border border-grey-mid px-2.5 py-1.5 text-grey-light hover:border-white hover:text-white transition-colors shrink-0"
          >
            ← BACK
          </button>
        </div>
        {summaryLoading ? (
          <p className="font-mono text-sm text-grey-light loading-cursor">LOADING SUMMARY</p>
        ) : summaryError ? (
          <p className="font-mono text-xs uppercase text-danger">{summaryError}</p>
        ) : summary ? (
          <StaffSummaryPanel summary={summary} mode="worker" onRefresh={refreshSummary} />
        ) : null}
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-black p-4 pb-28 space-y-4">
      <div>
        <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">STAFF DIRECTORY</h1>
        <p className="font-mono text-xs text-grey-light mt-1 uppercase">
          {payload?.venueName ?? ''} · {payload?.count ?? 0} STAFF
        </p>
      </div>

      {groups.length === 0 ? (
        <p className="font-mono text-xs text-grey-light">NO STAFF FOUND.</p>
      ) : (
        <div className="space-y-5">
          {groups.map((group) => (
            <section key={group.key} className="space-y-2">
              <div className="flex items-center gap-2 border-b border-grey-mid pb-1">
                {group.colour && (
                  <span className="w-2 h-2 shrink-0" style={{ backgroundColor: group.colour }} />
                )}
                <h2 className="font-mono text-xs uppercase tracking-wider text-grey-light">
                  {group.label}
                </h2>
                <span className="font-mono text-2xs text-grey-light">{group.items.length}</span>
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                {group.items.map((person) => (
                  <button
                    key={person.id}
                    type="button"
                    onClick={() => openSummary(person)}
                    className={`relative aspect-square bg-grey-dark border-2 p-2 flex flex-col items-center justify-center gap-1 text-center hover:border-white transition-colors active:bg-black ${
                      person.shared ? 'border-info/50' : 'border-grey-mid'
                    }`}
                  >
                    <span className="w-9 h-9 border border-grey-mid flex items-center justify-center font-mono text-sm font-bold text-white">
                      {initials(person)}
                    </span>
                    <span className="font-mono text-2xs font-bold uppercase text-white leading-tight break-words">
                      {person.firstName} {person.lastName}
                    </span>
                    {!person.isActive && (
                      <span className="absolute top-1 right-1 font-mono text-2xs uppercase text-danger">
                        INACTIVE
                      </span>
                    )}
                    {person.shared && (
                      <span className="absolute top-1 left-1 font-mono text-2xs uppercase text-info">
                        SHARED
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
