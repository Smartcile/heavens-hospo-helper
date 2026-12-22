// SwiftPOS master-group → venue location attribution (#482 storage/editor,
// #552 sales wiring).
//
// The venue stores `{ "<locationId>": ["<masterGroupKey>", ...] }`. Sales reads
// (dashboard widgets + /admin/sales report) serialise the numeric MasterGroup
// ids to SwiftDOSnet's `attribute=<masterGroupId>:<locationId>[,...]` scalar
// (#92); the vendor attributes each counted line to its master group's owning
// location and falls back to the receipt POS `Location_Number` for unmapped /
// no-group / missing-product lines. Name-only keys cannot be sent (numerics
// only) and are ignored with a visible reason. The planner below remains the
// pure brain for the cross-tab fallback rule:
//
// - each master group belongs to at most one venue location (duplicates are
//   rejected on write and deduped deterministically on read);
// - a row whose master group is mapped is attributed to the owning location
//   even when rung up at another POS Location_Number;
// - unmapped master groups (and rows with no group) fall back to the receipt's
//   POS location;
// - mixed-master-group receipts are counted in each bucket (matches grouped
//   SQL) — bucket receipts can therefore sum above venue distinct receipts;
// - partial / truncated / complete flags propagate unchanged.
//
// Master-group key identity = numeric `MasterGroup` id string when present,
// else the UPPERCASED master-group name (mirrors `clerkGroupKey`).
//
// Prisma-free and client-safe (pure helpers only).

import { SWIFTPOS_LOCATION_MAX } from './swiftpos-location-filter'
import {
  sumGroupedSalesRows,
  type SwiftPosGroupedSalesRow,
  type SwiftPosGroupedSalesTotals,
} from './swiftpos-grouped'

/** `{ "<locationId>": ["<masterGroupKey>", ...] }`. Empty = unmapped. */
export type SwiftPosMasterGroupLocationMap = Record<string, string[]>

export interface MasterGroupOption {
  key: string
  name: string
}

interface CanonicalLocation {
  id: string
  sort: number
}

function canonicalLocationId(raw: unknown): CanonicalLocation | null {
  const text =
    typeof raw === 'number'
      ? String(raw)
      : typeof raw === 'string'
        ? raw.trim()
        : ''
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value < 1 || value > SWIFTPOS_LOCATION_MAX) return null
  return { id: String(value), sort: value }
}

/** Canonical key: numeric id string (>= 1) or UPPERCASED name. Null = blank. */
export function canonicalMasterGroupKey(raw: unknown): string | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw < 1) return null
    return String(raw)
  }
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text) return null
  if (/^\d+$/.test(text)) {
    const value = Number(text)
    return Number.isSafeInteger(value) && value >= 1 ? String(value) : null
  }
  return text.toUpperCase()
}

function isUnassignedName(name: string): boolean {
  const upper = name.trim().toUpperCase()
  return upper === '' || upper === '(UNASSIGNED)' || upper === 'UNASSIGNED'
}

/**
 * Product → master-group key: numeric `masterGroup` id string when present,
 * else the uppercased `masterGroupName`. Null = no group (`(unassigned)` / blank)
 * — such products cannot be mapped and fall back to their POS location.
 */
export function masterGroupKey(product: {
  masterGroup?: unknown
  masterGroupName?: unknown
}): string | null {
  const id = canonicalMasterGroupKey(product.masterGroup)
  if (id) return id
  const rawName = typeof product.masterGroupName === 'string' ? product.masterGroupName.trim() : ''
  if (isUnassignedName(rawName)) return null
  return rawName.toUpperCase()
}

/** Display label for one product's master group (`MASTER GROUP <key>` when unnamed). */
export function masterGroupLabel(product: {
  masterGroup?: unknown
  masterGroupName?: unknown
}): string {
  const key = masterGroupKey(product)
  if (!key) return 'UNASSIGNED'
  const name = typeof product.masterGroupName === 'string' ? product.masterGroupName.trim() : ''
  return name || `MASTER GROUP ${key}`
}

/**
 * Parse/tolerantly normalise a list of `{ key, name }` options (the options
 * route response or product rows already reduced to options). Keys are
 * canonicalised, duplicates collapsed (a real name beats the id fallback) and
 * the result sorted by name then key.
 */
export function normaliseMasterGroupOptions(raw: unknown): MasterGroupOption[] {
  if (!Array.isArray(raw)) return []
  const byKey = new Map<string, string>()
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const obj = entry as Record<string, unknown>
    const key = canonicalMasterGroupKey(obj.key ?? obj.id)
    if (!key) continue
    const rawName = typeof obj.name === 'string' ? obj.name.trim() : ''
    const name = rawName || `MASTER GROUP ${key}`
    const existing = byKey.get(key)
    if (!existing || (existing === `MASTER GROUP ${key}` && rawName)) byKey.set(key, name)
  }
  return [...byKey.entries()]
    .map(([key, name]) => ({ key, name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key))
}

/** Distinct master groups from SwiftPOS products, keyed by `masterGroupKey`. */
export function buildMasterGroupOptions(
  products: readonly { masterGroup?: unknown; masterGroupName?: unknown }[],
): MasterGroupOption[] {
  return normaliseMasterGroupOptions(
    products.map((product) => ({
      key: masterGroupKey(product),
      name: typeof product.masterGroupName === 'string' ? product.masterGroupName : '',
    })),
  )
}

/**
 * Display label for a stored master-group key. Renamed groups show the live
 * option name; a key no longer in the product master renders
 * `UNKNOWN MASTER GROUP` (it stays saved until removed).
 */
export function masterGroupDisplayLabel(key: string, options: readonly MasterGroupOption[]): string {
  const normalised = canonicalMasterGroupKey(key)
  if (!normalised) return 'UNKNOWN MASTER GROUP'
  const match = options.find((option) => option.key === normalised)
  const name = match?.name?.trim()
  if (name) return name
  if (match) return `MASTER GROUP ${normalised}`
  return 'UNKNOWN MASTER GROUP'
}

/**
 * Tolerant read of a stored map: keeps valid location keys (deduped/canonical,
 * sorted numerically), canonical group keys (deduped/sorted) and omits empty
 * locations. Corrupt duplicate keys across locations keep the lowest location id
 * so a group is never double-attributed.
 */
export function normaliseMasterGroupLocationMap(raw: unknown): SwiftPosMasterGroupLocationMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const buckets = new Map<number, { id: string; groups: Set<string> }>()
  for (const [rawLocation, rawGroups] of Object.entries(raw as Record<string, unknown>)) {
    const location = canonicalLocationId(rawLocation)
    if (!location) continue
    if (!Array.isArray(rawGroups)) continue
    let bucket = buckets.get(location.sort)
    if (!bucket) {
      bucket = { id: location.id, groups: new Set<string>() }
      buckets.set(location.sort, bucket)
    }
    for (const entry of rawGroups) {
      const key = canonicalMasterGroupKey(entry)
      if (key) bucket.groups.add(key)
    }
  }
  const seenGroups = new Set<string>()
  const map: SwiftPosMasterGroupLocationMap = {}
  for (const sort of [...buckets.keys()].sort((a, b) => a - b)) {
    const bucket = buckets.get(sort)!
    const groups = [...bucket.groups]
      .filter((key) => {
        if (seenGroups.has(key)) return false
        seenGroups.add(key)
        return true
      })
      .sort()
    if (groups.length > 0) map[bucket.id] = groups
  }
  return map
}

export type MasterGroupLocationMapParseResult =
  | { ok: true; map: SwiftPosMasterGroupLocationMap }
  | { ok: false; error: string }

/**
 * Strict write validation for `Venue.swiftPosMasterGroupLocationMap` on
 * `PUT /api/admin/venues/[id]` (#482). `null` or `{}` clears the map. A bad
 * location id, non-list value, blank/invalid group key or a group mapped to
 * more than one location is a 422 — never silently dropped or resolved.
 */
export function parseMasterGroupLocationMapInput(raw: unknown): MasterGroupLocationMapParseResult {
  if (raw === null) return { ok: true, map: {} }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      error: 'MASTER GROUP MAPPING MUST BE AN OBJECT OF LOCATION IDS TO MASTER GROUP LISTS',
    }
  }
  const buckets = new Map<number, { id: string; groups: Set<string> }>()
  const ownerByGroup = new Map<string, string>()
  for (const [rawLocation, rawGroups] of Object.entries(raw as Record<string, unknown>)) {
    const location = canonicalLocationId(rawLocation)
    if (!location) {
      return {
        ok: false,
        error: `INVALID SWIFT POS LOCATION: ${String(rawLocation).trim() || '(blank)'} — USE A LOCATION NUMBER (1-${SWIFTPOS_LOCATION_MAX})`,
      }
    }
    if (!Array.isArray(rawGroups)) {
      return { ok: false, error: `MASTER GROUPS FOR LOCATION ${location.id} MUST BE A LIST` }
    }
    let bucket = buckets.get(location.sort)
    if (!bucket) {
      bucket = { id: location.id, groups: new Set<string>() }
      buckets.set(location.sort, bucket)
    }
    for (const entry of rawGroups) {
      const key = canonicalMasterGroupKey(entry)
      if (!key) {
        return {
          ok: false,
          error: `INVALID MASTER GROUP KEY FOR LOCATION ${location.id}: ${String(entry ?? '').trim() || '(blank)'}`,
        }
      }
      const owner = ownerByGroup.get(key)
      if (owner && owner !== location.id) {
        return {
          ok: false,
          error: `MASTER GROUP ${key} IS MAPPED TO MORE THAN ONE LOCATION (${owner} AND ${location.id})`,
        }
      }
      ownerByGroup.set(key, location.id)
      bucket.groups.add(key)
    }
  }
  const map: SwiftPosMasterGroupLocationMap = {}
  for (const sort of [...buckets.keys()].sort((a, b) => a - b)) {
    const bucket = buckets.get(sort)!
    const groups = [...bucket.groups].sort()
    if (groups.length > 0) map[bucket.id] = groups
  }
  return { ok: true, map }
}

/** The location that owns a master-group key, or null when unmapped. */
export function masterGroupLocationFor(key: unknown, map: unknown): string | null {
  const target = canonicalMasterGroupKey(key)
  if (!target) return null
  const normalised = normaliseMasterGroupLocationMap(map)
  for (const [locationId, groups] of Object.entries(normalised)) {
    if (groups.includes(target)) return locationId
  }
  return null
}

// ── Vendor `attribute` serialisation + response metadata (#552) ──────────────

/** Serialised SwiftDOSnet `attribute` scalar for one venue's stored map. */
export interface MasterGroupAttributionParam {
  /** `masterGroupId:locationId,...` (location asc, then group asc); null when no numeric pair. */
  param: string | null
  /** True when the stored map has at least one valid location → group entry. */
  configured: boolean
  /** Name-only keys that cannot be sent — the vendor accepts numeric MasterGroup ids only. */
  ignoredKeys: string[]
  /** Number of numeric master-group pairs included in `param`. */
  pairCount: number
}

/**
 * Serialise the stored map to SwiftDOSnet's `attribute` scalar (#92). Only
 * numeric master-group ids can match `MasterProductGroupTable.MasterGroup`;
 * name-only fallback keys are ignored (their lines fall back to the receipt POS
 * location) and reported in `ignoredKeys`. Order is deterministic: location
 * number ascending, then master-group id ascending; pairs are deduped.
 */
export function serialiseMasterGroupAttribution(map: unknown): MasterGroupAttributionParam {
  const normalised = normaliseMasterGroupLocationMap(map)
  const entries = Object.entries(normalised)
  const pairs: Array<{ group: number; location: number }> = []
  const seen = new Set<string>()
  const ignored = new Set<string>()
  for (const [locationId, groups] of entries) {
    const location = Number(locationId)
    for (const group of groups) {
      if (!/^\d+$/.test(group)) {
        ignored.add(group)
        continue
      }
      const key = `${group}:${locationId}`
      if (seen.has(key)) continue
      seen.add(key)
      pairs.push({ group: Number(group), location })
    }
  }
  pairs.sort((a, b) => a.location - b.location || a.group - b.group)
  return {
    param:
      pairs.length > 0 ? pairs.map((pair) => `${pair.group}:${pair.location}`).join(',') : null,
    configured: entries.length > 0,
    ignoredKeys: [...ignored].sort(),
    pairCount: pairs.length,
  }
}

/** Additive `masterGroupAttribution` metadata returned by the sales routes (#552). */
export interface MasterGroupAttributionStatus {
  /** True when the venue has a non-empty master-group → location map. */
  configured: boolean
  /** True only when the vendor echoed `attribution: "mastergroup"` for every successful read. */
  applied: boolean
  /** Why attribution is not applied (null when applied or not configured). */
  reason: string | null
  /** Stored name-only keys ignored because the vendor accepts numeric ids only. */
  ignoredMasterGroupKeys?: string[]
}

export const MASTER_GROUP_ATTRIBUTION_OLD_BUILD_REASON =
  'SWIFTDOSNET DID NOT CONFIRM MASTER-GROUP ATTRIBUTION — AN OLD BUILD IGNORES THE ATTRIBUTE PARAMETER; SHOWING POS-LOCATION SALES.'

/**
 * Build the additive `masterGroupAttribution` status from the venue map and
 * whether the vendor echoed attribution on its successful response(s). Never
 * claims attribution applied when the map could not be sent (name-only keys) or
 * the vendor omitted the echo (old build) — callers fall back to POS-location
 * numbers with a visible note.
 */
export function buildMasterGroupAttributionStatus(input: {
  map: unknown
  vendorConfirmed: boolean
}): MasterGroupAttributionStatus {
  const serialised = serialiseMasterGroupAttribution(input.map)
  const ignored =
    serialised.ignoredKeys.length > 0
      ? { ignoredMasterGroupKeys: serialised.ignoredKeys }
      : {}
  if (!serialised.configured) {
    return { configured: false, applied: false, reason: null }
  }
  if (!serialised.param) {
    return {
      configured: true,
      applied: false,
      reason: `NO NUMERIC MASTER GROUP IDS IN THE ATTRIBUTION MAP (NAME-ONLY KEYS IGNORED: ${serialised.ignoredKeys.join(', ')}) — SHOWING POS-LOCATION SALES.`,
      ...ignored,
    }
  }
  if (input.vendorConfirmed) {
    return { configured: true, applied: true, reason: null, ...ignored }
  }
  return {
    configured: true,
    applied: false,
    reason: MASTER_GROUP_ATTRIBUTION_OLD_BUILD_REASON,
    ...ignored,
  }
}

/** Tolerant client parse of additive `masterGroupAttribution` metadata. */
export function normaliseMasterGroupAttributionStatus(
  raw: unknown,
): MasterGroupAttributionStatus | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const configured = o.configured === true
  const applied = o.applied === true
  const reason = typeof o.reason === 'string' ? o.reason.trim() || null : null
  const ignored = Array.isArray(o.ignoredMasterGroupKeys)
    ? [
        ...new Set(
          o.ignoredMasterGroupKeys
            .filter((value): value is string => typeof value === 'string')
            .map((value) => value.trim())
            .filter(Boolean),
        ),
      ].sort()
    : []
  return {
    configured,
    applied,
    reason,
    ...(ignored.length > 0 ? { ignoredMasterGroupKeys: ignored } : {}),
  }
}

export const MASTER_GROUP_ATTRIBUTION_CAPTION = 'SALES ATTRIBUTED BY MASTER GROUP'
export const MASTER_GROUP_ATTRIBUTION_BUDGET_CAPTION =
  'SALES ATTRIBUTED BY MASTER GROUP — BUDGET STAYS VENUE-WIDE'

/** Caption when attribution is configured and confirmed applied; else null. */
export function masterGroupAttributionCaption(
  status: MasterGroupAttributionStatus | null | undefined,
): string | null {
  return status?.configured && status.applied ? MASTER_GROUP_ATTRIBUTION_CAPTION : null
}

/**
 * Visible warning when a configured map did not apply (old build / name-only
 * keys) or name-only keys were ignored alongside numeric ones; else null.
 */
export function masterGroupAttributionWarning(
  status: MasterGroupAttributionStatus | null | undefined,
): string | null {
  if (!status?.configured) return null
  if (!status.applied) {
    return `MASTER GROUP ATTRIBUTION NOT APPLIED — ${status.reason || MASTER_GROUP_ATTRIBUTION_OLD_BUILD_REASON}`
  }
  if (status.ignoredMasterGroupKeys && status.ignoredMasterGroupKeys.length > 0) {
    return `NAME-ONLY MASTER GROUP KEYS CANNOT BE SENT TO SWIFTDOSNET (${status.ignoredMasterGroupKeys.join(', ')}) — THOSE SALES FALL BACK TO THEIR POS LOCATION.`
  }
  return null
}

export interface MasterGroupLocationRow {
  id: string
  label: string
  /** In the venue's configured list (or all locations when none configured). */
  selected: boolean
  groups: string[]
}

/**
 * Rows for the Settings editor: one per configured location (fallback: the
 * numeric lookup locations) plus any still-saved map location that is no longer
 * in the configured list (kept so its mapping is visible and removable, labelled
 * `LOCATION n` and marked not selected).
 */
export function masterGroupLocationRows(args: {
  configuredLocationIds?: readonly (string | number)[] | null
  lookupLocations?: readonly { id: string; name?: string | null }[]
  map?: unknown
}): MasterGroupLocationRow[] {
  const map = normaliseMasterGroupLocationMap(args.map)
  const lookupNames = new Map<string, string>()
  const lookupOrder: string[] = []
  for (const option of args.lookupLocations ?? []) {
    const loc = canonicalLocationId(option.id)
    if (!loc || lookupNames.has(loc.id)) continue
    lookupNames.set(loc.id, typeof option.name === 'string' ? option.name.trim() : '')
    lookupOrder.push(loc.id)
  }
  const configured: string[] = []
  const configuredSet = new Set<string>()
  for (const raw of args.configuredLocationIds ?? []) {
    const loc = canonicalLocationId(raw)
    if (!loc || configuredSet.has(loc.id)) continue
    configuredSet.add(loc.id)
    configured.push(loc.id)
  }
  configured.sort((a, b) => Number(a) - Number(b))
  const base = configured.length > 0 ? configured : lookupOrder
  const baseSet = new Set(base)
  const savedExtras = Object.keys(map)
    .filter((id) => !baseSet.has(id))
    .sort((a, b) => Number(a) - Number(b))
  return [...base, ...savedExtras].map((id) => {
    const extra = !baseSet.has(id)
    const name = extra ? '' : (lookupNames.get(id) ?? '')
    return {
      id,
      label: name || `LOCATION ${id}`,
      selected: configured.length === 0 ? true : configuredSet.has(id),
      groups: map[id] ?? [],
    }
  })
}

// ── Attribution planner (Phase 2 brain) ──────────────────────────────────────

/** One vendor cross-tab sales row: POS location × master group metrics. */
export interface MasterGroupSalesRow {
  /** Receipt POS Location_Number (string form) — the unmapped fallback. */
  locationId: string
  /** Master-group key from the vendor; null/omitted = ungrouped. */
  masterGroupKey?: string | null
  gross: number
  net: number
  gst: number
  receipts: number
  qty: number
}

export interface MasterGroupAttributionInput {
  rows: readonly MasterGroupSalesRow[]
  truncated: boolean
  partial?: boolean
  /** False when an upstream report already flagged itself incomplete. */
  complete?: boolean
}

export interface MasterGroupAttributionPlan {
  rows: SwiftPosGroupedSalesRow[]
  totals: SwiftPosGroupedSalesTotals
  truncated: boolean
  partial: boolean
  complete: boolean
  /** Rows attributed to an owning location via a mapped master group. */
  attributedRows: number
  /** Rows counted at the receipt's POS location (no group or unmapped). */
  fallbackRows: number
  /** Rows dropped because neither a mapped group nor a valid POS location existed. */
  skippedRows: number
  /** Sorted distinct master-group keys seen that are not mapped. */
  unmappedMasterGroupKeys: string[]
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 100) / 100
}

/**
 * Attribution planner for the SwiftDOSnet companion (#482 Phase 2). Maps each
 * vendor row to the location that owns its master group; unmapped groups (and
 * rows without a group) fall back to the row's POS `locationId`. A mixed-group
 * receipt is counted in each bucket (each row keeps its receipts), matching
 * grouped SQL — bucket receipts can sum above venue distinct receipts. Partial,
 * truncated and complete flags propagate.
 */
export function planMasterGroupAttribution(
  input: MasterGroupAttributionInput,
  map: unknown,
  options?: { locationLabels?: Record<string, string> },
): MasterGroupAttributionPlan {
  const normalised = normaliseMasterGroupLocationMap(map)
  const ownerByGroup = new Map<string, string>()
  for (const [locationId, groups] of Object.entries(normalised)) {
    for (const group of groups) ownerByGroup.set(group, locationId)
  }
  const buckets = new Map<
    string,
    { gross: number; net: number; gst: number; receipts: number; qty: number }
  >()
  const unmapped = new Set<string>()
  let attributedRows = 0
  let fallbackRows = 0
  let skippedRows = 0

  for (const row of input.rows ?? []) {
    const groupKey = canonicalMasterGroupKey(row.masterGroupKey)
    const posLocation = canonicalLocationId(row.locationId)?.id ?? null
    const mappedLocation = groupKey ? (ownerByGroup.get(groupKey) ?? null) : null
    if (groupKey && !mappedLocation) unmapped.add(groupKey)
    const target = mappedLocation ?? posLocation
    if (!target) {
      skippedRows += 1
      continue
    }
    if (mappedLocation) attributedRows += 1
    else fallbackRows += 1
    const bucket = buckets.get(target) ?? { gross: 0, net: 0, gst: 0, receipts: 0, qty: 0 }
    bucket.gross = round2(bucket.gross + (Number.isFinite(row.gross) ? row.gross : 0))
    bucket.net = round2(bucket.net + (Number.isFinite(row.net) ? row.net : 0))
    bucket.gst = round2(bucket.gst + (Number.isFinite(row.gst) ? row.gst : 0))
    bucket.receipts = round2(bucket.receipts + (Number.isFinite(row.receipts) ? row.receipts : 0))
    bucket.qty = round2(bucket.qty + (Number.isFinite(row.qty) ? row.qty : 0))
    buckets.set(target, bucket)
  }

  const rows: SwiftPosGroupedSalesRow[] = [...buckets.entries()]
    .sort(([a], [b]) => Number(a) - Number(b) || a.localeCompare(b))
    .map(([key, bucket]) => ({
      key,
      label: options?.locationLabels?.[key]?.trim() || key,
      gross: bucket.gross,
      net: bucket.net,
      gst: bucket.gst,
      receipts: bucket.receipts,
      qty: bucket.qty,
      avg: bucket.receipts > 0 ? round2(bucket.gross / bucket.receipts) : null,
    }))
  const totals = sumGroupedSalesRows(rows)
  const truncated = input.truncated === true
  const partial = input.partial === true || truncated
  const complete = input.complete !== false && !partial && !truncated
  return {
    rows,
    totals,
    truncated,
    partial,
    complete,
    attributedRows,
    fallbackRows,
    skippedRows,
    unmappedMasterGroupKeys: [...unmapped].sort(),
  }
}
