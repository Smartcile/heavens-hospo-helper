import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DLC_NOTIFICATION_EMAIL,
  DEFAULT_POLICE_NOTIFICATION_EMAIL,
  addWorkingDays,
  buildManagerChangeEmail,
  deriveDutyManagerStates,
  managerChangeCalendarEntries,
  managerChangeKindLabel,
  normaliseManagerChangeInput,
  notificationDeadline,
  outstandingRecipients,
  redactManagerChange,
  resolveManagerChangeRecipient,
  type ManagerChangeCalendarRowLike,
} from './manager-changes'

const TODAY = '2026-12-16'

function validInput(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'NEW_CERTIFICATE_HOLDER',
    staffId: 's1',
    effectiveFrom: '2026-12-18',
    ...overrides,
  }
}

describe('normaliseManagerChangeInput', () => {
  it('accepts a new certificate holder change and normalises blanks', () => {
    const result = normaliseManagerChangeInput(
      validInput({
        certificateNumber: 'DM-2026/00417',
        certificateExpiry: '2027-06-05',
        notes: '  renewed  ',
        effectiveTo: '2027-01-01',
      }),
    )
    expect(result).toEqual({
      ok: true,
      value: {
        kind: 'NEW_CERTIFICATE_HOLDER',
        staffId: 's1',
        effectiveFrom: '2026-12-18',
        effectiveTo: null,
        replacedStaffId: null,
        replacesName: null,
        reason: null,
        licenceId: null,
        certificateNumber: 'DM-2026/00417',
        certificateExpiry: '2027-06-05',
        dateOfBirth: null,
        residentialAddress: null,
        notes: 'renewed',
      },
    })
  })

  it('requires kind, staff and effectiveFrom', () => {
    expect(normaliseManagerChangeInput(validInput({ kind: 'NOPE' }))).toEqual({
      ok: false,
      error: 'CHOOSE THE TYPE OF CHANGE',
    })
    expect(normaliseManagerChangeInput(validInput({ kind: undefined }))).toMatchObject({ ok: false })
    expect(normaliseManagerChangeInput(validInput({ staffId: '  ' }))).toEqual({
      ok: false,
      error: 'CHOOSE A STAFF MEMBER',
    })
    expect(normaliseManagerChangeInput(validInput({ effectiveFrom: '' }))).toEqual({
      ok: false,
      error: 'CHOOSE AN EFFECTIVE DATE',
    })
  })

  it('rejects impossible dates and an end date before the start', () => {
    expect(normaliseManagerChangeInput(validInput({ effectiveFrom: '2026-02-30' }))).toEqual({
      ok: false,
      error: 'THE EFFECTIVE FROM DATE IS NOT A VALID DATE',
    })
    expect(
      normaliseManagerChangeInput(
        validInput({
          kind: 'TEMPORARY_MANAGER',
          effectiveTo: '2026-12-17',
          replacesName: 'JANE DOE',
          reason: 'Leave',
        }),
      ),
    ).toEqual({
      ok: false,
      error: 'THE EFFECTIVE TO DATE CANNOT BE BEFORE THE EFFECTIVE FROM DATE',
    })
  })

  it('requires effectiveTo, who they are replacing and a reason for temporary/acting changes', () => {
    const temp = { kind: 'TEMPORARY_MANAGER', effectiveFrom: '2026-12-18' }
    expect(normaliseManagerChangeInput(validInput(temp))).toEqual({
      ok: false,
      error: 'CHOOSE AN EFFECTIVE TO DATE FOR THIS CHANGE',
    })
    expect(
      normaliseManagerChangeInput(validInput({ ...temp, effectiveTo: '2026-12-20' })),
    ).toEqual({ ok: false, error: 'RECORD WHO THIS MANAGER IS REPLACING' })
    expect(
      normaliseManagerChangeInput(
        validInput({ ...temp, effectiveTo: '2026-12-20', replacedStaffId: 's2' }),
      ),
    ).toEqual({ ok: false, error: 'GIVE A REASON FOR THIS CHANGE' })

    const acting = normaliseManagerChangeInput(
      validInput({
        kind: 'ACTING_MANAGER',
        effectiveFrom: '2026-12-18',
        effectiveTo: '2026-12-20',
        replacesName: 'Ben Smith',
        reason: 'Secondment',
      }),
    )
    expect(acting).toMatchObject({
      ok: true,
      value: {
        kind: 'ACTING_MANAGER',
        effectiveTo: '2026-12-20',
        replacesName: 'Ben Smith',
        reason: 'Secondment',
      },
    })
  })

  it('accepts a termination with effectiveFrom only and preserves certificate number casing', () => {
    const result = normaliseManagerChangeInput({
      kind: 'termination',
      staffId: 's1',
      effectiveFrom: '2026-12-18',
      certificateNumber: 'dm-abc/19',
      effectiveTo: '2026-12-20',
    })
    expect(result).toMatchObject({
      ok: true,
      value: {
        kind: 'TERMINATION',
        certificateNumber: 'dm-abc/19',
        effectiveTo: null,
      },
    })
  })

  it('validates optional date fields', () => {
    expect(
      normaliseManagerChangeInput(validInput({ certificateExpiry: '2026-13-01' })),
    ).toEqual({ ok: false, error: 'THE CERTIFICATE EXPIRY IS NOT A VALID DATE' })
    expect(normaliseManagerChangeInput(validInput({ dateOfBirth: 'nope' }))).toEqual({
      ok: false,
      error: 'THE DATE OF BIRTH IS NOT A VALID DATE',
    })
    expect(
      normaliseManagerChangeInput(validInput({ dateOfBirth: '1990-05-01', residentialAddress: ' 1 Road  ' })),
    ).toMatchObject({
      ok: true,
      value: { dateOfBirth: '1990-05-01', residentialAddress: '1 Road' },
    })
  })

  it('maps kind labels', () => {
    expect(managerChangeKindLabel('NEW_CERTIFICATE_HOLDER')).toBe('NEW CERTIFICATE HOLDER MANAGER')
    expect(managerChangeKindLabel('TEMPORARY_MANAGER')).toBe('TEMPORARY MANAGER (s.229)')
    expect(managerChangeKindLabel('ACTING_MANAGER')).toBe('ACTING MANAGER (s.230)')
    expect(managerChangeKindLabel('TERMINATION')).toBe('TERMINATION / CANCELLATION')
  })
})

describe('addWorkingDays', () => {
  it('skips weekends (Friday + 2 = Tuesday)', () => {
    expect(addWorkingDays('2026-12-18', 2)).toBe('2026-12-22')
    expect(addWorkingDays('2026-12-14', 2)).toBe('2026-12-16')
    expect(addWorkingDays('2026-12-19', 2)).toBe('2026-12-22') // weekend start
  })

  it('skips national/venue public holiday keys', () => {
    // Monday 21-12-2026 is treated as a holiday → Tue 22 (1), Wed 23 (2).
    expect(addWorkingDays('2026-12-18', 2, ['2026-12-21'])).toBe('2026-12-23')
    // Friday holiday → Mon 21 (1), Tue 22 (2).
    expect(addWorkingDays('2026-12-17', 2, ['2026-12-18'])).toBe('2026-12-22')
  })

  it('counts calendar days across the NZ DST boundary (no timezone/DST shift)', () => {
    // NZ DST starts Sun 27-09-2026; Fri 25 + 2 working days = Tue 29.
    expect(addWorkingDays('2026-09-25', 2)).toBe('2026-09-29')
    expect(addWorkingDays('2027-01-01', 1)).toBe('2027-01-04')
  })

  it('returns null for an invalid start and handles zero days', () => {
    expect(addWorkingDays('2026-02-30', 2)).toBeNull()
    expect(addWorkingDays('2026-12-18', 0)).toBe('2026-12-18')
  })
})

describe('notification state + deadline', () => {
  it('lists outstanding recipients in stable order', () => {
    expect(outstandingRecipients([])).toEqual(['DLC', 'POLICE'])
    expect(
      outstandingRecipients([{ recipient: 'DLC', notifiedAt: '2026-12-16T00:00:00.000Z' }]),
    ).toEqual(['POLICE'])
    expect(
      outstandingRecipients([
        { recipient: 'DLC', notifiedAt: '2026-12-16T00:00:00.000Z' },
        { recipient: 'POLICE', notifiedAt: new Date('2026-12-16T00:00:00.000Z') },
      ]),
    ).toEqual([])
  })

  it('ignores soft-deleted rows and rows with no notifiedAt', () => {
    expect(
      outstandingRecipients([
        { recipient: 'DLC', notifiedAt: '2026-12-16T00:00:00.000Z', deletedAt: '2026-12-16T01:00:00.000Z' },
        { recipient: 'POLICE', notifiedAt: null },
      ]),
    ).toEqual(['DLC', 'POLICE'])
  })

  it('marks a change MET when nothing is outstanding', () => {
    const deadline = notificationDeadline({
      effectiveFrom: '2026-12-18',
      today: TODAY,
      outstanding: false,
    })
    expect(deadline).toMatchObject({ status: 'MET', overdue: false, label: 'NOTIFICATIONS MET', deadline: '2026-12-22' })
  })

  it('is DUE until the deadline day and OVERDUE the day after', () => {
    const due = notificationDeadline({
      effectiveFrom: '2026-12-18',
      today: '2026-12-22',
      outstanding: true,
    })
    expect(due).toEqual({
      deadline: '2026-12-22',
      status: 'DUE',
      label: 'DUE 22-12-2026',
      overdue: false,
    })

    const overdue = notificationDeadline({
      effectiveFrom: '2026-12-18',
      today: '2026-12-23',
      outstanding: true,
    })
    expect(overdue).toEqual({
      deadline: '2026-12-22',
      status: 'OVERDUE',
      label: 'OVERDUE — DUE 22-12-2026',
      overdue: true,
    })
  })

  it('shifts the deadline for public holidays and accepts stored Dates', () => {
    const deadline = notificationDeadline({
      effectiveFrom: new Date('2026-12-18T00:00:00.000Z'),
      today: '2026-12-22',
      holidays: ['2026-12-21'],
      outstanding: true,
    })
    expect(deadline.deadline).toBe('2026-12-23')
    expect(deadline.status).toBe('DUE')
  })
})

describe('buildManagerChangeEmail', () => {
  const change = {
    kind: 'TEMPORARY_MANAGER' as const,
    staffName: 'JANE DOE',
    effectiveFrom: '2026-12-18',
    effectiveTo: '2026-12-20',
    replacesName: 'BEN SMITH',
    reason: 'Annual leave',
    certificateNumber: 'DM-2026/00417',
    certificateExpiry: '2027-06-05',
  }
  const venue = { name: 'TEST VENUE', address: '1 Example Street, Auckland' }

  it('uses the form-footer default recipients when settings are blank', () => {
    expect(resolveManagerChangeRecipient('DLC', null)).toBe(DEFAULT_DLC_NOTIFICATION_EMAIL)
    expect(resolveManagerChangeRecipient('POLICE', { dlc: '  ', police: '' })).toBe(
      DEFAULT_POLICE_NOTIFICATION_EMAIL,
    )
    expect(DEFAULT_DLC_NOTIFICATION_EMAIL).toBe('managernotifications@aucklandcouncil.govt.nz')
    expect(DEFAULT_POLICE_NOTIFICATION_EMAIL).toBe('TMAlcoholAdmin@police.govt.nz')
  })

  it('prefers venue-configured addresses and builds a copyable DLC email', () => {
    const email = buildManagerChangeEmail({
      recipient: 'DLC',
      change,
      venue,
      emails: { dlc: ' dlc@example.org ', police: 'police@example.org' },
    })
    expect(email.to).toBe('dlc@example.org')
    expect(email.subject).toBe(
      'DLC notice of management change: JANE DOE — TEMPORARY MANAGER (s.229)',
    )
    expect(email.body).toContain('To: DISTRICT LICENSING COMMITTEE (DLC)')
    expect(email.body).toContain('Manager: JANE DOE')
    expect(email.body).toContain('Effective from: 18-12-2026')
    expect(email.body).toContain('Effective to: 20-12-2026')
    expect(email.body).toContain('Replacing: BEN SMITH')
    expect(email.body).toContain('Reason: Annual leave')
    expect(email.body).toContain('Certificate number: DM-2026/00417')
    expect(email.body).toContain('Certificate expiry: 05-06-2027')
    expect(email.body).toContain('Venue: TEST VENUE')
    expect(email.body).toContain('Address: 1 Example Street, Auckland')
    expect(email.body).toContain(
      'Attach the completed Notice of Management Change (council form) to this email before sending.',
    )
    expect(email.mailto.startsWith('mailto:dlc@example.org?subject=')).toBe(true)
    expect(email.mailto).toContain(encodeURIComponent(email.subject))
  })

  it('falls back to the police default and never includes sensitive fields', () => {
    const leaked = {
      ...change,
      dateOfBirth: '1990-01-01',
      residentialAddress: '42 SECRET ROAD',
    }
    const email = buildManagerChangeEmail({
      recipient: 'POLICE',
      change: leaked,
      venue,
      emails: null,
    })
    expect(email.to).toBe(DEFAULT_POLICE_NOTIFICATION_EMAIL)
    expect(email.body).toContain('To: NEW ZEALAND POLICE (ALCOHOL LICENSING)')
    expect(email.body).not.toContain('1990-01-01')
    expect(email.body).not.toContain('42 SECRET ROAD')
    expect(email.body).not.toContain('Date of birth')
    expect(email.body).not.toContain('Residential')
  })

  it('omits missing change fields instead of inventing them', () => {
    const email = buildManagerChangeEmail({
      recipient: 'DLC',
      change: { kind: 'TERMINATION', staffName: 'JANE DOE' },
      venue: {},
    })
    expect(email.subject).toBe('DLC notice of management change: JANE DOE — TERMINATION / CANCELLATION')
    expect(email.body).not.toContain('Effective from:')
    expect(email.body).not.toContain('Effective to:')
    expect(email.body).not.toContain('Replacing:')
    expect(email.body).not.toContain('Reason:')
    expect(email.body).not.toContain('Certificate number:')
    expect(email.body).not.toContain('Venue:')
  })
})

describe('redactManagerChange', () => {
  it('removes the sensitive keys entirely rather than nulling them', () => {
    const safe = redactManagerChange({
      id: 'c1',
      staffName: 'JANE DOE',
      dateOfBirth: '1990-01-01',
      residentialAddress: '42 SECRET ROAD',
    }) as Record<string, unknown>
    expect(safe).toEqual({ id: 'c1', staffName: 'JANE DOE' })
    expect('dateOfBirth' in safe).toBe(false)
    expect('residentialAddress' in safe).toBe(false)
  })
})

describe('deriveDutyManagerStates', () => {
  it('derives CURRENT from a new certificate holder and closes it on the latest termination', () => {
    const states = deriveDutyManagerStates(
      [
        {
          id: 'c1',
          staffId: 's1',
          staffName: 'JANE DOE',
          kind: 'NEW_CERTIFICATE_HOLDER',
          effectiveFrom: '2026-01-01',
          certificateNumber: 'DM-1',
          certificateExpiry: '2027-01-01',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'c2',
          staffId: 's1',
          staffName: 'JANE DOE',
          kind: 'TERMINATION',
          effectiveFrom: '2026-12-01',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      TODAY,
    )
    expect(states).toHaveLength(1)
    expect(states[0]).toMatchObject({
      staffId: 's1',
      status: 'TERMINATED',
      stillEmployed: false,
      terminatedOn: '2026-12-01',
      latestChangeId: 'c2',
    })
  })

  it('reopens the appointment when a later appointment follows a termination', () => {
    const states = deriveDutyManagerStates(
      [
        { id: 'c1', staffId: 's1', staffName: 'JANE DOE', kind: 'NEW_CERTIFICATE_HOLDER', effectiveFrom: '2026-01-01' },
        { id: 'c2', staffId: 's1', staffName: 'JANE DOE', kind: 'TERMINATION', effectiveFrom: '2026-06-01' },
        { id: 'c3', staffId: 's1', staffName: 'JANE DOE', kind: 'NEW_CERTIFICATE_HOLDER', effectiveFrom: '2026-09-01' },
      ],
      TODAY,
    )
    expect(states[0]).toMatchObject({ status: 'CURRENT', stillEmployed: true, terminatedOn: null, latestChangeId: 'c3' })
  })

  it('treats a temporary period as ACTIVE through its end day and ENDED afterwards', () => {
    const change = {
      id: 'c1',
      staffId: 's1',
      staffName: 'JANE DOE',
      kind: 'TEMPORARY_MANAGER' as const,
      effectiveFrom: '2026-12-14',
      effectiveTo: '2026-12-16',
    }
    expect(deriveDutyManagerStates([change], '2026-12-16')[0]).toMatchObject({
      status: 'TEMPORARY',
      stillEmployed: true,
      effectiveTo: '2026-12-16',
    })
    expect(deriveDutyManagerStates([change], '2026-12-17')[0]).toMatchObject({
      status: 'ENDED',
      stillEmployed: false,
    })
  })

  it('shows a future appointment as UPCOMING and ignores future terminations as of today', () => {
    const upcoming = deriveDutyManagerStates(
      [
        {
          id: 'c1',
          staffId: 's1',
          staffName: 'JANE DOE',
          kind: 'ACTING_MANAGER',
          effectiveFrom: '2026-12-20',
          effectiveTo: '2026-12-24',
        },
      ],
      TODAY,
    )
    expect(upcoming[0]).toMatchObject({ status: 'UPCOMING', stillEmployed: true })

    const active = deriveDutyManagerStates(
      [
        { id: 'c1', staffId: 's1', staffName: 'JANE DOE', kind: 'NEW_CERTIFICATE_HOLDER', effectiveFrom: '2026-01-01' },
        { id: 'c2', staffId: 's1', staffName: 'JANE DOE', kind: 'TERMINATION', effectiveFrom: '2026-12-20' },
      ],
      TODAY,
    )
    expect(active[0]).toMatchObject({ status: 'CURRENT', stillEmployed: true, terminatedOn: null })
  })

  it('sorts by staff name and handles a termination with no prior appointment', () => {
    const states = deriveDutyManagerStates(
      [
        { id: 'c1', staffId: 's2', staffName: 'BEN SMITH', kind: 'NEW_CERTIFICATE_HOLDER', effectiveFrom: '2026-01-01' },
        { id: 'c2', staffId: 's1', staffName: 'AMY TAUTAU', kind: 'TERMINATION', effectiveFrom: '2026-12-01' },
      ],
      TODAY,
    )
    expect(states.map((s) => s.staffName)).toEqual(['AMY TAUTAU', 'BEN SMITH'])
    expect(states[0]).toMatchObject({ status: 'TERMINATED', stillEmployed: false })
  })
})

describe('managerChangeCalendarEntries (#438)', () => {
  const NOVEMBER = { firstKey: '2026-11-01', lastKey: '2026-11-30' }

  function calendarRow(
    overrides: Partial<ManagerChangeCalendarRowLike> = {},
  ): ManagerChangeCalendarRowLike {
    return {
      id: 'c1',
      staffName: 'JANE DOE',
      kind: 'NEW_CERTIFICATE_HOLDER',
      effectiveFrom: '2026-11-12',
      effectiveTo: null,
      deadline: '2026-11-16',
      deadlineStatus: 'DUE',
      outstanding: ['DLC', 'POLICE'],
      ...overrides,
    }
  }

  it('places EFFECTIVE on effectiveFrom only for a new certificate holder or termination', () => {
    const holder = managerChangeCalendarEntries(
      [calendarRow({ outstanding: [], deadlineStatus: 'MET', deadline: null })],
      NOVEMBER,
    )
    expect(Object.keys(holder)).toEqual(['2026-11-12'])
    expect(holder['2026-11-12']).toEqual([
      {
        id: 'c1',
        staffName: 'JANE DOE',
        kind: 'NEW_CERTIFICATE_HOLDER',
        phase: 'EFFECTIVE',
        effectiveFrom: '2026-11-12',
        effectiveTo: null,
        deadline: null,
        deadlineStatus: 'MET',
        outstanding: [],
      },
    ])

    const termination = managerChangeCalendarEntries(
      [
        calendarRow({
          id: 'c2',
          kind: 'TERMINATION',
          effectiveFrom: '2026-11-18',
          outstanding: [],
          deadlineStatus: 'MET',
          deadline: null,
        }),
      ],
      NOVEMBER,
    )
    expect(Object.keys(termination)).toEqual(['2026-11-18'])
    expect(termination['2026-11-18'][0]).toMatchObject({ id: 'c2', kind: 'TERMINATION', phase: 'EFFECTIVE' })
  })

  it('spans every covered day for temporary and acting periods, clipped to the window', () => {
    const temp = managerChangeCalendarEntries(
      [
        calendarRow({
          id: 'c-temp',
          kind: 'TEMPORARY_MANAGER',
          effectiveFrom: '2026-10-30',
          effectiveTo: '2026-11-03',
          outstanding: [],
          deadlineStatus: 'MET',
          deadline: null,
        }),
      ],
      NOVEMBER,
    )
    expect(Object.keys(temp).sort()).toEqual(['2026-11-01', '2026-11-02', '2026-11-03'])
    for (const key of Object.keys(temp)) {
      expect(temp[key][0]).toMatchObject({ id: 'c-temp', phase: 'EFFECTIVE', effectiveTo: '2026-11-03' })
    }

    const acting = managerChangeCalendarEntries(
      [
        calendarRow({
          id: 'c-acting',
          kind: 'ACTING_MANAGER',
          effectiveFrom: '2026-11-28',
          effectiveTo: '2026-12-02',
          outstanding: [],
          deadlineStatus: 'MET',
          deadline: null,
        }),
      ],
      NOVEMBER,
    )
    expect(Object.keys(acting).sort()).toEqual(['2026-11-28', '2026-11-29', '2026-11-30'])
  })

  it('falls back to the single effectiveFrom day when a span end is missing or invalid', () => {
    for (const effectiveTo of [null, 'not-a-day', '2026-11-10']) {
      const lane = managerChangeCalendarEntries(
        [
          calendarRow({
            kind: 'TEMPORARY_MANAGER',
            effectiveFrom: '2026-11-12',
            effectiveTo,
            outstanding: [],
            deadlineStatus: 'MET',
            deadline: null,
          }),
        ],
        NOVEMBER,
      )
      expect(Object.keys(lane)).toEqual(['2026-11-12'])
      expect(lane['2026-11-12'][0]).toMatchObject({ phase: 'EFFECTIVE', effectiveTo: null })
    }
  })

  it('adds DEADLINE on the computed day only while outstanding and not MET', () => {
    const due = managerChangeCalendarEntries(
      [calendarRow({ deadline: '2026-11-16', deadlineStatus: 'DUE', outstanding: ['POLICE'] })],
      NOVEMBER,
    )
    expect(due['2026-11-12'][0]).toMatchObject({ phase: 'EFFECTIVE' })
    expect(due['2026-11-16']).toEqual([
      expect.objectContaining({
        id: 'c1',
        phase: 'DEADLINE',
        deadline: '2026-11-16',
        deadlineStatus: 'DUE',
        outstanding: ['POLICE'],
      }),
    ])

    const overdue = managerChangeCalendarEntries(
      [calendarRow({ deadline: '2026-11-16', deadlineStatus: 'OVERDUE', outstanding: ['DLC'] })],
      NOVEMBER,
    )
    expect(overdue['2026-11-16'][0]).toMatchObject({ phase: 'DEADLINE', deadlineStatus: 'OVERDUE' })

    const met = managerChangeCalendarEntries(
      [calendarRow({ deadline: '2026-11-16', deadlineStatus: 'MET', outstanding: [] })],
      NOVEMBER,
    )
    expect(Object.keys(met)).toEqual(['2026-11-12'])
    expect(met['2026-11-12'][0]).toMatchObject({ phase: 'EFFECTIVE' })

    const notOutstanding = managerChangeCalendarEntries(
      [calendarRow({ deadline: '2026-11-16', deadlineStatus: 'DUE', outstanding: [] })],
      NOVEMBER,
    )
    expect(Object.keys(notOutstanding)).toEqual(['2026-11-12'])

    const noDeadline = managerChangeCalendarEntries(
      [calendarRow({ deadline: null, deadlineStatus: 'DUE', outstanding: ['DLC'] })],
      NOVEMBER,
    )
    expect(Object.keys(noDeadline)).toEqual(['2026-11-12'])
  })

  it('skips invalid day keys, out-of-window days and invalid windows', () => {
    const lane = managerChangeCalendarEntries(
      [
        calendarRow({ id: 'c1', effectiveFrom: 'not-a-day' }),
        calendarRow({
          id: 'c2',
          effectiveFrom: '2026-10-30',
          deadline: '2026-10-31',
          outstanding: ['DLC'],
          deadlineStatus: 'OVERDUE',
        }),
        calendarRow({
          id: 'c3',
          effectiveFrom: '2026-11-12',
          deadline: '2026-11-16',
          outstanding: ['DLC'],
        }),
        calendarRow({
          id: 'c4',
          effectiveFrom: '2026-11-20',
          deadline: 'bad-deadline',
          outstanding: ['DLC'],
        }),
      ],
      NOVEMBER,
    )
    expect(lane['2026-10-30']).toBeUndefined()
    expect(lane['2026-10-31']).toBeUndefined()
    expect(lane['2026-11-12'][0]).toMatchObject({ id: 'c3', phase: 'EFFECTIVE' })
    expect(lane['2026-11-16'][0]).toMatchObject({ id: 'c3', phase: 'DEADLINE' })
    expect(lane['2026-11-20'][0]).toMatchObject({ id: 'c4', phase: 'EFFECTIVE' })

    expect(managerChangeCalendarEntries([calendarRow()], { firstKey: '2026-11-30', lastKey: '2026-11-01' })).toEqual({})
    expect(managerChangeCalendarEntries([calendarRow()], { firstKey: 'bad', lastKey: '2026-11-30' })).toEqual({})
  })

  it('orders EFFECTIVE before DEADLINE, then staffName and id', () => {
    const lane = managerChangeCalendarEntries(
      [
        calendarRow({
          id: 'c2',
          staffName: 'JANE DOE',
          effectiveFrom: '2026-11-12',
          deadline: '2026-11-12',
          deadlineStatus: 'DUE',
          outstanding: ['DLC'],
        }),
        calendarRow({
          id: 'c1',
          staffName: 'JANE DOE',
          kind: 'TERMINATION',
          effectiveFrom: '2026-11-12',
          deadline: null,
          deadlineStatus: 'MET',
          outstanding: [],
        }),
        calendarRow({
          id: 'c3',
          staffName: 'AMY TAUTAU',
          effectiveFrom: '2026-11-12',
          deadline: '2026-11-12',
          deadlineStatus: 'OVERDUE',
          outstanding: ['POLICE'],
        }),
      ],
      NOVEMBER,
    )
    expect(
      lane['2026-11-12'].map((entry) => `${entry.phase}:${entry.staffName}:${entry.id}`),
    ).toEqual([
      'EFFECTIVE:AMY TAUTAU:c3',
      'EFFECTIVE:JANE DOE:c1',
      'EFFECTIVE:JANE DOE:c2',
      'DEADLINE:AMY TAUTAU:c3',
      'DEADLINE:JANE DOE:c2',
    ])
  })
})
