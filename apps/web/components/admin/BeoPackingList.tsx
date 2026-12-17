'use client'

// Read-only equipment / packing list for a BEO event (#463). Rows are derived
// live from the ordered dishes' equipment links (lib/event-equipment.ts) — these
// are advisory packing counts, NEVER stock movements or deductions.

import { formatEquipmentQty, type EventEquipmentRow } from '@/lib/event-equipment'

export function BeoPackingList({ rows }: { rows: EventEquipmentRow[] }) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return (
      <div className="space-y-1" data-testid="beo-packing-list">
        <p className="font-mono text-xs uppercase text-grey-light">
          NO EQUIPMENT OR CONSUMABLES TO PACK — ADD EQUIPMENT TO AN ORDERED DISH IN PRODUCT INFO.
        </p>
        <p className="font-mono text-2xs uppercase text-grey-light">
          PACKING QUANTITIES ARE ADVISORY — NOT A STOCK DEDUCTION.
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-2" data-testid="beo-packing-list">
      <ul className="divide-y divide-grey-mid border border-grey-mid">
        {rows.map((row) => (
          <li key={row.inventoryItemId} className="px-2 py-1.5 space-y-0.5">
            <div className="flex items-center gap-2 font-mono text-xs uppercase text-white">
              <span className="truncate">{row.name}</span>
              <span className="ml-auto shrink-0 text-grey-light">
                × {formatEquipmentQty(row.totalQty)}
              </span>
            </div>
            {row.sources.length > 0 && (
              <p className="font-mono text-2xs uppercase text-grey-light">
                {row.sources
                  .map(
                    (source) =>
                      `${source.menuItemName} × ${formatEquipmentQty(source.qty)}${
                        source.note ? ` — ${source.note}` : ''
                      }`,
                  )
                  .join(' · ')}
              </p>
            )}
          </li>
        ))}
      </ul>
      <p className="font-mono text-2xs uppercase text-grey-light">
        PACKING QUANTITIES ARE ADVISORY — NOT A STOCK DEDUCTION.
      </p>
    </div>
  )
}
