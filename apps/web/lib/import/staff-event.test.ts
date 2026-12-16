import { describe, expect, it } from 'vitest'
import { buildStaffEventImportPrompt, matchStaffEventRows, parseStaffEventImportAnswer } from './staff-event'

describe('buildStaffEventImportPrompt', () => {
  it('asks for a strict JSON event with the fields the preview needs', () => {
    const prompt = buildStaffEventImportPrompt({ venueName: 'THE EATERY' })
    expect(prompt).toContain('THE EATERY')
    expect(prompt).toContain('"event"')
    expect(prompt).toContain('"attendanceRequired"')
    expect(prompt).toContain('"endDate"')
    expect(prompt).toContain('Never invent')
  })

  it('explains the end time, end date and 12-hour conversion', () => {
    const prompt = buildStaffEventImportPrompt()
    expect(prompt).toContain('17:00')
    expect(prompt).toContain('later day')
    expect(prompt).toContain('leave endTime out')
  })
})

describe('parseStaffEventImportAnswer', () => {
  it('parses a fenced JSON event', () => {
    const result = parseStaffEventImportAnswer('```json\n' + JSON.stringify({
      event: {
        title: 'team briefing',
        date: '2026-11-12',
        startTime: '18:00',
        endTime: '20:00',
        location: 'FUNCTION ROOM',
        description: 'Monthly briefing.',
        attendanceRequired: true,
        allowMaybe: 'yes',
        requireDeclineReason: false,
        department: 'kitchen',
      },
    }) + '\n```')
    expect('error' in result).toBe(false)
    if ('error' in result) return
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0].values).toMatchObject({
      title: 'TEAM BRIEFING',
      date: '2026-11-12',
      startTime: '18:00',
      endTime: '20:00',
      location: 'FUNCTION ROOM',
      attendanceRequired: true,
      allowMaybe: true,
      requireDeclineReason: false,
      audienceKind: 'DEPARTMENT',
      audienceName: 'KITCHEN',
    })
    expect(result.rows[0].action).toBe('CREATE')
  })

  it('accepts the first event of an events array and ISO date-times', () => {
    const result = parseStaffEventImportAnswer(JSON.stringify({
      events: [
        { title: 'BRIEFING', start: '2026-11-12T18:30:00', end: '2026-11-12T19:30:00', audience: 'POSITION: DUTY MANAGER' },
        { title: 'SECOND', date: '2026-12-01', startTime: '09:00', endTime: '10:00' },
      ],
    }))
    expect('error' in result).toBe(false)
    if ('error' in result) return
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0].values).toMatchObject({
      title: 'BRIEFING',
      date: '2026-11-12',
      startTime: '18:30',
      endTime: '19:30',
      audienceKind: 'POSITION',
      audienceName: 'DUTY MANAGER',
    })
  })

  it('parses an all-day event without times', () => {
    const result = parseStaffEventImportAnswer(JSON.stringify({ event: { title: 'TRAINING DAY', date: '2026-11-12', allDay: true } }))
    expect('error' in result).toBe(false)
    if ('error' in result) return
    expect(result.rows[0].values).toMatchObject({ allDay: true, startTime: '', endTime: '' })
    expect(result.rows[0].include).toBe(true)
  })

  it('defaults a missing end time to start + 1 hour and keeps the row importable', () => {
    const result = parseStaffEventImportAnswer(JSON.stringify({ event: { title: 'BRIEFING', date: '2026-11-12', startTime: '18:00' } }))
    expect('error' in result).toBe(false)
    if ('error' in result) return
    expect(result.rows[0].values).toMatchObject({ startTime: '18:00', endTime: '19:00', endDate: '2026-11-12' })
    expect(result.rows[0].include).toBe(true)
    expect(result.rows[0].action).toBe('CREATE')
    expect(result.rows[0].issues.some((i) => i.severity === 'WARNING')).toBe(true)
  })

  it('converts 12-hour times instead of reading them 12 hours out', () => {
    const result = parseStaffEventImportAnswer(JSON.stringify({
      event: { title: 'BRIEFING', date: '2026-11-12', startTime: '5:00 PM', endTime: '7pm' },
    }))
    if ('error' in result) throw new Error(result.error)
    expect(result.rows[0].values).toMatchObject({ startTime: '17:00', endTime: '19:00' })
    expect(result.rows[0].issues.some((i) => i.severity === 'ERROR')).toBe(false)
  })

  it('reads noon and midnight correctly', () => {
    const noon = parseStaffEventImportAnswer(JSON.stringify({
      event: { title: 'LUNCH', date: '2026-11-12', startTime: '12:00 PM', endTime: '1:30 PM' },
    }))
    if ('error' in noon) throw new Error(noon.error)
    expect(noon.rows[0].values).toMatchObject({ startTime: '12:00', endTime: '13:30' })

    const midnight = parseStaffEventImportAnswer(JSON.stringify({
      event: { title: 'NIGHT', date: '2026-11-12', startTime: '12:00 AM', endTime: '2:00 AM' },
    }))
    if ('error' in midnight) throw new Error(midnight.error)
    expect(midnight.rows[0].values).toMatchObject({ startTime: '00:00', endTime: '02:00' })
  })

  it('splits a range that the answer put in one field', () => {
    const result = parseStaffEventImportAnswer(JSON.stringify({ event: { title: 'BRIEFING', date: '2026-11-12', startTime: '18:00-20:00' } }))
    if ('error' in result) throw new Error(result.error)
    expect(result.rows[0].values).toMatchObject({ startTime: '18:00', endTime: '20:00' })
    expect(result.rows[0].issues.some((i) => i.severity === 'ERROR')).toBe(false)
  })

  it('does not mistake the date digits for a clock time', () => {
    const result = parseStaffEventImportAnswer(JSON.stringify({
      events: [{ title: 'BRIEFING', start: '2026-11-12T18:30:00', end: '2026-11-12T19:30:00' }],
    }))
    if ('error' in result) throw new Error(result.error)
    expect(result.rows[0].values).toMatchObject({ startTime: '18:30', endTime: '19:30' })
  })

  it('threads an explicit end date and reads an ISO cross-day end', () => {
    const explicit = parseStaffEventImportAnswer(JSON.stringify({
      event: { title: 'CONFERENCE', date: '2026-11-12', endDate: '2026-11-14', startTime: '09:00', endTime: '17:00' },
    }))
    if ('error' in explicit) throw new Error(explicit.error)
    expect(explicit.rows[0].values).toMatchObject({ date: '2026-11-12', endDate: '2026-11-14' })

    const iso = parseStaffEventImportAnswer(JSON.stringify({
      event: { title: 'LATE', start: '2026-11-12T22:00:00', end: '2026-11-13T01:00:00' },
    }))
    if ('error' in iso) throw new Error(iso.error)
    expect(iso.rows[0].values).toMatchObject({ date: '2026-11-12', endDate: '2026-11-13', endTime: '01:00' })
  })

  it('errors when the end date is before the start date', () => {
    const result = parseStaffEventImportAnswer(JSON.stringify({
      event: { title: 'BRIEFING', date: '2026-11-12', endDate: '2026-11-10', startTime: '18:00', endTime: '20:00' },
    }))
    if ('error' in result) throw new Error(result.error)
    expect(result.rows[0].include).toBe(false)
    expect(result.rows[0].action).toBe('SKIP')
    expect(result.rows[0].issues.some((i) => i.severity === 'ERROR' && i.field === 'endDate')).toBe(true)
  })

  it('keeps a missing start time an error', () => {
    const result = parseStaffEventImportAnswer(JSON.stringify({ event: { title: 'BRIEFING', date: '2026-11-12', endTime: '20:00' } }))
    if ('error' in result) throw new Error(result.error)
    expect(result.rows[0].include).toBe(false)
    expect(result.rows[0].issues.some((i) => i.severity === 'ERROR' && i.field === 'startTime')).toBe(true)
  })

  it('reads a multi-day all-day event', () => {
    const result = parseStaffEventImportAnswer(JSON.stringify({
      event: { title: 'FESTIVAL', date: '2026-11-12', endDate: '2026-11-14', allDay: true },
    }))
    if ('error' in result) throw new Error(result.error)
    expect(result.rows[0].values).toMatchObject({ allDay: true, endDate: '2026-11-14', startTime: '', endTime: '' })
    expect(result.rows[0].include).toBe(true)
    expect(result.rows[0].issues).toHaveLength(0)
  })

  it('returns an error for no JSON, invalid JSON or no event', () => {
    expect(parseStaffEventImportAnswer('nope')).toEqual({ error: 'NO JSON FOUND IN THE ANSWER' })
    expect(parseStaffEventImportAnswer('```json\n{"event": nope}\n```')).toEqual({ error: 'THE ANSWER IS NOT VALID JSON' })
    expect(parseStaffEventImportAnswer('```json\n{}\n```')).toEqual({ error: 'NO EVENT FOUND IN THE ANSWER' })
  })
})

describe('matchStaffEventRows', () => {
  it('matches an existing event by title and date so a re-import skips it', () => {
    const parsed = parseStaffEventImportAnswer(JSON.stringify({ event: { title: 'BRIEFING', date: '2026-11-12', startTime: '18:00', endTime: '20:00' } }))
    if ('error' in parsed) throw new Error(parsed.error)
    const rows = matchStaffEventRows(parsed.rows, [{ id: 'e1', name: 'BRIEFING|2026-11-12' }])
    expect(rows[0].action).toBe('SKIP')
    expect(rows[0].match).toMatchObject({ status: 'MATCH', targetId: 'e1' })
  })

  it('leaves a new date as a CREATE row', () => {
    const parsed = parseStaffEventImportAnswer(JSON.stringify({ event: { title: 'BRIEFING', date: '2026-11-19', startTime: '18:00', endTime: '20:00' } }))
    if ('error' in parsed) throw new Error(parsed.error)
    const rows = matchStaffEventRows(parsed.rows, [{ id: 'e1', name: 'BRIEFING|2026-11-12' }])
    expect(rows[0].action).toBe('CREATE')
  })
})
