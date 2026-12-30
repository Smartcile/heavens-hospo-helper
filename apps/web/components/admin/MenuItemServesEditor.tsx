'use client'

// The serve spec editor — how a product is consumed (the app's POS item link).
// One product can have several serves (tap beer 400ML / 1.4L, wine GLASS /
// CARAFE / BOTTLE). Each points at a recipe or a stock item + qty + unit, and
// can carry its own POS code, price and time-based price periods (#666).
// Opened from the Menus page. See MENUS.md.

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { SearchSelect } from '@/components/ui/SearchSelect'
import { Select } from '@/components/ui/Select'
import { pushToast } from '@/components/ui/Toast'
import { SERVE_METHODS, SERVE_METHOD_LABELS, type ServeMethod } from '@/lib/menu-serves'
import { PRICE_PERIOD_DAYS } from '@/lib/serve-pricing'

interface DraftPricePeriod {
  key: string
  label: string
  price: string
  dayOfWeek: number
  fromTime: string
  toTime: string
}

interface DraftServe {
  key: string
  id: string | null
  label: string
  method: ServeMethod
  targetType: 'RECIPE' | 'STOCK'
  recipeId: string
  inventoryItemId: string
  qty: string
  uomId: string
  swiftPosId: string
  price: string
  pricePeriods: DraftPricePeriod[]
}

interface Option { id: string; name: string }
interface UomOption { id: string; name: string; kind: string | null }

function emptyPeriod(): DraftPricePeriod {
  return {
    key: crypto.randomUUID(),
    label: '',
    price: '',
    dayOfWeek: 1,
    fromTime: '17:00',
    toTime: '18:00',
  }
}

function emptyServe(): DraftServe {
  return {
    key: crypto.randomUUID(),
    id: null,
    label: '',
    method: 'POURED',
    targetType: 'STOCK',
    recipeId: '',
    inventoryItemId: '',
    qty: '1',
    uomId: '',
    swiftPosId: '',
    price: '',
    pricePeriods: [],
  }
}

export function MenuItemServesEditor({
  menuItemId,
  menuItemName,
  venueId,
  onSaved,
}: {
  menuItemId: string
  menuItemName: string
  venueId: string
  onSaved?: () => void
}) {
  const [serves, setServes] = useState<DraftServe[]>([])
  const [recipes, setRecipes] = useState<Option[]>([])
  const [invItems, setInvItems] = useState<Option[]>([])
  const [uoms, setUoms] = useState<UomOption[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  const venueParam = venueId ? `?venueId=${encodeURIComponent(venueId)}` : ''

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      const [sRes, rRes, iRes, uRes] = await Promise.all([
        fetch(`/api/admin/menu-items/${menuItemId}/serves`),
        fetch(`/api/admin/recipes${venueParam}`),
        fetch(`/api/admin/inventory${venueParam}`),
        fetch(`/api/admin/uoms${venueParam}`),
      ])
      if (cancelled) return
      if (sRes.ok) {
        const data = (await sRes.json()) as {
          id: string
          label: string | null
          method: string
          qty: number
          uomId: string | null
          recipeId: string | null
          inventoryItemId: string | null
          swiftPosId?: string | null
          price?: number | null
          pricePeriods?: {
            label: string | null
            price: number
            dayOfWeek: number
            fromTime: string
            toTime: string | null
          }[]
        }[]
        setServes(
          data.map((s) => ({
            key: crypto.randomUUID(),
            id: s.id,
            label: s.label ?? '',
            method: (s.method as ServeMethod) ?? 'OTHER',
            targetType: s.recipeId ? 'RECIPE' : 'STOCK',
            recipeId: s.recipeId ?? '',
            inventoryItemId: s.inventoryItemId ?? '',
            qty: String(s.qty ?? 1),
            uomId: s.uomId ?? '',
            swiftPosId: s.swiftPosId ?? '',
            price: s.price != null ? String(s.price) : '',
            pricePeriods: (s.pricePeriods ?? []).map((p) => ({
              key: crypto.randomUUID(),
              label: p.label ?? '',
              price: String(p.price),
              dayOfWeek: p.dayOfWeek,
              fromTime: p.fromTime,
              toTime: p.toTime ?? '',
            })),
          })),
        )
      }
      if (rRes.ok) setRecipes((await rRes.json()).map((r: { id: string; name: string }) => ({ id: r.id, name: r.name })))
      if (iRes.ok) setInvItems((await iRes.json()).map((i: { id: string; name: string }) => ({ id: i.id, name: i.name })))
      if (uRes.ok) setUoms((await uRes.json()).map((u: { id: string; name: string; kind: string | null }) => ({ id: u.id, name: u.name, kind: u.kind ?? null })))
      setLoading(false)
    }
    load()
    return () => { cancelled = true }
  }, [menuItemId, venueParam])

  function patch(i: number, p: Partial<DraftServe>) {
    setServes((prev) => prev.map((s, idx) => (idx === i ? { ...s, ...p } : s)))
  }

  function patchPeriod(serveIdx: number, periodIdx: number, p: Partial<DraftPricePeriod>) {
    setServes((prev) =>
      prev.map((s, idx) =>
        idx === serveIdx
          ? {
              ...s,
              pricePeriods: s.pricePeriods.map((row, j) => (j === periodIdx ? { ...row, ...p } : row)),
            }
          : s,
      ),
    )
  }

  function addPeriod(serveIdx: number) {
    setServes((prev) =>
      prev.map((s, idx) =>
        idx === serveIdx ? { ...s, pricePeriods: [...s.pricePeriods, emptyPeriod()] } : s,
      ),
    )
  }

  function removePeriod(serveIdx: number, periodIdx: number) {
    setServes((prev) =>
      prev.map((s, idx) =>
        idx === serveIdx
          ? { ...s, pricePeriods: s.pricePeriods.filter((_, j) => j !== periodIdx) }
          : s,
      ),
    )
  }

  async function save() {
    setSaving(true)
    const payload = {
      serves: serves.map((s) => ({
        id: s.id,
        label: s.label || null,
        method: s.method,
        recipeId: s.targetType === 'RECIPE' ? s.recipeId || null : null,
        inventoryItemId: s.targetType === 'STOCK' ? s.inventoryItemId || null : null,
        qty: parseFloat(s.qty) || 1,
        uomId: s.targetType === 'STOCK' ? s.uomId || null : null,
        swiftPosId: s.swiftPosId.trim() || null,
        price: s.price.trim() === '' ? null : Number(s.price),
        pricePeriods: s.pricePeriods.map((p) => ({
          label: p.label.trim() || null,
          price: Number(p.price),
          dayOfWeek: p.dayOfWeek,
          fromTime: p.fromTime,
          toTime: p.toTime.trim() || null,
        })),
      })),
    }
    const res = await fetch(`/api/admin/menu-items/${menuItemId}/serves`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    setSaving(false)
    if (res.ok) {
      pushToast('SERVES SAVED', 'success')
      onSaved?.()
    } else {
      const err = await res.json().catch(() => ({}))
      pushToast((err.error ?? 'SAVE FAILED').toUpperCase(), 'error')
    }
  }

  if (loading) {
    return <p className="font-mono text-xs text-grey-light loading-cursor">LOADING SERVES</p>
  }

  return (
    <div className="space-y-4">
      <p className="font-mono text-xs text-grey-light uppercase leading-tight">
        HOW SELLING ONE {menuItemName.toUpperCase()} DRAWS STOCK — A POURED/BOTTLED SERVE POINTS AT A STOCK ITEM + UNIT; A
        MADE DRINK POINTS AT A RECIPE. THE UNIT MUST MATCH THE STOCK ITEM&apos;S TYPE (VOLUME/WEIGHT/COUNT). EACH SERVE
        CAN CARRY ITS OWN POS CODE, PRICE AND PRICE PERIODS (E.G. HAPPY HOUR).
      </p>

      {serves.length === 0 && (
        <p className="font-mono text-xs text-grey-light">NO SERVES YET.</p>
      )}

      {serves.map((s, i) => (
        <div key={s.key} className="border border-grey-mid p-3 space-y-3">
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Input
                label="LABEL (OPTIONAL)"
                value={s.label}
                onChange={(e) => patch(i, { label: e.target.value.toUpperCase() })}
                placeholder="400ML / GLASS / BOTTLE"
              />
            </div>
            <Button
              size="sm"
              variant="danger"
              onClick={() => setServes((prev) => prev.filter((_, idx) => idx !== i))}
            >
              ✕
            </Button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Select
              label="METHOD"
              value={s.method}
              onChange={(e) => patch(i, { method: e.target.value as ServeMethod })}
              options={SERVE_METHODS.map((m) => ({ value: m, label: SERVE_METHOD_LABELS[m] }))}
            />
            <Select
              label="DRAWS FROM"
              value={s.targetType}
              onChange={(e) => patch(i, { targetType: e.target.value as 'RECIPE' | 'STOCK' })}
              options={[
                { value: 'STOCK', label: 'A STOCK ITEM (POUR / BOTTLE)' },
                { value: 'RECIPE', label: 'A RECIPE (MADE)' },
              ]}
            />
          </div>

          {s.targetType === 'RECIPE' ? (
            <SearchSelect
              label="RECIPE"
              value={s.recipeId}
              onChange={(v) => patch(i, { recipeId: v })}
              options={recipes.map((r) => ({ value: r.id, label: r.name }))}
              placeholder="— PICK A RECIPE —"
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-1">
                <SearchSelect
                  label="STOCK ITEM"
                  value={s.inventoryItemId}
                  onChange={(v) => patch(i, { inventoryItemId: v })}
                  options={invItems.map((it) => ({ value: it.id, label: it.name }))}
                  placeholder="— PICK —"
                />
              </div>
              <Input
                label="QTY"
                type="number"
                value={s.qty}
                onChange={(e) => patch(i, { qty: e.target.value })}
                placeholder="400"
              />
              <SearchSelect
                label="UNIT"
                value={s.uomId}
                onChange={(v) => patch(i, { uomId: v })}
                options={uoms.map((u) => ({ value: u.id, label: u.name }))}
                placeholder="— PICK —"
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Input
              label="POS CODE"
              aria-label="SERVE POS CODE"
              value={s.swiftPosId}
              onChange={(e) => patch(i, { swiftPosId: e.target.value })}
              placeholder="OPTIONAL SWIFTPOS CODE"
            />
            <Input
              label="PRICE"
              aria-label="SERVE PRICE"
              type="number"
              step="0.01"
              min="0"
              value={s.price}
              onChange={(e) => patch(i, { price: e.target.value })}
              placeholder="PRODUCT PRICE"
            />
          </div>

          <div className="border-t border-grey-mid pt-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-xs uppercase text-grey-light tracking-wider">
                PRICE PERIODS (HAPPY HOUR)
              </span>
              <Button size="sm" variant="ghost" onClick={() => addPeriod(i)}>
                + ADD PRICE PERIOD
              </Button>
            </div>
            {s.pricePeriods.length === 0 ? (
              <p className="font-mono text-xs text-grey-light">
                NO PRICE PERIODS — THE SERVE PRICE OR PRODUCT PRICE APPLIES.
              </p>
            ) : (
              s.pricePeriods.map((p, pi) => (
                <div
                  key={p.key}
                  className="grid grid-cols-2 sm:grid-cols-6 gap-2 items-end border border-grey-mid p-2"
                >
                  <Select
                    label="DAY"
                    aria-label={`PRICE PERIOD DAY ${pi + 1}`}
                    value={String(p.dayOfWeek)}
                    onChange={(e) => patchPeriod(i, pi, { dayOfWeek: Number(e.target.value) })}
                    options={PRICE_PERIOD_DAYS.map((d) => ({ value: String(d.value), label: d.label }))}
                  />
                  <Input
                    label="FROM"
                    aria-label={`PRICE PERIOD FROM ${pi + 1}`}
                    type="time"
                    value={p.fromTime}
                    onChange={(e) => patchPeriod(i, pi, { fromTime: e.target.value })}
                  />
                  <Input
                    label="TO"
                    aria-label={`PRICE PERIOD TO ${pi + 1}`}
                    type="time"
                    value={p.toTime}
                    onChange={(e) => patchPeriod(i, pi, { toTime: e.target.value })}
                  />
                  <Input
                    label="PRICE"
                    aria-label={`PRICE PERIOD PRICE ${pi + 1}`}
                    type="number"
                    step="0.01"
                    min="0"
                    value={p.price}
                    onChange={(e) => patchPeriod(i, pi, { price: e.target.value })}
                  />
                  <Input
                    label="LABEL"
                    aria-label={`PRICE PERIOD LABEL ${pi + 1}`}
                    value={p.label}
                    onChange={(e) => patchPeriod(i, pi, { label: e.target.value.toUpperCase() })}
                    placeholder="HAPPY HOUR"
                  />
                  <Button
                    size="sm"
                    variant="danger"
                    aria-label={`REMOVE PRICE PERIOD ${pi + 1}`}
                    onClick={() => removePeriod(i, pi)}
                  >
                    ✕
                  </Button>
                </div>
              ))
            )}
          </div>
        </div>
      ))}

      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" onClick={() => setServes((prev) => [...prev, emptyServe()])}>
          + ADD SERVE
        </Button>
        <Button size="sm" onClick={save} loading={saving}>SAVE SERVES</Button>
      </div>
    </div>
  )
}
