import { describe, it, expect } from 'vitest'
import {
  MEETING_METRIC_GROUP_DEFS,
  buildMeetingMetrics,
  filterMeetingMetrics,
  mergeRefreshedGroups,
  captureGroupKeys,
  skippedMetricGroup,
  unavailableMetricGroup,
  metricValue,
  formatMeetingMetric,
  capturedLabel,
  summariseMeetingMetricGroup,
  meetingMetricsPeriodDays,
  meetingMetricsPeriodError,
  MAX_MEETING_METRICS_PERIOD_DAYS,
  type MeetingMetricGroup,
  type MeetingMetricsSnapshot,
} from '@/lib/meeting-metrics'

const AT = '2026-12-09T01:00:00.000Z'

function group(key: MeetingMetricGroup['key'], overrides: Partial<MeetingMetricGroup> = {}): MeetingMetricGroup {
  const def = MEETING_METRIC_GROUP_DEFS.find((g) => g.key === key)!
  return {
    key,
    label: def.label,
    capturedAt: AT,
    status: 'OK',
    values: [metricValue('main', 'VALUE', 1)],
    ...overrides,
  }
}

function snapshot(groups: MeetingMetricGroup[], capturedAt = AT): MeetingMetricsSnapshot {
  return { capturedAt, period: { from: '2026-12-02', to: '2026-12-09' }, groups }
}

const allowAll = () => true
const allow = (...keys: string[]) => (key: string) => keys.includes(key)

describe('buildMeetingMetrics', () => {
  it('normalises capturedAt, sorts by library order and drops unknown groups', () => {
    const built = buildMeetingMetrics({
      capturedAt: new Date(AT),
      period: { from: '2026-12-02', to: '2026-12-09' },
      groups: [group('TRAINING'), group('ROSTER'), { ...group('ROSTER'), key: 'ALIEN' as never }],
    })
    expect(built.groups.map((g) => g.key)).toEqual(['ROSTER', 'TRAINING'])
    expect(built.capturedAt).toBe(AT)
    expect(built.period).toEqual({ from: '2026-12-02', to: '2026-12-09' })
  })

  it('keeps an explicit complete flag and note', () => {
    const built = buildMeetingMetrics({
      capturedAt: AT,
      period: { from: '2026-12-02', to: '2026-12-09' },
      groups: [group('SWIFTPOS', { complete: false, note: '1 CALL FAILED' })],
    })
    expect(built.groups[0].complete).toBe(false)
    expect(built.groups[0].note).toBe('1 CALL FAILED')
  })
})

describe('filterMeetingMetrics', () => {
  it('drops groups the viewer is not granted', () => {
    const filtered = filterMeetingMetrics(
      snapshot([group('ROSTER'), group('BUDGET'), group('TRAINING')]),
      allow('team.roster.view', 'training.playbook.view'),
    )
    expect(filtered?.groups.map((g) => g.key)).toEqual(['ROSTER', 'TRAINING'])
  })

  it('keeps a permitted SKIPPED placeholder but no values', () => {
    const filtered = filterMeetingMetrics(
      snapshot([skippedMetricGroup('BUDGET', AT)]),
      allow('performance.budget.view'),
    )
    expect(filtered?.groups).toHaveLength(1)
    expect(filtered?.groups[0].status).toBe('SKIPPED')
    expect(filtered?.groups[0].values).toEqual([])
  })

  it('is null-safe and returns a copy', () => {
    expect(filterMeetingMetrics(null, allowAll)).toBeNull()
    const original = snapshot([group('ROSTER')])
    const filtered = filterMeetingMetrics(original, allowAll)!
    filtered.groups[0].values.push(metricValue('x', 'X', 1))
    expect(original.groups[0].values).toHaveLength(1)
  })
})

describe('mergeRefreshedGroups', () => {
  it('replaces only the groups the refresher can access', () => {
    const existing = snapshot([group('ROSTER'), group('BUDGET')], '2026-12-01T00:00:00.000Z')
    const refreshed = buildMeetingMetrics({
      capturedAt: '2026-12-09T02:00:00.000Z',
      period: { from: '2026-12-02', to: '2026-12-09' },
      groups: [
        group('ROSTER', { capturedAt: '2026-12-09T02:00:00.000Z', values: [metricValue('hours', 'PAID HOURS', 80, 'hours')] }),
        group('BUDGET', { capturedAt: '2026-12-09T02:00:00.000Z', values: [metricValue('rev', 'REVENUE', 999, 'money')] }),
      ],
    })
    const merged = mergeRefreshedGroups(existing, refreshed, allow('team.roster.view'))
    const roster = merged.groups.find((g) => g.key === 'ROSTER')!
    const budget = merged.groups.find((g) => g.key === 'BUDGET')!
    expect((roster.values[0].value as number)).toBe(80)
    expect(roster.capturedAt).toBe('2026-12-09T02:00:00.000Z')
    // The restricted manager must never erase/rewrite revenue.
    expect((budget.values[0].value as number)).toBe(1)
    expect(budget.capturedAt).toBe(AT)
  })

  it('adds a permitted group that was not captured before', () => {
    const existing = snapshot([group('ROSTER')])
    const refreshed = snapshot([group('TRAINING', { capturedAt: '2026-12-09T02:00:00.000Z' })], '2026-12-09T02:00:00.000Z')
    const merged = mergeRefreshedGroups(existing, refreshed, allow('team.roster.view', 'training.playbook.view'))
    expect(merged.groups.map((g) => g.key)).toEqual(['ROSTER', 'TRAINING'])
    expect(merged.capturedAt).toBe('2026-12-09T02:00:00.000Z')
  })

  it('never adds a group the refresher lacks, and keeps the old capturedAt', () => {
    const existing = snapshot([])
    const refreshed = snapshot([group('BUDGET', { capturedAt: '2026-12-09T02:00:00.000Z' })], '2026-12-09T02:00:00.000Z')
    const merged = mergeRefreshedGroups(existing, refreshed, allow('team.roster.view'))
    expect(merged.groups).toEqual([])
    expect(merged.capturedAt).toBe(AT)
  })

  it('handles a null existing snapshot', () => {
    const refreshed = snapshot([group('ROSTER')])
    expect(mergeRefreshedGroups(null, refreshed, allowAll).groups).toHaveLength(1)
  })
})

describe('captureGroupKeys', () => {
  it('returns only the permitted group keys', () => {
    expect(captureGroupKeys(allow('team.roster.view', 'execution.tasks.view'))).toEqual([
      'ROSTER',
      'TASKS',
    ])
    expect(captureGroupKeys(() => false)).toEqual([])
  })
})

describe('placeholders and formatting', () => {
  it('marks skipped and unavailable groups without values', () => {
    const skipped = skippedMetricGroup('BUDGET', AT)
    expect(skipped.status).toBe('SKIPPED')
    expect(skipped.values).toEqual([])
    const unavailable = unavailableMetricGroup('SWIFTPOS', AT, 'SWIFTDOSNET UNREACHABLE')
    expect(unavailable.status).toBe('UNAVAILABLE')
    expect(unavailable.note).toBe('SWIFTDOSNET UNREACHABLE')
  })

  it('formats money, hours, percent, count and null', () => {
    expect(formatMeetingMetric(1234.5, 'money')).toBe('$1,234.50')
    expect(formatMeetingMetric(47.25, 'hours')).toBe('47.25 HRS')
    expect(formatMeetingMetric(12.5, 'percent')).toBe('12.5%')
    expect(formatMeetingMetric(1234, 'count')).toBe('1,234')
    expect(formatMeetingMetric(null, 'money')).toBe('—')
    expect(formatMeetingMetric('PARTIAL', 'text')).toBe('PARTIAL')
  })

  it('labels the capture date day-first in the venue timezone', () => {
    expect(capturedLabel('2026-12-09T01:00:00.000Z')).toBe('CAPTURED 09-12-2026')
    // 23:30 UTC is already the next day in Auckland.
    expect(capturedLabel('2026-12-09T23:30:00.000Z', 'Pacific/Auckland')).toBe('CAPTURED 10-12-2026')
    expect(capturedLabel('2026-12-09T23:30:00.000Z', 'Not/AZone')).toBe('CAPTURED 09-12-2026')
    expect(capturedLabel(null)).toBeNull()
    expect(capturedLabel('not-a-date')).toBeNull()
  })

  it('measures and caps the data window at 366 days', () => {
    expect(meetingMetricsPeriodDays({ from: '2026-12-02', to: '2026-12-09' })).toBe(8)
    expect(MAX_MEETING_METRICS_PERIOD_DAYS).toBe(366)
    expect(meetingMetricsPeriodError({ from: '2026-01-01', to: '2027-01-01' })).toBeNull()
    expect(meetingMetricsPeriodError({ from: '2025-01-01', to: '2026-12-31' })).toBe(
      'THE DATA WINDOW IS TOO LONG',
    )
  })

  it('carries the venue timezone through a snapshot and its merges', () => {
    const built = buildMeetingMetrics({
      capturedAt: AT,
      period: { from: '2026-12-02', to: '2026-12-09' },
      groups: [group('ROSTER')],
      timezone: 'Pacific/Auckland',
    })
    expect(built.timezone).toBe('Pacific/Auckland')
    const filtered = filterMeetingMetrics(built, allowAll)!
    expect(filtered.timezone).toBe('Pacific/Auckland')
    const merged = mergeRefreshedGroups(
      built,
      buildMeetingMetrics({
        capturedAt: AT,
        period: { from: '2026-12-02', to: '2026-12-09' },
        groups: [group('ROSTER')],
      }),
      allowAll,
    )
    expect(merged.timezone).toBe('Pacific/Auckland')
  })

  it('summarises a group in a few values', () => {
    const summary = summariseMeetingMetricGroup(
      group('ROSTER', {
        values: [
          metricValue('hours', 'PAID HOURS', 47.25, 'hours'),
          metricValue('cost', 'LABOUR COST', 900, 'money'),
        ],
      }),
    )
    expect(summary).toContain('PAID HOURS 47.25 HRS')
    expect(summariseMeetingMetricGroup(skippedMetricGroup('BUDGET', AT))).toBe('SKIPPED')
  })
})
