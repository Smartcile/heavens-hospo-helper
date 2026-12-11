'use client'

// Dashboard room-clash widget (#306). Lists iVvy ↔ local clashes with both
// records' links. ACK is a stamp on a live/future clash and resolves a past
// clash server-side; RESCAN is a DB-only detection pass (no iVvy call).

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Panel } from '@/components/ui/Panel'
import {
  describeRoomClashTime,
  type RoomClashWidget,
  type RoomClashWidgetItem,
} from '@/lib/room-clashes'

function sortClashItems(items: RoomClashWidgetItem[]): RoomClashWidgetItem[] {
  return [...items].sort(
    (a, b) =>
      Number(a.acknowledgedAt !== null) - Number(b.acknowledgedAt !== null) ||
      a.ivvy.startsAt.localeCompare(b.ivvy.startsAt) ||
      a.id.localeCompare(b.id),
  )
}

function withItems(
  previous: RoomClashWidget,
  items: RoomClashWidgetItem[],
  delta: { count?: number; unacknowledged?: number } = {},
): RoomClashWidget {
  return {
    ...previous,
    items: sortClashItems(items),
    count: Math.max(0, previous.count + (delta.count ?? 0)),
    unacknowledged: Math.max(0, previous.unacknowledged + (delta.unacknowledged ?? 0)),
  }
}

export function RoomClashesWidget({ data }: { data: RoomClashWidget | null }) {
  const [widget, setWidget] = useState<RoomClashWidget | null>(() =>
    data ? { ...data, items: sortClashItems(data.items) } : null,
  )
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    setWidget(data ? { ...data, items: sortClashItems(data.items) } : null)
  }, [data])

  async function act(id: string, action: 'ACK' | 'UNACK') {
    setBusy(`${id}:${action}`)
    setError('')
    const response = await fetch(`/api/admin/room-clashes/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    })
    const body = await response.json().catch(() => ({}))
    setBusy(null)
    if (!response.ok) {
      setError((body.error ?? `${action} FAILED`).toUpperCase())
      return
    }
    setWidget((previous) => {
      if (!previous) return previous
      if (action === 'ACK' && body.resolvedPast) {
        return withItems(
          previous,
          previous.items.filter((item) => item.id !== id),
          { count: -1, unacknowledged: -1 },
        )
      }
      const acknowledgedAt = action === 'ACK' ? new Date().toISOString() : null
      return withItems(
        previous,
        previous.items.map((item) =>
          item.id === id ? { ...item, acknowledgedAt } : item,
        ),
        { unacknowledged: action === 'ACK' ? -1 : 1 },
      )
    })
  }

  async function rescan() {
    setBusy('rescan')
    setError('')
    const response = await fetch('/api/admin/room-clashes/scan', { method: 'POST' })
    const body = await response.json().catch(() => ({}))
    setBusy(null)
    if (!response.ok) {
      setError((body.error ?? 'RESCAN FAILED').toUpperCase())
      return
    }
    const next = body as RoomClashWidget
    setWidget({ ...next, items: sortClashItems(next.items) })
  }
  if (!widget) {
    return (
      <Panel padding="lg" className="h-full space-y-2">
        <h3 className="font-mono text-sm uppercase tracking-wider text-grey-light">
          ROOM CLASHES
        </h3>
        <p className="font-mono text-xs uppercase text-warning">
          CLASH CHECK UNAVAILABLE — RESCAN TO TRY AGAIN
        </p>
        {error && <p className="font-mono text-xs text-danger">{error}</p>}
        <Button size="sm" variant="ghost" onClick={() => void rescan()} loading={busy === 'rescan'}>
          RESCAN
        </Button>
      </Panel>
    )
  }

  if (widget.count === 0) {
    return (
      <Panel padding="lg" className="status-bar-success h-full space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="font-mono text-sm uppercase tracking-wider text-success">
              ROOM CLASHES
            </h3>
            <p className="font-mono text-xs uppercase text-grey-light mt-1">
              NO ROOM CLASHES — IVVY AND LOCAL BOOKINGS AGREE
            </p>
          </div>
          <Button size="sm" variant="ghost" onClick={() => void rescan()} loading={busy === 'rescan'}>
            RESCAN
          </Button>
        </div>
        {error && <p className="font-mono text-xs text-danger">{error}</p>}
      </Panel>
    )
  }

  return (
    <Panel padding="lg" className="status-bar-danger h-full space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-mono text-sm uppercase tracking-wider text-danger">
            ⚠ ROOM CLASHES BETWEEN IVVY AND LOCAL BOOKINGS
          </h3>
          <p className="font-mono text-xs uppercase text-white mt-1">
            {widget.count} CLASH{widget.count === 1 ? '' : 'ES'} · {widget.unacknowledged} NEW
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => void rescan()} loading={busy === 'rescan'}>
          RESCAN
        </Button>
      </div>

      <div className="divide-y divide-grey-mid border border-grey-mid">
        {widget.items.map((item) => (
          <div
            key={item.id}
            className={`p-2 space-y-1 ${item.acknowledgedAt ? 'opacity-60' : ''}`}
          >
            <div className="font-mono text-xs uppercase text-white leading-relaxed">
              <span className="text-danger">{item.roomName}</span>
              {' — '}IVVY {item.ivvy.title}{' '}
              {describeRoomClashTime(item.ivvy.startsAt, item.ivvy.endsAt, item.ivvy.allDay)}
              <span className="text-grey-light"> vs </span>
              {item.local.kind === 'EVENT' ? 'BEO' : 'BOOKING'} {item.local.title}{' '}
              {describeRoomClashTime(item.local.startsAt, item.local.endsAt, item.local.allDay)}
            </div>
            {!item.local.canOpen && (
              <p className="font-mono text-2xs uppercase text-grey-light">
                OWNED BY {item.local.venueName ?? 'ANOTHER VENUE'} — OPEN IT THERE
              </p>
            )}
            {item.acknowledgedAt && (
              <p className="font-mono text-2xs uppercase text-warning">
                ACKNOWLEDGED — STAYS UNTIL FIXED
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={item.ivvy.href}
                target="_blank"
                rel="noreferrer"
                className="border border-grey-mid px-2 py-1 font-mono text-2xs uppercase text-white hover:border-white"
              >
                OPEN IVVY ↗
              </a>
              {item.local.canOpen && (
                <a
                  href={item.local.href}
                  target="_blank"
                  rel="noreferrer"
                  className="border border-grey-mid px-2 py-1 font-mono text-2xs uppercase text-white hover:border-white"
                >
                  OPEN {item.local.kind === 'EVENT' ? 'BEO' : 'BOOKING'} ↗
                </a>
              )}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void act(item.id, item.acknowledgedAt ? 'UNACK' : 'ACK')}
                loading={busy === `${item.id}:${item.acknowledgedAt ? 'UNACK' : 'ACK'}`}
              >
                {item.acknowledgedAt ? 'UNACK' : 'ACK'}
              </Button>
            </div>
          </div>
        ))}
      </div>

      {widget.truncated && (
        <p className="font-mono text-xs uppercase text-warning">
          SHOWING THE FIRST {widget.items.length} — FIX THE OLDEST CLASHES FIRST.
        </p>
      )}
      {error && <p className="font-mono text-xs text-danger">{error}</p>}
    </Panel>
  )
}
