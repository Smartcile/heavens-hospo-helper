'use client'

// WooCommerce gift-card category link (#608, phase 1 of #605).
//
// The venue's store category is entered by hand (numeric category id + display
// name) — no WooCommerce REST calls and no stored store credentials. The
// WordPress plugin reads the id from /api/public/config for its checkout
// gift-message field and gift-card PDF emails. A blank id unlinks, which turns
// gift-card behaviour off (the server clears the name too).

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Panel } from '@/components/ui/Panel'

export interface GiftCardWooSettingsPayload {
  venueId: string
  giftCardCategoryId: string | null
  giftCardCategoryName: string | null
  canEdit: boolean
}

export function GiftCardWooSettingsPanel({
  venueId,
  bare,
}: {
  venueId: string
  bare?: boolean
}) {
  // Remount per venue so a previous venue's saved link/drafts never render
  // beside the next venue's state.
  return <GiftCardWooSettingsPanelForVenue key={venueId} venueId={venueId} bare={bare} />
}

function GiftCardWooSettingsPanelForVenue({
  venueId,
  bare = false,
}: {
  venueId: string
  bare?: boolean
}) {
  const [categoryId, setCategoryId] = useState('')
  const [categoryName, setCategoryName] = useState('')
  const [saved, setSaved] = useState<{ id: string; name: string } | null>(null)
  const [canEdit, setCanEdit] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch(
        `/api/admin/gift-cards/woo-settings?venueId=${encodeURIComponent(venueId)}`,
      )
      const body = (await res.json().catch(() => null)) as
        | Partial<GiftCardWooSettingsPayload>
        | { error?: string }
        | null
      if (!res.ok) {
        setError(
          (body as { error?: string } | null)?.error ??
            `COULD NOT LOAD WOOCOMMERCE SETTINGS (${res.status})`,
        )
        return
      }
      if (!body || typeof body !== 'object') {
        setError('WOOCOMMERCE SETTINGS RETURNED AN UNEXPECTED RESPONSE')
        return
      }
      const payload = body as Partial<GiftCardWooSettingsPayload>
      const id = typeof payload.giftCardCategoryId === 'string' ? payload.giftCardCategoryId : ''
      const name = typeof payload.giftCardCategoryName === 'string' ? payload.giftCardCategoryName : ''
      setCategoryId(id)
      setCategoryName(name)
      setSaved(id ? { id, name } : null)
      setCanEdit(payload.canEdit === true)
      setLoaded(true)
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setLoading(false)
    }
  }, [venueId])

  useEffect(() => {
    void load()
  }, [load])

  async function save() {
    if (!canEdit || saving) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch(
        `/api/admin/gift-cards/woo-settings?venueId=${encodeURIComponent(venueId)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            venueId,
            giftCardCategoryId: categoryId.trim(),
            giftCardCategoryName: categoryName.trim(),
          }),
        },
      )
      const body = (await res.json().catch(() => null)) as
        | Partial<GiftCardWooSettingsPayload>
        | { error?: string }
        | null
      if (!res.ok) {
        setError(
          (body as { error?: string } | null)?.error ?? `SAVE FAILED (${res.status})`,
        )
        return
      }
      const payload = (body ?? {}) as Partial<GiftCardWooSettingsPayload>
      const id = typeof payload.giftCardCategoryId === 'string' ? payload.giftCardCategoryId : ''
      const name = typeof payload.giftCardCategoryName === 'string' ? payload.giftCardCategoryName : ''
      setCategoryId(id)
      setCategoryName(name)
      setSaved(id ? { id, name } : null)
      setNotice(id ? 'LINK SAVED' : 'CATEGORY UNLINKED')
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setSaving(false)
    }
  }

  const content = (
    <>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="font-mono text-xs font-bold uppercase text-white tracking-wider">
            WOOCOMMERCE
          </h2>
          <p className="font-mono text-2xs uppercase text-grey-light leading-relaxed">
            VENUE GIFT-CARD CATEGORY ON THE STORE. ENTER THE CATEGORY ID AND NAME BY HAND — NO
            WOOCOMMERCE CONNECTION IS USED. PRODUCTS IN THIS CATEGORY GET THE CHECKOUT GIFT
            MESSAGE AND THEIR ORDER EMAILS CARRY THE GIFT CARD PDF. LEAVE THE ID BLANK TO UNLINK
            (NO GIFT-CARD BEHAVIOUR).
          </p>
        </div>
        {loaded && (
          <span
            className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${
              saved ? 'border-info text-info' : 'border-grey-mid text-grey-light'
            }`}
          >
            {saved ? `LINKED: ${saved.name || `#${saved.id}`}` : 'UNLINKED'}
          </span>
        )}
      </div>

      {loading && !loaded && !error && (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      )}
      {error && <p className="font-mono text-xs text-danger">{error}</p>}

      {(loaded || loading) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          <div>
            <label
              htmlFor="gift-card-woo-category-id"
              className="font-mono text-xs uppercase text-grey-light block mb-1"
            >
              GIFT CARD CATEGORY ID
            </label>
            <Input
              id="gift-card-woo-category-id"
              value={categoryId}
              onChange={(e) => {
                setCategoryId(e.target.value)
                setNotice('')
              }}
              placeholder="42"
              inputMode="numeric"
              maxLength={20}
              disabled={!canEdit || saving || loading}
            />
          </div>
          <div>
            <label
              htmlFor="gift-card-woo-category-name"
              className="font-mono text-xs uppercase text-grey-light block mb-1"
            >
              CATEGORY NAME
            </label>
            <Input
              id="gift-card-woo-category-name"
              value={categoryName}
              onChange={(e) => {
                setCategoryName(e.target.value)
                setNotice('')
              }}
              placeholder="GIFT CARDS"
              maxLength={100}
              disabled={!canEdit || saving || loading}
            />
          </div>
        </div>
      )}

      {loaded && !canEdit && (
        <p className="font-mono text-2xs uppercase text-warning">
          VIEW ONLY — CHANGING THE WOOCOMMERCE LINK NEEDS THE GIFT CARDS ISSUE GRANT.
        </p>
      )}

      <div className="border-t border-grey-mid pt-3 flex items-center gap-2 flex-wrap">
        <Button size="sm" onClick={() => void save()} disabled={!canEdit || saving || loading}>
          {saving ? 'SAVING' : 'SAVE LINK'}
        </Button>
        <span className="font-mono text-2xs uppercase text-grey-light">
          THE PLUGIN READS THIS FROM /API/PUBLIC/CONFIG.
        </span>
      </div>

      {notice && <p className="font-mono text-xs text-success">{notice}</p>}
    </>
  )

  if (bare) return <div className="space-y-3">{content}</div>

  return (
    <Panel variant="outline" padding="lg" className="space-y-3">
      {content}
    </Panel>
  )
}
