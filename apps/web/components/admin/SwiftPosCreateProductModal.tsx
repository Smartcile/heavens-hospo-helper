'use client'

// Focused create-product dialog launched from a SwiftPOS menu-links row.
// Prefilled from the POS row, validated through the shared pure helper, and
// creates the MenuItem with the SwiftPOS code linked in the same POST.
// See MENUS.md §8.

import { useEffect, useMemo, useRef, useState } from 'react'
import { AllergenPicker } from '@/components/ui/AllergenPicker'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import { pushToast } from '@/components/ui/Toast'
import type { SwiftPosImportContext } from '@/components/admin/SwiftPosImportModal'
import { prefillProductFromSwiftPosRow, validateProductCreate } from '@/lib/swiftpos-create'
import type { MenuItemRef, ProductLinkRow } from '@/lib/swiftpos-products'
import { useDirty } from '@/lib/use-dirty'

interface SwiftPosCreateProductModalProps {
  isOpen: boolean
  onClose: () => void
  venueId: string
  row: ProductLinkRow | null
  menuItems: MenuItemRef[]
  importContext: SwiftPosImportContext
  onApplied?: () => void | Promise<void>
}

interface VariationRow {
  name: string
  price: string
}

export function SwiftPosCreateProductModal({
  isOpen,
  onClose,
  venueId,
  row,
  menuItems,
  importContext,
  onApplied,
}: SwiftPosCreateProductModalProps) {
  const rowCode = row?.inventoryCode ?? ''
  const rowDescription = row?.description ?? ''
  const rowPrice = row?.price ?? 0

  const [name, setName] = useState('')
  const [price, setPrice] = useState('0')
  const [description, setDescription] = useState('')
  const [shortDescription, setShortDescription] = useState('')
  const [recipeId, setRecipeId] = useState('')
  const [dietaryInfo, setDietaryInfo] = useState('')
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [imageUploading, setImageUploading] = useState(false)
  const [isVariable, setIsVariable] = useState(false)
  const [variations, setVariations] = useState<VariationRow[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [ready, setReady] = useState(false)
  const imageFileRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!isOpen || !rowCode) {
      setReady(false)
      return
    }
    const prefill = prefillProductFromSwiftPosRow({
      inventoryCode: rowCode,
      description: rowDescription,
      price: rowPrice,
    })
    setName(prefill.name)
    setPrice(String(prefill.price))
    setDescription(prefill.description)
    setShortDescription(prefill.shortDescription)
    setRecipeId(prefill.recipeId)
    setDietaryInfo(prefill.dietaryInfo)
    setImageUrl(prefill.imageUrl)
    setIsVariable(prefill.isVariable)
    setVariations(prefill.variations)
    setSaving(false)
    setError('')
    setConflict(false)
    setReady(true)
  }, [isOpen, rowCode, rowDescription, rowPrice, venueId])

  const { dirty, markClean } = useDirty(
    { name, price, description, shortDescription, recipeId, dietaryInfo, imageUrl, isVariable, variations },
    { enabled: isOpen && ready },
  )

  const validation = useMemo(
    () => validateProductCreate({ name, price, swiftPosId: rowCode }, { menuItems }),
    [name, price, rowCode, menuItems],
  )

  function addVariation() {
    setVariations((prev) => [...prev, { name: '', price: '' }])
  }

  function updateVariation(index: number, key: 'name' | 'price', value: string) {
    setVariations((prev) => prev.map((v, i) => (i === index ? { ...v, [key]: value } : v)))
  }

  function removeVariation(index: number) {
    setVariations((prev) => prev.filter((_, i) => i !== index))
  }

  async function uploadImage(file: File) {
    setImageUploading(true)
    try {
      const form = new FormData()
      form.append('file', file)
      const r = await fetch('/api/admin/upload', { method: 'POST', body: form })
      if (r.ok) {
        const data = await r.json()
        if (data?.url) setImageUrl(String(data.url))
      }
    } catch {
      /* upload failed — leave the image blank */
    } finally {
      setImageUploading(false)
    }
  }

  async function save() {
    if (!rowCode || !validation.ok || saving) return
    setSaving(true)
    setError('')
    setConflict(false)
    try {
      const res = await fetch('/api/admin/menu-items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId,
          swiftPosId: rowCode,
          name: name.trim().toUpperCase(),
          price: Number(price),
          description: description.trim() || null,
          shortDescription: shortDescription.trim() || null,
          recipeId: recipeId || null,
          dietaryInfo: dietaryInfo.trim() || null,
          imageUrl: imageUrl || null,
          isVariable,
          variations:
            isVariable && variations.length > 0
              ? variations.map((v) => ({
                  name: v.name.trim().toUpperCase(),
                  price: Number(v.price) || 0,
                }))
              : null,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(String(body.error ?? 'CREATE FAILED'))
        setConflict(res.status === 409)
        return
      }
      markClean()
      pushToast(`PRODUCT CREATED & LINKED TO ${rowCode}`, 'success')
      await onApplied?.()
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setSaving(false)
    }
  }

  const canSave = validation.ok && !saving && Boolean(rowCode)

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`CREATE PRODUCT — ${rowCode}`}
      size="lg"
      dirty={dirty}
    >
      <div className="space-y-3">
        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          CREATES A LOCAL PRODUCT AND LINKS IT TO THE SWIFTPOS CODE IN ONE STEP. NOTHING IS PUSHED
          TO WOOCOMMERCE.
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

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            aria-label="SWIFT POS CODE"
            label="SWIFT POS CODE"
            value={rowCode}
            readOnly
          />
          <Input
            aria-label="PRODUCT NAME"
            label="NAME"
            value={name}
            onChange={(e) => setName(e.target.value.toUpperCase())}
            placeholder="LOCAL PRODUCT NAME"
          />
          <Input
            aria-label="PRICE"
            label="PRICE"
            type="number"
            step="0.01"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
          <Select
            aria-label="ATTACH RECIPE"
            label="ATTACH RECIPE (OPTIONAL)"
            value={recipeId}
            onChange={(e) => setRecipeId(e.target.value)}
            options={[
              { value: '', label: 'NO RECIPE' },
              ...importContext.recipes.map((r) => ({ value: r.id, label: r.name })),
            ]}
          />
        </div>

        <Textarea
          aria-label="SHORT DESCRIPTION"
          label="SHORT DESCRIPTION"
          value={shortDescription}
          onChange={(e) => setShortDescription(e.target.value)}
          placeholder="BRIEF EXCERPT FOR PRODUCT LISTING..."
          rows={2}
        />
        <Textarea
          aria-label="DESCRIPTION"
          label="DESCRIPTION"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="DESCRIPTION"
          rows={2}
        />

        <AllergenPicker label="ALLERGENS" value={dietaryInfo} onChange={setDietaryInfo} />

        <div>
          <label className="font-mono text-xs uppercase text-grey-light block mb-1">
            PRODUCT IMAGE
          </label>
          <div
            className="flex items-center gap-2 flex-wrap"
            onPaste={(e) => {
              const items = e.clipboardData?.items
              if (!items) return
              for (const item of Array.from(items)) {
                if (item.type.startsWith('image/')) {
                  const file = item.getAsFile()
                  if (file) {
                    uploadImage(file)
                    break
                  }
                }
              }
            }}
          >
            <input
              ref={imageFileRef}
              type="file"
              accept="image/*"
              aria-label="UPLOAD PRODUCT IMAGE"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) uploadImage(f)
              }}
            />
            <button
              type="button"
              onClick={() => imageFileRef.current?.click()}
              className="font-mono text-xs uppercase border border-grey-mid px-3 py-1.5 text-grey-light hover:border-white hover:text-white transition-colors"
            >
              {imageUploading ? 'UPLOADING_' : imageUrl ? 'REPLACE IMAGE' : 'ADD IMAGE'}
            </button>
            <span className="font-mono text-xs text-grey-light/50 hidden sm:inline">
              OR PASTE (CTRL+V)
            </span>
            {imageUrl && (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={imageUrl}
                  alt="product"
                  className="h-10 w-10 object-cover border border-grey-mid"
                />
                <button
                  type="button"
                  onClick={() => setImageUrl(null)}
                  className="font-mono text-xs uppercase text-grey-light hover:text-danger transition-colors"
                >
                  REMOVE
                </button>
              </>
            )}
          </div>
        </div>

        <div className="border border-grey-mid p-3 space-y-2">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              aria-label="VARIABLE PRODUCT (SIZES)"
              checked={isVariable}
              onChange={(e) => {
                setIsVariable(e.target.checked)
                if (!e.target.checked) setVariations([])
              }}
              className="bg-black border border-grey-mid accent-white"
            />
            <span className="font-mono text-xs uppercase text-white">VARIABLE PRODUCT (SIZES)</span>
          </label>
          {isVariable && (
            <div className="space-y-2">
              {variations.map((v, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input
                    value={v.name}
                    onChange={(e) => updateVariation(i, 'name', e.target.value.toUpperCase())}
                    placeholder="e.g. SMALL"
                    aria-label={`SIZE ${i + 1} NAME`}
                    className="w-32 bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white placeholder:text-grey-light"
                  />
                  <span className="font-mono text-xs text-grey-light">$</span>
                  <input
                    type="number"
                    step="0.01"
                    value={v.price}
                    onChange={(e) => updateVariation(i, 'price', e.target.value)}
                    placeholder="0.00"
                    aria-label={`SIZE ${i + 1} PRICE`}
                    className="w-24 bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white placeholder:text-grey-light text-right"
                  />
                  <button
                    type="button"
                    onClick={() => removeVariation(i)}
                    aria-label={`REMOVE SIZE ${i + 1}`}
                    className="text-grey-light hover:text-danger font-mono text-xs"
                  >
                    X
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={addVariation}
                className="font-mono text-xs uppercase text-info hover:text-white"
              >
                + ADD SIZE
              </button>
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
