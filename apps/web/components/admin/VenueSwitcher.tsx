'use client'

import { useEffect, useState } from 'react'
import { ALL_VENUES } from '@/lib/active-venue'

interface Venue { id: string; name: string }
interface Scope { mode: 'ALL' | 'VENUE'; venueId: string | null; venueName: string | null }

export function VenueSwitcher({
  role,
  venueId,
  defaultVenueId,
  availableVenueIds,
}: {
  role: string
  venueId: string
  defaultVenueId: string | null | undefined
  availableVenueIds: string[]
}) {
  const [venues, setVenues] = useState<Venue[]>([])
  const [active, setActive] = useState('')
  const [loaded, setLoaded] = useState(false)
  const venueIdsKey = availableVenueIds.join(',')

  useEffect(() => {
    let cancelled = false
    function load() {
      Promise.all([
        fetch('/api/admin/venues').then((r) => (r.ok ? r.json() : [])),
        // The GET returns the server-resolved scope, so ALL VENUES survives a
        // reload instead of being re-derived from a (previously empty) cookie.
        fetch('/api/admin/active-venue').then((r) => (r.ok ? r.json() : null)),
      ])
        .then(([list, scope]: [Venue[], Scope | null]) => {
          if (cancelled) return
          const all = Array.isArray(list) ? list : []
          const filtered = venueIdsKey.length > 0
            ? all.filter((v) => availableVenueIds.includes(v.id))
            : all
          setVenues(filtered)
          if (scope) {
            setActive(scope.mode === 'ALL' ? ALL_VENUES : scope.venueId ?? '')
          } else {
            setActive(defaultVenueId || '')
          }
          setLoaded(true)
        })
        .catch(() => {
          if (cancelled) return
          setVenues([])
          setLoaded(true)
        })
    }
    load()
    window.addEventListener('venue-list-changed', load)
    return () => {
      cancelled = true
      window.removeEventListener('venue-list-changed', load)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venueIdsKey, defaultVenueId])

  async function change(value: string) {
    setActive(value)
    await fetch('/api/admin/active-venue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value === ALL_VENUES ? { mode: 'ALL' } : { mode: 'VENUE', venueId: value }),
    })
    window.location.reload()
  }

  // Multi-venue: show dropdown for anyone with >1 venue (admin or shared manager)
  const showDropdown = role === 'ADMIN' || venues.length > 1

  if (!loaded) return null

  if (showDropdown) {
    return (
      <div className="px-4 py-2">
        <select
          value={active}
          onChange={(e) => change(e.target.value)}
          className="w-full bg-grey-dark border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
        >
          {role === 'ADMIN' && <option value={ALL_VENUES}>ALL VENUES</option>}
          {venues.map((v) => (
            <option key={v.id} value={v.id}>{v.name} [{v.id.slice(0, 6)}]</option>
          ))}
        </select>
      </div>
    )
  }

  const matched = venues.find((v) => v.id === (active || venueId))
  if (!matched) return null

  return (
    <div className="px-4 py-2">
      <div className="font-mono text-xs text-grey-light uppercase tracking-wider">{matched.name} <span className="text-grey-light/40">[{matched.id.slice(0, 6)}]</span></div>
    </div>
  )
}
