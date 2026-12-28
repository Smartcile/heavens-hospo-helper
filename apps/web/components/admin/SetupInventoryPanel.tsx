'use client'

import type { SetupItemTotal } from '@hospo-ops/types'

interface SetupInventoryPanelProps {
  activeSetupId: string | null
  /** Derived live totals for the active layout; null when no setup is active. */
  totals: SetupItemTotal[] | null
}

/**
 * Live per-layout inventory totals (#634). Replaces the manual click-to-check
 * shortage list: every required line shows required / available and shortages
 * are highlighted (shortages are still surfaced, just always up to date).
 */
export function SetupInventoryPanel({ activeSetupId, totals }: SetupInventoryPanelProps) {
  if (!activeSetupId) {
    return (
      <div className="border border-grey-mid p-3 space-y-3">
        <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
          INVENTORY TOTALS
        </h3>
        <p className="font-mono text-xs text-grey-light uppercase">
          SELECT A SETUP TO SEE INVENTORY TOTALS
        </p>
      </div>
    )
  }

  const lines = totals ?? []
  const shortCount = lines.filter((t) => t.shortage > 0).length

  return (
    <div className="border border-grey-mid p-3 space-y-3" data-testid="setup-inventory-panel">
      <div className="flex items-center justify-between">
        <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
          INVENTORY TOTALS
        </h3>
        {lines.length > 0 && (
          <span className={`font-mono text-xs uppercase ${shortCount > 0 ? 'text-danger' : 'text-success'}`}>
            {shortCount > 0 ? `${shortCount} SHORT` : 'OK'}
          </span>
        )}
      </div>

      {lines.length === 0 ? (
        <p className="font-mono text-xs text-grey-light uppercase">
          NO ATTACHED ITEMS ON THIS LAYOUT
        </p>
      ) : (
        <>
          {shortCount === 0 && (
            <p className="font-mono text-xs text-success uppercase">ALL ITEMS SUFFICIENT</p>
          )}
          <div className="space-y-1.5">
            {lines.map((t) => {
              const short = t.shortage > 0
              return (
                <div
                  key={t.itemId}
                  className="font-mono text-xs"
                  data-testid={`setup-total-${t.itemId}`}
                  data-shortage={short ? 'true' : 'false'}
                >
                  <div className={`uppercase ${short ? 'text-danger' : 'text-grey-light'}`}>
                    {t.itemName}{short ? ` — ${t.shortage} SHORT` : ''}
                  </div>
                  <div className="text-grey-light">
                    {t.required}{t.unit ? ` ${t.unit}` : ''} REQUIRED / {t.available}{t.unit ? ` ${t.unit}` : ''} AVAILABLE
                  </div>
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
