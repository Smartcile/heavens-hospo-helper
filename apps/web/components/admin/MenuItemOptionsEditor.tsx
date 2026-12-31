'use client'

// Product-level option groups — "SIDE: FRIES / SALAD / FRIES + SALAD (+$3)".
// Options live on the product, so every menu the product appears on shows the
// same choices. Opened from a product menu line's OPTIONS button. See MENUS.md.
//
// #461/#467: a choice can also target ONE component — a child product (set
// menu), a modifier recipe, or a stock item — with a multiplier and the $0
// POS PLU/instruction code it is rung through. The group's quantity basis
// (PER ITEM / PER COVER) says how the component scales.
//
// #666 Phase 3: every choice is ADD (default) or REMOVE. REMOVE subtracts its
// component from the parent build, requires a target, and may carry a
// negative price delta (e.g. NO FRIES −$2).

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { SearchSelect } from '@/components/ui/SearchSelect'
import { pushToast } from '@/components/ui/Toast'
import {
  normaliseOptionGroups,
  validateOptionGroups,
  describeOptionGroup,
  describeQuantityBasis,
  formatPriceDelta,
  type MenuOptionGroup,
  type OptionAction,
  type OptionQuantityBasis,
} from '@/lib/menu-options'

interface DraftChoice {
  key: string
  id?: string
  name: string
  priceDelta: string
  action: OptionAction
  isDefault: boolean
  menuItemId: string
  recipeId: string
  inventoryItemId: string
  qty: string
  uomId: string
  componentQty: string
  swiftPosCode: string
}

interface DraftGroup {
  key: string
  id?: string
  name: string
  minSelect: string
  maxSelect: string
  quantityBasis: OptionQuantityBasis
  choices: DraftChoice[]
}

interface TargetOptions {
  menuItems: { id: string; name: string; swiftPosId: string | null }[]
  recipes: { id: string; name: string }[]
  inventoryItems: { id: string; name: string; unit: string }[]
  uoms: { id: string; name: string; kind: string }[]
}

const EMPTY_TARGETS: TargetOptions = { menuItems: [], recipes: [], inventoryItems: [], uoms: [] }

const uid = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `k${Math.random().toString(36).slice(2)}`)

function emptyChoice(): DraftChoice {
  return {
    key: uid(),
    name: '',
    priceDelta: '0',
    action: 'ADD',
    isDefault: false,
    menuItemId: '',
    recipeId: '',
    inventoryItemId: '',
    qty: '',
    uomId: '',
    componentQty: '',
    swiftPosCode: '',
  }
}

function emptyGroup(): DraftGroup {
  return {
    key: uid(),
    name: '',
    minSelect: '0',
    maxSelect: '1',
    quantityBasis: 'PER_ITEM',
    choices: [emptyChoice()],
  }
}

function toDraft(groups: MenuOptionGroup[]): DraftGroup[] {
  return groups.map((g) => ({
    key: g.id ?? uid(),
    id: g.id,
    name: g.name,
    minSelect: String(g.minSelect),
    maxSelect: String(g.maxSelect),
    quantityBasis: g.quantityBasis === 'PER_COVER' ? 'PER_COVER' : 'PER_ITEM',
    choices: g.choices.map((c) => ({
      key: c.id ?? uid(),
      id: c.id,
      name: c.name,
      priceDelta: String(c.priceDelta),
      action: c.action === 'REMOVE' ? 'REMOVE' : 'ADD',
      isDefault: c.isDefault,
      menuItemId: c.menuItemId ?? '',
      recipeId: c.recipeId ?? '',
      inventoryItemId: c.inventoryItemId ?? '',
      qty: c.qty != null ? String(c.qty) : '',
      uomId: c.uomId ?? '',
      componentQty: c.componentQty != null ? String(c.componentQty) : '',
      swiftPosCode: c.swiftPosCode ?? '',
    })),
  }))
}

function parseTargetOptions(data: unknown): TargetOptions {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return EMPTY_TARGETS
  const o = data as Record<string, unknown>
  const list = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])
  return {
    menuItems: list<TargetOptions['menuItems'][number]>(o.menuItems),
    recipes: list<TargetOptions['recipes'][number]>(o.recipes),
    inventoryItems: list<TargetOptions['inventoryItems'][number]>(o.inventoryItems),
    uoms: list<TargetOptions['uoms'][number]>(o.uoms),
  }
}

function targetValue(c: DraftChoice): string {
  if (c.inventoryItemId) return `stock:${c.inventoryItemId}`
  if (c.recipeId) return `recipe:${c.recipeId}`
  if (c.menuItemId) return `product:${c.menuItemId}`
  return ''
}

export function MenuItemOptionsEditor({
  menuItemId,
  menuItemName,
  initialOptions,
  onSaved,
}: {
  menuItemId: string
  menuItemName: string
  initialOptions?: MenuOptionGroup[]
  onSaved?: (groups: MenuOptionGroup[]) => void
}) {
  const [groups, setGroups] = useState<DraftGroup[]>(() => toDraft(initialOptions ?? []))
  const [targets, setTargets] = useState<TargetOptions>(EMPTY_TARGETS)
  const [loading, setLoading] = useState(initialOptions === undefined)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (initialOptions !== undefined) return
    let cancelled = false
    async function load() {
      setLoading(true)
      try {
        const res = await fetch(`/api/admin/menu-items/${menuItemId}/options`)
        if (res.ok) {
          const data = normaliseOptionGroups(await res.json())
          if (!cancelled) setGroups(toDraft(data))
        } else {
          if (!cancelled) setError('COULD NOT LOAD OPTIONS')
        }
      } catch {
        if (!cancelled) setError('COULD NOT LOAD OPTIONS')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [menuItemId, initialOptions])

  // Target picker options are best-effort: a failed load leaves blank pickers
  // (existing target ids still round-trip untouched).
  useEffect(() => {
    let cancelled = false
    async function loadTargets() {
      try {
        const res = await fetch(`/api/admin/menu-items/${menuItemId}/options/targets`)
        if (!res.ok) return
        const parsed = parseTargetOptions(await res.json())
        const hasTargets =
          parsed.menuItems.length > 0 ||
          parsed.recipes.length > 0 ||
          parsed.inventoryItems.length > 0 ||
          parsed.uoms.length > 0
        if (!cancelled && hasTargets) setTargets(parsed)
      } catch {
        // ignore — picker stays empty
      }
    }
    loadTargets()
    return () => { cancelled = true }
  }, [menuItemId])

  function patchGroup(gi: number, patch: Partial<DraftGroup>) {
    setGroups((prev) => prev.map((g, i) => (i === gi ? { ...g, ...patch } : g)))
  }

  function patchChoice(gi: number, ci: number, patch: Partial<DraftChoice>) {
    setGroups((prev) =>
      prev.map((g, i) =>
        i === gi ? { ...g, choices: g.choices.map((c, j) => (j === ci ? { ...c, ...patch } : c)) } : g,
      ),
    )
  }

  function applyTarget(gi: number, ci: number, value: string) {
    if (value.startsWith('stock:')) {
      patchChoice(gi, ci, { inventoryItemId: value.slice(6), menuItemId: '', recipeId: '' })
    } else if (value.startsWith('recipe:')) {
      patchChoice(gi, ci, { recipeId: value.slice(7), inventoryItemId: '', menuItemId: '' })
    } else if (value.startsWith('product:')) {
      patchChoice(gi, ci, { menuItemId: value.slice(8), inventoryItemId: '', recipeId: '' })
    } else {
      patchChoice(gi, ci, { menuItemId: '', recipeId: '', inventoryItemId: '' })
    }
  }

  function toggleDefault(gi: number, ci: number, checked: boolean) {
    setGroups((prev) =>
      prev.map((g, i) => {
        if (i !== gi) return g
        const single = (parseInt(g.maxSelect, 10) || 1) === 1
        return {
          ...g,
          choices: g.choices.map((c, j) => ({
            ...c,
            isDefault: j === ci ? checked : single ? false : c.isDefault,
          })),
        }
      }),
    )
  }

  function moveGroup(gi: number, dir: -1 | 1) {
    setGroups((prev) => {
      const next = [...prev]
      const j = gi + dir
      if (j < 0 || j >= next.length) return prev
      ;[next[gi], next[j]] = [next[j], next[gi]]
      return next
    })
  }

  function moveChoice(gi: number, ci: number, dir: -1 | 1) {
    setGroups((prev) =>
      prev.map((g, i) => {
        if (i !== gi) return g
        const next = [...g.choices]
        const j = ci + dir
        if (j < 0 || j >= next.length) return g
        ;[next[ci], next[j]] = [next[j], next[ci]]
        return { ...g, choices: next }
      }),
    )
  }

  async function save() {
    setMessage('')
    setError('')
    const payload = normaliseOptionGroups(
      groups.map((g) => ({
        id: g.id,
        name: g.name,
        minSelect: g.minSelect === '' ? 0 : parseInt(g.minSelect, 10),
        maxSelect: g.maxSelect === '' ? 1 : parseInt(g.maxSelect, 10),
        quantityBasis: g.quantityBasis,
        choices: g.choices.map((c) => ({
          id: c.id,
          name: c.name,
          priceDelta: c.priceDelta === '' ? 0 : parseFloat(c.priceDelta),
          action: c.action,
          isDefault: c.isDefault,
          ...(c.menuItemId ? { menuItemId: c.menuItemId } : {}),
          ...(c.recipeId ? { recipeId: c.recipeId } : {}),
          ...(c.inventoryItemId ? { inventoryItemId: c.inventoryItemId } : {}),
          ...(c.inventoryItemId
            ? {
                qty: c.qty === '' ? 1 : parseFloat(c.qty),
                ...(c.uomId ? { uomId: c.uomId } : {}),
              }
            : {}),
          ...(c.menuItemId || c.recipeId
            ? { componentQty: c.componentQty === '' ? 1 : parseFloat(c.componentQty) }
            : {}),
          ...(c.swiftPosCode.trim() ? { swiftPosCode: c.swiftPosCode.trim().toUpperCase() } : {}),
        })),
      })),
    )
    const errors = validateOptionGroups(payload)
    if (errors.length > 0) {
      setError(errors[0])
      return
    }

    setSaving(true)
    try {
      const res = await fetch(`/api/admin/menu-items/${menuItemId}/options`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groups: payload }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        setError(String(body.error ?? 'SAVE FAILED').toUpperCase())
        return
      }
      const saved = normaliseOptionGroups(await res.json())
      setGroups(toDraft(saved))
      setMessage('OPTIONS SAVED')
      pushToast('OPTIONS SAVED', 'success')
      onSaved?.(saved)
    } catch {
      setError('SAVE FAILED')
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return <p className="font-mono text-xs text-grey-light loading-cursor">LOADING OPTIONS</p>
  }

  const componentGroups = [
    {
      label: 'STOCK ITEM',
      options: targets.inventoryItems.map((i) => ({
        value: `stock:${i.id}`,
        label: `${i.name}${i.unit ? ` (${i.unit})` : ''}`,
      })),
    },
    {
      label: 'RECIPE',
      options: targets.recipes.map((r) => ({ value: `recipe:${r.id}`, label: r.name })),
    },
    {
      label: 'PRODUCT',
      options: targets.menuItems
        .filter((m) => m.id !== menuItemId)
        .map((m) => ({
          value: `product:${m.id}`,
          label: `${m.name}${m.swiftPosId ? ` (${m.swiftPosId})` : ''}`,
        })),
    },
  ].filter((g) => g.options.length > 0)

  return (
    <div className="space-y-4">
      <p className="font-mono text-xs text-grey-light uppercase leading-tight">
        CUSTOMER CHOICES UNDER ONE PRODUCT — E.G. SIDE: FRIES / SALAD / FRIES + SALAD (+$3), OR A SET MENU&apos;S
        CHOICES LINKED TO $0 COMPONENT POS BUTTONS. OPTIONS ARE SHARED ON {menuItemName.toUpperCase()} ACROSS EVERY
        MENU IT APPEARS ON. ADD CHOICES ADD A COMPONENT; REMOVE CHOICES SUBTRACT ONE (REQUIRES A COMPONENT TARGET) AND
        MAY CARRY A NEGATIVE PRICE DELTA.
      </p>

      {groups.length === 0 && (
        <p className="font-mono text-xs text-grey-light">NO OPTION GROUPS YET.</p>
      )}

      {groups.map((group, gi) => (
        <div key={group.key} className="border border-grey-mid p-3 space-y-3">
          <div className="flex items-end gap-2 flex-wrap">
            <div className="flex-1 min-w-[12rem]">
              <Input
                label="GROUP NAME"
                value={group.name}
                onChange={(e) => patchGroup(gi, { name: e.target.value.toUpperCase() })}
                placeholder="SIDE / COOKING / EXTRA"
              />
            </div>
            <div className="w-20">
              <Input
                label="MIN"
                type="number"
                value={group.minSelect}
                onChange={(e) => patchGroup(gi, { minSelect: e.target.value })}
              />
            </div>
            <div className="w-20">
              <Input
                label="MAX"
                type="number"
                value={group.maxSelect}
                onChange={(e) => patchGroup(gi, { maxSelect: e.target.value })}
              />
            </div>
            <button
              type="button"
              onClick={() => moveGroup(gi, -1)}
              className="font-mono text-xs border border-grey-mid px-1.5 py-1.5 text-grey-light hover:border-white hover:text-white"
              aria-label="MOVE GROUP UP"
            >
              ↑
            </button>
            <button
              type="button"
              onClick={() => moveGroup(gi, 1)}
              className="font-mono text-xs border border-grey-mid px-1.5 py-1.5 text-grey-light hover:border-white hover:text-white"
              aria-label="MOVE GROUP DOWN"
            >
              ↓
            </button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => setGroups((prev) => prev.filter((_, i) => i !== gi))}
              aria-label="REMOVE GROUP"
            >
              ✕
            </Button>
          </div>

          <div className="flex items-end gap-2 flex-wrap">
            <div className="flex items-center gap-1" role="group" aria-label="QUANTITY BASIS">
              <span className="font-mono text-2xs uppercase text-grey-light mr-1">QTY BASIS</span>
              {(['PER_ITEM', 'PER_COVER'] as const).map((basis) => (
                <button
                  key={basis}
                  type="button"
                  aria-pressed={group.quantityBasis === basis}
                  onClick={() => patchGroup(gi, { quantityBasis: basis })}
                  className={`border px-2 py-1 font-mono text-2xs uppercase tracking-wider ${
                    group.quantityBasis === basis
                      ? 'border-white bg-white text-black'
                      : 'border-grey-mid text-white hover:border-white'
                  }`}
                >
                  {basis === 'PER_ITEM' ? 'PER ITEM' : 'PER COVER'}
                </button>
              ))}
            </div>
            <p className="font-mono text-2xs uppercase text-grey-light">
              {describeQuantityBasis(group.quantityBasis)}
            </p>
          </div>

          <p className="font-mono text-2xs uppercase text-grey-light">
            {describeOptionGroup({
              name: group.name || 'UNTITLED',
              minSelect: parseInt(group.minSelect, 10) || 0,
              maxSelect: parseInt(group.maxSelect, 10) || 1,
            })}
          </p>

          <div className="space-y-2">
            {group.choices.map((choice, ci) => (
              <div key={choice.key} className="space-y-2 border-b border-grey-mid pb-2 last:border-b-0 last:pb-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="flex items-center" role="group" aria-label="CHOICE ACTION">
                    {(['ADD', 'REMOVE'] as const).map((action) => (
                      <button
                        key={action}
                        type="button"
                        aria-pressed={choice.action === action}
                        onClick={() => {
                          // Switching REMOVE → ADD resets a negative discount
                          // to 0 so saving never silently clamps it away.
                          const parsed = parseFloat(choice.priceDelta)
                          const resetNegative = action === 'ADD' && Number.isFinite(parsed) && parsed < 0
                          patchChoice(gi, ci, {
                            action,
                            ...(resetNegative ? { priceDelta: '0' } : {}),
                          })
                        }}
                        className={`border px-2 py-1.5 font-mono text-2xs uppercase tracking-wider ${
                          choice.action === action
                            ? action === 'REMOVE'
                              ? 'border-danger bg-danger text-black'
                              : 'border-white bg-white text-black'
                            : 'border-grey-mid text-white hover:border-white'
                        }`}
                      >
                        {action}
                      </button>
                    ))}
                  </div>
                  <input
                    value={choice.name}
                    onChange={(e) => patchChoice(gi, ci, { name: e.target.value.toUpperCase() })}
                    placeholder="CHOICE NAME"
                    className="flex-1 min-w-[10rem] bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light uppercase"
                  />
                  <span className="font-mono text-xs text-grey-light">$</span>
                  <input
                    type="number"
                    step="0.01"
                    min={choice.action === 'REMOVE' ? undefined : '0'}
                    value={choice.priceDelta}
                    onChange={(e) => patchChoice(gi, ci, { priceDelta: e.target.value })}
                    aria-label="PRICE DELTA"
                    className="w-24 bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white text-right"
                  />
                  <label className="font-mono text-2xs uppercase text-grey-light flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={choice.isDefault}
                      onChange={(e) => toggleDefault(gi, ci, e.target.checked)}
                    />
                    DEFAULT
                  </label>
                  <button
                    type="button"
                    onClick={() => moveChoice(gi, ci, -1)}
                    className="font-mono text-xs text-grey-light hover:text-white"
                    aria-label="MOVE CHOICE UP"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    onClick={() => moveChoice(gi, ci, 1)}
                    className="font-mono text-xs text-grey-light hover:text-white"
                    aria-label="MOVE CHOICE DOWN"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setGroups((prev) =>
                        prev.map((g, i) =>
                          i === gi ? { ...g, choices: g.choices.filter((_, j) => j !== ci) } : g,
                        ),
                      )
                    }
                    className="font-mono text-xs text-grey-light hover:text-danger"
                    aria-label="REMOVE CHOICE"
                  >
                    ✕
                  </button>
                </div>

                <div className="ml-2 pl-3 border-l border-grey-mid space-y-2">
                  <div className="flex items-end gap-2 flex-wrap">
                    <div className="flex-1 min-w-[14rem]">
                      <SearchSelect
                        label="COMPONENT TARGET"
                        aria-label="COMPONENT TARGET"
                        groups={componentGroups}
                        value={targetValue(choice)}
                        onChange={(value) => applyTarget(gi, ci, value)}
                        placeholder="NONE — NO COMPONENT"
                        emptyLabel="NO TARGETS"
                      />
                    </div>
                    {choice.inventoryItemId ? (
                      <>
                        <div className="w-24">
                          <Input
                            label="QTY"
                            type="number"
                            step="0.01"
                            min="0"
                            value={choice.qty}
                            onChange={(e) => patchChoice(gi, ci, { qty: e.target.value })}
                            placeholder="1"
                          />
                        </div>
                        <div className="w-28">
                          <label className="label" htmlFor={`uom-${choice.key}`}>UNIT</label>
                          <select
                            id={`uom-${choice.key}`}
                            aria-label="COMPONENT UNIT"
                            value={choice.uomId}
                            onChange={(e) => patchChoice(gi, ci, { uomId: e.target.value })}
                            className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                          >
                            <option value="">NO UNIT</option>
                            {targets.uoms.map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      </>
                    ) : choice.menuItemId || choice.recipeId ? (
                      <div className="w-24">
                        <Input
                          label="QTY"
                          type="number"
                          step="0.01"
                          min="0"
                          value={choice.componentQty}
                          onChange={(e) => patchChoice(gi, ci, { componentQty: e.target.value })}
                          placeholder="1"
                        />
                      </div>
                    ) : null}
                    <div className="w-40">
                      <Input
                        label="$0 POS CODE"
                        value={choice.swiftPosCode}
                        onChange={(e) => patchChoice(gi, ci, { swiftPosCode: e.target.value.toUpperCase() })}
                        placeholder="PLU / INSTRUCTION"
                      />
                    </div>
                  </div>
                  {choice.action === 'REMOVE' && (
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      REMOVE NEEDS A COMPONENT TARGET — IT IS SUBTRACTED FROM THE PARENT BUILD (CLAMPED AT 0).
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setGroups((prev) => prev.map((g, i) => (i === gi ? { ...g, choices: [...g.choices, emptyChoice()] } : g)))}
            >
              + ADD CHOICE
            </Button>
            <span className="font-mono text-2xs uppercase text-grey-light">
              {group.choices.length} CHOICE{group.choices.length === 1 ? '' : 'S'}
              {group.choices.some((c) => c.isDefault) && ` · DEFAULT ${group.choices.find((c) => c.isDefault)?.name || '—'}`}
              {group.choices.length > 0 && ` · ${group.choices.map((c) => formatPriceDelta(parseFloat(c.priceDelta) || 0)).join(' / ')}`}
            </span>
          </div>
        </div>
      ))}

      <div className="flex items-center gap-2 border-t border-grey-mid pt-3 flex-wrap">
        <Button size="sm" variant="ghost" onClick={() => setGroups((prev) => [...prev, emptyGroup()])}>
          + ADD GROUP
        </Button>
        <Button size="sm" onClick={save} loading={saving}>SAVE OPTIONS</Button>
        {message && <span className="font-mono text-xs uppercase text-success">{message}</span>}
        {error && <span className="font-mono text-xs uppercase text-danger">{error}</span>}
      </div>
    </div>
  )
}
