'use client'

// ADMIN-only room ownership transfer confirm (#458).
//
// Picks a target venue, asks the ADMIN-only preview route for the transfer plan
// (what moves, what is cleared/detached, blockers + summary) and executes it.

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import type { RoomTransferPlan } from '@/lib/room-transfer'

interface TransferRoom {
  id: string
  name: string
  ownerVenueId?: string
  ownerVenueName?: string | null
}

interface VenueOption {
  id: string
  name: string
}

export function RoomTransferModal({
  room,
  venues,
  onClose,
  onTransferred,
}: {
  room: TransferRoom
  venues: VenueOption[]
  onClose: () => void
  onTransferred: () => void
}) {
  const [targetVenueId, setTargetVenueId] = useState('')
  const [keepSourceAsShare, setKeepSourceAsShare] = useState(false)
  const [clearIvvyMapping, setClearIvvyMapping] = useState(false)
  const [preview, setPreview] = useState<RoomTransferPlan | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const ownerVenueId = room.ownerVenueId ?? ''
  const ownerVenueName =
    room.ownerVenueName || venues.find((v) => v.id === ownerVenueId)?.name || 'CURRENT VENUE'
  const targetVenues = venues.filter((v) => v.id !== ownerVenueId)

  useEffect(() => {
    if (!targetVenueId) {
      setPreview(null)
      setPreviewLoading(false)
      setPreviewError('')
      return
    }
    let cancelled = false
    setPreviewLoading(true)
    setPreviewError('')
    const params = new URLSearchParams({ targetVenueId })
    if (keepSourceAsShare) params.set('keepSourceAsShare', '1')
    if (clearIvvyMapping) params.set('clearIvvyMapping', '1')
    fetch(`/api/admin/areas/${room.id}/transfer?${params.toString()}`)
      .then(async (r) => {
        const d = await r.json().catch(() => ({}))
        if (cancelled) return
        setPreviewLoading(false)
        if (!r.ok) {
          setPreview(null)
          setPreviewError((d.error ?? 'PREVIEW FAILED').toUpperCase())
          return
        }
        setPreview(d.plan ?? null)
      })
      .catch(() => {
        if (cancelled) return
        setPreviewLoading(false)
        setPreview(null)
        setPreviewError('PREVIEW FAILED')
      })
    return () => {
      cancelled = true
    }
  }, [room.id, targetVenueId, keepSourceAsShare, clearIvvyMapping])

  async function confirmTransfer() {
    if (!targetVenueId || !preview || preview.blockers.length > 0) return
    setBusy(true)
    setError('')
    const r = await fetch(`/api/admin/areas/${room.id}/transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetVenueId, keepSourceAsShare, clearIvvyMapping }),
    })
    const d = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) {
      setError((d.error ?? 'TRANSFER FAILED').toUpperCase())
      return
    }
    onTransferred()
  }

  const sourceName = preview?.sourceVenue.name ?? ownerVenueName
  const blocked = !!preview && preview.blockers.length > 0

  return (
    <Modal isOpen onClose={onClose} title={`TRANSFER ${room.name}`} size="md">
      <div className="space-y-3">
        <p className="font-mono text-2xs uppercase text-grey-light">
          MOVES THE ROOM TO A DIFFERENT OWNER VENUE ON YOUR BEHALF. ADMIN ONLY.
        </p>
        <Select
          aria-label="Transfer target venue"
          label="Target venue"
          value={targetVenueId}
          onChange={(e) => {
            setTargetVenueId(e.target.value)
            setError('')
          }}
          options={[
            { value: '', label: 'CHOOSE A VENUE' },
            ...targetVenues.map((v) => ({ value: v.id, label: v.name })),
          ]}
        />
        {targetVenueId && (
          <>
            <label className="flex items-center gap-2 font-mono text-xs uppercase text-white">
              <input
                type="checkbox"
                checked={keepSourceAsShare}
                onChange={(e) => setKeepSourceAsShare(e.target.checked)}
                className="accent-white"
              />
              KEEP {sourceName} AS A SHARED VENUE
            </label>
            {preview?.ivvy.spaceId != null && (
              <label className="flex items-center gap-2 font-mono text-xs uppercase text-white">
                <input
                  type="checkbox"
                  checked={clearIvvyMapping}
                  onChange={(e) => setClearIvvyMapping(e.target.checked)}
                  className="accent-white"
                />
                CLEAR IVVY MAPPING (SPACE #{preview.ivvy.spaceId})
              </label>
            )}
            {previewLoading && (
              <p className="font-mono text-2xs uppercase text-grey-light">LOADING SUMMARY…</p>
            )}
            {previewError && <p className="font-mono text-xs text-danger">{previewError}</p>}
            {preview && (
              <div className="space-y-2">
                <div className="border border-grey-mid bg-black p-2 font-mono text-xs uppercase text-white whitespace-pre-line">
                  {preview.summary}
                </div>
                {preview.warnings.map((warning) => (
                  <p key={warning} className="font-mono text-2xs uppercase text-warning">
                    {warning}
                  </p>
                ))}
                {preview.blockers.map((blocker) => (
                  <p
                    key={`${blocker.code}-${blocker.message}`}
                    className="font-mono text-xs uppercase text-danger"
                  >
                    {blocker.message}
                  </p>
                ))}
              </div>
            )}
          </>
        )}
        {error && <p className="font-mono text-xs text-danger">{error}</p>}
        <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
          <Button
            size="sm"
            onClick={() => void confirmTransfer()}
            loading={busy}
            disabled={!targetVenueId || !preview || previewLoading || blocked}
          >
            CONFIRM TRANSFER
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose}>
            CANCEL
          </Button>
        </div>
      </div>
    </Modal>
  )
}
