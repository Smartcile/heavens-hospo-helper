'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { packHintFromDescription } from '@/lib/invoice-prefill'
import {
  describeInvoiceLineMatch,
  formatProductOption,
  searchInvoiceProducts,
  type InvoiceProductItem,
  type LineMatchBadge,
} from '@/lib/invoice-product-search'

/**
 * Per-line invoice match control (#717 slice 1): shows the invoice line
 * context (SKU, pack size), the server match-reason badge, a searchable
 * product picker showing `CATEGORY > ITEM · UNIT · STORAGE`, and a CREATE
 * PRODUCT action. Selecting an item links the line as before.
 */
export function InvoiceLineMatchPicker({
  lineNumber,
  line,
  items,
  value,
  badge,
  onChange,
  onCreateProduct,
}: {
  lineNumber: number
  line: { description: string; supplierSku?: string | null }
  items: InvoiceProductItem[]
  value: string
  badge?: LineMatchBadge
  onChange: (itemId: string) => void
  onCreateProduct: () => void
}) {
  const [search, setSearch] = useState('')

  const selected = value ? items.find((item) => item.id === value) : undefined
  const resolvedBadge =
    badge ?? describeInvoiceLineMatch({ inventoryItemId: value })
  const packHint = packHintFromDescription(line.description)
  const filtered = search.trim() ? searchInvoiceProducts(search, items, 50) : items
  const visible =
    selected && !filtered.some((item) => item.id === selected.id)
      ? [selected, ...filtered]
      : filtered
  const options = visible.map((item) => ({
    value: item.id,
    label: formatProductOption(item),
  }))

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5 font-mono text-2xs uppercase">
        <span
          className={
            resolvedBadge.tone === 'success'
              ? 'text-success font-bold'
              : 'text-warning font-bold'
          }
        >
          {resolvedBadge.label}
        </span>
        {line.supplierSku && (
          <span className="text-grey-light">SKU {line.supplierSku}</span>
        )}
        {packHint && <span className="text-grey-light">PACK {packHint}</span>}
      </div>

      {selected && (
        <p className="font-mono text-2xs uppercase text-white">
          {formatProductOption(selected)}
        </p>
      )}

      <Input
        aria-label={`SEARCH PRODUCTS FOR LINE ${lineNumber}`}
        placeholder="SEARCH PRODUCTS"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="w-full"
      />

      <Select
        aria-label={`ITEM FOR LINE ${lineNumber}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        options={options}
        placeholder="UNMATCHED / NEW"
      />

      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-label={`CREATE PRODUCT FOR LINE ${lineNumber}`}
        onClick={onCreateProduct}
        className="px-2 py-1 text-2xs"
      >
        CREATE PRODUCT
      </Button>
    </div>
  )
}
