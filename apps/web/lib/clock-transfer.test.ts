import { describe, expect, it } from 'vitest'
import {
  buildClockPositionEdit,
  buildClockTransferWrites,
  CLOCK_TRANSFER_REASON_MAX_LENGTH,
  clockSessionDateKey,
  evaluateClockTransfer,
  isClockPositionAvailableAtVenue,
  isLiveStaffSharePair,
  shouldResetApproval,
  staffShareLinkedVenueIds,
  type ClockTransferEvaluationInput,
} from './clock-transfer'

function input(over: Partial<ClockTransferEvaluationInput> = {}): ClockTransferEvaluationInput {
  return {
    clock: {
      venueId: 'v1',
      isActive: false,
      clockOut: new Date('2026-12-14T17:00:00Z'),
      source: 'WORKER',
      swiftPosClockId: null,
      approvalStatus: 'PENDING',
      positionId: 'p1',
    },
    staff: {
      deletedAt: null,
      workProfile: 'OPERATIONAL',
      hasDestinationAccess: true,
    },
    toVenueId: 'v2',
    destination: {
      id: 'v2',
      name: 'Events',
      isActive: true,
      deletedAt: null,
    },
    sourceVenueName: 'Eatery',
    sameSwiftPosFamily: false,
    staffSharePair: true,
    duplicateAtDestination: false,
    closedPeriod: { source: false, destination: false },
    ...over,
  }
}

describe('clock transfer eligibility', () => {
  it('allows a completed linked transfer with no blockers', () => {
    const result = evaluateClockTransfer(input())
    expect(result.blockers).toEqual([])
    expect(result.linkedDestination).toBe(true)
    expect(result.approvalReset).toBe(false)
  })

  it('treats a same live shared SwiftPOS family as a linked destination', () => {
    const result = evaluateClockTransfer(
      input({ sameSwiftPosFamily: true, staffSharePair: false }),
    )
    expect(result.blockers).toEqual([])
    expect(result.linkedDestination).toBe(true)
  })

  it('blocks active or uncommitted clock sessions', () => {
    for (const clock of [
      { ...input().clock, isActive: true },
      { ...input().clock, clockOut: null },
    ]) {
      const result = evaluateClockTransfer(input({ clock }))
      expect(result.blockers.map((b) => b.code)).toContain('SESSION_NOT_COMPLETED')
    }
  })

  it('blocks deleted staff, ADMIN_ONLY staff and staff without destination access', () => {
    expect(
      evaluateClockTransfer(input({ staff: { ...input().staff, deletedAt: new Date() } })).blockers,
    ).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'STAFF_DELETED' })]))
    expect(
      evaluateClockTransfer(
        input({ staff: { ...input().staff, workProfile: 'ADMIN_ONLY' } }),
      ).blockers,
    ).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'STAFF_NOT_OPERATIONAL' })]))
    expect(
      evaluateClockTransfer(
        input({ staff: { ...input().staff, hasDestinationAccess: false } }),
      ).blockers,
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'STAFF_NO_DESTINATION_ACCESS' })]),
    )
  })

  it('allows inactive-but-not-deleted staff', () => {
    // Only soft-deleted or ADMIN_ONLY staff block; an inactive operational
    // person can still have a completed clock moved.
    const result = evaluateClockTransfer(
      input({ staff: { ...input().staff, isActive: false, deletedAt: null } }),
    )
    expect(result.blockers).toEqual([])
  })

  it('blocks same, unknown, deleted or inactive destinations', () => {
    expect(
      evaluateClockTransfer(input({ toVenueId: 'v1' })).blockers,
    ).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'DESTINATION_SAME_AS_SOURCE' })]))
    expect(evaluateClockTransfer(input({ destination: null })).blockers).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'DESTINATION_NOT_LIVE' })]),
    )
    expect(
      evaluateClockTransfer(input({ destination: { ...input().destination!, deletedAt: new Date() } }))
        .blockers,
    ).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'DESTINATION_NOT_LIVE' })]))
    expect(
      evaluateClockTransfer(
        input({ destination: { ...input().destination!, isActive: false } }),
      ).blockers,
    ).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'DESTINATION_NOT_LIVE' })]))
  })

  it('blocks unlinked destinations with a clear message', () => {
    const result = evaluateClockTransfer(
      input({ sameSwiftPosFamily: false, staffSharePair: false }),
    )
    expect(result.linkedDestination).toBe(false)
    expect(result.blockers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'DESTINATION_NOT_LINKED',
          message: expect.stringContaining('NOT LINKED'),
        }),
      ]),
    )
  })

  it('blocks SwiftPOS transfers outside the same live shared SwiftPOS family', () => {
    const blocked = evaluateClockTransfer(
      input({
        clock: { ...input().clock, source: 'SWIFTPOS', swiftPosClockId: 'guid-1' },
        sameSwiftPosFamily: false,
        staffSharePair: true,
      }),
    )
    expect(blocked.blockers.map((b) => b.code)).toContain('SWIFTPOS_CROSS_FAMILY')
    const allowed = evaluateClockTransfer(
      input({
        clock: { ...input().clock, source: 'SWIFTPOS', swiftPosClockId: 'guid-1' },
        sameSwiftPosFamily: true,
      }),
    )
    expect(allowed.blockers).toEqual([])
  })

  it('reports a duplicate SwiftPOS key at the destination', () => {
    const result = evaluateClockTransfer(input({ duplicateAtDestination: true }))
    expect(result.blockers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'DUPLICATE_CLOCK',
          message: 'CLOCK ALREADY EXISTS AT EVENTS',
        }),
      ]),
    )
  })

  it('blocks closed pay periods at source and destination (including PAID)', () => {
    const closed = input({ closedPeriod: { source: true, destination: true } })
    const result = evaluateClockTransfer(closed)
    const closedBlockers = result.blockers.filter((b) => b.code === 'PAY_PERIOD_CLOSED')
    expect(closedBlockers).toHaveLength(2)
    expect(closedBlockers.map((b) => b.message)).toEqual([
      'PAY PERIOD IS CLOSED AT EATERY — THIS CLOCK CANNOT BE TRANSFERRED',
      'PAY PERIOD IS CLOSED AT EVENTS — THIS CLOCK CANNOT BE TRANSFERRED',
    ])
  })

  it('flags APPROVED and REJECTED sessions for approval reset, PENDING untouched', () => {
    expect(
      evaluateClockTransfer(input({ clock: { ...input().clock, approvalStatus: 'APPROVED' } }))
        .approvalReset,
    ).toBe(true)
    expect(
      evaluateClockTransfer(input({ clock: { ...input().clock, approvalStatus: 'REJECTED' } }))
        .approvalReset,
    ).toBe(true)
    expect(evaluateClockTransfer(input()).approvalReset).toBe(false)
  })
})

describe('staff-sharing pair rule', () => {
  it('links the home venue with a live shared extra venue in either direction', () => {
    expect(
      isLiveStaffSharePair({
        homeVenueId: 'v1',
        sharedVenueIds: ['v2'],
        sourceVenueId: 'v1',
        destinationVenueId: 'v2',
      }),
    ).toBe(true)
    expect(
      isLiveStaffSharePair({
        homeVenueId: 'v2',
        sharedVenueIds: ['v1'],
        sourceVenueId: 'v1',
        destinationVenueId: 'v2',
      }),
    ).toBe(true)
    // From a shared extra venue only the home venue pairs; another extra venue does not.
    expect(
      staffShareLinkedVenueIds({
        homeVenueId: 'v3',
        sharedVenueIds: ['v1', 'v2'],
        sourceVenueId: 'v1',
      }),
    ).toEqual(['v3'])
    expect(
      isLiveStaffSharePair({
        homeVenueId: 'v3',
        sharedVenueIds: ['v1', 'v2'],
        sourceVenueId: 'v1',
        destinationVenueId: 'v2',
      }),
    ).toBe(false)
    expect(
      isLiveStaffSharePair({
        homeVenueId: 'v1',
        sharedVenueIds: ['v2'],
        sourceVenueId: 'v1',
        destinationVenueId: 'v1',
      }),
    ).toBe(false)
  })
})

describe('clock transfer writes + audit builder', () => {
  it('moves only venueId/positionId and writes venue + position audit rows', () => {
    const writes = buildClockTransferWrites({
      clock: { venueId: 'v1', positionId: 'p1', approvalStatus: 'PENDING' },
      toVenueId: 'v2',
      nextPositionId: 'p2',
      reason: null,
    })
    expect(writes.update).toEqual({ venueId: 'v2', positionId: 'p2' })
    expect(Object.keys(writes.update).sort()).toEqual(['positionId', 'venueId'])
    expect(writes.approvalReset).toBe(false)
    expect(writes.positionChanged).toBe(true)
    expect(writes.audit).toEqual([
      { field: 'venueId', oldValue: 'v1', newValue: 'v2' },
      { field: 'positionId', oldValue: 'p1', newValue: 'p2' },
    ])
  })

  it('records a fallback-to-no-position change and skips unchanged positions', () => {
    const cleared = buildClockTransferWrites({
      clock: { venueId: 'v1', positionId: 'p1', approvalStatus: 'PENDING' },
      toVenueId: 'v2',
      nextPositionId: null,
    })
    expect(cleared.update.positionId).toBeNull()
    expect(cleared.positionChanged).toBe(true)
    expect(cleared.audit).toContainEqual({ field: 'positionId', oldValue: 'p1', newValue: '' })

    const unchanged = buildClockTransferWrites({
      clock: { venueId: 'v1', positionId: 'p1', approvalStatus: 'PENDING' },
      toVenueId: 'v2',
      nextPositionId: 'p1',
    })
    expect(unchanged.positionChanged).toBe(false)
    expect(unchanged.audit.some((row) => row.field === 'positionId')).toBe(false)
  })

  it('resets APPROVED/REJECTED to PENDING, clears approver fields and audits old status + reason', () => {
    const writes = buildClockTransferWrites({
      clock: { venueId: 'v1', positionId: 'p1', approvalStatus: 'APPROVED' },
      toVenueId: 'v2',
      nextPositionId: 'p2',
      reason: '  WRONG VENUE  ',
    })
    expect(writes.approvalReset).toBe(true)
    expect(writes.update).toEqual({
      venueId: 'v2',
      positionId: 'p2',
      approvalStatus: 'PENDING',
      approvedById: null,
      approvedAt: null,
      rejectedReason: null,
    })
    expect(writes.audit).toEqual([
      { field: 'venueId', oldValue: 'v1', newValue: 'v2' },
      { field: 'positionId', oldValue: 'p1', newValue: 'p2' },
      { field: 'approvalStatus', oldValue: 'APPROVED', newValue: 'PENDING' },
      { field: 'venueTransferReason', oldValue: null, newValue: 'WRONG VENUE' },
    ])
  })

  it('resets REJECTED and ignores a blank reason', () => {
    const writes = buildClockTransferWrites({
      clock: { venueId: 'v1', positionId: null, approvalStatus: 'REJECTED' },
      toVenueId: 'v2',
      nextPositionId: null,
      reason: '   ',
    })
    expect(writes.update).toEqual({
      venueId: 'v2',
      positionId: null,
      approvalStatus: 'PENDING',
      approvedById: null,
      approvedAt: null,
      rejectedReason: null,
    })
    expect(writes.audit.some((row) => row.field === 'venueTransferReason')).toBe(false)
    expect(writes.audit).toContainEqual({
      field: 'approvalStatus',
      oldValue: 'REJECTED',
      newValue: 'PENDING',
    })
  })

  it('caps the transfer reason at 500 characters before storing it', () => {
    const writes = buildClockTransferWrites({
      clock: { venueId: 'v1', positionId: null, approvalStatus: 'PENDING' },
      toVenueId: 'v2',
      nextPositionId: null,
      reason: `  ${'X'.repeat(600)}  `,
    })
    expect(CLOCK_TRANSFER_REASON_MAX_LENGTH).toBe(500)
    expect(writes.audit).toContainEqual({
      field: 'venueTransferReason',
      oldValue: null,
      newValue: 'X'.repeat(500),
    })
  })

  it('never includes staff, times, breaks, note, source or SwiftPOS fields in the update', () => {
    const writes = buildClockTransferWrites({
      clock: { venueId: 'v1', positionId: 'p1', approvalStatus: 'APPROVED' },
      toVenueId: 'v2',
      nextPositionId: 'p2',
    })
    for (const forbidden of [
      'staffId',
      'clockIn',
      'clockOut',
      'breaksMinutes',
      'note',
      'source',
      'swiftPosClockId',
      'swiftPosLocationId',
      'swiftPosLocationName',
      'isActive',
    ]) {
      expect(writes.update).not.toHaveProperty(forbidden)
    }
  })
})

describe('clock edit helpers (#580)', () => {
  it('only accepts active, non-deleted positions owned by the venue', () => {
    expect(
      isClockPositionAvailableAtVenue(
        { venueId: 'v2', isActive: true, deletedAt: null },
        'v2',
      ),
    ).toBe(true)
    expect(
      isClockPositionAvailableAtVenue(
        { venueId: 'v2', isActive: true, deletedAt: null },
        'v1',
      ),
    ).toBe(false)
    expect(
      isClockPositionAvailableAtVenue(
        { venueId: 'v2', isActive: false, deletedAt: null },
        'v2',
      ),
    ).toBe(false)
    expect(
      isClockPositionAvailableAtVenue(
        { venueId: 'v2', isActive: true, deletedAt: new Date() },
        'v2',
      ),
    ).toBe(false)
    expect(isClockPositionAvailableAtVenue(null, 'v2')).toBe(false)
  })

  it('builds the audit row for a changed role and nothing for a no-op', () => {
    expect(
      buildClockPositionEdit({ currentPositionId: 'p1', nextPositionId: 'p2' }),
    ).toEqual({
      positionId: 'p2',
      changed: true,
      audit: { field: 'positionId', oldValue: 'p1', newValue: 'p2' },
    })
    expect(
      buildClockPositionEdit({ currentPositionId: 'p1', nextPositionId: null }),
    ).toEqual({
      positionId: null,
      changed: true,
      audit: { field: 'positionId', oldValue: 'p1', newValue: '' },
    })
    expect(
      buildClockPositionEdit({ currentPositionId: null, nextPositionId: 'p2' }),
    ).toEqual({
      positionId: 'p2',
      changed: true,
      audit: { field: 'positionId', oldValue: '', newValue: 'p2' },
    })
    expect(
      buildClockPositionEdit({ currentPositionId: 'p1', nextPositionId: 'p1' }),
    ).toEqual({ positionId: 'p1', changed: false, audit: null })
    expect(
      buildClockPositionEdit({ currentPositionId: null, nextPositionId: null }),
    ).toEqual({ positionId: null, changed: false, audit: null })
  })
})

describe('helpers', () => {
  it('only resets APPROVED and REJECTED approvals', () => {
    expect(shouldResetApproval('APPROVED')).toBe(true)
    expect(shouldResetApproval('REJECTED')).toBe(true)
    expect(shouldResetApproval('PENDING')).toBe(false)
    expect(shouldResetApproval('OTHER')).toBe(false)
  })

  it('computes the session date in the venue timezone', () => {
    expect(clockSessionDateKey('2026-12-15T19:00:00.000Z', 'Pacific/Auckland')).toBe('2026-12-16')
    expect(clockSessionDateKey(new Date('2026-12-15T19:00:00.000Z'), 'UTC')).toBe('2026-12-15')
  })
})
