'use client'

// The menu builder — groups of items on the left, a live plain-text preview on
// the right. A line is a product (sizes read from MenuItem.variations, shared
// across menus) or a stock item (sizes carried on the line). See MENUS.md.
//
// The item list is a flat, drag-reorderable list grouped under headers: drag a
// row up/down to reorder, or onto a group header to re-file it. Each row shows
// its list prices and COGS against the ex-GST price; EDIT opens a focused popup.

import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Modal } from '@/components/ui/Modal'
import { pushToast } from '@/components/ui/Toast'
import { MenuPreview } from '@/components/admin/MenuPreview'
import { MenuLineEditor } from '@/components/admin/MenuLineEditor'
import { MenuItemOptionsEditor } from '@/components/admin/MenuItemOptionsEditor'
import { cleanSizes, variationSizes, formatSizePrice, type MenuShape, type ShapedMenuLine, type MenuLineDraft, type MenuGroupDraft } from '@/lib/menu-lines'
import { normaliseOptionGroups, type MenuOptionGroup } from '@/lib/menu-options'
import { priceExGst, grossMarginPct, type CogsResult } from '@/lib/menu-cogs'
import { fromMinutes, venueNow } from '@/lib/availability'
import { DAY_LABELS } from '@/lib/checklist-activation'
import { dayOfWeekForDate } from '@/lib/service-schedule'
import {
  describeMenuServing,
  describeNextMenuServing,
  isMenuServedAt,
  validateServingWindows,
  type MenuServingWindowLike,
} from '@/lib/menu-availability'

export interface MenuOptionProduct {
  id: string
  name: string
  price: number
  imageUrl: string | null
  dietaryInfo: string | null
  isActive: boolean
  variations: unknown
  optionGroups?: MenuOptionGroup[]
}

export interface MenuOptionStock {
  id: string
  name: string
  unit: string
  category: { name: string; tab: string | null } | null
}

const uid = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `k${Math.random().toString(36).slice(2)}`)

function toDraftLine(l: ShapedMenuLine, key: string): MenuLineDraft {
  return {
    key,
    id: l.id,
    kind: l.kind,
    menuItemId: l.menuItemId ?? undefined,
    inventoryItemId: l.inventoryItemId ?? undefined,
    groupKey: l.groupId,
    name: l.name,
    price: l.price,
    dietaryInfo: l.dietaryInfo ?? null,
    isActive: l.isActive,
    unit: l.unit,
    sizes: l.sizes,
    sizesDirty: false,
    options: l.options ?? [],
    minQty: l.minQty != null ? String(l.minQty) : '',
    maxQty: l.maxQty != null ? String(l.maxQty) : '',
  }
}

const SERVING_DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]

type ServingWindowDraft = { dayOfWeek: number; fromTime: string; toTime: string }

function sortServingRows(rows: ServingWindowDraft[]): ServingWindowDraft[] {
  return [...rows].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.fromTime.localeCompare(b.fromTime))
}

function cleanServingDrafts(rows: ServingWindowDraft[]): MenuServingWindowLike[] {
  return rows.map((w) => ({
    dayOfWeek: w.dayOfWeek,
    fromTime: w.fromTime,
    toTime: w.toTime || null,
  }))
}

/** Pick a fromTime not already used on that day (preferred slots first). */
function uniqueServingFromTime(used: ReadonlySet<string>, preferred: readonly string[]): string {
  for (const t of preferred) if (!used.has(t)) return t
  for (let mins = 0; mins < 24 * 60; mins++) {
    const t = `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`
    if (!used.has(t)) return t
  }
  return '08:00'
}

export function MenuBuilder({
  menu,
  venueId,
  venueTimezone,
  venueName,
  products,
  inventory,
  onClose,
  onSaved,
  onOpenServes,
  canViewGuides = true,
  canCreateGuides = true,
  hasReferenceTable = true,
  onOpenReferenceTable,
}: {
  menu: MenuShape | null
  venueId: string
  venueTimezone?: string | null
  venueName?: string | null
  products: MenuOptionProduct[]
  inventory: MenuOptionStock[]
  onClose: () => void
  onSaved: () => void
  onOpenServes: (line: { id: string; name: string }) => void
  /** Hide the playbook shortcut for a restricted manager without the grant. */
  canViewGuides?: boolean
  /** Without CREATE a view-only manager must not be sent to a prefilled new table. */
  canCreateGuides?: boolean
  /** True when this menu already has a product-reference table (openable read-only). */
  hasReferenceTable?: boolean
  /** Set on a saved menu — jumps to its product-reference table (or a prefilled new one). */
  onOpenReferenceTable?: (menuId: string) => void
}) {
  const isNew = !menu
  const [name, setName] = useState(menu?.name ?? '')
  const [description, setDescription] = useState(menu?.description ?? '')
  const [paxEnabled, setPaxEnabled] = useState(!!menu && (menu.minPax != null || menu.maxPax != null))
  const [minPax, setMinPax] = useState(menu?.minPax?.toString() ?? '')
  const [maxPax, setMaxPax] = useState(menu?.maxPax?.toString() ?? '')
  const [perPerson, setPerPerson] = useState(menu?.pricingMode === 'PER_PERSON')
  const [pricePerPerson, setPricePerPerson] = useState(menu?.pricePerPerson?.toString() ?? '')
  const [isActive, setIsActive] = useState(menu?.isActive ?? true)
  const [servingAlways, setServingAlways] = useState(!(menu?.servingWindows?.length))
  const [servingWindows, setServingWindows] = useState<ServingWindowDraft[]>(() =>
    (menu?.servingWindows ?? []).map((w) => ({
      dayOfWeek: w.dayOfWeek,
      fromTime: w.fromTime,
      toTime: w.toTime ?? '',
    })),
  )

  const [groups, setGroups] = useState<MenuGroupDraft[]>(() =>
    (menu?.groups ?? []).map((g) => ({
      key: g.id,
      id: g.id,
      name: g.name,
      minSelect: g.minSelect ?? null,
      maxSelect: g.maxSelect ?? null,
    })),
  )
  const [lines, setLines] = useState<MenuLineDraft[]>(() => (menu?.items ?? []).map((l) => toDraftLine(l, uid())))

  const [search, setSearch] = useState('')
  const [addGroupKey, setAddGroupKey] = useState<string | null>(groups[0]?.key ?? null)
  const [saving, setSaving] = useState(false)
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [optionsLine, setOptionsLine] = useState<{ menuItemId: string; name: string; options: MenuOptionGroup[] } | null>(null)
  const [dragKey, setDragKey] = useState<string | null>(null)
  const [cogs, setCogs] = useState<Record<string, CogsResult | null>>({})

  const groupOptions = [{ value: '', label: 'NO GROUP' }, ...groups.map((g) => ({ value: g.key, label: g.name || 'UNTITLED' }))]

  const results = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return { products: [] as MenuOptionProduct[], inventory: [] as MenuOptionStock[] }
    const addedProduct = new Set(lines.map((l) => l.menuItemId).filter(Boolean))
    const addedStock = new Set(lines.map((l) => l.inventoryItemId).filter(Boolean))
    return {
      products: products.filter((p) => !addedProduct.has(p.id) && p.name.toLowerCase().includes(q)).slice(0, 6),
      inventory: inventory.filter((i) => !addedStock.has(i.id) && i.name.toLowerCase().includes(q)).slice(0, 6),
    }
  }, [search, products, inventory, lines])

  // COGS is fetched lazily for the distinct products in the draft — only when
  // that set changes, not on every keystroke.
  const cogsKey = useMemo(
    () => [...new Set(lines.map((l) => l.menuItemId).filter((x): x is string => !!x))].sort().join(','),
    [lines],
  )
  useEffect(() => {
    const ids = cogsKey ? cogsKey.split(',') : []
    if (ids.length === 0) { setCogs({}); return }
    let alive = true
    fetch('/api/admin/menus/cogs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ menuItemIds: ids, ...(venueId ? { venueId } : {}) }),
    })
      .then((r) => (r.ok ? r.json() : { cogs: {} }))
      .then((d) => { if (alive) setCogs((d.cogs ?? {}) as Record<string, CogsResult | null>) })
      .catch(() => { /* COGS is best-effort */ })
    return () => { alive = false }
  }, [cogsKey, venueId])

  function toggleServingDay(dow: number) {
    setServingWindows((prev) => {
      if (prev.some((w) => w.dayOfWeek === dow)) {
        return prev.filter((w) => w.dayOfWeek !== dow)
      }
      const used = new Set(prev.filter((w) => w.dayOfWeek === dow).map((w) => w.fromTime))
      const fromTime = uniqueServingFromTime(used, ['08:00'])
      return sortServingRows([...prev, { dayOfWeek: dow, fromTime, toTime: '' }])
    })
  }
  function addServingWindow(dow: number) {
    setServingWindows((prev) => {
      const used = new Set(prev.filter((w) => w.dayOfWeek === dow).map((w) => w.fromTime))
      const fromTime = uniqueServingFromTime(used, ['17:00', '12:00', '08:00'])
      return sortServingRows([...prev, { dayOfWeek: dow, fromTime, toTime: '' }])
    })
  }
  function updateServingWindow(index: number, patch: Partial<ServingWindowDraft>) {
    setServingWindows((prev) => prev.map((w, i) => (i === index ? { ...w, ...patch } : w)))
  }
  function removeServingWindow(index: number) {
    setServingWindows((prev) => prev.filter((_, i) => i !== index))
  }

  function addGroup() {
    setGroups((g) => [...g, { key: uid(), name: '' }])
  }
  function patchGroup(key: string, patch: Partial<MenuGroupDraft>) {
    setGroups((g) => g.map((x) => (x.key === key ? { ...x, ...patch } : x)))
  }
  function moveGroup(i: number, dir: -1 | 1) {
    setGroups((g) => {
      const next = [...g]
      const j = i + dir
      if (j < 0 || j >= next.length) return g
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })
  }
  function removeGroup(key: string) {
    setGroups((g) => g.filter((x) => x.key !== key))
    setLines((l) => l.map((x) => (x.groupKey === key ? { ...x, groupKey: null } : x)))
  }

  function addProduct(p: MenuOptionProduct) {
    setLines((l) => [
      ...l,
      {
        key: uid(),
        kind: 'PRODUCT',
        menuItemId: p.id,
        groupKey: addGroupKey,
        name: p.name,
        price: p.price,
        dietaryInfo: p.dietaryInfo,
        isActive: p.isActive,
        unit: null,
        sizes: variationSizes(p.variations),
        sizesDirty: false,
        options: normaliseOptionGroups(p.optionGroups),
        minQty: '',
        maxQty: '',
      },
    ])
    setSearch('')
  }

  function addStock(s: MenuOptionStock) {
    setLines((l) => [
      ...l,
      {
        key: uid(),
        kind: 'STOCK',
        inventoryItemId: s.id,
        groupKey: addGroupKey,
        name: s.name,
        price: null,
        dietaryInfo: null,
        isActive: true,
        unit: s.unit,
        sizes: [],
        sizesDirty: false,
        options: [],
        minQty: '',
        maxQty: '',
      },
    ])
    setSearch('')
  }

  function patchLine(key: string, patch: Partial<MenuLineDraft>) {
    setLines((l) => l.map((x) => (x.key === key ? { ...x, ...patch } : x)))
  }
  function removeLine(key: string) {
    setLines((l) => l.filter((x) => x.key !== key))
  }
  function openOptions(line: MenuLineDraft) {
    if (!line.menuItemId) return
    setEditingKey(null)
    setOptionsLine({ menuItemId: line.menuItemId, name: line.name, options: line.options })
  }

  // Drop a line just before/after another — adopting the target's group.
  function dropOnLine(targetKey: string, before: boolean) {
    if (!dragKey || dragKey === targetKey) { setDragKey(null); return }
    setLines((prev) => {
      const from = prev.findIndex((l) => l.key === dragKey)
      const target = prev.find((l) => l.key === targetKey)
      if (from < 0 || !target) return prev
      const next = [...prev]
      const [moved] = next.splice(from, 1)
      const movedLine: MenuLineDraft = { ...moved, groupKey: target.groupKey }
      let to = next.findIndex((l) => l.key === targetKey)
      if (!before) to += 1
      next.splice(to, 0, movedLine)
      return next
    })
    setDragKey(null)
  }

  // Drop onto a group header — re-file into that group (appended at the end).
  function dropOnGroup(groupKey: string | null) {
    if (!dragKey) return
    setLines((prev) => {
      const from = prev.findIndex((l) => l.key === dragKey)
      if (from < 0) return prev
      const next = [...prev]
      const [moved] = next.splice(from, 1)
      next.push({ ...moved, groupKey })
      return next
    })
    setDragKey(null)
  }

  async function save() {
    const trimmed = name.toUpperCase().trim()
    if (!trimmed) {
      pushToast('MENU NAME IS REQUIRED', 'error')
      return
    }
    const min = paxEnabled && minPax !== '' ? parseInt(minPax, 10) : null
    const max = paxEnabled && maxPax !== '' ? parseInt(maxPax, 10) : null
    if (min != null && max != null && min > max) {
      pushToast('MIN PAX CANNOT EXCEED MAX PAX', 'error')
      return
    }
    if (groups.some((g) => (g.minSelect != null && g.minSelect < 0) || (g.maxSelect != null && g.maxSelect < 0))) {
      pushToast('GROUP MIN/MAX SELECT CANNOT BE NEGATIVE', 'error')
      return
    }
    if (perPerson && pricePerPerson !== '' && (parseFloat(pricePerPerson) || 0) < 0) {
      pushToast('PRICE PER PERSON CANNOT BE NEGATIVE', 'error')
      return
    }
    const servingPayload = servingAlways ? [] : cleanServingDrafts(servingWindows)
    if (!servingAlways) {
      const checked = validateServingWindows(servingPayload)
      if (!checked.ok) {
        pushToast((checked.error ?? 'CHECK SERVING HOURS').toUpperCase(), 'error')
        return
      }
    }

    setSaving(true)
    const groupsPayload = groups.map((g, i) => ({
      id: g.id,
      _clientId: g.key,
      name: g.name.toUpperCase().trim(),
      sortOrder: i,
      minSelect: g.minSelect ?? null,
      maxSelect: g.maxSelect ?? null,
    }))
    const itemsPayload = lines.map((l, i) => {
      const group = groups.find((g) => g.key === l.groupKey)
      return {
        id: l.id,
        menuItemId: l.menuItemId,
        inventoryItemId: l.inventoryItemId,
        groupId: group ? group.id ?? group.key : null,
        minQty: l.minQty === '' ? null : l.minQty,
        maxQty: l.maxQty === '' ? null : l.maxQty,
        sizeOptions: l.kind === 'STOCK' ? cleanSizes(l.sizes) : undefined,
        sortOrder: i,
      }
    })

    const payload = {
      name: trimmed,
      description: description || null,
      minPax: min,
      maxPax: max,
      pricingMode: perPerson ? 'PER_PERSON' : null,
      pricePerPerson: perPerson && pricePerPerson !== '' ? parseFloat(pricePerPerson) || 0 : null,
      isActive,
      servingWindows: servingPayload,
      ...(venueId ? { venueId } : {}),
      groups: groupsPayload,
      items: itemsPayload,
    }

    let menuId = menu?.id
    let res: Response
    if (isNew) {
      res = await fetch('/api/admin/menus', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (res.ok) {
        const created = await res.json()
        menuId = created.id
        res = await fetch(`/api/admin/menus/${created.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
      }
    } else {
      res = await fetch(`/api/admin/menus/${menuId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
    }

    if (!res.ok) {
      setSaving(false)
      const err = await res.json().catch(() => ({}))
      pushToast((err.error ?? 'SAVE FAILED').toUpperCase(), 'error')
      return
    }

    // Product sizes are shared on the product — push any edits made here.
    const dirtyProductLines = lines.filter((l) => l.kind === 'PRODUCT' && l.sizesDirty && l.menuItemId)
    for (const l of dirtyProductLines) {
      await fetch(`/api/admin/menu-items/${l.menuItemId}/sizes`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sizes: cleanSizes(l.sizes) }),
      })
    }

    setSaving(false)
    pushToast('MENU SAVED', 'success')
    onSaved()
  }

  const previewLines = lines.map((l, i) => ({
    id: l.key,
    kind: l.kind,
    groupId: l.groupKey,
    name: l.name || 'UNTITLED',
    price: l.price,
    sizes: cleanSizes(l.sizes),
    isActive: l.isActive,
    minQty: l.minQty === '' ? null : parseInt(l.minQty, 10),
    maxQty: l.maxQty === '' ? null : parseInt(l.maxQty, 10),
    sortOrder: i,
    dietaryInfo: l.dietaryInfo,
    unit: l.unit,
    options: l.options,
  }))

  function priceText(l: MenuLineDraft): string {
    if (l.sizes.length > 0) return l.sizes.map((s) => `${s.label} $${formatSizePrice(s.price)}`).join('  ·  ')
    if (l.price != null) return `$${formatSizePrice(l.price)}`
    return l.unit ?? '—'
  }

  function cogsText(l: MenuLineDraft): string | null {
    if (l.kind !== 'PRODUCT' || !l.menuItemId) return null
    const c = cogs[l.menuItemId]
    if (!c) return null
    const basePrice = l.price ?? l.sizes[0]?.price ?? null
    const margin = basePrice != null ? grossMarginPct(c.cost, priceExGst(basePrice)) : null
    return `COGS ${c.partial ? '~' : ''}$${c.cost.toFixed(2)}${margin != null ? ` · M ${margin.toFixed(0)}%` : ''}`
  }

  const editingLine = editingKey ? lines.find((l) => l.key === editingKey) ?? null : null

  const renderLine = (l: MenuLineDraft) => {
    const cogsLabel = cogsText(l)
    return (
      <div
        key={l.key}
        draggable
        onDragStart={(e) => { setDragKey(l.key); e.dataTransfer.setData('text/plain', l.key); e.dataTransfer.effectAllowed = 'move' }}
        onDragEnd={() => setDragKey(null)}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.stopPropagation()
          e.preventDefault()
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
          dropOnLine(l.key, e.clientY < rect.top + rect.height / 2)
        }}
        className={`flex items-center gap-2 border-b border-grey-mid pl-4 pr-1 py-2 cursor-grab active:cursor-grabbing ${dragKey === l.key ? 'opacity-40' : ''}`}
      >
        <span className="font-mono text-sm text-grey-light select-none" aria-hidden>⠿</span>
        <div className="min-w-0 flex-1">
          <div className="font-mono text-sm uppercase text-white truncate">
            {l.name}
            {!l.isActive && <span className="text-grey-light"> · OFF</span>}
          </div>
          <div className="font-mono text-xs text-grey-light truncate">
            {priceText(l)}
            {cogsLabel && <span className="text-gold"> · {cogsLabel}</span>}
          </div>
        </div>
        <button onClick={() => setEditingKey(l.key)} className="font-mono text-xs uppercase text-grey-light hover:text-white transition-colors shrink-0">EDIT</button>
        <button
          onClick={() => patchLine(l.key, { isActive: !l.isActive })}
          className={`font-mono text-xs uppercase shrink-0 ${l.isActive ? 'text-success' : 'text-grey-light hover:text-white'}`}
        >
          {l.isActive ? 'ON' : 'OFF'}
        </button>
        <button onClick={() => removeLine(l.key)} className="font-mono text-xs text-grey-light hover:text-danger shrink-0 px-1">✕</button>
      </div>
    )
  }

  const ungrouped = lines.filter((l) => !l.groupKey)

  const effectiveServing: MenuServingWindowLike[] = servingAlways ? [] : cleanServingDrafts(servingWindows)
  const now = venueNow(venueTimezone)
  const nowDow = dayOfWeekForDate(now.key)
  const nowHHmm = fromMinutes(now.minutes)
  const availableNow =
    effectiveServing.length === 0 || isMenuServedAt(effectiveServing, nowDow, nowHHmm)
  const nextServing = availableNow
    ? null
    : describeNextMenuServing(effectiveServing, nowDow, nowHHmm)
  const servingSummary = describeMenuServing(effectiveServing)

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[1fr_24rem] gap-4">
      <div className="space-y-4 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <button
            onClick={onClose}
            className="font-mono text-xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:border-white hover:text-white transition-colors"
          >
            ← BACK TO MENUS
          </button>
          <div className="flex items-center gap-2">
            {menu && canViewGuides && onOpenReferenceTable && (hasReferenceTable || canCreateGuides) && (
              <Button size="sm" variant="ghost" onClick={() => onOpenReferenceTable(menu.id)}>
                REFERENCE TABLE →
              </Button>
            )}
            <Button size="sm" onClick={save} loading={saving}>SAVE MENU</Button>
          </div>
        </div>

        {/* Menu details */}
        <div className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="md:col-span-2">
              <Input label="MENU NAME" value={name} onChange={(e) => setName(e.target.value.toUpperCase())} placeholder="BEVERAGE MENU" />
            </div>
            <div>
              <label className="label">STATUS</label>
              <button
                onClick={() => setIsActive(!isActive)}
                className={`w-full font-mono text-xs uppercase px-3 py-2 border ${isActive ? 'border-success text-success' : 'border-grey-mid text-grey-light'}`}
              >
                {isActive ? 'ACTIVE' : 'INACTIVE'}
              </button>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3">
            <Input label="DESCRIPTION" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="OPTIONAL" />
          </div>
          <div className="flex items-end gap-3 flex-wrap">
            <button
              onClick={() => setPaxEnabled((v) => !v)}
              className={`font-mono text-xs uppercase px-3 py-2 border ${paxEnabled ? 'border-info text-info' : 'border-grey-mid text-grey-light hover:border-white hover:text-white'}`}
            >
              PAX RANGE: {paxEnabled ? 'ON' : 'OFF'}
            </button>
            {paxEnabled && (
              <>
                <div className="w-28"><Input label="MIN PAX" type="number" value={minPax} onChange={(e) => setMinPax(e.target.value)} placeholder="ANY" /></div>
                <div className="w-28"><Input label="MAX PAX" type="number" value={maxPax} onChange={(e) => setMaxPax(e.target.value)} placeholder="ANY" /></div>
              </>
            )}
            <button
              onClick={() => setPerPerson((v) => !v)}
              className={`font-mono text-xs uppercase px-3 py-2 border ${perPerson ? 'border-info text-info' : 'border-grey-mid text-grey-light hover:border-white hover:text-white'}`}
            >
              PER PERSON: {perPerson ? 'ON' : 'OFF'}
            </button>
            {perPerson && (
              <div className="w-32">
                <Input
                  label="PRICE PER PERSON"
                  type="number"
                  value={pricePerPerson}
                  onChange={(e) => setPricePerPerson(e.target.value)}
                  placeholder="0.00"
                />
              </div>
            )}
          </div>

          <div className="border border-grey-mid p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">SERVING HOURS</h3>
              <button
                type="button"
                onClick={() => setServingAlways((v) => !v)}
                className={`font-mono text-xs uppercase px-3 py-1.5 border ${servingAlways ? 'border-info text-info' : 'border-grey-mid text-grey-light hover:border-white hover:text-white'}`}
              >
                ALWAYS AVAILABLE: {servingAlways ? 'ON' : 'OFF'}
              </button>
            </div>
            {servingAlways ? (
              <p className="font-mono text-xs uppercase text-grey-light">
                AVAILABLE EVERY DAY. TURN ALWAYS AVAILABLE OFF TO SET SERVING DAYS AND TIMES.
              </p>
            ) : (
              <>
                {SERVING_DAY_ORDER.map((dow) => {
                  const day = DAY_LABELS[dow]
                  const rows = servingWindows
                    .map((s, i) => ({ s, i }))
                    .filter(({ s }) => s.dayOfWeek === dow)
                  return (
                    <div key={day} className="space-y-1">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          aria-label={`SERVING DAY ${day}`}
                          checked={rows.length > 0}
                          onChange={() => toggleServingDay(dow)}
                          className="w-4 h-4 accent-white"
                        />
                        <span className="font-mono text-xs uppercase text-white w-9">{day}</span>
                        {rows.length === 0 && (
                          <span className="font-mono text-xs uppercase text-grey-light">CLOSED</span>
                        )}
                      </label>
                      {rows.map(({ s, i }) => (
                        <div key={i} className="flex items-center gap-2 pl-6 flex-wrap">
                          <input
                            type="time"
                            aria-label={`SERVING FROM ${day} ${i}`}
                            value={s.fromTime}
                            onChange={(e) => updateServingWindow(i, { fromTime: e.target.value })}
                            className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1 outline-none focus:border-white"
                          />
                          <span className="font-mono text-xs uppercase text-grey-light">TO</span>
                          <input
                            type="time"
                            aria-label={`SERVING TO ${day} ${i}`}
                            value={s.toTime}
                            onChange={(e) => updateServingWindow(i, { toTime: e.target.value })}
                            className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1 outline-none focus:border-white"
                          />
                          <button
                            type="button"
                            aria-label={`REMOVE SERVING WINDOW ${day} ${i}`}
                            onClick={() => removeServingWindow(i)}
                            className="font-mono text-xs text-grey-light hover:text-danger"
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                      {rows.length > 0 && (
                        <button
                          type="button"
                          aria-label={`ADD SERVING WINDOW ${day}`}
                          onClick={() => addServingWindow(dow)}
                          className="ml-6 font-mono text-xs uppercase text-grey-light hover:text-white"
                        >
                          + ADD WINDOW
                        </button>
                      )}
                    </div>
                  )
                })}
                <p className="font-mono text-xs uppercase text-grey-light">
                  LEAVE &ldquo;TO&rdquo; BLANK FOR END OF DAY. NO OVERNIGHT WINDOWS &mdash; &ldquo;TO&rdquo; MUST BE AFTER &ldquo;FROM&rdquo;.
                </p>
              </>
            )}
            {servingSummary && !servingAlways && (
              <p className="font-mono text-xs uppercase text-grey-light">{servingSummary}</p>
            )}
            <p
              className={`font-mono text-xs uppercase ${availableNow ? 'text-success' : 'text-warning'}`}
              data-testid="serving-state"
            >
              {availableNow ? 'AVAILABLE NOW' : `NOT AVAILABLE NOW${nextServing ? ` — ${nextServing}` : ''}`}
            </p>
          </div>
        </div>

        {/* Add item */}
        <div className="space-y-2">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Input
                label="ADD ITEM"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="SEARCH PRODUCTS OR STOCK ITEMS..."
              />
              {search && (
                <div className="absolute z-20 mt-1 w-full border border-grey-mid bg-grey-dark max-h-72 overflow-y-auto divide-y divide-grey-mid shadow-lg">
                  {results.products.length === 0 && results.inventory.length === 0 ? (
                    <p className="font-mono text-xs text-grey-light p-2 uppercase">NO MATCHES</p>
                  ) : (
                    <>
                      {results.products.length > 0 && (
                        <div>
                          <div className="px-2 py-1 font-mono text-2xs uppercase text-gold bg-grey-dark border-b border-grey-mid">PRODUCTS</div>
                          {results.products.map((p) => (
                            <button key={p.id} onClick={() => addProduct(p)} className="w-full text-left px-2 py-1.5 hover:bg-grey-mid/20 font-mono text-xs text-white uppercase flex justify-between gap-2">
                              <span className="truncate">{p.name}</span>
                              <span className="text-grey-light shrink-0">${p.price.toFixed(2)}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      {results.inventory.length > 0 && (
                        <div>
                          <div className="px-2 py-1 font-mono text-2xs uppercase text-info bg-grey-dark border-b border-grey-mid">STOCK ITEMS</div>
                          {results.inventory.map((i) => (
                            <button key={i.id} onClick={() => addStock(i)} className="w-full text-left px-2 py-1.5 hover:bg-grey-mid/20 font-mono text-xs text-white uppercase flex justify-between gap-2">
                              <span className="truncate">{i.name}</span>
                              <span className="text-grey-light shrink-0">{i.category?.name ?? i.unit}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
            <div className="sm:w-48">
              <Select label="ADD TO GROUP" value={addGroupKey ?? ''} onChange={(e) => setAddGroupKey(e.target.value || null)} options={groupOptions} />
            </div>
          </div>
        </div>

        {/* Groups + items */}
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">ITEMS ({lines.length})</h3>
            <Button size="sm" variant="ghost" onClick={addGroup}>+ ADD GROUP</Button>
          </div>

          {lines.length === 0 && groups.length === 0 && (
            <p className="font-mono text-xs text-grey-light">NO ITEMS YET — SEARCH ABOVE TO ADD A PRODUCT OR STOCK ITEM.</p>
          )}

          {groups.map((g, i) => {
            const groupLines = lines.filter((l) => l.groupKey === g.key)
            return (
              <div
                key={g.key}
                className="pt-2"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); dropOnGroup(g.key) }}
              >
                <div className="flex items-center gap-2 border-b-2 border-gold/60 pb-1">
                  <span className="w-1.5 h-3 bg-gold shrink-0" />
                  <div className="flex-1 min-w-0">
                    <Input value={g.name} onChange={(e) => patchGroup(g.key, { name: e.target.value.toUpperCase() })} placeholder="GROUP NAME" />
                  </div>
                  <div className="w-20 shrink-0">
                    <Input
                      label="MIN SEL"
                      type="number"
                      value={g.minSelect ?? ''}
                      onChange={(e) => patchGroup(g.key, { minSelect: e.target.value === '' ? null : Number(e.target.value) })}
                      placeholder="ANY"
                    />
                  </div>
                  <div className="w-20 shrink-0">
                    <Input
                      label="MAX SEL"
                      type="number"
                      value={g.maxSelect ?? ''}
                      onChange={(e) => patchGroup(g.key, { maxSelect: e.target.value === '' ? null : Number(e.target.value) })}
                      placeholder="ANY"
                    />
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button onClick={() => moveGroup(i, -1)} className="font-mono text-xs border border-grey-mid px-1.5 py-1 text-grey-light hover:border-white hover:text-white">↑</button>
                    <button onClick={() => moveGroup(i, 1)} className="font-mono text-xs border border-grey-mid px-1.5 py-1 text-grey-light hover:border-white hover:text-white">↓</button>
                    <button onClick={() => removeGroup(g.key)} className="font-mono text-xs text-danger border border-danger px-1.5 py-1 hover:bg-danger hover:text-black">✕</button>
                  </div>
                </div>
                {groupLines.length === 0 ? (
                  <p className="font-mono text-xs text-grey-light pl-4 py-2">DRAG ITEMS HERE</p>
                ) : (
                  groupLines.map(renderLine)
                )}
              </div>
            )
          })}

          {ungrouped.length > 0 && (
            <div
              className="pt-2"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); dropOnGroup(null) }}
            >
              <div className="flex items-center gap-2 border-b border-grey-mid pb-1">
                <span className="w-1.5 h-3 bg-grey-mid shrink-0" />
                <span className="font-mono text-xs uppercase tracking-wider text-grey-light">UNGROUPED</span>
              </div>
              {ungrouped.map(renderLine)}
            </div>
          )}
        </div>
      </div>

      {/* Live preview */}
      <div className="xl:sticky xl:top-4 xl:self-start">
        <div className="flex items-center justify-between mb-2">
          <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">LIVE PREVIEW</h3>
          <span className="font-mono text-2xs uppercase text-grey-light">PLAIN TEXT</span>
        </div>
        <div className="max-h-[80vh] overflow-y-auto">
          <MenuPreview menuName={name} venueName={venueName} groups={groups.map((g) => ({ id: g.id ?? g.key, name: g.name || 'UNTITLED', sortOrder: 0 }))} lines={previewLines} />
        </div>
      </div>

      {editingLine && (
        <MenuLineEditor
          line={editingLine}
          groupOptions={groupOptions}
          cogs={editingLine.menuItemId ? cogs[editingLine.menuItemId] ?? null : null}
          onPatch={patchLine}
          onOpenServes={onOpenServes}
          onOpenOptions={openOptions}
          onClose={() => setEditingKey(null)}
        />
      )}

      <Modal
        isOpen={!!optionsLine}
        onClose={() => setOptionsLine(null)}
        title={optionsLine ? `OPTIONS — ${optionsLine.name}` : 'OPTIONS'}
        size="lg"
      >
        {optionsLine && (
          <MenuItemOptionsEditor
            menuItemId={optionsLine.menuItemId}
            menuItemName={optionsLine.name}
            initialOptions={optionsLine.options}
            onSaved={(saved) => {
              setLines((prev) =>
                prev.map((l) => (l.menuItemId === optionsLine.menuItemId ? { ...l, options: saved } : l)),
              )
              setOptionsLine(null)
            }}
          />
        )}
      </Modal>
    </div>
  )
}
