'use client'

// Product details editor (menu area). Edits the fields that feed the training
// / product-reference guides — tasting notes, vintage, how to serve — plus the
// equipment links. Writes directly to the product, so the menu, the recipes
// page and every linked guide read the same record.

import { useEffect, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { MenuItemEquipmentEditor } from '@/components/admin/MenuItemEquipmentEditor'
import { useDirty } from '@/lib/use-dirty'

interface Props {
  menuItemId: string
  menuItemName: string
  venueId?: string | null
  /** View-only when the viewer lacks `ops.menus.edit` (the server still enforces). */
  readOnly?: boolean
  /** Existing venue ledger categories for the datalist suggestions (#465). */
  ledgerCategories?: string[]
  onClose: () => void
  onSaved?: () => void
}

const textareaClass =
  'w-full bg-black border border-grey-mid text-white font-sans text-sm px-3 py-2 outline-none focus:border-white placeholder:text-grey-light resize-y'

export function MenuItemDetailsModal({
  menuItemId,
  menuItemName,
  venueId,
  readOnly = false,
  ledgerCategories = [],
  onClose,
  onSaved,
}: Props) {
  const [tastingNotes, setTastingNotes] = useState('')
  const [vintage, setVintage] = useState('')
  const [howToServe, setHowToServe] = useState('')
  const [swiftPosId, setSwiftPosId] = useState('')
  const [swiftPosDirty, setSwiftPosDirty] = useState(false)
  const [ledgerCategory, setLedgerCategory] = useState('')
  // Event / catering pricing metadata (#192).
  const [pricingMode, setPricingMode] = useState('')
  const [servesMin, setServesMin] = useState('')
  const [servesMax, setServesMax] = useState('')
  const [minQty, setMinQty] = useState('')
  const [leadTimeDays, setLeadTimeDays] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [messageTone, setMessageTone] = useState<'success' | 'error'>('success')
  const { dirty, markClean } = useDirty(
    { tastingNotes, vintage, howToServe, swiftPosId, ledgerCategory, pricingMode, servesMin, servesMax, minQty, leadTimeDays },
    { enabled: !loading },
  )

  useEffect(() => { load() }, [menuItemId])

  async function load() {
    setLoading(true)
    setMessage('')
    try {
      const r = await fetch(`/api/admin/menu-items/${menuItemId}`)
      if (!r.ok) {
        setMessage('COULD NOT LOAD PRODUCT DETAILS')
        setMessageTone('error')
        setSwiftPosDirty(false)
        return
      }
      const item = await r.json()
      setTastingNotes(item.tastingNotes ?? '')
      setVintage(item.vintage ?? '')
      setHowToServe(item.howToServe ?? '')
      setSwiftPosId(item.swiftPosId ?? '')
      setLedgerCategory(item.ledgerCategory ?? '')
      setPricingMode(item.pricingMode ?? '')
      setServesMin(item.servesMin != null ? String(item.servesMin) : '')
      setServesMax(item.servesMax != null ? String(item.servesMax) : '')
      setMinQty(item.minQty != null ? String(item.minQty) : '')
      setLeadTimeDays(item.leadTimeDays != null ? String(item.leadTimeDays) : '')
      setSwiftPosDirty(false)
    } catch {
      setMessage('COULD NOT LOAD PRODUCT DETAILS')
      setMessageTone('error')
      setSwiftPosDirty(false)
    } finally {
      setLoading(false)
    }
  }

  async function save() {
    if (readOnly) return
    setSaving(true)
    setMessage('')
    try {
      const r = await fetch(`/api/admin/menu-items/${menuItemId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tastingNotes: tastingNotes || null,
          vintage: vintage || null,
          howToServe: howToServe || null,
          ledgerCategory: ledgerCategory.trim() || null,
          pricingMode: pricingMode || null,
          servesMin: servesMin === '' ? null : Number(servesMin),
          servesMax: servesMax === '' ? null : Number(servesMax),
          minQty: minQty === '' ? null : Number(minQty),
          leadTimeDays: leadTimeDays === '' ? null : Number(leadTimeDays),
        }),
      })
      if (!r.ok) {
        setMessage('SAVE FAILED')
        setMessageTone('error')
        return
      }

      let linkError = ''
      if (swiftPosDirty) {
        const link = await fetch('/api/admin/swiftpos/menu-links', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ menuItemId, swiftPosId: swiftPosId.trim() || null }),
        })
        if (!link.ok) {
          const body = await link.json().catch(() => ({}))
          linkError = String(body.error ?? 'SWIFTPOS CODE NOT SAVED')
        } else {
          setSwiftPosDirty(false)
        }
      }

      setMessage(linkError ? `DETAILS SAVED — ${linkError}` : 'SAVED')
      setMessageTone(linkError ? 'error' : 'success')
      if (!linkError) markClean()
      onSaved?.()
    } catch {
      setMessage('SAVE FAILED')
      setMessageTone('error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal isOpen onClose={onClose} title={`PRODUCT INFO — ${menuItemName}`} size="lg" dirty={dirty}>
      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : (
        <div className="space-y-4">
          <fieldset disabled={readOnly} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="md:col-span-3">
              <label className="font-mono text-xs uppercase text-grey-light block mb-1">TASTING NOTES</label>
              <textarea
                value={tastingNotes}
                onChange={(e) => setTastingNotes(e.target.value)}
                placeholder="CRISP, CITRUS, MINERAL FINISH…"
                rows={3}
                className={textareaClass}
              />
            </div>
            <div>
              <label className="font-mono text-xs uppercase text-grey-light block mb-1">VINTAGE / YEAR</label>
              <input
                value={vintage}
                onChange={(e) => setVintage(e.target.value.toUpperCase())}
                placeholder="2024 / NV"
                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white placeholder:text-grey-light"
              />
            </div>
            <div>
              <label className="font-mono text-xs uppercase text-grey-light block mb-1">SWIFT POS CODE</label>
              <input
                aria-label="SWIFT POS CODE"
                value={swiftPosId}
                onChange={(e) => {
                  setSwiftPosId(e.target.value.toUpperCase())
                  setSwiftPosDirty(true)
                }}
                placeholder="SWIFTPOS INVENTORY CODE"
                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white placeholder:text-grey-light"
              />
            </div>
            <div>
              <label className="font-mono text-xs uppercase text-grey-light block mb-1">POS MATCH</label>
              <p className="font-mono text-2xs uppercase text-grey-light leading-tight pt-1">
                LINKS THIS PRODUCT TO ITS SWIFTPOS SALES. SEE SETTINGS → SWIFT POS → MENU LINKS FOR THE FULL MAP.
              </p>
            </div>
            <div className="md:col-span-3">
              <label className="font-mono text-xs uppercase text-grey-light block mb-1">
                LEDGER CATEGORY (FINANCIAL / BUDGET)
              </label>
              <input
                aria-label="LEDGER CATEGORY"
                list={ledgerCategories.length > 0 ? 'product-ledger-categories' : undefined}
                value={ledgerCategory}
                onChange={(e) => setLedgerCategory(e.target.value.toUpperCase())}
                placeholder="e.g. BAIT"
                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white placeholder:text-grey-light"
              />
              {ledgerCategories.length > 0 && (
                <datalist id="product-ledger-categories">
                  {ledgerCategories.map((category) => (
                    <option key={category} value={category} />
                  ))}
                </datalist>
              )}
              <p className="font-mono text-2xs uppercase text-grey-light leading-tight mt-1">
                FREE-TEXT GROUP FOR THE SALES BY LEDGER CATEGORY ROLLUP. OVERALL SALES ARE UNCHANGED.
              </p>
            </div>
            <div className="md:col-span-3">
              <label className="font-mono text-xs uppercase text-grey-light block mb-1">HOW TO SERVE</label>
              <textarea
                value={howToServe}
                onChange={(e) => setHowToServe(e.target.value)}
                placeholder="CHILLED, POUR 150ML, GARNISH WITH LIME…"
                rows={3}
                className={textareaClass}
              />
            </div>
          </div>

          <div className="border-t border-grey-mid pt-3 space-y-2">
            <label className="font-mono text-xs uppercase text-grey-light block">
              EVENT PRICING — HOW THIS IS SOLD ON A BANQUET EVENT ORDER
            </label>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <div>
                <label className="font-mono text-2xs uppercase text-grey-light block mb-1">PRICING MODE</label>
                <select
                  aria-label="Pricing mode"
                  value={pricingMode}
                  onChange={(e) => setPricingMode(e.target.value)}
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white"
                >
                  <option value="">EACH</option>
                  <option value="PER_PERSON">PER PERSON</option>
                  <option value="PER_PLATTER">PER PLATTER</option>
                </select>
              </div>
              <div>
                <label className="font-mono text-2xs uppercase text-grey-light block mb-1">SERVES MIN</label>
                <input
                  aria-label="Serves min"
                  type="number"
                  value={servesMin}
                  onChange={(e) => setServesMin(e.target.value)}
                  placeholder="4"
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white placeholder:text-grey-light"
                />
              </div>
              <div>
                <label className="font-mono text-2xs uppercase text-grey-light block mb-1">SERVES MAX</label>
                <input
                  aria-label="Serves max"
                  type="number"
                  value={servesMax}
                  onChange={(e) => setServesMax(e.target.value)}
                  placeholder="6"
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white placeholder:text-grey-light"
                />
              </div>
              <div>
                <label className="font-mono text-2xs uppercase text-grey-light block mb-1">MIN QTY</label>
                <input
                  aria-label="Minimum quantity"
                  type="number"
                  value={minQty}
                  onChange={(e) => setMinQty(e.target.value)}
                  placeholder="NONE"
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white placeholder:text-grey-light"
                />
              </div>
              <div>
                <label className="font-mono text-2xs uppercase text-grey-light block mb-1">LEAD TIME (DAYS)</label>
                <input
                  aria-label="Lead time days"
                  type="number"
                  value={leadTimeDays}
                  onChange={(e) => setLeadTimeDays(e.target.value)}
                  placeholder="NONE"
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-3 py-2 outline-none focus:border-white placeholder:text-grey-light"
                />
              </div>
            </div>
            <p className="font-mono text-2xs uppercase text-grey-light">
              PER PERSON LINES FOLLOW THE GUEST COUNT. A MENU LINE&apos;S OWN MINIMUM IS USED WHEN THE PRODUCT IS ON A MENU.
            </p>
          </div>

          <div className="border-t border-grey-mid pt-3">
            <label className="font-mono text-xs uppercase text-grey-light block mb-2">
              EQUIPMENT — WHAT IT IS SERVED IN / WITH
            </label>
            <MenuItemEquipmentEditor menuItemId={menuItemId} venueId={venueId} />
          </div>
          </fieldset>

          <div className="flex items-center gap-2 border-t border-grey-mid pt-3">
            {!readOnly && (
              <Button onClick={save} disabled={saving}>{saving ? 'SAVING…' : 'SAVE'}</Button>
            )}
            <Button variant="ghost" onClick={onClose}>CLOSE</Button>
            {message && (
              <span className={`font-mono text-xs uppercase ${messageTone === 'error' ? 'text-danger' : 'text-success'}`}>
                {message}
              </span>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}
