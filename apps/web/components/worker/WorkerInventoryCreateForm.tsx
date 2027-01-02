'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { BarcodeScanner } from '@/components/worker/BarcodeScanner'
import { validateBarcode } from '@/lib/inventory-barcodes'
import { composeProductName, type OpenFoodFactsDraft } from '@/lib/open-food-facts'

// Worker create-product form (#704). Manual entry or scan-first:
//   - BARCODE can be typed or camera-scanned; LOOK UP asks the server for an
//     Open Food Facts prefill. The lookup never saves — every field stays
//     editable and SAVE is the only write.
//   - The scanned code is pre-linked on save. No-match / unavailable / non-GTIN
//     codes fall back to a blank form with the code still filled in.
//   - Brand has no inventory column, so it is folded into NAME on save
//     (`composeProductName`); quantity/ingredients are read-only lookup hints.
//   - A live duplicate barcode shows ALREADY LINKED TO <NAME> + OPEN PRODUCT
//     and blocks saving a duplicate.
//   - The remote Open Food Facts image is kept in `imageUrls` when KEEP IMAGE
//     is on (no download/re-host).

const inputClass =
  'bg-black border border-grey-mid text-white font-mono text-xs px-2 py-2 outline-none focus:border-white placeholder:text-grey-light'
const selectClass =
  'w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-2 outline-none focus:border-white'
const labelClass = 'block font-mono text-2xs uppercase tracking-wider text-grey-light mb-1'

interface CategoryOption {
  id: string
  name: string
  tab: string | null
  isBuiltIn: boolean
}

type LookupStatus = 'idle' | 'looking' | 'found' | 'no_match' | 'unavailable'

interface DuplicateState {
  itemId: string
  itemName: string
}

interface Hints {
  quantity: string | null
  ingredients: string | null
  categories: string[]
}

interface WorkerInventoryCreateFormProps {
  /** Scanned barcode pre-linked when the form opens (triggers one lookup). */
  initialBarcode?: string
  onCreated: (itemId: string) => void
  onOpenExisting: (itemId: string) => void
  onCancel: () => void
}

function parseWholeQty(value: string): number | null {
  const trimmed = value.trim()
  if (!trimmed) return 0
  const n = Number(trimmed)
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) return null
  return n
}

function normaliseInitialBarcode(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const validated = validateBarcode(trimmed)
  return validated.ok ? validated.code : trimmed
}

export function WorkerInventoryCreateForm({
  initialBarcode = '',
  onCreated,
  onOpenExisting,
  onCancel,
}: WorkerInventoryCreateFormProps) {
  const [categories, setCategories] = useState<CategoryOption[]>([])
  const [categoriesLoading, setCategoriesLoading] = useState(true)
  const [categoriesError, setCategoriesError] = useState('')

  const [name, setName] = useState('')
  const [brand, setBrand] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [unit, setUnit] = useState('EA')
  const [storageType, setStorageType] = useState('AMBIENT')
  const [totalQty, setTotalQty] = useState('0')
  const [defaultParLevel, setDefaultParLevel] = useState('0')
  const [allergyInfo, setAllergyInfo] = useState('')

  const [barcode, setBarcode] = useState(() => normaliseInitialBarcode(initialBarcode))
  const [barcodeError, setBarcodeError] = useState('')
  const [scanning, setScanning] = useState(false)

  const [lookupStatus, setLookupStatus] = useState<LookupStatus>('idle')
  const [hints, setHints] = useState<Hints | null>(null)
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [keepImage, setKeepImage] = useState(true)
  const [duplicate, setDuplicate] = useState<DuplicateState | null>(null)

  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const didAutoLookup = useRef(false)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const r = await fetch('/api/worker/inventory/categories')
        if (!r.ok) {
          if (!cancelled) setCategoriesError('COULD NOT LOAD CATEGORIES.')
          return
        }
        const data = await r.json().catch(() => null)
        if (cancelled) return
        setCategories(Array.isArray(data?.categories) ? data.categories : [])
        setCategoriesError('')
      } catch {
        if (!cancelled) setCategoriesError('COULD NOT LOAD CATEGORIES.')
      } finally {
        if (!cancelled) setCategoriesLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const runLookup = useCallback(async (rawCode: string) => {
    setBarcodeError('')
    setSaveError('')
    const validated = validateBarcode(rawCode)
    if (!validated.ok) {
      setBarcodeError(validated.error)
      return
    }
    const code = validated.code
    setBarcode(code)
    setDuplicate(null)
    setScanning(false)
    setLookupStatus('looking')
    try {
      const r = await fetch(
        `/api/worker/inventory/open-food-facts?code=${encodeURIComponent(code)}`,
      )
      if (r.status === 409) {
        const data = await r.json().catch(() => null)
        const item = data?.item
        setLookupStatus('idle')
        if (item?.id) {
          setDuplicate({
            itemId: String(item.id),
            itemName:
              typeof item.name === 'string' && item.name ? item.name : 'ANOTHER PRODUCT',
          })
        } else {
          setSaveError('BARCODE ALREADY LINKED TO ANOTHER PRODUCT.')
        }
        return
      }
      if (!r.ok) {
        setHints(null)
        setImageUrl(null)
        setLookupStatus('unavailable')
        return
      }
      const data = await r.json().catch(() => null)
      if (data?.status === 'found' && data?.draft) {
        const draft = data.draft as OpenFoodFactsDraft
        setName(typeof draft.name === 'string' ? draft.name.toUpperCase() : '')
        setBrand(typeof draft.brand === 'string' ? draft.brand.toUpperCase() : '')
        setAllergyInfo(Array.isArray(draft.allergens) ? draft.allergens.join(', ') : '')
        setImageUrl(typeof draft.imageUrl === 'string' && draft.imageUrl ? draft.imageUrl : null)
        setKeepImage(true)
        setHints({
          quantity: typeof draft.quantity === 'string' ? draft.quantity : null,
          ingredients: typeof draft.ingredients === 'string' ? draft.ingredients : null,
          categories: Array.isArray(draft.categories) ? draft.categories : [],
        })
        setLookupStatus('found')
        return
      }
      if (data?.status === 'no_match') {
        setHints(null)
        setImageUrl(null)
        setKeepImage(true)
        setLookupStatus('no_match')
        return
      }
      setHints(null)
      setImageUrl(null)
      setKeepImage(true)
      setLookupStatus('unavailable')
    } catch {
      setHints(null)
      setImageUrl(null)
      setKeepImage(true)
      setLookupStatus('unavailable')
    }
  }, [])

  useEffect(() => {
    if (didAutoLookup.current) return
    if (!initialBarcode.trim()) return
    didAutoLookup.current = true
    void runLookup(initialBarcode)
  }, [initialBarcode, runLookup])

  const statusText =
    lookupStatus === 'looking'
      ? 'LOOKING UP…'
      : lookupStatus === 'found'
        ? 'PREFILLED FROM OPEN FOOD FACTS — CHECK EVERY FIELD'
        : lookupStatus === 'no_match'
          ? 'NO MATCH — ENTER DETAILS'
          : lookupStatus === 'unavailable'
            ? 'LOOKUP UNAVAILABLE — ENTER DETAILS'
            : ''

  const canSave = !saving && name.trim().length > 0 && categoryId !== '' && duplicate === null

  function handleBarcodeChange(value: string) {
    setBarcode(value)
    setBarcodeError('')
    setDuplicate(null)
    if (lookupStatus !== 'idle') {
      setLookupStatus('idle')
      setHints(null)
      setImageUrl(null)
      setKeepImage(true)
    }
  }

  async function save() {
    if (!name.trim() || !categoryId || duplicate) return
    setSaveError('')
    setBarcodeError('')

    const qty = parseWholeQty(totalQty)
    if (qty === null) {
      setSaveError('ON HAND MUST BE A NON-NEGATIVE WHOLE NUMBER.')
      return
    }
    const par = parseWholeQty(defaultParLevel)
    if (par === null) {
      setSaveError('PAR LEVEL MUST BE A NON-NEGATIVE WHOLE NUMBER.')
      return
    }

    const barcodeEntries: { code: string; label: null }[] = []
    if (barcode.trim()) {
      const validated = validateBarcode(barcode)
      if (!validated.ok) {
        setBarcodeError(validated.error)
        return
      }
      barcodeEntries.push({ code: validated.code, label: null })
    }

    setSaving(true)
    try {
      const r = await fetch('/api/worker/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: composeProductName(name, brand),
          categoryId,
          unit: unit.trim().toUpperCase() || 'EA',
          storageType,
          totalQty: qty,
          defaultParLevel: par,
          allergyInfo: allergyInfo.trim() ? allergyInfo.trim() : null,
          imageUrls: keepImage && imageUrl ? [imageUrl] : [],
          barcodes: barcodeEntries,
        }),
      })

      if (r.status === 409) {
        const data = await r.json().catch(() => null)
        const conflict = Array.isArray(data?.conflicts) ? data.conflicts[0] : null
        if (conflict?.itemId) {
          setDuplicate({
            itemId: String(conflict.itemId),
            itemName:
              typeof conflict.itemName === 'string' && conflict.itemName
                ? conflict.itemName
                : 'ANOTHER PRODUCT',
          })
        } else if (data?.item?.id) {
          setDuplicate({
            itemId: String(data.item.id),
            itemName:
              typeof data.item.name === 'string' && data.item.name
                ? data.item.name
                : 'ANOTHER PRODUCT',
          })
        } else {
          setSaveError('BARCODE ALREADY LINKED TO ANOTHER PRODUCT.')
        }
        return
      }
      if (!r.ok) {
        const data = await r.json().catch(() => null)
        setSaveError(
          typeof data?.error === 'string' ? data.error.toUpperCase() : 'SAVE FAILED.',
        )
        return
      }
      const data = await r.json().catch(() => null)
      const id = data?.item?.id
      if (typeof id !== 'string' || !id) {
        setSaveError('SAVE FAILED.')
        return
      }
      onCreated(id)
    } catch {
      setSaveError('SAVE FAILED.')
    } finally {
      setSaving(false)
    }
  }

  const hasHints =
    Boolean(hints?.quantity) ||
    Boolean(hints?.ingredients) ||
    (hints?.categories.length ?? 0) > 0

  return (
    <div className="min-h-screen bg-black px-4 pt-4 pb-28 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="font-mono text-xs uppercase text-warning border border-warning/40 px-2 py-1.5 hover:border-warning disabled:opacity-40"
        >
          ← BACK TO INVENTORY
        </button>
      </div>

      <div className="space-y-1">
        <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">
          CREATE PRODUCT
        </h1>
        <p className="font-mono text-xs uppercase text-grey-light">
          SCAN A BARCODE OR ENTER THE PRODUCT BY HAND
        </p>
      </div>

      {duplicate && (
        <div className="border border-warning/50 bg-warning/10 p-3 space-y-2">
          <p className="font-mono text-xs font-bold uppercase text-warning">
            ALREADY LINKED TO {duplicate.itemName}
          </p>
          <button
            type="button"
            onClick={() => onOpenExisting(duplicate.itemId)}
            className="font-mono text-xs uppercase font-bold border border-white text-white px-3 py-1.5 hover:bg-white hover:text-black"
          >
            OPEN PRODUCT
          </button>
        </div>
      )}

      <div className="border border-grey-mid bg-grey-dark p-3 space-y-2">
        <span className={labelClass}>BARCODE</span>
        <div className="flex flex-wrap gap-2">
          <input
            aria-label="BARCODE"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder="BARCODE"
            value={barcode}
            onChange={(e) => handleBarcodeChange(e.target.value)}
            className={`${inputClass} flex-1 min-w-[8rem]`}
          />
          <button
            type="button"
            onClick={() => void runLookup(barcode)}
            disabled={!barcode.trim() || lookupStatus === 'looking'}
            className="font-mono text-xs uppercase font-bold border border-white text-white px-3 py-2 hover:bg-white hover:text-black disabled:opacity-40"
          >
            LOOK UP
          </button>
        </div>
        {barcodeError && <p className="font-mono text-xs text-danger">{barcodeError}</p>}
        <button
          type="button"
          onClick={() => setScanning((open) => !open)}
          className="w-full font-mono text-xs uppercase border border-grey-mid text-grey-light px-3 py-2 hover:border-white hover:text-white"
        >
          {scanning ? 'HIDE CAMERA' : 'SCAN WITH CAMERA'}
        </button>
        {scanning && (
          <BarcodeScanner
            onDetected={(code) => void runLookup(code)}
            onCancel={() => setScanning(false)}
          />
        )}
        {statusText && (
          <p
            className={`font-mono text-xs uppercase ${
              lookupStatus === 'found'
                ? 'text-white font-bold'
                : lookupStatus === 'looking'
                  ? 'text-grey-light loading-cursor'
                  : 'text-warning'
            }`}
          >
            {statusText}
          </p>
        )}
        {lookupStatus === 'found' && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            DATA FROM OPEN FOOD FACTS
          </p>
        )}
      </div>

      {imageUrl && (
        <div className="border border-grey-mid bg-grey-dark p-3 space-y-2">
          <img
            src={imageUrl}
            alt="PRODUCT IMAGE"
            className="w-full max-h-48 object-contain bg-black border border-grey-mid"
          />
          <label className="flex items-center gap-2 font-mono text-xs uppercase text-white">
            <input
              type="checkbox"
              checked={keepImage}
              onChange={(e) => setKeepImage(e.target.checked)}
              className="accent-white"
            />
            KEEP IMAGE
          </label>
        </div>
      )}

      {hasHints && (
        <div className="border border-grey-mid bg-grey-dark p-3 space-y-1">
          <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">
            OPEN FOOD FACTS HINTS — NOT SAVED
          </p>
          {hints?.quantity && (
            <p className="font-mono text-xs text-white">QUANTITY: {hints.quantity}</p>
          )}
          {hints?.ingredients && (
            <p className="font-mono text-xs text-white">INGREDIENTS: {hints.ingredients}</p>
          )}
          {hints && hints.categories.length > 0 && (
            <p className="font-mono text-xs text-white">
              CATEGORIES: {hints.categories.join(', ')}
            </p>
          )}
        </div>
      )}

      <div className="space-y-3">
        <label className="block">
          <span className={labelClass}>NAME*</span>
          <input
            aria-label="NAME"
            type="text"
            autoComplete="off"
            placeholder="PRODUCT NAME"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={`${inputClass} w-full`}
          />
        </label>

        <label className="block">
          <span className={labelClass}>BRAND</span>
          <input
            aria-label="BRAND"
            type="text"
            autoComplete="off"
            placeholder="BRAND (ADDED TO NAME ON SAVE)"
            value={brand}
            onChange={(e) => setBrand(e.target.value)}
            className={`${inputClass} w-full`}
          />
        </label>

        <label className="block">
          <span className={labelClass}>CATEGORY*</span>
          <select
            aria-label="CATEGORY"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            disabled={categoriesLoading}
            className={selectClass}
          >
            <option value="">SELECT CATEGORY</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </label>
        {categoriesLoading && (
          <p className="font-mono text-xs text-grey-light loading-cursor">LOADING CATEGORIES</p>
        )}
        {categoriesError && <p className="font-mono text-xs text-danger">{categoriesError}</p>}

        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={labelClass}>UNIT*</span>
            <input
              aria-label="UNIT"
              type="text"
              autoComplete="off"
              placeholder="EA"
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              className={`${inputClass} w-full`}
            />
          </label>
          <label className="block">
            <span className={labelClass}>STORAGE TYPE</span>
            <select
              aria-label="STORAGE TYPE"
              value={storageType}
              onChange={(e) => setStorageType(e.target.value)}
              className={selectClass}
            >
              <option value="AMBIENT">AMBIENT</option>
              <option value="CHILLED">CHILLED</option>
              <option value="FROZEN">FROZEN</option>
            </select>
          </label>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={labelClass}>ON HAND</span>
            <input
              aria-label="ON HAND"
              type="number"
              inputMode="numeric"
              min={0}
              step={1}
              value={totalQty}
              onChange={(e) => setTotalQty(e.target.value)}
              className={`${inputClass} w-full`}
            />
          </label>
          <label className="block">
            <span className={labelClass}>PAR LEVEL</span>
            <input
              aria-label="PAR LEVEL"
              type="number"
              inputMode="numeric"
              min={0}
              step={1}
              value={defaultParLevel}
              onChange={(e) => setDefaultParLevel(e.target.value)}
              className={`${inputClass} w-full`}
            />
          </label>
        </div>

        <label className="block">
          <span className={labelClass}>ALLERGY INFO</span>
          <input
            aria-label="ALLERGY INFO"
            type="text"
            autoComplete="off"
            placeholder="E.G. MILK, GLUTEN"
            value={allergyInfo}
            onChange={(e) => setAllergyInfo(e.target.value)}
            className={`${inputClass} w-full`}
          />
        </label>
      </div>

      {saveError && <p className="font-mono text-xs text-danger">{saveError}</p>}

      <button
        type="button"
        onClick={() => void save()}
        disabled={!canSave}
        className="w-full font-mono text-sm uppercase font-bold border border-white text-white px-3 py-3 hover:bg-white hover:text-black disabled:opacity-40"
      >
        {saving ? 'SAVING…' : 'SAVE'}
      </button>
    </div>
  )
}
