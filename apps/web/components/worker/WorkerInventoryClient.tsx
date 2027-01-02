'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { BarcodeScanner } from '@/components/worker/BarcodeScanner'
import { WorkerInventoryCreateForm } from '@/components/worker/WorkerInventoryCreateForm'
import { useWorkerImmersive } from '@/components/worker/useWorkerImmersive'
import { validateBarcode, validateBarcodeLabel } from '@/lib/inventory-barcodes'
import { summariseInventoryUsage, type InventoryUsageDetail } from '@/lib/inventory-usage'

// Worker inventory + barcode lookup (#703) and create-from-barcode (#704).
// Phone-first:
//   - top scan bar: camera scan, manual code entry and photo fallback
//   - searchable list of the venue's live inventory items with ON HAND
//   - product detail: name/category/unit/storage type/on-hand/locations,
//     barcodes (add/remove with optional EACH / CASE label), recipes, menu
//     items / how to serve, where-used summary
//   - unknown scan: the scanned code stays visible; with `worker.inventory.edit`
//     the worker can link it to an existing product or CREATE PRODUCT (opens
//     the create form with the code and an Open Food Facts lookup)
//   - list header: + CREATE PRODUCT (manual entry, barcode inside the form)
// Gated by `worker.inventory.view`; add/remove/link/create also need
// `worker.inventory.edit` (reported by the API as `canEdit`).

interface InventoryBarcodeLite {
  id: string
  code: string
  label: string | null
}

interface OnHand {
  qty: number
  unit: string
}

interface InventoryListItem {
  id: string
  name: string
  unit: string
  storageType: string
  onHand: OnHand
  category: { id: string; name: string } | null
  barcodes: InventoryBarcodeLite[]
}

interface InventoryDetailItem {
  id: string
  name: string
  unit: string
  storageType: string
  onHand: OnHand
  category: string | null
  categoryId: string | null
  storageLocations: {
    id: string
    sectionName: string | null
    departmentName: string | null
    qty: number | null
    notes: string | null
  }[]
  barcodes: InventoryBarcodeLite[]
}

interface DetailState {
  item: InventoryDetailItem
  usage: InventoryUsageDetail
}

const inputClass =
  'bg-black border border-grey-mid text-white font-mono text-xs px-2 py-2 outline-none focus:border-white placeholder:text-grey-light'

function formatOnHand(onHand: OnHand | null | undefined): string {
  const qty = Number(onHand?.qty)
  const rounded = Number.isFinite(qty) ? Math.round(qty * 1000) / 1000 : 0
  const unit = onHand?.unit ?? ''
  return unit ? `${rounded} ${unit}` : String(rounded)
}

export function WorkerInventoryClient() {
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [items, setItems] = useState<InventoryListItem[]>([])
  const [canEdit, setCanEdit] = useState(false)

  const [query, setQuery] = useState('')
  const [scanCode, setScanCode] = useState('')
  const [scanning, setScanning] = useState(false)
  const [lookupBusy, setLookupBusy] = useState(false)
  const [scanError, setScanError] = useState('')
  const [unknown, setUnknown] = useState<{ code: string } | null>(null)
  const [linkQuery, setLinkQuery] = useState('')
  const [linkBusy, setLinkBusy] = useState<string | null>(null)
  const [linkError, setLinkError] = useState('')

  const [detail, setDetail] = useState<DetailState | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [addCode, setAddCode] = useState('')
  const [addLabel, setAddLabel] = useState('')
  const [barcodeBusy, setBarcodeBusy] = useState(false)
  const [barcodeError, setBarcodeError] = useState('')
  const [creating, setCreating] = useState<{ code: string | null } | null>(null)

  useWorkerImmersive(Boolean(detail) || creating !== null)

  const loadList = useCallback(async () => {
    try {
      const r = await fetch('/api/worker/inventory')
      if (!r.ok) {
        setLoadError('COULD NOT LOAD INVENTORY.')
        return
      }
      const data = await r.json()
      setItems(Array.isArray(data.items) ? data.items : [])
      setCanEdit(Boolean(data.canEdit))
      setLoadError('')
    } catch {
      setLoadError('COULD NOT LOAD INVENTORY.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadList()
  }, [loadList])

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true)
    setDetailError('')
    try {
      const r = await fetch(`/api/worker/inventory/${id}`)
      if (!r.ok) {
        setDetailError('COULD NOT LOAD PRODUCT.')
        return
      }
      const data = await r.json()
      if (!data?.item) {
        setDetailError('COULD NOT LOAD PRODUCT.')
        return
      }
      setDetail({ item: data.item, usage: data.usage })
      setUnknown(null)
      setCanEdit(Boolean(data.canEdit))
    } catch {
      setDetailError('COULD NOT LOAD PRODUCT.')
    } finally {
      setDetailLoading(false)
    }
  }, [])

  const runLookup = useCallback(
    async (rawCode: string) => {
      const validated = validateBarcode(rawCode)
      if (!validated.ok) {
        setScanError(validated.error)
        return
      }
      setLookupBusy(true)
      setScanError('')
      setLinkError('')
      setScanning(false)
      try {
        const r = await fetch(
          `/api/worker/inventory/lookup?code=${encodeURIComponent(validated.code)}`,
        )
        if (r.status === 404) {
          const data = await r.json().catch(() => null)
          setUnknown({ code: typeof data?.code === 'string' ? data.code : validated.code })
          setLinkQuery('')
          return
        }
        if (!r.ok) {
          setScanError('LOOKUP FAILED — TRY AGAIN.')
          return
        }
        const data = await r.json()
        setUnknown(null)
        if (data?.item?.id) await loadDetail(String(data.item.id))
      } catch {
        setScanError('LOOKUP FAILED — TRY AGAIN.')
      } finally {
        setLookupBusy(false)
      }
    },
    [loadDetail],
  )

  const filteredItems = useMemo(() => {
    const needle = query.trim().toUpperCase()
    if (!needle) return items
    return items.filter((item) => {
      if (item.name.toUpperCase().includes(needle)) return true
      if (item.category?.name?.toUpperCase().includes(needle)) return true
      return item.barcodes.some((b) => b.code.toUpperCase().includes(needle))
    })
  }, [items, query])

  const linkCandidates = useMemo(() => {
    const needle = linkQuery.trim().toUpperCase()
    if (!needle) return items
    return items.filter((item) => {
      if (item.name.toUpperCase().includes(needle)) return true
      if (item.category?.name?.toUpperCase().includes(needle)) return true
      return item.barcodes.some((b) => b.code.toUpperCase().includes(needle))
    })
  }, [items, linkQuery])

  async function linkUnknownTo(itemId: string) {
    if (!unknown) return
    setLinkBusy(itemId)
    setLinkError('')
    try {
      const r = await fetch(`/api/worker/inventory/${itemId}/barcodes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: unknown.code }),
      })
      if (r.status === 409) {
        setLinkError('BARCODE IN USE — ALREADY LINKED TO ANOTHER PRODUCT.')
        return
      }
      if (!r.ok) {
        const data = await r.json().catch(() => null)
        setLinkError(typeof data?.error === 'string' ? data.error : 'LINK FAILED.')
        return
      }
      setUnknown(null)
      await loadDetail(itemId)
      void loadList()
    } catch {
      setLinkError('LINK FAILED.')
    } finally {
      setLinkBusy(null)
    }
  }

  async function addBarcode() {
    if (!detail) return
    const codeResult = validateBarcode(addCode)
    if (!codeResult.ok) {
      setBarcodeError(codeResult.error)
      return
    }
    const labelResult = validateBarcodeLabel(addLabel)
    if (!labelResult.ok) {
      setBarcodeError(labelResult.error)
      return
    }
    setBarcodeBusy(true)
    setBarcodeError('')
    try {
      const r = await fetch(`/api/worker/inventory/${detail.item.id}/barcodes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: codeResult.code, label: labelResult.label }),
      })
      if (r.status === 409) {
        setBarcodeError('BARCODE IN USE — ALREADY LINKED TO ANOTHER PRODUCT.')
        return
      }
      if (!r.ok) {
        const data = await r.json().catch(() => null)
        setBarcodeError(typeof data?.error === 'string' ? data.error : 'ADD FAILED.')
        return
      }
      setAddCode('')
      setAddLabel('')
      await loadDetail(detail.item.id)
      void loadList()
    } catch {
      setBarcodeError('ADD FAILED.')
    } finally {
      setBarcodeBusy(false)
    }
  }

  async function removeBarcode(barcodeId: string) {
    if (!detail) return
    setBarcodeBusy(true)
    setBarcodeError('')
    try {
      const r = await fetch(
        `/api/worker/inventory/${detail.item.id}/barcodes/${barcodeId}`,
        { method: 'DELETE' },
      )
      if (!r.ok) {
        setBarcodeError('REMOVE FAILED.')
        return
      }
      await loadDetail(detail.item.id)
      void loadList()
    } catch {
      setBarcodeError('REMOVE FAILED.')
    } finally {
      setBarcodeBusy(false)
    }
  }

  function backToList() {
    setDetail(null)
    setDetailError('')
    setBarcodeError('')
    setAddCode('')
    setAddLabel('')
    void loadList()
  }

  function openCreate(code: string | null) {
    setUnknown(null)
    setLinkError('')
    setLinkQuery('')
    setScanError('')
    setCreating({ code })
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center">
        <p className="font-mono text-sm text-grey-light loading-cursor">LOADING</p>
      </div>
    )
  }

  if (creating) {
    return (
      <WorkerInventoryCreateForm
        initialBarcode={creating.code ?? ''}
        onCreated={(itemId) => {
          setCreating(null)
          void loadDetail(itemId)
          void loadList()
        }}
        onOpenExisting={(itemId) => {
          setCreating(null)
          void loadDetail(itemId)
          void loadList()
        }}
        onCancel={() => setCreating(null)}
      />
    )
  }

  if (detail) {
    const { item, usage } = detail
    return (
      <div className="min-h-screen bg-black px-4 pt-4 pb-28 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={backToList}
            className="font-mono text-xs uppercase text-warning border border-warning/40 px-2 py-1.5 hover:border-warning"
          >
            ← BACK TO LIST
          </button>
        </div>

        <div className="space-y-1">
          <h1 className="font-mono text-lg font-bold uppercase text-white break-words">
            {item.name}
          </h1>
          <p className="font-mono text-xs uppercase text-grey-light">
            {item.category ?? 'UNCATEGORISED'} · {item.unit} · {item.storageType}
          </p>
          <p className="font-mono text-xs font-bold uppercase text-white">
            ON HAND {formatOnHand(item.onHand)}
          </p>
        </div>

        <section className="border border-grey-mid bg-grey-dark p-3 space-y-2">
          <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-grey-light">
            STORAGE LOCATIONS
          </h2>
          {item.storageLocations.length === 0 ? (
            <p className="font-mono text-xs text-grey-light">NO STORAGE LOCATION SET.</p>
          ) : (
            <ul className="space-y-1">
              {item.storageLocations.map((loc) => (
                <li key={loc.id} className="font-mono text-xs text-white">
                  {loc.departmentName ? `${loc.departmentName} → ` : ''}
                  {loc.sectionName ?? 'UNKNOWN SECTION'}
                  {loc.qty != null ? ` · QTY ${loc.qty}` : ''}
                  {loc.notes ? (
                    <span className="block text-grey-light">{loc.notes}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="border border-grey-mid bg-grey-dark p-3 space-y-2">
          <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-grey-light">
            BARCODES
          </h2>
          {item.barcodes.length === 0 ? (
            <p className="font-mono text-xs text-grey-light">NO BARCODES LINKED.</p>
          ) : (
            <div className="space-y-1.5">
              {item.barcodes.map((barcode) => (
                <div
                  key={barcode.id}
                  className="flex items-center gap-2 border border-grey-mid px-2 py-1.5"
                >
                  <span className="font-mono text-sm text-white break-all flex-1">
                    {barcode.code}
                  </span>
                  {barcode.label && (
                    <span className="font-mono text-2xs uppercase border border-grey-mid px-1 text-grey-light">
                      {barcode.label}
                    </span>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => void removeBarcode(barcode.id)}
                      disabled={barcodeBusy}
                      className="font-mono text-xs uppercase text-danger hover:text-white border border-grey-mid px-1.5 py-0.5"
                    >
                      REMOVE
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {canEdit ? (
            <div className="space-y-2 pt-2 border-t border-grey-mid">
              <div className="flex flex-wrap gap-2">
                <input
                  aria-label="BARCODE"
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="BARCODE"
                  value={addCode}
                  onChange={(e) => setAddCode(e.target.value)}
                  className={`${inputClass} flex-1 min-w-[8rem]`}
                />
                <input
                  aria-label="LABEL (E.G. EACH / CASE)"
                  type="text"
                  autoComplete="off"
                  placeholder="LABEL (E.G. EACH / CASE)"
                  value={addLabel}
                  onChange={(e) => setAddLabel(e.target.value)}
                  className={`${inputClass} w-44`}
                />
                <button
                  type="button"
                  onClick={() => void addBarcode()}
                  disabled={barcodeBusy || !addCode.trim()}
                  className="font-mono text-xs uppercase font-bold border border-white text-white px-3 py-2 hover:bg-white hover:text-black disabled:opacity-40"
                >
                  ADD
                </button>
              </div>
              {barcodeError && <p className="font-mono text-xs text-danger">{barcodeError}</p>}
            </div>
          ) : (
            <p className="font-mono text-xs text-grey-light">
              BARCODES ARE READ-ONLY — ASK A MANAGER TO CHANGE THEM.
            </p>
          )}
        </section>

        <section className="border border-grey-mid bg-grey-dark p-3 space-y-2">
          <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-grey-light">
            RECIPES
          </h2>
          {usage.recipes.length === 0 ? (
            <p className="font-mono text-xs text-grey-light">NOT USED IN ANY RECIPES.</p>
          ) : (
            <ul className="space-y-1">
              {usage.recipes.map((recipe) => (
                <li key={recipe.id} className="font-mono text-xs text-white">
                  {recipe.name}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="border border-grey-mid bg-grey-dark p-3 space-y-2">
          <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-grey-light">
            MENU ITEMS / HOW TO SERVE
          </h2>
          {usage.products.length === 0 && usage.serves.length === 0 ? (
            <p className="font-mono text-xs text-grey-light">NOT LINKED TO ANY MENU ITEMS.</p>
          ) : (
            <div className="space-y-2">
              {usage.products.map((product) => (
                <div key={product.id} className="font-mono text-xs text-white">
                  {product.name}
                  {product.howToServe && (
                    <span className="block text-grey-light">HOW TO SERVE: {product.howToServe}</span>
                  )}
                </div>
              ))}
              {usage.serves.map((serve) => (
                <div key={serve.id} className="font-mono text-xs text-white">
                  {serve.menuItemName}
                  {serve.label ? ` — ${serve.label}` : ''} ({serve.method})
                  {serve.recipeName && (
                    <span className="block text-grey-light">RECIPE: {serve.recipeName}</span>
                  )}
                  {serve.howToServe && (
                    <span className="block text-grey-light">HOW TO SERVE: {serve.howToServe}</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {usage.menus.length > 0 && (
          <section className="border border-grey-mid bg-grey-dark p-3 space-y-2">
            <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-grey-light">
              MENUS
            </h2>
            <ul className="space-y-1">
              {usage.menus.map((menu) => (
                <li key={menu.id} className="font-mono text-xs text-white">
                  {menu.name}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="border border-grey-mid bg-grey-dark p-3 space-y-1">
          <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-grey-light">
            WHERE USED
          </h2>
          <p className="font-mono text-xs text-white">{summariseInventoryUsage(usage)}</p>
        </section>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-black px-4 pt-4 pb-28 space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-1">
          <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">
            INVENTORY
          </h1>
          <p className="font-mono text-xs uppercase text-grey-light">
            SCAN A BARCODE OR PICK A PRODUCT
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => openCreate(null)}
            className="shrink-0 font-mono text-xs uppercase font-bold border border-white text-white px-3 py-1.5 hover:bg-white hover:text-black"
          >
            + CREATE PRODUCT
          </button>
        )}
      </div>

      <div className="space-y-2">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void runLookup(scanCode)
          }}
          className="flex gap-2"
        >
          <input
            aria-label="SCAN BARCODE"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder="ENTER BARCODE"
            value={scanCode}
            onChange={(e) => setScanCode(e.target.value)}
            className={`${inputClass} flex-1`}
          />
          <button
            type="submit"
            disabled={lookupBusy}
            className="font-mono text-xs uppercase font-bold border border-white text-white px-3 py-2 hover:bg-white hover:text-black disabled:opacity-40"
          >
            LOOK UP
          </button>
        </form>
        <button
          type="button"
          onClick={() => setScanning((open) => !open)}
          className="w-full font-mono text-xs uppercase border border-grey-mid text-grey-light px-3 py-2 hover:border-white hover:text-white"
        >
          {scanning ? 'HIDE CAMERA' : 'SCAN WITH CAMERA'}
        </button>
        {lookupBusy && (
          <p className="font-mono text-xs text-grey-light loading-cursor">LOOKING UP</p>
        )}
        {scanError && <p className="font-mono text-xs text-danger">{scanError}</p>}
      </div>

      {scanning && (
        <BarcodeScanner
          onDetected={(code) => {
            setScanCode(code)
            void runLookup(code)
          }}
          onCancel={() => setScanning(false)}
        />
      )}

      {unknown ? (
        <div className="border border-warning/50 bg-warning/10 p-4 space-y-3">
          <div className="space-y-1">
            <p className="font-mono text-xs font-bold uppercase text-warning">NOT FOUND</p>
            <p className="font-mono text-sm text-white break-all">
              SCANNED CODE: <span>{unknown.code}</span>
            </p>
          </div>

          {canEdit ? (
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => openCreate(unknown.code)}
                className="w-full font-mono text-xs uppercase font-bold border border-white text-white px-3 py-2 hover:bg-white hover:text-black"
              >
                CREATE PRODUCT
              </button>
              <div className="space-y-2">
                <p className="font-mono text-xs font-bold uppercase text-grey-light">
                  LINK TO PRODUCT
                </p>
                <input
                  aria-label="SEARCH PRODUCTS TO LINK"
                  type="text"
                  placeholder="SEARCH PRODUCTS..."
                  value={linkQuery}
                  onChange={(e) => setLinkQuery(e.target.value)}
                  className={`${inputClass} w-full`}
                />
                <div className="max-h-60 overflow-y-auto divide-y divide-grey-mid border border-grey-mid">
                  {linkCandidates.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      disabled={linkBusy !== null}
                      onClick={() => void linkUnknownTo(item.id)}
                      className="block w-full text-left px-3 py-2 hover:bg-grey-dark disabled:opacity-40"
                    >
                      <span className="block font-mono text-xs font-bold uppercase text-white">
                        {item.name}
                      </span>
                      <span className="block font-mono text-2xs uppercase text-grey-light">
                        {item.category?.name ?? 'UNCATEGORISED'} · {item.unit} ·{' '}
                        {item.barcodes.length > 0
                          ? `${item.barcodes.length} BARCODE`
                          : 'NO BARCODE'}
                      </span>
                    </button>
                  ))}
                  {linkCandidates.length === 0 && (
                    <p className="font-mono text-xs text-grey-light px-3 py-2">
                      NO MATCHING PRODUCT.
                    </p>
                  )}
                </div>
                {linkError && <p className="font-mono text-xs text-danger">{linkError}</p>}
              </div>
            </div>
          ) : (
            <p className="font-mono text-xs text-grey-light">
              ASK A MANAGER TO LINK THIS CODE TO A PRODUCT.
            </p>
          )}

          <button
            type="button"
            onClick={() => {
              setUnknown(null)
              setLinkError('')
              setLinkQuery('')
            }}
            className="font-mono text-xs uppercase border border-grey-mid text-grey-light px-3 py-1.5 hover:border-white hover:text-white"
          >
            CLEAR
          </button>
        </div>
      ) : (
        <>
          <input
            aria-label="SEARCH PRODUCTS OR BARCODES"
            type="text"
            placeholder="SEARCH PRODUCTS OR BARCODES..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className={`${inputClass} w-full`}
          />

          {detailLoading && (
            <p className="font-mono text-xs text-grey-light loading-cursor">LOADING PRODUCT</p>
          )}
          {detailError && <p className="font-mono text-xs text-danger">{detailError}</p>}
          {loadError && <p className="font-mono text-xs text-danger">{loadError}</p>}

          <div className="space-y-2">
            {filteredItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => void loadDetail(item.id)}
                className="w-full text-left bg-grey-dark border border-grey-mid p-3 hover:border-white transition-colors flex flex-col gap-1"
              >
                <span className="font-mono text-sm font-bold uppercase text-white">
                  {item.name}
                </span>
                <span className="font-mono text-xs uppercase text-grey-light">
                  {item.category?.name ?? 'UNCATEGORISED'} · {item.unit} · {item.storageType}
                </span>
                <span className="font-mono text-xs font-bold uppercase text-white">
                  ON HAND {formatOnHand(item.onHand)}
                </span>
                {item.barcodes.length > 0 && (
                  <span className="flex flex-wrap gap-1">
                    {item.barcodes.map((barcode) => (
                      <span
                        key={barcode.id}
                        className="font-mono text-2xs text-grey-light border border-grey-mid px-1"
                      >
                        {barcode.code}
                        {barcode.label ? ` ${barcode.label}` : ''}
                      </span>
                    ))}
                  </span>
                )}
              </button>
            ))}
            {filteredItems.length === 0 && (
              <p className="font-mono text-xs text-grey-light">
                {items.length === 0 ? 'NO INVENTORY ITEMS YET.' : 'NO MATCHING PRODUCTS.'}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  )
}
