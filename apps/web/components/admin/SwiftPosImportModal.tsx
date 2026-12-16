'use client'

// Import SwiftPOS products as local recipes or stock items (each also creates
// a local MenuItem carrying the SwiftPOS code). Previews every selected row
// through the shared pure planner, blocks APPLY on any conflict, requires an
// inventory category for stock rows, and never writes until the user confirms.
// See MENUS.md §8.

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { SearchSelect } from '@/components/ui/SearchSelect'
import { Select } from '@/components/ui/Select'
import { pushToast } from '@/components/ui/Toast'
import { MAX_BULK_LINKS, codeKey } from '@/lib/swiftpos-link-planner'
import {
  planProductImports,
  suggestInventoryCategoryId,
  suggestLocalName,
  type ProductImportCategoryRef,
  type ProductImportConflictRow,
  type ProductImportNamedRef,
  type ProductImportRowInput,
  type ProductImportTarget,
  type PlannedProductImportRow,
} from '@/lib/swiftpos-import-planner'
import type { MenuItemRef, ProductLinkRow } from '@/lib/swiftpos-products'
import type {
  SwiftPosCreatePantryRef,
  SwiftPosCreateUomRef,
} from '@/lib/swiftpos-create'

export interface SwiftPosImportRecipeRef extends ProductImportNamedRef {
  yieldUnit?: { kind: string | null } | null
}

export interface SwiftPosImportInventoryRef extends ProductImportNamedRef {
  unit?: string | null
  densityGramsPerMl?: number | null
  weightPerUnitGrams?: number | null
  allergyInfo?: string | null
}

export interface SwiftPosImportContext {
  canCreateRecipe: boolean
  canCreateStock: boolean
  /** Whether the session has `ops.menus.create` (CREATE PRODUCT gate). */
  canCreateProduct?: boolean
  recipes: SwiftPosImportRecipeRef[]
  inventoryItems: SwiftPosImportInventoryRef[]
  categories: ProductImportCategoryRef[]
  /** Recipe-create modal references (additive, #420). */
  uoms?: SwiftPosCreateUomRef[]
  ingredientReferences?: SwiftPosCreatePantryRef[]
}

interface SwiftPosImportModalProps {
  isOpen: boolean
  onClose: () => void
  venueId: string
  rows: ProductLinkRow[]
  menuItems: MenuItemRef[]
  importContext: SwiftPosImportContext
  onApplied?: () => void | Promise<void>
}

export function SwiftPosImportModal({
  isOpen,
  onClose,
  venueId,
  rows,
  menuItems,
  importContext,
  onApplied,
}: SwiftPosImportModalProps) {
  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const [targets, setTargets] = useState<Record<string, ProductImportTarget>>({})
  const [showDiscontinued, setShowDiscontinued] = useState(false)
  const [categoryId, setCategoryId] = useState('')
  const [categoryTouched, setCategoryTouched] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [serverConflicts, setServerConflicts] = useState<ProductImportConflictRow[]>([])

  useEffect(() => {
    if (!isOpen) return
    setSelected({})
    setTargets({})
    setShowDiscontinued(false)
    setCategoryId('')
    setCategoryTouched(false)
    setSubmitting(false)
    setError('')
    setServerConflicts([])
  }, [isOpen, venueId])

  function clearServerFeedback() {
    if (serverConflicts.length > 0) setServerConflicts([])
    if (error) setError('')
  }

  function targetOptions(): { value: string; label: string }[] {
    const options: { value: string; label: string }[] = []
    if (importContext.canCreateRecipe) options.push({ value: 'RECIPE', label: 'CREATE RECIPE' })
    if (importContext.canCreateStock) options.push({ value: 'STOCK', label: 'CREATE STOCK ITEM' })
    return options
  }

  function targetAllowed(target: ProductImportTarget): boolean {
    return target === 'RECIPE' ? importContext.canCreateRecipe : importContext.canCreateStock
  }

  function targetFor(row: ProductLinkRow): ProductImportTarget {
    const chosen = targets[codeKey(row.inventoryCode)]
    if (chosen && targetAllowed(chosen)) return chosen
    if (importContext.canCreateRecipe) return 'RECIPE'
    if (importContext.canCreateStock) return 'STOCK'
    return 'RECIPE'
  }

  const unlinkedRows = rows.filter((row) => row.linked.length === 0)
  const discontinuedCount = unlinkedRows.filter((row) => row.discontinued).length
  const visibleRows = showDiscontinued
    ? unlinkedRows
    : unlinkedRows.filter((row) => !row.discontinued)

  const selectedRows = visibleRows.filter((row) => selected[codeKey(row.inventoryCode)] === true)
  const categories = importContext.categories.filter((c) => c.isActive !== false)
  const stockRows = selectedRows.filter((row) => targetFor(row) === 'STOCK')
  const needsCategory = stockRows.length > 0
  const suggestedCategory = suggestInventoryCategoryId(stockRows, categories)

  useEffect(() => {
    if (!needsCategory) return
    if (!categoryTouched) setCategoryId(suggestedCategory ?? '')
  }, [needsCategory, suggestedCategory, categoryTouched])

  const planInputs: ProductImportRowInput[] = selectedRows.map((row) => {
    const target = targetFor(row)
    return {
      inventoryCode: row.inventoryCode,
      description: row.description,
      price: row.price,
      category: row.category,
      masterGroupName: row.masterGroupName,
      printGroupName: row.printGroupName,
      active: row.active,
      discontinued: row.discontinued,
      target,
      categoryId: target === 'STOCK' ? categoryId || null : null,
    }
  })

  const plan = planProductImports(planInputs, {
    menuItems,
    recipes: importContext.recipes,
    inventoryItems: importContext.inventoryItems,
    categories: importContext.categories,
  })
  const planByKey = new Map<string, PlannedProductImportRow>()
  for (const planRow of plan.rows) {
    planByKey.set(codeKey(planRow.inventoryCode), planRow)
  }
  const serverConflictByKey = new Map<string, string[]>()
  for (const conflict of serverConflicts) {
    const key = codeKey(conflict.inventoryCode)
    const list = serverConflictByKey.get(key) ?? []
    list.push(conflict.message)
    serverConflictByKey.set(key, list)
  }

  const targetsAvailable = importContext.canCreateRecipe || importContext.canCreateStock
  const categoryOk = !needsCategory || Boolean(categoryId)
  const overCap = planInputs.length > MAX_BULK_LINKS
  const hasServerConflict = serverConflicts.length > 0
  const canApply =
    plan.canApply &&
    categoryOk &&
    targetsAvailable &&
    !overCap &&
    !submitting &&
    !hasServerConflict

  function toggleRow(row: ProductLinkRow, checked: boolean) {
    setSelected((prev) => ({ ...prev, [codeKey(row.inventoryCode)]: checked }))
    clearServerFeedback()
  }

  function setRowTarget(row: ProductLinkRow, target: ProductImportTarget) {
    setTargets((prev) => ({ ...prev, [codeKey(row.inventoryCode)]: target }))
    clearServerFeedback()
  }

  function applyBatchTarget(target: ProductImportTarget) {
    if (!targetAllowed(target)) return
    setTargets((prev) => {
      const next = { ...prev }
      for (const row of visibleRows) next[codeKey(row.inventoryCode)] = target
      return next
    })
    clearServerFeedback()
  }

  async function apply() {
    if (!canApply) return
    setSubmitting(true)
    setError('')
    setServerConflicts([])
    try {
      const res = await fetch('/api/admin/swiftpos/menu-links/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId, rows: planInputs }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (Array.isArray(body.conflicts)) {
          setServerConflicts(body.conflicts as ProductImportConflictRow[])
        }
        setError(String(body.error ?? 'IMPORT FAILED'))
        return
      }
      const created = body.created as
        | { recipes?: number; inventoryItems?: number; menuItems?: number }
        | undefined
      const parts: string[] = []
      if (created?.recipes) parts.push(`${created.recipes} RECIPES`)
      if (created?.inventoryItems) parts.push(`${created.inventoryItems} STOCK ITEMS`)
      if (created?.menuItems) parts.push(`${created.menuItems} MENU ITEMS`)
      pushToast(`IMPORT APPLIED${parts.length ? ` — ${parts.join(' · ')}` : ''}`, 'success')
      await onApplied?.()
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="IMPORT SWIFTPOS PRODUCTS" size="xl">
      <div className="space-y-3">
        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          TICK UNLINKED SWIFTPOS PRODUCTS AND PICK RECIPE OR STOCK ITEM PER ROW. EACH IMPORT
          CREATES THE CHOSEN RECORD PLUS A LOCAL PRODUCT CARRYING THE SWIFTPOS CODE. NOTHING IS
          WRITTEN UNTIL APPLY.
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={showDiscontinued ? 'primary' : 'ghost'}
            aria-pressed={showDiscontinued}
            onClick={() => {
              setShowDiscontinued((value) => !value)
              clearServerFeedback()
            }}
          >
            SHOW DISCONTINUED
          </Button>
          {discontinuedCount > 0 && (
            <span className="font-mono text-2xs uppercase text-grey-light">
              {discontinuedCount} DISCONTINUED HIDDEN BY DEFAULT
            </span>
          )}
          {importContext.canCreateRecipe && importContext.canCreateStock && (
            <>
              <Button size="sm" variant="ghost" onClick={() => applyBatchTarget('RECIPE')}>
                ALL RECIPES
              </Button>
              <Button size="sm" variant="ghost" onClick={() => applyBatchTarget('STOCK')}>
                ALL STOCK ITEMS
              </Button>
            </>
          )}
        </div>

        {needsCategory && (
          <div className="border border-grey-mid p-3 space-y-2">
            <SearchSelect
              aria-label="INVENTORY CATEGORY FOR STOCK ITEMS"
              label="INVENTORY CATEGORY FOR STOCK ITEMS"
              value={categoryId}
              onChange={(v) => {
                setCategoryId(v)
                setCategoryTouched(true)
                clearServerFeedback()
              }}
              options={categories.map((category) => ({ value: category.id, label: category.name }))}
              placeholder="CHOOSE INVENTORY CATEGORY"
              className="max-w-sm"
            />
            <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
              REQUIRED FOR STOCK ITEMS. NO SERVE IS CREATED — ADD ONE FROM THE PRODUCT LATER.
            </p>
          </div>
        )}

        {visibleRows.length === 0 ? (
          <p className="font-mono text-xs uppercase text-grey-light border border-grey-mid p-3">
            {unlinkedRows.length === 0
              ? 'NO UNLINKED SWIFTPOS PRODUCTS.'
              : 'NO PRODUCTS TO SHOW — TURN ON SHOW DISCONTINUED TO SEE DISCONTINUED PRODUCTS.'}
          </p>
        ) : (
          <div className="border border-grey-mid divide-y divide-grey-mid max-h-[50vh] overflow-y-auto">
            {visibleRows.map((row) => {
              const key = codeKey(row.inventoryCode)
              const isSelected = selected[key] === true
              const target = targetFor(row)
              const planRow = planByKey.get(key)
              const serverMessages = serverConflictByKey.get(key) ?? []
              const messages =
                isSelected && planRow
                  ? [
                      ...new Set([
                        ...planRow.conflicts.map((c) => c.message),
                        ...serverMessages,
                      ]),
                    ]
                  : serverMessages
              return (
                <div key={row.inventoryCode} className="p-3 flex flex-wrap items-start gap-3">
                  <input
                    type="checkbox"
                    aria-label={`SELECT ${row.inventoryCode}`}
                    checked={isSelected}
                    onChange={(e) => toggleRow(row, e.target.checked)}
                    className="mt-0.5 accent-white"
                  />
                  <div className="min-w-[12rem] flex-1">
                    <div className="font-mono text-xs text-white flex flex-wrap items-center gap-2">
                      <span>{row.inventoryCode}</span>
                      {row.discontinued && (
                        <span className="font-mono text-2xs uppercase text-danger">DISCONTINUED</span>
                      )}
                      {row.active === false && (
                        <span className="font-mono text-2xs uppercase text-warning">INACTIVE</span>
                      )}
                    </div>
                    <div className="font-mono text-2xs uppercase text-grey-light">
                      {row.description || '—'} · {row.category || 'UNCATEGORISED'}
                    </div>
                  </div>

                  <div className="min-w-[14rem]">
                    <Select
                      aria-label={`TARGET FOR ${row.inventoryCode}`}
                      value={target}
                      onChange={(e) => setRowTarget(row, e.target.value as ProductImportTarget)}
                      options={targetOptions()}
                      disabled={!targetsAvailable}
                      className="w-full"
                    />
                  </div>

                  {isSelected && planRow && (
                    <div className="min-w-[16rem] flex-[2] space-y-1">
                      <div className="font-mono text-xs text-white">
                        {suggestLocalName(row)}
                        <span className="ml-2 font-mono text-2xs uppercase text-grey-light">
                          LOCAL NAME
                        </span>
                      </div>
                      {planRow.status === 'READY' && messages.length === 0 ? (
                        <p className="font-mono text-2xs uppercase text-success">READY</p>
                      ) : (
                        messages.map((message) => (
                          <p key={message} className="font-mono text-2xs uppercase text-danger">
                            {message}
                          </p>
                        ))
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        <div className="border border-grey-mid p-2 flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-2xs uppercase text-grey-light">
            {plan.counts.ready} READY · {plan.counts.conflict} CONFLICT
          </span>
          {overCap && (
            <span className="font-mono text-2xs uppercase text-danger">
              MAX {MAX_BULK_LINKS} PRODUCTS PER BATCH — REMOVE{' '}
              {planInputs.length - MAX_BULK_LINKS}
            </span>
          )}
        </div>

        {error && (
          <div className="border border-danger p-2 space-y-1">
            <p className="font-mono text-xs uppercase text-danger">{error}</p>
            {serverConflicts.map((conflict, index) => (
              <p
                key={`${index}-${conflict.inventoryCode}-${conflict.code}`}
                className="font-mono text-2xs uppercase text-danger"
              >
                {conflict.inventoryCode} — {conflict.message}
              </p>
            ))}
          </div>
        )}

        <div className="border-t border-grey-mid pt-3 flex items-center justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>
            CLOSE
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!canApply}
            loading={submitting}
            onClick={apply}
          >
            APPLY
          </Button>
        </div>
      </div>
    </Modal>
  )
}
