'use client'

// Shared 409 panel for the room-occupancy guard (#305). Shows exactly what is
// blocking the room family and lets an ADMIN record a reason to override.
// Workers / order→booking paths get the same list with no override control.

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { formatDateDayDMY } from '@/lib/date-nav'
import { OCCUPANCY_OVERRIDE_MIN_REASON } from '@/lib/room-occupancy'

export type RoomBlockerSource = 'IVVY' | 'BOOKING' | 'EVENT'

export interface RoomBlockerView {
  source: RoomBlockerSource
  id: string
  roomId: string
  roomName: string
  title: string
  /** "YYYY-MM-DD HH:mm" venue wall clock. */
  startsAt: string
  endsAt: string
  allDay: boolean
  href: string
}

export interface RoomBlockedPayload {
  error: string
  code: 'ROOM_BLOCKED'
  canOverride: boolean
  blockers: RoomBlockerView[]
}

/** `YYYY-MM-DD HH:mm` → `THU 12-12-2026 18:00`. */
function formatBlockerTime(value: string): string {
  const [dateKey, time] = value.split(' ')
  return `${formatDateDayDMY(dateKey)}${time ? ` ${time}` : ''}`
}

function blockerWhen(blocker: RoomBlockerView): string {
  if (blocker.allDay) return `${formatDateDayDMY(blocker.startsAt.slice(0, 10))} · ALL DAY`
  const startDate = blocker.startsAt.slice(0, 10)
  const endDate = blocker.endsAt.slice(0, 10)
  const start = formatBlockerTime(blocker.startsAt)
  if (startDate === endDate) {
    return `${start}–${blocker.endsAt.slice(11)}`
  }
  return `${start} – ${formatBlockerTime(blocker.endsAt)}`
}

export function RoomBlockersPanel({
  payload,
  onSubmit,
  onCancel,
  busy = false,
}: {
  payload: RoomBlockedPayload
  /** Omit for read-only surfaces (worker app, order→booking). */
  onSubmit?: (reason: string) => void
  onCancel: () => void
  busy?: boolean
}) {
  const [reason, setReason] = useState('')
  const canOverride = payload.canOverride && typeof onSubmit === 'function'
  const reasonValid = reason.trim().length >= OCCUPANCY_OVERRIDE_MIN_REASON

  return (
    <div className="border border-danger p-3 space-y-2" data-testid="room-blockers">
      <h3 className="font-mono text-xs uppercase tracking-wider text-danger">ROOM BLOCKED</h3>
      <p className="font-mono text-xs uppercase text-danger">{payload.error}</p>
      <ul className="divide-y divide-grey-mid border border-grey-mid">
        {payload.blockers.map((blocker) => (
          <li key={`${blocker.source}-${blocker.id}`} className="flex flex-wrap items-start gap-2 p-2">
            <div className="min-w-0 flex-1">
              <div className="font-mono text-xs uppercase text-white">
                <span className="border border-grey-mid px-1 text-2xs text-grey-light">{blocker.source}</span>{' '}
                <span className="text-grey-light">{blocker.roomName}</span> — {blocker.title}
              </div>
              <div className="font-mono text-2xs uppercase text-grey-light">
                {blockerWhen(blocker)}
              </div>
            </div>
            <a
              href={blocker.href}
              target="_blank"
              rel="noreferrer"
              className="border border-grey-mid px-2 py-1 font-mono text-2xs uppercase text-white hover:border-white"
            >
              OPEN →
            </a>
          </li>
        ))}
      </ul>
      {canOverride && (
        <div className="space-y-1">
          <label
            htmlFor="occupancy-override-reason"
            className="block font-mono text-2xs uppercase text-grey-light"
          >
            REASON (REQUIRED, MIN {OCCUPANCY_OVERRIDE_MIN_REASON} CHARACTERS)
          </label>
          <textarea
            id="occupancy-override-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            maxLength={500}
            className="w-full border border-grey-mid bg-black px-2 py-1.5 font-mono text-xs text-white outline-none focus:border-white"
          />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-grey-mid pt-2">
        {canOverride && (
          <Button
            size="sm"
            variant="danger"
            disabled={!reasonValid || busy}
            loading={busy}
            onClick={() => onSubmit?.(reason.trim())}
          >
            OVERRIDE AND SAVE
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
          CANCEL
        </Button>
      </div>
    </div>
  )
}
