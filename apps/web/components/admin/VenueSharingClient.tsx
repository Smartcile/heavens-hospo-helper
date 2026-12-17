'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Select'
import { formatDateDMY } from '@/lib/date-nav'
import {
  SHARE_SCOPE_LABELS,
  describeShareGrant,
  groupIncomingShares,
  type ShareScope,
  type SharingScopes,
} from '@/lib/venue-sharing'

interface SummaryRow {
  direction: 'OUTGOING' | 'INCOMING'
  scope: ShareScope
  venueId: string
  venueName: string
  itemCount: number
  activeCount: number
  status: string
  lastAction: string | null
  lastActionAt: string | null
  lastActorName: string | null
}

interface AuditRow {
  id: string
  scope: string
  action: string
  sourceVenueName: string
  targetVenueName: string
  itemCount: number
  reason: string | null
  actorName: string | null
  createdAt: string
}

interface IncomingGrantRow {
  id: string
  sourceVenueId: string
  sourceVenueName: string
  scope: ShareScope
  itemCount: number
  actorName: string | null
  createdAt: string
}

interface Summary {
  venueId: string
  venueName: string
  status: string
  sharingEnabled: boolean
  scopes: SharingScopes
  outgoing: SummaryRow[]
  incoming: SummaryRow[]
  incomingGrants?: IncomingGrantRow[]
  audit: AuditRow[]
}

interface VenueOption {
  id: string
  name: string
  sharedWooVenueId?: string | null
  sharedIvvyVenueId?: string | null
  sharedSwiftPosVenueId?: string | null
  sharedLocationVenueId?: string | null
  sharedFtpVenueId?: string | null
}

type SourceScope = 'WOO' | 'IVVY' | 'SWIFTPOS' | 'LOCATION' | 'FTP'

const SOURCE_FIELDS: Record<SourceScope, keyof VenueOption> = {
  WOO: 'sharedWooVenueId',
  IVVY: 'sharedIvvyVenueId',
  SWIFTPOS: 'sharedSwiftPosVenueId',
  LOCATION: 'sharedLocationVenueId',
  FTP: 'sharedFtpVenueId',
}

const STATUS_TONE: Record<string, string> = {
  ACTIVE: 'text-success',
  MUTED: 'text-warning',
  SCOPE_OFF: 'text-warning',
  DISABLED: 'text-danger',
  SOURCE_DISABLED: 'text-danger',
  SOURCE_INACTIVE: 'text-danger',
  SOURCE_DELETED: 'text-danger',
}

function dateTime(value: string | null): string {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('en-NZ', { dateStyle: 'short', timeStyle: 'short' })
}

function grantDismissKey(venueId: string, grantId: string): string {
  return `hospo-venue-sharing-grants-dismissed:${venueId}:${grantId}`
}

function formatGrantDate(value: string): string {
  const day = value.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '—'
  return formatDateDMY(day)
}

/**
 * Settings → SHARING (#322). One place to see and control every venue-to-venue
 * share: the master gate, per-scope switches, outgoing/incoming lists with item
 * counts, who/when, and the append-only audit.
 */
export function VenueSharingClient({
  venueId,
  canEdit = true,
}: {
  venueId: string
  canEdit?: boolean
}) {
  const [summary, setSummary] = useState<Summary | null>(null)
  const [venues, setVenues] = useState<VenueOption[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [dismissedGrantId, setDismissedGrantId] = useState('')
  const [master, setMaster] = useState(false)
  const [scopes, setScopes] = useState<SharingScopes>({
    staff: true,
    products: true,
    rooms: true,
    woo: true,
    ivvy: true,
    swiftpos: false,
    location: false,
    ftp: false,
  })
  const [sources, setSources] = useState<Record<SourceScope, string>>({
    WOO: '',
    IVVY: '',
    SWIFTPOS: '',
    LOCATION: '',
    FTP: '',
  })

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [summaryRes, venuesRes] = await Promise.all([
        fetch(`/api/admin/venue-shares?venueId=${encodeURIComponent(venueId)}`),
        fetch('/api/admin/venues'),
      ])
      if (!summaryRes.ok) {
        const body = await summaryRes.json().catch(() => ({}))
        setError(body.error ?? 'COULD NOT LOAD SHARING')
        setSummary(null)
        return
      }
      const data = (await summaryRes.json()) as Summary
      const newestGrantId = data.incomingGrants?.[0]?.id
      if (newestGrantId) {
        try {
          if (window.sessionStorage.getItem(grantDismissKey(venueId, newestGrantId)) === '1') {
            setDismissedGrantId(newestGrantId)
          }
        } catch {
          // sessionStorage unavailable — leave the call-out visible
        }
      }
      setSummary(data)
      setMaster(data.sharingEnabled)
      setScopes(data.scopes)
      if (venuesRes.ok) setVenues((await venuesRes.json()) as VenueOption[])
    } catch {
      setError('COULD NOT LOAD SHARING')
    } finally {
      setLoading(false)
    }
  }, [venueId])

  useEffect(() => {
    void load()
  }, [load])

  // The receiving venue's integration links live on its own Venue row.
  const self = venues.find((v) => v.id === venueId)
  useEffect(() => {
    setSources({
      WOO: self?.sharedWooVenueId ?? '',
      IVVY: self?.sharedIvvyVenueId ?? '',
      SWIFTPOS: self?.sharedSwiftPosVenueId ?? '',
      LOCATION: self?.sharedLocationVenueId ?? '',
      FTP: self?.sharedFtpVenueId ?? '',
    })
  }, [
    self?.sharedWooVenueId,
    self?.sharedIvvyVenueId,
    self?.sharedSwiftPosVenueId,
    self?.sharedLocationVenueId,
    self?.sharedFtpVenueId,
  ])

  async function saveSettings() {
    if (!canEdit) return
    setSaving(true)
    setMessage('')
    setError('')
    try {
      const res = await fetch('/api/admin/venue-shares', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId, sharingEnabled: master, scopes }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        setError(body.error ?? 'SAVE FAILED')
        return
      }
      setSummary((await res.json()) as Summary)
      setMessage('SAVED')
      await load()
    } finally {
      setSaving(false)
    }
  }

  async function act(row: SummaryRow, action: 'REVOKE' | 'MUTE' | 'UNMUTE') {
    if (!canEdit) return
    const key = `${row.direction}:${row.scope}:${row.venueId}:${action}`
    setBusyKey(key)
    setMessage('')
    setError('')
    try {
      const res = await fetch('/api/admin/venue-shares', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId,
          direction: row.direction,
          scope: row.scope,
          otherVenueId: row.venueId,
          action,
        }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        setError(body.error ?? 'ACTION FAILED')
        return
      }
      setMessage(`${action} · ${row.venueName}`)
      await load()
    } finally {
      setBusyKey(null)
    }
  }

  async function saveIntegrationSource(scope: SourceScope, sourceId: string) {
    if (!canEdit) return
    setSaving(true)
    setMessage('')
    setError('')
    try {
      const body = { [SOURCE_FIELDS[scope]]: sourceId || null }
      const res = await fetch(`/api/admin/venues/${venueId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        setError(data.error ?? 'SAVE FAILED')
        return
      }
      setMessage(sourceId ? `${scope} SOURCE SAVED` : `${scope} SOURCE CLEARED`)
      await load()
    } finally {
      setSaving(false)
    }
  }

  if (loading && !summary) {
    return <p className="font-mono text-xs uppercase text-grey-light">LOADING SHARING…</p>
  }
  if (!summary) {
    return (
      <p className="font-mono text-xs uppercase text-danger">
        {error || 'COULD NOT LOAD SHARING'}
      </p>
    )
  }

  const scopeKeys: Array<[ShareScope, keyof SharingScopes]> = [
    ['STAFF', 'staff'],
    ['PRODUCTS', 'products'],
    ['ROOMS', 'rooms'],
    ['WOO', 'woo'],
    ['IVVY', 'ivvy'],
    ['SWIFTPOS', 'swiftpos'],
    ['LOCATION', 'location'],
    ['FTP', 'ftp'],
  ]
  const sourceScopes: SourceScope[] = ['WOO', 'IVVY', 'SWIFTPOS', 'LOCATION', 'FTP']
  const otherVenues = venues.filter((v) => v.id !== venueId)
  const incomingGrants = summary.incomingGrants ?? []
  const newestGrantId = incomingGrants[0]?.id ?? ''
  const showGrantCallout = incomingGrants.length > 0 && dismissedGrantId !== newestGrantId
  const incomingGroups = groupIncomingShares(summary.incoming ?? [])

  function dismissGrants() {
    if (!newestGrantId) return
    try {
      window.sessionStorage.setItem(grantDismissKey(venueId, newestGrantId), '1')
    } catch {
      // ignore — dismissing still hides the strip for this render
    }
    setDismissedGrantId(newestGrantId)
  }

  return (
    <div className="max-w-5xl space-y-6">
      <div>
        <h1 className="font-mono text-xl font-bold uppercase tracking-widest">SHARING</h1>
        <p className="font-mono text-xs text-grey-light mt-1">
          WHAT {summary.venueName} SHARES WITH OTHER VENUES, AND WHAT IT RECEIVES. THE MASTER GATE MUST BE ON FOR
          ANY SCOPE TO APPLY. A SOURCE VENUE&apos;S STATUS IS CHECKED ON EVERY READ — A DISABLED OR DELETED SOURCE
          FAILS CLOSED.
        </p>
      </div>

      {message && <p className="font-mono text-xs uppercase text-success">{message}</p>}
      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

      {showGrantCallout && (
        <div className="border border-warning p-4 space-y-2">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h2 className="font-mono text-xs uppercase text-warning tracking-wider">NEW SHARES</h2>
            <Button size="sm" variant="ghost" onClick={dismissGrants}>
              DISMISS
            </Button>
          </div>
          <ul className="space-y-1">
            {incomingGrants.map((grant) => (
              <li key={grant.id} className="font-mono text-xs uppercase text-white">
                {describeShareGrant({
                  scope: grant.scope,
                  itemCount: grant.itemCount,
                  sourceVenueName: grant.sourceVenueName,
                })}{' '}
                — {formatGrantDate(grant.createdAt)}
                {grant.actorName ? ` · BY ${grant.actorName}` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="border border-grey-mid p-4 space-y-4">
        <h2 className="font-mono text-xs uppercase text-grey-light tracking-wider">SHARED WITH US</h2>
        {incomingGroups.length === 0 ? (
          <p className="font-mono text-xs uppercase text-grey-light">
            NOTHING HAS BEEN SHARED WITH THIS VENUE YET.
          </p>
        ) : (
          <div className="space-y-3">
            {incomingGroups.map((group) => (
              <div key={group.venueId} className="border border-grey-mid p-3 space-y-2">
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="font-mono text-sm font-bold uppercase text-white">{group.venueName}</span>
                  <span
                    className={`font-mono text-xs uppercase ${STATUS_TONE[group.status] ?? 'text-grey-light'}`}
                  >
                    SOURCE {group.status}
                  </span>
                  <span className="font-mono text-2xs uppercase text-grey-light">
                    {group.activeScopeCount} LIVE {group.activeScopeCount === 1 ? 'SHARE' : 'SHARES'} ·{' '}
                    {group.activeItemCount} {group.activeItemCount === 1 ? 'ITEM' : 'ITEMS'}
                  </span>
                  {group.lastAction && (
                    <span className="font-mono text-2xs uppercase text-grey-light">
                      LAST {group.lastAction} · {dateTime(group.lastActionAt)}
                      {group.lastActorName ? ` · BY ${group.lastActorName}` : ''}
                    </span>
                  )}
                </div>
                {group.activeScopes.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {group.activeScopes.map((row) => (
                      <span
                        key={row.scope}
                        className="font-mono text-2xs uppercase border border-grey-mid px-2 py-1 text-white"
                      >
                        {SHARE_SCOPE_LABELS[row.scope]} · {row.activeCount} LIVE
                      </span>
                    ))}
                  </div>
                )}
                {group.inactiveScopes.length > 0 && (
                  <div className="flex flex-wrap gap-2 items-center">
                    <span className="font-mono text-2xs uppercase text-grey-light">NOT LIVE:</span>
                    {group.inactiveScopes.map((row) => (
                      <span
                        key={row.scope}
                        className={`font-mono text-2xs uppercase border border-grey-mid px-2 py-1 ${
                          STATUS_TONE[row.status] ?? 'text-grey-light'
                        }`}
                      >
                        {SHARE_SCOPE_LABELS[row.scope]} · {row.status.replaceAll('_', ' ')}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="border border-grey-mid p-4 space-y-4">
        <div className="flex items-center gap-3 flex-wrap">
          <button
            type="button"
            disabled={!canEdit}
            onClick={() => setMaster((v) => !v)}
            className={`font-mono text-xs uppercase px-3 py-1.5 border ${
              master ? 'border-success text-success' : 'border-grey-mid text-grey-light'
            } disabled:opacity-40`}
            aria-pressed={master}
          >
            {master ? 'SHARING ENABLED' : 'SHARING DISABLED'}
          </button>
          <span className="font-mono text-xs uppercase text-grey-light">
            MASTER GATE · {summary.status}
          </span>
        </div>

        <div>
          <h2 className="font-mono text-xs uppercase text-grey-light tracking-wider mb-2">
            WHAT THIS VENUE SHARES
          </h2>
          <div className="flex flex-wrap gap-2">
            {scopeKeys.map(([scope, key]) => (
              <button
                key={scope}
                type="button"
                disabled={!canEdit}
                onClick={() => setScopes((s) => ({ ...s, [key]: !s[key] }))}
                className={`font-mono text-xs uppercase px-3 py-1.5 border ${
                  scopes[key] ? 'border-success text-success' : 'border-grey-mid text-grey-light'
                } disabled:opacity-40`}
                aria-pressed={scopes[key]}
              >
                {SHARE_SCOPE_LABELS[scope]} {scopes[key] ? 'ON' : 'OFF'}
              </button>
            ))}
          </div>
        </div>

        <div className="border-t border-grey-mid pt-3 flex items-center gap-3">
          <Button onClick={saveSettings} loading={saving} size="sm" disabled={!canEdit}>
            SAVE SHARING
          </Button>
          <span className="font-mono text-2xs uppercase text-grey-light">
            TURNING A SCOPE OFF REMOVES INCOMING DATA ON THE NEXT REQUEST. NOTHING IS DELETED.
          </span>
        </div>
      </div>

      <ShareTable
        title="OUTGOING"
        empty="THIS VENUE IS NOT SHARING ANYTHING."
        rows={summary.outgoing}
        canEdit={canEdit}
        busyKey={busyKey}
        onAct={act}
      />

      <ShareTable
        title="INCOMING"
        empty="THIS VENUE IS NOT RECEIVING ANY SHARES."
        rows={summary.incoming}
        canEdit={canEdit}
        busyKey={busyKey}
        onAct={act}
        unmute
      />

      <div className="border border-grey-mid p-4 space-y-4">
        <h2 className="font-mono text-xs uppercase text-grey-light tracking-wider">
          RECEIVE AN INTEGRATION CONNECTION
        </h2>
        <p className="font-mono text-2xs uppercase text-grey-light">
          LINK THIS VENUE TO ANOTHER VENUE&apos;S WOOCOMMERCE, IVVY, SWIFTPOS, LOCATION OR FREE THE PARKING. THE
          SOURCE MUST HAVE THE MATCHING SCOPE SWITCHED ON. SWIFTPOS CREDENTIALS, LOCATION COORDINATES AND FREE THE
          PARKING DEFAULT OFF FOR LEGACY VENUES. CLEARING A FREE THE PARKING LINK REACTIVATES THIS VENUE&apos;S OWN
          CONFIGURATION — NOTHING IS DELETED.
        </p>
        <div className="grid gap-4 md:grid-cols-2">
          {sourceScopes.map((scope) => {
            const value = sources[scope]
            const currentSource = (self?.[SOURCE_FIELDS[scope]] as string | null | undefined) ?? ''
            return (
              <div key={scope} className="space-y-2">
                <div className="font-mono text-xs uppercase text-white">{SHARE_SCOPE_LABELS[scope]} SOURCE</div>
                <Select
                  value={value}
                  onChange={(e) => setSources((s) => ({ ...s, [scope]: e.target.value }))}
                  options={[
                    { value: '', label: `OWN ${SHARE_SCOPE_LABELS[scope]}` },
                    ...otherVenues.map((v) => ({ value: v.id, label: v.name })),
                  ]}
                  disabled={!canEdit}
                />
                <Button
                  size="sm"
                  onClick={() => saveIntegrationSource(scope, value)}
                  disabled={!canEdit || value === currentSource}
                >
                  SAVE {scope} SOURCE
                </Button>
              </div>
            )
          })}
        </div>
      </div>

      <div className="border border-grey-mid p-4">
        <h2 className="font-mono text-xs uppercase text-grey-light tracking-wider mb-3">AUDIT</h2>
        {summary.audit.length === 0 ? (
          <p className="font-mono text-xs uppercase text-grey-light">NO SHARING ACTIVITY YET.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border border-grey-mid text-left">
              <thead>
                <tr className="bg-grey-dark/30">
                  {['WHEN', 'SCOPE', 'ACTION', 'SOURCE', 'TARGET', 'ITEMS', 'BY'].map((h) => (
                    <th key={h} className="px-2 py-1.5 font-mono text-2xs uppercase text-grey-light">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-grey-mid">
                {summary.audit.map((row) => (
                  <tr key={row.id}>
                    <td className="px-2 py-1.5 font-mono text-xs text-grey-light whitespace-nowrap">
                      {dateTime(row.createdAt)}
                    </td>
                    <td className="px-2 py-1.5 font-mono text-xs uppercase text-white">{row.scope}</td>
                    <td className="px-2 py-1.5 font-mono text-xs uppercase text-white">{row.action}</td>
                    <td className="px-2 py-1.5 font-mono text-xs uppercase text-white">{row.sourceVenueName}</td>
                    <td className="px-2 py-1.5 font-mono text-xs uppercase text-white">{row.targetVenueName}</td>
                    <td className="px-2 py-1.5 font-mono text-xs text-white">{row.itemCount}</td>
                    <td className="px-2 py-1.5 font-mono text-xs uppercase text-grey-light">
                      {row.actorName ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

function ShareTable({
  title,
  empty,
  rows,
  canEdit,
  busyKey,
  onAct,
  unmute = false,
}: {
  title: string
  empty: string
  rows: SummaryRow[]
  canEdit: boolean
  busyKey: string | null
  onAct: (row: SummaryRow, action: 'REVOKE' | 'MUTE' | 'UNMUTE') => void
  unmute?: boolean
}) {
  return (
    <div className="border border-grey-mid p-4">
      <h2 className="font-mono text-xs uppercase text-grey-light tracking-wider mb-3">{title}</h2>
      {rows.length === 0 ? (
        <p className="font-mono text-xs uppercase text-grey-light">{empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border border-grey-mid text-left">
            <thead>
              <tr className="bg-grey-dark/30">
                {['SCOPE', 'VENUE', 'ITEMS', 'STATUS', 'LAST', 'ACTION'].map((h) => (
                  <th key={h} className="px-2 py-1.5 font-mono text-2xs uppercase text-grey-light">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-grey-mid">
              {rows.map((row) => {
                const detach =
                  row.direction === 'INCOMING' &&
                  (row.scope === 'STAFF' ||
                    row.scope === 'WOO' ||
                    row.scope === 'IVVY' ||
                    row.scope === 'SWIFTPOS' ||
                    row.scope === 'LOCATION' ||
                    row.scope === 'FTP')
                const rowAction: 'REVOKE' | 'MUTE' = detach || row.direction === 'OUTGOING'
                  ? 'REVOKE'
                  : 'MUTE'
                const label = detach
                  ? row.scope === 'STAFF'
                    ? 'REVOKE'
                    : 'DETACH'
                  : row.direction === 'OUTGOING'
                    ? 'REVOKE'
                    : 'MUTE'
                const canUnmute =
                  unmute &&
                  (row.scope === 'PRODUCTS' || row.scope === 'ROOMS') &&
                  row.status === 'MUTED'
                const canAct = canEdit && row.status !== 'MUTED'
                return (
                  <tr key={`${row.direction}:${row.scope}:${row.venueId}`}>
                    <td className="px-2 py-1.5 font-mono text-xs uppercase text-white">
                      {SHARE_SCOPE_LABELS[row.scope]}
                    </td>
                    <td className="px-2 py-1.5 font-mono text-xs uppercase text-white">{row.venueName}</td>
                    <td className="px-2 py-1.5 font-mono text-xs text-white">
                      {row.itemCount}
                      {row.activeCount !== row.itemCount ? ` (${row.activeCount} ON)` : ''}
                    </td>
                    <td className={`px-2 py-1.5 font-mono text-xs uppercase ${STATUS_TONE[row.status] ?? 'text-grey-light'}`}>
                      {row.status.replaceAll('_', ' ')}
                    </td>
                    <td className="px-2 py-1.5 font-mono text-2xs uppercase text-grey-light">
                      {row.lastAction ? `${row.lastAction} · ${dateTime(row.lastActionAt)}` : '—'}
                    </td>
                    <td className="px-2 py-1.5">
                      <div className="flex gap-2">
                        {canAct && (
                          <Button
                            size="sm"
                            variant={rowAction === 'REVOKE' ? 'danger' : 'ghost'}
                            loading={busyKey === `${row.direction}:${row.scope}:${row.venueId}:${rowAction}`}
                            onClick={() => onAct(row, rowAction)}
                          >
                            {label}
                          </Button>
                        )}
                        {canUnmute && (
                          <Button
                            size="sm"
                            loading={busyKey === `${row.direction}:${row.scope}:${row.venueId}:UNMUTE`}
                            onClick={() => onAct(row, 'UNMUTE')}
                          >
                            UNMUTE
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
