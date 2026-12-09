'use client'

// Component-room checklist shared by the room editor (#304) and the iVvy
// CREATE COMBINATION shortcut. Controlled: the parent owns the selected ids.
// Self and rooms that are already a combination are never offered (one level
// only); a shared room is marked so a combination never crosses venues by
// accident.

import { componentPickerRooms } from '@/lib/area-combinations'

export interface ComponentPickerRoom {
  id: string
  name: string
  isActive?: boolean
  /** Room shared into the active venue from another venue (#189). */
  shared?: boolean
  components?: Array<{ id: string }>
}

export function AreaComponentPicker({
  rooms,
  selected,
  onChange,
  selfId,
  title = 'COMBINE WITH ROOMS',
  notes,
  selectedLabels,
}: {
  rooms: ComponentPickerRoom[]
  selected: string[]
  onChange: (ids: string[]) => void
  selfId?: string | null
  title?: string
  notes?: string
  /** Names for selected ids that are no longer offered as candidates. */
  selectedLabels?: Record<string, string>
}) {
  const candidates = componentPickerRooms(rooms, selfId)
  // A selected id the picker cannot offer (e.g. a shared room that stopped
  // being visible) would otherwise be impossible to remove, making every save
  // 422 in the API. Show it as an explicitly removable row instead.
  const offered = new Set(candidates.map((room) => room.id))
  const unavailable = selected.filter((id) => !offered.has(id))

  function toggle(id: string, on: boolean) {
    onChange(on ? [...new Set([...selected, id])] : selected.filter((x) => x !== id))
  }

  return (
    <div className="border border-grey-mid p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">{title}</h3>
        <span className="font-mono text-2xs uppercase text-grey-light">{selected.length} SELECTED</span>
      </div>
      <p className="font-mono text-2xs uppercase text-grey-light">
        {notes ??
          'A COMBINATION MAPS ONE IVVY SPACE TO SEVERAL ROOMS. ITS COMPONENTS STAY INDIVIDUALLY BOOKABLE, AND A ROOM CAN BE PART OF MORE THAN ONE COMBINATION.'}
      </p>
      {candidates.length === 0 && unavailable.length === 0 ? (
        <p className="font-mono text-2xs uppercase text-grey-light">
          NO OTHER ROOMS AVAILABLE — ADD PLAIN ROOMS FIRST.
        </p>
      ) : (
        candidates.map((room) => (
          <label
            key={room.id}
            className="flex items-center gap-2 font-mono text-xs uppercase text-white"
          >
            <input
              type="checkbox"
              aria-label={`Combine with ${room.name}`}
              checked={selected.includes(room.id)}
              disabled={room.isActive === false && !selected.includes(room.id)}
              onChange={(e) => toggle(room.id, e.target.checked)}
              className="accent-white"
            />
            {room.name}
            {room.shared && <span className="font-mono text-2xs uppercase text-accent">SHARED</span>}
            {room.isActive === false && (
              <span className="font-mono text-2xs uppercase text-warning">INACTIVE</span>
            )}
          </label>
        ))
      )}
      {unavailable.map((id) => (
        <label
          key={id}
          className="flex items-center gap-2 font-mono text-xs uppercase text-warning"
        >
          <input
            type="checkbox"
            aria-label={`Remove ${selectedLabels?.[id] ?? 'unavailable room'}`}
            checked
            onChange={() => onChange(selected.filter((x) => x !== id))}
            className="accent-white"
          />
          {selectedLabels?.[id] ?? 'UNAVAILABLE ROOM'}
          <span className="font-mono text-2xs uppercase text-warning">UNAVAILABLE</span>
        </label>
      ))}
      {selected.length > 0 && selected.length < 2 && (
        <p className="font-mono text-2xs uppercase text-warning">NEEDS 2+ ROOMS</p>
      )}
    </div>
  )
}
