// Pure supplier master-group helpers (#663). Prisma-free and client-safe:
// shared by the admin group/table UI, supplier API, supplier-list PDF and the
// worker supplier cards. Weekday/money/freight text still comes from
// `lib/supplier-terms.ts`.

import type { ParseResult, SupplierTermsLike } from '@/lib/supplier-terms'

export const UNGROUPED_LABEL = 'UNGROUPED'

export interface SupplierGroupRef {
  id: string
  name: string
  departmentId?: string | null
  departmentName?: string | null
  sortOrder?: number | null
  isActive?: boolean | null
}

export interface SupplierGroupChip {
  id: string
  name: string
  isActive: boolean
  label: string
  sortOrder: number
}

export interface SupplierDirectoryRow extends SupplierTermsLike {
  id: string
  name: string
  isActive?: boolean | null
  contact?: string | null
  email?: string | null
  phone?: string | null
  repName?: string | null
  repRole?: string | null
  repEmail?: string | null
  repPhone?: string | null
  dropOffGuide?: { title?: string | null; status?: string | null } | null
  groups?: readonly SupplierGroupRef[] | null
}

export interface SupplierGroupSection<T extends SupplierDirectoryRow> {
  key: string
  groupId: string | null
  name: string
  label: string
  isActive: boolean
  suppliers: T[]
}

export interface SupplierDirectoryFilters {
  query?: string | null
  /** `ALL`, a group id, or `UNGROUPED`. */
  groupId?: string | null
}

/** Uppercased, trimmed, collapsed group name. Blank -> ''. */
export function normaliseSupplierGroupName(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.trim().replace(/\s+/g, ' ').toUpperCase()
}

/** Blank/null -> null (caller defaults); otherwise any whole integer. */
export function parseGroupSortOrder(value: unknown): ParseResult<number | null> {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return { ok: true, value: null }
    if (!/^[+-]?\d+$/.test(trimmed)) {
      return { ok: false, error: 'SORT ORDER MUST BE A WHOLE NUMBER' }
    }
    const n = Number(trimmed)
    if (!Number.isSafeInteger(n)) return { ok: false, error: 'SORT ORDER MUST BE A WHOLE NUMBER' }
    return { ok: true, value: n }
  }
  if (typeof value === 'number' && Number.isInteger(value) && Number.isSafeInteger(value)) {
    return { ok: true, value }
  }
  return { ok: false, error: 'SORT ORDER MUST BE A WHOLE NUMBER' }
}

/** A list of non-blank group ids, trimmed and deduped in first-seen order. */
export function parseGroupIds(value: unknown): ParseResult<string[]> {
  if (!Array.isArray(value)) {
    return { ok: false, error: 'MASTER GROUPS MUST BE A LIST OF GROUP IDS' }
  }
  const ids: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string' || !raw.trim()) {
      return { ok: false, error: 'MASTER GROUPS MUST BE A LIST OF GROUP IDS' }
    }
    const id = raw.trim()
    if (!ids.includes(id)) ids.push(id)
  }
  return { ok: true, value: ids }
}

function groupIsActive(group: SupplierGroupRef): boolean {
  return group.isActive !== false
}

export function sortSupplierGroups<T extends { name: string; sortOrder?: number | null }>(
  groups: readonly T[],
): T[] {
  return [...groups].sort(
    (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name),
  )
}

/** Every live group chip on a supplier, ordered by sortOrder then name. */
export function supplierGroupChips(
  row: Pick<SupplierDirectoryRow, 'groups'>,
): SupplierGroupChip[] {
  const seen = new Set<string>()
  const chips: SupplierGroupChip[] = []
  for (const group of sortSupplierGroups(row.groups ?? [])) {
    if (!group?.id || seen.has(group.id)) continue
    seen.add(group.id)
    const isActive = groupIsActive(group)
    chips.push({
      id: group.id,
      name: group.name,
      isActive,
      sortOrder: group.sortOrder ?? 0,
      label: isActive ? group.name : `${group.name} [INACTIVE]`,
    })
  }
  return chips
}

function sortBySupplierName<T extends SupplierDirectoryRow>(rows: T[]): T[] {
  return [...rows].sort((a, b) => a.name.localeCompare(b.name))
}

function dedupeById<T extends { id: string }>(rows: T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const row of rows) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    out.push(row)
  }
  return out
}

/**
 * Group suppliers into ordered sections: groups by `sortOrder` then name, then
 * `UNGROUPED` last. A supplier in several groups appears in each section
 * (deduped within a section); suppliers are alphabetical within each section.
 * By default only active groups are sections (worker view); pass
 * `includeInactive` for the admin directory.
 */
export function groupSuppliers<T extends SupplierDirectoryRow>(
  rows: readonly T[],
  groups?: readonly SupplierGroupRef[] | null,
  options?: { includeInactive?: boolean },
): SupplierGroupSection<T>[] {
  const includeInactive = options?.includeInactive ?? false
  const pool: SupplierGroupRef[] = []
  const seenGroups = new Set<string>()
  const addGroup = (group: SupplierGroupRef) => {
    if (!group?.id || seenGroups.has(group.id)) return
    seenGroups.add(group.id)
    pool.push(group)
  }
  if (groups !== undefined && groups !== null) {
    for (const group of groups) addGroup(group)
  } else {
    for (const row of rows) {
      for (const group of row.groups ?? []) addGroup(group)
    }
  }

  const sectionGroups = sortSupplierGroups(pool).filter(
    (group) => includeInactive || groupIsActive(group),
  )
  const sections: SupplierGroupSection<T>[] = sectionGroups.map((group) => {
    const isActive = groupIsActive(group)
    return {
      key: group.id,
      groupId: group.id,
      name: group.name,
      label: includeInactive && !isActive ? `${group.name} [INACTIVE]` : group.name,
      isActive,
      suppliers: [],
    }
  })
  const byGroupId = new Map(sections.map((section) => [section.groupId as string, section]))
  const ungrouped: T[] = []

  for (const row of rows) {
    let placed = false
    const rowGroupIds = new Set(supplierGroupChips(row).map((chip) => chip.id))
    for (const groupId of rowGroupIds) {
      const section = byGroupId.get(groupId)
      if (!section) continue
      section.suppliers.push(row)
      placed = true
    }
    if (!placed) ungrouped.push(row)
  }

  const result = sections
    .filter((section) => section.suppliers.length > 0)
    .map((section) => ({
      ...section,
      suppliers: sortBySupplierName(dedupeById(section.suppliers)),
    }))
  const uniqueUngrouped = sortBySupplierName(dedupeById(ungrouped))
  if (uniqueUngrouped.length > 0) {
    result.push({
      key: UNGROUPED_LABEL,
      groupId: null,
      name: UNGROUPED_LABEL,
      label: UNGROUPED_LABEL,
      isActive: true,
      suppliers: uniqueUngrouped,
    })
  }
  return result
}

/** Worker card sections: active groups only, UNGROUPED last. */
export function workerSupplierSections<T extends SupplierDirectoryRow>(
  rows: readonly T[],
): SupplierGroupSection<T>[] {
  return groupSuppliers(rows, undefined, { includeInactive: false })
}

/**
 * Admin directory search + group filter. `groupId` is `ALL`/blank, a group id
 * (matches live memberships, including inactive groups), or `UNGROUPED` (no
 * group membership at all). Query is case-insensitive across supplier name,
 * group names/labels, contact, rep and drop-off guide title.
 */
export function filterSupplierDirectory<T extends SupplierDirectoryRow>(
  rows: readonly T[],
  filters: SupplierDirectoryFilters,
): T[] {
  const query = (filters.query ?? '').trim().toLowerCase()
  const groupId = (filters.groupId ?? 'ALL').trim() || 'ALL'
  return rows.filter((row) => {
    const chips = supplierGroupChips(row)
    if (groupId !== 'ALL') {
      if (groupId === UNGROUPED_LABEL) {
        if (chips.length > 0) return false
      } else if (!chips.some((chip) => chip.id === groupId)) {
        return false
      }
    }
    if (!query) return true
    const haystack = [
      row.name,
      ...chips.map((chip) => chip.name),
      ...chips.map((chip) => chip.label),
      row.contact,
      row.email,
      row.phone,
      row.repName,
      row.repRole,
      row.repEmail,
      row.repPhone,
      row.dropOffGuide?.title,
    ]
      .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      .join(' ')
      .toLowerCase()
    return haystack.includes(query)
  })
}

/** Shape a supplier-group row for the admin API/UI. */
export function shapeSupplierGroup(row: {
  id: string
  name: string
  departmentId: string
  sortOrder: number
  isActive: boolean
  department?: { name?: string | null } | null
  _count?: { members?: number | null } | null
}) {
  return {
    id: row.id,
    name: row.name,
    departmentId: row.departmentId,
    departmentName: row.department?.name ?? '',
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    supplierCount: row._count?.members ?? 0,
  }
}
