'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { validateBarcode } from '@/lib/inventory-barcodes'
import { composeProductName, isLookupableBarcode } from '@/lib/open-food-facts'
import {
  prefillInvoiceProduct,
  STORAGE_TYPES,
  type InvoiceProductStorageType,
} from '@/lib/invoice-prefill'
import type { InvoiceProductItem } from '@/lib/invoice-product-search'

interface CategoryOption {
  id: string
  name: string
  tab: string | null
  isBuiltIn?: boolean
}

interface OffCandidate {
  code: string | null
  name: string
  brand: string | null
  quantity: string | null
  allergenInfo?: string
}

export interface InvoiceCreateProductLine {
  description: string
  supplierSku?: string | null
  unit?: string | null
  unitPrice: number
  qty?: number
}

export interface InvoiceCreateProductResult {
  item: InvoiceProductItem & {
    categoryId?: string
    costPrice?: number | null
    allergyInfo?: string | null
    supplierId?: string | null
  }
  supplierCodeSaved: boolean
  aliasSaved: boolean
}

type LookupStatus = 'idle' | 'looking' | 'found' | 'no_match' | 'unavailable' | 'candidates'

/**
 * CREATE PRODUCT from an invoice line (#717 slice 1). Prefilled from the
 * reviewed line but every field stays editable (manual setup). The Open Food
 * Facts allergen lookup only prefills `allergyInfo` for review — it never
 * saves; SAVE is the only write. Barcode lookup runs once on open when the
 * SKU is a GTIN; otherwise LOOK UP ALLERGENS searches by name/brand and
 * returns candidates the user picks (the top hit is never auto-applied).
 */
export function InvoiceCreateProductForm({
  venueId,
  supplierId,
  supplierName,
  line,
  existingItems = [],
  onCancel,
  onCreated,
}: {
  venueId: string
  supplierId: string
  supplierName?: string
  line: InvoiceCreateProductLine
  existingItems?: { id: string; name: string }[]
  onCancel: () => void
  onCreated: (result: InvoiceCreateProductResult) => void
}) {
  const prefill = useMemo(
    () =>
      prefillInvoiceProduct({
        description: line.description,
        supplierSku: line.supplierSku,
        unit: line.unit,
        unitPrice: line.unitPrice,
      }),
    [line.description, line.supplierSku, line.unit, line.unitPrice],
  )

  const [categories, setCategories] = useState<CategoryOption[]>([])
  const [categoriesLoading, setCategoriesLoading] = useState(true)
  const [categoriesError, setCategoriesError] = useState('')

  const [name, setName] = useState(prefill.name)
  const [brand, setBrand] = useState(prefill.brand)
  const [categoryId, setCategoryId] = useState('')
  const [unit, setUnit] = useState(prefill.unit)
  const [storageType, setStorageType] = useState<InvoiceProductStorageType>(prefill.storageType)
  const [costPrice, setCostPrice] = useState(prefill.costPrice)
  const [allergyInfo, setAllergyInfo] = useState('')
  const [barcode, setBarcode] = useState(prefill.barcode)
  const [barcodeError, setBarcodeError] = useState('')

  const [lookupStatus, setLookupStatus] = useState<LookupStatus>('idle')
  const [lookupInfo, setLookupInfo] = useState<string | null>(null)
  const [lookupEmpty, setLookupEmpty] = useState(false)
  const [allergyFromLookup, setAllergyFromLookup] = useState(false)
  const [candidates, setCandidates] = useState<OffCandidate[]>([])

  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const didAutoLookup = useRef(false)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const params = new URLSearchParams({ venueId })
        const res = await fetch(`/api/admin/inventory/categories?${params.toString()}`)
        if (!res.ok) {
          if (!cancelled) setCategoriesError('COULD NOT LOAD CATEGORIES.')
          return
        }
        const data = await res.json().catch(() => null)
        if (cancelled) return
        const list: CategoryOption[] = Array.isArray(data)
          ? data
          : Array.isArray((data as { categories?: CategoryOption[] } | null)?.categories)
            ? ((data as { categories: CategoryOption[] }).categories)
            : []
        setCategories(list)
        if (prefill.categoryHint) {
          const match = list.find(
            (category) => category.name?.trim().toUpperCase() === prefill.categoryHint,
          )
          if (match) setCategoryId((prev) => prev || match.id)
        }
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
  }, [venueId, prefill.categoryHint])

  const applyLookupAllergens = useCallback(
    (allergenInfo: string | undefined, info: string | null) => {
      setLookupInfo(info)
      const value = typeof allergenInfo === 'string' ? allergenInfo.trim() : ''
      if (value) {
        setAllergyInfo(value)
        setAllergyFromLookup(true)
        setLookupEmpty(false)
      } else {
        setLookupEmpty(true)
      }
      setLookupStatus('found')
    },
    [],
  )

  const runBarcodeLookup = useCallback(
    async (rawCode: string) => {
      setSaveError('')
      setBarcodeError('')
      const validated = validateBarcode(rawCode)
      if (!validated.ok) {
        setBarcodeError(validated.error)
        return
      }
      const code = validated.code
      setCandidates([])
      setLookupInfo(null)
      setLookupEmpty(false)
      setLookupStatus('looking')
      try {
        const params = new URLSearchParams({ venueId, code })
        const res = await fetch(`/api/admin/supplier-invoices/open-food-facts?${params.toString()}`)
        const data = await res.json().catch(() => null)
        if (!res.ok || !data || data.status === 'unavailable') {
          setLookupStatus('unavailable')
          return
        }
        if (data.status === 'found' && data.draft) {
          const draft = data.draft as {
            name?: string
            brand?: string | null
            quantity?: string | null
          }
          const info =
            [draft.name, draft.brand, draft.quantity].filter(Boolean).join(' · ') || null
          applyLookupAllergens(data.allergenInfo, info)
          return
        }
        if (data.status === 'no_match') {
          setLookupStatus('no_match')
          return
        }
        setLookupStatus('unavailable')
      } catch {
        setLookupStatus('unavailable')
      }
    },
    [venueId, applyLookupAllergens],
  )

  const runNameSearch = useCallback(async () => {
    setSaveError('')
    setCandidates([])
    setLookupInfo(null)
    setLookupEmpty(false)
    setLookupStatus('looking')
    try {
      const params = new URLSearchParams({ venueId, q: line.description })
      if (brand.trim()) params.set('brand', brand.trim())
      const res = await fetch(`/api/admin/supplier-invoices/open-food-facts?${params.toString()}`)
      const data = await res.json().catch(() => null)
      if (res.status === 400) {
        setLookupStatus('no_match')
        return
      }
      if (!res.ok || !data || data.status === 'unavailable') {
        setLookupStatus('unavailable')
        return
      }
      if (data.status === 'found' && Array.isArray(data.candidates) && data.candidates.length > 0) {
        setCandidates(data.candidates as OffCandidate[])
        setLookupStatus('candidates')
        return
      }
      if (data.status === 'no_match') {
        setLookupStatus('no_match')
        return
      }
      setLookupStatus('unavailable')
    } catch {
      setLookupStatus('unavailable')
    }
  }, [venueId, line.description, brand])

  useEffect(() => {
    if (didAutoLookup.current) return
    if (!prefill.barcode.trim() || !isLookupableBarcode(prefill.barcode)) return
    didAutoLookup.current = true
    void runBarcodeLookup(prefill.barcode)
  }, [prefill.barcode, runBarcodeLookup])

  function lookUpAllergens() {
    setSaveError('')
    const code = barcode.trim()
    if (code && isLookupableBarcode(code)) {
      void runBarcodeLookup(code)
    } else {
      void runNameSearch()
    }
  }

  function pickCandidate(candidate: OffCandidate) {
    const info =
      [candidate.name, candidate.brand, candidate.quantity].filter(Boolean).join(' · ') || null
    applyLookupAllergens(candidate.allergenInfo, info)
    setCandidates([])
  }

  const composedName = composeProductName(name, brand)
  const duplicateName =
    composedName.length > 0 &&
    existingItems.some((item) => item.name.trim().toUpperCase() === composedName)

  const canSave = !saving && name.trim().length > 0 && categoryId !== ''

  async function save() {
    if (!name.trim() || !categoryId || saving) return
    setSaveError('')
    setBarcodeError('')

    if (allergyInfo.trim().length > 200) {
      setSaveError('ALLERGY INFO MUST BE 200 CHARACTERS OR FEWER.')
      return
    }
    const costText = costPrice.trim()
    let costValue: number | null = null
    if (costText) {
      const parsed = Number(costText)
      if (!Number.isFinite(parsed) || parsed < 0) {
        setSaveError('COST PRICE MUST BE A NON-NEGATIVE NUMBER (EX-GST).')
        return
      }
      costValue = parsed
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
      const res = await fetch('/api/admin/supplier-invoices/import/create-product', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId,
          supplierId,
          name: composedName,
          categoryId,
          unit: unit.trim().toUpperCase() || 'EA',
          storageType,
          costPrice: costValue,
          allergyInfo: allergyInfo.trim() ? allergyInfo.trim() : null,
          barcodes: barcodeEntries,
          supplierSku: line.supplierSku ?? null,
          description: line.description,
        }),
      })
      const data = await res.json().catch(() => null)
      if (res.status === 409) {
        const conflicts = Array.isArray(data?.conflicts) ? data.conflicts : []
        const conflict = conflicts[0] as { code?: string; itemName?: string | null } | undefined
        const detail = conflict?.itemName
          ? ` — ALREADY LINKED TO ${String(conflict.itemName).toUpperCase()}`
          : conflict?.code
            ? ` — ${String(conflict.code)}`
            : ''
        setSaveError(`BARCODE IN USE${detail}`)
        return
      }
      if (!res.ok) {
        setSaveError(
          String((data as { error?: string } | null)?.error ?? 'SAVE FAILED').toUpperCase(),
        )
        return
      }
      const item = (data as { item?: InvoiceCreateProductResult['item'] } | null)?.item
      if (!item || typeof item.id !== 'string' || !item.id) {
        setSaveError('SAVE FAILED')
        return
      }
      onCreated({
        item,
        supplierCodeSaved: Boolean((data as { supplierCodeSaved?: boolean }).supplierCodeSaved),
        aliasSaved: Boolean((data as { aliasSaved?: boolean }).aliasSaved),
      })
    } catch {
      setSaveError('COULD NOT REACH THE SERVER')
    } finally {
      setSaving(false)
    }
  }

  const statusText =
    lookupStatus === 'looking'
      ? 'LOOKING UP…'
      : lookupStatus === 'found'
        ? lookupEmpty
          ? 'FOUND ON OPEN FOOD FACTS — NO ALLERGEN TAGS LISTED, ENTER ALLERGENS'
          : 'FOUND ON OPEN FOOD FACTS — CHECK BEFORE SAVING'
        : lookupStatus === 'no_match'
          ? 'NO MATCH — ENTER ALLERGENS'
          : lookupStatus === 'unavailable'
            ? 'LOOKUP UNAVAILABLE — ENTER ALLERGENS'
            : lookupStatus === 'candidates'
              ? 'PICK A MATCHING PRODUCT TO PREFILL ALLERGENS'
              : ''

  return (
    <Modal isOpen onClose={onCancel} title="CREATE PRODUCT FROM INVOICE LINE" size="lg">
      <div className="space-y-4">
        <div className="space-y-1 border border-grey-mid p-2">
          <p className="font-mono text-xs uppercase text-white">{line.description}</p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            {supplierName ? `${supplierName} · ` : ''}
            {line.supplierSku ? `SKU ${line.supplierSku}` : 'NO SKU'}
            {prefill.packHint ? ` · PACK ${prefill.packHint}` : ''}
            {typeof line.unitPrice === 'number'
              ? ` · $${line.unitPrice.toFixed(2)} EX-GST`
              : ''}
          </p>
          <p className="font-mono text-2xs uppercase text-warning">
            PREFILLED FROM THE INVOICE LINE — REVIEW AND EDIT EVERY FIELD
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="NAME*"
            aria-label="NAME"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="PRODUCT NAME"
          />
          <Input
            label="BRAND"
            aria-label="BRAND"
            value={brand}
            onChange={(e) => setBrand(e.target.value)}
            placeholder="BRAND (ADDED TO NAME ON SAVE)"
          />
        </div>
        {duplicateName && (
          <p className="font-mono text-2xs uppercase text-warning">
            A PRODUCT WITH THIS NAME ALREADY EXISTS — LINK IT INSTEAD IF IT IS THE SAME ITEM.
          </p>
        )}

        <Select
          label="CATEGORY*"
          aria-label="CATEGORY"
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
          options={categories.map((category) => ({ value: category.id, label: category.name }))}
          placeholder={categoriesLoading ? 'LOADING CATEGORIES' : 'CHOOSE CATEGORY'}
          disabled={categoriesLoading}
        />
        {categoriesError && <p className="font-mono text-xs text-danger">{categoriesError}</p>}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input
            label="UNIT*"
            aria-label="UNIT"
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
            placeholder="EA"
          />
          <Select
            label="STORAGE TYPE"
            aria-label="STORAGE TYPE"
            value={storageType}
            onChange={(e) => setStorageType(e.target.value as InvoiceProductStorageType)}
            options={STORAGE_TYPES.map((type) => ({ value: type, label: type }))}
          />
          <Input
            label="COST PRICE (EX-GST)"
            aria-label="COST PRICE (EX-GST)"
            value={costPrice}
            onChange={(e) => setCostPrice(e.target.value)}
            inputMode="decimal"
            placeholder="0.00"
          />
        </div>

        <div className="border border-grey-mid p-3 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={lookUpAllergens}
              loading={lookupStatus === 'looking'}
              disabled={lookupStatus === 'looking'}
            >
              LOOK UP ALLERGENS
            </Button>
            <span className="font-mono text-2xs uppercase text-grey-light">
              OPEN FOOD FACTS — BEST EFFORT, NEVER SAVES
            </span>
          </div>
          {statusText && (
            <p
              className={`font-mono text-xs uppercase ${
                lookupStatus === 'found'
                  ? 'text-success'
                  : lookupStatus === 'looking'
                    ? 'text-grey-light loading-cursor'
                    : 'text-warning'
              }`}
            >
              {statusText}
            </p>
          )}
          {lookupInfo && (
            <p className="font-mono text-2xs uppercase text-grey-light">
              DATA FROM OPEN FOOD FACTS: {lookupInfo}
            </p>
          )}
          {lookupStatus === 'candidates' && candidates.length > 0 && (
            <div className="space-y-1">
              {candidates.map((candidate, index) => (
                <button
                  key={`${candidate.code ?? 'no-code'}-${candidate.name}-${index}`}
                  type="button"
                  onClick={() => pickCandidate(candidate)}
                  className="w-full text-left font-mono text-xs uppercase border border-grey-mid px-2 py-1.5 text-white hover:border-white"
                >
                  {[candidate.name, candidate.brand, candidate.quantity]
                    .filter(Boolean)
                    .join(' · ')}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-1">
          <Input
            label="ALLERGY INFO"
            aria-label="ALLERGY INFO"
            value={allergyInfo}
            onChange={(e) => setAllergyInfo(e.target.value)}
            placeholder="E.G. MILK, GLUTEN"
          />
          {allergyFromLookup && (
            <p className="font-mono text-2xs uppercase text-grey-light">
              ALLERGY INFO PREFILLED FROM OPEN FOOD FACTS — CHECK AND EDIT BEFORE SAVING
            </p>
          )}
        </div>

        <div className="space-y-1">
          <Input
            label="BARCODE"
            aria-label="BARCODE"
            value={barcode}
            onChange={(e) => {
              setBarcode(e.target.value)
              setBarcodeError('')
            }}
            placeholder="GTIN BARCODE (OPTIONAL)"
            error={barcodeError}
          />
          <p className="font-mono text-2xs uppercase text-grey-light">
            ONLY WHEN THE SUPPLIER SKU IS A GTIN (8/12/13/14 DIGITS) — A 12-DIGIT UPC IS SAVED AS GTIN-13.
          </p>
        </div>

        {saveError && (
          <p className="font-mono text-xs text-danger border border-danger p-2">{saveError}</p>
        )}

        <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
          <Button type="button" onClick={() => void save()} loading={saving} disabled={!canSave}>
            SAVE PRODUCT
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
            CANCEL
          </Button>
        </div>
      </div>
    </Modal>
  )
}
