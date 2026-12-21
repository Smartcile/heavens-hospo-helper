// Pure parser + dropdown option helpers for the SwiftPOS member type/status
// lookups (#550, paired Smartcile/SwiftDOSnet#90).
//
// SwiftDOSnet `GET /api/members/types` returns:
//   { "types": [{ "value": "4", "text": "Gift Cards", "groupDescription": null }],
//     "statuses": [{ "value": "1", "text": "Active" }] }
// Codes are strings like `/api/lookups` values; both keys are always present
// (`statuses` is `[]` while MemberStatusTable is empty). The parser tolerates
// camelCase/PascalCase keys and a nested wrapper, drops malformed/empty rows,
// dedupes and sorts numerically. Nothing here invents status labels or writes
// to SwiftPOS.
//
// Prisma-free and client-safe.

/** Longest dropdown label kept from the vendor master (descriptions can be long). */
export const SWIFTPOS_MEMBER_LOOKUP_LABEL_MAX = 120

/** Suffix appended to the saved code when it is not in the live SwiftPOS list. */
export const SWIFTPOS_MEMBER_LOOKUP_SAVED_SUFFIX = 'SAVED (NOT IN SWIFTPOS LIST)'

export type SwiftPosMemberLookupState =
  | 'OK'
  | 'NOT_CONNECTED'
  | 'AUTH_FAILED'
  | 'NOT_AVAILABLE'
  | 'UNAVAILABLE'
  | 'ERROR'

export interface SwiftPosMemberType {
  value: string
  text: string
  groupDescription: string | null
}

export interface SwiftPosMemberStatus {
  value: string
  text: string
}

export interface SwiftPosMemberLookups {
  types: SwiftPosMemberType[]
  statuses: SwiftPosMemberStatus[]
}

export interface MemberLookupOption {
  value: string
  label: string
}

function flatKey(key: string): string {
  return key.trim().toLowerCase().replace(/[^a-z0-9]/g, '')
}

function recordMap(entry: unknown): Map<string, unknown> | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
  const map = new Map<string, unknown>()
  for (const [key, value] of Object.entries(entry as Record<string, unknown>)) {
    const flat = flatKey(key)
    if (!map.has(flat)) map.set(flat, value)
  }
  return map
}

/**
 * Canonical code: non-negative integer as a plain string (`"4"`, `4`, `" 04 "`
 * → `"4"`). Blank, signed, decimal and non-numeric values are dropped — the
 * mapping columns are integers, so there is nothing useful to offer.
 */
function canonicalCode(raw: unknown): string | null {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) return null
    return String(raw)
  }
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!/^\d+$/.test(text)) return null
  const parsed = Number(text)
  if (!Number.isSafeInteger(parsed) || parsed < 0) return null
  return String(parsed)
}

function normaliseLabel(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/\s+/g, ' ').trim().slice(0, SWIFTPOS_MEMBER_LOOKUP_LABEL_MAX).trim()
}

function optionalLabel(raw: unknown): string | null {
  const text = normaliseLabel(raw)
  return text || null
}

function byCode(a: string, b: string): number {
  return Number(a) - Number(b)
}

function parseTypes(raw: unknown): SwiftPosMemberType[] {
  if (!Array.isArray(raw)) return []
  const byValue = new Map<string, SwiftPosMemberType>()
  for (const entry of raw) {
    const map = recordMap(entry)
    if (!map) continue
    const value = canonicalCode(map.get('value') ?? map.get('code'))
    if (!value) continue
    const text = normaliseLabel(map.get('text') ?? map.get('description') ?? map.get('label'))
    const groupDescription = optionalLabel(map.get('groupdescription') ?? map.get('group'))
    const existing = byValue.get(value)
    if (!existing) {
      byValue.set(value, { value, text, groupDescription })
      continue
    }
    // Dedupe: a real label/group beats a blank duplicate.
    if (!existing.text && text) existing.text = text
    if (!existing.groupDescription && groupDescription) existing.groupDescription = groupDescription
  }
  return [...byValue.values()].sort((a, b) => byCode(a.value, b.value))
}

function parseStatuses(raw: unknown): SwiftPosMemberStatus[] {
  if (!Array.isArray(raw)) return []
  const byValue = new Map<string, SwiftPosMemberStatus>()
  for (const entry of raw) {
    const map = recordMap(entry)
    if (!map) continue
    const value = canonicalCode(map.get('value') ?? map.get('code'))
    if (!value) continue
    const text = normaliseLabel(
      map.get('text') ?? map.get('description') ?? map.get('label') ?? map.get('message'),
    )
    const existing = byValue.get(value)
    if (!existing) {
      byValue.set(value, { value, text })
      continue
    }
    if (!existing.text && text) existing.text = text
  }
  return [...byValue.values()].sort((a, b) => byCode(a.value, b.value))
}

/**
 * Parse the body of `GET /api/members/types` (the raw vendor envelope or the
 * HHH route body, which carries the same top-level `types`/`statuses` keys).
 * Tolerant of camelCase/PascalCase keys and a nested `lookups`/`data`/`result`
 * wrapper; malformed rows are dropped, codes deduped and sorted numerically.
 */
export function parseSwiftPosMemberLookups(raw: unknown): SwiftPosMemberLookups {
  const outer = recordMap(raw)
  if (!outer) return { types: [], statuses: [] }
  let map = outer
  if (!map.has('types') && !map.has('statuses')) {
    const nested = recordMap(outer.get('lookups') ?? outer.get('data') ?? outer.get('result'))
    if (nested) map = nested
  }
  return {
    types: parseTypes(map.get('types') ?? map.get('membertypes') ?? map.get('membertypeoptions')),
    statuses: parseStatuses(
      map.get('statuses') ?? map.get('memberstatuses') ?? map.get('memberstatusoptions'),
    ),
  }
}

function canonicalSavedCode(raw: string | number | null | undefined): string | null {
  if (raw === null || raw === undefined) return null
  return canonicalCode(raw)
}

function typeOptionLabel(type: SwiftPosMemberType): string {
  const description = type.text.trim()
  const base = description || `TYPE ${type.value}`
  const group = type.groupDescription?.trim() ?? ''
  const showGroup = group !== '' && group.toUpperCase() !== description.toUpperCase()
  return showGroup ? `${type.value} - ${base} (${group})` : `${type.value} - ${base}`
}

function statusOptionLabel(status: SwiftPosMemberStatus): string {
  const text = status.text.trim()
  return `${status.value} - ${text || `STATUS ${status.value}`}`
}

function appendSavedOption(
  options: MemberLookupOption[],
  savedCode: string | number | null | undefined,
): MemberLookupOption[] {
  const saved = canonicalSavedCode(savedCode)
  if (saved && !options.some((option) => option.value === saved)) {
    options.push({ value: saved, label: `${saved} - ${SWIFTPOS_MEMBER_LOOKUP_SAVED_SUFFIX}` })
  }
  return options
}

/**
 * Dropdown options for member types (`"4 - Gift Cards"`, with the group
 * description in parentheses when present and different; `"TYPE 4"` fallback
 * when unnamed), sorted numerically. Appends
 * `"<saved> - SAVED (NOT IN SWIFTPOS LIST)"` when the saved code is not in the
 * live list so an existing mapping always stays selectable and saveable.
 */
export function memberTypeOptions(
  types: readonly SwiftPosMemberType[],
  savedCode?: string | number | null,
): MemberLookupOption[] {
  const options = types
    .map((type) => ({ value: type.value, label: typeOptionLabel(type) }))
    .sort((a, b) => byCode(a.value, b.value))
  return appendSavedOption(options, savedCode)
}

/** Dropdown options for member statuses; same saved-not-in-list rule. */
export function memberStatusOptions(
  statuses: readonly SwiftPosMemberStatus[],
  savedCode?: string | number | null,
): MemberLookupOption[] {
  const options = statuses
    .map((status) => ({ value: status.value, label: statusOptionLabel(status) }))
    .sort((a, b) => byCode(a.value, b.value))
  return appendSavedOption(options, savedCode)
}

/**
 * Filter type options by code/label, case-insensitively. The currently
 * selected option is always kept so filtering never blanks a select or hides
 * the saved mapping.
 */
export function filterMemberTypeOptions(
  options: readonly MemberLookupOption[],
  query: string,
  selectedValue?: string | number | null,
): MemberLookupOption[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...options]
  const matched = options.filter((option) =>
    `${option.value} ${option.label}`.toLowerCase().includes(needle),
  )
  const selected = canonicalSavedCode(selectedValue)
  if (selected) {
    const selectedOption = options.find((option) => option.value === selected)
    if (selectedOption && !matched.includes(selectedOption)) matched.push(selectedOption)
  }
  return matched
}

/**
 * One clear fallback notice for the Settings panel when the lookup is not OK.
 * Never invents labels; the saved mapping keys stay editable as number inputs.
 */
export function memberLookupFallbackNotice(
  state: string | null | undefined,
  error?: string | null,
): string {
  switch (state) {
    case 'NOT_CONNECTED':
      return 'SWIFTPOS NOT CONNECTED — ENTER MAPPING CODES MANUALLY'
    case 'AUTH_FAILED':
      return 'SWIFTPOS AUTH FAILED — CHECK THE SWIFTPOS TOKEN — ENTER MAPPING CODES MANUALLY'
    case 'NOT_AVAILABLE':
      return 'SWIFTPOS MEMBER LOOKUPS NOT AVAILABLE — CHECK THE SWIFTDOSNET BUILD — ENTER MAPPING CODES MANUALLY'
    default: {
      const detail = typeof error === 'string' ? error.trim() : ''
      const suffix = detail ? ` — ${detail}` : ''
      return `SWIFT POS MEMBER LOOKUPS UNAVAILABLE${suffix} — ENTER MAPPING CODES MANUALLY`
    }
  }
}
