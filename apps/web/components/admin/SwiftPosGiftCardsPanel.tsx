'use client'

// Settings → SWIFT POS → GIFT CARDS mapping editor (#568 Phase 2).
//
// Per-venue, consumer-scoped config on `Venue.swiftPosGiftCardConfig`: enabled
// flag, sync start date, which SwiftPOS purchase products / master groups are
// gift-card purchases, which finalisers/media are redemptions and each
// finaliser's funding source (ON-SITE / WOOCOMMERCE / COMPLIMENTARY / INTERNAL
// ACCOUNT / OTHER + readable label). Lookups come from the read-only cached
// route (`/api/lookups`, `/api/products`, `/api/members/types`); saved entries
// missing from the live SwiftPOS lists stay visible and removable. Nothing is
// written to SwiftPOS. ALL VENUES (no venue) is read-only — writes disabled.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { pushToast } from '@/components/ui/Toast'
import { normaliseMasterGroupOptions, type MasterGroupOption } from '@/lib/swiftpos-master-groups'
import { parseSwiftPosMemberLookups } from '@/lib/swiftpos-member-lookups'
import {
  SWIFTPOS_GIFT_CARD_FUNDING_SOURCES,
  SWIFTPOS_GIFT_CARD_FUNDING_SOURCE_LABELS,
  defaultSwiftPosGiftCardConfig,
  giftCardFundingSourceLabel,
  mergeGiftCardMasterGroupOptions,
  mergeGiftCardMediaOptions,
  mergeGiftCardProductOptions,
  normaliseGiftCardProductLookups,
  normaliseSwiftPosGiftCardConfig,
  parseSwiftPosMediaLookups,
  summariseSwiftPosGiftCardConfig,
  type GiftCardProductLookup,
  type SwiftPosGiftCardConfig,
  type SwiftPosGiftCardFundingSource,
  type SwiftPosMediaOption,
} from '@/lib/swiftpos-gift-cards'

const PRODUCT_RENDER_LIMIT = 200

interface LookupsView {
  loading: boolean
  refreshing: boolean
  state: string
  error: string
  medias: SwiftPosMediaOption[]
  products: GiftCardProductLookup[]
  masterGroups: MasterGroupOption[]
  memberTypes: Array<{ value: string; text: string; groupDescription: string | null }>
  mediasError: string | null
  productsError: string | null
  memberTypesError: string | null
  truncated: boolean
}

const EMPTY_LOOKUPS: LookupsView = {
  loading: true,
  refreshing: false,
  state: '',
  error: '',
  medias: [],
  products: [],
  masterGroups: [],
  memberTypes: [],
  mediasError: null,
  productsError: null,
  memberTypesError: null,
  truncated: false,
}

export function SwiftPosGiftCardsPanel({ venueId }: { venueId: string }) {
  // Remount per venue so a previous venue's draft/lookups can never render
  // beside the next venue's state.
  return <SwiftPosGiftCardsPanelForVenue key={venueId || 'ALL'} venueId={venueId} />
}

function SwiftPosGiftCardsPanelForVenue({ venueId }: { venueId: string }) {
  if (!venueId) return <AllVenuesReadOnlyNotice />
  return <SwiftPosGiftCardsEditor venueId={venueId} />
}

function AllVenuesReadOnlyNotice() {
  return (
    <div className="space-y-3">
      <div className="border border-grey-mid p-3 space-y-1">
        <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
          SWIFT POS GIFT CARD MAPPING
        </h3>
        <p className="font-mono text-2xs uppercase text-warning">
          SELECT A VENUE IN THE LEFT PANEL TO EDIT THE GIFT-CARD MAPPING — ALL VENUES IS
          READ-ONLY AND WRITES ARE DISABLED.
        </p>
        <p className="font-mono text-2xs uppercase text-grey-light">
          EACH VENUE KEEPS ITS OWN PURCHASE PRODUCTS / MASTER GROUPS, REDEMPTION FINALISERS AND
          FUNDING SOURCES. NOTHING IS WRITTEN TO SWIFT POS.
        </p>
      </div>
    </div>
  )
}

function SwiftPosGiftCardsEditor({ venueId }: { venueId: string }) {
  const [draft, setDraft] = useState<SwiftPosGiftCardConfig | null>(null)
  const [loadingConfig, setLoadingConfig] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [lookups, setLookups] = useState<LookupsView>(EMPTY_LOOKUPS)
  const [productSearch, setProductSearch] = useState('')

  const loadConfig = useCallback(async () => {
    setLoadingConfig(true)
    setError('')
    try {
      const res = await fetch('/api/admin/venues')
      const body = await res.json().catch(() => null)
      if (!res.ok || !Array.isArray(body)) {
        setError('COULD NOT LOAD THE VENUE SETTINGS')
        return
      }
      const row = (body as Array<Record<string, unknown>>).find((v) => v.id === venueId)
      if (!row) {
        setError('VENUE NOT FOUND')
        return
      }
      setDraft(normaliseSwiftPosGiftCardConfig(row.swiftPosGiftCardConfig))
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setLoadingConfig(false)
    }
  }, [venueId])

  const loadLookups = useCallback(
    async (force = false) => {
      setLookups((prev) => ({
        ...prev,
        loading: !force && prev.state === '',
        refreshing: force,
      }))
      try {
        const params = new URLSearchParams({ venueId })
        if (force) params.set('refresh', '1')
        const res = await fetch(
          `/api/admin/swiftpos/gift-cards/lookups?${params.toString()}`,
        )
        const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
        if (!res.ok) {
          const message =
            typeof body?.error === 'string' && body.error.trim()
              ? body.error.trim()
              : `COULD NOT LOAD SWIFT POS LOOKUPS (${res.status})`
          setLookups({
            ...EMPTY_LOOKUPS,
            loading: false,
            state: res.status === 403 ? 'FORBIDDEN' : 'UNAVAILABLE',
            error: message,
          })
          return null
        }
        const medias = parseSwiftPosMediaLookups({ medias: body?.medias })
        const products = normaliseGiftCardProductLookups(body?.products)
        const masterGroups = normaliseMasterGroupOptions(body?.masterGroups)
        const memberTypes = parseSwiftPosMemberLookups({ types: body?.memberTypes }).types
        setLookups({
          loading: false,
          refreshing: false,
          state: typeof body?.state === 'string' ? body.state : 'UNAVAILABLE',
          error: typeof body?.error === 'string' ? body.error : '',
          medias,
          products,
          masterGroups,
          memberTypes,
          mediasError: typeof body?.mediasError === 'string' ? body.mediasError : null,
          productsError: typeof body?.productsError === 'string' ? body.productsError : null,
          memberTypesError:
            typeof body?.memberTypesError === 'string' ? body.memberTypesError : null,
          truncated: body?.truncated === true,
        })
        return { medias }
      } catch {
        setLookups({
          ...EMPTY_LOOKUPS,
          loading: false,
          state: 'UNAVAILABLE',
          error: 'COULD NOT REACH THE SERVER',
        })
        return null
      }
    },
    [venueId],
  )

  useEffect(() => {
    void loadConfig()
    void loadLookups(false)
  }, [loadConfig, loadLookups])

  const config = draft ?? defaultSwiftPosGiftCardConfig()
  const mediaOptions = useMemo(
    () => mergeGiftCardMediaOptions(lookups.medias, config),
    [lookups.medias, config],
  )
  const productOptions = useMemo(
    () => mergeGiftCardProductOptions(lookups.products, config),
    [lookups.products, config],
  )
  const masterGroupOptions = useMemo(
    () => mergeGiftCardMasterGroupOptions(lookups.masterGroups, config),
    [lookups.masterGroups, config],
  )
  const summary = useMemo(
    () =>
      summariseSwiftPosGiftCardConfig(config, {
        medias: lookups.medias,
        products: lookups.products,
        masterGroups: lookups.masterGroups,
      }),
    [config, lookups.medias, lookups.products, lookups.masterGroups],
  )

  const filteredProducts = useMemo(() => {
    const needle = productSearch.trim().toLowerCase()
    const filtered = needle
      ? productOptions.filter((option) => option.label.toLowerCase().includes(needle))
      : productOptions
    // Selected first so a saved-but-filtered code always stays visible; cap the
    // rendered list so a 2,000-product master stays responsive.
    const selectedSet = new Set(config.purchaseProductCodes)
    const sorted = [
      ...filtered.filter((option) => selectedSet.has(option.value)),
      ...filtered.filter((option) => !selectedSet.has(option.value)),
    ]
    return { rows: sorted.slice(0, PRODUCT_RENDER_LIMIT), total: sorted.length }
  }, [productOptions, productSearch, config.purchaseProductCodes])

  function updateDraft(mutator: (current: SwiftPosGiftCardConfig) => SwiftPosGiftCardConfig) {
    setDraft((current) => mutator(current ?? defaultSwiftPosGiftCardConfig()))
    setNotice('')
  }

  function toggleProduct(code: string) {
    updateDraft((current) => ({
      ...current,
      purchaseProductCodes: current.purchaseProductCodes.includes(code)
        ? current.purchaseProductCodes.filter((entry) => entry !== code)
        : [...current.purchaseProductCodes, code].sort(),
    }))
  }

  function toggleMasterGroup(key: string) {
    updateDraft((current) => ({
      ...current,
      purchaseMasterGroups: current.purchaseMasterGroups.includes(key)
        ? current.purchaseMasterGroups.filter((entry) => entry !== key)
        : [...current.purchaseMasterGroups, key],
    }))
  }

  function toggleRedemption(mediaId: string) {
    updateDraft((current) => ({
      ...current,
      redemptionMediaIds: current.redemptionMediaIds.includes(mediaId)
        ? current.redemptionMediaIds.filter((entry) => entry !== mediaId)
        : [...current.redemptionMediaIds, mediaId],
    }))
  }

  function setMediaFunding(
    mediaId: string,
    mediaName: string | null,
    fundingSource: string,
  ) {
    updateDraft((current) => {
      const existing = current.media.find((entry) => entry.mediaId === mediaId)
      if (!fundingSource) {
        return {
          ...current,
          media: current.media.filter((entry) => entry.mediaId !== mediaId),
        }
      }
      const source = fundingSource as SwiftPosGiftCardFundingSource
      const nextEntry = {
        mediaId,
        mediaName: existing?.mediaName ?? mediaName,
        fundingSource: source,
        label: existing?.label ?? null,
      }
      return {
        ...current,
        media: existing
          ? current.media.map((entry) => (entry.mediaId === mediaId ? nextEntry : entry))
          : [...current.media, nextEntry],
      }
    })
  }

  function setMediaLabel(mediaId: string, label: string) {
    updateDraft((current) => ({
      ...current,
      media: current.media.map((entry) =>
        entry.mediaId === mediaId ? { ...entry, label: label.trim() ? label : null } : entry,
      ),
    }))
  }

  async function importFinaliserNames() {
    const result = await loadLookups(true)
    if (!result) return
    const liveNames = new Map(result.medias.map((media) => [media.id, media.name]))
    updateDraft((current) => ({
      ...current,
      media: current.media.map((entry) => {
        const liveName = liveNames.get(entry.mediaId)
        if (liveName === undefined || !liveName) return entry
        return { ...entry, mediaName: liveName }
      }),
    }))
    setNotice(
      `IMPORTED ${result.medias.filter((media) => media.name).length} FINALISER NAMES FROM SWIFT POS`,
    )
  }

  async function save() {
    if (!draft) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch(`/api/admin/venues/${encodeURIComponent(venueId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ swiftPosGiftCardConfig: draft }),
      })
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
      if (!res.ok) {
        const message =
          typeof body?.error === 'string' && body.error.trim()
            ? body.error.trim()
            : `SAVE FAILED (${res.status})`
        setError(message)
        return
      }
      setDraft(normaliseSwiftPosGiftCardConfig(body?.swiftPosGiftCardConfig))
      setNotice('GIFT CARD MAPPING SAVED')
      pushToast('GIFT CARD MAPPING SAVED', 'success')
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setSaving(false)
    }
  }

  const lookupsOk = lookups.state === 'OK'
  const lookupsPartial = lookups.state === 'PARTIAL'

  return (
    <div className="space-y-3">
      <div className="border border-grey-mid p-3 space-y-1">
        <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
          SWIFT POS GIFT CARD MAPPING
        </h3>
        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          PER-VENUE MAPPING FOR OVERLAYS AND THE FUTURE POS ACTIVITY SYNC — NOTHING IS WRITTEN TO
          SWIFT POS. CHOOSE WHICH SWIFT POS PRODUCTS / MASTER GROUPS ARE GIFT-CARD PURCHASES, WHICH
          FINALISERS ARE REDEMPTIONS, AND EACH FINALISER&apos;S FUNDING SOURCE. UNMAPPED FINALISERS
          STAY UNMAPPED — NO FUNDING SOURCE IS GUESSED.
        </p>
        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          POS ACTIVITY SYNC USES THIS MAPPING — PREVIEW AND RUN IT FROM THE SWIFT POS GIFT-CARD
          ACTIVITY PANEL ON{' '}
          <a href="/admin/gift-cards" className="text-info underline">
            GIFT CARDS
          </a>
          . NOTHING IS WRITTEN TO SWIFT POS.
        </p>
      </div>

      {error && <p className="font-mono text-xs text-danger">{error}</p>}
      {loadingConfig && !draft && !error && (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      )}

      {draft && (
        <>
          <div className="border border-grey-mid p-3 space-y-2">
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex items-center gap-2 font-mono text-xs uppercase text-white">
                <input
                  type="checkbox"
                  aria-label="GIFT CARD MAPPING ENABLED"
                  checked={config.enabled}
                  onChange={(e) =>
                    updateDraft((current) => ({ ...current, enabled: e.target.checked }))
                  }
                  className="bg-grey-dark border border-grey-mid accent-white"
                />
                ENABLED
              </label>
              <Input
                label="SYNC START DATE"
                type="date"
                value={config.syncStartDate ?? ''}
                onChange={(e) =>
                  updateDraft((current) => ({
                    ...current,
                    syncStartDate: e.target.value || null,
                  }))
                }
                className="w-48"
              />
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void importFinaliserNames()}
                loading={lookups.refreshing}
              >
                IMPORT FINALISER NAMES
              </Button>
              <Button
                size="sm"
                onClick={() => void save()}
                loading={saving}
                disabled={lookups.loading}
              >
                SAVE MAPPING
              </Button>
            </div>
            {notice && <p className="font-mono text-xs text-success">{notice}</p>}
          </div>

          {lookups.loading ? (
            <p className="font-mono text-2xs uppercase text-grey-light loading-cursor">
              LOADING SWIFT POS LOOKUPS
            </p>
          ) : !lookupsOk ? (
            <div
              className={`border p-2 space-y-0.5 ${
                lookupsPartial ? 'border-warning' : 'border-warning'
              }`}
            >
              <p className="font-mono text-2xs uppercase text-warning">
                {lookupsPartial
                  ? 'SWIFT POS: PARTIAL LOOKUPS — SOME OPTIONS UNAVAILABLE'
                  : `SWIFT POS: ${lookups.state || 'UNAVAILABLE'}${
                      lookups.error ? ` — ${lookups.error}` : ''
                    }`}
              </p>
              {lookups.mediasError && (
                <p className="font-mono text-2xs uppercase text-warning">
                  FINALISERS: {lookups.mediasError}
                </p>
              )}
              {lookups.productsError && (
                <p className="font-mono text-2xs uppercase text-warning">
                  PRODUCTS: {lookups.productsError}
                </p>
              )}
              {lookups.memberTypesError && (
                <p className="font-mono text-2xs uppercase text-warning">
                  MEMBER TYPES: {lookups.memberTypesError}
                </p>
              )}
              <p className="font-mono text-2xs uppercase text-grey-light">
                SAVED MAPPINGS STAY EDITABLE AND REMOVABLE. NOTHING IS WRITTEN TO SWIFT POS.
              </p>
            </div>
          ) : null}

          <div className="flex flex-wrap gap-1.5">
            <SummaryChip label="MAPPING" value={config.enabled ? 'ENABLED' : 'DISABLED'} />
            <SummaryChip label="PURCHASE PRODUCTS" value={String(summary.purchaseProducts)} />
            <SummaryChip
              label="PURCHASE MASTER GROUPS"
              value={String(summary.purchaseMasterGroups)}
            />
            <SummaryChip label="REDEMPTION FINALISERS" value={String(summary.redemptionMedia)} />
            <SummaryChip label="MAPPED FINALISERS" value={String(summary.mappedMedia)} />
            <SummaryChip
              label="UNMAPPED LIVE FINALISERS"
              value={String(summary.unmappedLiveMediaIds.length)}
            />
            {summary.savedMissingFromSwiftPos > 0 && (
              <SummaryChip
                label="SAVED NOT IN SWIFT POS"
                value={String(summary.savedMissingFromSwiftPos)}
              />
            )}
          </div>
          {summary.unmappedLiveMediaIds.length > 0 && (
            <p className="font-mono text-2xs uppercase text-warning">
              UNMAPPED LIVE FINALISERS: {summary.unmappedLiveMediaIds.join(', ')} — SET A FUNDING
              SOURCE OR LEAVE UNMAPPED.
            </p>
          )}
          {lookups.truncated && (
            <p className="font-mono text-2xs uppercase text-warning">
              SWIFT POS PRODUCT LIST TRUNCATED — SAVED PRODUCT CODES STAY VISIBLE.
            </p>
          )}
          {lookups.memberTypes.length > 0 && (
            <p className="font-mono text-2xs uppercase text-grey-light">
              GIFT-CARD POS MEMBERS USE THE GIFT CARDS GROUP MAPPING (MEMBERS TAB) — SWIFT POS
              MEMBER TYPES:{' '}
              {lookups.memberTypes
                .map((type) => `${type.value}${type.text ? ` ${type.text}` : ''}`)
                .join(', ')}
            </p>
          )}

          {/* Finalisers / media */}
          <div className="border border-grey-mid p-3 space-y-2">
            <h4 className="font-mono text-xs uppercase text-grey-light tracking-wider">
              FINALISERS / MEDIA
            </h4>
            {mediaOptions.length === 0 ? (
              <p className="font-mono text-2xs uppercase text-grey-light">
                NO SWIFT POS FINALISERS LISTED YET — CONNECT SWIFT POS OR USE IMPORT FINALISER
                NAMES.
              </p>
            ) : (
              <div className="space-y-1">
                {mediaOptions.map((option) => {
                  const mapping = config.media.find((entry) => entry.mediaId === option.value)
                  return (
                    <div
                      key={option.value}
                      className="border border-grey-mid px-2 py-1.5 flex flex-wrap items-center gap-2"
                    >
                      <label className="flex items-center gap-1.5 font-mono text-xs uppercase text-white min-w-[160px]">
                        <input
                          type="checkbox"
                          aria-label={`REDEMPTION FINALISER ${option.value}`}
                          checked={config.redemptionMediaIds.includes(option.value)}
                          onChange={() => toggleRedemption(option.value)}
                          className="bg-grey-dark border border-grey-mid accent-white"
                        />
                        {option.label}
                      </label>
                      {!option.inSwiftPos && (
                        <span className="font-mono text-2xs uppercase border border-warning text-warning px-1 py-0.5">
                          SAVED NOT IN SWIFT POS
                        </span>
                      )}
                      <select
                        aria-label={`FUNDING SOURCE ${option.value}`}
                        value={mapping?.fundingSource ?? ''}
                        onChange={(e) =>
                          setMediaFunding(
                            option.value,
                            lookups.medias.find((m) => m.id === option.value)?.name ?? null,
                            e.target.value,
                          )
                        }
                        className="bg-grey-dark border border-grey-mid text-white font-mono text-2xs uppercase px-2 py-1 outline-none focus:border-white"
                      >
                        <option value="">UNMAPPED</option>
                        {SWIFTPOS_GIFT_CARD_FUNDING_SOURCES.map((source) => (
                          <option key={source} value={source}>
                            {SWIFTPOS_GIFT_CARD_FUNDING_SOURCE_LABELS[source]}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        aria-label={`FUNDING LABEL ${option.value}`}
                        placeholder={
                          mapping?.fundingSource === 'OTHER'
                            ? 'READABLE LABEL (REQUIRED)'
                            : 'READABLE LABEL (OPTIONAL)'
                        }
                        value={mapping?.label ?? ''}
                        disabled={!mapping}
                        onChange={(e) => setMediaLabel(option.value, e.target.value)}
                        className="bg-grey-dark border border-grey-mid text-white font-mono text-2xs uppercase px-2 py-1 outline-none focus:border-white disabled:opacity-50"
                      />
                      <span className="font-mono text-2xs uppercase text-grey-light">
                        {mapping
                          ? giftCardFundingSourceLabel(mapping.fundingSource, mapping.label)
                          : 'UNMAPPED'}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* Purchase master groups */}
          <div className="border border-grey-mid p-3 space-y-2">
            <h4 className="font-mono text-xs uppercase text-grey-light tracking-wider">
              PURCHASE MASTER GROUPS
            </h4>
            {masterGroupOptions.length === 0 ? (
              <p className="font-mono text-2xs uppercase text-grey-light">
                NO SWIFT POS MASTER GROUPS LISTED YET.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {masterGroupOptions.map((option) => {
                  const checked = config.purchaseMasterGroups.includes(option.value)
                  return (
                    <label
                      key={option.value}
                      className={`flex items-center gap-1.5 border px-2 py-1 font-mono text-2xs uppercase cursor-pointer ${
                        checked
                          ? 'border-white text-white'
                          : 'border-grey-mid text-grey-light hover:border-white'
                      }`}
                    >
                      <input
                        type="checkbox"
                        aria-label={`PURCHASE MASTER GROUP ${option.value}`}
                        checked={checked}
                        onChange={() => toggleMasterGroup(option.value)}
                        className="bg-grey-dark border border-grey-mid accent-white"
                      />
                      {option.label}
                    </label>
                  )
                })}
              </div>
            )}
          </div>

          {/* Purchase products */}
          <div className="border border-grey-mid p-3 space-y-2">
            <h4 className="font-mono text-xs uppercase text-grey-light tracking-wider">
              PURCHASE PRODUCTS
            </h4>
            <Input
              label="FILTER PRODUCTS"
              placeholder="SEARCH CODE OR DESCRIPTION"
              value={productSearch}
              onChange={(e) => setProductSearch(e.target.value)}
            />
            {productOptions.length === 0 ? (
              <p className="font-mono text-2xs uppercase text-grey-light">
                NO SWIFT POS PRODUCTS LISTED YET.
              </p>
            ) : (
              <>
                <div className="space-y-1 max-h-[260px] overflow-y-auto">
                  {filteredProducts.rows.map((option) => {
                    const checked = config.purchaseProductCodes.includes(option.value)
                    return (
                      <label
                        key={option.value}
                        className="flex items-center gap-2 border border-grey-mid px-2 py-1 font-mono text-2xs uppercase cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          aria-label={`PURCHASE PRODUCT ${option.value}`}
                          checked={checked}
                          onChange={() => toggleProduct(option.value)}
                          className="bg-grey-dark border border-grey-mid accent-white"
                        />
                        <span className="text-white">{option.label}</span>
                        {!option.inSwiftPos && (
                          <span className="border border-warning text-warning px-1 py-0.5">
                            SAVED NOT IN SWIFT POS
                          </span>
                        )}
                      </label>
                    )
                  })}
                </div>
                {filteredProducts.total > PRODUCT_RENDER_LIMIT && (
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    SHOWING {filteredProducts.rows.length} OF {filteredProducts.total} PRODUCTS —
                    FILTER TO NARROW THE LIST.
                  </p>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function SummaryChip({ label, value }: { label: string; value: string }) {
  return (
    <span className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light">
      {`${label}: ${value}`}
    </span>
  )
}
