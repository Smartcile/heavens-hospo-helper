'use client'

// SETTINGS → IVVY (#233). Read-only iVvy connection: host, key, secret, venue,
// sync window and the room map. Writes are ADMIN-only; a venue sharing another
// venue's connection shows SHARED FROM <venue> with the fields locked. The API
// secret is write-only — the form never receives it back.

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { Panel } from '@/components/ui/Panel'
import { AreaComponentPicker } from '@/components/admin/AreaComponentPicker'
import { componentNamesLabel } from '@/lib/area-combinations'

interface ConfigView {
  host: string
  ivvyVenueId: number | null
  apiKey: string | null
  hasSecret: boolean
  isActive: boolean
  syncPastDays: number
  syncFutureDays: number
  includeStatuses: number[]
  lastSyncAt: string | null
  lastError: string | null
}

interface RoomRow {
  id: string
  name: string
  /** For a shared-in room this is the OWNER's mapping, shown read-only (#456). */
  ivvySpaceId: number | null
  shared: boolean
  colour: string | null
  ownerVenueId?: string
  ownerVenueName?: string | null
  /** Component rooms when this room is a combination (#304). */
  components?: Array<{ id: string; name: string }>
}

function sharedOwnerLabel(room: RoomRow): string {
  return room.ownerVenueName ?? room.ownerVenueId ?? 'ANOTHER VENUE'
}

interface SyncResult {
  ok: boolean
  imported: number
  removed: number
  bookings: number
  sessions: number
  /** Additive — optional so older sync payloads still type-check (#376). */
  duplicateSessions?: number
  blockouts: number
  beosDownloaded: number
  beosSkipped: number
  roomsMapped: boolean
  unmappedSpaces: Array<{ id: number; name: string }>
  roomClashes?: { open: number; created: number; resolved: number }
  warning?: string
  errors: string[]
}

const STATUS_OPTIONS = [
  { value: 1, label: 'PROSPECTIVE' },
  { value: 2, label: 'TENTATIVE' },
  { value: 3, label: 'CONFIRMED' },
  { value: 5, label: 'ORDERING' },
  { value: 8, label: 'NOT ACCEPTED' },
  { value: 9, label: 'PROSPECTIVE HOLD' },
]

function formatWhen(value: string | null): string {
  if (!value) return 'NEVER'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return 'UNKNOWN'
  return d.toISOString().slice(0, 16).replace('T', ' ')
}

export function IvvySettingsClient({
  role,
  venueId,
}: {
  role: string
  venueId: string
}) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [syncing, setSyncing] = useState(false)

  const [shared, setShared] = useState(false)
  const [sourceVenue, setSourceVenue] = useState<{ id: string; name: string } | null>(null)
  const [canEdit, setCanEdit] = useState(role === 'ADMIN')

  const [host, setHost] = useState('api.ap-southeast-2.ivvy.com')
  const [ivvyVenueId, setIvvyVenueId] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [apiSecret, setApiSecret] = useState('')
  const [hasSecret, setHasSecret] = useState(false)
  const [isActive, setIsActive] = useState(false)
  const [syncPastDays, setSyncPastDays] = useState('30')
  const [syncFutureDays, setSyncFutureDays] = useState('365')
  const [includeStatuses, setIncludeStatuses] = useState<number[]>([1, 2, 3, 5])
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null)
  const [lastError, setLastError] = useState<string | null>(null)

  const [venueOptions, setVenueOptions] = useState<Array<{ id: number; name: string }>>([])
  const [testResult, setTestResult] = useState('')
  const [syncResult, setSyncResult] = useState<SyncResult | null>(null)

  const [rooms, setRooms] = useState<RoomRow[]>([])
  const [spaces, setSpaces] = useState<Array<{ id: number; name: string }> | null>(null)
  const [spaceError, setSpaceError] = useState('')
  const [roomsBusy, setRoomsBusy] = useState(false)
  const [roomsMessage, setRoomsMessage] = useState('')
  const [creatingSpaceId, setCreatingSpaceId] = useState<number | null>(null)
  // CREATE ROOM (#459): opens a focused room form for an unmapped iVvy space so
  // the room can be named and detailed before it is created and mapped in one POST.
  const [newRoomSpace, setNewRoomSpace] = useState<{ id: number; name: string } | null>(null)
  const [newRoomName, setNewRoomName] = useState('')
  const [newRoomCapacity, setNewRoomCapacity] = useState('')
  const [newRoomColour, setNewRoomColour] = useState('')
  const [newRoomFloorPlanId, setNewRoomFloorPlanId] = useState('')
  const [newRoomNotes, setNewRoomNotes] = useState('')
  const [newRoomFloorPlans, setNewRoomFloorPlans] = useState<Array<{ id: string; name: string }>>([])
  const [newRoomBusy, setNewRoomBusy] = useState(false)
  const [newRoomError, setNewRoomError] = useState('')
  // CREATE COMBINATION (#304): an unmapped iVvy space that covers several HHH
  // rooms. The modal composes the room and maps the space in one POST.
  const [combiningSpace, setCombiningSpace] = useState<{ id: number; name: string } | null>(null)
  const [combineName, setCombineName] = useState('')
  const [combineComponentIds, setCombineComponentIds] = useState<string[]>([])
  const [combineBusy, setCombineBusy] = useState(false)
  const [combineError, setCombineError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    const qs = venueId ? `?venueId=${encodeURIComponent(venueId)}` : ''
    const res = await fetch(`/api/admin/ivvy${qs}`)
    const body = (await res.json().catch(() => ({}))) as {
      error?: string
      shared?: boolean
      sourceVenue?: { id: string; name: string } | null
      canEdit?: boolean
      config?: ConfigView
    }
    setLoading(false)
    if (!res.ok) {
      setError(body.error ?? 'COULD NOT LOAD THE IVVY SETTINGS')
      return
    }
    if (body.config) {
      setHost(body.config.host)
      setIvvyVenueId(body.config.ivvyVenueId == null ? '' : String(body.config.ivvyVenueId))
      setApiKey('')
      setApiSecret('')
      setHasSecret(body.config.hasSecret)
      setIsActive(body.config.isActive)
      setSyncPastDays(String(body.config.syncPastDays))
      setSyncFutureDays(String(body.config.syncFutureDays))
      setIncludeStatuses(body.config.includeStatuses)
      setLastSyncAt(body.config.lastSyncAt)
      setLastError(body.config.lastError)
    }
    setShared(Boolean(body.shared))
    setSourceVenue(body.sourceVenue ?? null)
    setCanEdit(Boolean(body.canEdit))
  }, [venueId])

  const loadRooms = useCallback(
    async (withSpaces: boolean) => {
      setRoomsBusy(true)
      const params = new URLSearchParams()
      if (venueId) params.set('venueId', venueId)
      if (withSpaces) params.set('spaces', '1')
      const res = await fetch(`/api/admin/ivvy/rooms?${params.toString()}`)
      const body = (await res.json().catch(() => ({}))) as {
        error?: string
        rooms?: RoomRow[]
        spaces?: Array<{ id: number; name: string }> | null
        spaceError?: string | null
      }
      setRoomsBusy(false)
      if (!res.ok) {
        setRoomsMessage(body.error ?? 'COULD NOT LOAD ROOMS')
        return
      }
      setRooms(body.rooms ?? [])
      if (withSpaces) {
        setSpaces(body.spaces ?? null)
        setSpaceError(body.spaceError ?? '')
      }
    },
    [venueId],
  )

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    void loadRooms(false)
  }, [loadRooms])

  function toggleStatus(value: number) {
    setIncludeStatuses((prev) =>
      prev.includes(value) ? prev.filter((v) => v !== value) : [...prev, value].sort((a, b) => a - b),
    )
  }

  async function save() {
    setSaving(true)
    setMessage('')
    setError('')
    const res = await fetch('/api/admin/ivvy', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId,
        host,
        ivvyVenueId: ivvyVenueId.trim() === '' ? null : Number(ivvyVenueId),
        apiKey: apiKey.trim() || undefined,
        apiSecret: apiSecret.trim() || undefined,
        isActive,
        syncPastDays: Number(syncPastDays),
        syncFutureDays: Number(syncFutureDays),
        includeStatuses,
      }),
    })
    const body = (await res.json().catch(() => ({}))) as { error?: string; config?: ConfigView }
    setSaving(false)
    if (!res.ok) {
      setError(body.error ?? 'SAVE FAILED')
      return
    }
    setMessage('SAVED')
    setApiKey('')
    setApiSecret('')
    if (body.config) {
      setHasSecret(body.config.hasSecret)
      setIncludeStatuses(body.config.includeStatuses)
      setLastSyncAt(body.config.lastSyncAt)
      setLastError(body.config.lastError)
    }
  }

  async function testConnection() {
    setTesting(true)
    setTestResult('')
    setError('')
    const res = await fetch('/api/admin/ivvy/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venueId }),
    })
    const body = (await res.json().catch(() => ({}))) as {
      error?: string
      venueName?: string
      venueId?: number
      venues?: Array<{ id: number; name: string }>
    }
    setTesting(false)
    if (!res.ok) {
      setError(body.error ?? 'CONNECTION FAILED')
      return
    }
    setTestResult(`CONNECTED · ${body.venueName ?? 'VENUE'} (${body.venueId ?? '?'})`)
    if (body.venues) setVenueOptions(body.venues)
  }

  async function syncNow() {
    setSyncing(true)
    setSyncResult(null)
    setError('')
    const res = await fetch('/api/admin/ivvy/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venueId }),
    })
    const body = (await res.json().catch(() => ({}))) as SyncResult & { error?: string }
    setSyncing(false)
    if (!res.ok) {
      setError(body.error ?? 'SYNC FAILED')
      return
    }
    setSyncResult(body)
    if (body.ok) {
      setLastSyncAt(new Date().toISOString())
      setLastError(null)
    } else {
      setLastError(body.errors.join('; ') || 'SYNC FAILED')
    }
  }

  async function applyRooms() {
    setRoomsBusy(true)
    setRoomsMessage('')
    const res = await fetch('/api/admin/ivvy/rooms', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId,
        mapping: rooms
          .filter((r) => !r.shared)
          .map((r) => ({ areaId: r.id, ivvySpaceId: r.ivvySpaceId })),
      }),
    })
    const body = (await res.json().catch(() => ({}))) as { error?: string; updated?: number }
    setRoomsBusy(false)
    if (!res.ok) {
      setRoomsMessage(body.error ?? 'SAVE FAILED')
      return
    }
    setRoomsMessage(`SAVED ${body.updated ?? 0} ROOM MAPPING${body.updated === 1 ? '' : 'S'}`)
    void loadRooms(false)
  }

  function openRoomForm(space: { id: number; name: string }) {
    setNewRoomSpace(space)
    setNewRoomName(space.name.toUpperCase())
    setNewRoomCapacity('')
    setNewRoomColour('')
    setNewRoomFloorPlanId('')
    setNewRoomNotes('')
    setNewRoomFloorPlans([])
    setNewRoomError('')
    setRoomsMessage('')
    // Table plans are optional; a failed read leaves the list empty so creation
    // is never blocked.
    const qs = venueId ? `?venueId=${encodeURIComponent(venueId)}` : ''
    void fetch(`/api/admin/areas${qs}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { floorPlans?: Array<{ id: string; name: string }> } | null) => {
        if (body && Array.isArray(body.floorPlans)) setNewRoomFloorPlans(body.floorPlans)
      })
      .catch(() => {})
  }

  async function createRoom() {
    if (!newRoomSpace) return
    if (!newRoomName.trim()) { setNewRoomError('A ROOM NAME IS REQUIRED'); return }
    setCreatingSpaceId(newRoomSpace.id)
    setNewRoomBusy(true)
    setNewRoomError('')
    setRoomsMessage('')
    const res = await fetch('/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId,
        name: newRoomName.trim(),
        colour: newRoomColour.trim() || null,
        capacity: newRoomCapacity.trim() === '' ? null : Number(newRoomCapacity),
        floorPlanId: newRoomFloorPlanId || null,
        notes: newRoomNotes.trim() || null,
        ivvySpaceId: newRoomSpace.id,
      }),
    })
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    setCreatingSpaceId(null)
    setNewRoomBusy(false)
    if (!res.ok) {
      setNewRoomError((body.error ?? 'COULD NOT CREATE THE ROOM').toUpperCase())
      return
    }
    setRoomsMessage(`CREATED ${newRoomName.trim().toUpperCase()}`)
    setNewRoomSpace(null)
    // Reload the rooms only — the loaded iVvy space list is kept, so the new
    // room appears mapped and the space leaves the unmapped list.
    void loadRooms(false)
  }

  function openCombination(space: { id: number; name: string }) {
    setCombiningSpace(space)
    setCombineName(space.name.toUpperCase())
    setCombineComponentIds([])
    setCombineError('')
    setRoomsMessage('')
  }

  async function createCombination() {
    if (!combiningSpace) return
    if (!combineName.trim()) { setCombineError('A ROOM NAME IS REQUIRED'); return }
    if (combineComponentIds.length < 2) { setCombineError('A COMBINATION NEEDS AT LEAST TWO ROOMS'); return }
    setCombineBusy(true)
    setCombineError('')
    const res = await fetch('/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId,
        name: combineName.trim(),
        ivvySpaceId: combiningSpace.id,
        componentAreaIds: combineComponentIds,
      }),
    })
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    setCombineBusy(false)
    if (!res.ok) {
      setCombineError((body.error ?? 'COULD NOT CREATE THE COMBINATION').toUpperCase())
      return
    }
    setRoomsMessage(`CREATED ${combineName.trim().toUpperCase()}`)
    setCombiningSpace(null)
    setCombineComponentIds([])
    void loadRooms(false)
  }

  // Only this venue's OWN room mappings count against its iVvy space list — a
  // shared-in room's space belongs to the owner's mapping (#456).
  const mappedSpaceIds = new Set(
    rooms
      .filter((r) => !r.shared)
      .map((r) => r.ivvySpaceId)
      .filter((id): id is number => id != null),
  )
  const unmappedSpaces = (spaces ?? []).filter((s) => !mappedSpaceIds.has(s.id))

  const disabled = !canEdit || shared || loading

  return (
    <div className="max-w-4xl space-y-6">
      <div>
        <h1 className="font-mono text-xl font-bold uppercase tracking-widest">IVVY</h1>
        <p className="mt-1 font-mono text-xs text-grey-light">
          READ-ONLY. BOOKINGS, SESSIONS AND ROOM BLOCKOUTS ARE IMPORTED INTO THE CALENDAR DAILY.
          NOTHING IS EVER WRITTEN BACK TO IVVY, AND A BEO IS ONLY CREATED IN THE PLANNER WHEN YOU
          CHOOSE IMPORT.
        </p>
      </div>

      {shared && sourceVenue && (
        <p className="border border-grey-mid p-3 font-mono text-xs uppercase text-info">
          SHARED FROM {sourceVenue.name} — CREDENTIALS AND SYNC SETTINGS ARE READ-ONLY HERE.
        </p>
      )}
      {error && <p className="font-mono text-xs text-danger">{error}</p>}
      {message && <p className="font-mono text-xs text-success">{message}</p>}

      <Panel className="space-y-4">
        <h2 className="font-mono text-xs uppercase tracking-wider text-grey-light">CONNECTION</h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Input
            label="Host"
            value={host}
            onChange={(e) => setHost(e.target.value)}
            placeholder="api.ap-southeast-2.ivvy.com"
            disabled={disabled}
          />
          {venueOptions.length > 0 && !disabled ? (
            <Select
              label="iVvy venue"
              value={ivvyVenueId}
              onChange={(e) => setIvvyVenueId(e.target.value)}
              options={[
                { value: '', label: 'SELECT VENUE' },
                ...venueOptions.map((v) => ({ value: String(v.id), label: v.name })),
              ]}
            />
          ) : (
            <Input
              label="iVvy venue id"
              value={ivvyVenueId}
              onChange={(e) => setIvvyVenueId(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="12345"
              disabled={disabled}
            />
          )}
          <Input
            label="API key"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={hasSecret ? '•••••• (SET — LEAVE BLANK TO KEEP)' : 'YOUR API KEY'}
            disabled={disabled}
          />
          <Input
            label="API secret"
            type="password"
            value={apiSecret}
            onChange={(e) => setApiSecret(e.target.value)}
            placeholder={hasSecret ? '•••••• (SET — LEAVE BLANK TO KEEP)' : 'YOUR API SECRET'}
            disabled={disabled}
          />
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-grey-mid pt-3">
          <button
            type="button"
            onClick={() => setIsActive((v) => !v)}
            disabled={disabled}
            className={`border px-3 py-1.5 font-mono text-xs uppercase tracking-wider transition-colors disabled:opacity-40 ${
              isActive
                ? 'border-success text-success hover:bg-success hover:text-black'
                : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
            }`}
          >
            {isActive ? 'ENABLED' : 'DISABLED'}
          </button>
          {canEdit && !shared && (
            <Button onClick={save} loading={saving} size="sm">
              SAVE CONNECTION
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={testConnection} loading={testing}>
            TEST CONNECTION
          </Button>
          <Button variant="ghost" size="sm" onClick={syncNow} loading={syncing}>
            SYNC NOW
          </Button>
        </div>

        {testResult && <p className="font-mono text-xs text-success">{testResult}</p>}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Input
            label="Sync days back"
            value={syncPastDays}
            onChange={(e) => setSyncPastDays(e.target.value.replace(/[^0-9]/g, ''))}
            disabled={disabled}
          />
          <Input
            label="Sync days forward"
            value={syncFutureDays}
            onChange={(e) => setSyncFutureDays(e.target.value.replace(/[^0-9]/g, ''))}
            disabled={disabled}
          />
        </div>
        <div>
          <div className="mb-1 font-mono text-xs uppercase text-grey-light">Booking statuses to import</div>
          <div className="flex flex-wrap gap-2">
            {STATUS_OPTIONS.map((opt) => {
              const on = includeStatuses.includes(opt.value)
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => toggleStatus(opt.value)}
                  disabled={disabled}
                  className={`border px-2 py-1 font-mono text-2xs uppercase tracking-wider transition-colors disabled:opacity-40 ${
                    on
                      ? 'border-white bg-white text-black'
                      : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>
          <p className="mt-1 font-mono text-2xs uppercase text-grey-light">
            CANCELLED BOOKINGS ARE NEVER IMPORTED. IVVY BILLS PER CALL — THE SYNC RUNS ONCE A DAY.
          </p>
          {includeStatuses.length === 0 && (
            <p className="mt-1 border border-warning p-2 font-mono text-2xs uppercase text-warning">
              NO BOOKING STATUSES SELECTED — NOTHING WILL IMPORT AND EXISTING IVVY CALENDAR ROWS WILL
              BE REMOVED ON THE NEXT CLEAN SYNC.
            </p>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3 border-t border-grey-mid pt-3">
          <div>
            <div className="font-mono text-xs uppercase text-grey-light">LAST SYNC</div>
            <div className="font-mono text-xs text-white">{formatWhen(lastSyncAt)}</div>
          </div>
          <div>
            <div className="font-mono text-xs uppercase text-grey-light">LAST ERROR</div>
            <div className={`font-mono text-xs ${lastError ? 'text-danger' : 'text-white'}`}>
              {lastError || 'NONE'}
            </div>
          </div>
        </div>
      </Panel>

      {syncResult && (
        <Panel className="space-y-2">
          <h2 className="font-mono text-xs uppercase tracking-wider text-grey-light">SYNC RESULT</h2>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            {[
              ['IMPORTED', syncResult.imported],
              ['REMOVED', syncResult.removed],
              ['SESSIONS', syncResult.sessions],
              ['BLOCKOUTS', syncResult.blockouts],
              ['BEO DOWNLOADED', syncResult.beosDownloaded],
              ['BEO UNCHANGED', syncResult.beosSkipped],
              ['BOOKINGS', syncResult.bookings],
              ['STATUS', syncResult.ok ? 'OK' : 'FAILED'],
              [
                'ROOM CLASHES',
                syncResult.roomClashes
                  ? `${syncResult.roomClashes.open} OPEN · +${syncResult.roomClashes.created} / -${syncResult.roomClashes.resolved}`
                  : '—',
              ],
            ].map(([label, value]) => (
              <div key={String(label)}>
                <div className="font-mono text-2xs uppercase text-grey-light">{label}</div>
                <div className={`font-mono text-sm ${String(value) === 'FAILED' ? 'text-danger' : 'text-white'}`}>
                  {value}
                </div>
              </div>
            ))}
          </div>
          {syncResult.warning && (
            <p className="border border-warning p-2 font-mono text-xs uppercase text-warning">
              {syncResult.warning}
            </p>
          )}
          {syncResult.duplicateSessions ? (
            <p className="border border-warning p-2 font-mono text-xs uppercase text-warning">
              {syncResult.duplicateSessions} DUPLICATE SESSION
              {syncResult.duplicateSessions === 1 ? '' : 'S'} DROPPED
            </p>
          ) : null}
          {syncResult.unmappedSpaces.length > 0 && (
            <div>
              <div className="font-mono text-xs uppercase text-grey-light">
                {syncResult.unmappedSpaces.length} SPACE{syncResult.unmappedSpaces.length === 1 ? '' : 'S'} NOT MAPPED
              </div>
              <p className="font-mono text-xs text-white">
                {syncResult.unmappedSpaces.map((s) => `${s.name} (#${s.id})`).join(' · ')}
              </p>
            </div>
          )}
          {syncResult.errors.length > 0 && (
            <div className="space-y-1">
              {syncResult.errors.map((err) => (
                <p key={err} className="font-mono text-xs text-danger">{err}</p>
              ))}
            </div>
          )}
        </Panel>
      )}

      <Panel className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-mono text-xs uppercase tracking-wider text-grey-light">ROOMS</h2>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => loadRooms(true)} loading={roomsBusy}>
              {spaces ? 'RELOAD IVVY SPACES' : 'LOAD IVVY SPACES'}
            </Button>
            {canEdit && (
              <Button size="sm" onClick={applyRooms} loading={roomsBusy}>
                APPLY ALL
              </Button>
            )}
          </div>
        </div>
        <p className="font-mono text-xs text-grey-light">
          EACH HHH ROOM MAPS TO ONE IVVY FUNCTION SPACE. ONLY SESSIONS AND BLOCKOUTS IN A MAPPED
          ROOM ARE IMPORTED — A SHARED ROOM APPEARS IN BOTH VENUES WITH ITS OWNER&apos;S MAPPING
          SHOWN READ-ONLY HERE. WITH NO MAPPING AT ALL THE FIRST SYNC IMPORTS EVERYTHING AND WARNS
          YOU TO MAP YOUR ROOMS.
        </p>
        {spaceError && <p className="font-mono text-xs text-warning">{spaceError}</p>}
        {roomsMessage && <p className="font-mono text-xs text-accent">{roomsMessage}</p>}
        {rooms.length === 0 ? (
          <p className="font-mono text-xs text-grey-light">NO ROOMS YET — ADD THEM IN SETTINGS → ROOMS.</p>
        ) : (
          <div className="divide-y divide-grey-mid border border-grey-mid">
            {rooms.map((room) => (
              <div key={room.id} className="flex flex-wrap items-center gap-2 p-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-white">
                  {room.name}
                  {(room.components?.length ?? 0) > 0 && (
                    <span className="ml-2 font-mono text-2xs uppercase text-accent">
                      {room.components!.length >= 2 ? 'COMBINED' : 'INCOMPLETE'}
                      {' · '}
                      {componentNamesLabel(room.components)}
                    </span>
                  )}
                  {room.shared && (
                    <>
                      <span className="ml-2 text-2xs uppercase text-info">SHARED</span>
                      <span className="ml-2 text-2xs uppercase text-info">
                        SHARED FROM {sharedOwnerLabel(room)}
                      </span>
                    </>
                  )}
                </span>
                {room.shared ? (
                  <span className="font-mono text-2xs uppercase text-grey-light">
                    {room.ivvySpaceId == null
                      ? `NOT MAPPED BY ${sharedOwnerLabel(room)}`
                      : `MAPPED TO SPACE #${room.ivvySpaceId}`}
                  </span>
                ) : spaces ? (
                  <select
                    value={room.ivvySpaceId == null ? '' : String(room.ivvySpaceId)}
                    disabled={!canEdit}
                    onChange={(e) => {
                      const value = e.target.value === '' ? null : Number(e.target.value)
                      setRooms((prev) =>
                        prev.map((r) => (r.id === room.id ? { ...r, ivvySpaceId: value } : r)),
                      )
                    }}
                    className="min-w-[14rem] border border-grey-mid bg-black px-2 py-1.5 font-mono text-xs text-white outline-none focus:border-white disabled:opacity-40"
                  >
                    <option value="">NOT MAPPED</option>
                    {spaces.map((space) => (
                      <option key={space.id} value={space.id}>
                        {space.name} (#{space.id})
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="font-mono text-2xs uppercase text-grey-light">
                    {room.ivvySpaceId == null ? 'NOT MAPPED' : `SPACE #${room.ivvySpaceId}`}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
        {spaces ? (
          <div className="space-y-2 border-t border-grey-mid pt-3">
            <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">
              IVVY SPACES NOT MAPPED
            </h3>
            {unmappedSpaces.length === 0 ? (
              <p className="font-mono text-xs text-grey-light">EVERY IVVY SPACE IS MAPPED TO A ROOM.</p>
            ) : (
              <div className="divide-y divide-grey-mid border border-grey-mid">
                {unmappedSpaces.map((space) => (
                  <div
                    key={space.id}
                    data-testid="ivvy-unmapped-space"
                    className="flex flex-wrap items-center gap-2 p-2"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-white">
                      {space.name} (#{space.id})
                    </span>
                    {canEdit && (
                      <div className="flex gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => openRoomForm(space)}
                          loading={creatingSpaceId === space.id}
                          data-testid={`create-room-${space.id}`}
                        >
                          CREATE ROOM
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => openCombination(space)}
                          data-testid={`create-combination-${space.id}`}
                        >
                          CREATE COMBINATION
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <p className="font-mono text-2xs uppercase text-grey-light">
            PRESS LOAD IVVY SPACES TO SEE WHICH SPACES HAVE NO ROOM.
          </p>
        )}
      </Panel>

      {newRoomSpace && (
        <Modal
          isOpen
          onClose={() => {
            if (!newRoomBusy) setNewRoomSpace(null)
          }}
          title={`NEW ROOM — SPACE #${newRoomSpace.id}`}
          size="md"
        >
          <div className="space-y-3">
            <p className="font-mono text-2xs uppercase text-grey-light">
              SPACE #{newRoomSpace.id}
            </p>
            <Input
              label="Room name"
              value={newRoomName}
              onChange={(e) => setNewRoomName(e.target.value.toUpperCase())}
              placeholder="FUNCTION ROOM"
            />
            <div className="grid grid-cols-2 gap-3">
              <Input
                label="Pax max"
                type="number"
                min="0"
                step="1"
                value={newRoomCapacity}
                onChange={(e) => setNewRoomCapacity(e.target.value)}
                placeholder="OPTIONAL"
              />
              <div>
                <label className="label" htmlFor="ivvy-room-colour">Colour</label>
                <input
                  id="ivvy-room-colour"
                  type="color"
                  value={newRoomColour || '#0E7490'}
                  onChange={(e) => setNewRoomColour(e.target.value)}
                  className="w-full h-9 bg-black border border-grey-mid"
                />
              </div>
            </div>
            <Select
              label="Table plan"
              value={newRoomFloorPlanId}
              onChange={(e) => setNewRoomFloorPlanId(e.target.value)}
              options={[
                { value: '', label: 'NO FLOOR PLAN' },
                ...newRoomFloorPlans.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
            <Input
              label="Setup notes"
              value={newRoomNotes}
              onChange={(e) => setNewRoomNotes(e.target.value)}
              placeholder="HOW THE ROOM IS SET UP"
            />
            {newRoomError && <p className="font-mono text-xs text-danger">{newRoomError}</p>}
            <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
              <Button size="sm" onClick={() => void createRoom()} loading={newRoomBusy}>
                SAVE ROOM
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setNewRoomSpace(null)}
                disabled={newRoomBusy}
              >
                CANCEL
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {combiningSpace && (
        <Modal
          isOpen
          onClose={() => setCombiningSpace(null)}
          title={`NEW COMBINATION — SPACE #${combiningSpace.id}`}
          size="md"
        >
          <div className="space-y-3">
            <p className="font-mono text-2xs uppercase text-grey-light">
              THIS IVVY SPACE COVERS SEVERAL ROOMS. NAME THE COMBINED ROOM, TICK ITS COMPONENTS AND
              SAVE — THE SPACE IS MAPPED IN THE SAME STEP. IMPORTED SESSIONS LAND ON THE COMBINED ROOM ONLY.
            </p>
            <Input
              label="Combined room name"
              value={combineName}
              onChange={(e) => setCombineName(e.target.value.toUpperCase())}
              placeholder="RESTAURANT"
            />
            <AreaComponentPicker
              rooms={rooms.map((room) => ({
                id: room.id,
                name: room.name,
                shared: room.shared,
                components: room.components,
              }))}
              selected={combineComponentIds}
              onChange={setCombineComponentIds}
              notes="TICK THE ROOMS THIS IVVY SPACE COVERS. THEY STAY INDIVIDUALLY BOOKABLE AND RECEIVE NO IMPORTED EVENTS OF THEIR OWN."
            />
            {combineError && <p className="font-mono text-xs text-danger">{combineError}</p>}
            <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
              <Button size="sm" onClick={() => void createCombination()} loading={combineBusy}>
                SAVE COMBINATION
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setCombiningSpace(null)} disabled={combineBusy}>
                CANCEL
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
