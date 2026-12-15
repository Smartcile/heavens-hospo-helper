// Boot backfill for legacy Booking.customerId / Event.customerId (#119) — the
// decision logic, split from the executable script so it is testable.
//
// Rules (the same matcher the write paths use):
//   • email match -> phone match -> exact name ONLY when the contact has
//     neither an email nor a phone;
//   • SPACE HOLD bookings are skipped (no hold column; the note marker is the
//     signal);
//   • unmatched contacts create one Customer per distinct contact (keeps the
//     page's coverage);
//   • candidates are ordered oldest first, so a shared phone/name always
//     resolves deterministically;
//   • only NULL links are listed and writes are conditional updates, so the
//     pass is idempotent and a later manager edit/link is never overwritten.
//
// Must run AFTER `prisma db push` (Booking.customerId is created by it).

import type { PrismaClient } from '@prisma/client'
import {
  buildCustomerKeys,
  findMatch,
  normaliseEmail,
  normalisePhone,
  type MatchCandidate,
} from '../../../apps/web/lib/customer-match'
import { bookingContactIdentity, eventContactIdentity, isSpaceHold } from '../../../apps/web/lib/customer-link'

export interface BackfillBookingRow {
  id: string
  venueId: string
  contactName: string
  contactPhone: string | null
  contactEmail: string | null
  notes: string | null
  createdAt?: Date | string | null
}

export interface BackfillEventRow {
  id: string
  venueId: string
  name: string
  contactName: string | null
  contactPhone: string | null
  contactEmail: string | null
  createdAt?: Date | string | null
}

export interface BackfillCustomerRow {
  id: string
  venueId: string
  name: string
  email?: string | null
  phone?: string | null
  emailKey?: string | null
  phoneKey?: string | null
  createdAt?: Date | string | null
  deletedAt?: Date | string | null
}

export interface PlannedCustomerCreate {
  tempId: string
  venueId: string
  name: string
  email: string | null
  phone: string | null
  emailKey: string | null
  phoneKey: string | null
}

export interface PlannedBookingLink {
  bookingId: string
  customerRef: string
}

export interface PlannedEventLink {
  eventId: string
  customerRef: string
}

export interface BookingCustomerPlanReport {
  scannedBookings: number
  scannedEvents: number
  matchedExisting: number
  skippedHolds: number
  skippedNoContact: number
}

export interface BookingCustomerPlan {
  creates: PlannedCustomerCreate[]
  bookingLinks: PlannedBookingLink[]
  eventLinks: PlannedEventLink[]
  report: BookingCustomerPlanReport
}

export interface BookingCustomerMigrationInput {
  bookings: BackfillBookingRow[]
  events: BackfillEventRow[]
  customers: BackfillCustomerRow[]
}

interface VenueCandidate extends MatchCandidate {
  venueId: string
}

function timeValue(value: Date | string | null | undefined): number {
  if (!value) return 0
  const t = value instanceof Date ? value.getTime() : new Date(value).getTime()
  return Number.isNaN(t) ? 0 : t
}

function byAgeThenId(
  a: { id: string; createdAt?: Date | string | null },
  b: { id: string; createdAt?: Date | string | null },
): number {
  const diff = timeValue(a.createdAt) - timeValue(b.createdAt)
  return diff !== 0 ? diff : a.id.localeCompare(b.id)
}

function toCandidate(customer: BackfillCustomerRow): VenueCandidate {
  return {
    id: customer.id,
    venueId: customer.venueId,
    name: customer.name,
    email: customer.email ?? null,
    phone: customer.phone ?? null,
    emailKey: customer.emailKey ?? normaliseEmail(customer.email),
    phoneKey: customer.phoneKey ?? normalisePhone(customer.phone),
  }
}

/** Pure planner — no database access. */
export function planBookingCustomerBackfill(input: BookingCustomerMigrationInput): BookingCustomerPlan {
  const customers = input.customers
    .filter((c) => !c.deletedAt)
    .slice()
    .sort(byAgeThenId)

  const candidatesByVenue = new Map<string, VenueCandidate[]>()
  for (const customer of customers) {
    const list = candidatesByVenue.get(customer.venueId) ?? []
    list.push(toCandidate(customer))
    candidatesByVenue.set(customer.venueId, list)
  }

  const creates: PlannedCustomerCreate[] = []
  const bookingLinks: PlannedBookingLink[] = []
  const eventLinks: PlannedEventLink[] = []
  const report: BookingCustomerPlanReport = {
    scannedBookings: 0,
    scannedEvents: 0,
    matchedExisting: 0,
    skippedHolds: 0,
    skippedNoContact: 0,
  }

  const link = (venueId: string, identity: { name?: string | null; email?: string | null; phone?: string | null }) => {
    const keys = buildCustomerKeys(identity)
    if (!keys.name && !keys.emailKey && !keys.phoneKey) return { ref: null as string | null, created: false }

    const list = candidatesByVenue.get(venueId) ?? []
    const match = findMatch(keys, list)
    if (match) return { ref: match.id, created: false }

    const name =
      keys.name ||
      (identity.email ? identity.email.trim() : '') ||
      (identity.phone ? identity.phone.trim() : '') ||
      'UNKNOWN'
    const tempId = `new:${venueId}:${creates.length}:${keys.emailKey ?? keys.phoneKey ?? keys.name}`
    const created: PlannedCustomerCreate = {
      tempId,
      venueId,
      name,
      email: identity.email ? identity.email.trim() : null,
      phone: identity.phone ? identity.phone.trim() : null,
      emailKey: keys.emailKey,
      phoneKey: keys.phoneKey,
    }
    creates.push(created)
    // Add to the venue's candidates immediately so later rows in this same
    // batch match it instead of creating a duplicate.
    list.push({
      id: tempId,
      venueId,
      name: created.name,
      email: created.email,
      phone: created.phone,
      emailKey: created.emailKey,
      phoneKey: created.phoneKey,
    })
    candidatesByVenue.set(venueId, list)
    return { ref: tempId, created: true }
  }

  const bookings = input.bookings.slice().sort(byAgeThenId)
  for (const booking of bookings) {
    report.scannedBookings++
    if (isSpaceHold(booking.notes)) {
      report.skippedHolds++
      continue
    }
    const result = link(booking.venueId, bookingContactIdentity(booking))
    if (!result.ref) {
      report.skippedNoContact++
      continue
    }
    if (!result.created) report.matchedExisting++
    bookingLinks.push({ bookingId: booking.id, customerRef: result.ref })
  }

  const events = input.events.slice().sort(byAgeThenId)
  for (const event of events) {
    report.scannedEvents++
    // Event name is a title, not a person — only contact fields identify a
    // customer (eventContactIdentity deliberately omits the event name).
    const result = link(event.venueId, eventContactIdentity(event))
    if (!result.ref) {
      report.skippedNoContact++
      continue
    }
    if (!result.created) report.matchedExisting++
    eventLinks.push({ eventId: event.id, customerRef: result.ref })
  }

  return { creates, bookingLinks, eventLinks, report }
}

export interface BookingCustomerMigrationStore {
  /** Bookings with a NULL customerId (live and soft-deleted). */
  listBookings(): Promise<BackfillBookingRow[]>
  /** Events with a NULL customerId (live and soft-deleted). */
  listEvents(): Promise<BackfillEventRow[]>
  /** Live customers (deletedAt null). */
  listCustomers(): Promise<BackfillCustomerRow[]>
  createCustomer(input: PlannedCustomerCreate): Promise<string>
  /** Conditionally stamp only rows still NULL; returns how many changed. */
  assignBookingCustomers(updates: Array<{ bookingId: string; customerId: string }>): Promise<number>
  /** Conditionally stamp only rows still NULL; returns how many changed. */
  assignEventCustomers(updates: Array<{ eventId: string; customerId: string }>): Promise<number>
}

export interface BookingCustomerMigrationResult {
  scannedBookings: number
  scannedEvents: number
  linkedBookings: number
  linkedEvents: number
  createdCustomers: number
  skippedHolds: number
  skippedNoContact: number
}

export async function runBookingCustomerMigration(
  store: BookingCustomerMigrationStore,
): Promise<BookingCustomerMigrationResult> {
  const [bookings, events, customers] = await Promise.all([
    store.listBookings(),
    store.listEvents(),
    store.listCustomers(),
  ])

  const plan = planBookingCustomerBackfill({ bookings, events, customers })

  const idByRef = new Map<string, string>()
  for (const create of plan.creates) {
    const id = await store.createCustomer(create)
    idByRef.set(create.tempId, id)
  }
  const resolveRef = (ref: string) => idByRef.get(ref) ?? ref

  const bookingUpdates = plan.bookingLinks.map((l) => ({
    bookingId: l.bookingId,
    customerId: resolveRef(l.customerRef),
  }))
  const eventUpdates = plan.eventLinks.map((l) => ({
    eventId: l.eventId,
    customerId: resolveRef(l.customerRef),
  }))

  const linkedBookings = bookingUpdates.length > 0 ? await store.assignBookingCustomers(bookingUpdates) : 0
  const linkedEvents = eventUpdates.length > 0 ? await store.assignEventCustomers(eventUpdates) : 0

  return {
    scannedBookings: plan.report.scannedBookings,
    scannedEvents: plan.report.scannedEvents,
    linkedBookings,
    linkedEvents,
    createdCustomers: plan.creates.length,
    skippedHolds: plan.report.skippedHolds,
    skippedNoContact: plan.report.skippedNoContact,
  }
}

/** Prisma-backed store used by the boot runner. */
export function createBookingCustomerStore(prisma: PrismaClient): BookingCustomerMigrationStore {
  return {
    listBookings: async () =>
      prisma.booking.findMany({
        where: { customerId: null },
        select: {
          id: true,
          venueId: true,
          contactName: true,
          contactPhone: true,
          contactEmail: true,
          notes: true,
          createdAt: true,
        },
      }),
    listEvents: async () =>
      prisma.event.findMany({
        where: { customerId: null },
        select: {
          id: true,
          venueId: true,
          name: true,
          contactName: true,
          contactPhone: true,
          contactEmail: true,
          createdAt: true,
        },
      }),
    listCustomers: async () =>
      prisma.customer.findMany({
        where: { deletedAt: null },
        select: {
          id: true,
          venueId: true,
          name: true,
          email: true,
          phone: true,
          emailKey: true,
          phoneKey: true,
          createdAt: true,
        },
      }),
    createCustomer: async (input) => {
      try {
        const created = await prisma.customer.create({
          data: {
            venueId: input.venueId,
            name: input.name,
            email: input.email,
            phone: input.phone,
            emailKey: input.emailKey,
            phoneKey: input.phoneKey,
          },
          select: { id: true },
        })
        return created.id
      } catch (e) {
        // A concurrent write created the same email in the meantime — adopt it
        // instead of failing the boot pass.
        if (input.emailKey) {
          const existing = await prisma.customer.findFirst({
            where: { venueId: input.venueId, emailKey: input.emailKey },
            select: { id: true },
          })
          if (existing) return existing.id
        }
        throw e
      }
    },
    assignBookingCustomers: async (updates) => {
      const results = await prisma.$transaction(
        updates.map((update) =>
          prisma.booking.updateMany({
            where: { id: update.bookingId, customerId: null },
            data: { customerId: update.customerId },
          }),
        ),
      )
      let assigned = 0
      for (const result of results) assigned += result.count
      return assigned
    },
    assignEventCustomers: async (updates) => {
      const results = await prisma.$transaction(
        updates.map((update) =>
          prisma.event.updateMany({
            where: { id: update.eventId, customerId: null },
            data: { customerId: update.customerId },
          }),
        ),
      )
      let assigned = 0
      for (const result of results) assigned += result.count
      return assigned
    },
  }
}
