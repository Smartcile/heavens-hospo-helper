'use client'

// The supplier's private read-only portal dashboard behind `/s/[token]` (#681).
// Public: the opaque token in the URL is the only credential. Same shell,
// loading and not-found states as the supplier guide share client.

import { useCallback, useEffect, useState } from 'react'
import { SupplierPortalDashboard } from '@/components/SupplierPortalDashboard'
import type { SupplierPortalView } from '@/lib/supplier-portal'

export function SupplierPortalClient({ token }: { token: string }) {
  const [view, setView] = useState<SupplierPortalView | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await fetch(`/api/public/suppliers/${token}`)
      if (!r.ok) {
        setNotFound(true)
        setLoading(false)
        return
      }
      setView((await r.json()) as SupplierPortalView)
    } catch {
      setNotFound(true)
    }
    setLoading(false)
  }, [token])

  useEffect(() => {
    void load()
  }, [load])

  if (loading) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center">
        <p className="font-mono text-sm text-grey-light loading-cursor">LOADING</p>
      </div>
    )
  }

  if (notFound || !view) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center p-6">
        <div className="w-full max-w-sm border border-grey-mid p-6 text-center space-y-2">
          <p className="font-mono text-sm font-bold uppercase text-white">LINK NOT AVAILABLE</p>
          <p className="font-mono text-xs text-grey-light">
            THIS LINK HAS BEEN DISABLED, EXPIRED, OR NEVER EXISTED.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-black">
      <div className="max-w-3xl mx-auto p-4 md:p-6 pb-[calc(1rem+env(safe-area-inset-bottom))]">
        <SupplierPortalDashboard view={view} />
      </div>
    </div>
  )
}
