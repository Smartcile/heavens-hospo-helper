'use client'

import { useEffect, useState } from 'react'

/**
 * True when the signed-in admin-panel user holds the system-level access
 * capability (`settings.system.manage`). Non-system role holders and workers
 * see annotated images everywhere, but only system admins may edit layers or
 * browse the media library — the pickers use this to hide those actions.
 */
export function useIsAdmin(): boolean {
  const [isAdmin, setIsAdmin] = useState(false)

  useEffect(() => {
    let alive = true
    fetch('/api/auth/session')
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => { if (alive) setIsAdmin(s?.user?.systemAccess === true) })
      .catch(() => { /* signed out — no admin actions */ })
    return () => { alive = false }
  }, [])

  return isAdmin
}
