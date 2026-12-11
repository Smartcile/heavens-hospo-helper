'use client'

import { useEffect, useState, useCallback } from 'react'
import { Input } from '@/components/ui/Input'
import { CustomerDrawer } from '@/components/admin/CustomerDrawer'
import { ParkingMembersPanel } from '@/components/admin/ParkingMembersPanel'
import { MembersPanel } from '@/components/admin/MembersPanel'
import { getActiveVenueId } from '@/lib/active-venue'

interface CustomerData {
  phone: string; name: string; email: string | null; venueId: string
  lastBooking: string; totalBookings: number; totalPax: number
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
  const [customers, setCustomers] = useState<CustomerData[]>([])
  const [venueNames, setVenueNames] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<CustomerData | null>(null)

  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)

  const load = useCallback(async () => {
    setLoading(true)
    const params = new URLSearchParams()
    if (search) params.set('search', search)
    if (venueId) params.set('venueId', venueId)
    const qs = params.toString()
    const r = await fetch(`/api/admin/customers${qs ? `?${qs}` : ''}`)
    if (r.ok) setCustomers(await r.json())
    setLoading(false)
  }, [search, venueId])

  useEffect(() => { load() }, [load])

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
      <div className="flex items-center justify-between">
        <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">CUSTOMERS</h1>
        <span className="font-mono text-xs text-grey-light">{customers.length} CONTACT{customers.length !== 1 ? 'S' : ''}</span>
      </div>

      <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="SEARCH BY PHONE OR NAME..." />

      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : customers.length === 0 ? (
        <p className="font-mono text-xs text-grey-light">{search ? 'NO CUSTOMERS MATCH' : 'NO CUSTOMERS YET. CUSTOMERS APPEAR AFTER THEIR FIRST BOOKING.'}</p>
      ) : (
        <div className="border border-grey-mid divide-y divide-grey-mid">
          {customers.map((c) => (
            <button key={c.phone || c.name} onClick={() => setSelected(c)}
              className="w-full text-left flex items-center justify-between px-4 py-3 hover:bg-grey-mid/10 transition-colors">
              <div className="min-w-0">
                <div className="font-mono text-sm text-white uppercase">{c.name}</div>
                <div className="font-mono text-xs text-grey-light mt-0.5">
                  {c.phone && <span>{c.phone}</span>}
                  {c.phone && c.email && <span> · </span>}
                  {c.email && <span>{c.email}</span>}
                </div>
                {!venueId && c.venueId && (
                  <div className="font-mono text-2xs uppercase text-grey-light mt-0.5">
                    {venueNames[c.venueId] ?? c.venueId}
                  </div>
                )}
              </div>
              <span className="font-mono text-xs uppercase text-grey-light flex-shrink-0 ml-2">VIEW →</span>
            </button>
          ))}
        </div>
      )}

      <CustomerDrawer
        isOpen={selected != null}
        onClose={() => setSelected(null)}
        name={selected?.name ?? ''}
        phone={selected?.phone}
        email={selected?.email}
        venueId={selected?.venueId ?? venueId}
      />
    </div>
  )
}
