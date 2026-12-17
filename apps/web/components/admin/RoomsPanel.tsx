'use client'

// Rooms (Areas) + their calendar feeds — Settings → ROOMS.
//
// A room is a physical event space. Rooms are a compact table with a modal
// editor (not one permanently expanded form per row); each room shows how many
// calendars it owns. Calendar feeds are listed below and must always be
// attached to a room or deliberately left UNASSIGNED — a feed never creates a
// room on its own.

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { useBeforeUnload, useDirty } from '@/lib/use-dirty'
import { roomNameFromFeed } from '@/lib/room-names'
import {
  componentNamesLabel,
  isCompleteCombination,
  isIncompleteCombination,
} from '@/lib/area-combinations'
import { AreaComponentPicker } from '@/components/admin/AreaComponentPicker'
import { RoomTransferModal } from '@/components/admin/RoomTransferModal'

interface RoomComponent {
  id: string
  name: string
  colour: string | null
  isActive: boolean
}

interface RoomArea {
  id: string
  name: string
  colour: string | null
  capacity: number | null
  floorPlanId: string | null
  /** Owner only — a receiving venue never gets the owner's notes. */
  notes?: string | null
  sortOrder: number
  isActive: boolean
  feedCount: number
  eventCount?: number
  ownerVenueId?: string
  ownerVenueName?: string | null
  isOwner?: boolean
  /** Other venues this room is shared with (#189). */
  sharedWith?: { venueId: string; name: string }[]
  /** Component rooms when this room is a combination (#304). */
  components?: RoomComponent[]
  /** Combinations this room is a component of (#304). */
  usedIn?: { id: string; name: string }[]
}

interface VenueOption { id: string; name: string }

interface RoomFeed {
  id: string
  areaId: string | null
  name: string
  url: string
  source: 'GOOGLE' | 'ICAL'
  colour: string | null
  floorPlanId: string | null
  sortOrder: number
  isActive: boolean
  lastSyncedAt: string | null
  /** The room this feed belonged to was removed; it stays unassigned until a room is picked. */
  roomDismissed?: boolean
}

interface PlanOption { id: string; name: string }
interface JunkRoom { id: string; name: string; feedCount: number; eventCount: number }

// The add-calendar room picker must be an explicit choice — not a silent
// default — so a feed can never quietly land somewhere unexpected.
const PICK_ROOM = '__pick__'
const UNASSIGNED = '__unassigned__'

// A room can be shared with any live venue except its owner — used by both the
// row SHARE modal and the room edit modal so the venue list cannot drift.
function shareOptionsFor(venues: VenueOption[], ownerVenueId: string): VenueOption[] {
  return venues.filter((v) => v.id !== ownerVenueId)
}

export function RoomsPanel({ venueId, role = '' }: { venueId: string; role?: string }) {
  const [areas, setAreas] = useState<RoomArea[]>([])
  const [feeds, setFeeds] = useState<RoomFeed[]>([])
  const [floorPlans, setFloorPlans] = useState<PlanOption[]>([])
  const [venues, setVenues] = useState<VenueOption[]>([])
  const [junk, setJunk] = useState<JunkRoom[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const [editing, setEditing] = useState<RoomArea | 'new' | null>(null)
  const [transferring, setTransferring] = useState<RoomArea | null>(null)
  const [sharingRoom, setSharingRoom] = useState<RoomArea | null>(null)

  const [newFeedName, setNewFeedName] = useState('')
  const [newFeedUrl, setNewFeedUrl] = useState('')
  const [newFeedRoom, setNewFeedRoom] = useState(PICK_ROOM)
  const [junkTargets, setJunkTargets] = useState<Record<string, string>>({})

  async function load() {
    if (!venueId) return
    const [feedsRes, junkRes] = await Promise.all([
      fetch(`/api/admin/calendar-feeds?venueId=${venueId}`),
      fetch(`/api/admin/areas/cleanup?venueId=${venueId}`),
    ])
    if (feedsRes.ok) {
      const d = await feedsRes.json()
      setAreas(d.areas ?? [])
      setFeeds(d.feeds ?? [])
      setFloorPlans(d.floorPlans ?? [])
      setVenues(d.venues ?? [])
    } else {
      setAreas([]); setFeeds([]); setFloorPlans([]); setVenues([])
    }
    if (junkRes.ok) {
      const d = await junkRes.json()
      setJunk(d.rooms ?? [])
    } else {
      setJunk([])
    }
  }

  useEffect(() => { void load() }, [venueId])

  function patchFeed(id: string, patch: Partial<RoomFeed>) {
    setFeeds((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)))
  }

  async function saveFeed(feed: RoomFeed) {
    setBusy(true); setMessage('')
    const r = await fetch(`/api/admin/calendar-feeds/${feed.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: feed.name,
        url: feed.url,
        areaId: feed.areaId,
        colour: feed.colour,
        floorPlanId: feed.floorPlanId,
        isActive: feed.isActive,
      }),
    })
    setBusy(false)
    if (!r.ok) { const d = await r.json().catch(() => ({})); setMessage((d.error ?? 'SAVE FAILED').toUpperCase()); return }
    setMessage('SAVED')
    void load()
  }

  async function removeFeed(id: string) {
    if (!confirm('REMOVE THIS CALENDAR? ITS IMPORTED EVENTS DISAPPEAR FROM THE EVENT ROSTER.')) return
    setBusy(true); setMessage('')
    const r = await fetch(`/api/admin/calendar-feeds/${id}`, { method: 'DELETE' })
    setBusy(false)
    if (!r.ok) { const d = await r.json().catch(() => ({})); setMessage((d.error ?? 'REMOVE FAILED').toUpperCase()); return }
    void load()
  }

  function onFeedUrl(value: string) {
    setNewFeedUrl(value)
    if (!newFeedName.trim()) setNewFeedName(roomNameFromFeed('', value))
  }

  async function addFeed() {
    if (!venueId) return
    if (!newFeedUrl.trim()) { setMessage('A CALENDAR LINK IS REQUIRED'); return }
    if (!newFeedName.trim()) { setMessage('A CALENDAR NAME IS REQUIRED'); return }
    if (newFeedRoom === PICK_ROOM) { setMessage('CHOOSE A ROOM OR UNASSIGNED'); return }
    setBusy(true); setMessage('')
    const r = await fetch('/api/admin/calendar-feeds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId,
        name: newFeedName,
        url: newFeedUrl,
        areaId: newFeedRoom === UNASSIGNED ? null : newFeedRoom,
      }),
    })
    const d = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setMessage((d.error ?? 'ADD FAILED').toUpperCase()); return }
    setNewFeedName(''); setNewFeedUrl(''); setNewFeedRoom(PICK_ROOM)
    setMessage('CALENDAR ADDED — SYNC CALENDARS ON THE ROSTER PAGE TO IMPORT IT')
    void load()
  }

  async function removeRoom(room: RoomArea) {
    const feedText = `${room.feedCount} CALENDAR${room.feedCount === 1 ? '' : 'S'} BECOME UNASSIGNED AND KEEP SYNCING`
    const eventText = `${room.eventCount ?? 0} EVENT${room.eventCount === 1 ? '' : 'S'} STAY BUT FALL BACK TO "OTHER"`
    const sharedText = room.sharedWith?.length
      ? ` SHARED WITH ${room.sharedWith.map((v) => v.name).join(', ')} — THEY LOSE ACCESS, BUT THEIR BOOKINGS STAY`
      : ''
    const componentText = (room.components?.length ?? 0) > 0
      ? ` THIS COMBINATION HAS ${room.components!.length} COMPONENT${room.components!.length === 1 ? '' : 'S'} (${componentNamesLabel(room.components)}); THEY STAY AS ROOMS.`
      : ''
    const partOfText = (room.usedIn?.length ?? 0) > 0
      ? ` IT IS PART OF ${room.usedIn!.map((c) => c.name).join(', ')} — THOSE COMBINATIONS LOSE THIS ROOM.`
      : ''
    if (!confirm(`REMOVE ${room.name}? ${feedText}; ${eventText}.${sharedText}${componentText}${partOfText}`)) return
    setBusy(true); setMessage('')
    const r = await fetch(`/api/admin/areas/${room.id}`, { method: 'DELETE' })
    setBusy(false)
    if (!r.ok) { const d = await r.json().catch(() => ({})); setMessage((d.error ?? 'REMOVE FAILED').toUpperCase()); return }
    setMessage('ROOM REMOVED')
    void load()
  }

  // sortOrder drives the room/calendar pickers and the event roster, so the
  // ↑/↓ controls persist through the existing reorder routes.
  async function moveRoom(id: string, dir: -1 | 1) {
    const index = areas.findIndex((a) => a.id === id)
    const target = index + dir
    if (index < 0 || target < 0 || target >= areas.length) return
    // A room shared into this venue is owned elsewhere — it cannot be reordered
    // here, and the payload must only contain this venue's own rooms.
    if (areas[index].isOwner === false || areas[target].isOwner === false) return
    const next = [...areas]
    const [row] = next.splice(index, 1)
    next.splice(target, 0, row)
    setAreas(next)
    await fetch('/api/admin/areas/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venueId, order: next.filter((a) => a.isOwner !== false).map((a) => a.id) }),
    })
  }

  async function moveFeed(id: string, dir: -1 | 1) {
    const index = feeds.findIndex((f) => f.id === id)
    const target = index + dir
    if (index < 0 || target < 0 || target >= feeds.length) return
    const next = [...feeds]
    const [row] = next.splice(index, 1)
    next.splice(target, 0, row)
    setFeeds(next)
    await fetch('/api/admin/calendar-feeds/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venueId, orderedIds: next.map((f) => f.id) }),
    })
  }

  async function cleanUp(junkRoom: JunkRoom, action: 'REHOME' | 'REMOVE') {
    const targetAreaId = junkTargets[junkRoom.id] || null
    if (action === 'REHOME') {
      if (!targetAreaId) { setMessage('CHOOSE A ROOM TO MOVE TO'); return }
      const target = areas.find((a) => a.id === targetAreaId)
      const feedText = `${junkRoom.feedCount} CALENDAR${junkRoom.feedCount === 1 ? '' : 'S'}`
      const eventText = `${junkRoom.eventCount} EVENT${junkRoom.eventCount === 1 ? '' : 'S'}`
      if (!confirm(`MOVE ${feedText} AND ${eventText} INTO ${target?.name ?? 'THE SELECTED ROOM'}? ${junkRoom.name} IS THEN REMOVED.`)) return
    }
    if (action === 'REMOVE' && !confirm(`REMOVE ${junkRoom.name}? ITS ${junkRoom.feedCount} CALENDAR(S) BECOME UNASSIGNED.`)) return
    setBusy(true); setMessage('')
    const r = await fetch('/api/admin/areas/cleanup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venueId, areaId: junkRoom.id, action, targetAreaId }),
    })
    const d = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setMessage((d.error ?? 'CLEANUP FAILED').toUpperCase()); return }
    setMessage(action === 'REHOME' ? 'ROOM RE-HOMED' : 'ROOM REMOVED')
    void load()
  }

  const planName = (id: string | null) => floorPlans.find((p) => p.id === id)?.name ?? '—'
  const roomOptions = [{ value: '', label: 'UNASSIGNED' }, ...areas.map((a) => ({ value: a.id, label: a.name }))]
  const feedRoomOptions = [
    { value: PICK_ROOM, label: 'CHOOSE A ROOM OR UNASSIGNED' },
    { value: UNASSIGNED, label: 'UNASSIGNED' },
    ...areas.map((a) => ({ value: a.id, label: a.name })),
  ]

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">ROOMS</h1>
        <p className="font-mono text-xs uppercase text-grey-light mt-1">
          A ROOM IS A PHYSICAL EVENT SPACE. LINK IT TO A TABLE PLAN AND ATTACH THE CALENDARS THAT IMPORT ITS EVENTS.
          CALENDARS NEVER CREATE ROOMS.
        </p>
      </div>

      {message && <p className="font-mono text-xs uppercase text-accent">{message}</p>}

      {junk.length > 0 && (
        <div className="border border-danger p-3 space-y-2">
          <h2 className="font-mono text-xs uppercase tracking-wider text-danger">
            LIKELY JUNK ROOMS ({junk.length})
          </h2>
          <p className="font-mono text-2xs uppercase text-grey-light">
            THESE NAMES LOOK LIKE CALENDAR IDENTIFIERS, NOT ROOMS. MOVE THEIR CALENDARS INTO A REAL ROOM OR REMOVE THEM.
          </p>
          {junk.map((j) => (
            <div key={j.id} className="flex flex-wrap items-end gap-2 border-t border-grey-mid pt-2">
              <div className="flex-1 min-w-[180px]">
                <div className="font-mono text-xs text-white break-all">{j.name}</div>
                <div className="font-mono text-2xs uppercase text-grey-light">
                  {j.feedCount} CALENDAR{j.feedCount === 1 ? '' : 'S'} · {j.eventCount} EVENT{j.eventCount === 1 ? '' : 'S'}
                </div>
              </div>
              <div className="w-48">
                <Select
                  aria-label="Junk room target"
                  label="Move to room"
                  value={junkTargets[j.id] ?? ''}
                  onChange={(e) => setJunkTargets((prev) => ({ ...prev, [j.id]: e.target.value }))}
                  options={[{ value: '', label: 'CHOOSE A ROOM' }, ...areas.filter((a) => a.id !== j.id).map((a) => ({ value: a.id, label: a.name }))]}
                />
              </div>
              <Button size="sm" variant="ghost" onClick={() => void cleanUp(j, 'REHOME')} disabled={busy}>RE-HOME</Button>
              <Button size="sm" variant="danger" onClick={() => void cleanUp(j, 'REMOVE')} disabled={busy}>REMOVE</Button>
            </div>
          ))}
        </div>
      )}

      <div className="border border-grey-mid p-3 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-mono text-xs uppercase tracking-wider text-grey-light">ROOMS ({areas.length})</h2>
          <Button size="sm" onClick={() => setEditing('new')} data-testid="add-room">+ ADD ROOM</Button>
        </div>
        {areas.length === 0 && (
          <p className="font-mono text-2xs uppercase text-grey-light">NO ROOMS YET — ADD THE FIRST ONE.</p>
        )}
        {areas.length > 0 && (
          <table className="w-full border border-grey-mid">
            <thead>
              <tr className="border-b border-grey-mid">
                {['ROOM', 'PAX MAX', 'TABLE PLAN', 'CALENDARS', ''].map((h) => (
                  <th key={h} className="px-3 py-2 font-mono text-2xs uppercase text-grey-light text-left">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-grey-mid font-mono text-xs text-white">
              {areas.map((a, i) => (
                <tr key={a.id}>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span>{a.name}</span>
                      {isCompleteCombination(a) && (
                        <span className="border border-accent px-1 font-mono text-2xs uppercase text-accent">
                          COMBINED
                        </span>
                      )}
                      {isIncompleteCombination(a) && (
                        <span className="border border-warning px-1 font-mono text-2xs uppercase text-warning">
                          INCOMPLETE — 1 ROOM
                        </span>
                      )}
                    </div>
                    {(a.components?.length ?? 0) > 0 && (
                      <div className="font-mono text-2xs uppercase text-grey-light">
                        {componentNamesLabel(a.components)}
                      </div>
                    )}
                    {(a.usedIn?.length ?? 0) > 0 && (
                      <div className="font-mono text-2xs uppercase text-grey-light">
                        PART OF {a.usedIn!.map((c) => c.name).join(', ')}
                      </div>
                    )}
                    {a.isOwner === false && (
                      <div className="font-mono text-2xs uppercase text-accent">
                        SHARED FROM {a.ownerVenueName ?? venues.find((v) => v.id === a.ownerVenueId)?.name ?? 'ANOTHER VENUE'}
                      </div>
                    )}
                    {a.isOwner !== false && (a.sharedWith?.length ?? 0) > 0 && (
                      <div className="font-mono text-2xs uppercase text-grey-light">
                        SHARED WITH {a.sharedWith!.map((v) => v.name).join(', ')}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2">{a.capacity ?? '—'}</td>
                  <td className="px-3 py-2">{planName(a.floorPlanId)}</td>
                  <td className="px-3 py-2">{a.feedCount}</td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap items-center justify-end gap-1">
                      <button
                        aria-label={`Move ${a.name} up`}
                        onClick={() => void moveRoom(a.id, -1)}
                        disabled={i === 0 || a.isOwner === false || areas[i - 1]?.isOwner === false}
                        className="w-8 h-8 border border-grey-mid text-grey-light font-mono text-xs hover:border-white hover:text-white disabled:opacity-30"
                      >↑</button>
                      <button
                        aria-label={`Move ${a.name} down`}
                        onClick={() => void moveRoom(a.id, 1)}
                        disabled={i === areas.length - 1 || a.isOwner === false || areas[i + 1]?.isOwner === false}
                        className="w-8 h-8 border border-grey-mid text-grey-light font-mono text-xs hover:border-white hover:text-white disabled:opacity-30"
                      >↓</button>
                      {a.isOwner !== false && (
                        <>
                          {shareOptionsFor(venues, a.ownerVenueId ?? venueId).length > 0 && (
                            <Button size="sm" variant="ghost" onClick={() => setSharingRoom(a)} disabled={busy}>
                              {(a.sharedWith?.length ?? 0) > 0 ? `SHARED (${a.sharedWith!.length})` : 'SHARE'}
                            </Button>
                          )}
                          {(a.components?.length ?? 0) > 0 ? (
                            <Button size="sm" variant="ghost" onClick={() => setEditing(a)}>
                              EDIT COMPONENTS
                            </Button>
                          ) : (
                            <Button size="sm" variant="ghost" onClick={() => setEditing(a)}>
                              COMBINE
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" onClick={() => setEditing(a)}>EDIT</Button>
                          <Button size="sm" variant="danger" onClick={() => void removeRoom(a)} disabled={busy}>✕</Button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="border border-grey-mid p-3 space-y-3">
        <h2 className="font-mono text-xs uppercase tracking-wider text-grey-light">CALENDARS ({feeds.length})</h2>
        <p className="font-mono text-2xs uppercase text-grey-light">
          EVERY CALENDAR BELONGS TO A ROOM OR IS DELIBERATELY UNASSIGNED. IMPORTED EVENTS GROUP BY ROOM ON THE ROSTER.
        </p>
        {feeds.length === 0 && (
          <p className="font-mono text-2xs uppercase text-grey-light">NO CALENDARS YET — ADD THE FIRST ONE BELOW.</p>
        )}
        {feeds.map((f, i) => (
          <div key={f.id} className="border border-grey-mid p-2 space-y-2">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <Input label="Calendar name" value={f.name} onChange={(e) => patchFeed(f.id, { name: e.target.value })} />
              <Input label="Calendar link" value={f.url} onChange={(e) => patchFeed(f.id, { url: e.target.value })} />
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <div className="w-48">
                <Select label="Room" value={f.areaId ?? ''} onChange={(e) => patchFeed(f.id, { areaId: e.target.value || null })} options={roomOptions} />
              </div>
              <div className="w-44">
                <Select
                  aria-label={`Calendar ${f.id} table plan`}
                  label="Table plan"
                  value={f.floorPlanId ?? ''}
                  onChange={(e) => patchFeed(f.id, { floorPlanId: e.target.value || null })}
                  options={[{ value: '', label: 'NO FLOOR PLAN' }, ...floorPlans.map((p) => ({ value: p.id, label: p.name }))]}
                />
              </div>
              <div className="w-16">
                <label className="label" htmlFor={`feed-colour-${f.id}`}>Colour</label>
                <input
                  id={`feed-colour-${f.id}`}
                  aria-label={`Calendar ${f.id} colour`}
                  type="color"
                  value={f.colour || '#0E7490'}
                  onChange={(e) => patchFeed(f.id, { colour: e.target.value })}
                  className="w-full h-8 bg-black border border-grey-mid"
                />
              </div>
              <label className="flex items-center gap-2 pb-2 font-mono text-2xs uppercase text-grey-light">
                <input type="checkbox" checked={f.isActive} onChange={(e) => patchFeed(f.id, { isActive: e.target.checked })} className="accent-white" />
                ACTIVE
              </label>
              <span className="font-mono text-2xs uppercase text-grey-light pb-2">{f.source}</span>
              <div className="flex items-center gap-1 ml-auto">
                <button
                  aria-label={`Move calendar ${f.id} up`}
                  onClick={() => void moveFeed(f.id, -1)}
                  disabled={i === 0}
                  className="w-8 h-8 border border-grey-mid text-grey-light font-mono text-xs hover:border-white hover:text-white disabled:opacity-30"
                >↑</button>
                <button
                  aria-label={`Move calendar ${f.id} down`}
                  onClick={() => void moveFeed(f.id, 1)}
                  disabled={i === feeds.length - 1}
                  className="w-8 h-8 border border-grey-mid text-grey-light font-mono text-xs hover:border-white hover:text-white disabled:opacity-30"
                >↓</button>
                <Button size="sm" variant="ghost" onClick={() => void saveFeed(f)} loading={busy}>SAVE</Button>
                <Button size="sm" variant="danger" onClick={() => void removeFeed(f.id)} disabled={busy}>✕</Button>
              </div>
            </div>
            {f.roomDismissed && (
              <p className="font-mono text-2xs uppercase text-warning">
                ROOM REMOVED — THIS CALENDAR STAYS UNASSIGNED. PICK A ROOM ABOVE AND SAVE TO RE-ENABLE IT.
              </p>
            )}
          </div>
        ))}

        <div className="border-t border-grey-mid pt-3 grid grid-cols-1 md:grid-cols-[1fr_1fr_auto_auto] gap-2 items-end">
          <Input
            aria-label="New calendar link"
            label="Calendar link"
            value={newFeedUrl}
            onChange={(e) => onFeedUrl(e.target.value)}
            placeholder="GOOGLE EMBED / .ICS / webcal://"
          />
          <Input
            aria-label="New calendar name"
            label="Calendar name"
            value={newFeedName}
            onChange={(e) => setNewFeedName(e.target.value.toUpperCase())}
            placeholder="ROOM CALENDAR"
          />
          <div className="w-48">
            <Select
              aria-label="New calendar room"
              label="Room"
              value={newFeedRoom}
              onChange={(e) => setNewFeedRoom(e.target.value)}
              options={feedRoomOptions}
            />
          </div>
          <Button
            size="sm"
            onClick={() => void addFeed()}
            loading={busy}
            disabled={!newFeedUrl.trim() || !newFeedName.trim() || newFeedRoom === PICK_ROOM}
          >
            + ADD CALENDAR
          </Button>
        </div>
      </div>

      {editing && (
        <RoomEditorModal
          key={editing === 'new' ? 'new' : editing.id}
          venueId={venueId}
          room={editing === 'new' ? null : editing}
          rooms={areas}
          floorPlans={floorPlans}
          venues={venues}
          role={role}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); setMessage('SAVED'); void load() }}
          onTransfer={
            editing === 'new'
              ? undefined
              : () => {
                  const room = editing
                  setEditing(null)
                  setTransferring(room)
                }
          }
        />
      )}

      {transferring && (
        <RoomTransferModal
          room={transferring}
          venues={venues}
          onClose={() => setTransferring(null)}
          onTransferred={() => {
            setTransferring(null)
            setMessage('ROOM TRANSFERRED')
            void load()
          }}
        />
      )}

      {sharingRoom && (
        <RoomShareModal
          key={sharingRoom.id}
          venueId={venueId}
          room={sharingRoom}
          venues={venues}
          onClose={() => setSharingRoom(null)}
          onSaved={() => {
            setSharingRoom(null)
            setMessage('SHARING SAVED')
            void load()
          }}
        />
      )}
    </div>
  )
}

// Shared by the row SHARE modal and the room edit modal so the venue list and
// the stop-sharing confirm copy stay identical.
function RoomSharePicker({
  venues,
  ownerVenueId,
  selected,
  onChange,
}: {
  venues: VenueOption[]
  ownerVenueId: string
  selected: string[]
  onChange: (next: string[]) => void
}) {
  const options = shareOptionsFor(venues, ownerVenueId)
  if (options.length === 0) return null

  function toggleShare(id: string, on: boolean) {
    if (!on && selected.includes(id)) {
      const name = venues.find((v) => v.id === id)?.name ?? 'THIS VENUE'
      if (!confirm(`STOP SHARING THIS ROOM WITH ${name}? THEY LOSE ACCESS; THEIR EXISTING BOOKINGS STAY.`)) return
    }
    onChange(on ? [...new Set([...selected, id])] : selected.filter((x) => x !== id))
  }

  return (
    <div className="border border-grey-mid p-3 space-y-2">
      <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">SHARE THIS ROOM WITH</h3>
      <p className="font-mono text-2xs uppercase text-grey-light">
        SHARED VENUES CAN BOOK THIS ROOM AND SEE ITS EVENTS. ONLY THIS VENUE CAN EDIT IT, AND SHARING NEVER WIDENS STAFF ACCESS.
      </p>
      {options.map((v) => (
        <label key={v.id} className="flex items-center gap-2 font-mono text-xs uppercase text-white">
          <input
            type="checkbox"
            aria-label={`Share with ${v.name}`}
            checked={selected.includes(v.id)}
            onChange={(e) => toggleShare(v.id, e.target.checked)}
            className="accent-white"
          />
          {v.name}
        </label>
      ))}
    </div>
  )
}

// Per-room SHARE from the ROOMS row — saves only the shared-venue replace-set
// through the existing partial PUT, so the rest of the room is untouched.
function RoomShareModal({
  venueId,
  room,
  venues,
  onClose,
  onSaved,
}: {
  venueId: string
  room: RoomArea
  venues: VenueOption[]
  onClose: () => void
  onSaved: () => void
}) {
  const [sharedVenueIds, setSharedVenueIds] = useState<string[]>(
    () => (room.sharedWith ?? []).map((v) => v.venueId),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function save() {
    setBusy(true)
    setError('')
    const r = await fetch(`/api/admin/areas/${room.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sharedVenueIds }),
    })
    const d = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setError((d.error ?? 'SAVE FAILED').toUpperCase()); return }
    onSaved()
  }

  return (
    <Modal isOpen onClose={onClose} title={`SHARE ${room.name}`} size="md">
      <div className="space-y-3">
        <RoomSharePicker
          venues={venues}
          ownerVenueId={room.ownerVenueId ?? venueId}
          selected={sharedVenueIds}
          onChange={setSharedVenueIds}
        />
        {error && <p className="font-mono text-xs text-danger">{error}</p>}
        <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
          <Button size="sm" onClick={() => void save()} loading={busy}>SAVE SHARING</Button>
          <Button size="sm" variant="ghost" onClick={onClose}>CANCEL</Button>
        </div>
      </div>
    </Modal>
  )
}

function RoomEditorModal({
  venueId,
  room,
  rooms,
  floorPlans,
  venues,
  role,
  onClose,
  onSaved,
  onTransfer,
}: {
  venueId: string
  room: RoomArea | null
  rooms: RoomArea[]
  floorPlans: PlanOption[]
  venues: VenueOption[]
  role: string
  onClose: () => void
  onSaved: () => void
  onTransfer?: () => void
}) {
  const [name, setName] = useState(room?.name ?? '')
  const [capacity, setCapacity] = useState(room?.capacity == null ? '' : String(room.capacity))
  const [floorPlanId, setFloorPlanId] = useState(room?.floorPlanId ?? '')
  const [colour, setColour] = useState(room?.colour ?? '')
  const [notes, setNotes] = useState(room?.notes ?? '')
  const [sharedVenueIds, setSharedVenueIds] = useState<string[]>(
    () => (room?.sharedWith ?? []).map((v) => v.venueId),
  )
  const [componentAreaIds, setComponentAreaIds] = useState<string[]>(
    () => (room?.components ?? []).map((c) => c.id),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const { dirty, markClean } = useDirty({ name, capacity, floorPlanId, colour, notes, sharedVenueIds, componentAreaIds })
  useBeforeUnload(dirty)

  const partOf = room?.usedIn ?? []
  const canCombine = partOf.length === 0

  async function save() {
    if (!name.trim()) { setError('ROOM NAME IS REQUIRED'); return }
    const payload = {
      name: name.trim().toUpperCase(),
      colour: colour.trim() || null,
      capacity: capacity.trim() === '' ? null : Number(capacity),
      floorPlanId: floorPlanId || null,
      notes: notes.trim() || null,
      componentAreaIds,
      ...(room ? { sharedVenueIds } : {}),
    }
    setBusy(true); setError('')
    const r = await fetch(room ? `/api/admin/areas/${room.id}` : '/api/admin/areas', {
      method: room ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(room ? payload : { ...payload, venueId }),
    })
    const d = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setError((d.error ?? 'SAVE FAILED').toUpperCase()); return }
    markClean()
    onSaved()
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      dirty={dirty}
      title={room ? `EDIT ${room.name}` : 'NEW ROOM'}
      size="md"
    >
      <div className="space-y-3">
        <Input label="Room name" value={name} onChange={(e) => setName(e.target.value.toUpperCase())} placeholder="FUNCTION ROOM" />
        <div className="grid grid-cols-2 gap-3">
          <Input label="Pax max" type="number" min="0" value={capacity} onChange={(e) => setCapacity(e.target.value)} placeholder="OPTIONAL" />
          <div>
            <label className="label" htmlFor="room-colour">Colour</label>
            <input
              id="room-colour"
              type="color"
              value={colour || '#0E7490'}
              onChange={(e) => setColour(e.target.value)}
              className="w-full h-9 bg-black border border-grey-mid"
            />
          </div>
        </div>
        <Select
          label="Table plan"
          value={floorPlanId}
          onChange={(e) => setFloorPlanId(e.target.value)}
          options={[{ value: '', label: 'NO FLOOR PLAN' }, ...floorPlans.map((p) => ({ value: p.id, label: p.name }))]}
        />
        <Input label="Setup notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="HOW THE ROOM IS SET UP" />
        {canCombine ? (
          <AreaComponentPicker
            rooms={rooms.map((r) => ({
              id: r.id,
              name: r.name,
              isActive: r.isActive,
              shared: r.isOwner === false,
              components: r.components,
            }))}
            selected={componentAreaIds}
            onChange={setComponentAreaIds}
            selfId={room?.id ?? null}
            selectedLabels={Object.fromEntries(
              (room?.components ?? []).map((component) => [component.id, component.name]),
            )}
            title="COMBINE WITH ROOMS"
            notes="TICK TWO OR MORE ROOMS TO MAKE THIS A COMBINED ROOM. COMPONENTS STAY INDIVIDUALLY BOOKABLE, AND A ROOM CAN BELONG TO SEVERAL COMBINATIONS."
          />
        ) : (
          <p className="border border-warning p-2 font-mono text-2xs uppercase text-warning">
            PART OF {partOf.map((c) => c.name).join(', ')} — A COMBINATION CANNOT BE A COMPONENT.
          </p>
        )}
        {room && (
          <RoomSharePicker
            venues={venues}
            ownerVenueId={room.ownerVenueId ?? venueId}
            selected={sharedVenueIds}
            onChange={setSharedVenueIds}
          />
        )}
        {error && <p className="font-mono text-xs text-danger">{error}</p>}
        <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
          <Button size="sm" onClick={() => void save()} loading={busy}>SAVE ROOM</Button>
          <Button size="sm" variant="ghost" onClick={onClose}>CANCEL</Button>
          {room && role === 'ADMIN' && onTransfer && (
            <Button size="sm" variant="ghost" onClick={onTransfer} className="ml-auto">
              TRANSFER OWNERSHIP →
            </Button>
          )}
        </div>
      </div>
    </Modal>
  )
}
