// Menu ↔ service attachments (#471). A menu attached to >=1 live service is
// only offered while one of those services runs on the date (public API); a
// menu attached to no live service stays unrestricted — exactly today's
// behaviour. Inactive / soft-deleted services count as not running, so
// attaching a menu to a switched-off service never silently hides it.
//
// Pure and Prisma-free so the admin editor, public routes and pickers all read
// the same rule. The caller supplies the venue-local date key ("YYYY-MM-DD") —
// no helper reads the device clock.

import { slotsForDate, type ServiceScheduleInput } from './service-schedule'

export interface ServiceMenuRef {
  id: string
  name: string
}

/** Attached-menu identity — accepts the admin payload (`{ id, name }`) or a junction row (`{ menuId }`). */
export interface ServiceMenuLinkLike {
  id?: string
  menuId?: string
}

export interface ServiceMenuAvailabilityInput extends ServiceScheduleInput {
  id: string
  name: string
  isActive?: boolean | null
  deletedAt?: string | Date | null
  /** Attached menus as `[{ id, name }]` (admin service payload) or `[{ menuId }]` (junction rows). */
  menus?: readonly ServiceMenuLinkLike[] | null
  /** Alternative explicit list of attached menu ids. */
  menuIds?: readonly string[] | null
}

export interface MenuAvailabilityOnDate {
  restricted: boolean
  available: boolean
  serviceNames: string[]
}

export interface NormaliseMenuIdsResult {
  ok: boolean
  menuIds: string[]
  error?: string
}

/** A service only runs while it is active and not soft-deleted. */
export function isLiveService(service: {
  isActive?: boolean | null
  deletedAt?: string | Date | null
}): boolean {
  return service.isActive !== false && !service.deletedAt
}

function attachedMenuIds(service: ServiceMenuAvailabilityInput): string[] {
  if (Array.isArray(service.menuIds)) return service.menuIds.map((id) => String(id))
  const ids: string[] = []
  for (const link of service.menus ?? []) {
    const id = link.menuId ?? link.id
    if (id) ids.push(String(id))
  }
  return ids
}

/** True when the service is live and its schedule (slots + exceptions) is open on the date. */
export function serviceRunsOnDate(
  service: ServiceScheduleInput & { isActive?: boolean | null; deletedAt?: string | Date | null },
  dateKey: string,
): boolean {
  if (!isLiveService(service)) return false
  return !slotsForDate(service, dateKey).closed
}

/**
 * Is a menu offered on a date? Unattached menus are unrestricted and always
 * available. A menu attached to one or more live services is available only
 * while at least one of those services runs on the date (union across services;
 * `ServiceSlot` weekly rules and `ServiceException` overrides both honoured).
 */
export function menuAvailabilityOnDate({
  menuId,
  dateKey,
  services,
}: {
  menuId: string
  dateKey: string
  services: readonly ServiceMenuAvailabilityInput[]
}): MenuAvailabilityOnDate {
  const attached = services.filter(
    (service) => isLiveService(service) && attachedMenuIds(service).includes(menuId),
  )
  if (attached.length === 0) return { restricted: false, available: true, serviceNames: [] }
  return {
    restricted: true,
    available: attached.some((service) => serviceRunsOnDate(service, dateKey)),
    serviceNames: attached.map((service) => service.name),
  }
}

/**
 * Validate a client `menuIds` replace-set. Each entry must be a non-empty
 * string; duplicates are dropped in first-seen order. An omitted/null value is
 * an empty list (the route decides whether that means untouched or clear).
 */
export function normaliseMenuIds(input: unknown): NormaliseMenuIdsResult {
  if (input === undefined || input === null) return { ok: true, menuIds: [] }
  if (!Array.isArray(input)) {
    return { ok: false, menuIds: [], error: 'MENU IDS MUST BE A LIST' }
  }
  const menuIds: string[] = []
  for (const raw of input) {
    if (typeof raw !== 'string' || !raw.trim()) {
      return { ok: false, menuIds: [], error: 'MENU IDS MUST BE NON-EMPTY STRINGS' }
    }
    const id = raw.trim()
    if (!menuIds.includes(id)) menuIds.push(id)
  }
  return { ok: true, menuIds }
}

/** Compact label for a restricted menu, e.g. `SERVICES: FRIDAY MENU, LUNCH`. */
export function describeMenuServices(
  services: readonly { name?: string | null }[] | null | undefined,
): string | null {
  const names: string[] = []
  for (const service of services ?? []) {
    const name = String(service?.name ?? '').trim().toUpperCase()
    if (name && !names.includes(name)) names.push(name)
  }
  if (names.length === 0) return null
  return `SERVICES: ${names.join(', ')}`
}

/**
 * Advisory picker warning for a restricted menu whose services are not running
 * on the given date. Null when unrestricted or available.
 */
export function menuRestrictionWarning(
  menuName: string,
  availability: MenuAvailabilityOnDate,
  dateKey: string,
): string | null {
  if (!availability.restricted || availability.available) return null
  const name = String(menuName ?? '').trim().toUpperCase()
  const services = availability.serviceNames.join(', ') || 'ITS SERVICES'
  return `${name} IS RESTRICTED TO ${services} — NOT RUNNING ON ${dateKey}`
}

// ---------------------------------------------------------------------------
// Read-shape helpers shared by the routes (pure — no DB access).
// ---------------------------------------------------------------------------

export interface ServiceMenuLinkRow {
  deletedAt?: string | Date | null
  sortOrder?: number | null
  menu?: {
    id: string
    name: string
    description?: string | null
    minPax?: number | null
    maxPax?: number | null
    pricingMode?: string | null
    pricePerPerson?: number | null
    sortOrder?: number | null
    isActive?: boolean | null
    deletedAt?: string | Date | null
    venueId?: string | null
  } | null
}

function sortMenuLinks<T extends ServiceMenuLinkRow>(links: readonly T[]): T[] {
  return [...links].sort((a, b) => {
    const sa = a.menu?.sortOrder ?? 0
    const sb = b.menu?.sortOrder ?? 0
    if (sa !== sb) return sa - sb
    return (a.menu?.name ?? '').localeCompare(b.menu?.name ?? '')
  })
}

/** Admin service payload: attached live menus as `[{ id, name }]` in display order. */
export function adminServiceMenus(
  links: readonly ServiceMenuLinkRow[] | null | undefined,
): ServiceMenuRef[] {
  const seen = new Set<string>()
  const out: ServiceMenuRef[] = []
  for (const link of sortMenuLinks(links ?? [])) {
    if (link.deletedAt) continue
    const menu = link.menu
    if (!menu || menu.deletedAt) continue
    if (seen.has(menu.id)) continue
    seen.add(menu.id)
    out.push({ id: menu.id, name: menu.name })
  }
  return out
}

/** Public API shape for a menu attached to a service. */
export interface PublicServiceMenu {
  id: string
  name: string
  description: string | null
  minPax: number | null
  maxPax: number | null
  pricingMode: string | null
  pricePerPerson: number | null
}

/**
 * Public service payload: only live (active, not deleted) menus from the
 * service's own venue, ordered by `Menu.sortOrder, name`.
 */
export function publicServiceMenus(
  links: readonly ServiceMenuLinkRow[] | null | undefined,
  venueId: string,
): PublicServiceMenu[] {
  const seen = new Set<string>()
  const out: PublicServiceMenu[] = []
  for (const link of sortMenuLinks(links ?? [])) {
    if (link.deletedAt) continue
    const menu = link.menu
    if (!menu || menu.deletedAt || menu.isActive === false) continue
    if (menu.venueId !== venueId) continue
    if (seen.has(menu.id)) continue
    seen.add(menu.id)
    out.push({
      id: menu.id,
      name: menu.name,
      description: menu.description ?? null,
      minPax: menu.minPax ?? null,
      maxPax: menu.maxPax ?? null,
      pricingMode: menu.pricingMode ?? null,
      pricePerPerson: menu.pricePerPerson ?? null,
    })
  }
  return out
}

export interface MenuServiceLinkRow {
  sortOrder?: number | null
  deletedAt?: string | Date | null
  service?: {
    id: string
    name: string
    isActive?: boolean | null
    deletedAt?: string | Date | null
  } | null
}

/** Admin menu payload: live active services the menu is attached to, sorted by name. */
export function menuServiceRefs(
  links: readonly MenuServiceLinkRow[] | null | undefined,
): ServiceMenuRef[] {
  const seen = new Set<string>()
  const out: ServiceMenuRef[] = []
  for (const link of links ?? []) {
    if (link.deletedAt) continue
    const service = link.service
    if (!service || !isLiveService(service)) continue
    if (seen.has(service.id)) continue
    seen.add(service.id)
    out.push({ id: service.id, name: service.name })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}
