'use client'

// Focused create-recipe dialog launched from a SwiftPOS menu-links row.
// Creates the Recipe (with its ingredient lines) plus the linked MenuItem
// carrying the SwiftPOS code in one atomic route call. One shared name is used
// for both records. See MENUS.md §8.

import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { SearchSelect } from '@/components/ui/SearchSelect'
import { Textarea } from '@/components/ui/Textarea'
import { pushToast } from '@/components/ui/Toast'
import type { SwiftPosImportContext } from '@/components/admin/SwiftPosImportModal'
import { prefillRecipeFromSwiftPosRow, validateRecipeCreate } from '@/lib/swiftpos-create'
import type { SwiftPosCreateUomRef } from '@/lib/swiftpos-create'
import type { MenuItemRef, ProductLinkRow } from '@/lib/swiftpos-products'
import { resolveItemKind, uomsForItem } from '@/lib/unit-convert'
import { useDirty } from '@/lib/use-dirty'

const EMPTY_UOMS: SwiftPosCreateUomRef[] = []
const EMPTY_PANTRY: NonNullable<SwiftPosImportContext['ingredientReferences']> = []
const EMPTY_RECIPES: SwiftPosImportContext['recipes'] = []
const EMPTY_ITEMS: SwiftPosImportContext['inventoryItems'] = []

interface SwiftPosCreateRecipeModalProps {
  isOpen: boolean
  onClose: () => void
  venueId: string
  row: ProductLinkRow | null
  menuItems: MenuItemRef[]
  importContext: SwiftPosImportContext
  onApplied?: () => void | Promise<void>
}

interface RecipeLineRow {
  clientId: string
  label: string
  qty: number
  uomId: string
  inventoryItemId: string | null
  childRecipeId: string | null
  ingredientReferenceId: string | null
}

interface ParsedTarget {
  kind: 'inventory' | 'recipe' | 'pantry'
  id: string
}

function parseTarget(key: string): ParsedTarget | null {
  const sep = key.indexOf(':')
  if (sep <= 0) return null
  const kind = key.slice(0, sep)
  const id = key.slice(sep + 1).trim()
  if (!id) return null
  if (kind !== 'inventory' && kind !== 'recipe' && kind !== 'pantry') return null
  return { kind, id }
}

export function SwiftPosCreateRecipeModal({
  isOpen,
  onClose,
  venueId,
  row,
  menuItems,
  importContext,
  onApplied,
}: SwiftPosCreateRecipeModalProps) {
  const rowCode = row?.inventoryCode ?? ''
  const rowDescription = row?.description ?? ''
  const rowPrice = row?.price ?? 0

  const inventoryItems = importContext.inventoryItems ?? EMPTY_ITEMS
  const recipes = importContext.recipes ?? EMPTY_RECIPES
  const pantryRefs = importContext.ingredientReferences ?? EMPTY_PANTRY
  const uoms = importContext.uoms ?? EMPTY_UOMS

  const defaultYieldUnitId = useMemo(() => {
    const each = uoms.find((u) => u.name.toUpperCase() === 'EACH')
    return each?.id ?? uoms[0]?.id ?? ''
  }, [uoms])

  const [name, setName] = useState('')
  const [price, setPrice] = useState('0')
  const [yieldQty, setYieldQty] = useState('1')
  const [yieldUnitId, setYieldUnitId] = useState('')
  const [prepTime, setPrepTime] = useState('')
  const [instructions, setInstructions] = useState('')
  const [shortDescription, setShortDescription] = useState('')
  const [lines, setLines] = useState<RecipeLineRow[]>([])
  const [newTargetKey, setNewTargetKey] = useState('')
  const [newQty, setNewQty] = useState('1')
  const [newUomId, setNewUomId] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    if (!isOpen || !rowCode) {
      setReady(false)
      return
    }
    const prefill = prefillRecipeFromSwiftPosRow({
      inventoryCode: rowCode,
      description: rowDescription,
      price: rowPrice,
    })
    setName(prefill.name)
    setPrice(String(prefill.price))
    setYieldQty(String(prefill.yieldQty))
    setYieldUnitId(defaultYieldUnitId)
    setPrepTime(prefill.prepTime != null ? String(prefill.prepTime) : '')
    setInstructions(prefill.instructions)
    setShortDescription(prefill.shortDescription)
    setLines([])
    setNewTargetKey('')
    setNewQty('1')
    setNewUomId('')
    setSaving(false)
    setError('')
    setConflict(false)
    setReady(true)
  }, [isOpen, rowCode, rowDescription, rowPrice, defaultYieldUnitId, venueId])

  const { dirty, markClean } = useDirty(
    { name, price, yieldQty, yieldUnitId, prepTime, instructions, shortDescription, lines },
    { enabled: isOpen && ready },
  )

  const targetGroups = useMemo(
    () =>
      [
        {
          label: 'STOCK',
          options: inventoryItems.map((item) => ({
            value: `inventory:${item.id}`,
            label: item.name,
          })),
        },
        {
          label: 'RECIPE',
          options: recipes.map((recipe) => ({
            value: `recipe:${recipe.id}`,
            label: recipe.name,
          })),
        },
        {
          label: 'PANTRY',
          options: pantryRefs.map((ref) => ({
            value: `pantry:${ref.id}`,
            label: ref.name,
          })),
        },
      ].filter((group) => group.options.length > 0),
    [inventoryItems, recipes, pantryRefs],
  )
  const targetCount = inventoryItems.length + recipes.length + pantryRefs.length

  function uomOptionsForTarget(): { value: string; label: string }[] {
    const target = parseTarget(newTargetKey)
    let allowed = uoms
    if (target?.kind === 'inventory') {
      const inv = inventoryItems.find((i) => i.id === target.id)
      if (inv) {
        allowed = uomsForItem(uoms, {
          kind: resolveItemKind(inv.unit ?? null, uoms),
          densityGramsPerMl: inv.densityGramsPerMl ?? null,
          weightPerUnitGrams: inv.weightPerUnitGrams ?? null,
        })
      }
    } else if (target?.kind === 'recipe') {
      const rec = recipes.find((r) => r.id === target.id)
      if (rec?.yieldUnit?.kind) {
        allowed = uomsForItem(uoms, { kind: rec.yieldUnit.kind })
      }
    }
    return allowed.map((u) => ({ value: u.id, label: u.name }))
  }

  function selectNewTarget(key: string) {
    setNewTargetKey(key)
    const target = parseTarget(key)
    if (target?.kind === 'inventory') {
      const inv = inventoryItems.find((i) => i.id === target.id)
      if (inv?.unit) {
        const unit = inv.unit.toUpperCase().trim()
        let match = uoms.find((u) => u.name.toUpperCase() === unit)
        if (!match) match = uoms.find((u) => (u.baseUnit ?? '').toUpperCase() === unit)
        if (match) setNewUomId(match.id)
      }
    } else {
      setNewUomId('')
    }
  }

  function addLine() {
    const target = parseTarget(newTargetKey)
    const qty = Number(newQty)
    if (!target || !newUomId || !Number.isFinite(qty) || qty <= 0) return
    const clientId = `line-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    if (target.kind === 'inventory') {
      const inv = inventoryItems.find((i) => i.id === target.id)
      setLines((prev) => [
        ...prev,
        {
          clientId,
          label: inv?.name ?? 'INGREDIENT',
          qty,
          uomId: newUomId,
          inventoryItemId: target.id,
          childRecipeId: null,
          ingredientReferenceId: null,
        },
      ])
    } else if (target.kind === 'recipe') {
      const rec = recipes.find((r) => r.id === target.id)
      setLines((prev) => [
        ...prev,
        {
          clientId,
          label: rec?.name ?? 'RECIPE',
          qty,
          uomId: newUomId,
          inventoryItemId: null,
          childRecipeId: target.id,
          ingredientReferenceId: null,
        },
      ])
    } else {
      const ref = pantryRefs.find((p) => p.id === target.id)
      setLines((prev) => [
        ...prev,
        {
          clientId,
          label: ref?.name ?? 'PANTRY ITEM',
          qty,
          uomId: newUomId,
          inventoryItemId: null,
          childRecipeId: null,
          ingredientReferenceId: target.id,
        },
      ])
    }
    setNewTargetKey('')
    setNewQty('1')
    setNewUomId('')
  }

  function removeLine(clientId: string) {
    setLines((prev) => prev.filter((line) => line.clientId !== clientId))
  }

  const validation = useMemo(
    () =>
      validateRecipeCreate(
        {
          name,
          price,
          swiftPosId: rowCode,
          yieldQty,
          yieldUnitId,
          prepTime: prepTime.trim() === '' ? null : prepTime,
          lineItems: lines.map((line) => ({
            qty: line.qty,
            uomId: line.uomId,
            inventoryItemId: line.inventoryItemId,
            childRecipeId: line.childRecipeId,
            ingredientReferenceId: line.ingredientReferenceId,
          })),
        },
        { menuItems, recipes, uoms, requireYieldUnit: true },
      ),
    [name, price, rowCode, yieldQty, yieldUnitId, prepTime, lines, menuItems, recipes, uoms],
  )

  const canAddLine =
    Boolean(newTargetKey) &&
    Boolean(newUomId) &&
    Number.isFinite(Number(newQty)) &&
    Number(newQty) > 0
  const canSave = validation.ok && !saving && Boolean(rowCode)

  async function save() {
    if (!canSave || !rowCode) return
    setSaving(true)
    setError('')
    setConflict(false)
    try {
      const res = await fetch('/api/admin/swiftpos/menu-links/create-recipe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId,
          swiftPosId: rowCode,
          name: name.trim().toUpperCase(),
          price: Number(price),
          yieldQty: Number(yieldQty),
          yieldUnitId,
          prepTime: prepTime.trim() === '' ? null : Number(prepTime),
          instructions: instructions.trim() || null,
          shortDescription: shortDescription.trim() || null,
          lineItems: lines.map((line) => ({
            qty: line.qty,
            uomId: line.uomId,
            inventoryItemId: line.inventoryItemId,
            childRecipeId: line.childRecipeId,
            ingredientReferenceId: line.ingredientReferenceId,
          })),
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(String(body.error ?? 'CREATE FAILED'))
        setConflict(res.status === 409)
        return
      }
      markClean()
      pushToast(`RECIPE CREATED & LINKED TO ${rowCode}`, 'success')
      await onApplied?.()
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setSaving(false)
    }
  }

  const yieldUnitOptions = uoms.map((u) => ({ value: u.id, label: u.name }))

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`CREATE RECIPE — ${rowCode}`}
      size="xl"
      dirty={dirty}
    >
      <div className="space-y-3">
        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          CREATES A RECIPE AND A LOCAL PRODUCT (SAME NAME) CARRYING THE SWIFTPOS CODE IN ONE STEP.
          NOTHING IS PUSHED TO WOOCOMMERCE.
        </p>

        {row?.discontinued && (
          <p className="font-mono text-2xs uppercase text-danger border border-danger p-2">
            DISCONTINUED IN SWIFTPOS — YOU CAN STILL CREATE IT.
          </p>
        )}
        {row?.active === false && (
          <p className="font-mono text-2xs uppercase text-warning border border-warning p-2">
            INACTIVE IN SWIFTPOS — YOU CAN STILL CREATE IT.
          </p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <Input
            aria-label="SWIFT POS CODE"
            label="SWIFT POS CODE"
            value={rowCode}
            readOnly
          />
          <div className="lg:col-span-2">
            <Input
              aria-label="RECIPE NAME"
              label="NAME (RECIPE & PRODUCT)"
              value={name}
              onChange={(e) => setName(e.target.value.toUpperCase())}
              placeholder="RECIPE NAME"
            />
          </div>
          <Input
            aria-label="PRICE"
            label="PRICE"
            type="number"
            step="0.01"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
          <Input
            aria-label="YIELD QTY"
            label="YIELD QTY"
            type="number"
            step="0.01"
            value={yieldQty}
            onChange={(e) => setYieldQty(e.target.value)}
          />
          <SearchSelect
            aria-label="YIELD UNIT"
            label="YIELD UNIT"
            value={yieldUnitId}
            onChange={setYieldUnitId}
            options={yieldUnitOptions}
            placeholder="YIELD UNIT"
          />
          <Input
            aria-label="PREP TIME"
            label="PREP (MIN)"
            type="number"
            value={prepTime}
            onChange={(e) => setPrepTime(e.target.value)}
          />
          <div className="sm:col-span-2">
            <Input
              aria-label="SHORT DESCRIPTION"
              label="SHORT DESCRIPTION (OPTIONAL)"
              value={shortDescription}
              onChange={(e) => setShortDescription(e.target.value)}
              placeholder="BRIEF EXCERPT FOR PRODUCT LISTING..."
            />
          </div>
        </div>

        <Textarea
          aria-label="INSTRUCTIONS"
          label="INSTRUCTIONS"
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder="USE - FOR BULLET POINTS&#10;- STEP ONE&#10;- STEP TWO"
          rows={4}
        />

        <div className="border border-grey-mid p-3 space-y-3">
          <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
            INGREDIENTS &amp; SUB-RECIPES ({lines.length})
          </h3>

          {lines.length === 0 ? (
            <p className="font-mono text-2xs uppercase text-grey-light">
              NO INGREDIENTS YET — OPTIONAL, YOU CAN ADD THEM LATER IN RECIPES.
            </p>
          ) : (
            <div className="border border-grey-mid divide-y divide-grey-mid">
              {lines.map((line, index) => (
                <div
                  key={line.clientId}
                  className="px-3 py-1.5 flex flex-wrap items-center gap-2 font-mono text-xs"
                >
                  <span className="text-white flex-1 min-w-0 truncate uppercase">{line.label}</span>
                  <span className="text-grey-light">
                    ×{line.qty} {uoms.find((u) => u.id === line.uomId)?.name ?? ''}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`REMOVE LINE ${index + 1}`}
                    onClick={() => removeLine(line.clientId)}
                  >
                    REMOVE
                  </Button>
                </div>
              ))}
            </div>
          )}

          {targetCount === 0 ? (
            <p className="font-mono text-2xs uppercase text-grey-light">
              NO INGREDIENTS, RECIPES OR PANTRY ITEMS AVAILABLE YET — SAVE AND ADD THEM LATER.
            </p>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex-1 min-w-[12rem]">
                <SearchSelect
                  aria-label="INGREDIENT TO ADD"
                  label="ADD INGREDIENT"
                  value={newTargetKey}
                  onChange={selectNewTarget}
                  groups={targetGroups}
                  placeholder="CHOOSE INGREDIENT / RECIPE / PANTRY"
                />
              </div>
              <div className="w-24">
                <Input
                  aria-label="INGREDIENT QTY"
                  label="QTY"
                  type="number"
                  step="0.01"
                  value={newQty}
                  onChange={(e) => setNewQty(e.target.value)}
                />
              </div>
              <div className="w-32">
                <SearchSelect
                  aria-label="INGREDIENT UNIT"
                  label="UNIT"
                  value={newUomId}
                  onChange={setNewUomId}
                  options={uomOptionsForTarget()}
                  placeholder="UOM"
                />
              </div>
              <Button
                size="sm"
                variant="ghost"
                aria-label="ADD INGREDIENT LINE"
                onClick={addLine}
                disabled={!canAddLine}
              >
                + ADD
              </Button>
            </div>
          )}
        </div>

        {!validation.ok && (
          <div className="border border-danger p-2 space-y-1">
            {validation.errors.map((message) => (
              <p key={message} className="font-mono text-2xs uppercase text-danger">
                {message}
              </p>
            ))}
          </div>
        )}

        {error && (
          <div className="border border-danger p-2 space-y-1">
            <p className="font-mono text-xs uppercase text-danger">{error}</p>
            {conflict && (
              <p className="font-mono text-2xs uppercase text-grey-light">
                LINK IT INSTEAD — CLOSE THIS DIALOG AND PICK THE EXISTING PRODUCT ON THE ROW.
              </p>
            )}
          </div>
        )}

        <div className="border-t border-grey-mid pt-3 flex items-center justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>
            CANCEL
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!canSave}
            loading={saving}
            onClick={save}
          >
            SAVE &amp; LINK
          </Button>
        </div>
      </div>
    </Modal>
  )
}
