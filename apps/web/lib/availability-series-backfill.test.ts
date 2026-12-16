import { describe, it, expect, vi } from 'vitest'
import {
  planSeriesStartBackfill,
  type SeriesStartRow,
} from '../../../packages/db/prisma/availability-series-backfill'
import { runSeriesStartBackfill } from '../../../packages/db/prisma/availability-series-migrate'

const row = (
  id: string,
  staffId: string,
  seriesId: string,
  date: string,
  seriesStartDate: string | null = null,
): SeriesStartRow => ({ id, staffId, seriesId, date, seriesStartDate })

describe('planSeriesStartBackfill', () => {
  it('fills a null start with the earliest date per staff + series', () => {
    const updates = planSeriesStartBackfill([
      row('r2', 'st1', 's1', '2026-01-08'),
      row('r1', 'st1', 's1', '2026-01-01'),
      row('r3', 'st1', 's1', '2026-01-15'),
    ])
    expect(updates).toEqual([
      { staffId: 'st1', seriesId: 's1', startDate: '2026-01-01', rowIds: ['r2', 'r1', 'r3'] },
    ])
  })

  it('keeps a stored start that is earlier than the remaining rows (a takeover)', () => {
    const updates = planSeriesStartBackfill([
      row('r1', 'st1', 's1', '2026-02-05', '2026-01-01'),
      row('r2', 'st1', 's1', '2026-02-12', '2026-01-01'),
    ])
    expect(updates).toEqual([])
  })

  it('corrects a stored start that is later than the earliest row', () => {
    const updates = planSeriesStartBackfill([
      row('r1', 'st1', 's1', '2026-01-01', '2026-02-01'),
      row('r2', 'st1', 's1', '2026-01-08', '2026-02-01'),
    ])
    expect(updates[0]).toMatchObject({ startDate: '2026-01-01' })
  })

  it('groups per staff + series and ignores rows without a series', () => {
    const updates = planSeriesStartBackfill([
      row('a1', 'st1', 's1', '2026-01-01'),
      row('a2', 'st1', 's1', '2026-01-08'),
      row('b1', 'st1', 's2', '2026-02-01'),
      row('c1', 'st2', 's1', '2026-03-01'),
      row('n1', 'st1', '', '2026-01-01'),
    ])
    expect(updates).toHaveLength(3)
    expect(updates.map((u) => `${u.staffId}:${u.seriesId}:${u.startDate}`)).toEqual([
      'st1:s1:2026-01-01',
      'st1:s2:2026-02-01',
      'st2:s1:2026-03-01',
    ])
  })

  it('is idempotent: the same plan run twice produces no update once applied', () => {
    const rows = [row('r1', 'st1', 's1', '2026-01-01'), row('r2', 'st1', 's1', '2026-01-08')]
    expect(planSeriesStartBackfill(rows)).toHaveLength(1)
    const applied = rows.map((r) => ({ ...r, seriesStartDate: '2026-01-01' }))
    expect(planSeriesStartBackfill(applied)).toEqual([])
  })
})

describe('runSeriesStartBackfill', () => {
  it('applies one update per group through the injected writer', async () => {
    const updateGroup = vi.fn(async () => 2)
    const result = await runSeriesStartBackfill({
      listRows: async () => [
        row('r1', 'st1', 's1', '2026-01-01'),
        row('r2', 'st1', 's1', '2026-01-08'),
        row('r3', 'st1', 's2', '2026-02-01', '2026-02-01'),
      ],
      updateGroup,
    })
    expect(result.groups).toBe(1)
    expect(result.rows).toBe(2)
    expect(updateGroup).toHaveBeenCalledTimes(1)
    expect(updateGroup).toHaveBeenCalledWith({
      staffId: 'st1',
      seriesId: 's1',
      startDate: '2026-01-01',
      rowIds: ['r1', 'r2'],
    })
  })

  it('writes nothing when every series already has a start', async () => {
    const updateGroup = vi.fn(async () => 0)
    const result = await runSeriesStartBackfill({
      listRows: async () => [row('r1', 'st1', 's1', '2026-01-01', '2026-01-01')],
      updateGroup,
    })
    expect(result).toEqual({ groups: 0, rows: 0, skipped: 0 })
    expect(updateGroup).not.toHaveBeenCalled()
  })
})
