'use client'

import { useEffect, useState } from 'react'

/**
 * The single venue-scope banner (#324 / #327).
 *
 * The left panel is the only selector, so every page that renders it tells the
 * user which venue a write will land on. Under ALL VENUES it states plainly
 * that the scope is a read-only aggregate. The GET returns the same scope the
 * server routes use, so the banner can never name a different venue from the
 * one a save would target.
 */
export function VenueScopeNotice({ className = '' }: { className?: string }) {
  const [scope, setScope] = useState<{
    mode: 'ALL' | 'VENUE'
    venueId: string | null
    venueName: string | null
  } | null>(null)

  useEffect(() => {
    let alive = true
    fetch('/api/admin/active-venue')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!alive || !data) return
        setScope(
          data.mode === 'ALL'
            ? { mode: 'ALL', venueId: null, venueName: null }
            : { mode: 'VENUE', venueId: data.venueId ?? null, venueName: data.venueName ?? null },
        )
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  if (!scope) return null

  if (scope.mode === 'ALL') {
    return (
      <div
        className={`border border-warning px-3 py-2 ${className}`}
        data-testid="venue-scope-notice"
      >
        <span className="font-mono text-2xs uppercase tracking-wider text-warning">
          ALL VENUES — READ ONLY
        </span>
        <span className="font-mono text-2xs uppercase text-grey-light">
          {' '}
          · SELECT A VENUE IN THE LEFT PANEL TO MAKE CHANGES
        </span>
      </div>
    )
  }

  return (
    <div
      className={`border border-grey-mid px-3 py-2 ${className}`}
      data-testid="venue-scope-notice"
    >
      <span className="font-mono text-2xs uppercase tracking-wider text-grey-light">
        WORKING IN:{' '}
      </span>
      <span className="font-mono text-2xs uppercase tracking-wider text-white">
        {scope.venueName ?? 'SELECTED VENUE'}
      </span>
    </div>
  )
}
