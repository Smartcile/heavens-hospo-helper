'use client'

import { useEffect, useState, useCallback } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { pushToast } from '@/components/ui/Toast'
import { CustomerDrawer } from '@/components/admin/CustomerDrawer'
import { ParkingMembersPanel } from '@/components/admin/ParkingMembersPanel'
import { MembersPanel } from '@/components/admin/MembersPanel'
import { getActiveVenueId } from '@/lib/active-venue'

interface CustomerRow {
  id: string
  venueId: string
  name: string
  email: string | null
  phone: string | null
  notes: string | null
  hidden: boolean
  counts: { bookings: number; orders: number; events: number; memberships: number }
  membershipNames: string[]
  lastActivity: string | null
}

interface UnlinkedGroup {
  key: string
  venueId: string
  name: string
  phone: string | null
  email: string | null
  count: number
  bookingIds: string[]
  lastDate: string
}

export function CustomersClient({
  role,
  sessionVenueId,
  defaultVenueId,
  sub,
  canManageFtp = true,
}: {
  role: string
  sessionVenueId: string
  defaultVenueId?: string | null
  sub?: string
  canManageFtp?: boolean
}) {
  const [customers, setCustomers] = useState<CustomerRow[]>([])
  const [unlinked, setUnlinked] = useState<UnlinkedGroup[]>([])
  const [canEdit, setCanEdit] = useState(false)
  const [truncated, setTruncated] = useState(false)
  const [unlinkedTruncated, setUnlinkedTruncated] = useState(false)
  const [venueNames, setVenueNames] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [showHidden, setShowHidden] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState('')

  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    const params = new URLSearchParams()
    if (search) params.set('search', search)
    if (venueId) params.set('venueId', venueId)
    if (showHidden) params.set('showHidden', '1')
    const qs = params.toString()
    try {
      const res = await fetch(`/api/admin/customers${qs ? `?${qs}` : ''}`)
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        setError(String(body.error ?? 'COULD NOT LOAD CUSTOMERS'))
        return
      }
      const body = await res.json()
      setCustomers(Array.isArray(body.customers) ? body.customers : [])
      setUnlinked(Array.isArray(body.unlinked) ? body.unlinked : [])
      setCanEdit(Boolean(body.canEdit))
      setTruncated(Boolean(body.truncated))
      setUnlinkedTruncated(Boolean(body.unlinkedTruncated))
    } catch {
      setError('COULD NOT LOAD CUSTOMERS')
    } finally {
      setLoading(false)
    }
  }, [search, venueId, showHidden])

  useEffect(() => {
    void load()
  }, [load])

  // Every ALL VENUES row names its venue (#327). This is a label, not a scope
  // control — the left panel remains the only selector.
  useEffect(() => {
    if (venueId) return
    fetch('/api/admin/venues')
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: { id: string; name: string }[]) =>
        setVenueNames(Object.fromEntries((rows ?? []).map((v) => [v.id, v.name]))),
      )
      .catch(() => {})
  }, [venueId])

  async function linkGroup(group: UnlinkedGroup, createNew: boolean) {
    setBusyKey(`${group.key}:${createNew ? 'create' : 'link'}`)
    setError('')
    try {
      const res = await fetch('/api/admin/customers/link-bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingIds: group.bookingIds,
          ...(createNew ? { createNew: true } : {}),
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(String(body.error ?? 'COULD NOT LINK BOOKINGS'))
        return
      }
      pushToast(`LINKED ${body.linked ?? 0} BOOKING${body.linked === 1 ? '' : 'S'}`, 'success')
      await load()
    } catch {
      setError('COULD NOT LINK BOOKINGS')
    } finally {
      setBusyKey('')
    }
  }

  if (sub === 'members') {
    return (
      <MembersPanel
        role={role}
        sessionVenueId={sessionVenueId}
        defaultVenueId={defaultVenueId}
      />
    )
  }

  if (sub === 'parking') {
    return (
      <ParkingMembersPanel
        role={role}
        sessionVenueId={sessionVenueId}
        defaultVenueId={defaultVenueId}
        canManageFtp={canManageFtp}
      />
    )
  }

  return (
    <div className="space-y-4 pb-12">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">CUSTOMERS</h1>
        <div className="flex items-center gap-2">
          {canEdit && (
            <Button size="sm" variant="ghost" onClick={() => setShowHidden((v) => !v)}>
              {showHidden ? 'HIDE HIDDEN' : 'SHOW HIDDEN'}
            </Button>
          )}
          <span className="font-mono text-xs text-grey-light">
            {customers.length} CUSTOMER{customers.length !== 1 ? 'S' : ''}
          </span>
        </div>
      </div>

      <Input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="SEARCH BY NAME, PHONE OR EMAIL..."
      />

      {error && <p className="font-mono text-xs text-danger uppercase">{error}</p>}

      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : customers.length === 0 ? (
        <p className="font-mono text-xs text-grey-light">
          {search ? 'NO CUSTOMERS MATCH' : 'NO CUSTOMERS YET. CUSTOMERS APPEAR AFTER THEIR FIRST BOOKING OR ORDER.'}
        </p>
      ) : (
        <div className="border border-grey-mid divide-y divide-grey-mid">
          {customers.map((c) => (
            <button
              key={c.id}
              onClick={() => setSelectedId(c.id)}
              className="w-full text-left flex items-center justify-between px-4 py-3 hover:bg-grey-mid/10 transition-colors"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm text-white uppercase truncate">{c.name}</span>
                  {c.hidden && (
                    <span className="font-mono text-2xs uppercase border border-grey-mid px-1 text-grey-light">
                      HIDDEN
                    </span>
                  )}
                  {!venueId && (
                    <span className="font-mono text-2xs uppercase text-grey-light">
                      {venueNames[c.venueId] ?? c.venueId}
                    </span>
                  )}
                </div>
                <div className="font-mono text-xs text-grey-light mt-0.5">
                  {c.phone && <span>{c.phone}</span>}
                  {c.phone && c.email && <span> · </span>}
                  {c.email && <span>{c.email}</span>}
                </div>
                <div className="font-mono text-2xs uppercase text-grey-light mt-1">
                  {c.counts.bookings} BOOKINGS · {c.counts.orders} ORDERS · {c.counts.events} EVENTS ·{' '}
                  {c.counts.memberships} MEMBERS
                  {c.lastActivity && <span> · LAST {c.lastActivity.slice(0, 10)}</span>}
                </div>
                {c.membershipNames.length > 0 && (
                  <div className="font-mono text-2xs uppercase text-grey-light mt-0.5 truncate">
                    {c.membershipNames.slice(0, 2).join(' · ')}
                    {c.membershipNames.length > 2 ? ` +${c.membershipNames.length - 2}` : ''}
                  </div>
                )}
              </div>
              <span className="font-mono text-xs uppercase text-grey-light flex-shrink-0 ml-2">VIEW →</span>
            </button>
          ))}
        </div>
      )}

      {truncated && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          SHOWING THE FIRST 500 CUSTOMERS — NARROW THE SEARCH.
        </p>
      )}

      <div className="space-y-2 pt-2">
        <div className="flex items-center justify-between">
          <h2 className="font-mono text-xs uppercase text-grey-light tracking-wider">
            UNLINKED BOOKINGS {unlinked.length > 0 ? `(${unlinked.length})` : ''}
          </h2>
        </div>
        {unlinked.length === 0 ? (
          <p className="font-mono text-xs text-grey-light">NO UNLINKED BOOKINGS.</p>
        ) : (
          <div className="border border-grey-mid divide-y divide-grey-mid">
            {unlinked.map((g) => (
              <div key={g.key} className="flex items-center justify-between gap-2 px-4 py-3 flex-wrap">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm text-white uppercase truncate">{g.name}</span>
                    {!venueId && (
                      <span className="font-mono text-2xs uppercase text-grey-light">
                        {venueNames[g.venueId] ?? g.venueId}
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-xs text-grey-light mt-0.5">
                    {g.phone && <span>{g.phone}</span>}
                    {g.phone && g.email && <span> · </span>}
                    {g.email && <span>{g.email}</span>}
                  </div>
                  <div className="font-mono text-2xs uppercase text-grey-light mt-1">
                    {g.count} BOOKING{g.count === 1 ? '' : 'S'} · LAST {g.lastDate}
                  </div>
                </div>
                {canEdit && (
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={busyKey === `${g.key}:link`}
                      onClick={() => void linkGroup(g, false)}
                    >
                      LINK
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={busyKey === `${g.key}:create`}
                      onClick={() => void linkGroup(g, true)}
                    >
                      CREATE
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {unlinkedTruncated && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            SHOWING THE FIRST 200 UNLINKED GROUPS — NARROW THE SEARCH.
          </p>
        )}
      </div>

      <CustomerDrawer
        isOpen={selectedId != null}
        onClose={() => setSelectedId(null)}
        customerId={selectedId}
        venueId={venueId}
        onChanged={() => void load()}
      />
    </div>
  )
}
