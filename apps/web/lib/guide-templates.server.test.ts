import { beforeEach, describe, expect, it, vi } from 'vitest'

const { db } = vi.hoisted(() => ({
  db: {
    venue: { findMany: vi.fn() },
    supplier: { findMany: vi.fn() },
    service: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: db }))
vi.mock('@/lib/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/utils')>()
  return { ...actual, getTodayDate: vi.fn(() => new Date('2026-12-30T00:00:00.000Z')) }
})

import { loadGuideTemplateContext, loadGuideTemplateContexts, summariseVenueHours } from './guide-templates.server'

describe('summariseVenueHours', () => {
  it('groups matching weekdays into a range and lists each window', () => {
    const weekdays = [1, 2, 3, 4, 5].flatMap((dayOfWeek) => [
      { dayOfWeek, startTime: '11:30', endTime: '14:30' },
      { dayOfWeek, startTime: '17:00', endTime: '21:00' },
    ])
    expect(summariseVenueHours([{ slots: weekdays }])).toBe(
      'MON–FRI 11:30–14:30, 17:00–21:00',
    )
  })

  it('merges overlapping windows and keeps differing days separate', () => {
    const services = [
      {
        slots: [
          { dayOfWeek: 5, startTime: '17:00', endTime: '21:00' },
          { dayOfWeek: 5, startTime: '16:00', endTime: '19:00' },
          { dayOfWeek: 6, startTime: '10:00', endTime: '15:00' },
          { dayOfWeek: 0, startTime: '10:00', endTime: '15:00' },
        ],
      },
    ]
    expect(summariseVenueHours(services)).toBe('FRI 16:00–21:00; SAT–SUN 10:00–15:00')
  })

  it('does not merge days across a closed day with the same windows', () => {
    const slots = [
      { dayOfWeek: 1, startTime: '11:30', endTime: '14:30' },
      { dayOfWeek: 3, startTime: '11:30', endTime: '14:30' },
    ]
    expect(summariseVenueHours([{ slots }])).toBe(
      'MON 11:30–14:30; WED 11:30–14:30',
    )
  })

  it('keeps open MON separate from open WED–SUN when TUE is closed', () => {
    const slots = [1, 3, 4, 5, 6, 0].map((dayOfWeek) => ({
      dayOfWeek,
      startTime: '11:30',
      endTime: '14:30',
    }))
    expect(summariseVenueHours([{ slots }])).toBe(
      'MON 11:30–14:30; WED–SUN 11:30–14:30',
    )
  })

  it('does not wrap SUN and MON into a MON–SUN range', () => {
    const slots = [
      { dayOfWeek: 0, startTime: '10:00', endTime: '15:00' },
      { dayOfWeek: 1, startTime: '10:00', endTime: '15:00' },
    ]
    const result = summariseVenueHours([{ slots }])
    expect(result).toBe('MON 10:00–15:00; SUN 10:00–15:00')
    expect(result).not.toContain('TUE')
  })

  it('returns null when there are no usable service slots', () => {
    expect(summariseVenueHours([])).toBeNull()
    expect(summariseVenueHours([{ slots: [] }])).toBeNull()
    expect(
      summariseVenueHours([{ slots: [{ dayOfWeek: 1, startTime: '18:00', endTime: '17:00' }] }]),
    ).toBeNull()
  })
})

describe('loadGuideTemplateContexts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.venue.findMany.mockResolvedValue([
      { id: 'v1', name: 'HARBOUR KITCHEN', address: '1 QUAY ST', brandEmail: 'hi@harbour.example', timezone: 'Pacific/Auckland' },
    ])
    db.supplier.findMany.mockResolvedValue([
      {
        id: 'sup-1',
        venueId: 'v1',
        dropOffGuideId: 'g1',
        name: 'AKARANA COLLECTION',
        contact: 'SUPPLIER CONTACT',
        email: 'orders@supplier.example',
        phone: '09 555 0100',
        repName: 'REP NAME',
        repRole: 'OPS',
        repEmail: 'rep@supplier.example',
        repPhone: '021 555 0200',
      },
      {
        // Same guide id but an OTHER venue — must never leak into v1's context.
        id: 'sup-other-venue',
        venueId: 'v2',
        dropOffGuideId: 'g1',
        name: 'LEAKED SUPPLIER',
        contact: null,
        email: null,
        phone: null,
        repName: null,
        repRole: null,
        repEmail: null,
        repPhone: null,
      },
    ])
    db.service.findMany.mockResolvedValue([
      {
        venueId: 'v1',
        slots: [
          { dayOfWeek: 1, startTime: '11:30', endTime: '14:30' },
          { dayOfWeek: 2, startTime: '11:30', endTime: '14:30' },
        ],
      },
    ])
  })

  it('builds the venue, hours, linked suppliers and venue-local date context', async () => {
    const map = await loadGuideTemplateContexts([{ guideId: 'g1', venueId: 'v1' }])
    const ctx = map.get('g1')

    expect(ctx).toEqual({
      venue: {
        name: 'HARBOUR KITCHEN',
        address: '1 QUAY ST',
        email: 'hi@harbour.example',
        hours: 'MON–TUE 11:30–14:30',
      },
      suppliers: [
        {
          id: 'sup-1',
          name: 'AKARANA COLLECTION',
          contact: 'SUPPLIER CONTACT',
          email: 'orders@supplier.example',
          phone: '09 555 0100',
          repName: 'REP NAME',
          repRole: 'OPS',
          repEmail: 'rep@supplier.example',
          repPhone: '021 555 0200',
        },
      ],
      today: '2026-12-30',
    })
    expect(db.venue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['v1'] }, deletedAt: null },
      }),
    )
    expect(db.supplier.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { dropOffGuideId: { in: ['g1'] }, deletedAt: null },
      }),
    )
    expect(db.service.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: { in: ['v1'] }, isActive: true, deletedAt: null },
      }),
    )
  })

  it('returns no supplier data when the guide has no linked suppliers', async () => {
    db.supplier.findMany.mockResolvedValue([])
    const ctx = await loadGuideTemplateContext('g1', 'v1')
    expect(ctx?.suppliers).toEqual([])
  })

  it('skips all queries when there are no template guides', async () => {
    const map = await loadGuideTemplateContexts([])
    expect(map.size).toBe(0)
    expect(db.venue.findMany).not.toHaveBeenCalled()
    expect(db.supplier.findMany).not.toHaveBeenCalled()
    expect(db.service.findMany).not.toHaveBeenCalled()
  })

  it('leaves hours null when the venue has no active services', async () => {
    db.service.findMany.mockResolvedValue([])
    const ctx = await loadGuideTemplateContext('g1', 'v1')
    expect(ctx?.venue.hours).toBeNull()
  })
})
