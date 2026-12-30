'use client'

import { useEffect, useState, useRef } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { SearchSelect } from '@/components/ui/SearchSelect'
import { Modal } from '@/components/ui/Modal'
import { AllergenPicker } from '@/components/ui/AllergenPicker'
import { MenuItemServesEditor } from '@/components/admin/MenuItemServesEditor'
import { MenuItemOptionsEditor } from '@/components/admin/MenuItemOptionsEditor'
import { MenuItemDetailsModal } from '@/components/admin/MenuItemDetailsModal'
import { getActiveVenueId } from '@/lib/active-venue'
import { ImportModal } from '@/components/import/ImportModal'
import { buildMenuItemImportPrompt, matchMenuItemRows, parseMenuItemImportAnswer, type MenuItemImportValues } from '@/lib/import/menu-item'
import type { ImportExisting } from '@/lib/import/types'
import type { AllergenSource } from '@/lib/allergens'

interface Variation { name: string; price: number | string }

interface MenuItem {
  id: string; name: string; recipeId: string | null; price: number
  venueId?: string
  imageUrl: string | null; shortDescription: string | null; description: string | null; isActive: boolean
  dietaryInfo: string | null
  ledgerCategory?: string | null
  isVariable?: boolean
  variations?: Variation[] | null
  recipeAllergens?: AllergenSource[]
  recipe?: { id: string; name: string }
  sharedFromVenueName?: string
  sharedFromVenueId?: string
  sharedPriceOverride?: number | null
  menuItemVenueId?: string
  /** Outgoing targets this venue has shared the product to (#351). */
  sharedToVenueIds?: string[]
  /** Proven food-safety methods attached to this dish (#398). */
  foodSafetyMethods?: {
    id: string
    name: string
    methodType: string
    proven: boolean
    progress: number
    status: string
    label: string
    attention: boolean
  }[]
}

interface RecipeBrief { id: string; name: string }

export function MenuItemsClient({
  role = 'ADMIN',
  sessionVenueId = '',
  defaultVenueId,
  initialProductId = null,
}: {
  role?: string
  sessionVenueId?: string
  defaultVenueId?: string | null
  /** `?product=<id>` deep link from Settings → SWIFT POS → MENU LINKS (#465). */
  initialProductId?: string | null
} = {}) {
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  const venueParam = venueId ? `?venueId=${encodeURIComponent(venueId)}` : ''
  const [items, setItems] = useState<MenuItem[]>([])
  const [recipes, setRecipes] = useState<RecipeBrief[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const [saveError, setSaveError] = useState('')

  const [formName, setFormName] = useState('')
  const [formRecipeId, setFormRecipeId] = useState('')
  const [formPrice, setFormPrice] = useState('0')
  const [formDescription, setFormDescription] = useState('')
  const [formSharedPriceOverride, setFormSharedPriceOverride] = useState('')
  const [selectedIsShared, setSelectedIsShared] = useState(false)
  const [venueOptions, setVenueOptions] = useState<{ id: string; name: string }[]>([])
  const [shareVenueIds, setShareVenueIds] = useState<string[]>([])
  // The live outgoing targets as loaded (#351). Sent back only when the
  // selection actually changed, so a failed prefill can never POST [] and
  // silently revoke every share.
  const [prefilledShareVenueIds, setPrefilledShareVenueIds] = useState<string[]>([])

  const [formImageUrl, setFormImageUrl] = useState<string | null>(null)
  const [imageUploading, setImageUploading] = useState(false)
  const imageFileRef = useRef<HTMLInputElement | null>(null)
  const [formShortDescription, setFormShortDescription] = useState('')
  const [formDietaryInfo, setFormDietaryInfo] = useState('')
  const [formLedgerCategory, setFormLedgerCategory] = useState('')
  const [formInherited, setFormInherited] = useState<AllergenSource[]>([])
  const [formIsVariable, setFormIsVariable] = useState(false)
  const [formVariations, setFormVariations] = useState<Variation[]>([])
  const [previewImage, setPreviewImage] = useState<string | null>(null)
  const [servesOpen, setServesOpen] = useState(false)
  const [optionsTarget, setOptionsTarget] = useState<{ id: string; name: string } | null>(null)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [pendingProductId, setPendingProductId] = useState<string | null>(initialProductId)

  function resetForm() {
    setFormName(''); setFormRecipeId(''); setFormPrice('0')
    setFormDescription(''); setFormShortDescription(''); setFormDietaryInfo('')
    setFormLedgerCategory('')
    setFormInherited([]); setFormIsVariable(false); setFormVariations([])
    setFormSharedPriceOverride(''); setSelectedIsShared(false); setFormImageUrl(null)
    setShareVenueIds([]); setPrefilledShareVenueIds([])
    setServesOpen(false); setOptionsTarget(null); setDetailsOpen(false)
  }

  function populateForm(m: MenuItem) {
    setFormName(m.name); setFormRecipeId(m.recipeId ?? '')
    setFormPrice(String(m.sharedPriceOverride ?? m.price))
    setFormDescription(m.description ?? ''); setFormShortDescription(m.shortDescription ?? '')
    setFormDietaryInfo(m.dietaryInfo ?? '')
    setFormLedgerCategory(m.ledgerCategory ?? '')
    setFormInherited(m.recipeAllergens ?? [])
    setFormIsVariable(!!m.isVariable)
    setFormVariations(Array.isArray(m.variations) ? m.variations : [])
    setFormSharedPriceOverride(m.sharedPriceOverride != null ? String(m.sharedPriceOverride) : '')
    setSelectedIsShared(!!m.sharedFromVenueId)
    setFormImageUrl(m.imageUrl ?? null)
    const sharedTo = Array.isArray(m.sharedToVenueIds) ? m.sharedToVenueIds : []
    setShareVenueIds(sharedTo)
    setPrefilledShareVenueIds(sharedTo)
  }

  function addVariation() {
    setFormVariations((prev) => [...prev, { name: '', price: '' }])
  }

  function updateVariation(index: number, key: 'name' | 'price', value: string) {
    setFormVariations((prev) => prev.map((v, i) => (i === index ? { ...v, [key]: value } : v)))
  }

  function removeVariation(index: number) {
    setFormVariations((prev) => prev.filter((_, i) => i !== index))
  }

  async function uploadImage(file: File) {
    setImageUploading(true)
    const form = new FormData()
    form.append('file', file)
    const r = await fetch('/api/admin/upload', { method: 'POST', body: form })
    setImageUploading(false)
    if (r.ok) {
      const data = await r.json()
      setFormImageUrl(data.url)
    }
  }

  async function load() {
    setLoading(true)
    const [mRes, rRes, vRes] = await Promise.all([
      fetch(`/api/admin/menu-items${venueParam}`),
      fetch(`/api/admin/recipes${venueParam}`),
      fetch('/api/admin/venues'),
    ])
    if (mRes.ok) setItems(await mRes.json())
    if (rRes.ok) {
      const prs = await rRes.json()
      setRecipes(Array.isArray(prs) ? prs.map((r: any) => ({ id: r.id, name: r.name })) : [])
    }
    if (vRes.ok) {
      const vs = await vRes.json()
      if (Array.isArray(vs)) setVenueOptions(vs.map((v: { id: string; name: string }) => ({ id: v.id, name: v.name })))
    }
    setLoading(false)
  }

  useEffect(() => { load() }, [venueId])

  useEffect(() => {
    setPendingProductId(initialProductId)
  }, [initialProductId])

  // Deep link from MENU LINKS (#465): select the product once the list loads.
  useEffect(() => {
    if (!pendingProductId || loading) return
    const match = items.find((m) => m.id === pendingProductId)
    setPendingProductId(null)
    if (match) {
      setIsCreating(false)
      setSelectedId(match.id)
    }
  }, [pendingProductId, loading, items])

  useEffect(() => {
    if (selectedId && !isCreating) {
      const m = items.find((x) => x.id === selectedId)
      if (m) populateForm(m)
    }
  }, [selectedId])

  const ledgerCategories = Array.from(
    new Set(
      items
        .map((m) => m.ledgerCategory?.trim().toUpperCase() ?? '')
        .filter((name) => name.length > 0),
    ),
  ).sort()

  const selectedItem = selectedId ? items.find((x) => x.id === selectedId) : undefined
  const shareSourceVenueId = (isCreating ? venueId : selectedItem?.venueId) ?? venueId
  const shareOptions = venueOptions.filter((v) => v.id !== shareSourceVenueId)
  const canEditShares = !selectedIsShared && (isCreating || !!selectedId) && shareOptions.length > 0

  function toggleShare(id: string, on: boolean) {
    // Removing an existing outgoing share is destructive: the receiving venue's
    // menu lines go with it and a re-share does not restore them.
    if (!on && !isCreating && prefilledShareVenueIds.includes(id)) {
      const venueName = venueOptions.find((v) => v.id === id)?.name ?? 'THIS VENUE'
      if (!confirm(`STOP SHARING ${formName || 'THIS PRODUCT'} WITH ${venueName}? THEIR MENU LINES ARE REMOVED, AND RE-SHARING WILL NOT RESTORE THEM.`)) return
    }
    setShareVenueIds((ids) => (on ? [...new Set([...ids, id])] : ids.filter((x) => x !== id)))
  }

  async function handleSave() {
    if (!formName.trim()) return

    // For shared items, just update the price override
    if (selectedIsShared && selectedId) {
      const shared = items.find((x) => x.id === selectedId)
      if (shared?.menuItemVenueId) {
        await fetch(`/api/admin/menu-item-venues/${shared.menuItemVenueId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ priceOverride: formSharedPriceOverride ? parseFloat(formSharedPriceOverride) : null }),
        })
      }
      setSelectedId(null); resetForm(); load()
      return
    }

    const body = {
      name: formName.trim().toUpperCase(),
      recipeId: formRecipeId || null,
      price: parseFloat(formPrice) || 0,
      imageUrl: formImageUrl || null,
      shortDescription: formShortDescription || null,
      description: formDescription || null,
      dietaryInfo: formDietaryInfo || null,
      ledgerCategory: formLedgerCategory.trim() || null,
      isVariable: formIsVariable,
      variations: formVariations.length > 0 ? formVariations : null,
      ...(venueId ? { venueId } : {}),
      ...(isCreating && shareVenueIds.length > 0 ? { sharedVenueIds: shareVenueIds } : {}),
      // Only when the selection changed — an unchanged save must not re-grant
      // (that clears a receiver's mute) or revoke anything.
      ...(!isCreating && selectedId && !sameVenueSet(shareVenueIds, prefilledShareVenueIds)
        ? { sharedVenueIds: shareVenueIds }
        : {}),
    }
    setSaveError('')
    if (isCreating) {
      const r = await fetch('/api/admin/menu-items', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      if (!r.ok) {
        const d = await r.json().catch(() => ({}))
        setSaveError(String(d.error ?? 'SAVE FAILED').toUpperCase())
        return
      }
    } else if (selectedId) {
      const r = await fetch(`/api/admin/menu-items/${selectedId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      if (!r.ok) {
        const d = await r.json().catch(() => ({}))
        setSaveError(String(d.error ?? 'SAVE FAILED').toUpperCase())
        return
      }
    }
    setSelectedId(null); setIsCreating(false); resetForm(); setSaveError(''); load()
  }

  async function handleDelete() {
    if (!selectedId) return
    if (!confirm('Delete this menu item?')) return
    await fetch(`/api/admin/menu-items/${selectedId}`, { method: 'DELETE' })
    setSelectedId(null); resetForm(); load()
  }

  // #319: a real soft revoke of this incoming product share. The owner's product
  // survives; the row is revived if they share it again.
  async function handleRevokeShare() {
    if (!selectedId) return
    const shared = items.find((x) => x.id === selectedId)
    if (!shared?.menuItemVenueId) return
    if (!confirm(`Stop receiving "${shared.name}" from ${shared.sharedFromVenueName ?? 'the source venue'}?`)) return
    const res = await fetch(`/api/admin/menu-item-venues/${shared.menuItemVenueId}`, { method: 'DELETE' })
    if (!res.ok) {
      const d = await res.json().catch(() => ({}))
      setSaveError(String(d.error ?? 'REVOKE FAILED').toUpperCase())
      return
    }
    setSelectedId(null); resetForm(); load()
  }

  if (loading) {
    return <div className="flex items-center justify-center h-64"><p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p></div>
  }

  return (
    <div className="space-y-4">
      <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">MENU ITEMS</h1>
      {saveError && <p className="font-mono text-xs uppercase text-danger">{saveError}</p>}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-3">
          <div className="border border-grey-mid p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-mono text-xs font-bold text-white uppercase">ITEMS ({items.length})</h2>
              <div className="flex items-center gap-1">
                <Button size="sm" variant="ghost" onClick={() => setImportOpen(true)} disabled={!venueId} title={!venueId ? 'SELECT A VENUE IN THE LEFT PANEL' : undefined}>⬆ IMPORT</Button>
                <Button size="sm" onClick={() => { setSelectedId(null); setIsCreating(true); resetForm() }} disabled={!venueId} title={!venueId ? 'SELECT A VENUE IN THE LEFT PANEL' : undefined}>+ ADD</Button>
              </div>
            </div>
            <div className="space-y-0.5 max-h-[65vh] overflow-y-auto">
              {items.map((m) => (
                <div key={m.id} className={`flex items-stretch border ${selectedId === m.id && !isCreating ? 'border-white' : 'border-transparent hover:border-grey-mid'}`}>
                  <button onClick={() => { setIsCreating(false); setSelectedId(m.id) }}
                    className={`flex-1 min-w-0 text-left px-2 py-1.5 font-mono text-xs uppercase ${selectedId === m.id && !isCreating ? 'text-white' : 'text-grey-light hover:text-white'}`}>
                    <span className="block truncate">
                      {m.name}
                      {m.sharedFromVenueName && (
                        <span className="ml-1 font-mono text-xs text-info normal-case">(SHARED FROM {m.sharedFromVenueName})</span>
                      )}
                    </span>
                    <span className="block text-xs text-grey-light normal-case">
                      ${(m.sharedPriceOverride ?? m.price).toFixed(2)} · {m.recipe?.name ?? 'NO RECIPE'}
                    </span>
                    {(m.foodSafetyMethods?.length ?? 0) > 0 && (
                      <span className="block text-2xs uppercase normal-case">
                        <span className="text-grey-light">SAFE: </span>
                        <span
                          className={
                            m.foodSafetyMethods!.some((fm) => fm.attention)
                              ? 'text-warning'
                              : m.foodSafetyMethods!.every((fm) => fm.proven)
                                ? 'text-success'
                                : 'text-grey-light'
                          }
                        >
                          {m.foodSafetyMethods!.filter((fm) => fm.proven).length}/{m.foodSafetyMethods!.length} PROVEN
                          {m.foodSafetyMethods!.some((fm) => fm.attention) ? ' · DUE WEEKLY' : ''}
                        </span>
                      </span>
                    )}
                  </button>
                  {!m.sharedFromVenueId && (
                    <button
                      type="button"
                      onClick={() => setOptionsTarget({ id: m.id, name: m.name })}
                      className="shrink-0 border-l border-grey-mid px-2 py-1 font-mono text-2xs uppercase text-grey-light hover:text-white"
                      title="Customer choices and modifiers"
                    >
                      OPTIONS
                    </button>
                  )}
                </div>
              ))}
              {items.length === 0 && <p className="font-mono text-xs text-grey-light px-2 py-1">No menu items yet.</p>}
            </div>
          </div>
        </div>

        <div className="lg:col-span-9">
          <div className="border border-grey-mid p-4 space-y-4">
            {(!selectedId && !isCreating) ? (
              <p className="font-mono text-xs text-grey-light uppercase">SELECT AN ITEM OR CLICK + ADD</p>
            ) : (
              <>
                <h2 className="font-mono text-xs uppercase text-grey-light tracking-wider">
                  {isCreating ? 'NEW MENU ITEM' : 'PROPERTIES'}
                </h2>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">NAME</label>
                    <Input value={formName} onChange={(e) => setFormName(e.target.value.toUpperCase())} disabled={selectedIsShared} placeholder="MENU ITEM NAME" />
                  </div>
                  <div>
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">
                      {selectedIsShared ? 'SOURCE PRICE (READ ONLY)' : 'PRICE'}
                    </label>
                    <Input type="number" step="0.01" value={formPrice} onChange={(e) => setFormPrice(e.target.value)} disabled={selectedIsShared} />
                  </div>
                  {selectedIsShared && (
                    <div>
                      <label className="font-mono text-xs uppercase text-info block mb-1">PRICE OVERRIDE</label>
                      <Input type="number" step="0.01" value={formSharedPriceOverride} onChange={(e) => setFormSharedPriceOverride(e.target.value)} placeholder="LEAVE BLANK FOR SOURCE PRICE" />
                    </div>
                  )}
                  <div className="md:col-span-2">
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">
                      LEDGER CATEGORY{selectedIsShared ? ' (SOURCE OWNED)' : ''}
                    </label>
                    <input
                      aria-label="LEDGER CATEGORY"
                      list={!selectedIsShared && ledgerCategories.length > 0 ? 'menu-item-ledger-categories' : undefined}
                      value={formLedgerCategory}
                      onChange={(e) => setFormLedgerCategory(e.target.value.toUpperCase())}
                      disabled={selectedIsShared}
                      placeholder="e.g. BAIT"
                      className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white placeholder:text-grey-light disabled:opacity-40"
                    />
                    {!selectedIsShared && ledgerCategories.length > 0 && (
                      <datalist id="menu-item-ledger-categories">
                        {ledgerCategories.map((category) => (
                          <option key={category} value={category} />
                        ))}
                      </datalist>
                    )}
                    <p className="font-mono text-2xs uppercase text-grey-light leading-tight mt-1">
                      {selectedIsShared
                        ? 'SET ON THE SOURCE VENUE — RECEIVING VENUES SEE ITS GROUPING.'
                        : 'FREE-TEXT FINANCIAL / BUDGET GROUP FOR THE SALES BY LEDGER CATEGORY ROLLUP. OVERALL SALES ARE UNCHANGED.'}
                    </p>
                  </div>
                  {canEditShares && (
                    <div className="md:col-span-2 border border-grey-mid p-3">
                      <label className="font-mono text-xs uppercase text-grey-light block mb-2">
                        SHARE TO VENUES ({shareVenueIds.length}) - THE SOURCE MUST HAVE PRODUCTS SHARING ON
                      </label>
                      {!isCreating && (
                        <p className="font-mono text-2xs uppercase text-grey-light mb-2">
                          UNTICKING REVOKES THE SHARE. THEIR MENU LINES ARE REMOVED, AND RE-SHARING WILL NOT RESTORE THEM.
                        </p>
                      )}
                      <div className="flex flex-wrap gap-2">
                        {shareOptions.map((v) => {
                          const on = shareVenueIds.includes(v.id)
                          return (
                            <button
                              key={v.id}
                              type="button"
                              aria-pressed={on}
                              onClick={() => toggleShare(v.id, !on)}
                              className={`font-mono text-xs uppercase px-2 py-1 border ${on ? 'border-success text-success' : 'border-grey-mid text-grey-light'}`}
                            >
                              {v.name}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}
                  <div className="md:col-span-2">
                    <SearchSelect label="ATTACH RECIPE (OPTIONAL)" value={formRecipeId} onChange={setFormRecipeId} disabled={selectedIsShared}
                      options={recipes.map((r) => ({ value: r.id, label: r.name }))} placeholder="NO RECIPE" />
                  </div>
                </div>

                {!selectedIsShared && (
                  <AllergenPicker
                    label="ALLERGENS"
                    value={formDietaryInfo}
                    onChange={setFormDietaryInfo}
                    inherited={formInherited}
                  />
                )}

                {!selectedIsShared && (
                  <div className="border border-grey-mid p-3 space-y-2">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={formIsVariable} onChange={(e) => { setFormIsVariable(e.target.checked); if (!e.target.checked) setFormVariations([]) }}
                        className="bg-black border border-grey-mid accent-white" />
                      <span className="font-mono text-xs uppercase text-white">VARIABLE PRODUCT (SIZES)</span>
                    </label>
                    {formIsVariable && (
                      <div className="space-y-2">
                        {formVariations.map((v, i) => (
                          <div key={i} className="flex items-center gap-2">
                            <input value={v.name} onChange={(e) => updateVariation(i, 'name', e.target.value.toUpperCase())}
                              placeholder="e.g. SMALL"
                              className="w-32 bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white placeholder:text-grey-light" />
                            <span className="font-mono text-xs text-grey-light">$</span>
                            <input type="number" step="0.01" value={v.price} onChange={(e) => updateVariation(i, 'price', e.target.value)}
                              placeholder="0.00"
                              className="w-24 bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white placeholder:text-grey-light text-right" />
                            <button type="button" onClick={() => removeVariation(i)}
                              className="text-grey-light hover:text-danger font-mono text-xs">X</button>
                          </div>
                        ))}
                        <button type="button" onClick={addVariation}
                          className="font-mono text-xs uppercase text-info hover:text-white">
                          + ADD SIZE
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {!selectedIsShared && (
                  <div>
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">SHORT DESCRIPTION</label>
                    <textarea value={formShortDescription} onChange={(e) => setFormShortDescription(e.target.value)}
                      placeholder="BRIEF EXCERPT FOR PRODUCT LISTING..."
                      rows={3}
                      className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white placeholder:text-grey-light resize-y" />
                  </div>
                )}

                {!selectedIsShared && (
                  <div>
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">DESCRIPTION</label>
                    <Input value={formDescription} onChange={(e) => setFormDescription(e.target.value)} placeholder="DESCRIPTION" />
                  </div>
                )}

                {!selectedIsShared && (
                  <div>
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">PRODUCT IMAGE</label>
                    <div className="flex items-center gap-2" onPaste={(e) => {
                      const items = e.clipboardData?.items
                      if (items) {
                        for (const item of Array.from(items)) {
                          if (item.type.startsWith('image/')) {
                            const file = item.getAsFile()
                            if (file) uploadImage(file)
                            break
                          }
                        }
                      }
                    }}>
                      <input ref={imageFileRef} type="file" accept="image/*" className="hidden"
                        onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadImage(f) }} />
                      <button type="button" onClick={() => imageFileRef.current?.click()}
                        className="font-mono text-xs uppercase border border-grey-mid px-3 py-1.5 text-grey-light hover:border-white hover:text-white transition-colors">
                        {imageUploading ? 'UPLOADING_' : formImageUrl ? 'REPLACE IMAGE' : 'ADD IMAGE'}
                      </button>
                      <span className="font-mono text-xs text-grey-light/50 hidden sm:inline">OR PASTE (CTRL+V)</span>
                      {formImageUrl && (
                        <>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={formImageUrl} alt="product" className="h-10 w-10 object-cover border border-grey-mid cursor-pointer" onClick={() => setPreviewImage(formImageUrl)} />
                          <button type="button" onClick={() => setFormImageUrl(null)}
                            className="font-mono text-xs uppercase text-grey-light hover:text-danger transition-colors">
                            REMOVE
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {!isCreating && selectedId && (selectedItem?.foodSafetyMethods?.length ?? 0) > 0 && (
                  <div className="border border-grey-mid p-3 space-y-1.5">
                    <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">PROVEN METHODS</h3>
                    {selectedItem!.foodSafetyMethods!.map((method) => (
                      <div key={method.id} className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-mono text-xs uppercase text-white">{method.name}</span>
                        <span className="font-mono text-2xs uppercase text-grey-light">
                          {method.progress}/3 ·{' '}
                          <span
                            className={
                              method.attention
                                ? 'text-warning'
                                : method.proven
                                  ? (method.status === 'DUE_WEEKLY' ? 'text-warning' : 'text-success')
                                  : 'text-grey-light'
                            }
                          >
                            {method.proven
                              ? method.status === 'DUE_WEEKLY' ? 'DUE WEEKLY' : 'PROVEN'
                              : 'NOT YET PROVEN'}
                          </span>
                        </span>
                      </div>
                    ))}
                    <a
                      href="/admin/compliance?tab=methods"
                      className="inline-block font-mono text-2xs uppercase text-grey-light hover:text-white underline"
                    >
                      MANAGE IN COMPLIANCE → PROVEN METHODS
                    </a>
                  </div>
                )}

                <div className="border-t border-grey-mid pt-3 flex items-center gap-2 flex-wrap">
                  <Button onClick={handleSave} disabled={!formName.trim() || !venueId}>{selectedIsShared ? 'SAVE OVERRIDE' : 'SAVE'}</Button>
                  {selectedIsShared && selectedId && (
                    <Button variant="danger" size="sm" onClick={handleRevokeShare}>REVOKE SHARE</Button>
                  )}
                  {!isCreating && selectedId && !selectedIsShared && (
                    <>
                      <Button variant="ghost" size="sm" onClick={() => setServesOpen(true)}>ITEM LINKS (SERVES)</Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setOptionsTarget({ id: selectedId, name: formName || selectedItem?.name || '' })}
                      >
                        OPTIONS
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setDetailsOpen(true)}>PRODUCT INFO</Button>
                      <Button variant="danger" size="sm" onClick={handleDelete}>DELETE</Button>
                    </>
                  )}
                  <Button variant="ghost" size="sm" onClick={() => { setSelectedId(null); setIsCreating(false); resetForm() }}>CANCEL</Button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {servesOpen && selectedId && (
        <Modal isOpen onClose={() => setServesOpen(false)} title={`ITEM LINKS — ${formName}`} size="lg">
          <MenuItemServesEditor menuItemId={selectedId} menuItemName={formName} venueId={venueId} onSaved={load} />
        </Modal>
      )}
      {optionsTarget && (
        <Modal isOpen onClose={() => setOptionsTarget(null)} title={`OPTIONS — ${optionsTarget.name}`} size="lg">
          <MenuItemOptionsEditor
            menuItemId={optionsTarget.id}
            menuItemName={optionsTarget.name}
            onSaved={load}
          />
        </Modal>
      )}
      {detailsOpen && selectedId && (
        <MenuItemDetailsModal
          menuItemId={selectedId}
          menuItemName={formName}
          venueId={venueId}
          readOnly={selectedIsShared}
          ledgerCategories={ledgerCategories}
          onClose={() => setDetailsOpen(false)}
          onSaved={load}
        />
      )}
      {importOpen && (
        <ImportModal<MenuItemImportValues>
          title="IMPORT MENU ITEMS"
          prompt={buildMenuItemImportPrompt()}
          existing={items.map((i): ImportExisting => ({ id: i.id, name: i.name }))}
          endpoint="/api/admin/import/menu-items"
          venueId={venueId}
          fields={[
            { key: 'name', label: 'NAME' },
            { key: 'price', label: 'PRICE', kind: 'number' },
            { key: 'description', label: 'DESCRIPTION', kind: 'textarea' },
          ]}
          parse={(text, existing) => {
            const parsed = parseMenuItemImportAnswer(text)
            return 'error' in parsed ? parsed : { ...parsed, rows: matchMenuItemRows(parsed.rows, existing) }
          }}
          onClose={() => setImportOpen(false)}
          onImported={load}
        />
      )}

      <Modal isOpen={previewImage != null} onClose={() => setPreviewImage(null)} title="" size="lg">
        {previewImage && (
          <img src={previewImage} alt="Product preview" className="w-full border border-grey-mid" />
        )}
      </Modal>
    </div>
  )
}

/** Order-insensitive comparison for the product's outgoing share targets. */
function sameVenueSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(b)
  return a.every((id) => set.has(id))
}
