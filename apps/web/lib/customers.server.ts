// Server-side data access for the real Customer directory (#119).
// All list counts are batched (four groupBy queries, one membership query) —
// never one query per customer. Writes are soft deletes / conditional updates.

import type { NextRequest } from 'next/server'
import { prisma, Prisma } from '@hospo-ops/db'
import { getAccessibleVenueIds, getManagerVenueId } from './venue-scope'
import {
  buildCustomerKeys,
  normaliseEmail,
  normalisePhone,
  safeResolveCustomer,
} from './customer-match'
import { isSpaceHold } from './customer-link'
import {
  CUSTOMER_LIST_LIMIT,
  CUSTOMER_TIMELINE_LIMIT,
  UNLINKED_GROUP_LIMIT,
  UNLINKED_IDS_PER_GROUP,
  groupUnlinkedBookings,
  type UnlinkedBookingGroup,
} from './customers'
import { isVenueLocked } from '@/lib/venue-scope'

type CustomerScopeSession = Parameters<typeof getAccessibleVenueIds>[0]

/**
 * Venue scope for customer reads/writes: a MANAGER is locked to their resolved
 * effective venue (active-venue cookie, else home), an ADMIN may touch any
 * accessible venue. Never trusts a client-supplied venue for a manager.
 */
export function customerAccessibleVenueIds(
  session: CustomerScopeSession,
  req: NextRequest,
): string[] {
  if (!session) return []
  if (isVenueLocked(session)) {
    const effective = getManagerVenueId(session, req)
    return effective ? [effective] : []
  }
  return getAccessibleVenueIds(session)
}

export interface CustomerDirectoryRow {
  id: string
  venueId: string
  name: string
  email: string | null
  phone: string | null
  emailKey: string | null
  phoneKey: string | null
  notes: string | null
  hidden: boolean
  deletedAt: string | null
  createdAt: string
  updatedAt: string
  counts: { bookings: number; orders: number; events: number; memberships: number }
  membershipNames: string[]
  lastActivity: string | null
}

export interface CustomerDetailTimeline {
  bookings: Array<{
    id: string
    date: string
    startTime: string
    endTime: string
    partySize: number
    status: string
    source: string
    notes: string | null
  }>
  orders: Array<{
    id: string
    ref: string
    source: string
    serviceDate: string | null
    serviceTime: string | null
    opStatus: string
    status: string
    totalAmount: number | null
    partySize: number | null
    fulfillmentType: string
  }>
  events: Array<{
    id: string
    name: string
    eventDate: string
    startTime: string | null
    endTime: string | null
    status: string
    guestCount: number
  }>
  memberships: Array<{
    id: string
    membershipNumber: string
    firstName: string
    lastName: string
    groupName: string
    isActive: boolean
    source: string
  }>
}

export interface CustomerDetailResult {
  customer: CustomerDirectoryRow
  timeline: CustomerDetailTimeline
  counts: { bookings: number; orders: number; events: number; memberships: number }
}

export interface CustomerDirectoryResult {
  customers: CustomerDirectoryRow[]
  unlinked: UnlinkedBookingGroup[]
  truncated: boolean
  unlinkedTruncated: boolean
}

const CUSTOMER_SELECT = {
  id: true,
  venueId: true,
  name: true,
  email: true,
  phone: true,
  emailKey: true,
  phoneKey: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} as const

type CustomerRow = {
  id: string
  venueId: string
  name: string
  email: string | null
  phone: string | null
  emailKey: string | null
  phoneKey: string | null
  notes: string | null
  createdAt: Date
  updatedAt: Date
  deletedAt: Date | null
}

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString()
}

function dayKey(value: Date | string | null | undefined): string | null {
  const raw = iso(value)
  return raw ? raw.slice(0, 10) : null
}

function laterIso(a: string | null, b: string | null): string | null {
  if (!a) return b
  if (!b) return a
  return Date.parse(b) > Date.parse(a) ? b : a
}

function latestDayIso(current: string | null, day: string | null): string | null {
  if (!day) return current
  const candidate = `${day}T00:00:00.000Z`
  return laterIso(current, candidate)
}

export function customerSearchWhere(search: string): Prisma.CustomerWhereInput {
  const trimmed = search.trim()
  if (!trimmed) return {}
  const emailKey = normaliseEmail(trimmed)
  const phoneKey = normalisePhone(trimmed)
  const or: Prisma.CustomerWhereInput[] = [
    { name: { contains: trimmed, mode: 'insensitive' } },
    { email: { contains: trimmed, mode: 'insensitive' } },
    { phone: { contains: trimmed } },
  ]
  if (emailKey) or.push({ emailKey })
  if (phoneKey) or.push({ phoneKey })
  return { OR: or }
}

function baseCustomer(customer: CustomerRow): CustomerDirectoryRow {
  return {
    id: customer.id,
    venueId: customer.venueId,
    name: customer.name,
    email: customer.email,
    phone: customer.phone,
    emailKey: customer.emailKey,
    phoneKey: customer.phoneKey,
    notes: customer.notes,
    hidden: Boolean(customer.deletedAt),
    deletedAt: iso(customer.deletedAt),
    createdAt: iso(customer.createdAt) ?? '',
    updatedAt: iso(customer.updatedAt) ?? '',
    counts: { bookings: 0, orders: 0, events: 0, memberships: 0 },
    membershipNames: [],
    lastActivity: null,
  }
}

export async function listCustomerDirectory(opts: {
  venueIds: string[]
  venueId: string | null
  search: string
  showHidden: boolean
}): Promise<CustomerDirectoryResult> {
  const venueFilter: Prisma.StringFilter | string = opts.venueId ? opts.venueId : { in: opts.venueIds }
  const rows = (await prisma.customer.findMany({
    where: {
      venueId: venueFilter,
      ...(opts.showHidden ? {} : { deletedAt: null }),
      ...customerSearchWhere(opts.search),
    },
    select: CUSTOMER_SELECT,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    take: CUSTOMER_LIST_LIMIT + 1,
  })) as CustomerRow[]

  const truncated = rows.length > CUSTOMER_LIST_LIMIT
  const page = rows.slice(0, CUSTOMER_LIST_LIMIT)
  const ids = page.map((c) => c.id)

  const byId = new Map(page.map((c) => [c.id, baseCustomer(c)] as const))

  if (ids.length > 0) {
    const [bookingGroups, orderGroups, eventGroups, membershipGroups, membershipRows] = await Promise.all([
      prisma.booking.groupBy({
        by: ['customerId'],
        where: { customerId: { in: ids }, deletedAt: null },
        _count: { id: true },
        _max: { date: true },
      }),
      prisma.wooOrder.groupBy({
        by: ['customerId'],
        where: { customerId: { in: ids }, deletedAt: null },
        _count: { id: true },
        _max: { serviceDate: true, createdAt: true },
      }),
      prisma.event.groupBy({
        by: ['customerId'],
        where: { customerId: { in: ids }, deletedAt: null },
        _count: { id: true },
        _max: { eventDate: true },
      }),
      prisma.customerMembership.groupBy({
        by: ['customerId'],
        where: { customerId: { in: ids }, deletedAt: null },
        _count: { id: true },
        _max: { createdAt: true },
      }),
      prisma.customerMembership.findMany({
        where: { customerId: { in: ids }, deletedAt: null },
        select: {
          customerId: true,
          firstName: true,
          lastName: true,
          membershipNumber: true,
          group: { select: { name: true } },
        },
        orderBy: { createdAt: 'asc' },
      }),
    ])

    for (const g of bookingGroups) {
      const row = g.customerId ? byId.get(g.customerId) : undefined
      if (!row) continue
      row.counts.bookings = g._count.id
      row.lastActivity = latestDayIso(row.lastActivity, dayKey(g._max.date))
    }
    for (const g of orderGroups) {
      const row = g.customerId ? byId.get(g.customerId) : undefined
      if (!row) continue
      row.counts.orders = g._count.id
      row.lastActivity = latestDayIso(row.lastActivity, dayKey(g._max.serviceDate))
      row.lastActivity = laterIso(row.lastActivity, iso(g._max.createdAt))
    }
    for (const g of eventGroups) {
      const row = g.customerId ? byId.get(g.customerId) : undefined
      if (!row) continue
      row.counts.events = g._count.id
      row.lastActivity = latestDayIso(row.lastActivity, dayKey(g._max.eventDate))
    }
    for (const g of membershipGroups) {
      const row = g.customerId ? byId.get(g.customerId) : undefined
      if (!row) continue
      row.counts.memberships = g._count.id
      row.lastActivity = laterIso(row.lastActivity, iso(g._max.createdAt))
    }
    for (const m of membershipRows) {
      const row = m.customerId ? byId.get(m.customerId) : undefined
      if (!row) continue
      const person = `${m.firstName} ${m.lastName}`.trim().toUpperCase()
      row.membershipNames.push(`${m.group.name} · ${person}`)
    }
  }

  const customers = Array.from(byId.values()).sort((a, b) => {
    const d = (b.lastActivity ?? '').localeCompare(a.lastActivity ?? '')
    return d !== 0 ? d : a.name.localeCompare(b.name)
  })

  const unlinkedRows = await prisma.booking.findMany({
    where: { customerId: null, deletedAt: null, venueId: venueFilter },
    select: {
      id: true,
      venueId: true,
      date: true,
      startTime: true,
      endTime: true,
      partySize: true,
      contactName: true,
      contactPhone: true,
      contactEmail: true,
      status: true,
      notes: true,
    },
    orderBy: [{ date: 'desc' }, { startTime: 'desc' }],
  })
  const unlinked = groupUnlinkedBookings(unlinkedRows, {
    search: opts.search,
    maxGroups: UNLINKED_GROUP_LIMIT,
    maxIds: UNLINKED_IDS_PER_GROUP,
  })

  return {
    customers,
    unlinked: unlinked.groups,
    truncated,
    unlinkedTruncated: unlinked.truncated,
  }
}

export async function getCustomerDetail(
  id: string,
  accessibleVenueIds: string[],
): Promise<CustomerDetailResult | null> {
  const customer = (await prisma.customer.findFirst({
    where: { id, venueId: { in: accessibleVenueIds } },
    select: CUSTOMER_SELECT,
  })) as CustomerRow | null
  if (!customer) return null

  const [bookings, orders, events, memberships, bookingCount, orderCount, eventCount, membershipCount] =
    await Promise.all([
      prisma.booking.findMany({
        where: { customerId: id, deletedAt: null },
        orderBy: [{ date: 'desc' }, { startTime: 'desc' }],
        take: CUSTOMER_TIMELINE_LIMIT,
        select: {
          id: true,
          date: true,
          startTime: true,
          endTime: true,
          partySize: true,
          status: true,
          source: true,
          notes: true,
        },
      }),
      prisma.wooOrder.findMany({
        where: { customerId: id, deletedAt: null },
        orderBy: [{ serviceDate: 'desc' }, { createdAt: 'desc' }],
        take: CUSTOMER_TIMELINE_LIMIT,
        select: {
          id: true,
          wooOrderId: true,
          orderNumber: true,
          source: true,
          serviceDate: true,
          serviceTime: true,
          opStatus: true,
          status: true,
          totalAmount: true,
          partySize: true,
          fulfillmentType: true,
        },
      }),
      prisma.event.findMany({
        where: { customerId: id, deletedAt: null },
        orderBy: [{ eventDate: 'desc' }, { createdAt: 'desc' }],
        take: CUSTOMER_TIMELINE_LIMIT,
        select: {
          id: true,
          name: true,
          eventDate: true,
          startTime: true,
          endTime: true,
          status: true,
          guestCount: true,
        },
      }),
      prisma.customerMembership.findMany({
        where: { customerId: id, deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: CUSTOMER_TIMELINE_LIMIT,
        select: {
          id: true,
          membershipNumber: true,
          firstName: true,
          lastName: true,
          isActive: true,
          source: true,
          group: { select: { name: true } },
        },
      }),
      prisma.booking.count({ where: { customerId: id, deletedAt: null } }),
      prisma.wooOrder.count({ where: { customerId: id, deletedAt: null } }),
      prisma.event.count({ where: { customerId: id, deletedAt: null } }),
      prisma.customerMembership.count({ where: { customerId: id, deletedAt: null } }),
    ])

  const row = baseCustomer(customer)
  row.counts = {
    bookings: bookingCount,
    orders: orderCount,
    events: eventCount,
    memberships: membershipCount,
  }
  row.membershipNames = memberships.map(
    (m) => `${m.group.name} · ${`${m.firstName} ${m.lastName}`.trim().toUpperCase()}`,
  )

  return {
    customer: row,
    counts: row.counts,
    timeline: {
      bookings: bookings.map((b) => ({
        id: b.id,
        date: dayKey(b.date) ?? '',
        startTime: b.startTime,
        endTime: b.endTime,
        partySize: b.partySize,
        status: b.status,
        source: b.source,
        notes: b.notes,
      })),
      orders: orders.map((o) => ({
        id: o.id,
        ref: o.wooOrderId ? `#${o.wooOrderId}` : o.orderNumber ?? o.id.slice(0, 8).toUpperCase(),
        source: o.source,
        serviceDate: dayKey(o.serviceDate),
        serviceTime: o.serviceTime,
        opStatus: o.opStatus,
        status: o.status,
        totalAmount: o.totalAmount,
        partySize: o.partySize,
        fulfillmentType: o.fulfillmentType,
      })),
      events: events.map((e) => ({
        id: e.id,
        name: e.name,
        eventDate: dayKey(e.eventDate) ?? '',
        startTime: e.startTime,
        endTime: e.endTime,
        status: e.status,
        guestCount: e.guestCount,
      })),
      memberships: memberships.map((m) => ({
        id: m.id,
        membershipNumber: m.membershipNumber,
        firstName: m.firstName,
        lastName: m.lastName,
        groupName: m.group.name,
        isActive: m.isActive,
        source: m.source,
      })),
    },
  }
}

function failure(status: number, error: string): { ok: false; status: number; error: string } {
  return { ok: false, status, error }
}

function isUniqueError(e: unknown): boolean {
  return Boolean(e && typeof e === 'object' && (e as { code?: string }).code === 'P2002')
}

async function emailTaken(
  venueId: string,
  emailKey: string | null,
  excludeId?: string,
): Promise<boolean> {
  if (!emailKey) return false
  const other = await prisma.customer.findFirst({
    where: {
      venueId,
      emailKey,
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true },
  })
  return Boolean(other)
}

export async function updateCustomerContact(
  id: string,
  accessibleVenueIds: string[],
  input: { name?: unknown; email?: unknown; phone?: unknown; notes?: unknown },
): Promise<{ ok: true; customer: CustomerDirectoryRow } | { ok: false; status: number; error: string }> {
  const existing = (await prisma.customer.findFirst({
    where: { id, venueId: { in: accessibleVenueIds }, deletedAt: null },
    select: CUSTOMER_SELECT,
  })) as CustomerRow | null
  if (!existing) return failure(404, 'CUSTOMER NOT FOUND')

  let name = existing.name
  if (input.name !== undefined) {
    if (input.name === null || typeof input.name !== 'string') {
      return failure(422, 'NAME IS REQUIRED')
    }
    const trimmed = input.name.trim()
    if (!trimmed) return failure(422, 'NAME IS REQUIRED')
    name = trimmed.toUpperCase()
  }
  const email =
    input.email !== undefined ? (input.email ? String(input.email).trim() : null) : existing.email
  const phone =
    input.phone !== undefined ? (input.phone ? String(input.phone).trim() : null) : existing.phone
  const notes =
    input.notes !== undefined ? (input.notes ? String(input.notes).trim() : null) : existing.notes

  const keys = buildCustomerKeys({ name, email, phone })
  if (keys.emailKey !== existing.emailKey && (await emailTaken(existing.venueId, keys.emailKey, existing.id))) {
    return failure(409, 'EMAIL ALREADY IN USE')
  }

  try {
    const updated = (await prisma.customer.update({
      where: { id: existing.id },
      data: { name, email, phone, notes, emailKey: keys.emailKey, phoneKey: keys.phoneKey },
      select: CUSTOMER_SELECT,
    })) as CustomerRow
    return { ok: true, customer: baseCustomer(updated) }
  } catch (e) {
    if (isUniqueError(e)) return failure(409, 'EMAIL ALREADY IN USE')
    throw e
  }
}

export async function hideCustomer(
  id: string,
  accessibleVenueIds: string[],
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const existing = await prisma.customer.findFirst({
    where: { id, venueId: { in: accessibleVenueIds }, deletedAt: null },
    select: { id: true },
  })
  if (!existing) return failure(404, 'CUSTOMER NOT FOUND')

  // Hide, never delete. Clearing emailKey frees the venue+emailKey unique key
  // (which spans soft-deleted rows) so the email can be used again.
  await prisma.customer.update({
    where: { id: existing.id },
    data: { deletedAt: new Date(), emailKey: null },
  })
  return { ok: true }
}

export async function restoreCustomer(
  id: string,
  accessibleVenueIds: string[],
): Promise<{ ok: true; customer: CustomerDirectoryRow } | { ok: false; status: number; error: string }> {
  const existing = (await prisma.customer.findFirst({
    where: { id, venueId: { in: accessibleVenueIds } },
    select: CUSTOMER_SELECT,
  })) as CustomerRow | null
  if (!existing) return failure(404, 'CUSTOMER NOT FOUND')
  if (!existing.deletedAt) return failure(409, 'CUSTOMER IS NOT HIDDEN')

  const keys = buildCustomerKeys({ name: existing.name, email: existing.email, phone: existing.phone })
  if (await emailTaken(existing.venueId, keys.emailKey, existing.id)) {
    return failure(409, 'EMAIL ALREADY IN USE')
  }

  try {
    const updated = (await prisma.customer.update({
      where: { id: existing.id },
      data: { deletedAt: null, emailKey: keys.emailKey, phoneKey: keys.phoneKey },
      select: CUSTOMER_SELECT,
    })) as CustomerRow
    return { ok: true, customer: baseCustomer(updated) }
  } catch (e) {
    if (isUniqueError(e)) return failure(409, 'EMAIL ALREADY IN USE')
    throw e
  }
}

export type LinkKind = 'BOOKING' | 'ORDER' | 'EVENT' | 'MEMBERSHIP'

export function normaliseLinkKind(value: unknown): LinkKind | null {
  if (typeof value !== 'string') return null
  const upper = value.trim().toUpperCase()
  if (upper === 'BOOKING' || upper === 'ORDER' || upper === 'EVENT' || upper === 'MEMBERSHIP') return upper
  return null
}

export async function unlinkCustomerRecord(opts: {
  customerId: string
  recordId: string
  kind: LinkKind
  accessibleVenueIds: string[]
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const customer = await prisma.customer.findFirst({
    where: { id: opts.customerId, venueId: { in: opts.accessibleVenueIds } },
    select: { id: true, venueId: true },
  })
  if (!customer) return failure(404, 'CUSTOMER NOT FOUND')

  const where = {
    id: opts.recordId,
    customerId: customer.id,
    venueId: customer.venueId,
    deletedAt: null,
  }
  let count = 0
  if (opts.kind === 'BOOKING') {
    count = (await prisma.booking.updateMany({ where, data: { customerId: null } })).count
  } else if (opts.kind === 'ORDER') {
    count = (await prisma.wooOrder.updateMany({ where, data: { customerId: null } })).count
  } else if (opts.kind === 'EVENT') {
    count = (await prisma.event.updateMany({ where, data: { customerId: null } })).count
  } else {
    count = (await prisma.customerMembership.updateMany({ where, data: { customerId: null } })).count
  }
  if (count === 0) return failure(404, 'RECORD NOT LINKED TO THIS CUSTOMER')
  return { ok: true }
}

export interface LinkBookingsResult {
  linked: number
  skipped: number
  customerId?: string
  created?: number
}

export async function linkBookingsToCustomer(opts: {
  bookingIds: string[]
  customerId?: string | null
  createNew?: boolean
  accessibleVenueIds: string[]
}): Promise<{ ok: true; value: LinkBookingsResult } | { ok: false; status: number; error: string }> {
  const uniqueIds = Array.from(new Set(opts.bookingIds))

  if (opts.customerId) {
    const customer = await prisma.customer.findFirst({
      where: { id: opts.customerId, venueId: { in: opts.accessibleVenueIds }, deletedAt: null },
      select: { id: true, venueId: true },
    })
    if (!customer) return failure(404, 'CUSTOMER NOT FOUND')

    const rows = await prisma.booking.findMany({
      where: {
        id: { in: uniqueIds },
        venueId: customer.venueId,
        deletedAt: null,
        customerId: null,
      },
      select: { id: true, notes: true },
    })
    const linkableIds = rows.filter((r) => !isSpaceHold(r.notes)).map((r) => r.id)
    let linked = 0
    if (linkableIds.length > 0) {
      const result = await prisma.booking.updateMany({
        where: {
          id: { in: linkableIds },
          venueId: customer.venueId,
          deletedAt: null,
          customerId: null,
        },
        data: { customerId: customer.id },
      })
      linked = result.count
    }
    return {
      ok: true,
      value: {
        linked,
        skipped: uniqueIds.length - linked,
        customerId: customer.id,
        created: 0,
      },
    }
  }

  const bookings = await prisma.booking.findMany({
    where: {
      id: { in: uniqueIds },
      venueId: { in: opts.accessibleVenueIds },
      deletedAt: null,
      customerId: null,
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      venueId: true,
      contactName: true,
      contactPhone: true,
      contactEmail: true,
      notes: true,
    },
  })
  const eligible = bookings.filter((b) => !isSpaceHold(b.notes))

  let linked = 0
  let created = 0

  if (opts.createNew) {
    // Force one fresh customer per distinct contact group (household split /
    // deliberate new record), even when a similar customer already exists.
    const groups = new Map<string, typeof eligible>()
    for (const b of eligible) {
      const keys = buildCustomerKeys({ name: b.contactName, email: b.contactEmail, phone: b.contactPhone })
      const discriminator = keys.phoneKey
        ? `p:${keys.phoneKey}`
        : keys.emailKey
          ? `e:${keys.emailKey}`
          : `n:${keys.name}`
      const key = `${b.venueId}|${discriminator}`
      const list = groups.get(key) ?? []
      list.push(b)
      groups.set(key, list)
    }

    for (const group of groups.values()) {
      const first = group[0]
      const keys = buildCustomerKeys({
        name: first.contactName,
        email: first.contactEmail,
        phone: first.contactPhone,
      })
      if (!keys.name && !keys.emailKey && !keys.phoneKey) continue
      const name = keys.name || first.contactEmail?.trim() || first.contactPhone?.trim() || 'UNKNOWN'
      let customerId: string | null = null
      try {
        const customer = await prisma.customer.create({
          data: {
            venueId: first.venueId,
            name,
            email: first.contactEmail?.trim() || null,
            phone: first.contactPhone?.trim() || null,
            emailKey: keys.emailKey,
            phoneKey: keys.phoneKey,
          },
          select: { id: true },
        })
        customerId = customer.id
        created++
      } catch (e) {
        if (!isUniqueError(e) || !keys.emailKey) throw e
        const existing = await prisma.customer.findFirst({
          where: { venueId: first.venueId, emailKey: keys.emailKey, deletedAt: null },
          select: { id: true },
        })
        customerId = existing?.id ?? null
      }
      if (!customerId) continue
      const result = await prisma.booking.updateMany({
        where: { id: { in: group.map((b) => b.id) }, deletedAt: null, customerId: null },
        data: { customerId },
      })
      linked += result.count
    }
  } else {
    for (const b of eligible) {
      const customerId = await safeResolveCustomer(prisma, b.venueId, {
        name: b.contactName,
        email: b.contactEmail,
        phone: b.contactPhone,
      })
      if (!customerId) continue
      const result = await prisma.booking.updateMany({
        where: { id: b.id, deletedAt: null, customerId: null },
        data: { customerId },
      })
      linked += result.count
    }
  }

  return {
    ok: true,
    value: {
      linked,
      skipped: uniqueIds.length - linked,
      created,
    },
  }
}
