'use client'

import { useEffect, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { StaffSummaryPanel } from '@/components/admin/StaffSummaryPanel'
import type { StaffSummary } from '@/lib/staff-directory'

interface StaffSummaryModalProps {
  staffId: string
  staffName: string
  /** The acting venue (active venue, else the staff member's home venue). */
  venueId?: string | null
  onClose: () => void
  /** ADMIN only: close this summary and open the editable StaffAccessDrawer. */
  onOpenAccessControls?: () => void
}

/** Admin Team → Staff SUMMARY drawer — the identical summary the manager phone view shows. */
export function StaffSummaryModal({
  staffId,
  staffName,
  venueId,
  onClose,
  onOpenAccessControls,
}: StaffSummaryModalProps) {
  const [summary, setSummary] = useState<StaffSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      setError('')
      const query = venueId ? `?venueId=${encodeURIComponent(venueId)}` : ''
      const r = await fetch(`/api/admin/staff/${staffId}/summary${query}`).catch(() => null)
      if (cancelled) return
      if (!r) {
        setError('COULD NOT LOAD THE SUMMARY')
        setLoading(false)
        return
      }
      if (!r.ok) {
        const body = await r.json().catch(() => null)
        setError(body?.error ?? `COULD NOT LOAD THE SUMMARY (${r.status})`)
        setLoading(false)
        return
      }
      setSummary((await r.json()) as StaffSummary)
      setLoading(false)
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [staffId, venueId])

  return (
    <Modal isOpen onClose={onClose} title={`SUMMARY — ${staffName}`} size="xl">
      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : error ? (
        <p className="font-mono text-xs uppercase text-danger">{error}</p>
      ) : summary ? (
        <StaffSummaryPanel
          summary={summary}
          mode="admin"
          onOpenAccessControls={onOpenAccessControls}
        />
      ) : null}
    </Modal>
  )
}
