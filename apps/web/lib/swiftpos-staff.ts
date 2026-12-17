// Pure matching rules for the SwiftPOS staff sync (SwiftDOSnet `GET /api/lookups`).
// A clerk is a SwiftPOS staff member (`ClerkTable.Clerk_Number` → Clerk_Name). A clerk
// is LINKED when a venue staff row carries that `swiftPosId`; otherwise a suggestion
// follows the EMAIL → EMPLOYEE NUMBER → EXACT NAME ladder in `buildClerkRows`.
// `diffClerks` and `planBulkLinkPairs` back the scheduled run + bulk link.
// No DB or network here.

export interface SwiftPosClerk {
  clerkId: string
  name: string
  /** Only set when the vendor lookup actually supplies a valid address. */
  email?: string | null
  /** Only set when the vendor lookup actually supplies an employee number. */
  employeeNumber?: string | null
  /**
   * SwiftPOS security group (ClerkTable.Clerk_Group → ClerkGroupTable, #444).
   * Additive: old SwiftDOSnet builds without group fields leave these absent
   * and the clerk reads as UNGROUPED.
   */
  groupId?: string | null
  groupName?: string | null
}

export interface SwiftPosStaffRef {
  id: string
  firstName: string
  lastName: string
  swiftPosId: string | null
  /** Optional so callers that only have a name still build rows. */
  email?: string | null
  employeeNumber?: string | null
  /** Missing means active (older callers/tests). */
  isActive?: boolean
}

export interface VenueStaffRow extends SwiftPosStaffRef {
  /** Home venue of the staff member (used to tell local from shared staff). */
  venueId?: string | null
  isActive: boolean
  pin: string | null
  /**
   * Encrypted copy for the ADMIN-only reveal. Optional — the sync helpers use
   * it only as a fast PIN-clash comparison path.
   */
  pinEncrypted?: string | null
}

export type ClerkLinkStatus = 'LINKED' | 'SUGGESTED' | 'NEW' | 'IGNORED'

export type SuggestConfidence = 'HIGH' | 'MEDIUM'

export interface ClerkLinkRow extends SwiftPosClerk {
  status: ClerkLinkStatus
  staffId: string | null
  staffName: string | null
  suggestedStaffId: string | null
  suggestedStaffName: string | null
  suggestConfidence: SuggestConfidence | null
  suggestReason: string | null
  /** `AMBIGUOUS — n STAFF MATCH` when a signal matched more than one person. */
  suggestNote: string | null
}

function pick(o: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k]
  return undefined
}

function str(v: unknown): string {
  return typeof v === 'string' || typeof v === 'number' ? String(v).trim() : ''
}

/** A valid-looking email, or undefined so a malformed value is never suggested on. */
function clerkEmail(v: unknown): string | undefined {
  const value = str(v)
  if (!value || /\s/.test(value)) return undefined
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : undefined
}

function optionalText(v: unknown): string | undefined {
  const value = str(v)
  return value || undefined
}

/**
 * Clerks from `GET /api/lookups`, tolerant of camelCase/PascalCase and wrapper
 * shape. `email` / `employeeNumber` are additive: they are included only when
 * the vendor actually supplies a usable value, so a number-only clerk list
 * behaves exactly as before.
 */
export function parseClerks(raw: unknown): SwiftPosClerk[] {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const rows = pick(o, 'clerks', 'Clerks')
  if (!Array.isArray(rows)) return []
  const seen = new Set<string>()
  const out: SwiftPosClerk[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const r = row as Record<string, unknown>
    const clerkId = str(pick(r, 'value', 'Value'))
    if (!clerkId || seen.has(clerkId)) continue
    seen.add(clerkId)
    const email = clerkEmail(pick(r, 'email', 'Email', 'emailAddress', 'EmailAddress'))
    const employeeNumber = optionalText(
      pick(
        r,
        'employeeNumber',
        'EmployeeNumber',
        'employeeNo',
        'EmployeeNo',
        'employee_number',
        'Employee_Number',
        'employeeId',
        'EmployeeId',
      ),
    )
    // Additive (#444): old SwiftDOSnet builds omit these → clerk is UNGROUPED.
    // Reads the flat Smartcile/SwiftDOSnet#80 fields and tolerates a nested
    // group object (`group` / `clerkGroup`: `{ value|id, text|name }`).
    const nestedGroupRaw = pick(r, 'group', 'Group', 'clerkGroup', 'ClerkGroup')
    const nestedGroup =
      nestedGroupRaw && typeof nestedGroupRaw === 'object' && !Array.isArray(nestedGroupRaw)
        ? (nestedGroupRaw as Record<string, unknown>)
        : null
    const groupId =
      optionalText(
        pick(r, 'groupId', 'GroupId', 'group_id', 'Group_ID', 'clerkGroupId', 'ClerkGroupId'),
      ) ??
      (nestedGroup
        ? optionalText(
            pick(
              nestedGroup,
              'value',
              'Value',
              'id',
              'Id',
              'groupId',
              'GroupId',
              'group_id',
              'Group_ID',
            ),
          )
        : undefined)
    const groupName =
      optionalText(
        pick(
          r,
          'groupName',
          'GroupName',
          'group_name',
          'Group_Name',
          'clerkGroupName',
          'ClerkGroupName',
        ),
      ) ??
      (nestedGroup
        ? optionalText(
            pick(
              nestedGroup,
              'text',
              'Text',
              'name',
              'Name',
              'groupName',
              'GroupName',
            ),
          )
        : undefined)
    out.push({
      clerkId,
      name: str(pick(r, 'text', 'Text')),
      ...(email ? { email } : {}),
      ...(employeeNumber ? { employeeNumber } : {}),
      ...(groupId ? { groupId } : {}),
      ...(groupName ? { groupName } : {}),
    })
  }
  return out
}

export function normaliseName(name: string): string {
  return name
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tokens(name: string): string[] {
  return normaliseName(name).split(' ').filter(Boolean).sort()
}

function sameName(a: string, b: string): boolean {
  const at = tokens(a)
  const bt = tokens(b)
  return at.length > 0 && at.length === bt.length && at.every((t, i) => t === bt[i])
}

function fullName(s: SwiftPosStaffRef): string {
  return `${s.firstName} ${s.lastName}`.trim()
}

/** Trim + uppercase key for comparing SwiftPOS clerk numbers. */
export function codeKey(code: string): string {
  return code.trim().toUpperCase()
}

/** Uppercased key set of ignored clerk ids, for case-insensitive membership checks. */
export function ignoredClerkKeySet(ids: Iterable<string> | null | undefined): Set<string> {
  const keys = new Set<string>()
  for (const id of ids ?? []) {
    const key = codeKey(String(id ?? ''))
    if (key) keys.add(key)
  }
  return keys
}

export function isIgnoredClerkId(clerkId: string, ignoredKeys: ReadonlySet<string>): boolean {
  const key = codeKey(clerkId)
  return key !== '' && ignoredKeys.has(key)
}

// ── Clerk security groups + location mapping (#444) ─────────────────────

/** Location id -> clerk security group keys (one or more groups per location, #484). */
export type SwiftPosClerkGroupMap = Record<string, string[]>

/**
 * The group key used for filtering/mapping: `groupId` when present, else
 * `groupName`, upper-cased. Null = UNGROUPED (old vendor build / no group).
 */
export function clerkGroupKey(clerk: Pick<SwiftPosClerk, 'groupId' | 'groupName'>): string | null {
  const id = typeof clerk.groupId === 'string' ? clerk.groupId.trim() : ''
  if (id) return id.toUpperCase()
  const name = typeof clerk.groupName === 'string' ? clerk.groupName.trim() : ''
  return name ? name.toUpperCase() : null
}

/** Display label for a clerk's security group (`GROUP <id>` when only an id exists). */
export function clerkGroupLabel(clerk: Pick<SwiftPosClerk, 'groupId' | 'groupName'>): string {
  const name = typeof clerk.groupName === 'string' ? clerk.groupName.trim() : ''
  if (name) return name
  const id = typeof clerk.groupId === 'string' ? clerk.groupId.trim() : ''
  return id ? `GROUP ${id}` : 'UNGROUPED'
}

/**
 * Normalise a stored location -> groups map (`{ locationId: groupKey[] }`).
 * A legacy single string/number value upgrades to a one-item array; arrays are
 * trimmed, blanks dropped, deduped and canonically sorted (stable dirty-check);
 * locations with no groups left are dropped.
 */
export function normaliseClerkGroupMap(raw: unknown): SwiftPosClerkGroupMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const source = raw as Record<string, unknown>
  const out: SwiftPosClerkGroupMap = {}
  for (const key of Object.keys(source).sort()) {
    const locationId = String(key ?? '').trim()
    if (!locationId) continue
    const value = source[key]
    const entries: unknown[] = Array.isArray(value) ? value : [value]
    const groups = [
      ...new Set(
        entries
          .map((entry) =>
            typeof entry === 'string' || typeof entry === 'number' ? String(entry).trim() : '',
          )
          .filter(Boolean),
      ),
    ].sort()
    if (groups.length > 0) out[locationId] = groups
  }
  return out
}

export interface ClerkGroupSummary {
  /** Group key for filtering; null = UNGROUPED. */
  key: string | null
  label: string
  count: number
}

/** Distinct security groups with counts (UNGROUPED last) — filter + mapping picker. */
export function summariseClerkGroups(
  clerks: readonly Pick<SwiftPosClerk, 'groupId' | 'groupName'>[],
): ClerkGroupSummary[] {
  const byKey = new Map<string, { label: string; count: number }>()
  let ungrouped = 0
  for (const clerk of clerks) {
    const key = clerkGroupKey(clerk)
    if (!key) {
      ungrouped += 1
      continue
    }
    const existing = byKey.get(key)
    if (existing) existing.count += 1
    else byKey.set(key, { label: clerkGroupLabel(clerk), count: 1 })
  }
  const groups: ClerkGroupSummary[] = [...byKey.entries()]
    .map(([key, value]) => ({ key, label: value.label, count: value.count }))
    .sort((a, b) => a.label.localeCompare(b.label))
  if (ungrouped > 0) groups.push({ key: null, label: 'UNGROUPED', count: ungrouped })
  return groups
}

/** Filter by group key (blank / ALL = everything; UNGROUPED = no group). */
export function filterClerksByGroup<T extends Pick<SwiftPosClerk, 'groupId' | 'groupName'>>(
  clerks: readonly T[],
  groupKey: string | null | undefined,
): T[] {
  const wanted = String(groupKey ?? '').trim().toUpperCase()
  if (!wanted || wanted === 'ALL') return [...clerks]
  if (wanted === 'UNGROUPED') return clerks.filter((clerk) => clerkGroupKey(clerk) === null)
  return clerks.filter((clerk) => clerkGroupKey(clerk) === wanted)
}

/**
 * Location selection -> clerk group filtering (#444/#484, consumed by the
 * shared dashboard location filter in #443). No locations selected, or any
 * selected location unmapped, shows every group. When mapped, only clerks
 * whose group matches ANY mapped group of a selected location are kept;
 * ungrouped clerks have no group to match and therefore show only with no
 * filter.
 */
export function filterClerksForLocations<T extends Pick<SwiftPosClerk, 'groupId' | 'groupName'>>(
  clerks: readonly T[],
  map: unknown,
  locationIds: readonly string[],
): T[] {
  const locations = locationIds.map((id) => String(id ?? '').trim()).filter(Boolean)
  if (locations.length === 0) return [...clerks]
  const normalised = normaliseClerkGroupMap(map)
  const wanted = new Set<string>()
  for (const location of locations) {
    const groups = normalised[location]
    if (!groups || groups.length === 0) return [...clerks]
    for (const group of groups) wanted.add(group.toUpperCase())
  }
  return clerks.filter((clerk) => {
    const key = clerkGroupKey(clerk)
    return key !== null && wanted.has(key)
  })
}

export interface ClerkGroupOption {
  key: string
  name: string
}

/** Distinct named groups from a clerk list (key = group key, name = group label). */
export function buildClerkGroupOptions(
  clerks: readonly Pick<SwiftPosClerk, 'groupId' | 'groupName'>[],
): ClerkGroupOption[] {
  return summariseClerkGroups(clerks)
    .filter(
      (group): group is ClerkGroupSummary & { key: string } =>
        group.key !== null && group.key !== '',
    )
    .map((group) => ({ key: group.key, name: group.label }))
}

function groupTokens(value: string): string[] {
  return normaliseName(value)
    .split(' ')
    .filter(Boolean)
}

export interface ClerkGroupSuggestion {
  locationId: string
  locationName: string
  groupKey: string
  groupName: string
  confidence: 'EXACT' | 'NAME'
}

/**
 * Suggest a clerk group for a SwiftPOS location from the names: an exact
 * normalised match beats a group whose tokens all appear in the location name
 * (location `Akarana Eatery` <-> group `EATERY`). Ambiguity returns null.
 */
export function suggestClerkGroupForLocation(
  location: { id: string; name: string },
  groups: readonly ClerkGroupOption[],
): ClerkGroupSuggestion | null {
  const locKey = normaliseName(location.name)
  if (!locKey) return null
  const locTokens = new Set(groupTokens(location.name))
  const scored: { group: ClerkGroupOption; confidence: 'EXACT' | 'NAME' }[] = []
  for (const group of groups) {
    const groupKeyName = normaliseName(group.name)
    if (!groupKeyName) continue
    if (groupKeyName === locKey) {
      scored.push({ group, confidence: 'EXACT' })
      continue
    }
    const tokens = groupTokens(group.name)
    if (tokens.length > 0 && tokens.every((token) => locTokens.has(token))) {
      scored.push({ group, confidence: 'NAME' })
    }
  }
  if (scored.length === 0) return null
  const exact = scored.filter((entry) => entry.confidence === 'EXACT')
  const best = exact.length > 0 ? exact : scored
  if (best.length !== 1) return null
  return {
    locationId: location.id,
    locationName: location.name,
    groupKey: best[0].group.key,
    groupName: best[0].group.name,
    confidence: best[0].confidence,
  }
}

/** Suggestions for locations that have no saved mapping yet. */
export function findClerkGroupMapSuggestions(
  locations: readonly { id: string; name: string }[],
  groups: readonly ClerkGroupOption[],
  currentMap?: unknown,
): ClerkGroupSuggestion[] {
  const map = normaliseClerkGroupMap(currentMap)
  const out: ClerkGroupSuggestion[] = []
  for (const location of locations) {
    if (map[location.id]?.length) continue
    const suggestion = suggestClerkGroupForLocation(location, groups)
    if (suggestion) out.push(suggestion)
  }
  return out
}

/** "Jane Doe" → JANE / DOE; "DOE, Jane" → JANE / DOE; one token → JANE / ''. */
export function splitClerkName(name: string): { firstName: string; lastName: string } {
  const comma = name.indexOf(',')
  if (comma > 0) {
    const last = normaliseName(name.slice(0, comma))
    const first = normaliseName(name.slice(comma + 1))
    return { firstName: first, lastName: last }
  }
  const clean = normaliseName(name)
  if (!clean) return { firstName: '', lastName: '' }
  const parts = clean.split(' ')
  if (parts.length === 1) return { firstName: parts[0], lastName: '' }
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts[parts.length - 1] }
}

/** Pin policy for a newly created clerk: the SwiftPOS clerk number, 1–4 digits. */
export function validClerkPin(value: string): boolean {
  return /^\d{1,4}$/.test(value.trim())
}

/**
 * The staff row already holding this clerk code (case-insensitive), excluding
 * `staffId` itself so re-saving the same link is not a conflict. `CREATE` passes
 * no `staffId`; `LINK` passes the target so a link to itself stays a no-op.
 */
export function clerkCodeConflict(
  staff: VenueStaffRow[],
  clerkId: string,
  staffId?: string | null,
): VenueStaffRow | null {
  const key = codeKey(clerkId)
  return (
    staff.find((s) => s.id !== staffId && !!s.swiftPosId && codeKey(s.swiftPosId) === key) ?? null
  )
}

/** Uppercase a possibly-malformed name part; non-strings are ignored. */
function namePart(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : ''
}

/** CREATE name: an explicit first/last name wins, otherwise split the clerk name. */
export function resolveCreatedName(
  input: { firstName?: unknown; lastName?: unknown },
  clerkName: unknown,
): { firstName: string; lastName: string } {
  const split = splitClerkName(typeof clerkName === 'string' ? clerkName : '')
  const firstName = namePart(input.firstName) || split.firstName
  const lastName = namePart(input.lastName) || split.lastName
  return { firstName, lastName }
}

/** CREATE pin: an explicit pin wins, otherwise the clerk number is the pin. */
export function resolveClerkPin(pin: string | undefined, clerkId: string): string {
  return String(pin ?? '').trim() || clerkId.trim()
}

/**
 * The first active staff member whose stored PIN hash matches. The comparator is
 * injected so bcrypt stays in the server route and this lib stays client-safe.
 */
export async function findPinClash(
  staff: VenueStaffRow[],
  pin: string,
  compare: (plain: string, hash: string, row: VenueStaffRow) => Promise<boolean>,
): Promise<VenueStaffRow | null> {
  for (const row of staff) {
    if (!row.isActive || !row.pin) continue
    if (await compare(pin, row.pin, row)) return row
  }
  return null
}

function emailKey(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function employeeKey(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : ''
}

interface Suggestion {
  staff: SwiftPosStaffRef
  confidence: SuggestConfidence
  reason: string
}

interface LadderResult {
  suggestion: Suggestion | null
  note: string | null
}

/**
 * Run the suggestion ladder for one clerk against the eligible (unlinked,
 * active, not already suggested) staff pool:
 *   EMAIL (HIGH) → EMPLOYEE NUMBER (HIGH) → EXACT NAME (MEDIUM).
 * A signal that matches more than one person is never guessed past: it reports
 * `AMBIGUOUS — n STAFF MATCH`. A signal with no match falls through to the next.
 */
function suggestForClerk(clerk: SwiftPosClerk, pool: SwiftPosStaffRef[]): LadderResult {
  const signals: { confidence: SuggestConfidence; reason: string; matches: SwiftPosStaffRef[] }[] = []

  if (clerk.email) {
    const key = emailKey(clerk.email)
    signals.push({
      confidence: 'HIGH',
      reason: 'EMAIL MATCH',
      matches: pool.filter((s) => emailKey(s.email) === key),
    })
  }
  if (clerk.employeeNumber) {
    const key = employeeKey(clerk.employeeNumber)
    signals.push({
      confidence: 'HIGH',
      reason: 'EMPLOYEE NUMBER MATCH',
      matches: pool.filter((s) => employeeKey(s.employeeNumber) === key),
    })
  }
  if (clerk.name) {
    signals.push({
      confidence: 'MEDIUM',
      reason: 'EXACT NAME MATCH',
      matches: pool.filter((s) => sameName(fullName(s), clerk.name)),
    })
  }

  for (const signal of signals) {
    if (signal.matches.length === 1) {
      return {
        suggestion: { staff: signal.matches[0], confidence: signal.confidence, reason: signal.reason },
        note: null,
      }
    }
    if (signal.matches.length > 1) {
      return { suggestion: null, note: `AMBIGUOUS — ${signal.matches.length} STAFF MATCH` }
    }
  }
  return { suggestion: null, note: null }
}

export interface BuildClerkRowsOptions {
  /** Clerk ids to mark IGNORED (#444) — removed before the suggestion ladder. */
  ignoredClerkIds?: Iterable<string>
}

/**
 * Match each clerk to the venue staff list. An exact `swiftPosId` is
 * authoritative. Ignored clerks are marked `IGNORED` before the suggestion
 * ladder so they can never claim a staff suggestion. Otherwise the EMAIL →
 * EMPLOYEE NUMBER → EXACT NAME ladder suggests one active, unlinked staff
 * member. Ambiguity is reported, never guessed, and one staff member can be
 * suggested to only one clerk (first clerk wins) so a bulk link can never
 * preselect duplicates.
 */
export function buildClerkRows(
  clerks: SwiftPosClerk[],
  staff: SwiftPosStaffRef[],
  options: BuildClerkRowsOptions = {},
): ClerkLinkRow[] {
  const byCode = new Map<string, SwiftPosStaffRef>()
  for (const s of staff) {
    if (s.swiftPosId) byCode.set(codeKey(s.swiftPosId), s)
  }
  const eligible = staff.filter((s) => !s.swiftPosId && s.isActive !== false)
  const claimed = new Set<string>()
  const ignoredKeys = ignoredClerkKeySet(options.ignoredClerkIds)

  return clerks.map((clerk) => {
    const linked = byCode.get(codeKey(clerk.clerkId))
    if (linked) {
      return {
        ...clerk,
        status: 'LINKED',
        staffId: linked.id,
        staffName: fullName(linked),
        suggestedStaffId: null,
        suggestedStaffName: null,
        suggestConfidence: null,
        suggestReason: null,
        suggestNote: null,
      }
    }

    if (isIgnoredClerkId(clerk.clerkId, ignoredKeys)) {
      return {
        ...clerk,
        status: 'IGNORED',
        staffId: null,
        staffName: null,
        suggestedStaffId: null,
        suggestedStaffName: null,
        suggestConfidence: null,
        suggestReason: null,
        suggestNote: null,
      }
    }

    const pool = eligible.filter((s) => !claimed.has(s.id))
    const { suggestion, note } = suggestForClerk(clerk, pool)
    if (suggestion) claimed.add(suggestion.staff.id)

    return {
      ...clerk,
      status: suggestion ? 'SUGGESTED' : 'NEW',
      staffId: null,
      staffName: null,
      suggestedStaffId: suggestion?.staff.id ?? null,
      suggestedStaffName: suggestion ? fullName(suggestion.staff) : null,
      suggestConfidence: suggestion?.confidence ?? null,
      suggestReason: suggestion?.reason ?? null,
      suggestNote: note,
    }
  })
}

// ── Run diff (scheduled refresh) ────────────────────────────────────────

export interface ClerkDiffAdded {
  clerkId: string
  name: string
}

export interface ClerkDiffRenamed {
  clerkId: string
  name: string
  previousName: string
}

export interface ClerkDiffMissing {
  clerkId: string
  name: string
}

export interface ClerkDiff {
  /** True when no previous OK run exists — this run only saves the baseline. */
  baseline: boolean
  added: ClerkDiffAdded[]
  renamed: ClerkDiffRenamed[]
  missing: ClerkDiffMissing[]
}

/**
 * Compare a fresh clerk list with the previous OK run's snapshot. The first
 * run has no baseline, so it reports nothing rather than flooding the UI with
 * every clerk as NEW. Names are compared through `normaliseName`, so
 * case/spacing churn alone is not a rename.
 */
export function diffClerks(
  previous: readonly SwiftPosClerk[] | null | undefined,
  current: readonly SwiftPosClerk[],
  options: { ignoredClerkIds?: Iterable<string> } = {},
): ClerkDiff {
  if (!previous) return { baseline: true, added: [], renamed: [], missing: [] }

  const ignoredKeys = ignoredClerkKeySet(options.ignoredClerkIds)
  const previousById = new Map(
    previous.map((c): [string, SwiftPosClerk] => [codeKey(c.clerkId), c]),
  )
  const currentById = new Map(
    current.map((c): [string, SwiftPosClerk] => [codeKey(c.clerkId), c]),
  )

  const added: ClerkDiffAdded[] = []
  const renamed: ClerkDiffRenamed[] = []
  for (const clerk of current) {
    if (isIgnoredClerkId(clerk.clerkId, ignoredKeys)) continue
    const before = previousById.get(codeKey(clerk.clerkId))
    if (!before) {
      added.push({ clerkId: clerk.clerkId, name: clerk.name })
      continue
    }
    if (normaliseName(before.name) !== normaliseName(clerk.name)) {
      renamed.push({ clerkId: clerk.clerkId, name: clerk.name, previousName: before.name })
    }
  }

  const missing: ClerkDiffMissing[] = []
  for (const clerk of previous) {
    if (isIgnoredClerkId(clerk.clerkId, ignoredKeys)) continue
    if (!currentById.has(codeKey(clerk.clerkId))) {
      missing.push({ clerkId: clerk.clerkId, name: clerk.name })
    }
  }

  return { baseline: false, added, renamed, missing }
}

// ── Bulk link planner + PIN forecast ────────────────────────────────────

/** The bulk-link cap — keeps the per-venue bcrypt PIN checks bounded. */
export const BULK_LINK_MAX = 20

export interface BulkLinkPair {
  clerkId: string
  clerkName: string
  staffId: string
  staffName: string
  confidence: SuggestConfidence | null
  reason: string | null
}

export interface BulkLinkSkip {
  clerkId: string
  clerkName: string
  reason: string
}

export interface BulkLinkPlan {
  pairs: BulkLinkPair[]
  skipped: BulkLinkSkip[]
  /** True when a suggested pair was left out because the cap was reached. */
  capped: boolean
}

/**
 * Resolvable SUGGESTED pairs for a bulk link, in clerk order. Only rows that
 * already carry a one-to-one suggestion are planned; everything else records a
 * plain-English skip reason. The planner is capped and deduped by both clerk
 * and staff id so one person can never be linked twice in a batch.
 */
export function planBulkLinkPairs(
  rows: readonly ClerkLinkRow[],
  max: number = BULK_LINK_MAX,
): BulkLinkPlan {
  const cap = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : BULK_LINK_MAX
  const pairs: BulkLinkPair[] = []
  const skipped: BulkLinkSkip[] = []
  const seenClerks = new Set<string>()
  const seenStaff = new Set<string>()
  let capped = false

  for (const row of rows) {
    const clerkId = row.clerkId.trim()
    const clerkName = row.name
    if (!clerkId) {
      skipped.push({ clerkId: row.clerkId, clerkName, reason: 'MISSING CLERK ID' })
      continue
    }
    if (seenClerks.has(codeKey(clerkId))) {
      skipped.push({ clerkId, clerkName, reason: 'DUPLICATE CLERK' })
      continue
    }
    seenClerks.add(codeKey(clerkId))

    if (row.status === 'LINKED') {
      skipped.push({ clerkId, clerkName, reason: 'ALREADY LINKED' })
      continue
    }
    if (row.status === 'IGNORED') {
      skipped.push({ clerkId, clerkName, reason: 'IGNORED' })
      continue
    }
    if (row.status !== 'SUGGESTED' || !row.suggestedStaffId) {
      skipped.push({ clerkId, clerkName, reason: row.suggestNote || 'NO SUGGESTION' })
      continue
    }
    if (seenStaff.has(row.suggestedStaffId)) {
      skipped.push({ clerkId, clerkName, reason: 'STAFF ALREADY SUGGESTED' })
      continue
    }
    if (pairs.length >= cap) {
      capped = true
      skipped.push({ clerkId, clerkName, reason: `MAX ${cap} PER BATCH` })
      continue
    }

    seenStaff.add(row.suggestedStaffId)
    pairs.push({
      clerkId,
      clerkName,
      staffId: row.suggestedStaffId,
      staffName: row.suggestedStaffName ?? '',
      confidence: row.suggestConfidence ?? null,
      reason: row.suggestReason ?? null,
    })
  }

  return { pairs, skipped, capped }
}

export type LinkPinForecast =
  | 'PIN SET FROM CLERK ID'
  | 'EXISTING PIN KEPT'
  | 'NO PIN — CLERK NUMBER IS NOT 1–4 DIGITS'

/**
 * The confirmation-modal forecast for one LINK. This mirrors the server rule:
 * an existing PIN is never overwritten; otherwise the clerk number becomes the
 * PIN only when it is 1–4 digits (a clash can only be known server-side, so
 * the row may still link without a PIN and report it).
 */
export function forecastLinkPin(hasPin: boolean, clerkId: string): LinkPinForecast {
  if (hasPin) return 'EXISTING PIN KEPT'
  return validClerkPin(clerkId)
    ? 'PIN SET FROM CLERK ID'
    : 'NO PIN — CLERK NUMBER IS NOT 1–4 DIGITS'
}
