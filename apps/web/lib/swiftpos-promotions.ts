// Pure brain for SwiftPOS promotion / discount / happy-hour definitions (#671).
//
// Read-only definitions from SwiftDOSnet `GET /api/promotions` (contract §5.13,
// SwiftDOSnet #107/#108/#110): six sections (`promotions`, `happyHours`,
// `discounts`, `mixAndMatch`, `combos`, `priceLevels`), each an array (never
// null). Raw vendor values are kept verbatim — no invented enums — and the
// parser is tolerant of camelCase/PascalCase and of missing/malformed sections:
// a partial/truncated payload must never deactivate local definitions.
//
// Lifecycle (`ACTIVE | UPCOMING | ENDED`) compares unzoned venue-local
// wall-clock fields as strings/numbers — vendor dates/times are never passed to
// `new Date()`. `planPromotionSync` is the idempotent create/update/unchanged/
// deactivate planner (soft delete only on a complete, clean fetch).
//
// This file is pure (no DB, no network) and client-safe.

export const SWIFTPOS_PROMOTION_SECTIONS = [
  'PROMOTION',
  'HAPPY_HOUR',
  'DISCOUNT',
  'MIX_MATCH',
  'COMBO',
  'PRICE_LEVEL',
] as const

export type SwiftPosPromotionSection = (typeof SWIFTPOS_PROMOTION_SECTIONS)[number]

export const SWIFTPOS_PROMOTION_SECTION_LABELS: Record<SwiftPosPromotionSection, string> = {
  PROMOTION: 'PROMOTIONS',
  HAPPY_HOUR: 'HAPPY HOURS',
  DISCOUNT: 'DISCOUNTS',
  MIX_MATCH: 'MIX & MATCH',
  COMBO: 'COMBOS',
  PRICE_LEVEL: 'PRICE LEVELS',
}

export const SWIFTPOS_PROMOTIONS_UNAVAILABLE_MESSAGE =
  'SWIFTPOS PROMOTIONS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD — UPDATE SWIFTDOSNET (CONTRACT §5.13)'
export const SWIFTPOS_PROMOTIONS_BUSY_MESSAGE = 'SWIFT POS PROMOTIONS SYNC IS ALREADY RUNNING'
export const SWIFTPOS_PROMOTIONS_UNEXPECTED_RESPONSE = 'UNEXPECTED SWIFT POS PROMOTIONS RESPONSE'
export const SWIFTPOS_PROMOTIONS_NOT_CONNECTED_MESSAGE =
  'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE'

type RawRecord = Record<string, unknown>

function isRecord(value: unknown): value is RawRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** Read a field that may arrive camelCase or PascalCase (ASP.NET JSON). */
function pick(o: RawRecord, ...keys: string[]): unknown {
  for (const key of keys) {
    if (o[key] !== undefined && o[key] !== null) return o[key]
  }
  return undefined
}

function asString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed ? trimmed : null
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function asInt(value: unknown): number | null {
  const n = asNumber(value)
  return n === null ? null : Math.trunc(n)
}

function asBool(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value !== 0
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase()
    if (text === 'true' || text === '1') return true
    if (text === 'false' || text === '0') return false
  }
  return null
}

/** Shallow copy of a vendor row without the listed (case-insensitive) keys. */
function copyExcept(row: RawRecord, exclude: readonly string[]): RawRecord {
  const blocked = new Set(exclude.map((key) => key.toLowerCase()))
  const out: RawRecord = {}
  for (const [key, value] of Object.entries(row)) {
    if (blocked.has(key.toLowerCase())) continue
    out[key] = value
  }
  return out
}

// ── Definition shape ─────────────────────────────────────────────────────────

export interface SwiftPosPromotionDefinition {
  section: SwiftPosPromotionSection
  /** Raw vendor id as text (promotionId / hhid / discountId / mmid / comboId / priceLevel). */
  externalId: string
  name: string
  /** Raw vendor type value (promotionType / discountType / ruleType) as text; null when absent. */
  kind: string | null
  /** Vendor enabled/active flag where the section provides one; null when absent. */
  active: boolean | null
  /** Unzoned local wall-clock start/end strings exactly as stored by SwiftPOS. */
  startsOn: string | null
  endsOn: string | null
  /** Raw days-of-week bitmask (bit 0 = Sunday … bit 6 = Saturday, assumed). */
  daysOfWeek: number | null
  startTime: string | null
  endTime: string | null
  /** Raw CSV strings (never interpreted — a blank CSV is not "all"). */
  locations: string | null
  priceLevels: string | null
  /** Mix-and-match family id where present. */
  familyId: string | null
  /** Normalised section payload (items / familyProducts / links / sizes / other scalars). */
  detail: RawRecord
  /** The complete vendor row verbatim. */
  raw: RawRecord
}

const ID_KEYS: Record<SwiftPosPromotionSection, readonly string[]> = {
  PROMOTION: ['promotionId', 'PromotionId', 'promotionID', 'PromotionID'],
  HAPPY_HOUR: ['hhid', 'Hhid', 'HHID', 'happyHourId', 'HappyHourId'],
  DISCOUNT: ['discountId', 'DiscountId', 'discountID', 'DiscountID'],
  MIX_MATCH: ['mmid', 'Mmid', 'MMID', 'mixMatchId', 'MixMatchId'],
  COMBO: ['comboId', 'ComboId', 'comboID', 'ComboID'],
  PRICE_LEVEL: ['priceLevel', 'PriceLevel', 'priceLevelId', 'PriceLevelId'],
}

const VENDOR_SECTION_KEYS: Record<SwiftPosPromotionSection, readonly [string, string]> = {
  PROMOTION: ['promotions', 'Promotions'],
  HAPPY_HOUR: ['happyHours', 'HappyHours'],
  DISCOUNT: ['discounts', 'Discounts'],
  MIX_MATCH: ['mixAndMatch', 'MixAndMatch'],
  COMBO: ['combos', 'Combos'],
  PRICE_LEVEL: ['priceLevels', 'PriceLevels'],
}

function nameOf(section: SwiftPosPromotionSection, row: RawRecord, externalId: string): string {
  const candidates =
    section === 'MIX_MATCH'
      ? ['ruleName', 'RuleName', 'name', 'Name']
      : section === 'COMBO'
        ? ['comboName', 'ComboName', 'name', 'Name']
        : section === 'PRICE_LEVEL'
          ? ['displayName', 'DisplayName', 'description', 'Description', 'name', 'Name']
          : ['name', 'Name']
  return asString(pick(row, ...candidates)) ?? `#${externalId}`
}

function kindOf(section: SwiftPosPromotionSection, row: RawRecord): string | null {
  if (section === 'PROMOTION') return asString(pick(row, 'promotionType', 'PromotionType'))
  if (section === 'DISCOUNT') return asString(pick(row, 'discountType', 'DiscountType'))
  if (section === 'MIX_MATCH') return asString(pick(row, 'ruleType', 'RuleType'))
  return null
}

function activeOf(section: SwiftPosPromotionSection, row: RawRecord): boolean | null {
  if (section === 'PROMOTION' || section === 'DISCOUNT') {
    return asBool(pick(row, 'enabled', 'Enabled'))
  }
  if (section === 'HAPPY_HOUR') return asBool(pick(row, 'active', 'Active'))
  if (section === 'MIX_MATCH') return asBool(pick(row, 'active', 'Active'))
  return null
}

function datesOf(
  section: SwiftPosPromotionSection,
  row: RawRecord,
): { startsOn: string | null; endsOn: string | null } {
  if (section === 'PROMOTION' || section === 'DISCOUNT' || section === 'MIX_MATCH') {
    return {
      startsOn: asString(pick(row, 'startDate', 'StartDate')),
      endsOn: asString(pick(row, 'endDate', 'EndDate')),
    }
  }
  return { startsOn: null, endsOn: null }
}

function normaliseItems(
  value: unknown,
  priceKey: 'promotionPrice' | 'happyHourPrice',
): RawRecord[] {
  if (!Array.isArray(value)) return []
  const out: RawRecord[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const inventoryCode =
      priceKey === 'happyHourPrice'
        ? asString(pick(entry, 'productCode', 'ProductCode', 'inventoryCode', 'InventoryCode'))
        : asString(pick(entry, 'inventoryCode', 'InventoryCode', 'productCode', 'ProductCode'))
    if (!inventoryCode) continue
    const item: RawRecord = {
      inventoryCode,
      priceLevel: asInt(pick(entry, 'priceLevel', 'PriceLevel')),
      description: asString(pick(entry, 'description', 'Description')),
      masterGroup: asInt(pick(entry, 'masterGroup', 'MasterGroup')),
      masterGroupName: asString(pick(entry, 'masterGroupName', 'MasterGroupName')),
      bonusPoints: asInt(pick(entry, 'bonusPoints', 'BonusPoints')),
      rebate: asNumber(pick(entry, 'rebate', 'Rebate')),
    }
    if (priceKey === 'promotionPrice') {
      item.promotionPrice = asNumber(pick(entry, 'promotionPrice', 'PromotionPrice'))
      item.promotionCategory = asInt(pick(entry, 'promotionCategory', 'PromotionCategory'))
      item.promotionFamily = asInt(pick(entry, 'promotionFamily', 'PromotionFamily'))
      item.rebateType = asInt(pick(entry, 'rebateType', 'RebateType'))
    } else {
      item.happyHourPrice = asNumber(pick(entry, 'happyHourPrice', 'HappyHourPrice'))
      item.prePrice = asNumber(pick(entry, 'prePrice', 'PrePrice'))
      item.postPrice = asNumber(pick(entry, 'postPrice', 'PostPrice'))
      item.happyHourCategory = asInt(pick(entry, 'happyHourCategory', 'HappyHourCategory'))
      item.postCategory = asInt(pick(entry, 'postCategory', 'PostCategory'))
    }
    out.push(item)
  }
  return out
}

function normaliseFamilyProducts(value: unknown): RawRecord[] {
  if (!Array.isArray(value)) return []
  const out: RawRecord[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    out.push({
      familyId: asString(pick(entry, 'familyId', 'FamilyId')),
      productCode: asString(pick(entry, 'productCode', 'ProductCode')),
      changeDate: asString(pick(entry, 'changeDate', 'ChangeDate')),
      sortOrder: asInt(pick(entry, 'sortOrder', 'SortOrder')),
      ...copyExcept(entry, ['familyId', 'productCode', 'changeDate', 'sortOrder']),
    })
  }
  return out
}

function normaliseComboLinks(value: unknown): RawRecord[] {
  if (!Array.isArray(value)) return []
  const out: RawRecord[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    out.push({
      comboLinkId: asInt(pick(entry, 'comboLinkId', 'ComboLinkId')),
      comboId: asInt(pick(entry, 'comboId', 'ComboId')),
      inventoryCode: asString(pick(entry, 'inventoryCode', 'InventoryCode')),
      ...copyExcept(entry, ['comboLinkId', 'comboId', 'inventoryCode']),
    })
  }
  return out
}

function normaliseComboSizes(value: unknown): RawRecord[] {
  if (!Array.isArray(value)) return []
  const out: RawRecord[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    out.push({
      comboProductSizeId: asInt(pick(entry, 'comboProductSizeId', 'ComboProductSizeId')),
      comboId: asInt(pick(entry, 'comboId', 'ComboId')),
      comboProductSizeName: asString(
        pick(entry, 'comboProductSizeName', 'ComboProductSizeName'),
      ),
      zOrder: asInt(pick(entry, 'zOrder', 'ZOrder')),
      ...copyExcept(entry, ['comboProductSizeId', 'comboId', 'comboProductSizeName', 'zOrder']),
    })
  }
  return out
}

function detailOf(section: SwiftPosPromotionSection, row: RawRecord): RawRecord {
  if (section === 'PROMOTION') {
    return {
      items: normaliseItems(pick(row, 'items', 'Items'), 'promotionPrice'),
      ...copyExcept(row, [
        'promotionId',
        'name',
        'promotionType',
        'enabled',
        'startDate',
        'endDate',
        'daysOfWeek',
        'startTime',
        'endTime',
        'locations',
        'priceLevels',
        'items',
      ]),
    }
  }
  if (section === 'HAPPY_HOUR') {
    return {
      items: normaliseItems(pick(row, 'items', 'Items'), 'happyHourPrice'),
      ...copyExcept(row, [
        'hhid',
        'happyHourId',
        'name',
        'active',
        'daysOfWeek',
        'startTime',
        'endTime',
        'locations',
        'priceLevels',
        'items',
      ]),
    }
  }
  if (section === 'DISCOUNT') {
    return copyExcept(row, [
      'discountId',
      'name',
      'enabled',
      'discountType',
      'startDate',
      'endDate',
      'daysOfWeek',
      'startTime',
      'endTime',
      'locations',
      'priceLevels',
    ])
  }
  if (section === 'MIX_MATCH') {
    const values = pick(row, 'values', 'Values')
    const strings = pick(row, 'strings', 'Strings')
    return {
      values: Array.isArray(values) ? [...values] : [],
      strings: Array.isArray(strings) ? [...strings] : [],
      familyProducts: normaliseFamilyProducts(pick(row, 'familyProducts', 'FamilyProducts')),
      ...copyExcept(row, [
        'mmid',
        'mixMatchId',
        'ruleName',
        'name',
        'ruleType',
        'familyId',
        'daysOfWeek',
        'startTime',
        'endTime',
        'startDate',
        'endDate',
        'locations',
        'priceLevels',
        'values',
        'strings',
        'familyProducts',
        'active',
      ]),
    }
  }
  if (section === 'COMBO') {
    return {
      comboPrice: asNumber(pick(row, 'comboPrice', 'ComboPrice')),
      links: normaliseComboLinks(pick(row, 'links', 'Links')),
      sizes: normaliseComboSizes(pick(row, 'sizes', 'Sizes')),
      ...copyExcept(row, ['comboId', 'comboName', 'name', 'comboPrice', 'links', 'sizes']),
    }
  }
  return {
    description: asString(pick(row, 'description', 'Description')),
    displayName: asString(pick(row, 'displayName', 'DisplayName')),
    ...copyExcept(row, ['priceLevel', 'description', 'displayName']),
  }
}

function parseDefinition(
  section: SwiftPosPromotionSection,
  row: RawRecord,
): SwiftPosPromotionDefinition | null {
  const externalId =
    asString(pick(row, ...ID_KEYS[section])) ?? asString(pick(row, 'id', 'Id'))
  if (!externalId) return null
  const dates = datesOf(section, row)
  return {
    section,
    externalId,
    name: nameOf(section, row, externalId),
    kind: kindOf(section, row),
    active: activeOf(section, row),
    startsOn: dates.startsOn,
    endsOn: dates.endsOn,
    daysOfWeek: asInt(pick(row, 'daysOfWeek', 'DaysOfWeek')),
    startTime: asString(pick(row, 'startTime', 'StartTime')),
    endTime: asString(pick(row, 'endTime', 'EndTime')),
    locations: asString(pick(row, 'locations', 'Locations')),
    priceLevels: asString(pick(row, 'priceLevels', 'PriceLevels')),
    familyId: section === 'MIX_MATCH' ? asString(pick(row, 'familyId', 'FamilyId')) : null,
    detail: detailOf(section, row),
    raw: { ...row },
  }
}

// ── Payload parser ───────────────────────────────────────────────────────────

function emptySections(): Record<SwiftPosPromotionSection, SwiftPosPromotionDefinition[]> {
  return {
    PROMOTION: [],
    HAPPY_HOUR: [],
    DISCOUNT: [],
    MIX_MATCH: [],
    COMBO: [],
    PRICE_LEVEL: [],
  }
}

function countSections(
  sections: Record<SwiftPosPromotionSection, SwiftPosPromotionDefinition[]>,
): Record<SwiftPosPromotionSection, number> {
  const counts = {} as Record<SwiftPosPromotionSection, number>
  for (const section of SWIFTPOS_PROMOTION_SECTIONS) counts[section] = sections[section].length
  return counts
}

export interface ParsedSwiftPosPromotions {
  sections: Record<SwiftPosPromotionSection, SwiftPosPromotionDefinition[]>
  counts: Record<SwiftPosPromotionSection, number>
  /** True when every one of the six sections was an array (whole envelope). */
  complete: boolean
  /** True when at least one of the six sections was present as an array. */
  valid: boolean
  /** True when a section key is missing or not an array (partial/truncated payload). */
  truncated: boolean
  /** Vendor rows skipped because they were not objects or had no id. */
  malformedRows: number
  total: number
  error: string | null
}

export function parsePromotionsPayload(raw: unknown): ParsedSwiftPosPromotions {
  const sections = emptySections()
  const empty: ParsedSwiftPosPromotions = {
    sections,
    counts: countSections(sections),
    complete: false,
    valid: false,
    truncated: true,
    malformedRows: 0,
    total: 0,
    error: SWIFTPOS_PROMOTIONS_UNEXPECTED_RESPONSE,
  }
  if (!isRecord(raw)) return empty

  let anySection = false
  let complete = true
  let malformedRows = 0

  for (const section of SWIFTPOS_PROMOTION_SECTIONS) {
    const [camel, pascal] = VENDOR_SECTION_KEYS[section]
    const list = pick(raw, camel, pascal)
    if (!Array.isArray(list)) {
      complete = false
      continue
    }
    anySection = true
    for (const entry of list) {
      if (!isRecord(entry)) {
        malformedRows += 1
        continue
      }
      const def = parseDefinition(section, entry)
      if (!def) {
        malformedRows += 1
        continue
      }
      sections[section].push(def)
    }
  }

  if (!anySection) return { ...empty, malformedRows }
  const counts = countSections(sections)
  const total = SWIFTPOS_PROMOTION_SECTIONS.reduce((sum, section) => sum + counts[section], 0)
  return {
    sections,
    counts,
    complete,
    valid: true,
    truncated: !complete,
    malformedRows,
    total,
    error: null,
  }
}

// ── Lifecycle (venue-local wall clock, never `new Date(vendor string)`) ──────

export type SwiftPosPromotionLifecycle = 'ACTIVE' | 'UPCOMING' | 'ENDED'

export interface SwiftPosPromotionClock {
  /** Venue-local date `YYYY-MM-DD`. */
  date: string
  /** Venue-local minutes since midnight (0-1439). */
  minutes: number
  /** Venue-local weekday, 0 = Sunday … 6 = Saturday. */
  dayOfWeek: number
}

const DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/
const TIME_PART = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/

/**
 * Build the lifecycle clock from a venue-local date + clock time (e.g. the
 * server's `venueLocalClock`). The weekday is derived from the date parts with
 * UTC math only — vendor strings are never parsed as instants.
 */
export function promotionClock(dateKey: string, hour: number, minute: number): SwiftPosPromotionClock {
  const match = DATE_PREFIX.exec(dateKey.trim())
  let dayOfWeek = 0
  if (match) {
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    const parsed = new Date(Date.UTC(year, month - 1, day))
    dayOfWeek = Number.isNaN(parsed.getTime()) ? 0 : parsed.getUTCDay()
  }
  const safeHour = Number.isFinite(hour) ? Math.min(23, Math.max(0, Math.trunc(hour))) : 0
  const safeMinute = Number.isFinite(minute) ? Math.min(59, Math.max(0, Math.trunc(minute))) : 0
  return {
    date: match ? `${match[1]}-${match[2]}-${match[3]}` : dateKey.trim(),
    minutes: safeHour * 60 + safeMinute,
    dayOfWeek,
  }
}

function datePart(value: string | null): string | null {
  if (!value) return null
  const match = DATE_PREFIX.exec(value.trim())
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null
}

function timeMinutes(value: string | null): number | null {
  if (!value) return null
  const match = TIME_PART.exec(value.trim())
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > 23 || minutes > 59) return null
  return hours * 60 + minutes
}

/**
 * `ACTIVE | UPCOMING | ENDED` from the vendor's unzoned local wall-clock window
 * (`startDate`/`endDate`/`daysOfWeek`/`startTime`/`endTime`). Assumes bit 0 =
 * Sunday … bit 6 = Saturday for `daysOfWeek` (contract §5.13, assumed).
 * - Before `startDate` → UPCOMING; after `endDate` (or past today's `endTime`)
 *   → ENDED.
 * - Today not in the day mask → UPCOMING (next scheduled day).
 * - Before `startTime` → UPCOMING; after `endTime` → ENDED (for that day).
 * - No window fields at all (combos / price levels) → ACTIVE.
 * Vendor `enabled`/`active` flags are displayed separately, not folded in.
 */
export function promotionLifecycle(
  def: Pick<
    SwiftPosPromotionDefinition,
    'startsOn' | 'endsOn' | 'daysOfWeek' | 'startTime' | 'endTime'
  >,
  clock: SwiftPosPromotionClock,
): SwiftPosPromotionLifecycle {
  const startDate = datePart(def.startsOn)
  const endDate = datePart(def.endsOn)
  const start = timeMinutes(def.startTime)
  const end = timeMinutes(def.endTime)
  const now = clock.minutes

  if (startDate && clock.date < startDate) return 'UPCOMING'
  if (endDate && clock.date > endDate) return 'ENDED'

  const crossesMidnight = start !== null && end !== null && end < start
  if (endDate && clock.date === endDate && !crossesMidnight && end !== null && now > end) {
    return 'ENDED'
  }

  if (typeof def.daysOfWeek === 'number' && def.daysOfWeek > 0) {
    const bit = (def.daysOfWeek >> clock.dayOfWeek) & 1
    if (bit === 0) return 'UPCOMING'
  }

  if (start !== null && end !== null) {
    if (crossesMidnight) return now >= start || now <= end ? 'ACTIVE' : 'UPCOMING'
    if (now < start) return 'UPCOMING'
    if (now > end) return 'ENDED'
    return 'ACTIVE'
  }
  if (start !== null && now < start) return 'UPCOMING'
  if (end !== null && now > end) return 'ENDED'
  return 'ACTIVE'
}

// ── UI labels + summaries (pure, deterministic) ──────────────────────────────

function detailRecord(def: Pick<SwiftPosPromotionDefinition, 'detail'>): RawRecord {
  return isRecord(def.detail) ? def.detail : {}
}

function recordArray(value: unknown): RawRecord[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

export function promotionDetailItems(
  def: Pick<SwiftPosPromotionDefinition, 'detail'>,
): RawRecord[] {
  return recordArray(detailRecord(def).items)
}

export function promotionDetailFamilyProducts(
  def: Pick<SwiftPosPromotionDefinition, 'detail'>,
): RawRecord[] {
  return recordArray(detailRecord(def).familyProducts)
}

export function promotionDetailLinks(
  def: Pick<SwiftPosPromotionDefinition, 'detail'>,
): RawRecord[] {
  return recordArray(detailRecord(def).links)
}

export function promotionDetailSizes(
  def: Pick<SwiftPosPromotionDefinition, 'detail'>,
): RawRecord[] {
  return recordArray(detailRecord(def).sizes)
}

function summariseCodes(codes: string[]): string {
  if (codes.length === 0) return '—'
  const shown = codes.slice(0, 3).join(', ')
  return codes.length > 3 ? `${shown} +${codes.length - 3} MORE` : shown
}

function codesFrom(rows: RawRecord[], key: string): string[] {
  return rows
    .map((row) => asString(row[key]))
    .filter((code): code is string => Boolean(code))
}

/** Items / groups column: product codes or group keys for the section. */
export function promotionItemSummary(
  def: Pick<SwiftPosPromotionDefinition, 'section' | 'detail' | 'familyId' | 'externalId'>,
): string {
  if (def.section === 'PROMOTION' || def.section === 'HAPPY_HOUR') {
    return summariseCodes(codesFrom(promotionDetailItems(def), 'inventoryCode'))
  }
  if (def.section === 'MIX_MATCH') {
    const codes = codesFrom(promotionDetailFamilyProducts(def), 'productCode')
    return summariseCodes(codes)
  }
  if (def.section === 'COMBO') {
    return summariseCodes(codesFrom(promotionDetailLinks(def), 'inventoryCode'))
  }
  if (def.section === 'DISCOUNT') {
    const detail = detailRecord(def)
    const inventoryCode = asString(detail.discountInventoryCode)
    if (inventoryCode) return inventoryCode
    const classifications = asString(detail.classifications)
    if (classifications) return classifications
    return '—'
  }
  const detail = detailRecord(def)
  return asString(detail.description) ?? asString(detail.displayName) ?? '—'
}

/** Kind / rule column: raw vendor type value plus section-specific rule scalars. */
export function promotionRuleSummary(
  def: Pick<
    SwiftPosPromotionDefinition,
    'section' | 'kind' | 'familyId' | 'externalId' | 'detail'
  >,
): string {
  if (def.section === 'PROMOTION') {
    const count = promotionDetailItems(def).length
    return `${def.kind ? `TYPE ${def.kind} · ` : ''}${count} ITEM${count === 1 ? '' : 'S'}`
  }
  if (def.section === 'HAPPY_HOUR') {
    const count = promotionDetailItems(def).length
    return `${count} ITEM${count === 1 ? '' : 'S'}`
  }
  if (def.section === 'DISCOUNT') {
    const detail = detailRecord(def)
    const amount = asNumber(detail.discountAmount)
    const parts = [`TYPE ${def.kind ?? '—'}`]
    if (amount !== null) parts.push(String(amount))
    if (asBool(detail.autoApply) === true) parts.push('AUTO APPLY')
    return parts.join(' · ')
  }
  if (def.section === 'MIX_MATCH') {
    const count = promotionDetailFamilyProducts(def).length
    return `TYPE ${def.kind ?? '—'} · FAMILY ${def.familyId ?? '—'} · ${count} PRODUCT${count === 1 ? '' : 'S'}`
  }
  if (def.section === 'COMBO') {
    const detail = detailRecord(def)
    const links = promotionDetailLinks(def).length
    const sizes = promotionDetailSizes(def).length
    const price = asNumber(detail.comboPrice)
    const parts: string[] = []
    if (price !== null) parts.push(`$${price.toFixed(2)}`)
    parts.push(`${links} LINK${links === 1 ? '' : 'S'}`)
    parts.push(`${sizes} SIZE${sizes === 1 ? '' : 'S'}`)
    return parts.join(' · ')
  }
  const detail = detailRecord(def)
  const label = asString(detail.description) ?? asString(detail.displayName)
  return label ? `LEVEL ${def.externalId} · ${label}` : `LEVEL ${def.externalId}`
}

const DAY_LABELS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const

/** Day-mask label from the raw `daysOfWeek` bitmask (bit 0 = Sunday). */
export function promotionDaysLabel(mask: number | null): string | null {
  if (mask === null || !Number.isFinite(mask) || mask <= 0) return null
  const days: string[] = []
  for (let index = 0; index < 7; index++) {
    if ((mask >> index) & 1) days.push(DAY_LABELS[index])
  }
  if (days.length === 0) return null
  if (days.length === 7) return 'DAILY'
  return days.join(', ')
}

function shortTime(value: string | null): string | null {
  if (!value) return null
  const trimmed = value.trim()
  const match = TIME_PART.exec(trimmed)
  if (!match) return trimmed || null
  return `${String(Number(match[1])).padStart(2, '0')}:${match[2]}`
}

/** Window column: date range, time window and day mask (unzoned as stored). */
export function promotionWindowSummary(
  def: Pick<
    SwiftPosPromotionDefinition,
    'startsOn' | 'endsOn' | 'startTime' | 'endTime' | 'daysOfWeek'
  >,
): string {
  const parts: string[] = []
  const startDate = datePart(def.startsOn)
  const endDate = datePart(def.endsOn)
  if (startDate || endDate) {
    parts.push(`${startDate ?? '…'} → ${endDate ?? '…'}`)
  }
  const start = shortTime(def.startTime)
  const end = shortTime(def.endTime)
  if (start || end) parts.push(`${start ?? '…'}–${end ?? '…'}`)
  const days = promotionDaysLabel(def.daysOfWeek)
  if (days) parts.push(days)
  return parts.length > 0 ? parts.join(' · ') : 'ALWAYS'
}

/**
 * Locations column. A blank CSV is NOT "all locations" (contract §5.13) — it
 * shows `—` so nobody mistakes an unset field for a venue-wide rule.
 */
export function promotionLocationsSummary(
  def: Pick<SwiftPosPromotionDefinition, 'locations'>,
): string {
  const raw = def.locations?.trim()
  if (!raw) return '—'
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length === 0) return '—'
  return parts.join(', ')
}

/** Deterministic `YYYY-MM-DD HH:mm` display for a stored ISO timestamp. */
export function formatPromotionTimestamp(value: string | null | undefined): string {
  if (!value) return '—'
  const text = value.trim()
  if (!text) return '—'
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(text)
  return match ? `${match[1]} ${match[2]}` : text
}

// ── Sync planner (create / update / unchanged / deactivate) ─────────────────

export interface PromotionSyncExistingRow {
  id: string
  section: SwiftPosPromotionSection
  externalId: string
  name: string
  kind: string | null
  active: boolean | null
  startsOn: string | null
  endsOn: string | null
  daysOfWeek: number | null
  startTime: string | null
  endTime: string | null
  locations: string | null
  priceLevels: string | null
  familyId: string | null
  detail: unknown
  raw: unknown
  deletedAt: Date | string | null
}

export interface PromotionSyncUpdate {
  id: string
  /** True when the existing row was soft-deleted and is being revived in place. */
  revive: boolean
  definition: SwiftPosPromotionDefinition
}

export interface PromotionSyncPlan {
  create: SwiftPosPromotionDefinition[]
  update: PromotionSyncUpdate[]
  unchangedIds: string[]
  deactivateIds: string[]
  counts: { create: number; update: number; unchanged: number; deactivate: number }
}

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson)
  if (isRecord(value)) {
    const out: RawRecord = {}
    for (const key of Object.keys(value).sort()) {
      const entry = value[key]
      if (entry === undefined) continue
      out[key] = canonicalJson(entry)
    }
    return out
  }
  return value
}

/** Order-insensitive canonical JSON for snapshot comparison. */
export function stablePromotionJson(value: unknown): string {
  return JSON.stringify(canonicalJson(value)) ?? 'null'
}

export interface PromotionSnapshotFields {
  name: string
  kind: string | null
  active: boolean | null
  startsOn: string | null
  endsOn: string | null
  daysOfWeek: number | null
  startTime: string | null
  endTime: string | null
  locations: string | null
  priceLevels: string | null
  familyId: string | null
  detail: unknown
  raw: unknown
}

export function promotionSnapshot(def: PromotionSnapshotFields): string {
  return stablePromotionJson({
    name: def.name,
    kind: def.kind,
    active: def.active,
    startsOn: def.startsOn,
    endsOn: def.endsOn,
    daysOfWeek: def.daysOfWeek,
    startTime: def.startTime,
    endTime: def.endTime,
    locations: def.locations,
    priceLevels: def.priceLevels,
    familyId: def.familyId,
    detail: def.detail,
    raw: def.raw,
  })
}

function definitionKey(section: SwiftPosPromotionSection, externalId: string): string {
  return `${section}:${externalId}`
}

/**
 * Diff existing venue rows (including soft-deleted ones, since the unique key
 * spans them) against a parsed payload.
 * - new id → create
 * - existing soft-deleted row → update with `revive: true` (in place)
 * - changed snapshot → update
 * - identical live row → unchanged (still counted as seen)
 * - live row missing from a COMPLETE, clean payload → deactivate (soft delete)
 *
 * A truncated/partial payload (`complete: false`) or one with skipped
 * malformed rows never deactivates anything — we cannot prove a definition is
 * gone. Duplicate ids inside one payload keep the first occurrence.
 */
export function planPromotionSync(
  existing: readonly PromotionSyncExistingRow[],
  incoming: Pick<ParsedSwiftPosPromotions, 'sections' | 'complete' | 'malformedRows'>,
): PromotionSyncPlan {
  const byKey = new Map<string, PromotionSyncExistingRow>()
  for (const row of existing) {
    byKey.set(definitionKey(row.section, row.externalId), row)
  }

  const create: SwiftPosPromotionDefinition[] = []
  const update: PromotionSyncUpdate[] = []
  const unchangedIds: string[] = []
  const seenKeys = new Set<string>()

  for (const section of SWIFTPOS_PROMOTION_SECTIONS) {
    for (const def of incoming.sections[section] ?? []) {
      const key = definitionKey(def.section, def.externalId)
      if (seenKeys.has(key)) continue
      seenKeys.add(key)
      const row = byKey.get(key)
      if (!row) {
        create.push(def)
        continue
      }
      const revive = row.deletedAt !== null && row.deletedAt !== undefined
      if (revive || promotionSnapshot(row) !== promotionSnapshot(def)) {
        update.push({ id: row.id, revive, definition: def })
      } else {
        unchangedIds.push(row.id)
      }
    }
  }

  const canDeactivate = incoming.complete && incoming.malformedRows === 0
  const deactivateIds = canDeactivate
    ? existing
        .filter(
          (row) =>
            (row.deletedAt === null || row.deletedAt === undefined) &&
            !seenKeys.has(definitionKey(row.section, row.externalId)),
        )
        .map((row) => row.id)
    : []

  return {
    create,
    update,
    unchangedIds,
    deactivateIds,
    counts: {
      create: create.length,
      update: update.length,
      unchanged: unchangedIds.length,
      deactivate: deactivateIds.length,
    },
  }
}
