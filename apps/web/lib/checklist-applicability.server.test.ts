import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    departmentLink: { findMany: vi.fn() },
    staff: { findUnique: vi.fn() },
    checklist: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { applicableChecklistsForStaff } from '@/lib/checklist-applicability.server'

function checklist(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    name: 'OPENING',
    appearFromTime: null,
    activatedOn: null,
    schedules: [],
    events: [],
    allowedOutcomes: [],
    requireOutcomeReason: false,
    multiDay: false,
    departmentId: null,
    excludeFromProgress: false,
    allowPushToTomorrow: false,
    pushAlertAfter: 3,
    tasks: [],
    ...overrides,
  }
}

describe('applicableChecklistsForStaff (#126)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prisma.staff.findUnique.mockResolvedValue({
      outcomeReasonPolicy: 'REQUIRE',
      sections: [],
      positions: [],
    })
    prisma.checklist.findMany.mockResolvedValue([checklist()])
  })

  it('returns the person reason rule from the staff row it already loads', async () => {
    const result = await applicableChecklistsForStaff({
      staffId: 's1',
      venueId: 'v1',
      departmentId: 'd1',
      linkedDepartmentIds: [],
    })

    expect(result.staffReasonPolicy).toBe('REQUIRE')
    // The rule rides on the existing staff read — no third query.
    expect(prisma.staff.findUnique).toHaveBeenCalledTimes(1)
    expect(prisma.staff.findUnique.mock.calls[0][0].select.outcomeReasonPolicy).toBe(true)
    expect(prisma.checklist.findMany).toHaveBeenCalledTimes(1)
    expect(prisma.departmentLink.findMany).not.toHaveBeenCalled()
  })

  it('defaults to INHERIT when the staff row is missing', async () => {
    prisma.staff.findUnique.mockResolvedValue(null)

    const result = await applicableChecklistsForStaff({
      staffId: 'gone',
      venueId: 'v1',
      departmentId: null,
      linkedDepartmentIds: [],
    })

    expect(result.staffReasonPolicy).toBe('INHERIT')
  })
})
