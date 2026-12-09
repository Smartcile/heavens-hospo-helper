import { describe, expect, it } from 'vitest'
import {
  BACKUP_STALE_MS,
  BACKUP_STALE_RUN_MS,
  backupFilename,
  backupLocalParts,
  backupStaleness,
  isBackupDue,
  parseBackupFilename,
  parseBackupTime,
  retentionPlan,
  startOfLocalDay,
} from './backup-schedule'

describe('parseBackupTime', () => {
  it('accepts real HH:mm times', () => {
    expect(parseBackupTime('02:00')).toEqual({ hour: 2, minute: 0 })
    expect(parseBackupTime('2:05')).toEqual({ hour: 2, minute: 5 })
    expect(parseBackupTime(' 23:59 ')).toEqual({ hour: 23, minute: 59 })
    expect(parseBackupTime('00:00')).toEqual({ hour: 0, minute: 0 })
  })

  it('rejects malformed or impossible times', () => {
    expect(parseBackupTime('24:00')).toBeNull()
    expect(parseBackupTime('02:60')).toBeNull()
    expect(parseBackupTime('2')).toBeNull()
    expect(parseBackupTime('02:00:00')).toBeNull()
    expect(parseBackupTime('')).toBeNull()
    expect(parseBackupTime(null)).toBeNull()
    expect(parseBackupTime(1200)).toBeNull()
  })
})

describe('backupLocalParts', () => {
  it('returns the local calendar parts for the timezone', () => {
    expect(backupLocalParts(new Date('2026-12-09T13:45:00Z'), 'UTC')).toEqual({
      dateKey: '2026-12-09',
      hour: 13,
      minute: 45,
    })
    // Pacific/Auckland is UTC+13 in December.
    expect(backupLocalParts(new Date('2026-12-09T13:45:00Z'), 'Pacific/Auckland')).toEqual({
      dateKey: '2026-12-10',
      hour: 2,
      minute: 45,
    })
  })
})

describe('startOfLocalDay', () => {
  it('returns the UTC instant of local midnight', () => {
    expect(startOfLocalDay(new Date('2026-12-09T13:45:00Z'), 'UTC')).toEqual(
      new Date('2026-12-09T00:00:00.000Z'),
    )
    // Pacific/Auckland is UTC+13 in December: local midnight is 11:00Z.
    expect(startOfLocalDay(new Date('2026-12-09T13:45:00Z'), 'Pacific/Auckland')).toEqual(
      new Date('2026-12-09T11:00:00.000Z'),
    )
  })

  it('uses the local date, not the UTC date', () => {
    // 23:30Z is already the next day in Auckland.
    expect(startOfLocalDay(new Date('2026-12-09T23:30:00Z'), 'Pacific/Auckland')).toEqual(
      new Date('2026-12-09T11:00:00.000Z'),
    )
  })

  it('handles a DST spring-forward day', () => {
    // America/New_York springs forward at 02:00 on 2026-03-08; midnight is EST.
    expect(startOfLocalDay(new Date('2026-03-08T07:30:00Z'), 'America/New_York')).toEqual(
      new Date('2026-03-08T05:00:00.000Z'),
    )
  })
})

describe('isBackupDue', () => {
  const base = { enabled: true, timeOfDay: '02:00', lastRunAt: null }

  it('is not due before the configured time', () => {
    expect(isBackupDue(base, new Date('2026-12-09T01:59:00Z'), 'UTC')).toBe(false)
  })

  it('is due at and after the configured time', () => {
    expect(isBackupDue(base, new Date('2026-12-09T02:00:00Z'), 'UTC')).toBe(true)
    expect(isBackupDue(base, new Date('2026-12-09T14:30:00Z'), 'UTC')).toBe(true)
  })

  it('is due at midnight when the configured time is 00:00', () => {
    expect(
      isBackupDue({ ...base, timeOfDay: '00:00' }, new Date('2026-12-09T00:00:00Z'), 'UTC'),
    ).toBe(true)
  })

  it('never repeats once a run has started on the same local day', () => {
    const ranToday = { ...base, lastRunAt: new Date('2026-12-09T02:00:00Z') }
    expect(isBackupDue(ranToday, new Date('2026-12-09T02:01:00Z'), 'UTC')).toBe(false)
    expect(isBackupDue(ranToday, new Date('2026-12-09T23:59:00Z'), 'UTC')).toBe(false)
  })

  it('is due again the next local day', () => {
    const ranYesterday = { ...base, lastRunAt: new Date('2026-12-08T21:15:00Z') }
    expect(isBackupDue(ranYesterday, new Date('2026-12-09T02:00:00Z'), 'UTC')).toBe(true)
  })

  it('a restart with the same persisted lastRunAt does not rerun', () => {
    // The scheduler keeps no memory across restarts; only the DB row decides.
    const settings = { ...base, lastRunAt: new Date('2026-12-09T02:00:00Z') }
    expect(isBackupDue(settings, new Date('2026-12-09T12:00:00Z'), 'UTC')).toBe(false)
  })

  it('compares the last run in the schedule timezone, not UTC', () => {
    // 2026-12-09T23:30Z is 2026-12-10 12:30 in Auckland, so the next local day
    // (Dec 10) is already done even though it is still Dec 9 in UTC.
    const ranTodayLocal = { ...base, lastRunAt: new Date('2026-12-09T23:30:00Z') }
    expect(isBackupDue(ranTodayLocal, new Date('2026-12-10T01:00:00Z'), 'Pacific/Auckland')).toBe(
      false,
    )
  })

  it('handles the DST spring-forward where the configured time does not exist', () => {
    // America/New_York springs forward at 2026-03-08 02:00 local (07:00Z).
    const settings = { ...base, timeOfDay: '02:00' }
    expect(isBackupDue(settings, new Date('2026-03-08T06:30:00Z'), 'America/New_York')).toBe(false)
    expect(isBackupDue(settings, new Date('2026-03-08T07:30:00Z'), 'America/New_York')).toBe(true)
  })

  it('a disabled schedule is never due', () => {
    expect(isBackupDue({ ...base, enabled: false }, new Date('2026-12-09T14:00:00Z'), 'UTC')).toBe(
      false,
    )
  })

  it('an invalid stored time is never due', () => {
    expect(
      isBackupDue({ ...base, timeOfDay: '2am' }, new Date('2026-12-09T14:00:00Z'), 'UTC'),
    ).toBe(false)
  })

  it('ignores an invalid lastRunAt date', () => {
    expect(
      isBackupDue({ ...base, lastRunAt: 'not-a-date' }, new Date('2026-12-09T14:00:00Z'), 'UTC'),
    ).toBe(true)
  })
})

describe('backupFilename / parseBackupFilename', () => {
  it('round-trips a real filename', () => {
    const name = backupFilename('2026-12-09', '02:00')
    expect(name).toBe('backup-2026-12-09-0200.json')
    expect(parseBackupFilename(name)).toEqual({ dateKey: '2026-12-09', time: '0200' })
  })

  it('accepts the compact HHmm form', () => {
    expect(backupFilename('2026-12-09', '1435')).toBe('backup-2026-12-09-1435.json')
    expect(parseBackupFilename('backup-2026-12-09-2359.json')).toEqual({
      dateKey: '2026-12-09',
      time: '2359',
    })
  })

  it('rejects anything that is not a valid archive name', () => {
    expect(parseBackupFilename('backup-2026-12-09.json')).toBeNull()
    expect(parseBackupFilename('backup-2026-12-09-0200.json.tmp')).toBeNull()
    expect(parseBackupFilename('backup-2026-12-09-2400.json')).toBeNull()
    expect(parseBackupFilename('archive-2026-12-09-0200.json')).toBeNull()
    expect(parseBackupFilename('notes.txt')).toBeNull()
    expect(parseBackupFilename('')).toBeNull()
  })
})

describe('retentionPlan', () => {
  const names = [
    'backup-2026-12-05-0200.json',
    'backup-2026-12-06-0200.json',
    'backup-2026-12-07-0200.json',
    'backup-2026-12-08-0200.json',
    'backup-2026-12-09-0200.json',
  ]

  it('keeps the newest N and removes the rest', () => {
    const plan = retentionPlan(names, 2)
    expect(plan.keep).toEqual([
      'backup-2026-12-08-0200.json',
      'backup-2026-12-09-0200.json',
    ])
    expect(plan.remove).toEqual([
      'backup-2026-12-05-0200.json',
      'backup-2026-12-06-0200.json',
      'backup-2026-12-07-0200.json',
    ])
    expect(plan.remove).not.toContain('backup-2026-12-09-0200.json')
  })

  it('clamps keep to at least one, so the newest is never deleted', () => {
    const plan = retentionPlan(names, 0)
    expect(plan.keep).toEqual(['backup-2026-12-09-0200.json'])
    expect(plan.remove).toHaveLength(4)
    expect(retentionPlan(names, -3).keep).toEqual(['backup-2026-12-09-0200.json'])
    expect(retentionPlan(names, Number.NaN).keep).toEqual(['backup-2026-12-09-0200.json'])
  })

  it('ignores names that are not valid backup archives', () => {
    const plan = retentionPlan(
      [...names, 'hand-copied.json', 'backup-2026-12-09-0200.json.tmp', '.gitkeep'],
      1,
    )
    expect(plan.keep).toEqual(['backup-2026-12-09-0200.json'])
    expect(plan.remove).toHaveLength(4)
    for (const ignored of ['hand-copied.json', 'backup-2026-12-09-0200.json.tmp', '.gitkeep']) {
      expect(plan.remove).not.toContain(ignored)
      expect(plan.keep).not.toContain(ignored)
    }
  })

  it('keeps everything when the limit is larger than the archive count', () => {
    const plan = retentionPlan(names, 10)
    expect(plan.keep).toEqual([...names].sort())
    expect(plan.remove).toEqual([])
  })

  it('deduplicates names and handles an empty folder', () => {
    expect(retentionPlan([names[0], names[0]], 1)).toEqual({ keep: [names[0]], remove: [] })
    expect(retentionPlan([], 7)).toEqual({ keep: [], remove: [] })
  })
})

describe('backupStaleness', () => {
  const now = new Date('2026-12-09T12:00:00Z')

  it('is never stale when the schedule is disabled', () => {
    expect(backupStaleness(false, null, now)).toEqual({ stale: false, daysSince: null })
    expect(backupStaleness(false, new Date('2026-01-01T00:00:00Z'), now)).toEqual({
      stale: false,
      daysSince: null,
    })
  })

  it('flags an enabled schedule that has never run', () => {
    expect(backupStaleness(true, null, now)).toEqual({ stale: true, daysSince: null })
  })

  it('staleness starts after 36 hours', () => {
    expect(
      backupStaleness(true, new Date(now.getTime() - BACKUP_STALE_MS + 60_000), now).stale,
    ).toBe(false)
    expect(
      backupStaleness(true, new Date(now.getTime() - BACKUP_STALE_MS - 60_000), now).stale,
    ).toBe(true)
  })

  it('reports whole days since the last run', () => {
    expect(backupStaleness(true, new Date(now.getTime() - 12 * 3_600_000), now)).toEqual({
      stale: false,
      daysSince: 0,
    })
    expect(backupStaleness(true, new Date(now.getTime() - 40 * 3_600_000), now)).toEqual({
      stale: true,
      daysSince: 1,
    })
    expect(backupStaleness(true, new Date(now.getTime() - 3 * 86_400_000), now)).toEqual({
      stale: true,
      daysSince: 3,
    })
  })

  it('treats a future stamp as fresh, not negative', () => {
    expect(backupStaleness(true, new Date(now.getTime() + 3_600_000), now)).toEqual({
      stale: false,
      daysSince: 0,
    })
  })

  it('flags a RUNNING row older than the reclaim window', () => {
    // Crashed run: warning long before the 36h "no backup" threshold.
    expect(
      backupStaleness(
        true,
        new Date(now.getTime() - BACKUP_STALE_RUN_MS - 60_000),
        now,
        'RUNNING',
      ),
    ).toEqual({ stale: true, daysSince: 0 })
    expect(
      backupStaleness(true, new Date(now.getTime() - 12 * 3_600_000), now, 'OK'),
    ).toEqual({ stale: false, daysSince: 0 })
  })

  it('does not flag a RUNNING row still inside the reclaim window', () => {
    expect(
      backupStaleness(true, new Date(now.getTime() - 60_000), now, 'RUNNING'),
    ).toEqual({ stale: false, daysSince: 0 })
  })
})
