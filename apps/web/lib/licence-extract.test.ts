import { describe, expect, it } from 'vitest'
import {
  matchUniqueLicenceOption,
  parseLicenceDate,
  parseLicenceText,
} from './licence-extract'
import {
  DLC_CERTIFICATE_TEXT,
  DUTY_MANAGER_CERTIFICATE_TEXT,
  POLICE_CERTIFICATE_TEXT,
} from './__fixtures__/licence-text'

describe('parseLicenceDate', () => {
  it('parses day-first numeric, day-month-name and ISO dates', () => {
    expect(parseLicenceDate('05/06/2026')).toBe('2026-06-05')
    expect(parseLicenceDate('5-6-2026')).toBe('2026-06-05')
    expect(parseLicenceDate('5.6.26')).toBe('2026-06-05')
    expect(parseLicenceDate('5 June 2026')).toBe('2026-06-05')
    expect(parseLicenceDate('12 March 2026')).toBe('2026-03-12')
    expect(parseLicenceDate('1st July 2026')).toBe('2026-07-01')
    expect(parseLicenceDate('2026-06-05')).toBe('2026-06-05')
  })

  it('rejects impossible dates and rollover', () => {
    expect(parseLicenceDate('31/02/2026')).toBeNull()
    expect(parseLicenceDate('29/02/2025')).toBeNull()
    expect(parseLicenceDate('32/01/2026')).toBeNull()
    expect(parseLicenceDate('00/01/2026')).toBeNull()
    expect(parseLicenceDate('13/13/2026')).toBeNull()
    expect(parseLicenceDate('31 April 2026')).toBeNull()
  })

  it('handles leap days', () => {
    expect(parseLicenceDate('29/02/2024')).toBe('2024-02-29')
    expect(parseLicenceDate('29 February 2024')).toBe('2024-02-29')
  })

  it('does not treat month-first named dates as day-first', () => {
    expect(parseLicenceDate('June 5 2026')).toBeNull()
    expect(parseLicenceDate('March 12, 2026')).toBeNull()
  })

  it('returns null for blank or non-string values', () => {
    expect(parseLicenceDate('')).toBeNull()
    expect(parseLicenceDate('   ')).toBeNull()
    expect(parseLicenceDate('not a date')).toBeNull()
    expect(parseLicenceDate(null)).toBeNull()
    expect(parseLicenceDate(undefined)).toBeNull()
  })
})

describe('parseLicenceText — layouts', () => {
  it('reads the Duty Manager certificate fixture', () => {
    const result = parseLicenceText(DUTY_MANAGER_CERTIFICATE_TEXT)
    expect(result.layout).toBe('DUTY_MANAGER')
    expect(result).toMatchObject({
      licenceNumber: 'DM-2026/00417',
      issuedOn: '2026-06-05',
      expiresOn: '2027-06-05',
      holderName: 'JANE Q EXAMPLE',
      licenceTypeName: 'DUTY MANAGER CERTIFICATE',
      issuingAuthority: 'AUCKLAND COUNCIL',
    })
    expect(result.warnings).toEqual([])
  })

  it('reads the DLC fixture day-first and without a Duty Manager misdetection', () => {
    const result = parseLicenceText(DLC_CERTIFICATE_TEXT)
    expect(result.layout).toBe('DLC')
    expect(result).toMatchObject({
      licenceNumber: 'MGR-0042/2026',
      issuedOn: '2026-03-12',
      expiresOn: '2027-03-11',
      holderName: 'SAM P EXAMPLE',
      licenceTypeName: "MANAGER'S CERTIFICATE (ALCOHOL)",
      issuingAuthority: 'AUCKLAND DISTRICT LICENSING COMMITTEE',
    })
    expect(result.warnings).toEqual([])
  })

  it('reads the police notification fixture', () => {
    const result = parseLicenceText(POLICE_CERTIFICATE_TEXT)
    expect(result.layout).toBe('POLICE')
    expect(result).toMatchObject({
      licenceNumber: 'POL-2026-8891',
      issuedOn: '2026-07-01',
      expiresOn: '2027-06-30',
      holderName: 'ALEX R EXAMPLE',
      licenceTypeName: 'DUTY MANAGER CERTIFICATE',
      issuingAuthority: 'NEW ZEALAND POLICE',
    })
    expect(result.warnings).toEqual([])
  })
})

describe('parseLicenceText — robustness', () => {
  it('returns null fields and a warning for unknown layout prose', () => {
    const result = parseLicenceText('This is a plain letter with no certificate details at all.')
    expect(result.layout).toBe('UNKNOWN')
    expect(result.licenceNumber).toBeNull()
    expect(result.issuedOn).toBeNull()
    expect(result.expiresOn).toBeNull()
    expect(result.holderName).toBeNull()
    expect(result.licenceTypeName).toBeNull()
    expect(result.issuingAuthority).toBeNull()
    expect(result.warnings.length).toBeGreaterThan(0)
  })

  it('returns null fields and a warning for empty text', () => {
    const result = parseLicenceText('   \n  ')
    expect(result.layout).toBe('UNKNOWN')
    expect(result.licenceNumber).toBeNull()
    expect(result.holderName).toBeNull()
    expect(result.warnings[0]).toMatch(/NO TEXT/)
  })

  it('preserves licence numbers exactly as printed (case, slashes, dashes)', () => {
    const result = parseLicenceText(
      ['Licence Number:  abC-12/2026.7 ', 'Issued On: 01/02/2026', 'Expiry Date: 01/02/2027'].join('\n'),
    )
    expect(result.licenceNumber).toBe('abC-12/2026.7')
  })

  it('reads labels whose value is on the following line', () => {
    const result = parseLicenceText(
      [
        'DUTY MANAGER CERTIFICATE',
        'Licence Number:',
        'DM-999',
        'Name:',
        'PAT TEST',
        'Issue Date:',
        '3 February 2026',
        'Expiry Date:',
        '3 February 2027',
      ].join('\n'),
    )
    expect(result.licenceNumber).toBe('DM-999')
    expect(result.holderName).toBe('PAT TEST')
    expect(result.issuedOn).toBe('2026-02-03')
    expect(result.expiresOn).toBe('2027-02-03')
  })

  it('leaves an unreadable date blank with a warning instead of inventing one', () => {
    const result = parseLicenceText(
      ['Licence Number: X-1', 'Issue Date: 31/02/2026', 'Expiry Date: soon'].join('\n'),
    )
    expect(result.issuedOn).toBeNull()
    expect(result.expiresOn).toBeNull()
    expect(result.warnings.join(' ')).toMatch(/ISSUED DATE/)
    expect(result.warnings.join(' ')).toMatch(/EXPIRY DATE/)
  })

  it('does not treat "Issued By" as the issue date', () => {
    const result = parseLicenceText(
      ['Issued By: SOME COUNCIL', 'Issued: 04/05/2026'].join('\n'),
    )
    expect(result.issuingAuthority).toBe('SOME COUNCIL')
    expect(result.issuedOn).toBe('2026-05-04')
  })
})

describe('matchUniqueLicenceOption', () => {
  const options = [
    { id: 's1', name: 'JANE Q EXAMPLE' },
    { id: 's2', name: 'SAM P EXAMPLE' },
  ]

  it('matches one option ignoring case and extra whitespace', () => {
    expect(matchUniqueLicenceOption(options, '  jane   q example ')?.id).toBe('s1')
  })

  it('returns null when no option matches or the name is blank', () => {
    expect(matchUniqueLicenceOption(options, 'NOBODY HERE')).toBeNull()
    expect(matchUniqueLicenceOption(options, '')).toBeNull()
    expect(matchUniqueLicenceOption(options, null)).toBeNull()
  })

  it('returns null when the normalised name is ambiguous', () => {
    const duplicated = [
      { id: 'a', name: 'JOHN SMITH' },
      { id: 'b', name: 'john  smith' },
    ]
    expect(matchUniqueLicenceOption(duplicated, 'John Smith')).toBeNull()
  })
})
