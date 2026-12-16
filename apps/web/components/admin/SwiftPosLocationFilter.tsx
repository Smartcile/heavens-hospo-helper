'use client'

// Shared dashboard SwiftPOS location filter (#443). Rendered once above the
// widget grid — every SwiftPOS-backed dashboard widget follows the same
// selection (sales, sales vs budget, covers, live staff, live dockets).
// Options come from the venue's configured SwiftPOS locations; empty selection
// means ALL locations. Selection is persisted by DashboardClient in
// `Staff.dashboardLayout.settings.swiftposLocations.locations`.

import { toggleLocationFilter } from '@/lib/swiftpos-sales-summary'

export interface SwiftPosLocationOption {
  id: string
  name: string
}

export function SwiftPosLocationFilter({
  options,
  selected,
  onChange,
}: {
  options: readonly SwiftPosLocationOption[]
  selected: readonly string[]
  onChange: (locations: string[]) => void
}) {
  const normalized = selected.map((id) => String(id).trim()).filter(Boolean)
  const selectedSet = new Set(normalized)
  const optionIds = new Set(options.map((option) => option.id))
  const chipOptions = [
    ...options,
    ...Array.from(selectedSet)
      .filter((id) => !optionIds.has(id))
      .map((id) => ({ id, name: '' })),
  ]
  if (chipOptions.length === 0 && selectedSet.size === 0) return null

  return (
    <div className="border border-grey-mid p-3 space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-mono text-xs uppercase tracking-wider text-grey-light">
          SWIFT POS LOCATIONS
        </h2>
        <span className="font-mono text-2xs uppercase text-grey-light">
          {selectedSet.size === 0
            ? 'ALL LOCATIONS'
            : `${selectedSet.size} SELECTED — APPLIES TO EVERY SWIFT POS WIDGET`}
        </span>
      </div>
      <div className="flex flex-wrap gap-1">
        <button
          type="button"
          aria-pressed={selectedSet.size === 0}
          onClick={() => onChange([])}
          className={`font-mono text-2xs uppercase border px-2 py-0.5 transition-colors ${
            selectedSet.size === 0
              ? 'border-white text-white'
              : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
          }`}
        >
          ALL
        </button>
        {chipOptions.map((option) => {
          const active = selectedSet.has(option.id)
          return (
            <button
              key={option.id}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(toggleLocationFilter(normalized, option.id))}
              className={`font-mono text-2xs uppercase border px-2 py-0.5 transition-colors ${
                active
                  ? 'border-white text-white'
                  : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
              }`}
            >
              {option.name || `LOCATION ${option.id}`}
            </button>
          )
        })}
      </div>
    </div>
  )
}
