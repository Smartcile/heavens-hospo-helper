import { describe, expect, it } from 'vitest'
import { previewBaseRate, previewClockRole, roleOptionsForPositions } from './clock-rate'

describe('previewClockRole (payroll-identical precedence)', () => {
  it('uses the per-person StaffPosition override when the staff member holds the role', () => {
    expect(
      previewClockRole({
        positionId: 'p1',
        positionName: 'Barista',
        positionRate: 24,
        staffPositions: [{ positionId: 'p1', hourlyRate: 26 }],
        staffRate: 25,
      }),
    ).toEqual({
      positionId: 'p1',
      positionName: 'Barista',
      rate: 26,
      held: true,
    })
  })

  it('falls back to the Position default when the held role has no override', () => {
    expect(
      previewClockRole({
        positionId: 'p1',
        positionName: 'Barista',
        positionRate: 24,
        staffPositions: [{ positionId: 'p1', hourlyRate: null }],
        staffRate: 25,
      }),
    ).toMatchObject({ rate: 24, held: true })
  })

  it('falls back to the staff base rate when both role layers are null', () => {
    expect(
      previewClockRole({
        positionId: 'p1',
        positionName: 'Barista',
        positionRate: null,
        staffPositions: [{ positionId: 'p1', hourlyRate: null }],
        staffRate: 25,
      }),
    ).toMatchObject({ rate: 25, held: true })
  })

  it('pays the base rate (not the role default) when the staff member does not hold the role', () => {
    expect(
      previewClockRole({
        positionId: 'p2',
        positionName: 'Bartender',
        positionRate: 30,
        staffPositions: [{ positionId: 'p1', hourlyRate: 26 }],
        staffRate: 25,
      }),
    ).toEqual({
      positionId: 'p2',
      positionName: 'Bartender',
      rate: 25,
      held: false,
    })
  })

  it('treats no role as the base rate with held=false', () => {
    expect(
      previewBaseRate({
        staffPositions: [{ positionId: 'p1', hourlyRate: 26 }],
        staffRate: 25,
      }),
    ).toBe(25)
    expect(
      previewClockRole({
        positionId: null,
        positionName: null,
        positionRate: null,
        staffPositions: [],
        staffRate: 25,
      }),
    ).toEqual({ positionId: null, positionName: null, rate: 25, held: false })
  })

  it('returns null rates when every layer is missing (hidden pay stripped)', () => {
    expect(
      previewClockRole({
        positionId: 'p1',
        positionName: 'Barista',
        positionRate: 24,
        staffPositions: [{ positionId: 'p1', hourlyRate: null }],
        staffRate: null,
      }),
    ).toMatchObject({ rate: 24, held: true })
    expect(
      previewClockRole({
        positionId: 'p2',
        positionName: 'Bartender',
        positionRate: 30,
        staffPositions: [{ positionId: 'p1', hourlyRate: null }],
        staffRate: null,
      }),
    ).toMatchObject({ rate: null, held: false })
  })
})

describe('roleOptionsForPositions', () => {
  it('maps each role to its per-person rate preview and held flag', () => {
    expect(
      roleOptionsForPositions({
        positions: [
          { id: 'p1', name: 'Barista', hourlyRate: 24 },
          { id: 'p2', name: 'Bartender', hourlyRate: 30 },
        ],
        staffPositions: [
          { positionId: 'p1', hourlyRate: 26 },
          { positionId: 'p3', hourlyRate: 40 },
        ],
        staffRate: 25,
      }),
    ).toEqual([
      { id: 'p1', name: 'Barista', rate: 26, held: true },
      { id: 'p2', name: 'Bartender', rate: 25, held: false },
    ])
  })
})
