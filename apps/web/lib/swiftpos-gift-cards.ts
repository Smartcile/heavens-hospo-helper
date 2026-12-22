// Per-venue SwiftPOS gift-card mapping (#568 Phase 2) — pure parser, strict
// validator, serialiser, lookups parsers and honest summary helpers.
//
// Stored on `Venue.swiftPosGiftCardConfig` (consumer-scoped JSON, never copied
// to a shared SwiftPOS source). The mapping records:
// - an enabled flag and sync start date (for the future Phase 3 engine),
// - which SwiftPOS purchase products and/or master groups are gift-card
//   purchases (vs normal sales),
// - which finaliser/media ids are gift-card redemptions,
// - each finaliser/media's funding source (ON_SITE / WOOCOMMERCE /
//   COMPLIMENTARY / INTERNAL_ACCOUNT / OTHER) with an optional readable label.
//
// Unknown / unmapped media is never assigned a funding source silently:
// `UNMAPPED` is a display state only and is rejected on write. Saved entries
// missing from the live SwiftPOS lookups stay visible and removable.
//
// Prisma-free and client-safe. Every SwiftPOS call behind the lookups route is
// read-only (nothing here writes to SwiftPOS).

import { codeKey } from './swiftpos-products'
import { canonicalMasterGroupKey, masterGroupKey } from './swiftpos-master-groups'

export const SWIFTPOS_GIFT_CARD_CONFIG_VERSION = 1
export const SWIFTPOS_GIFT_CARD_MEDIA_LABEL_MAX = 120
export const SWIFTPOS_GIFT_CARD_TEXT_MAX = 80
export const SWIFTPOS_GIFT_CARD_SAVED_SUFFIX = 'SAVED (NOT IN SWIFTPOS LIST)'

export const SWIFTPOS_GIFT_CARD_FUNDING_SOURCES = [
  'ON_SITE',
  'WOOCOMMERCE',
  'COMPLIMENTARY',
  'INTERNAL_ACCOUNT',
  'OTHER',
] as const

export type SwiftPosGiftCardFundingSource =
  (typeof SWIFTPOS_GIFT_CARD_FUNDING_SOURCES)[number]

export const SWIFTPOS_GIFT_CARD_FUNDING_SOURCE_LABELS: Record<
  SwiftPosGiftCardFundingSource,
  string
> = {
  ON_SITE: 'ON-SITE',
  WOOCOMMERCE: 'WOOCOMMERCE',
  COMPLIMENTARY: 'COMPLIMENTARY',
  INTERNAL_ACCOUNT: 'INTERNAL ACCOUNT',
  OTHER: 'OTHER',
}

export interface SwiftPosGiftCardMediaMapping {
  /** SwiftPOS media/finaliser id from `/api/lookups`. */
  mediaId: string
  /** SwiftPOS media/finaliser name captured when mapped (display only). */
  mediaName: string | null
  fundingSource: SwiftPosGiftCardFundingSource
  /** Readable label (required for OTHER, optional for the fixed sources). */
  label: string | null
}

export interface SwiftPosGiftCardConfig {
  version: typeof SWIFTPOS_GIFT_CARD_CONFIG_VERSION
  enabled: boolean
  /** YYYY-MM-DD the future activity sync may backfill from; null = unset. */
  syncStartDate: string | null
  /** SwiftPOS inventory codes that count as gift-card purchases. */
  purchaseProductCodes: string[]
  /** Master-group keys (numeric id string or UPPERCASED name) for purchases. */
  purchaseMasterGroups: string[]
  /** SwiftPOS media/finaliser ids used for gift-card redemptions. */
  redemptionMediaIds: string[]
  /** Finaliser/media → funding-source mappings. */
  media: SwiftPosGiftCardMediaMapping[]
}

export function defaultSwiftPosGiftCardConfig(): SwiftPosGiftCardConfig {
  return {
    version: SWIFTPOS_GIFT_CARD_CONFIG_VERSION,
    enabled: false,
    syncStartDate: null,
    purchaseProductCodes: [],
    purchaseMasterGroups: [],
    redemptionMediaIds: [],
    media: [],
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function canonicalText(raw: unknown, max = SWIFTPOS_GIFT_CARD_TEXT_MAX): string | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null
    const text = String(raw).trim()
    return text ? text.slice(0, max) : null
  }
  if (typeof raw !== 'string') return null
  const text = raw.replace(/\s+/g, ' ').trim().slice(0, max).trim()
  return text || null
}

function canonicalMediaId(raw: unknown): string | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw)) return null
    return String(raw)
  }
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text || text.length > SWIFTPOS_GIFT_CARD_TEXT_MAX) return null
  if (/[\u0000-\u001f\u007f]/.test(text)) return null
  return text
}

function canonicalProductCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text || text.length > SWIFTPOS_GIFT_CARD_TEXT_MAX) return null
  return codeKey(text)
}

function canonicalFundingSource(raw: unknown): SwiftPosGiftCardFundingSource | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim().toUpperCase()
  return (SWIFTPOS_GIFT_CARD_FUNDING_SOURCES as readonly string[]).includes(value)
    ? (value as SwiftPosGiftCardFundingSource)
    : null
}

/** Validate a stored or submitted `YYYY-MM-DD` date; null when blank. */
function parseDateOnly(raw: unknown): string | null | 'INVALID' {
  if (raw === null || raw === undefined) return null
  if (typeof raw !== 'string') return 'INVALID'
  const text = raw.trim()
  if (!text) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return 'INVALID'
  const [year, month, day] = text.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return 'INVALID'
  }
  return text
}

function numericAwareSort(values: string[]): string[] {
  const numeric = (value: string) => (/^\d+$/.test(value) ? Number(value) : Number.NaN)
  return [...values].sort((a, b) => {
    const na = numeric(a)
    const nb = numeric(b)
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb
    if (!Number.isNaN(na)) return -1
    if (!Number.isNaN(nb)) return 1
    return a.localeCompare(b)
  })
}

/**
 * Tolerant read of a stored/submitted config. Valid entries are canonicalised
 * (deduped, sorted); invalid entries are dropped and invalid funding sources
 * stay unmapped — never invented. Used for display/summaries and as the base
 * for lookups merging.
 */
export function normaliseSwiftPosGiftCardConfig(raw: unknown): SwiftPosGiftCardConfig {
  const base = defaultSwiftPosGiftCardConfig()
  if (!isRecord(raw)) return base

  const syncStartDate = parseDateOnly(raw.syncStartDate)
  const productCodes = new Set<string>()
  if (Array.isArray(raw.purchaseProductCodes)) {
    for (const entry of raw.purchaseProductCodes) {
      const code = canonicalProductCode(entry)
      if (code) productCodes.add(code)
    }
  }
  const masterGroups = new Set<string>()
  if (Array.isArray(raw.purchaseMasterGroups)) {
    for (const entry of raw.purchaseMasterGroups) {
      const key = canonicalMasterGroupKey(entry)
      if (key) masterGroups.add(key)
    }
  }
  const redemptionIds = new Set<string>()
  if (Array.isArray(raw.redemptionMediaIds)) {
    for (const entry of raw.redemptionMediaIds) {
      const id = canonicalMediaId(entry)
      if (id) redemptionIds.add(id)
    }
  }
  const mediaByKey = new Map<string, SwiftPosGiftCardMediaMapping>()
  if (Array.isArray(raw.media)) {
    for (const entry of raw.media) {
      if (!isRecord(entry)) continue
      const mediaId = canonicalMediaId(entry.mediaId)
      const fundingSource = canonicalFundingSource(entry.fundingSource)
      if (!mediaId || !fundingSource || mediaByKey.has(mediaId)) continue
      mediaByKey.set(mediaId, {
        mediaId,
        mediaName: canonicalText(entry.mediaName, SWIFTPOS_GIFT_CARD_MEDIA_LABEL_MAX),
        fundingSource,
        label: canonicalText(entry.label),
      })
    }
  }

  return {
    version: SWIFTPOS_GIFT_CARD_CONFIG_VERSION,
    enabled: raw.enabled === true,
    syncStartDate: syncStartDate === 'INVALID' ? null : syncStartDate,
    purchaseProductCodes: [...productCodes].sort(),
    purchaseMasterGroups: numericAwareSort([...masterGroups]),
    redemptionMediaIds: numericAwareSort([...redemptionIds]),
    media: [...mediaByKey.values()].sort((a, b) => {
      const na = /^\d+$/.test(a.mediaId) ? Number(a.mediaId) : Number.NaN
      const nb = /^\d+$/.test(b.mediaId) ? Number(b.mediaId) : Number.NaN
      if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb
      if (!Number.isNaN(na)) return -1
      if (!Number.isNaN(nb)) return 1
      return a.mediaId.localeCompare(b.mediaId)
    }),
  }
}

export type ParseSwiftPosGiftCardConfigResult =
  | { ok: true; config: SwiftPosGiftCardConfig }
  | { ok: false; error: string }

/**
 * Strict write validation for `Venue.swiftPosGiftCardConfig` on
 * `PUT /api/admin/venues/[id]`. `null` clears (returns the default config).
 * Invalid dates, unknown funding sources (including UNMAPPED), duplicate media
 * ids, a missing OTHER label or malformed lists are a 422 — never silently
 * dropped or invented.
 */
export function parseSwiftPosGiftCardConfigInput(
  raw: unknown,
): ParseSwiftPosGiftCardConfigResult {
  if (raw === null || raw === undefined) {
    return { ok: true, config: defaultSwiftPosGiftCardConfig() }
  }
  if (!isRecord(raw)) {
    return { ok: false, error: 'GIFT CARD MAPPING MUST BE AN OBJECT' }
  }
  if (
    raw.version !== undefined &&
    raw.version !== SWIFTPOS_GIFT_CARD_CONFIG_VERSION
  ) {
    return { ok: false, error: 'UNSUPPORTED GIFT CARD MAPPING VERSION' }
  }

  let enabled = false
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') {
      return { ok: false, error: 'GIFT CARD MAPPING ENABLED MUST BE TRUE OR FALSE' }
    }
    enabled = raw.enabled
  }

  const syncStartDate = parseDateOnly(raw.syncStartDate)
  if (syncStartDate === 'INVALID') {
    return { ok: false, error: 'SYNC START DATE MUST BE YYYY-MM-DD' }
  }

  const productCodes = new Set<string>()
  if (raw.purchaseProductCodes !== undefined) {
    if (!Array.isArray(raw.purchaseProductCodes)) {
      return { ok: false, error: 'PURCHASE PRODUCTS MUST BE A LIST' }
    }
    for (const entry of raw.purchaseProductCodes) {
      const code = canonicalProductCode(entry)
      if (!code) {
        return {
          ok: false,
          error: `INVALID PURCHASE PRODUCT CODE: ${String(entry ?? '').trim() || '(blank)'}`,
        }
      }
      productCodes.add(code)
    }
  }

  const masterGroups = new Set<string>()
  if (raw.purchaseMasterGroups !== undefined) {
    if (!Array.isArray(raw.purchaseMasterGroups)) {
      return { ok: false, error: 'PURCHASE MASTER GROUPS MUST BE A LIST' }
    }
    for (const entry of raw.purchaseMasterGroups) {
      const key = canonicalMasterGroupKey(entry)
      if (!key) {
        return {
          ok: false,
          error: `INVALID MASTER GROUP KEY: ${String(entry ?? '').trim() || '(blank)'}`,
        }
      }
      masterGroups.add(key)
    }
  }

  const redemptionIds = new Set<string>()
  if (raw.redemptionMediaIds !== undefined) {
    if (!Array.isArray(raw.redemptionMediaIds)) {
      return { ok: false, error: 'REDEMPTION FINALISERS MUST BE A LIST' }
    }
    for (const entry of raw.redemptionMediaIds) {
      const id = canonicalMediaId(entry)
      if (!id) {
        return {
          ok: false,
          error: `INVALID REDEMPTION MEDIA ID: ${String(entry ?? '').trim() || '(blank)'}`,
        }
      }
      redemptionIds.add(id)
    }
  }

  const mediaByKey = new Map<string, SwiftPosGiftCardMediaMapping>()
  if (raw.media !== undefined) {
    if (!Array.isArray(raw.media)) {
      return { ok: false, error: 'MEDIA FUNDING SOURCES MUST BE A LIST' }
    }
    for (const entry of raw.media) {
      if (!isRecord(entry)) {
        return { ok: false, error: 'EACH MEDIA FUNDING SOURCE MUST BE AN OBJECT' }
      }
      const mediaId = canonicalMediaId(entry.mediaId)
      if (!mediaId) {
        return { ok: false, error: 'EACH MEDIA FUNDING SOURCE NEEDS A MEDIA ID' }
      }
      if (mediaByKey.has(mediaId)) {
        return { ok: false, error: `MEDIA ${mediaId} IS MAPPED MORE THAN ONCE` }
      }
      const fundingSource = canonicalFundingSource(entry.fundingSource)
      if (!fundingSource) {
        return {
          ok: false,
          error: `MEDIA ${mediaId} FUNDING SOURCE MUST BE ONE OF ${SWIFTPOS_GIFT_CARD_FUNDING_SOURCES.join(', ')}`,
        }
      }
      const label = canonicalText(entry.label)
      if (fundingSource === 'OTHER' && !label) {
        return { ok: false, error: `MEDIA ${mediaId} NEEDS A READABLE LABEL FOR OTHER` }
      }
      mediaByKey.set(mediaId, {
        mediaId,
        mediaName: canonicalText(entry.mediaName, SWIFTPOS_GIFT_CARD_MEDIA_LABEL_MAX),
        fundingSource,
        label,
      })
    }
  }

  return {
    ok: true,
    config: {
      version: SWIFTPOS_GIFT_CARD_CONFIG_VERSION,
      enabled,
      syncStartDate,
      purchaseProductCodes: [...productCodes].sort(),
      purchaseMasterGroups: numericAwareSort([...masterGroups]),
      redemptionMediaIds: numericAwareSort([...redemptionIds]),
      media: [...mediaByKey.values()].sort((a, b) => {
        const na = /^\d+$/.test(a.mediaId) ? Number(a.mediaId) : Number.NaN
        const nb = /^\d+$/.test(b.mediaId) ? Number(b.mediaId) : Number.NaN
        if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb
        if (!Number.isNaN(na)) return -1
        if (!Number.isNaN(nb)) return 1
        return a.mediaId.localeCompare(b.mediaId)
      }),
    },
  }
}

/** Plain JSON value for Prisma (already canonical). */
export function serialiseSwiftPosGiftCardConfig(
  config: SwiftPosGiftCardConfig,
): SwiftPosGiftCardConfig {
  return {
    version: SWIFTPOS_GIFT_CARD_CONFIG_VERSION,
    enabled: config.enabled === true,
    syncStartDate: config.syncStartDate,
    purchaseProductCodes: [...config.purchaseProductCodes],
    purchaseMasterGroups: [...config.purchaseMasterGroups],
    redemptionMediaIds: [...config.redemptionMediaIds],
    media: config.media.map((entry) => ({ ...entry })),
  }
}

/** True when the config carries nothing worth storing (PUT clears to NULL). */
export function isSwiftPosGiftCardConfigEmpty(config: SwiftPosGiftCardConfig): boolean {
  return (
    !config.enabled &&
    config.syncStartDate === null &&
    config.purchaseProductCodes.length === 0 &&
    config.purchaseMasterGroups.length === 0 &&
    config.redemptionMediaIds.length === 0 &&
    config.media.length === 0
  )
}

/** Readable funding-source label. Unknown source renders UNMAPPED (never guessed). */
export function giftCardFundingSourceLabel(
  source: SwiftPosGiftCardFundingSource | string | null | undefined,
  label?: string | null,
): string {
  const key = typeof source === 'string' ? source.trim().toUpperCase() : ''
  const known = (SWIFTPOS_GIFT_CARD_FUNDING_SOURCES as readonly string[]).includes(key)
    ? SWIFTPOS_GIFT_CARD_FUNDING_SOURCE_LABELS[key as SwiftPosGiftCardFundingSource]
    : 'UNMAPPED'
  const extra = typeof label === 'string' ? label.replace(/\s+/g, ' ').trim() : ''
  if (key === 'OTHER') return extra ? `OTHER — ${extra}` : 'UNMAPPED'
  return extra ? `${known} — ${extra}` : known
}

// ── Lookups parsing (read-only vendor payloads) ───────────────────────────

export interface SwiftPosMediaOption {
  id: string
  name: string
}

function flatKey(key: string): string {
  return key.trim().toLowerCase().replace(/[^a-z0-9]/g, '')
}

function pickFirst(map: Map<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    const value = map.get(flatKey(key))
    if (value !== undefined && value !== null) return value
  }
  return undefined
}

/**
 * Parse `medias` from SwiftDOSnet `GET /api/lookups`. Tolerant of camelCase /
 * PascalCase, `{ value, text }` or `{ id, name }` or bare lists; malformed rows
 * are dropped, ids deduped and sorted numerically. Read-only.
 */
export function parseSwiftPosMediaLookups(raw: unknown): SwiftPosMediaOption[] {
  if (!isRecord(raw)) return []
  const map = new Map<string, unknown>()
  for (const [key, value] of Object.entries(raw)) map.set(flatKey(key), value)
  const rows = pickFirst(map, ['medias', 'media', 'mediaTypes', 'finalisers'])
  if (!Array.isArray(rows)) return []
  const byId = new Map<string, string>()
  for (const entry of rows) {
    let id: string | null = null
    let name = ''
    if (typeof entry === 'string' || typeof entry === 'number') {
      id = canonicalMediaId(entry)
    } else if (isRecord(entry)) {
      const rowMap = new Map<string, unknown>()
      for (const [key, value] of Object.entries(entry)) rowMap.set(flatKey(key), value)
      id = canonicalMediaId(
        pickFirst(rowMap, ['value', 'id', 'code', 'number', 'mediaId', 'mediaType']),
      )
      name =
        canonicalText(
          pickFirst(rowMap, ['text', 'name', 'label', 'description', 'mediaName', 'mediaDescription']),
          SWIFTPOS_GIFT_CARD_MEDIA_LABEL_MAX,
        ) ?? ''
    }
    if (!id) continue
    const existing = byId.get(id)
    if (existing === undefined) byId.set(id, name)
    else if (!existing && name) byId.set(id, name)
  }
  return numericAwareSort([...byId.keys()]).map((id) => ({ id, name: byId.get(id) ?? '' }))
}

// ── Lookup option merging (live + saved-but-missing) ─────────────────────

export interface GiftCardLookupOption {
  value: string
  label: string
  inSwiftPos: boolean
}

export interface GiftCardProductLookup {
  code: string
  description: string
  masterGroupKey: string | null
  masterGroupName: string | null
  active: boolean
  discontinued: boolean
}

export interface GiftCardMasterGroupLookup {
  key: string
  name: string
}

function mediaLabel(id: string, name: string): string {
  const clean = name.replace(/\s+/g, ' ').trim()
  return clean ? `${id} — ${clean}` : `MEDIA ${id}`
}

/** Live SwiftPOS finalisers + saved config media not in the live list. */
export function mergeGiftCardMediaOptions(
  live: readonly SwiftPosMediaOption[],
  config: SwiftPosGiftCardConfig,
): GiftCardLookupOption[] {
  const liveById = new Map(live.map((row) => [row.id, row.name]))
  const savedNames = new Map<string, string>()
  for (const entry of config.media) savedNames.set(entry.mediaId, entry.mediaName ?? '')
  for (const id of config.redemptionMediaIds) {
    if (!savedNames.has(id)) savedNames.set(id, '')
  }
  const merged: GiftCardLookupOption[] = []
  const seen = new Set<string>()
  for (const option of live) {
    if (seen.has(option.id)) continue
    seen.add(option.id)
    merged.push({
      value: option.id,
      label: mediaLabel(option.id, option.name),
      inSwiftPos: true,
    })
  }
  const savedOnly = numericAwareSort(
    [...savedNames.keys()].filter((id) => !seen.has(id)),
  )
  for (const id of savedOnly) {
    const name = savedNames.get(id) ?? ''
    merged.push({
      value: id,
      label: `${mediaLabel(id, name)} — ${SWIFTPOS_GIFT_CARD_SAVED_SUFFIX}`,
      inSwiftPos: false,
    })
  }
  return merged
}

/** Minimal SwiftPOS product rows reduced for the gift-card purchase picker. */
export function buildGiftCardProductLookups(
  products: readonly {
    inventoryCode?: unknown
    description?: unknown
    masterGroup?: unknown
    masterGroupName?: unknown
    active?: unknown
    discontinued?: unknown
  }[],
): GiftCardProductLookup[] {
  const seen = new Set<string>()
  const out: GiftCardProductLookup[] = []
  for (const product of products ?? []) {
    const rawCode =
      typeof product.inventoryCode === 'string'
        ? product.inventoryCode.trim()
        : typeof product.inventoryCode === 'number'
          ? String(product.inventoryCode)
          : ''
    const code = canonicalProductCode(rawCode)
    if (!code || seen.has(code)) continue
    seen.add(code)
    const rawMasterName =
      typeof product.masterGroupName === 'string' ? product.masterGroupName.trim() : ''
    out.push({
      code: rawCode,
      description: typeof product.description === 'string' ? product.description.trim() : '',
      masterGroupKey: masterGroupKey(product),
      masterGroupName: rawMasterName || null,
      active: product.active === true,
      discontinued: product.discontinued === true,
    })
  }
  return out.sort(
    (a, b) => a.description.localeCompare(b.description) || a.code.localeCompare(b.code),
  )
}

/** Defensive parse of the gift-card lookups route's `products` list. */
export function normaliseGiftCardProductLookups(raw: unknown): GiftCardProductLookup[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: GiftCardProductLookup[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) continue
    const rawCode = typeof entry.code === 'string' ? entry.code.trim() : ''
    const code = canonicalProductCode(rawCode)
    if (!code || seen.has(code)) continue
    seen.add(code)
    const groupKey = canonicalMasterGroupKey(entry.masterGroupKey)
    out.push({
      code: rawCode,
      description: typeof entry.description === 'string' ? entry.description.trim() : '',
      masterGroupKey: groupKey,
      masterGroupName:
        typeof entry.masterGroupName === 'string' && entry.masterGroupName.trim()
          ? entry.masterGroupName.trim()
          : null,
      active: entry.active === true,
      discontinued: entry.discontinued === true,
    })
  }
  return out.sort(
    (a, b) => a.description.localeCompare(b.description) || a.code.localeCompare(b.code),
  )
}

/** Live product options + saved purchase product codes not in the live list. */
export function mergeGiftCardProductOptions(
  live: readonly GiftCardProductLookup[],
  config: SwiftPosGiftCardConfig,
): GiftCardLookupOption[] {
  const options: GiftCardLookupOption[] = []
  const seen = new Set<string>()
  for (const product of live) {
    const code = canonicalProductCode(product.code)
    if (!code || seen.has(code)) continue
    seen.add(code)
    const desc = product.description.trim()
    options.push({
      value: code,
      label: desc ? `${product.code.trim()} — ${desc}` : product.code.trim(),
      inSwiftPos: true,
    })
  }
  for (const code of [...config.purchaseProductCodes].sort()) {
    if (seen.has(code)) continue
    seen.add(code)
    options.push({
      value: code,
      label: `${code} — ${SWIFTPOS_GIFT_CARD_SAVED_SUFFIX}`,
      inSwiftPos: false,
    })
  }
  return options.sort(
    (a, b) => a.value.localeCompare(b.value) || a.label.localeCompare(b.label),
  )
}

/** Live master-group options + saved purchase master groups not in the live list. */
export function mergeGiftCardMasterGroupOptions(
  live: readonly GiftCardMasterGroupLookup[],
  config: SwiftPosGiftCardConfig,
): GiftCardLookupOption[] {
  const options: GiftCardLookupOption[] = []
  const seen = new Set<string>()
  for (const group of live) {
    const key = canonicalMasterGroupKey(group.key)
    if (!key || seen.has(key)) continue
    seen.add(key)
    const name = group.name.trim()
    options.push({
      value: key,
      label: name ? `${key} — ${name}` : `MASTER GROUP ${key}`,
      inSwiftPos: true,
    })
  }
  for (const key of numericAwareSort([...config.purchaseMasterGroups])) {
    if (seen.has(key)) continue
    seen.add(key)
    options.push({
      value: key,
      label: `${key} — ${SWIFTPOS_GIFT_CARD_SAVED_SUFFIX}`,
      inSwiftPos: false,
    })
  }
  return options
}

// ── Honest config summary ────────────────────────────────────────────────

export interface SwiftPosGiftCardConfigSummary {
  enabled: boolean
  syncStartDate: string | null
  purchaseProducts: number
  purchaseMasterGroups: number
  redemptionMedia: number
  mappedMedia: number
  /** Live SwiftPOS finalisers with no funding source mapped. */
  unmappedLiveMediaIds: string[]
  /** Saved media/redemption/product/group keys not in the live SwiftPOS lists. */
  savedMissingFromSwiftPos: number
}

export function summariseSwiftPosGiftCardConfig(
  config: SwiftPosGiftCardConfig,
  lookups?: {
    medias?: readonly SwiftPosMediaOption[]
    products?: readonly GiftCardProductLookup[]
    masterGroups?: readonly GiftCardMasterGroupLookup[]
  } | null,
): SwiftPosGiftCardConfigSummary {
  const mappedMediaIds = new Set(config.media.map((entry) => entry.mediaId))
  const unmappedLiveMediaIds = (lookups?.medias ?? [])
    .filter((media) => !mappedMediaIds.has(media.id))
    .map((media) => media.id)
  let savedMissing = 0
  if (lookups) {
    const liveMedia = new Set((lookups.medias ?? []).map((media) => media.id))
    for (const entry of config.media) if (!liveMedia.has(entry.mediaId)) savedMissing += 1
    for (const id of config.redemptionMediaIds) if (!liveMedia.has(id)) savedMissing += 1
    const liveProducts = new Set(
      (lookups.products ?? [])
        .map((product) => canonicalProductCode(product.code))
        .filter((code): code is string => Boolean(code)),
    )
    for (const code of config.purchaseProductCodes) if (!liveProducts.has(code)) savedMissing += 1
    const liveGroups = new Set(
      (lookups.masterGroups ?? [])
        .map((group) => canonicalMasterGroupKey(group.key))
        .filter((key): key is string => Boolean(key)),
    )
    for (const key of config.purchaseMasterGroups) if (!liveGroups.has(key)) savedMissing += 1
  }
  return {
    enabled: config.enabled,
    syncStartDate: config.syncStartDate,
    purchaseProducts: config.purchaseProductCodes.length,
    purchaseMasterGroups: config.purchaseMasterGroups.length,
    redemptionMedia: config.redemptionMediaIds.length,
    mappedMedia: config.media.length,
    unmappedLiveMediaIds: numericAwareSort(unmappedLiveMediaIds),
    savedMissingFromSwiftPos: savedMissing,
  }
}
