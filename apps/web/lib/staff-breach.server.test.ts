import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    staffBreach: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    staff: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    venue: { findMany: vi.fn() },
    guide: { findFirst: vi.fn(), findMany: vi.fn() },
    guideAssignment: { upsert: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import {
  acknowledgeStaffBreach,
  createStaffBreach,
  listStaffBreaches,
  ownBreachSummary,
  softDeleteStaffBreach,
  staffBreachPickers,
  transitionStaffBreach,
  updateStaffBreach,
} from './staff-breach.server'

const input = {
  staffId: 's2',
  kind: 'SAFETY',
  severity: 'SERIOUS',
  occurredOn: '2026-11-20',
  summary: 'no gloves on the fryer',
}

const today = '2026-11-29'

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'b1',
    staffId: 's2',
    kind: 'SAFETY',
    severity: 'SERIOUS',
    occurredOn: new Date('2026-11-20T00:00:00.000Z'),
    summary: 'NO GLOVES ON THE FRYER',
    detail: null,
    status: 'OPEN',
    source: 'ADMIN',
    reportedById: 'm1',
    linkedGuideId: null,
    acknowledgedAt: null,
    acknowledgedById: null,
    resolvedById: null,
    resolvedAt: null,
    resolutionNote: null,
    createdAt: new Date('2026-11-20T08:00:00.000Z'),
    staff: { firstName: 'JANE', lastName: 'DOE', isActive: true, deletedAt: null },
    reportedBy: { firstName: 'MAX', lastName: 'MANAGER' },
    acknowledgedBy: null,
    resolvedBy: null,
    linkedGuide: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.staff.findFirst.mockResolvedValue({ id: 's2' })
  prisma.venue.findMany.mockResolvedValue([
    { id: 'v1', isActive: true, deletedAt: null, sharingEnabled: true, sharingScopes: null },
  ])
  prisma.guide.findFirst.mockResolvedValue(null)
  prisma.staffBreach.findFirst.mockResolvedValue(null)
  prisma.staffBreach.findMany.mockResolvedValue([])
  prisma.staffBreach.create.mockImplementation(async () => row())
  prisma.staffBreach.update.mockImplementation(async () => row())
  prisma.staffBreach.updateMany.mockResolvedValue({ count: 1 })
  prisma.staffBreach.findUnique.mockImplementation(async () => row())
  prisma.guideAssignment.upsert.mockResolvedValue({})
})

describe('createStaffBreach', () => {
  it('stamps the venue, source, reporter and OPEN status', async () => {
    const result = await createStaffBreach({
      venueId: 'v1',
      reportedById: 'm1',
      source: 'WORKER',
      input,
      today,
    })
    expect(result.ok).toBe(true)
    expect(prisma.staffBreach.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          venueId: 'v1',
          staffId: 's2',
          kind: 'SAFETY',
          severity: 'SERIOUS',
          occurredOn: new Date('2026-11-20T00:00:00.000Z'),
          summary: 'NO GLOVES ON THE FRYER',
          status: 'OPEN',
          source: 'WORKER',
          reportedById: 'm1',
        }),
      }),
    )
  })

  it('ignores a spoofed source / reporter / status in the body', async () => {
    await createStaffBreach({
      venueId: 'v1',
      reportedById: 'm1',
      source: 'ADMIN',
      input: { ...input, source: 'WORKER', reportedById: 's9', status: 'RESOLVED' } as never,
      today,
    })
    const data = prisma.staffBreach.create.mock.calls[0][0].data
    expect(data).toMatchObject({ source: 'ADMIN', reportedById: 'm1', status: 'OPEN' })
  })

  it('refuses a breach against yourself', async () => {
    const result = await createStaffBreach({
      venueId: 'v1',
      reportedById: 'm1',
      source: 'ADMIN',
      input: { ...input, staffId: 'm1' },
      today,
    })
    expect(result).toMatchObject({ ok: false, status: 422 })
    expect(prisma.staffBreach.create).not.toHaveBeenCalled()
  })

  it('404s a subject who does not work at the venue', async () => {
    prisma.staff.findFirst.mockResolvedValue(null)
    const result = await createStaffBreach({
      venueId: 'v1',
      reportedById: 'm1',
      source: 'ADMIN',
      input,
      today,
    })
    expect(result).toEqual({ ok: false, status: 404, error: 'STAFF NOT FOUND AT THIS VENUE' })
    expect(prisma.staffBreach.create).not.toHaveBeenCalled()
  })

  it('looks the subject up in the venue OR a linked venue', async () => {
    await createStaffBreach({ venueId: 'v1', reportedById: 'm1', source: 'ADMIN', input, today })
    expect(prisma.staff.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 's2',
          workProfile: 'OPERATIONAL',
          OR: [
            { venueId: { in: ['v1'] } },
            {
              staffVenues: {
                some: {
                  venueId: { in: ['v1'] },
                  deletedAt: null,
                  staff: { venueId: { in: ['v1'] } },
                },
              },
            },
            {
              staffVenues: {
                some: {
                  venueId: { in: ['v1'] },
                  deletedAt: null,
                  staff: { workProfile: 'ADMIN_ONLY' },
                },
              },
            },
          ],
        }),
      }),
    )
  })

  it('rejects a correction guide that is outside the venue or not PUBLISHED', async () => {
    prisma.guide.findFirst.mockResolvedValue(null)
    const result = await createStaffBreach({
      venueId: 'v1',
      reportedById: 'm1',
      source: 'ADMIN',
      input: { ...input, linkedGuideId: 'g9' },
      today,
    })
    expect(result).toEqual({ ok: false, status: 400, error: 'GUIDE NOT FOUND IN THIS VENUE' })
    expect(prisma.guide.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'g9', venueId: 'v1', status: 'PUBLISHED' }),
      }),
    )
    expect(prisma.staffBreach.create).not.toHaveBeenCalled()
  })

  it('assigns the linked correction guide to the subject best-effort', async () => {
    prisma.guide.findFirst.mockResolvedValue({ id: 'g1' })
    const result = await createStaffBreach({
      venueId: 'v1',
      reportedById: 'm1',
      source: 'ADMIN',
      input: { ...input, linkedGuideId: 'g1' },
      today,
    })
    expect(result.ok).toBe(true)
    expect(prisma.guideAssignment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { guideId_staffId: { guideId: 'g1', staffId: 's2' } },
        create: expect.objectContaining({ reason: 'BREACH CORRECTION', assignedById: 'm1' }),
      }),
    )
  })

  it('keeps the breach when the guide assignment fails', async () => {
    prisma.guide.findFirst.mockResolvedValue({ id: 'g1' })
    prisma.guideAssignment.upsert.mockRejectedValue(new Error('boom'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await createStaffBreach({
      venueId: 'v1',
      reportedById: 'm1',
      source: 'ADMIN',
      input: { ...input, linkedGuideId: 'g1' },
      today,
    })
    expect(result.ok).toBe(true)
    spy.mockRestore()
  })

  it('flags a duplicate OPEN breach of the same kind on the same day', async () => {
    prisma.staffBreach.findFirst.mockResolvedValue({ id: 'b0' })
    const result = await createStaffBreach({
      venueId: 'v1',
      reportedById: 'm1',
      source: 'ADMIN',
      input,
      today,
    })
    expect(result).toMatchObject({ ok: true, duplicate: true })
  })

  it('passes validation errors through as 400', async () => {
    const result = await createStaffBreach({
      venueId: 'v1',
      reportedById: 'm1',
      source: 'ADMIN',
      input: { ...input, summary: '  ' },
      today,
    })
    expect(result).toEqual({ ok: false, status: 400, error: 'ADD A SHORT SUMMARY OF THE BREACH' })
  })
})

describe('listStaffBreaches', () => {
  it('scopes to the venue, drops deleted rows and applies filters', async () => {
    await listStaffBreaches('v1', { status: 'OPEN', kind: 'SAFETY', from: '2026-11-01', to: '2026-11-30' })
    expect(prisma.staffBreach.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId: 'v1',
          deletedAt: null,
          status: 'OPEN',
          kind: 'SAFETY',
          occurredOn: {
            gte: new Date('2026-11-01T00:00:00.000Z'),
            lte: new Date('2026-11-30T00:00:00.000Z'),
          },
        },
      }),
    )
  })

  it('maps dates to day keys and timestamps to ISO strings', async () => {
    prisma.staffBreach.findMany.mockResolvedValue([row()])
    const [breach] = await listStaffBreaches('v1')
    expect(breach).toMatchObject({
      id: 'b1',
      occurredOn: '2026-11-20',
      staffName: 'JANE DOE',
      staffActive: true,
      reportedByName: 'MAX MANAGER',
      acknowledgedAt: null,
      resolvedAt: null,
      linkedGuideTitle: null,
      createdAt: '2026-11-20T08:00:00.000Z',
    })
  })

  it('marks a purged subject instead of throwing', async () => {
    prisma.staffBreach.findMany.mockResolvedValue([
      row({ staff: { firstName: 'JANE', lastName: 'DOE', isActive: false, deletedAt: new Date() } }),
    ])
    const [breach] = await listStaffBreaches('v1')
    expect(breach.staffActive).toBe(false)
  })

  it('returns OPEN work first', async () => {
    prisma.staffBreach.findMany.mockResolvedValue([
      row({ id: 'r1', status: 'RESOLVED', occurredOn: new Date('2026-11-28T00:00:00.000Z') }),
      row({ id: 'o1', status: 'OPEN', occurredOn: new Date('2026-11-01T00:00:00.000Z') }),
    ])
    const rows = await listStaffBreaches('v1')
    expect(rows.map((r) => r.id)).toEqual(['o1', 'r1'])
  })
})

describe('staffBreachPickers', () => {
  it('returns active venue staff and published guides', async () => {
    prisma.staff.findMany.mockResolvedValue([
      { id: 's1', firstName: 'JANE', lastName: 'DOE' },
      { id: 's2', firstName: 'JO', lastName: 'BLOGGS' },
    ])
    prisma.guide.findMany.mockResolvedValue([{ id: 'g1', title: 'SAFE FRYER USE' }])
    const pickers = await staffBreachPickers('v1')
    expect(pickers).toEqual({
      staffOptions: [
        { id: 's1', name: 'JANE DOE' },
        { id: 's2', name: 'JO BLOGGS' },
      ],
      guideOptions: [{ id: 'g1', title: 'SAFE FRYER USE' }],
    })
    expect(prisma.guide.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v1', status: 'PUBLISHED' }) }),
    )
  })

  it('drops the session person from the picker', async () => {
    await staffBreachPickers('v1', { excludeStaffId: 's1' })
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { not: 's1' } }),
      }),
    )
  })

  it('does not filter anyone when no exclusion is given', async () => {
    await staffBreachPickers('v1')
    const where = prisma.staff.findMany.mock.calls[0][0].where
    expect(where.id).toBeUndefined()
  })
})

describe('ownBreachSummary', () => {
  it('counts the live rows and how many are unacknowledged', async () => {
    prisma.staffBreach.findMany.mockResolvedValue([
      { acknowledgedAt: new Date() },
      { acknowledgedAt: null },
    ])
    expect(await ownBreachSummary('v1', 's2')).toEqual({ total: 2, unacknowledged: 1 })
    expect(prisma.staffBreach.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', staffId: 's2', deletedAt: null } }),
    )
  })
})

describe('updateStaffBreach', () => {
  it('404s an unknown or cross-venue row', async () => {
    prisma.staffBreach.findFirst.mockResolvedValue(null)
    const result = await updateStaffBreach({ id: 'b9', venueId: 'v1', input, today })
    expect(result).toEqual({ ok: false, status: 404, error: 'BREACH NOT FOUND' })
  })

  it('refuses to edit a resolved record', async () => {
    prisma.staffBreach.findFirst.mockResolvedValue({ id: 'b1', status: 'RESOLVED', staffId: 's2' })
    const result = await updateStaffBreach({ id: 'b1', venueId: 'v1', input, today })
    expect(result).toEqual({ ok: false, status: 409, error: 'REOPEN THIS BREACH BEFORE EDITING IT' })
  })

  it('patches the editable fields while OPEN and keeps the stored subject', async () => {
    prisma.staffBreach.findFirst.mockResolvedValue({ id: 'b1', status: 'OPEN', staffId: 's2' })
    const result = await updateStaffBreach({
      id: 'b1',
      venueId: 'v1',
      input: { ...input, staffId: 'someone-else', summary: 'revised' },
      today,
    })
    expect(result.ok).toBe(true)
    const call = prisma.staffBreach.updateMany.mock.calls[0][0]
    // Conditional on OPEN, so a concurrent RESOLVE cannot be overwritten.
    expect(call.where).toEqual({ id: 'b1', venueId: 'v1', deletedAt: null, status: 'OPEN' })
    expect(call.data).toMatchObject({ summary: 'REVISED' })
    // The subject is never part of the update payload.
    expect(Object.keys(call.data)).not.toContain('staffId')
  })

  it('only attaches a PUBLISHED correction guide on edit', async () => {
    prisma.staffBreach.findFirst.mockResolvedValue({ id: 'b1', status: 'OPEN', staffId: 's2' })
    prisma.guide.findFirst.mockResolvedValue({ id: 'g1' })
    await updateStaffBreach({
      id: 'b1',
      venueId: 'v1',
      input: { ...input, linkedGuideId: 'g1' },
      today,
    })
    expect(prisma.guide.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'g1', venueId: 'v1', status: 'PUBLISHED' }),
      }),
    )
  })

  it('409s when a concurrent RESOLVE wins the edit race', async () => {
    prisma.staffBreach.findFirst
      .mockResolvedValueOnce({ id: 'b1', status: 'OPEN', staffId: 's2' })
      .mockResolvedValueOnce({ status: 'RESOLVED' })
    prisma.staffBreach.updateMany.mockResolvedValue({ count: 0 })
    const result = await updateStaffBreach({ id: 'b1', venueId: 'v1', input, today })
    expect(result).toEqual({
      ok: false,
      status: 409,
      error: 'REOPEN THIS BREACH BEFORE EDITING IT',
    })
  })

  it('404s when the row disappears during the edit', async () => {
    prisma.staffBreach.findFirst
      .mockResolvedValueOnce({ id: 'b1', status: 'OPEN', staffId: 's2' })
      .mockResolvedValueOnce(null)
    prisma.staffBreach.updateMany.mockResolvedValue({ count: 0 })
    const result = await updateStaffBreach({ id: 'b1', venueId: 'v1', input, today })
    expect(result).toEqual({ ok: false, status: 404, error: 'BREACH NOT FOUND' })
  })
})

describe('transitionStaffBreach', () => {
  it('404s an unknown row', async () => {
    prisma.staffBreach.findFirst.mockResolvedValue(null)
    expect(await transitionStaffBreach({ id: 'b9', venueId: 'v1', action: 'RESOLVE', byId: 'm1' })).toEqual({
      ok: false,
      status: 404,
      error: 'BREACH NOT FOUND',
    })
  })

  it('requires a note to resolve', async () => {
    prisma.staffBreach.findFirst.mockResolvedValue({ id: 'b1', status: 'OPEN' })
    expect(
      await transitionStaffBreach({ id: 'b1', venueId: 'v1', action: 'RESOLVE', byId: 'm1', note: '  ' }),
    ).toEqual({ ok: false, status: 422, error: 'ADD A NOTE EXPLAINING THE RESOLUTION' })
    expect(prisma.staffBreach.updateMany).not.toHaveBeenCalled()
  })

  it('409s resolving an already resolved breach', async () => {
    prisma.staffBreach.findFirst.mockResolvedValue({ id: 'b1', status: 'RESOLVED' })
    const result = await transitionStaffBreach({
      id: 'b1',
      venueId: 'v1',
      action: 'RESOLVE',
      byId: 'm1',
      note: 'done',
    })
    expect(result).toMatchObject({ ok: false, status: 409 })
  })

  it('stamps the resolver and note on RESOLVE', async () => {
    prisma.staffBreach.findFirst.mockResolvedValue({ id: 'b1', status: 'OPEN' })
    prisma.staffBreach.findUnique.mockResolvedValue(
      row({ status: 'RESOLVED', resolvedById: 'm1', resolvedAt: new Date(), resolutionNote: 'TRAINED' }),
    )
    const result = await transitionStaffBreach({
      id: 'b1',
      venueId: 'v1',
      action: 'RESOLVE',
      byId: 'm1',
      note: 'TRAINED',
    })
    expect(result.ok).toBe(true)
    expect(prisma.staffBreach.updateMany).toHaveBeenCalledWith({
      where: { id: 'b1', venueId: 'v1', deletedAt: null, status: 'OPEN' },
      data: expect.objectContaining({
        status: 'RESOLVED',
        resolvedById: 'm1',
        resolutionNote: 'TRAINED',
      }),
    })
  })

  it('clears the resolution on REOPEN', async () => {
    prisma.staffBreach.findFirst.mockResolvedValue({ id: 'b1', status: 'RESOLVED' })
    await transitionStaffBreach({ id: 'b1', venueId: 'v1', action: 'REOPEN', byId: 'm1' })
    expect(prisma.staffBreach.updateMany).toHaveBeenCalledWith({
      where: { id: 'b1', venueId: 'v1', deletedAt: null, status: 'RESOLVED' },
      data: { status: 'OPEN', resolvedById: null, resolvedAt: null, resolutionNote: null },
    })
  })

  it('409s when a concurrent change won the update', async () => {
    prisma.staffBreach.findFirst.mockResolvedValue({ id: 'b1', status: 'OPEN' })
    prisma.staffBreach.updateMany.mockResolvedValue({ count: 0 })
    const result = await transitionStaffBreach({
      id: 'b1',
      venueId: 'v1',
      action: 'RESOLVE',
      byId: 'm1',
      note: 'TRAINED',
    })
    expect(result).toMatchObject({ ok: false, status: 409 })
  })
})

describe('acknowledgeStaffBreach', () => {
  it('404s a breach that does not name the session person', async () => {
    prisma.staffBreach.findFirst.mockResolvedValue(null)
    expect(await acknowledgeStaffBreach({ id: 'b1', venueId: 'v1', staffId: 's9' })).toEqual({
      ok: false,
      status: 404,
      error: 'BREACH NOT FOUND',
    })
    expect(prisma.staffBreach.updateMany).not.toHaveBeenCalled()
  })

  it('stamps the subject once', async () => {
    prisma.staffBreach.findFirst.mockResolvedValue({ id: 'b1', acknowledgedAt: null })
    const result = await acknowledgeStaffBreach({ id: 'b1', venueId: 'v1', staffId: 's2' })
    expect(result).toMatchObject({ ok: true, already: false })
    expect(prisma.staffBreach.updateMany).toHaveBeenCalledWith({
      where: { id: 'b1', venueId: 'v1', staffId: 's2', acknowledgedAt: null, deletedAt: null },
      data: expect.objectContaining({ acknowledgedById: 's2' }),
    })
  })

  it('is idempotent — a second tap keeps the first stamp', async () => {
    prisma.staffBreach.findFirst.mockResolvedValue({ id: 'b1', acknowledgedAt: new Date() })
    const result = await acknowledgeStaffBreach({ id: 'b1', venueId: 'v1', staffId: 's2' })
    expect(result).toMatchObject({ ok: true, already: true })
    expect(prisma.staffBreach.updateMany).not.toHaveBeenCalled()
  })
})

describe('softDeleteStaffBreach', () => {
  it('soft-deletes instead of removing the row', async () => {
    const result = await softDeleteStaffBreach({ id: 'b1', venueId: 'v1' })
    expect(result).toEqual({ ok: true })
    expect(prisma.staffBreach.updateMany).toHaveBeenCalledWith({
      where: { id: 'b1', venueId: 'v1', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('404s a row that is already gone', async () => {
    prisma.staffBreach.updateMany.mockResolvedValue({ count: 0 })
    expect(await softDeleteStaffBreach({ id: 'b1', venueId: 'v1' })).toEqual({
      ok: false,
      status: 404,
      error: 'BREACH NOT FOUND',
    })
  })
})
