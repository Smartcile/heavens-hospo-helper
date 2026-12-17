import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@hospo-ops/db', () => ({
  prisma: { service: { findMany: vi.fn() } },
}))

import { prisma } from '@hospo-ops/db'
import { loadVenueServiceWindows } from './service-windows.server'

const serviceMock = prisma.service as unknown as { findMany: ReturnType<typeof vi.fn> }

const TUESDAY = '2026-12-15'

function serviceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'svc-1',
    venueId: 'v1',
    name: 'DINNER',
    sortOrder: 0,
    slots: [],
    exceptions: [],
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  serviceMock.findMany.mockResolvedValue([])
})

describe('loadVenueServiceWindows (#495)', () => {
  it('reads active, non-deleted services for the venue with slots and exceptions', async () => {
    await loadVenueServiceWindows('v1', TUESDAY)
    expect(serviceMock.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', isActive: true, deletedAt: null },
      include: { slots: true, exceptions: true },
      orderBy: { sortOrder: 'asc' },
    })
  })

  it('merges the weekly slots for the date across active services', async () => {
    serviceMock.findMany.mockResolvedValue([
      serviceRow({
        name: 'LUNCH',
        slots: [{ dayOfWeek: 2, startTime: '11:30', endTime: '14:30' }],
      }),
      serviceRow({
        id: 'svc-2',
        name: 'DINNER',
        slots: [{ dayOfWeek: 2, startTime: '17:00', endTime: '21:00' }],
      }),
    ])
    await expect(loadVenueServiceWindows('v1', TUESDAY)).resolves.toEqual({
      configured: true,
      windows: [
        { startMins: 690, endMins: 870, names: ['LUNCH'] },
        { startMins: 1020, endMins: 1260, names: ['DINNER'] },
      ],
    })
  })

  it('returns configured with no windows for a closed date exception', async () => {
    serviceMock.findMany.mockResolvedValue([
      serviceRow({
        slots: [{ dayOfWeek: 2, startTime: '17:00', endTime: '21:00' }],
        exceptions: [
          {
            date: new Date('2026-12-15T00:00:00.000Z'),
            closed: true,
            startTime: null,
            endTime: null,
          },
        ],
      }),
    ])
    await expect(loadVenueServiceWindows('v1', TUESDAY)).resolves.toEqual({
      configured: true,
      windows: [],
    })
  })

  it('applies a time-override exception in place of the weekly slot', async () => {
    serviceMock.findMany.mockResolvedValue([
      serviceRow({
        slots: [{ dayOfWeek: 2, startTime: '17:00', endTime: '21:00' }],
        exceptions: [
          {
            date: new Date('2026-12-15T00:00:00.000Z'),
            closed: false,
            startTime: '18:00',
            endTime: '22:30',
          },
        ],
      }),
    ])
    await expect(loadVenueServiceWindows('v1', TUESDAY)).resolves.toEqual({
      configured: true,
      windows: [{ startMins: 1080, endMins: 1350, names: ['DINNER'] }],
    })
  })

  it('reports not configured when the venue has no services or only slot-less services', async () => {
    await expect(loadVenueServiceWindows('v1', TUESDAY)).resolves.toEqual({
      configured: false,
      windows: [],
    })
    serviceMock.findMany.mockResolvedValue([serviceRow({ slots: [], exceptions: [] })])
    await expect(loadVenueServiceWindows('v1', TUESDAY)).resolves.toEqual({
      configured: false,
      windows: [],
    })
  })

  it('treats a service with only an exception as configured', async () => {
    serviceMock.findMany.mockResolvedValue([
      serviceRow({
        exceptions: [
          {
            date: new Date('2026-12-15T00:00:00.000Z'),
            closed: false,
            startTime: '10:00',
            endTime: '12:00',
          },
        ],
      }),
    ])
    await expect(loadVenueServiceWindows('v1', TUESDAY)).resolves.toEqual({
      configured: true,
      windows: [{ startMins: 600, endMins: 720, names: ['DINNER'] }],
    })
  })
})
