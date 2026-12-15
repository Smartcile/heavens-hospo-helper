import { describe, expect, it, vi } from 'vitest'

vi.mock('@hospo-ops/db', () => ({ prisma: {} }))

import { isSpaceHold, bookingContactIdentity, eventContactIdentity, hasContactIdentity } from '@/lib/customer-link'
import {
  resolveBookingCustomerId,
  resolveChangedEventCustomer,
  resolveEventCustomerId,
} from '@/lib/customer-link.server'

function makeClient(existing: unknown[] = []) {
  return {
    customer: {
      findMany: vi.fn().mockResolvedValue(existing),
      create: vi.fn().mockResolvedValue({ id: 'new-id' }),
      update: vi.fn().mockResolvedValue({}),
    },
  }
}

describe('customer-link pure helpers', () => {
  it('detects SPACE HOLD notes case-insensitively', () => {
    expect(isSpaceHold('SPACE HOLD')).toBe(true)
    expect(isSpaceHold('space hold — upstairs')).toBe(true)
    expect(isSpaceHold('ALLERGIES')).toBe(false)
    expect(isSpaceHold(null)).toBe(false)
  })

  it('maps booking contact fields onto a customer identity', () => {
    expect(
      bookingContactIdentity({ contactName: 'ADA', contactPhone: '021 555 1234', contactEmail: 'ada@example.com' }),
    ).toEqual({ name: 'ADA', phone: '021 555 1234', email: 'ada@example.com' })
  })

  it('maps event contacts only (never the event title)', () => {
    expect(eventContactIdentity({ contactName: 'ADA', contactEmail: 'ada@example.com', contactPhone: null })).toEqual({
      name: 'ADA',
      email: 'ada@example.com',
      phone: null,
    })
    expect(eventContactIdentity({ contactName: null, contactEmail: null, contactPhone: null })).toEqual({
      name: null,
      email: null,
      phone: null,
    })
  })

  it('reports whether any contact identity exists', () => {
    expect(hasContactIdentity({ name: 'ADA' })).toBe(true)
    expect(hasContactIdentity({ email: 'ada@example.com' })).toBe(true)
    expect(hasContactIdentity({ phone: '0215551234' })).toBe(true)
    expect(hasContactIdentity({ name: '  ', email: '', phone: null })).toBe(false)
  })
})

describe('resolveBookingCustomerId', () => {
  it('links a booking to a matching customer', async () => {
    const client = makeClient([
      { id: 'cust-1', name: 'ADA', emailKey: 'ada@example.com', phoneKey: null },
    ])
    const id = await resolveBookingCustomerId(
      'v1',
      { contactName: 'ADA', contactEmail: 'ada@example.com' },
      client,
    )
    expect(id).toBe('cust-1')
    expect(client.customer.create).not.toHaveBeenCalled()
  })

  it('creates a customer when nothing matches (same phone = same person)', async () => {
    const client = makeClient([])
    const id = await resolveBookingCustomerId(
      'v1',
      { contactName: 'ADA', contactPhone: '+64 21 555 1234' },
      client,
    )
    expect(id).toBe('new-id')
    expect(client.customer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v1',
        name: 'ADA',
        phone: '+64 21 555 1234',
        phoneKey: '0215551234',
      }),
    })
  })

  it('skips SPACE HOLD bookings entirely', async () => {
    const client = makeClient([])
    const id = await resolveBookingCustomerId(
      'v1',
      { contactName: 'JONES', contactPhone: '021 555 1234', notes: 'SPACE HOLD' },
      client,
    )
    expect(id).toBeNull()
    expect(client.customer.findMany).not.toHaveBeenCalled()
    expect(client.customer.create).not.toHaveBeenCalled()
  })

  it('never throws when the customer resolver fails', async () => {
    const client = makeClient([])
    client.customer.findMany.mockRejectedValue(new Error('DB DOWN'))
    const id = await resolveBookingCustomerId('v1', { contactName: 'ADA' }, client)
    expect(id).toBeNull()
  })
})

describe('resolveEventCustomerId', () => {
  it('links an event contact to an existing customer', async () => {
    const client = makeClient([
      { id: 'cust-1', name: 'ADA', emailKey: 'ada@example.com', phoneKey: null },
    ])
    const id = await resolveEventCustomerId(
      'v1',
      { contactName: 'ADA', contactEmail: 'ADA@example.com', contactPhone: null },
      client,
    )
    expect(id).toBe('cust-1')
  })

  it('does nothing for an event with no contact fields', async () => {
    const client = makeClient([])
    const id = await resolveEventCustomerId('v1', { contactName: null, contactEmail: null, contactPhone: null }, client)
    expect(id).toBeNull()
    expect(client.customer.findMany).not.toHaveBeenCalled()
  })

  it('swallows resolver errors', async () => {
    const client = makeClient([])
    client.customer.create.mockRejectedValue(new Error('P2002'))
    const id = await resolveEventCustomerId('v1', { contactEmail: 'ada@example.com' }, client)
    expect(id).toBeNull()
  })
})

describe('resolveChangedEventCustomer', () => {
  const existing = {
    contactName: 'ADA',
    contactEmail: 'ada@example.com',
    contactPhone: null,
    customerId: 'c-old',
  }

  it('returns an empty patch when the effective contact is unchanged', async () => {
    const client = makeClient([])
    const result = await resolveChangedEventCustomer(
      'v1',
      existing,
      { contactName: 'ADA', contactEmail: 'ada@example.com', contactPhone: null },
      client,
    )
    expect(result).toEqual({})
    expect(client.customer.findMany).not.toHaveBeenCalled()
  })

  it('resolves and returns a new link when the contact changed', async () => {
    const client = makeClient([{ id: 'c-new', name: 'ADA', emailKey: 'new@example.com', phoneKey: null }])
    const result = await resolveChangedEventCustomer(
      'v1',
      existing,
      { contactName: 'ADA', contactEmail: 'new@example.com', contactPhone: null },
      client,
    )
    expect(result).toEqual({ customerId: 'c-new' })
  })

  it('keeps the existing link when the resolver fails on a changed contact', async () => {
    const client = makeClient([])
    client.customer.findMany.mockRejectedValue(new Error('DB DOWN'))
    const result = await resolveChangedEventCustomer(
      'v1',
      existing,
      { contactName: 'ADA', contactEmail: 'new@example.com', contactPhone: null },
      client,
    )
    expect(result).toEqual({})
  })

  it('clears the link when the changed contact is genuinely empty', async () => {
    const client = makeClient([])
    const result = await resolveChangedEventCustomer(
      'v1',
      existing,
      { contactName: null, contactEmail: null, contactPhone: null },
      client,
    )
    expect(result).toEqual({ customerId: null })
    expect(client.customer.findMany).not.toHaveBeenCalled()
  })
})
