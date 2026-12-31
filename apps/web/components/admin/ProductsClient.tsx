'use client'

// #666 Phase 4 — the single PRODUCTS catalogue page.
// Filters ALL / PURCHASED / MADE / SOLD + search; each card shows build,
// used-in, serving options, modifiers, POS codes, prices + happy-hour periods,
// stock on hand and supplier. Read-only v1: inline actions open the existing
// serves / options editors, and links jump to the recipe / item editors.

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { MenuItemServesEditor } from '@/components/admin/MenuItemServesEditor'
import { MenuItemOptionsEditor } from '@/components/admin/MenuItemOptionsEditor'
import { getActiveVenueId } from '@/lib/active-venue'
import { fromMinutes, venueNow } from '@/lib/availability'
import { dayOfWeekForDate } from '@/lib/service-schedule'
import { describeOptionGroup, formatPriceDelta } from '@/lib/menu-options'
import { describeServePrice, effectiveServePrice } from '@/lib/serve-pricing'
import {
  PRODUCT_FILTERS,
  filterProducts,
  formatStockOnHand,
  type ProductCard,
  type ProductFilter,
  type ProductServe,
  type ProductUsedIn,
} from '@/lib/products'

const LINK_BUTTON =
  'font-mono text-xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:border-white hover:text-white'

function serveSizeText(serve: ProductServe): string {
  const bits: string[] = []
  if (serve.label) bits.push(serve.label)
  const qty = `${serve.qty}${serve.uomName ? ` ${serve.uomName}` : ''}`.trim()
  if (qty) bits.push(qty)
  return bits.join(' · ')
}

function hasUsedIn(usedIn: ProductUsedIn): boolean {
  return (
    usedIn.recipeLines.length > 0 ||
    usedIn.serves.length > 0 ||
    usedIn.optionChoices.length > 0 ||
    usedIn.menus.length > 0 ||
    usedIn.products.length > 0
  )
}

function ProductCardView({
  product: p,
  nowDow,
  nowHHmm,
  onOpenServes,
  onOpenOptions,
}: {
  product: ProductCard
  nowDow: number
  nowHHmm: string
  onOpenServes: (item: { id: string; name: string }) => void
  onOpenOptions: (item: { id: string; name: string }) => void
}) {
  return (
    <article
      className="border border-grey-mid p-4 space-y-3"
      data-testid={`product-card-${p.kind.toLowerCase()}-${p.id}`}
      data-kind={p.kind}
    >
      <header className="space-y-1">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <h2 className="font-mono text-sm font-bold uppercase tracking-wider text-white break-words">
            {p.name}
          </h2>
          <div className="flex items-center gap-1 flex-wrap">
            <span className="font-mono text-2xs uppercase border border-grey-mid px-1 text-grey-light">
              {p.kind}
            </span>
            {!p.isActive && (
              <span className="font-mono text-2xs uppercase border border-grey-mid px-1 text-grey-light">
                OFF
              </span>
            )}
            {p.isShared && (
              <span className="font-mono text-2xs uppercase border border-info px-1 text-info">
                SHARED FROM {p.sharedFromVenueName ?? 'VENUE'}
              </span>
            )}
          </div>
        </div>

        {p.kind === 'PURCHASED' && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            CATEGORY {p.categoryName ?? '—'} · UNIT {p.unit ?? '—'}
            {p.keg && p.keg.sizeLitres != null ? ` · KEG ${p.keg.sizeLitres}L` : ''}
            {p.keg?.brand ? ` · ${p.keg.brand}` : ''}
            {p.collectionPartner ? ` · COLLECTION ${p.collectionPartner}` : ''}
          </p>
        )}
        {p.kind === 'MADE' && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            YIELD {p.yieldQty ?? 1} {p.yieldUnit ?? ''}
            {' · '}
            {p.stockedRecipe ? `STOCKED AS ${p.stockedRecipe.itemName}` : 'NOT STOCKED'}
          </p>
        )}
        {p.kind === 'SOLD' && (
          <div className="font-mono text-2xs uppercase text-grey-light">
            PRICE <span className="text-white">${(p.price ?? 0).toFixed(2)}</span>
            {p.swiftPosId && (
              <>
                {' · '}POS <span className="text-info">{p.swiftPosId}</span>
              </>
            )}
            {p.variations.length > 0 && (
              <>
                {' · '}SIZES{' '}
                <span className="text-white">
                  {p.variations.map((v) => `${v.label} $${v.price.toFixed(2)}`).join(' · ')}
                </span>
              </>
            )}
          </div>
        )}
      </header>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 border border-grey-mid/60 p-2">
        <p className="font-mono text-xs uppercase text-grey-light">
          ON HAND: <span className="text-white">{formatStockOnHand(p.stockOnHand)}</span>
          {p.stockOnHand?.source === 'LEDGER' ? <span className="text-grey-light"> · LEDGER</span> : null}
        </p>
        <p className="font-mono text-xs uppercase text-grey-light">
          SUPPLIER: <span className="text-white">{p.supplier?.name ?? '—'}</span>
        </p>
      </div>

      <div>
        <h3 className="font-mono text-2xs uppercase tracking-wider text-grey-light">BUILD</h3>
        {p.build ? (
          <div className="mt-1 space-y-0.5">
            <p className="font-mono text-xs uppercase text-white">
              {p.build.recipeName}{' '}
              <span className="text-grey-light">
                — YIELD {p.build.yieldQty} {p.build.yieldUnit ?? ''}
              </span>
            </p>
            {p.build.lines.length === 0 ? (
              <p className="font-mono text-xs uppercase text-grey-light">NO INGREDIENT LINES YET.</p>
            ) : (
              p.build.lines.map((line) => (
                <p key={line.id} className="font-mono text-xs uppercase text-grey-light">
                  {line.qty} {line.uomName ?? ''}{' '}
                  {line.kind === 'RECIPE' ? (
                    <a
                      href="/admin/ops?tab=inventory&sub=recipes"
                      className="text-info hover:text-white underline"
                      title="Open the sub-recipe in RECIPES"
                    >
                      {line.name} (SUB-RECIPE)
                    </a>
                  ) : line.kind === 'PANTRY' ? (
                    <span className="text-white">
                      {line.name} <span className="text-grey-light">(PANTRY)</span>
                    </span>
                  ) : (
                    <span className="text-white">{line.name}</span>
                  )}
                </p>
              ))
            )}
          </div>
        ) : (
          <p className="font-mono text-xs uppercase text-grey-light mt-1">
            {p.kind === 'PURCHASED' ? 'BOUGHT IN — NO BUILD' : 'NO RECIPE'}
          </p>
        )}
      </div>

      {p.kind === 'SOLD' && (
        <>
          <div>
            <h3 className="font-mono text-2xs uppercase tracking-wider text-grey-light">
              SERVING OPTIONS ({p.serves.length})
            </h3>
            {p.serves.length === 0 ? (
              <p className="font-mono text-xs uppercase text-grey-light mt-1">
                NO SERVES — PRODUCT POS CODE AND PRICE ONLY.
              </p>
            ) : (
              p.serves.map((serve) => {
                const priceText = describeServePrice({
                  price: serve.price,
                  pricePeriods: serve.pricePeriods,
                })
                const fallback = p.price != null ? `$${p.price.toFixed(2)}` : null
                const now = effectiveServePrice(
                  { price: serve.price, label: serve.label, productPrice: p.price },
                  serve.pricePeriods,
                  nowDow,
                  nowHHmm,
                )
                return (
                  <div key={serve.id} className="mt-1 border border-grey-mid/60 p-2 space-y-0.5">
                    <p className="font-mono text-xs uppercase text-white">
                      {serveSizeText(serve) || 'SERVE'}{' '}
                      <span className="text-grey-light">
                        · {serve.method}
                        {serve.targetName ? ` · ${serve.targetName}` : ''}
                      </span>
                      {serve.swiftPosId && <span className="text-info"> · POS {serve.swiftPosId}</span>}
                    </p>
                    <p className="font-mono text-xs uppercase text-grey-light">
                      PRICE{' '}
                      <span className="text-white">
                        {priceText ?? (fallback ? `${fallback} (PRODUCT PRICE)` : '—')}
                      </span>
                    </p>
                    {now.source === 'PERIOD' && now.price != null && (
                      <p className="font-mono text-2xs uppercase text-gold">
                        NOW ${now.price.toFixed(2)}
                        {now.label ? ` · ${now.label}` : ''}
                      </p>
                    )}
                  </div>
                )
              })
            )}
          </div>

          <div>
            <h3 className="font-mono text-2xs uppercase tracking-wider text-grey-light">
              MODIFIERS / OPTIONS ({p.optionGroups.length})
            </h3>
            {p.optionGroups.length === 0 ? (
              <p className="font-mono text-xs uppercase text-grey-light mt-1">NO MODIFIERS.</p>
            ) : (
              p.optionGroups.map((group) => (
                <div key={group.id} className="mt-1 space-y-0.5">
                  <p className="font-mono text-xs uppercase text-white">{describeOptionGroup(group)}</p>
                  {group.choices.map((choice) => (
                    <p key={choice.id} className="font-mono text-xs uppercase text-grey-light">
                      {choice.action === 'REMOVE' ? 'REMOVE ' : 'ADD '}
                      {choice.name}{' '}
                      <span className="text-white">{formatPriceDelta(choice.priceDelta)}</span>
                      {choice.swiftPosCode && <span className="text-info"> · POS {choice.swiftPosCode}</span>}
                      {choice.targetName && <span> · {choice.targetName}</span>}
                    </p>
                  ))}
                </div>
              ))
            )}
          </div>
        </>
      )}

      <div>
        <h3 className="font-mono text-2xs uppercase tracking-wider text-grey-light">
          POS CODES ({p.posCodes.length})
        </h3>
        {p.posCodes.length === 0 ? (
          <p className="font-mono text-xs uppercase text-grey-light mt-1">NO POS CODES.</p>
        ) : (
          <div className="mt-1 flex flex-wrap gap-1">
            {p.posCodes.map((c, i) => (
              <span
                key={`${c.source}:${c.code}:${i}`}
                className="font-mono text-2xs uppercase border border-grey-mid px-1 py-0.5 text-white"
              >
                {c.code} <span className="text-grey-light">· {c.source} {c.label}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      <div>
        <h3 className="font-mono text-2xs uppercase tracking-wider text-grey-light">USED IN</h3>
        {hasUsedIn(p.usedIn) ? (
          <ul className="mt-1 space-y-0.5">
            {p.usedIn.recipeLines.map((u) => (
              <li key={`rl-${u.id}`} className="font-mono text-xs uppercase text-grey-light">
                RECIPE <span className="text-white">{u.recipeName}</span> — {u.qty} {u.uomName ?? ''}
              </li>
            ))}
            {p.usedIn.serves.map((u) => (
              <li key={`sv-${u.id}`} className="font-mono text-xs uppercase text-grey-light">
                SERVE <span className="text-white">{u.menuItemName}</span>
                {u.label ? ` · ${u.label}` : ''}
                {u.swiftPosId ? ` · POS ${u.swiftPosId}` : ''}
              </li>
            ))}
            {p.usedIn.optionChoices.map((u) => (
              <li key={`oc-${u.id}`} className="font-mono text-xs uppercase text-grey-light">
                OPTION <span className="text-white">{u.menuItemName}</span> · {u.groupName} / {u.choiceName}
                {u.action === 'REMOVE' ? ' (REMOVE)' : ''}
                {u.swiftPosCode ? ` · POS ${u.swiftPosCode}` : ''}
              </li>
            ))}
            {p.usedIn.menus.map((u, i) => (
              <li key={`mn-${u.menuId}-${i}`} className="font-mono text-xs uppercase text-grey-light">
                MENU <span className="text-white">{u.menuName}</span>
                {u.legacyStockLine ? ' · LEGACY STOCK LINE' : ''}
              </li>
            ))}
            {p.usedIn.products.map((u) => (
              <li key={`pr-${u.id}`} className="font-mono text-xs uppercase text-grey-light">
                PRODUCT <span className="text-white">{u.name}</span>
                {u.swiftPosId ? ` · POS ${u.swiftPosId}` : ''}
              </li>
            ))}
          </ul>
        ) : (
          <p className="font-mono text-xs uppercase text-grey-light mt-1">NOT USED YET.</p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-grey-mid pt-2">
        {p.kind === 'SOLD' && !p.isShared && (
          <>
            <Button size="sm" variant="ghost" onClick={() => onOpenServes({ id: p.id, name: p.name })}>
              SERVES
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onOpenOptions({ id: p.id, name: p.name })}>
              OPTIONS
            </Button>
          </>
        )}
        {p.kind === 'SOLD' && (
          <a
            href={`/admin/ops?tab=inventory&sub=menu-items&product=${encodeURIComponent(p.id)}`}
            className={LINK_BUTTON}
          >
            {p.isShared ? 'OPEN IN MENU ITEMS' : 'EDIT PRODUCT'}
          </a>
        )}
        {p.kind === 'MADE' && (
          <>
            <a href="/admin/ops?tab=inventory&sub=recipes" className={LINK_BUTTON}>
              EDIT RECIPE
            </a>
            {p.stockedRecipe && (
              <a href="/admin/ops?tab=inventory&sub=inventory" className={LINK_BUTTON}>
                OPEN STOCK ITEM
              </a>
            )}
          </>
        )}
        {p.kind === 'PURCHASED' && (
          <a href="/admin/ops?tab=inventory&sub=inventory" className={LINK_BUTTON}>
            EDIT ITEM
          </a>
        )}
      </div>
    </article>
  )
}

export function ProductsClient({
  role = 'ADMIN',
  sessionVenueId = '',
  defaultVenueId,
  venueTimezone = null,
}: {
  role?: string
  sessionVenueId?: string
  defaultVenueId?: string | null
  venueTimezone?: string | null
} = {}) {
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  const [products, setProducts] = useState<ProductCard[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState<ProductFilter>('ALL')
  const [search, setSearch] = useState('')
  const [servesFor, setServesFor] = useState<{ id: string; name: string } | null>(null)
  const [optionsFor, setOptionsFor] = useState<{ id: string; name: string } | null>(null)

  async function load(showSpinner = true) {
    if (showSpinner) setLoading(true)
    setError('')
    const venueParam = venueId ? `?venueId=${encodeURIComponent(venueId)}` : ''
    try {
      const res = await fetch(`/api/admin/products${venueParam}`)
      if (!res.ok) {
        setError('COULD NOT LOAD PRODUCTS')
        setProducts([])
      } else {
        const data = (await res.json()) as { products?: ProductCard[] }
        setProducts(Array.isArray(data.products) ? data.products : [])
      }
    } catch {
      setError('COULD NOT LOAD PRODUCTS')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venueId])

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      </div>
    )
  }

  const visible = filterProducts(products, filter, search)
  const now = venueNow(venueTimezone)
  const nowDow = dayOfWeekForDate(now.key)
  const nowHHmm = fromMinutes(now.minutes)

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">PRODUCTS</h1>
        <span className="font-mono text-xs text-grey-light">
          {visible.length} OF {products.length}
        </span>
      </div>

      <p className="font-mono text-xs uppercase text-grey-light">
        ONE CATALOGUE — PURCHASED STOCK, MADE RECIPES AND SOLD PRODUCTS WITH BUILD, USED-IN, POS CODES,
        PRICES AND STOCK ON HAND.
      </p>

      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-wrap gap-1">
          {PRODUCT_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={`font-mono text-xs uppercase px-2 py-1.5 border ${
                filter === f.id
                  ? 'border-white text-white'
                  : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="min-w-48 flex-1 max-w-md">
          <Input
            label="SEARCH"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="SEARCH NAME OR POS CODE..."
          />
        </div>
      </div>

      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

      {visible.length === 0 ? (
        <div className="border border-grey-mid p-8 text-center">
          <p className="font-mono text-xs uppercase text-grey-light">NO PRODUCTS MATCH THIS FILTER.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {visible.map((p) => (
            <ProductCardView
              key={`${p.kind}:${p.id}`}
              product={p}
              nowDow={nowDow}
              nowHHmm={nowHHmm}
              onOpenServes={setServesFor}
              onOpenOptions={setOptionsFor}
            />
          ))}
        </div>
      )}

      {servesFor && (
        <Modal
          isOpen
          onClose={() => setServesFor(null)}
          title={`SERVES — ${servesFor.name}`}
          size="lg"
        >
          <MenuItemServesEditor
            menuItemId={servesFor.id}
            menuItemName={servesFor.name}
            venueId={venueId}
            onSaved={() => {
              void load(false)
            }}
          />
        </Modal>
      )}

      {optionsFor && (
        <Modal
          isOpen
          onClose={() => setOptionsFor(null)}
          title={`OPTIONS — ${optionsFor.name}`}
          size="lg"
        >
          <MenuItemOptionsEditor
            menuItemId={optionsFor.id}
            menuItemName={optionsFor.name}
            onSaved={() => {
              void load(false)
            }}
          />
        </Modal>
      )}
    </div>
  )
}
