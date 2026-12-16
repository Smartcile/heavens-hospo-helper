import { describe, expect, it, vi } from 'vitest'
import {
  createBookingCustomerStore,
  planBookingCustomerBackfill,
  runBookingCustomerMigration,
  type BackfillBookingRow,
  type BackfillCustomerRow,
  type BackfillEventRow,
  type BookingCustomerMigrationStore,
  type PlannedCustomerCreate,
} from '../../../packages/db/prisma/booking-customer-migration'

function booking(over: Partial<BackfillBookingRow> = {}): BackfillBookingRow {
  return {
    id: 'b1',
    venueId: 'v1',
    contactName: 'ADA LOVELACE',
    contactPhone: null,
    contactEmail: null,
    notes: null,
    createdAt: '2026-01-01T00:00:00Z',
    ...over,
  }
}

function event(over: Partial<BackfillEventRow> = {}): BackfillEventRow {
  return {
    id: 'e1',
    venueId: 'v1',
    name: 'WEDDING',
    contactName: null,
    contactPhone: null,
    contactEmail: null,
    createdAt: '2026-01-01T00:00:00Z',
    ...over,
  }
}

function customer(over: Partial<BackfillCustomerRow> = {}): BackfillCustomerRow {
  return {
    id: 'c1',
    venueId: 'v1',
    name: 'ADA LOVELACE',
    email: null,
    phone: null,
    emailKey: null,
    phoneKey: null,
    createdAt: '2025-01-01T00:00:00Z',
    ...over,
  }
}

describe('planBookingCustomerBackfill', () => {
  it('matches on email first, then phone, then name only when there is no email or phone', () => {
    const plan = planBookingCustomerBackfill({
      customers: [
        customer({ id: 'c-email', name: 'DIFFERENT', emailKey: 'ada@example.com' }),
        customer({ id: 'c-phone', name: 'OTHER', phoneKey: '0215551234' }),
        customer({ id: 'c-name', name: 'ADA LOVELACE' }),
      ],
      bookings: [
        // email beats phone/name
        booking({ id: 'b-email', createdAt: '2026-01-01T00:00:00Z', contactName: 'A L', contactEmail: 'ADA@example.com', contactPhone: '021 555 1234' }),
        // phone match after an email miss
        booking({ id: 'b-phone', createdAt: '2026-01-02T00:00:00Z', contactName: 'A L', contactEmail: 'new@example.com', contactPhone: '+64 21 555 1234' }),
        // name only when neither email nor phone
        booking({ id: 'b-name', createdAt: '2026-01-03T00:00:00Z', contactName: 'ada lovelace' }),
        // unmatched email does NOT fall through to a name match
        booking({ id: 'b-no-fallthrough', createdAt: '2026-01-04T00:00:00Z', contactName: 'ADA LOVELACE', contactEmail: 'stranger@example.com' }),
      ],
      events: [],
    })

    // The emailed stranger is created as a new customer (not matched by name).
    expect(plan.creates).toHaveLength(1)
    expect(plan.creates[0].emailKey).toBe('stranger@example.com')
    expect(plan.bookingLinks).toEqual([
      { bookingId: 'b-email', customerRef: 'c-email' },
      { bookingId: 'b-phone', customerRef: 'c-phone' },
      { bookingId: 'b-name', customerRef: 'c-name' },
      { bookingId: 'b-no-fallthrough', customerRef: plan.creates[0].tempId },
    ])
    expect(plan.report.matchedExisting).toBe(3)
  })

  it('creates one customer per distinct unmatched contact and dedupes the same contact within the batch', () => {
    const plan = planBookingCustomerBackfill({
      customers: [],
      bookings: [
        booking({ id: 'b1', contactName: 'ADA', contactPhone: '021 555 1234' }),
        booking({ id: 'b2', contactName: 'A L', contactPhone: '+64 21 555 1234' }),
        booking({ id: 'b3', contactName: 'BOB', contactEmail: 'bob@example.com' }),
      ],
      events: [event({ id: 'e1', contactEmail: 'ADA@example.com', contactPhone: '021 555 1234' })],
    })

    expect(plan.creates).toHaveLength(2)
    const ada = plan.creates.find((c) => c.phoneKey === '0215551234')!
    expect(ada.name).toBe('ADA')
    expect(plan.bookingLinks).toEqual([
      { bookingId: 'b1', customerRef: ada.tempId },
      { bookingId: 'b2', customerRef: ada.tempId },
      { bookingId: 'b3', customerRef: plan.creates.find((c) => c.emailKey === 'bob@example.com')!.tempId },
    ])
    expect(plan.eventLinks).toEqual([{ eventId: 'e1', customerRef: ada.tempId }])
    expect(plan.report.scannedBookings).toBe(3)
    expect(plan.report.scannedEvents).toBe(1)
  })

  it('skips SPACE HOLD bookings', () => {
    const plan = planBookingCustomerBackfill({
      customers: [],
      bookings: [
        booking({ id: 'b-hold', notes: 'SPACE HOLD' }),
        booking({ id: 'b-real', notes: 'BIRTHDAY', contactName: 'BOB' }),
      ],
      events: [],
    })

    expect(plan.report.skippedHolds).toBe(1)
    expect(plan.bookingLinks.map((l) => l.bookingId)).toEqual(['b-real'])
    expect(plan.creates).toHaveLength(1)
  })

  it('links events from contact fields only and skips events with no contact', () => {
    const plan = planBookingCustomerBackfill({
      customers: [customer({ id: 'c1', emailKey: 'ada@example.com' })],
      bookings: [],
      events: [
        event({ id: 'e1', name: 'WEDDING', contactName: 'ADA', contactEmail: 'ada@example.com' }),
        event({ id: 'e2', name: 'PARTY', contactName: null, contactEmail: null, contactPhone: null }),
      ],
    })

    expect(plan.eventLinks).toEqual([{ eventId: 'e1', customerRef: 'c1' }])
    expect(plan.report.skippedNoContact).toBe(1)
    expect(plan.creates).toHaveLength(0)
  })

  it('is deterministic: oldest customer wins a shared phone, rows process oldest first', () => {
    const plan = planBookingCustomerBackfill({
      customers: [
        customer({ id: 'c-newer', phoneKey: '0215551234', createdAt: '2026-01-02T00:00:00Z' }),
        customer({ id: 'c-older', phoneKey: '0215551234', createdAt: '2020-01-01T00:00:00Z' }),
      ],
      bookings: [
        booking({ id: 'b-later', contactPhone: '021 555 1234', createdAt: '2026-03-01T00:00:00Z' }),
        booking({ id: 'b-earlier', contactPhone: '021 555 1234', createdAt: '2026-02-01T00:00:00Z' }),
      ],
      events: [],
    })

    expect(plan.bookingLinks).toEqual([
      { bookingId: 'b-earlier', customerRef: 'c-older' },
      { bookingId: 'b-later', customerRef: 'c-older' },
    ])
  })

  it('ignores soft-deleted customers when matching', () => {
    const plan = planBookingCustomerBackfill({
      customers: [
        customer({ id: 'c-hidden', emailKey: 'ada@example.com', deletedAt: '2026-01-01T00:00:00Z' }),
      ],
      bookings: [booking({ contactEmail: 'ada@example.com' })],
      events: [],
    })
    expect(plan.creates).toHaveLength(1)
    expect(plan.bookingLinks[0].customerRef).toBe(plan.creates[0].tempId)
  })
})

describe('runBookingCustomerMigration', () => {
  function memoryStore(input: {
    bookings: BackfillBookingRow[]
    events: BackfillEventRow[]
    customers: BackfillCustomerRow[]
  }) {
    const bookings = input.bookings.map((b) => ({ ...b, customerId: null as string | null }))
    const events = input.events.map((e) => ({ ...e, customerId: null as string | null }))
    const customers = input.customers.slice()
    let next = 1
    const assigns: Array<{ kind: string; id: string; customerId: string }> = []
    const store: BookingCustomerMigrationStore = {
      listBookings: async () => bookings.filter((b) => b.customerId === null),
      listEvents: async () => events.filter((e) => e.customerId === null),
      listCustomers: async () => customers.filter((c) => !c.deletedAt),
      createCustomer: async (input: PlannedCustomerCreate) => {
        const id = `new-${next++}`
        customers.push({
          id,
          venueId: input.venueId,
          name: input.name,
          email: input.email,
          phone: input.phone,
          emailKey: input.emailKey,
          phoneKey: input.phoneKey,
          createdAt: new Date().toISOString(),
        })
        return id
      },
      assignBookingCustomers: async (updates) => {
        let changed = 0
        for (const u of updates) {
          const row = bookings.find((b) => b.id === u.bookingId)
          if (row && row.customerId === null) {
            row.customerId = u.customerId
            assigns.push({ kind: 'booking', id: u.bookingId, customerId: u.customerId })
            changed++
          }
        }
        return changed
      },
      assignEventCustomers: async (updates) => {
        let changed = 0
        for (const u of updates) {
          const row = events.find((e) => e.id === u.eventId)
          if (row && row.customerId === null) {
            row.customerId = u.customerId
            assigns.push({ kind: 'event', id: u.eventId, customerId: u.customerId })
            changed++
          }
        }
        return changed
      },
    }
    return { store, bookings, events, customers, assigns }
  }

  it('creates customers, links bookings/events and reports counts', async () => {
    const { store, bookings, events } = memoryStore({
      customers: [],
      bookings: [
        booking({ id: 'b1', contactName: 'ADA', contactPhone: '021 555 1234' }),
        booking({ id: 'b2', notes: 'SPACE HOLD' }),
      ],
      events: [event({ id: 'e1', contactName: 'ADA', contactPhone: '021 555 1234' })],
    })

    const result = await runBookingCustomerMigration(store)

    expect(result).toEqual({
      scannedBookings: 2,
      scannedEvents: 1,
      linkedBookings: 1,
      linkedEvents: 1,
      createdCustomers: 1,
      skippedHolds: 1,
      skippedNoContact: 0,
    })
    expect(bookings.find((b) => b.id === 'b1')?.customerId).toBe('new-1')
    expect(bookings.find((b) => b.id === 'b2')?.customerId).toBeNull()
    expect(events.find((e) => e.id === 'e1')?.customerId).toBe('new-1')
  })

  it('is idempotent: a second run sees nothing left to link and writes nothing', async () => {
    const { store, assigns } = memoryStore({
      customers: [],
      bookings: [booking({ id: 'b1', contactName: 'ADA' })],
      events: [],
    })

    await runBookingCustomerMigration(store)
    const firstCount = assigns.length
    const second = await runBookingCustomerMigration(store)

    expect(assigns.length).toBe(firstCount)
    expect(second).toEqual({
      scannedBookings: 0,
      scannedEvents: 0,
      linkedBookings: 0,
      linkedEvents: 0,
      createdCustomers: 0,
      skippedHolds: 0,
      skippedNoContact: 0,
    })
  })
})

describe('createBookingCustomerStore (Prisma-backed)', () => {
  type StorePrisma = Parameters<typeof createBookingCustomerStore>[0]

  function fakePrisma() {
    const bookingFindMany = vi.fn().mockResolvedValue([
      {
        id: 'b1',
        venueId: 'v1',
        contactName: 'ADA',
        contactPhone: '021 555 1234',
        contactEmail: null,
        notes: null,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
    ])
    const eventFindMany = vi.fn().mockResolvedValue([])
    const customerFindMany = vi.fn().mockResolvedValue([])
    const customerCreate = vi.fn().mockResolvedValue({ id: 'c-new' })
    const customerFindFirst = vi.fn()
    const bookingUpdateMany = vi.fn().mockResolvedValue({ count: 1 })
    const eventUpdateMany = vi.fn().mockResolvedValue({ count: 0 })
    const $transaction = vi.fn(async (ops: Array<Promise<unknown>>) => Promise.all(ops))
    const prisma = {
      booking: { findMany: bookingFindMany, updateMany: bookingUpdateMany },
      event: { findMany: eventFindMany, updateMany: eventUpdateMany },
      customer: { findMany: customerFindMany, create: customerCreate, findFirst: customerFindFirst },
      $transaction,
    } as unknown as StorePrisma
    return {
      prisma,
      bookingFindMany,
      eventFindMany,
      customerFindMany,
      customerCreate,
      bookingUpdateMany,
      $transaction,
    }
  }

  it('queries only NULL customer links and live customers, then stamps conditionally', async () => {
    const {
      prisma,
      bookingFindMany,
      eventFindMany,
      customerFindMany,
      customerCreate,
      bookingUpdateMany,
      $transaction,
    } = fakePrisma()

    const result = await runBookingCustomerMigration(createBookingCustomerStore(prisma))

    expect(bookingFindMany).toHaveBeenCalledWith({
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
    })
    expect(eventFindMany).toHaveBeenCalledWith({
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
    })
    expect(customerFindMany).toHaveBeenCalledWith({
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
    })
    expect(customerCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ venueId: 'v1', name: 'ADA', phoneKey: '0215551234' }),
      select: { id: true },
    })
    expect(result.linkedBookings).toBe(1)
    expect(bookingUpdateMany).toHaveBeenCalledWith({
      where: { id: 'b1', customerId: null },
      data: { customerId: 'c-new' },
    })
    expect($transaction).toHaveBeenCalled()
  })
})
