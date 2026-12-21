import { describe, expect, it } from 'vitest'
import {
  isFeedbackLinkMethod,
  linkKindLabel,
  suggestFeedbackLinks,
} from '@/lib/feedback-links'

describe('feedback link suggestions', () => {
  it('requires an email or phone key', () => {
    expect(
      suggestFeedbackLinks({
        current: { authorEmail: null, authorPhone: null },
        customers: [{ id: 'c1', name: 'Jane Doe', email: 'jane@example.com' }],
      }),
    ).toEqual([])
    expect(
      suggestFeedbackLinks({
        current: { authorEmail: 'not-an-email', authorPhone: '123' },
        customers: [{ id: 'c1', name: 'Jane Doe', email: 'jane@example.com', phone: '0215551234' }],
      }),
    ).toEqual([])
  })

  it('never matches on the author name alone', () => {
    const result = suggestFeedbackLinks({
      current: { authorEmail: null, authorPhone: null, customerId: null },
      customers: [
        { id: 'c1', name: 'JOHN', email: null, phone: null },
        { id: 'c2', name: 'John Smith', email: 'john@example.com', phone: null },
      ],
    })
    expect(result).toEqual([])
  })

  it('suggests customers, bookings, events and orders by normalised email/phone', () => {
    const result = suggestFeedbackLinks({
      current: { authorEmail: 'JANE@example.com', authorPhone: '021 555 1234' },
      customers: [
        { id: 'c1', name: 'Jane Smith', emailKey: 'jane@example.com', phoneKey: null },
        { id: 'c2', name: 'Other Person', emailKey: 'other@example.com', phone: null },
      ],
      bookings: [
        {
          id: 'b1',
          contactName: 'Jane Smith',
          email: 'jane@example.com',
          phone: null,
          date: '2026-12-01',
        },
        { id: 'b2', contactName: 'Jane Smith', email: null, phone: null, date: '2026-12-02' },
      ],
      events: [
        {
          id: 'e1',
          name: 'Christmas Party',
          email: null,
          phone: '+64 21 555 1234',
          eventDate: '2026-12-15',
        },
      ],
      orders: [
        {
          id: 'o1',
          orderNumber: '1001',
          customerName: 'Jane Smith',
          phone: '021-555-1234',
          serviceDate: '2026-12-03',
        },
      ],
    })

    expect(result.map((s) => `${s.kind}:${s.id}`)).toEqual([
      'CUSTOMER:c1',
      'BOOKING:b1',
      'EVENT:e1',
      'WOO_ORDER:o1',
    ])
    expect(result[0]).toMatchObject({ method: 'EMAIL', confidence: 'HIGH', label: 'Jane Smith' })
    expect(result[1]).toMatchObject({ method: 'EMAIL', confidence: 'HIGH', label: '2026-12-01 · Jane Smith' })
    expect(result[2]).toMatchObject({ method: 'PHONE', confidence: 'MEDIUM' })
    expect(result[3]).toMatchObject({ method: 'PHONE', confidence: 'MEDIUM', label: '#1001 · Jane Smith' })
    // b2 has no contact keys at all, even though the name matches.
    expect(result.some((s) => s.id === 'b2')).toBe(false)
  })

  it('skips already-linked targets and collapses duplicate matches', () => {
    const result = suggestFeedbackLinks({
      current: {
        authorEmail: 'jane@example.com',
        customerId: 'c1',
        bookingId: null,
        eventId: null,
        wooOrderId: null,
      },
      customers: [{ id: 'c1', name: 'Jane', emailKey: 'jane@example.com' }],
      bookings: [
        { id: 'b1', email: 'jane@example.com', date: '2026-12-01' },
        { id: 'b1', email: 'jane@example.com', date: '2026-12-01' },
      ],
    })
    expect(result.map((s) => `${s.kind}:${s.id}`)).toEqual(['BOOKING:b1'])
  })

  it('respects the limit and validates link methods/labels', () => {
    const customers = Array.from({ length: 5 }, (_, i) => ({
      id: `c${i + 1}`,
      name: `Person ${i + 1}`,
      emailKey: 'shared@example.com',
    }))
    const result = suggestFeedbackLinks({
      current: { authorEmail: 'shared@example.com' },
      customers,
      limit: 2,
    })
    expect(result).toHaveLength(2)
    expect(isFeedbackLinkMethod('EMAIL')).toBe(true)
    expect(isFeedbackLinkMethod('PHONE')).toBe(true)
    expect(isFeedbackLinkMethod('MANUAL')).toBe(true)
    expect(isFeedbackLinkMethod('NAME')).toBe(false)
    expect(linkKindLabel('WOO_ORDER')).toBe('WOO ORDER')
    expect(linkKindLabel('CUSTOMER')).toBe('CUSTOMER')
  })
})
