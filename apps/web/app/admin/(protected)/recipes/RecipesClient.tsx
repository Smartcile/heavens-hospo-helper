'use client'

import { useEffect, useState, useRef } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { SearchSelect } from '@/components/ui/SearchSelect'
import { ListBox, ListRow } from '@/components/ui/ListBox'
import { Modal } from '@/components/ui/Modal'
import { getActiveVenueId } from '@/lib/active-venue'
import { convertLine, convertQty, resolveItemKind, uomsForItem } from '@/lib/unit-convert'
import { ImportModal } from '@/components/import/ImportModal'
import {
  buildRecipeImportPrompt,
  matchRecipeRows,
  parseRecipeImportAnswer,
  resolveRecipeImportRefs,
  type RecipeImportValues,
} from '@/lib/import/recipe'

interface StockItemSummary {
  id: string; name: string; unit: string; totalQty: number; costPrice?: number | null
  countingUnitId?: string | null; categoryId?: string | null; deletedAt?: string | null
  category?: { id: string; name: string; tab: string | null } | null
  stockBalance?: { qty: number; unit: string | null; deletedAt?: string | null } | null
}

interface Recipe {
  id: string; name: string; yieldQty: number; yieldUnitId: string; instructions: string | null
  prepTime: number | null; version: number; isActive: boolean
  stockItemId?: string | null
  stockItem?: StockItemSummary | null
  yieldUnit?: { id: string; name: string; kind?: string | null }
  lineItems?: LineItem[]
  menuItem?: { id: string; price: number; wooProductId: string | null; wooCategoryId: string | null; imageUrl: string | null; shortDescription: string | null; isVariable: boolean; variations: Variation[] | null; dietaryInfo: string | null; swiftPosId?: string | null; tastingNotes?: string | null; vintage?: string | null; howToServe?: string | null } | null
}

/** On hand for a stocked recipe: the ledger balance when present, else totalQty. */
function stockOnHand(item: StockItemSummary): { qty: number; unit: string } {
  const balance = item.stockBalance && !item.stockBalance.deletedAt ? item.stockBalance : null
  if (balance) return { qty: balance.qty, unit: balance.unit ?? item.unit }
  return { qty: item.totalQty, unit: item.unit }
}

function formatStockQty(qty: number): string {
  return String(Math.round((Number(qty) || 0) * 1000) / 1000)
}

/** A soft-deleted backing item is not treated as stocked (STOCK revives it). */
function activeStockItem(recipe: Pick<Recipe, 'stockItem'>): StockItemSummary | null {
  return recipe.stockItem && !recipe.stockItem.deletedAt ? recipe.stockItem : null
}

/** Uppercase API error text, appending IN USE blocker labels when present. */
function apiErrorText(payload: unknown, fallback: string): string {
  const data = (payload && typeof payload === 'object' ? payload : {}) as {
    error?: unknown
    blockers?: { kind?: unknown; count?: unknown; label?: unknown }[]
  }
  const base = String(data.error ?? fallback).toUpperCase()
  const blockers = Array.isArray(data.blockers) ? data.blockers : []
  if (blockers.length === 0) return base
  const details = blockers
    .map((b) =>
      typeof b.label === 'string' && b.label
        ? b.label
        : `${String(b.kind ?? 'IN USE')} ${Number(b.count ?? 0)}`,
    )
    .join('; ')
    .toUpperCase()
  return `${base} — ${details}`
}

interface LineItem {
  id?: string; _clientId?: string
  qty: number; uomId: string
  inventoryItemId?: string | null; childRecipeId?: string | null
  ingredientReferenceId?: string | null
  inventoryItemName?: string; inventoryItemUnit?: string
  inventoryItemDensity?: number | null; inventoryItemWeightPerUnit?: number | null
  childRecipeName?: string
  ingredientReferenceName?: string; ingredientReferenceNotes?: string | null
  allergyInfo?: string | null
}

interface Uom { id: string; name: string; baseUnit: string; conversionRatio: number; kind?: string | null }
interface InvItem { id: string; name: string; unit: string; allergyInfo?: string | null; densityGramsPerMl?: number | null; weightPerUnitGrams?: number | null; category?: { id: string; name: string; tab: string | null } }
interface RecipeBrief { id: string; name: string }
interface PantryRef { id: string; name: string; densityGramsPerMl: number | null; weightPerUnitGrams: number | null; notes: string | null }
interface Variation { name: string; price: number; wooVariationId?: number }

  function generateId() { return crypto.randomUUID() }

/** Units valid for an inventory item — its own kind plus any density/weight
 *  bridges. Non-stock targets (recipes / pantry) are unrestricted. */
function uomOptionsFor(uoms: Uom[], inv?: InvItem) {
  const item = inv
    ? {
        kind: resolveItemKind(inv.unit, uoms),
        densityGramsPerMl: inv.densityGramsPerMl ?? null,
        weightPerUnitGrams: inv.weightPerUnitGrams ?? null,
      }
    : null
  return uomsForItem(uoms, item).map((u) => ({ value: u.id, label: u.name }))
}

export function RecipesClient({ role, sessionVenueId, defaultVenueId }: { role: string; sessionVenueId: string; defaultVenueId?: string | null }) {
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  const [recipes, setRecipes] = useState<Recipe[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [recipeSearch, setRecipeSearch] = useState('')
  const [importOpen, setImportOpen] = useState(false)

  const [formName, setFormName] = useState('')
  const [formYieldQty, setFormYieldQty] = useState('1')
  const [formYieldUnitId, setFormYieldUnitId] = useState('')
  const [formInstructions, setFormInstructions] = useState('')
  const [formPrepTime, setFormPrepTime] = useState('')

  // Menu item link
  const [linkToMenu, setLinkToMenu] = useState(false)
  const [formPrice, setFormPrice] = useState('0')
  const [formExistingMenuItemId, setFormExistingMenuItemId] = useState<string | null>(null)
  const [formMenuItemId, setFormMenuItemId] = useState<string | null>(null)
  const [formSwiftPosId, setFormSwiftPosId] = useState('')
  const [formDietaryInfo, setFormDietaryInfo] = useState<string[]>([])

  // Image upload for linked Woo product
  const [formImageUrl, setFormImageUrl] = useState<string | null>(null)
  const [formShortDescription, setFormShortDescription] = useState('')

  // Product detail fields (feed the training / reference guides)
  const [formTastingNotes, setFormTastingNotes] = useState('')
  const [formVintage, setFormVintage] = useState('')
  const [formHowToServe, setFormHowToServe] = useState('')

  // Add ingredient modal
  const [showAddIngredient, setShowAddIngredient] = useState(false)
  const [newIngredientName, setNewIngredientName] = useState('')
  const [newIngredientUomId, setNewIngredientUomId] = useState('')
  const [newIngredientCatId, setNewIngredientCatId] = useState('')
  const [addingIngredient, setAddingIngredient] = useState(false)
  const [ingredientError, setIngredientError] = useState('')

  // Variable product variations
  const [formIsVariable, setFormIsVariable] = useState(false)
  const [formVariations, setFormVariations] = useState<Variation[]>([])

  // #666 Phase 2a — STOCK THIS RECIPE modal
  const [showStockModal, setShowStockModal] = useState(false)
  const [stockCategoryId, setStockCategoryId] = useState('')
  const [stockTotalQty, setStockTotalQty] = useState('0')
  const [stockCostPrice, setStockCostPrice] = useState('')
  const [stockSaving, setStockSaving] = useState(false)
  const [stockError, setStockError] = useState('')

  const [uoms, setUoms] = useState<Uom[]>([])
  const [inventoryItems, setInventoryItems] = useState<InvItem[]>([])
  const [allRecipes, setAllRecipes] = useState<RecipeBrief[]>([])
  const [pantryRefs, setPantryRefs] = useState<PantryRef[]>([])
  const [categories, setCategories] = useState<{ id: string; name: string; tab: string | null }[]>([])

  const [lineItems, setLineItems] = useState<LineItem[]>([])
  const [newItemType, setNewItemType] = useState<'inventory' | 'recipe' | 'pantry'>('inventory')
  const [newItemId, setNewItemId] = useState('')
  const [newItemQty, setNewItemQty] = useState('1')
  const [newItemUomId, setNewItemUomId] = useState('')

  // Ingredient edit popup (edits a line item in place — nothing removed from the list)
  const [editingLineId, setEditingLineId] = useState<string | null>(null)
  const [editLineQty, setEditLineQty] = useState('1')
  const [editLineUomId, setEditLineUomId] = useState('')

  // Display mode: VOLUME (native units) or WEIGHT (grams) — display only,
  // stored qty + uomId stays authoritative.
  const [displayMode, setDisplayMode] = useState<'VOLUME' | 'WEIGHT'>('VOLUME')

  async function handleAddIngredient() {
    if (!newIngredientName.trim() || !newIngredientUomId || !newIngredientCatId) return
    setAddingIngredient(true)
    setIngredientError('')
    const r = await fetch('/api/admin/inventory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: newIngredientName.trim().toUpperCase(),
        uomId: newIngredientUomId,
        categoryId: newIngredientCatId,
        totalQty: 0,
        ...(venueId ? { venueId } : {}),
      }),
    })
    if (r.ok) {
      const created = await r.json()
      setShowAddIngredient(false)
      setNewIngredientName(''); setNewIngredientUomId(''); setNewIngredientCatId('')
      // Refresh inventory items and select the new one
      const iRes = await fetch(`/api/admin/inventory${venueId ? `?venueId=${venueId}` : ''}`)
      if (iRes.ok) { const data = await iRes.json(); setInventoryItems(Array.isArray(data) ? data : []) }
      setNewItemId(created.id)
      setNewItemType('inventory')
      if (uoms.length > 0) {
        const u = uoms.find((um) => um.id === newIngredientUomId)
        if (u) setNewItemUomId(u.id)
      }
    } else {
      const d = await r.json().catch(() => ({}))
      setIngredientError(apiErrorText(d, 'COULD NOT CREATE INGREDIENT'))
    }
    setAddingIngredient(false)
  }

  function addVariation() { setFormVariations(prev => [...prev, { name: '', price: 0 }]) }
  function updateVariation(i: number, field: 'name' | 'price', value: string) {
    setFormVariations(prev => prev.map((v, j) => j === i ? { ...v, [field]: field === 'price' ? (parseFloat(value) || 0) : value } : v))
  }
  function removeVariation(i: number) { setFormVariations(prev => prev.filter((_, j) => j !== i)) }

  function resetForm() {
    setFormName(''); setFormYieldQty('1'); setFormYieldUnitId('')
    setFormInstructions(''); setFormPrepTime(''); setLineItems([])
    setNewItemId(''); setNewItemQty('1'); setNewItemUomId('')
    setLinkToMenu(false); setFormPrice('0')
    setFormDietaryInfo([]); setFormImageUrl(null); setFormShortDescription('')
    setFormTastingNotes(''); setFormVintage(''); setFormHowToServe('')
    setFormIsVariable(false); setFormVariations([])
    setFormExistingMenuItemId(null); setFormMenuItemId(null); setFormSwiftPosId('')
  }

  function populateForm(r: Recipe) {
    setFormName(r.name); setFormYieldQty(String(r.yieldQty))
    setFormYieldUnitId(r.yieldUnitId); setFormInstructions(r.instructions ?? ''); setFormPrepTime(r.prepTime != null ? String(r.prepTime) : '')
    setLineItems((r.lineItems ?? []).map((li: any) => ({
      id: li.id,
      qty: li.qty, uomId: li.uomId,
      inventoryItemId: li.inventoryItemId, childRecipeId: li.childRecipeId,
      ingredientReferenceId: li.ingredientReferenceId,
      inventoryItemName: li.inventoryItem?.name, inventoryItemUnit: li.inventoryItem?.unit,
      inventoryItemDensity: li.inventoryItem?.densityGramsPerMl ?? null,
      inventoryItemWeightPerUnit: li.inventoryItem?.weightPerUnitGrams ?? null,
      childRecipeName: li.childRecipe?.name,
      ingredientReferenceName: li.ingredientReference?.name,
      ingredientReferenceNotes: li.ingredientReference?.notes ?? null,
      allergyInfo: li.inventoryItem?.allergyInfo ?? null,
    })))
    if (r.menuItem) {
      setLinkToMenu(true)
      setFormPrice(String(r.menuItem.price))
      setFormDietaryInfo(r.menuItem.dietaryInfo ? r.menuItem.dietaryInfo.split(',').map((s: string) => s.trim()).filter(Boolean) : [])
      setFormImageUrl(r.menuItem.imageUrl ?? null)
      setFormShortDescription(r.menuItem.shortDescription ?? '')
      setFormTastingNotes(r.menuItem.tastingNotes ?? '')
      setFormVintage(r.menuItem.vintage ?? '')
      setFormHowToServe(r.menuItem.howToServe ?? '')
      setFormIsVariable(r.menuItem.isVariable ?? false)
      setFormVariations(r.menuItem.variations ?? [])
      setFormMenuItemId(r.menuItem.id)
      setFormSwiftPosId(r.menuItem.swiftPosId ?? '')
    } else {
    setLinkToMenu(false); setFormPrice('0')
    setFormDietaryInfo([]); setFormImageUrl(null); setFormShortDescription('')
    setFormTastingNotes(''); setFormVintage(''); setFormHowToServe('')
    setFormIsVariable(false); setFormVariations([]); setFormMenuItemId(null); setFormSwiftPosId('')
    }
  }

  async function load() {
    setLoading(true)
    const venueParam = venueId ? `?venueId=${venueId}` : ''
    const [rRes, uRes, iRes, cRes, pRes] = await Promise.all([
      fetch(`/api/admin/recipes${venueParam}`),
      fetch(`/api/admin/uoms${venueParam}`),
      fetch(`/api/admin/inventory${venueParam}`),
      fetch(`/api/admin/inventory/categories${venueParam}`),
      fetch(`/api/admin/ingredient-references${venueParam}`),
    ])
    if (rRes.ok) {
      const prs = await rRes.json()
      setRecipes(Array.isArray(prs) ? prs : [])
      setAllRecipes(Array.isArray(prs) ? prs.map((r: any) => ({ id: r.id, name: r.name })) : [])
    }
    if (uRes.ok) {
      const data = await uRes.json()
      setUoms(Array.isArray(data) ? data : [])
    }
    if (iRes.ok) {
      const data = await iRes.json()
      setInventoryItems(Array.isArray(data) ? data : [])
    }
    if (cRes.ok) {
      const data = await cRes.json()
      setCategories(Array.isArray(data) ? data : [])
    }
    if (pRes.ok) {
      const data = await pRes.json()
      setPantryRefs(Array.isArray(data) ? data : [])
    }
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  useEffect(() => {
    if (selectedId && !isCreating) {
      const r = recipes.find((x) => x.id === selectedId)
      if (r) populateForm(r)
    }
  }, [selectedId])

  function addLineItem() {
    if (!newItemId || !newItemUomId) return
    const uom = uoms.find((u) => u.id === newItemUomId)
    const li: LineItem = {
      _clientId: generateId(),
      qty: parseFloat(newItemQty) || 1,
      uomId: newItemUomId,
    }
    if (newItemType === 'inventory') {
      const inv = inventoryItems.find((i) => i.id === newItemId)
      li.inventoryItemId = newItemId
      li.inventoryItemName = inv?.name
      li.inventoryItemUnit = uom?.name
      li.inventoryItemDensity = inv?.densityGramsPerMl ?? null
      li.inventoryItemWeightPerUnit = inv?.weightPerUnitGrams ?? null
      li.allergyInfo = inv?.allergyInfo ?? null
    } else if (newItemType === 'pantry') {
      const ref = pantryRefs.find((r) => r.id === newItemId)
      li.ingredientReferenceId = newItemId
      li.ingredientReferenceName = ref?.name
      li.ingredientReferenceNotes = ref?.notes ?? null
    } else {
      const rec = allRecipes.find((i) => i.id === newItemId)
      li.childRecipeId = newItemId
      li.childRecipeName = rec?.name
    }
    setLineItems((prev) => [...prev, li])
    setNewItemId(''); setNewItemQty('1'); setNewItemUomId('')
  }

  function removeLineItem(clientId: string) {
    setLineItems((prev) => prev.filter((li) => (li._clientId ?? li.id) !== clientId))
  }

  function openLineEdit(li: LineItem) {
    const cid = li._clientId ?? li.id ?? ''
    setEditingLineId(cid)
    setEditLineQty(String(li.qty))
    setEditLineUomId(li.uomId)
  }

  function saveLineEdit() {
    if (!editingLineId) return
    setLineItems((prev) => prev.map((li) => {
      const cid = li._clientId ?? li.id ?? ''
      if (cid !== editingLineId) return li
      return { ...li, qty: parseFloat(editLineQty) || 1, uomId: editLineUomId }
    }))
    setEditingLineId(null)
  }

  async function handleSave() {
    if (!formName.trim()) return
    setSaveError('')
    setSaving(true)
    const body: any = {
      name: formName.trim().toUpperCase(),
      yieldQty: parseFloat(formYieldQty) || 1,
      yieldUnitId: formYieldUnitId,
      instructions: formInstructions || null,
      prepTime: formPrepTime ? parseInt(formPrepTime) : null,
      lineItems: lineItems.map((li) => ({
        qty: li.qty, uomId: li.uomId,
        inventoryItemId: li.inventoryItemId ?? null,
        childRecipeId: li.childRecipeId ?? null,
        ingredientReferenceId: li.ingredientReferenceId ?? null,
      })),
      ...(venueId ? { venueId } : {}),
    }
    if (isCreating) {
      const r = await fetch('/api/admin/recipes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      if (r.ok) { const created = await r.json(); setSelectedId(created.id); setIsCreating(false); await load() }
      else {
        const d = await r.json().catch(() => ({}))
        setSaveError(apiErrorText(d, 'SAVE FAILED'))
      }
    } else if (selectedId) {
      const r = await fetch(`/api/admin/recipes/${selectedId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      if (r.ok) await load()
      else {
        const d = await r.json().catch(() => ({}))
        setSaveError(apiErrorText(d, 'SAVE FAILED'))
      }
    }
    setSaving(false)
  }

  async function handleDelete() {
    if (!selectedId) return
    if (!confirm('Delete this recipe?')) return
    setSaveError('')
    const r = await fetch(`/api/admin/recipes/${selectedId}`, { method: 'DELETE' })
    if (!r.ok) {
      const d = await r.json().catch(() => ({}))
      setSaveError(apiErrorText(d, 'DELETE FAILED'))
      return
    }
    setSelectedId(null); resetForm(); load()
  }

  function openStockModal() {
    setStockError('')
    const made = categories.find((c) => c.name.toUpperCase() === 'MADE / PREP')
    const fallback = categories.find((c) => c.tab === 'FOOD')
    setStockCategoryId(made?.id ?? fallback?.id ?? '')
    setStockTotalQty('0')
    setStockCostPrice('')
    setShowStockModal(true)
  }

  async function handleStockRecipe() {
    if (!selectedId) return
    setStockError('')
    // Validate client-side so a blank/NaN input is never silently coerced.
    const totalQty = stockTotalQty.trim() === '' ? 0 : Number(stockTotalQty)
    if (!Number.isInteger(totalQty) || totalQty < 0) {
      setStockError('OPENING QUANTITY MUST BE A WHOLE NUMBER ZERO OR MORE')
      return
    }
    let costPrice: number | undefined
    if (stockCostPrice.trim() !== '') {
      costPrice = Number(stockCostPrice)
      if (!Number.isFinite(costPrice) || costPrice < 0) {
        setStockError('COST PRICE MUST BE A FINITE NUMBER ZERO OR MORE')
        return
      }
    }
    setStockSaving(true)
    const body: Record<string, unknown> = {
      totalQty,
      ...(stockCategoryId ? { categoryId: stockCategoryId } : {}),
      ...(costPrice !== undefined ? { costPrice } : {}),
      ...(venueId ? { venueId } : {}),
    }
    const r = await fetch(`/api/admin/recipes/${selectedId}/stock-item`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (r.ok) {
      setShowStockModal(false)
      await load()
    } else {
      const d = await r.json().catch(() => ({}))
      setStockError(apiErrorText(d, 'COULD NOT STOCK RECIPE'))
    }
    setStockSaving(false)
  }

  async function handleUnstockRecipe() {
    if (!selectedId) return
    if (!confirm('Unstock this recipe? The backing stock item stays in inventory.')) return
    setSaveError('')
    const qs = venueId ? `?venueId=${encodeURIComponent(venueId)}` : ''
    const r = await fetch(`/api/admin/recipes/${selectedId}/stock-item${qs}`, { method: 'DELETE' })
    if (r.ok) {
      await load()
    } else {
      const d = await r.json().catch(() => ({}))
      setSaveError(apiErrorText(d, 'COULD NOT UNSTOCK RECIPE'))
    }
  }

  const selectedRecipe = !isCreating && selectedId ? recipes.find((r) => r.id === selectedId) ?? null : null
  const otherRecipes = allRecipes.filter((r) => r.id !== (isCreating ? undefined : selectedId))

  const searchGroups = (() => {
    const groups: { label: string; options: { value: string; label: string }[] }[] = []
    const byCat = new Map<string, { value: string; label: string }[]>()
    for (const i of inventoryItems) {
      // Filter out OTHER-tab items (equipment, tools, cleaning, etc.)
      const tab = i.category?.tab
      if (tab !== 'FOOD' && tab !== 'BEVERAGE' && tab != null) continue
      const catName = i.category?.name ?? 'UNCATEGORISED'
      const arr = byCat.get(catName) ?? []
      arr.push({ value: i.id, label: i.name })
      byCat.set(catName, arr)
    }
    for (const [cat, items] of byCat) {
      groups.push({ label: cat, options: items })
    }
    if (pantryRefs.length > 0) groups.push({ label: 'PANTRY BIBLE', options: pantryRefs.map((r) => ({ value: r.id, label: r.name })) })
    if (otherRecipes.length > 0) groups.push({ label: 'SUB-RECIPES', options: otherRecipes.map((r) => ({ value: r.id, label: r.name })) })
    return groups
  })()

  const filteredRecipes = recipes.filter(r => !recipeSearch || r.name.includes(recipeSearch))

  if (loading) {
    return <div className="flex items-center justify-center h-64"><p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p></div>
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">RECIPES</h1>
        <Button size="sm" variant="ghost" onClick={() => setImportOpen(true)} disabled={!venueId} title={!venueId ? 'SELECT A VENUE IN THE LEFT PANEL' : undefined}>⬆ IMPORT</Button>
      </div>
      {saveError && <p className="font-mono text-xs uppercase text-danger">{saveError}</p>}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-3">
          <ListBox
            title="ITEMS"
            count={recipes.length}
            action={<Button size="sm" onClick={() => { setSelectedId(null); setIsCreating(true); resetForm() }} disabled={!venueId} title={!venueId ? 'SELECT A VENUE IN THE LEFT PANEL' : undefined}>+ ADD</Button>}
          >
            <div className="p-2">
              <Input value={recipeSearch} onChange={(e) => setRecipeSearch(e.target.value.toUpperCase())} placeholder="SEARCH..." />
            </div>
            <div className="max-h-[60vh] overflow-y-auto divide-y divide-grey-mid">
              {filteredRecipes.map((r) => (
                <ListRow key={r.id} active={selectedId === r.id && !isCreating} onClick={() => { setIsCreating(false); setSelectedId(r.id) }}>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1">
                      <span className="block truncate flex-1 font-mono text-xs uppercase text-white">{r.name}</span>
                      {activeStockItem(r) && <span className="font-mono text-xs text-gold border border-gold px-1 shrink-0">STOCKED</span>}
                    </div>
                    <span className="block text-xs text-grey-light">
                      v{r.version} · {r.yieldQty} {r.yieldUnit?.name ?? ''}
                    </span>
                  </div>
                </ListRow>
              ))}
              {filteredRecipes.length === 0 && (
                <p className="font-mono text-xs text-grey-light px-3 py-2">No recipes yet.</p>
              )}
            </div>
          </ListBox>
        </div>

        <div className="lg:col-span-9">
          <div className="border border-grey-mid p-4 space-y-4">
            {(!selectedId && !isCreating) ? (
              <p className="font-mono text-xs text-grey-light uppercase">SELECT AN ITEM OR CLICK + ADD</p>
            ) : (
              <>
                <h2 className="font-mono text-xs uppercase text-grey-light tracking-wider">
                  {isCreating ? 'NEW RECIPE' : 'PROPERTIES'}
                </h2>

                <div className="grid grid-cols-2 md:grid-cols-5 gap-3 items-end">
                  <div className="col-span-2 md:col-span-2">
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">NAME</label>
                    <Input value={formName} onChange={(e) => setFormName(e.target.value.toUpperCase())} placeholder="RECIPE NAME" />
                  </div>
                  <div className="col-span-1">
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">YIELD QTY</label>
                    <Input type="number" step="0.01" value={formYieldQty} onChange={(e) => setFormYieldQty(e.target.value)} />
                  </div>
                  <div className="col-span-1">
                    <SearchSelect label="YIELD UNIT" value={formYieldUnitId} onChange={setFormYieldUnitId}
                    options={uoms.map((u) => ({ value: u.id, label: u.name }))} placeholder="UOM" />
                  </div>
                  <div className="col-span-1">
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">PREP (MIN)</label>
                    <Input type="number" value={formPrepTime} onChange={(e) => setFormPrepTime(e.target.value)} />
                  </div>
                </div>

                {!isCreating && selectedRecipe && (
                  <div className="border border-grey-mid p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">MADE STOCK</h3>
                      {activeStockItem(selectedRecipe)
                        ? <span className="font-mono text-xs text-gold border border-gold px-1">STOCKED</span>
                        : <span className="font-mono text-xs text-grey-light">NOT STOCKED</span>}
                    </div>
                    {activeStockItem(selectedRecipe) ? (() => {
                      const item = activeStockItem(selectedRecipe)!
                      const onHand = stockOnHand(item)
                      return (
                        <div className="space-y-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <a
                              href="/admin/ops?tab=inventory&sub=inventory"
                              className="font-mono text-xs uppercase text-white underline hover:text-gold"
                            >
                              {item.name}
                            </a>
                            <span className="font-mono text-xs uppercase text-grey-light">
                              ON HAND: {formatStockQty(onHand.qty)} {onHand.unit}
                            </span>
                            {item.category?.name && (
                              <span className="font-mono text-xs uppercase text-grey-light">· {item.category.name}</span>
                            )}
                          </div>
                          <Button size="sm" variant="ghost" onClick={handleUnstockRecipe} disabled={!venueId}>UNSTOCK</Button>
                        </div>
                      )
                    })() : (
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-mono text-xs uppercase text-grey-light flex-1 min-w-0">
                          STOCK THIS RECIPE TO COUNT AND DRAW IT AS A MADE PRODUCT. ONLY COUNT (EA) YIELD UNITS CAN BE STOCKED IN V1.
                        </p>
                        <Button size="sm" onClick={openStockModal} disabled={!venueId}>STOCK THIS RECIPE</Button>
                      </div>
                    )}
                  </div>
                )}

                <div>
                  <label className="font-mono text-xs uppercase text-grey-light block mb-1">INSTRUCTIONS</label>
                  <textarea value={formInstructions} onChange={(e) => setFormInstructions(e.target.value)}
                    placeholder="USE - FOR BULLET POINTS&#10;- STEP ONE&#10;- STEP TWO"
                    rows={5} className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-hidden focus:border-white placeholder:text-grey-light resize-y" />
                </div>

                {/* Line Items */}
                <div className="space-y-3">
                  <ListBox
                    title="INGREDIENTS & SUB-RECIPES"
                    count={lineItems.length}
                    action={
                      <div className="flex border border-grey-mid">
                        {(['VOLUME', 'WEIGHT'] as const).map((m) => (
                          <button key={m} onClick={() => setDisplayMode(m)}
                            className={`font-mono text-xs uppercase px-2 py-0.5 transition-colors ${displayMode === m ? 'bg-white text-black' : 'text-grey-light hover:text-white'}`}>
                            {m}
                          </button>
                        ))}
                      </div>
                    }
                  >
                    {lineItems.length === 0 ? (
                      <p className="font-mono text-xs text-grey-light px-3 py-2">NO INGREDIENTS YET.</p>
                    ) : (
                      lineItems.map((li) => {
                        const cid = li._clientId ?? li.id ?? ''
                        const uom = uoms.find((u) => u.id === li.uomId)
                        const liItem = li.inventoryItemId
                          ? { densityGramsPerMl: li.inventoryItemDensity ?? null, weightPerUnitGrams: li.inventoryItemWeightPerUnit ?? null }
                          : null
                        const converted = uom && li.inventoryItemId ? convertLine(li.qty, uom, liItem, displayMode === 'WEIGHT' ? 'MASS' : 'VOLUME') : null
                        const weightReadout = displayMode === 'WEIGHT' && li.inventoryItemId
                          ? (converted ? ` · ≈ ${converted.qty} ${converted.label}` : ' · NO DENSITY')
                          : ''
                        return (
                          <ListRow key={cid}>
                            <span className="text-white flex-1 min-w-0 truncate font-mono text-xs uppercase">{li.inventoryItemName ?? li.childRecipeName ?? li.ingredientReferenceName ?? '—'}</span>
                            {li.ingredientReferenceId && <span className="font-mono text-xs text-gold border border-gold px-1 shrink-0">PANTRY BIBLE</span>}
                            {li.allergyInfo && li.allergyInfo.split(',').map((a: string) => a.trim()).filter(Boolean).map((allergen: string) => (
                              <span key={allergen} className="font-mono text-xs text-gold border border-gold px-1">{allergen}</span>
                            ))}
                            <span className={`font-mono text-xs shrink-0 ${displayMode === 'WEIGHT' && li.inventoryItemId && !converted ? 'text-danger' : 'text-grey-light'}`}>
                              ×{li.qty} {uom?.name ?? ''}{weightReadout}
                            </span>
                            {li.childRecipeId && <span className="font-mono text-xs text-warning shrink-0">SUB-RECIPE</span>}
                            <button onClick={() => openLineEdit(li)}
                              className="font-mono text-xs text-gold border border-gold px-1.5 py-0.5 hover:text-white hover:border-white uppercase shrink-0"
                            >EDIT</button>
                            <button onClick={() => removeLineItem(cid)} className="font-mono text-xs text-grey-light hover:text-danger shrink-0">✕</button>
                          </ListRow>
                        )
                      })
                    )}
                  </ListBox>

                  <div className="flex items-center gap-2">
                    <SearchSelect aria-label="SEARCH INGREDIENT OR RECIPE" value={newItemId}                     onChange={(v) => {
                      setNewItemId(v)
                      if (v) {
                        const isRecipe = otherRecipes.some((r) => r.id === v)
                        const isPantry = pantryRefs.some((r) => r.id === v)
                        setNewItemType(isRecipe ? 'recipe' : isPantry ? 'pantry' : 'inventory')
                        if (!isRecipe && !isPantry && uoms.length > 0) {
                          const inv = inventoryItems.find((i) => i.id === v)
                          if (inv?.unit) {
                            const u = inv.unit.toUpperCase().trim()
                            // Exact match first, then baseUnit
                            let match = uoms.find((um) => um.name.toUpperCase() === u)
                            if (!match) match = uoms.find((um) => um.baseUnit?.toUpperCase() === u)
                            if (match) setNewItemUomId(match.id)
                          }
                        }
                      }
                    }}
                      groups={searchGroups} placeholder="SEARCH INGREDIENT OR RECIPE..." className="flex-1"
          footerAction={{ label: 'ADD INGREDIENT', onClick: () => { setIngredientError(''); setShowAddIngredient(true) } }} />
                    <Input type="number" step="0.01" value={newItemQty} onChange={(e) => setNewItemQty(e.target.value)} className="w-20" />
                    <SearchSelect aria-label="INGREDIENT UNIT" value={newItemUomId} onChange={setNewItemUomId}
                      options={uomOptionsFor(uoms, newItemType === 'inventory' ? inventoryItems.find((i) => i.id === newItemId) : undefined)} placeholder="UOM" className="w-28" />
                    <Button size="sm" onClick={addLineItem} disabled={!newItemId || !newItemUomId}>+ ADD</Button>
                  </div>
                  {newItemId && newItemUomId && newItemType === 'inventory' && (() => {
                    const inv = inventoryItems.find((i) => i.id === newItemId)
                    const uom = uoms.find((u) => u.id === newItemUomId)
                    if (!inv || !uom) return null
                    const converted = convertLine(parseFloat(newItemQty) || 0, uom,
                      { densityGramsPerMl: inv.densityGramsPerMl ?? null, weightPerUnitGrams: inv.weightPerUnitGrams ?? null }, 'MASS')
                    return (
                      <p className={`font-mono text-xs ${converted ? 'text-grey-light' : 'text-danger'}`}>
                        {converted ? `≈ ${converted.qty} ${converted.label}${inv.densityGramsPerMl != null ? ` · ${inv.densityGramsPerMl} G/ML` : inv.weightPerUnitGrams != null ? ` · ${inv.weightPerUnitGrams} G/EA` : ''}` : 'NO DENSITY — ADD ONE IN INVENTORY'}
                      </p>
                    )
                  })()}
                </div>

                <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
                  <Button onClick={handleSave} disabled={saving || !formName.trim() || !venueId}>
                    {saving ? 'SAVING...' : 'SAVE'}
                  </Button>
                  {!isCreating && <Button variant="danger" size="sm" onClick={handleDelete}>DELETE</Button>}
                  <Button variant="ghost" size="sm" onClick={() => { setSelectedId(null); setIsCreating(false); resetForm() }}>CANCEL</Button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <Modal isOpen={editingLineId != null} onClose={() => setEditingLineId(null)} title="EDIT INGREDIENT" size="sm">
        {(() => {
          const li = lineItems.find((x) => (x._clientId ?? x.id ?? '') === editingLineId)
          return (
            <div className="space-y-4">
              <div>
                <label className="font-mono text-xs uppercase text-grey-light block mb-1">ITEM</label>
                <p className="font-mono text-xs uppercase text-white">{li?.inventoryItemName ?? li?.childRecipeName ?? '—'}</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-mono text-xs uppercase text-grey-light block mb-1">QTY</label>
                  <Input type="number" step="0.01" value={editLineQty} onChange={(e) => setEditLineQty(e.target.value)} />
                </div>
                <div>
                  <SearchSelect label="UNIT" value={editLineUomId} onChange={(next) => {
                    const li = lineItems.find((x) => (x._clientId ?? x.id ?? '') === editingLineId)
                    const oldUom = uoms.find((u) => u.id === editLineUomId)
                    const newUom = uoms.find((u) => u.id === next)
                    // Changing the unit converts the qty so the physical amount
                    // is preserved (1 CUP of flour → 132 G, not 1 G).
                    if (li && oldUom && newUom && oldUom.id !== newUom.id && li.inventoryItemId) {
                      const converted = convertQty(parseFloat(editLineQty) || 0, oldUom, newUom, {
                        densityGramsPerMl: li.inventoryItemDensity ?? null,
                        weightPerUnitGrams: li.inventoryItemWeightPerUnit ?? null,
                      })
                      if (converted != null) setEditLineQty(String(Math.round(converted * 100) / 100))
                    }
                    setEditLineUomId(next)
                  }}
                    options={uomOptionsFor(uoms, li?.inventoryItemId ? inventoryItems.find((i) => i.id === li.inventoryItemId) : undefined)} placeholder="UOM" />
                </div>
              </div>
              <div className="flex gap-2 pt-2">
                <Button onClick={saveLineEdit} disabled={!editLineUomId}>SAVE</Button>
                <Button variant="ghost" onClick={() => setEditingLineId(null)}>CANCEL</Button>
              </div>
            </div>
          )
        })()}
      </Modal>

      <Modal isOpen={showStockModal} onClose={() => setShowStockModal(false)} title="STOCK THIS RECIPE" size="sm">
        <div className="space-y-4">
          <p className="font-mono text-xs uppercase text-grey-light">
            CREATES OR REUSES A BACKING STOCK ITEM FOR {selectedRecipe?.name ?? 'THIS RECIPE'} IN MADE / PREP.
          </p>
          <div>
            <SearchSelect label="CATEGORY" value={stockCategoryId} onChange={setStockCategoryId}
              options={categories.map((c) => ({ value: c.id, label: c.name }))} placeholder="MADE / PREP" />
          </div>
          <div>
            <Input label="OPENING QTY" placeholder="OPENING QTY" type="number" min="0" step="1" value={stockTotalQty} onChange={(e) => setStockTotalQty(e.target.value)} />
          </div>
          <div>
            <Input label="COST PRICE (OPTIONAL)" placeholder="COST PRICE (OPTIONAL)" type="number" min="0" step="0.01" value={stockCostPrice} onChange={(e) => setStockCostPrice(e.target.value)} />
          </div>
          {stockError && <p className="font-mono text-xs uppercase text-danger">{stockError}</p>}
          <div className="flex gap-2 pt-2">
            <Button onClick={handleStockRecipe} disabled={stockSaving || !venueId}>
              {stockSaving ? 'STOCKING...' : 'STOCK'}
            </Button>
            <Button variant="ghost" onClick={() => setShowStockModal(false)}>CANCEL</Button>
          </div>
        </div>
      </Modal>

      <Modal isOpen={showAddIngredient} onClose={() => { setShowAddIngredient(false); setIngredientError(''); setNewIngredientName(''); setNewIngredientUomId(''); setNewIngredientCatId('') }} title="ADD INGREDIENT" size="sm">
        <div className="space-y-4">
          <div>
            <label className="font-mono text-xs uppercase text-grey-light block mb-1">NAME</label>
            <Input value={newIngredientName} onChange={(e) => setNewIngredientName(e.target.value.toUpperCase())} placeholder="INGREDIENT NAME" />
          </div>
          <div>
            <SearchSelect label="CATEGORY" value={newIngredientCatId} onChange={setNewIngredientCatId}
              options={categories.filter(c => c.tab === 'FOOD' || c.tab === 'BEVERAGE').map(c => ({ value: c.id, label: c.name }))} placeholder="SELECT CATEGORY" />
          </div>
          <div>
            <SearchSelect label="UNIT" value={newIngredientUomId} onChange={setNewIngredientUomId}
              options={uoms.map(u => ({ value: u.id, label: u.name }))} placeholder="SELECT UNIT" />
          </div>
          <div className="flex gap-2 pt-2">
            {ingredientError && <p className="font-mono text-xs uppercase text-danger self-center">{ingredientError}</p>}
            <Button onClick={handleAddIngredient} disabled={addingIngredient || !newIngredientName.trim() || !newIngredientUomId || !newIngredientCatId}>
              {addingIngredient ? 'CREATING...' : 'CREATE'}
            </Button>
            <Button variant="ghost" onClick={() => { setShowAddIngredient(false); setIngredientError(''); setNewIngredientName(''); setNewIngredientUomId(''); setNewIngredientCatId('') }}>CANCEL</Button>
          </div>
        </div>
      </Modal>

      {importOpen && (
        <ImportModal<RecipeImportValues>
          title="IMPORT RECIPES"
          prompt={buildRecipeImportPrompt()}
          existing={recipes.map((r) => ({ id: r.id, name: r.name }))}
          endpoint="/api/admin/import/recipes"
          venueId={venueId}
          fields={[
            { key: 'name', label: 'NAME' },
            { key: 'yieldQty', label: 'YIELD QTY', kind: 'number' },
            { key: 'yieldUnit', label: 'YIELD UNIT' },
            { key: 'prepTime', label: 'PREP TIME (MIN)', kind: 'number' },
            { key: 'instructions', label: 'INSTRUCTIONS', kind: 'textarea' },
          ]}
          parse={(text, existing) => {
            const parsed = parseRecipeImportAnswer(text)
            if ('error' in parsed) return parsed
            const matched = matchRecipeRows(parsed.rows, existing)
            return {
              ...parsed,
              rows: resolveRecipeImportRefs(matched, {
                items: inventoryItems.map((i) => ({
                  id: i.id,
                  name: i.name,
                  unit: i.unit,
                  densityGramsPerMl: i.densityGramsPerMl ?? null,
                  weightPerUnitGrams: i.weightPerUnitGrams ?? null,
                })),
                recipes: recipes.map((r) => ({ id: r.id, name: r.name, yieldUnitKind: r.yieldUnit?.kind ?? null })),
                uoms: uoms.map((u) => ({ id: u.id, name: u.name, baseUnit: u.baseUnit, conversionRatio: u.conversionRatio, kind: u.kind ?? null })),
                pantry: pantryRefs.map((p) => ({ id: p.id, name: p.name })),
              }),
            }
          }}
          renderSummary={(v) => ({
            title: v.name,
            meta: `${v.yieldQty} ${v.yieldUnit || '?'} · ${v.lines.length} LINE${v.lines.length === 1 ? '' : 'S'}`,
          })}
          renderRowControls={(row, patch) => (
            row.action === 'UPDATE' || row.action === 'REVIVE'
              ? (
                <label className="flex items-center gap-1 font-mono text-xs uppercase text-grey-light">
                  <input
                    type="checkbox"
                    checked={row.values.replaceLines}
                    onChange={(e) => patch({ replaceLines: e.target.checked })}
                    className="accent-white"
                  />
                  REPLACE LINES
                </label>
              )
              : null
          )}
          onClose={() => setImportOpen(false)}
          onImported={load}
        />
      )}

    </div>
  )
}
