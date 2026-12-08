import { describe, expect, it } from 'vitest'
import {
  describePlateStatus,
  describeRequestStatus,
  nextPlateFromApproval,
  normaliseStaffAreaInput,
  normaliseStaffAreaName,
  plateMoveError,
  platesInArea,
  plateSubmissionError,
  requestKind,
  requiresChangeReason,
  reviewTransitionError,
  sortStaffPlateRequests,
  staffAreaNameError,
  validateReviewAction,
} from './staff-parking'

const ACTIVE = [
  { id: 'p1', plate: 'ABC123', status: 'ACTIVE', staffParkingAreaId: 'a1', areaName: 'BACK LOT' },
]

describe('requiresChangeReason', () => {
  it('needs no reason for the first plate', () => {
    expect(requiresChangeReason(0)).toBe(false)
    expect(requiresChangeReason(1)).toBe(true)
  })
})

describe('plateSubmissionError', () => {
  it('validates the plate', () => {
    expect(
      plateSubmissionError({ plate: '', activePlates: [], staffId: 's1', staffParkingAreaId: 'a1' }),
    ).toContain('1–6')
    expect(
      plateSubmissionError({
        plate: 'TOOLONG',
        activePlates: [],
        staffId: 's1',
        staffParkingAreaId: 'a1',
      }),
    ).toContain('1–6')
  })

  it('rejects a duplicate on the same person and names the existing area', () => {
    expect(
      plateSubmissionError({
        plate: 'abc123',
        activePlates: ACTIVE,
        staffId: 's1',
        staffParkingAreaId: 'a2',
        reason: 'x',
      }),
    ).toBe('THAT PLATE IS ALREADY ON YOUR LIST IN BACK LOT')
  })

  it('rejects a plate already waiting for approval in any area', () => {
    expect(
      plateSubmissionError({
        plate: 'XYZ9',
        activePlates: [],
        pendingPlates: [
          { plate: 'xyz9', staffParkingAreaId: 'a2', areaName: 'BASEMENT' },
        ],
        staffId: 's1',
        staffParkingAreaId: 'a1',
      }),
    ).toBe('THIS PLATE IS ALREADY WAITING FOR APPROVAL IN BASEMENT')
  })

  it('rejects a plate held by another staff member in any area', () => {
    expect(
      plateSubmissionError({
        plate: 'XYZ9',
        activePlates: [],
        otherOwners: [{ staffId: 's2', plate: 'XYZ9' }],
        staffId: 's1',
        staffParkingAreaId: 'a1',
      }),
    ).toBe('THAT PLATE IS ALREADY REGISTERED TO ANOTHER STAFF MEMBER')
  })

  it('allows a different plate in a second area without a reason', () => {
    expect(
      plateSubmissionError({
        plate: 'XYZ9',
        activePlates: ACTIVE,
        staffId: 's1',
        staffParkingAreaId: 'a2',
      }),
    ).toBeNull()
  })

  it('requires a note once the person already has a plate in the target area', () => {
    expect(
      plateSubmissionError({
        plate: 'XYZ9',
        activePlates: ACTIVE,
        staffId: 's1',
        staffParkingAreaId: 'a1',
      }),
    ).toBe('ADD A NOTE TO EXPLAIN THIS CHANGE')
    expect(
      plateSubmissionError({
        plate: 'XYZ9',
        activePlates: ACTIVE,
        staffId: 's1',
        staffParkingAreaId: 'a1',
        reason: 'new car',
      }),
    ).toBeNull()
  })

  it('caps the note length', () => {
    expect(
      plateSubmissionError({
        plate: 'XYZ9',
        activePlates: [],
        staffId: 's1',
        staffParkingAreaId: 'a1',
        reason: 'x'.repeat(501),
      }),
    ).toContain('500')
  })
})

describe('platesInArea', () => {
  it('filters by area id', () => {
    const rows = [
      { id: 'p1', staffParkingAreaId: 'a1' },
      { id: 'p2', staffParkingAreaId: 'a2' },
      { id: 'p3', staffParkingAreaId: null },
    ]
    expect(platesInArea(rows, 'a1').map((row) => row.id)).toEqual(['p1'])
  })
})

describe('plateMoveError', () => {
  const target = { id: 'a2', venueId: 'v1', isActive: true, deletedAt: null }

  it('404s an unknown or cross-venue area', () => {
    expect(
      plateMoveError({
        plateVenueId: 'v1',
        currentAreaId: 'a1',
        targetAreaId: 'a2',
        targetArea: null,
        duplicateInTarget: false,
      }),
    ).toEqual({ status: 404, error: 'PARKING AREA NOT FOUND' })
    expect(
      plateMoveError({
        plateVenueId: 'v1',
        currentAreaId: 'a1',
        targetAreaId: 'a2',
        targetArea: { ...target, venueId: 'v9' },
        duplicateInTarget: false,
      })?.status,
    ).toBe(404)
  })

  it('refuses an inactive area', () => {
    expect(
      plateMoveError({
        plateVenueId: 'v1',
        currentAreaId: 'a1',
        targetAreaId: 'a2',
        targetArea: { ...target, isActive: false },
        duplicateInTarget: false,
      }),
    ).toEqual({ status: 422, error: 'PARKING AREA IS NOT ACTIVE' })
  })

  it('refuses the area the plate is already in', () => {
    expect(
      plateMoveError({
        plateVenueId: 'v1',
        currentAreaId: 'a2',
        targetAreaId: 'a2',
        targetArea: target,
        duplicateInTarget: false,
      }),
    ).toEqual({ status: 422, error: 'THIS PLATE IS ALREADY IN THAT AREA' })
  })

  it('409s when the plate is already active or pending in the target area', () => {
    expect(
      plateMoveError({
        plateVenueId: 'v1',
        currentAreaId: 'a1',
        targetAreaId: 'a2',
        targetArea: target,
        duplicateInTarget: true,
      }),
    ).toEqual({ status: 409, error: 'THAT PLATE IS ALREADY ACTIVE OR PENDING IN THAT AREA' })
  })

  it('allows a valid move', () => {
    expect(
      plateMoveError({
        plateVenueId: 'v1',
        currentAreaId: 'a1',
        targetAreaId: 'a2',
        targetArea: target,
        duplicateInTarget: false,
      }),
    ).toBeNull()
  })
})

describe('staff area input', () => {
  it('uppercases the name and defaults the rest', () => {
    const parsed = normaliseStaffAreaInput({ name: '  back   lot ', notes: ' rear ' })
    expect(parsed).toEqual({
      ok: true,
      value: { name: 'BACK LOT', notes: 'rear', isActive: true, sortOrder: 0 },
    })
  })

  it('validates the name', () => {
    expect(normaliseStaffAreaName('  back lot ')).toBe('BACK LOT')
    expect(staffAreaNameError('  ')).toContain('NAME')
    expect(staffAreaNameError('X'.repeat(61))).toContain('60')
    expect(staffAreaNameError('BACK LOT')).toBeNull()
  })

  it('caps the notes and rounds the sort order', () => {
    expect(
      normaliseStaffAreaInput({ name: 'BACK LOT', notes: 'x'.repeat(501) }),
    ).toMatchObject({ ok: false })
    const parsed = normaliseStaffAreaInput({
      name: 'BACK LOT',
      sortOrder: '2.6',
      isActive: false,
    })
    expect(parsed).toMatchObject({
      ok: true,
      value: { sortOrder: 3, isActive: false },
    })
  })
})

describe('review rules', () => {
  it('accepts only APPROVE / REJECT', () => {
    expect(validateReviewAction('approve')).toBe('APPROVE')
    expect(validateReviewAction('reject')).toBe('REJECT')
    expect(validateReviewAction('delete')).toBeNull()
  })

  it('only reviews pending requests', () => {
    expect(reviewTransitionError('PENDING')).toBeNull()
    expect(reviewTransitionError('APPROVED')).toContain('ALREADY')
  })
})

describe('display helpers', () => {
  it('names the request kind and statuses', () => {
    expect(requestKind(null)).toBe('ADD')
    expect(requestKind('ABC123')).toBe('CHANGE')
    expect(describeRequestStatus('PENDING')).toBe('WAITING FOR APPROVAL')
    expect(describeRequestStatus('APPROVED')).toBe('APPROVED')
    expect(describePlateStatus('ACTIVE')).toBe('ACTIVE')
    expect(describePlateStatus('RETIRED')).toBe('RETIRED')
  })

  it('sorts pending first then newest', () => {
    const rows = [
      { id: 'a', status: 'APPROVED', createdAt: '2026-01-02T00:00:00Z' },
      { id: 'b', status: 'PENDING', createdAt: '2026-01-01T00:00:00Z' },
      { id: 'c', status: 'PENDING', createdAt: '2026-01-03T00:00:00Z' },
    ]
    expect(sortStaffPlateRequests(rows).map((row) => row.id)).toEqual(['c', 'b', 'a'])
  })
})

describe('nextPlateFromApproval', () => {
  it('adds an extra plate without retiring the others', () => {
    const plan = nextPlateFromApproval({
      existing: [...ACTIVE, { id: 'p2', plate: 'OLD1', status: 'ACTIVE' }],
      plate: 'new 99',
    })
    expect(plan.plate).toBe('NEW99')
    expect(plan.retireIds).toEqual([])
  })

  it('retires only the plate being replaced', () => {
    const plan = nextPlateFromApproval({
      existing: [...ACTIVE, { id: 'p2', plate: 'OLD1', status: 'ACTIVE' }],
      previousPlate: 'old1',
      plate: 'new 99',
    })
    expect(plan.plate).toBe('NEW99')
    expect(plan.retireIds).toEqual(['p2'])
  })
})
