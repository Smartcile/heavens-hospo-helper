import { describe, expect, it } from 'vitest'
import {
  buildLicenceImportPrompt,
  collectLicenceImportIssues,
  licenceImportDuplicateKey,
  licenceImportRefsToExisting,
  licenceImportRowSummary,
  matchLicenceImportRows,
  parseLicenceImportAnswer,
  resolveLicenceImportRefs,
  type LicenceImportRefsWithExisting,
  type LicenceImportValues,
} from './licence'
import type { ImportRow } from './types'

const REFS: LicenceImportRefsWithExisting = {
  staff: [
    { id: 's1', name: 'JANE DOE' },
    { id: 's2', name: 'BEN SMITH' },
  ],
  licenceTypes: [
    { id: 't1', name: 'LCQ', requiresExpiry: true, isActive: true },
    { id: 't2', name: 'FOOD SAFETY CERTIFICATE', requiresExpiry: true, isActive: true },
    { id: 't3', name: 'INDUCTION CARD', requiresExpiry: false, isActive: true },
    { id: 't4', name: 'OLD TYPE', requiresExpiry: true, isActive: false },
  ],
  licences: [
    {
      id: 'l1',
      staffName: 'JANE DOE',
      licenceTypeName: 'LCQ',
      licenceNumber: 'LCQ-123',
      expiresOn: '2027-01-01',
    },
  ],
}

function parseOk(text: string) {
  const res = parseLicenceImportAnswer(text)
  if ('error' in res) throw new Error(res.error)
  return res
}

describe('buildLicenceImportPrompt', () => {
  it('states the JSON shape, date rules, number preservation and reference rules', () => {
    const prompt = buildLicenceImportPrompt({ venueName: 'AKARANA EATERY' })
    expect(prompt).toContain('AKARANA EATERY')
    expect(prompt).toContain('"licences"')
    expect(prompt).toContain('staffName')
    expect(prompt).toContain('licenceTypeName')
    expect(prompt).toContain('licenceNumber')
    expect(prompt).toContain('STRICT JSON')
    expect(prompt).toContain('YYYY-MM-DD')
    expect(prompt).toContain('DD/MM/YYYY')
    expect(prompt).toContain('Never uppercase')
    expect(prompt).toContain('Never invent')
    expect(prompt).toContain('Markdown tables')
  })
})

describe('parseLicenceImportAnswer', () => {
  const JSON_ANSWER = JSON.stringify({
    licences: [
      {
        staffName: 'Jane Doe',
        licenceTypeName: 'LCQ',
        licenceNumber: 'lcQ-0042/A',
        issuedOn: '15/01/2026',
        expiresOn: '15/01/2027',
        notes: 'Renewed',
      },
      {
        staffName: 'Ben Smith',
        licenceTypeName: 'FOOD SAFETY CERTIFICATE',
        licenceNumber: null,
        issuedOn: '2026-02-01',
        expiresOn: '2027-02-01',
      },
    ],
  })

  it('parses strict and fenced JSON, day-first dates and preserves number case', () => {
    for (const text of [JSON_ANSWER, '```json\n' + JSON_ANSWER + '\n```']) {
      const res = parseOk(text)
      expect(res.rows).toHaveLength(2)
      const first = res.rows[0]
      expect(first.action).toBe('CREATE')
      expect(first.values.staffName).toBe('Jane Doe')
      expect(first.values.licenceTypeName).toBe('LCQ')
      expect(first.values.licenceNumber).toBe('lcQ-0042/A')
      expect(first.values.issuedOn).toBe('2026-01-15')
      expect(first.values.expiresOn).toBe('2027-01-15')
      expect(first.values.notes).toBe('Renewed')
      expect(res.rows[1].values.issuedOn).toBe('2026-02-01')
      expect(res.rows[1].values.expiresOn).toBe('2027-02-01')
    }
  })

  it('accepts a bare array and a single licence object', () => {
    const arr = parseOk(JSON.stringify([{ staffName: 'JANE DOE', licenceTypeName: 'LCQ' }]))
    expect(arr.rows).toHaveLength(1)
    const single = parseOk(JSON.stringify({ staffName: 'JANE DOE', licenceTypeName: 'LCQ' }))
    expect(single.rows).toHaveLength(1)
  })

  it('parses aliases and named month dates', () => {
    const res = parseOk(
      JSON.stringify({
        licences: [
          {
            staff: 'Jane Doe',
            type: 'LCQ',
            certificateNumber: 'Ab-9',
            issueDate: '5 June 2026',
            expiryDate: '5 June 2027',
          },
        ],
      }),
    )
    expect(res.rows[0].values).toMatchObject({
      staffName: 'Jane Doe',
      licenceTypeName: 'LCQ',
      licenceNumber: 'Ab-9',
      issuedOn: '2026-06-05',
      expiresOn: '2027-06-05',
    })
  })

  it('parses a Markdown table and ignores unrelated tables', () => {
    const md = [
      '| Supplier | Phone | Email |',
      '| --- | --- | --- |',
      '| BIDFOOD | 0800 123 | orders@example.com |',
      '',
      '## Staff licences',
      '| Staff | Licence Type | Licence Number | Issued | Expires | Notes |',
      '| --- | --- | --- | --- | --- | --- |',
      '| Jane Doe | LCQ | lcq-77 | 15/01/2026 | 15/01/2027 | RENEWED |',
      '| Ben Smith | FOOD SAFETY CERTIFICATE | FS-2 | 1 February 2026 | 1 February 2027 | |',
    ].join('\n')
    const res = parseOk(md)
    expect(res.rows).toHaveLength(2)
    expect(res.rows[0].values).toMatchObject({
      staffName: 'Jane Doe',
      licenceTypeName: 'LCQ',
      licenceNumber: 'lcq-77',
      issuedOn: '2026-01-15',
      expiresOn: '2027-01-15',
      notes: 'RENEWED',
    })
    expect(res.rows[1].values.expiresOn).toBe('2027-02-01')
  })

  it('returns a clear error for prose with no JSON or table', () => {
    const res = parseLicenceImportAnswer('just prose without a licence table')
    expect('error' in res).toBe(true)
  })

  it('marks invalid dates, missing fields and inverted ranges as ERROR + SKIP', () => {
    const res = parseOk(
      JSON.stringify({
        licences: [
          { staffName: 'Jane Doe', licenceTypeName: 'LCQ', issuedOn: '31/02/2026' },
          { staffName: '', licenceTypeName: '' },
          {
            staffName: 'Jane Doe',
            licenceTypeName: 'LCQ',
            issuedOn: '2027-01-01',
            expiresOn: '2026-01-01',
          },
        ],
      }),
    )
    for (const row of res.rows) {
      expect(row.action).toBe('SKIP')
      expect(row.include).toBe(false)
      expect(row.issues.some((issue) => issue.severity === 'ERROR')).toBe(true)
    }
    expect(collectLicenceImportIssues(res.rows).length).toBeGreaterThan(0)
  })
})

describe('resolveLicenceImportRefs', () => {
  const rowsFor = (raw: Record<string, unknown>[]): ImportRow<LicenceImportValues>[] => {
    const res = parseOk(JSON.stringify({ licences: raw }))
    return res.rows
  }

  it('keeps a valid row CREATE and matches names ignoring case/spacing', () => {
    const rows = resolveLicenceImportRefs(
      rowsFor([
        {
          staffName: '  jane   doe ',
          licenceTypeName: 'lcq',
          licenceNumber: 'X-1',
          issuedOn: '2026-01-01',
          expiresOn: '2027-01-01',
        },
      ]),
      REFS,
    )
    expect(rows[0].action).toBe('CREATE')
    expect(rows[0].include).toBe(true)
  })

  it('skips unknown, ambiguous and inactive staff or licence types', () => {
    const ambiguousStaffRefs: LicenceImportRefsWithExisting = {
      ...REFS,
      staff: [...REFS.staff, { id: 's3', name: 'jane  doe' }],
    }
    const staffRows = rowsFor([
      { staffName: 'Jane Doe', licenceTypeName: 'LCQ', expiresOn: '2027-01-01' },
      { staffName: 'NOBODY', licenceTypeName: 'LCQ', expiresOn: '2027-01-01' },
    ])
    const resolvedStaff = resolveLicenceImportRefs(staffRows, ambiguousStaffRefs)
    expect(resolvedStaff[0].action).toBe('SKIP')
    expect(resolvedStaff[0].issues.at(-1)?.code).toBe('AMBIGUOUS_STAFF')
    expect(resolvedStaff[1].issues.at(-1)?.code).toBe('UNKNOWN_STAFF')

    const ambiguousTypeRefs: LicenceImportRefsWithExisting = {
      ...REFS,
      licenceTypes: [...REFS.licenceTypes, { id: 't9', name: 'lcq', requiresExpiry: true, isActive: true }],
    }
    const typeRows = rowsFor([
      { staffName: 'Ben Smith', licenceTypeName: 'UNKNOWN TYPE', expiresOn: '2027-01-01' },
      { staffName: 'Ben Smith', licenceTypeName: 'OLD TYPE', expiresOn: '2027-01-01' },
      { staffName: 'Ben Smith', licenceTypeName: 'FOOD SAFETY CERTIFICATE' },
    ])
    const resolvedTypes = resolveLicenceImportRefs(typeRows, REFS)
    expect(resolvedTypes.every((row) => row.action === 'SKIP')).toBe(true)
    expect(resolvedTypes[0].issues.at(-1)?.code).toBe('UNKNOWN_TYPE')
    expect(resolvedTypes[1].issues.at(-1)?.code).toBe('INACTIVE_TYPE')
    expect(resolvedTypes[2].issues.at(-1)?.code).toBe('REQUIRES_EXPIRY')

    const ambiguousType = resolveLicenceImportRefs(
      rowsFor([{ staffName: 'Ben Smith', licenceTypeName: 'LCQ', expiresOn: '2027-01-01' }]),
      ambiguousTypeRefs,
    )
    expect(ambiguousType[0].action).toBe('SKIP')
    expect(ambiguousType[0].issues.at(-1)?.code).toBe('AMBIGUOUS_TYPE')
  })

  it('reports unknown staff and unknown type distinctly', () => {
    const rows = rowsFor([
      { staffName: 'NOBODY', licenceTypeName: 'LCQ', expiresOn: '2027-01-01' },
      { staffName: 'Ben Smith', licenceTypeName: 'UNKNOWN TYPE', expiresOn: '2027-01-01' },
    ])
    const resolved = resolveLicenceImportRefs(rows, REFS)
    expect(resolved[0].issues.at(-1)?.message).toContain('STAFF "NOBODY" NOT FOUND')
    expect(resolved[1].issues.at(-1)?.message).toContain('LICENCE TYPE "UNKNOWN TYPE" NOT FOUND')
  })

  it('allows a no-expiry type without an expiry date', () => {
    const rows = resolveLicenceImportRefs(
      rowsFor([{ staffName: 'Ben Smith', licenceTypeName: 'INDUCTION CARD' }]),
      REFS,
    )
    expect(rows[0].action).toBe('CREATE')
  })
})

describe('duplicate matching', () => {
  it('computes the same duplicate key from trimmed/normalised parts', () => {
    expect(
      licenceImportDuplicateKey({
        staffName: ' jane doe ',
        licenceTypeName: 'lcq',
        licenceNumber: 'LCQ-123',
        expiresOn: '2027-01-01',
      }),
    ).toBe(licenceImportDuplicateKey({
      staffName: 'JANE DOE',
      licenceTypeName: 'LCQ',
      licenceNumber: 'lcq-123',
      expiresOn: '2027-01-01',
    }))
  })

  it('matches an existing licence and skips it', () => {
    const existing = licenceImportRefsToExisting(REFS)
    expect(existing[0]).toEqual({
      id: 'licence:l1',
      name: licenceImportDuplicateKey(REFS.licences[0]),
    })
    const parse = parseOk(
      JSON.stringify({
        licences: [
          {
            staffName: 'Jane Doe',
            licenceTypeName: 'LCQ',
            licenceNumber: 'LCQ-123',
            expiresOn: '01/01/2027',
          },
        ],
      }),
    )
    const matched = matchLicenceImportRows(parse.rows, existing)
    expect(matched[0].action).toBe('SKIP')
    expect(matched[0].include).toBe(false)
    expect(matched[0].match?.status).toBe('MATCH')
    expect(matched[0].issues.some((issue) => issue.code === 'DUPLICATE')).toBe(true)
  })

  it('skips duplicates inside the same import', () => {
    const parse = parseOk(
      JSON.stringify({
        licences: [
          { staffName: 'Ben Smith', licenceTypeName: 'LCQ', licenceNumber: 'B-1', expiresOn: '2027-02-01' },
          { staffName: 'Ben Smith', licenceTypeName: 'LCQ', licenceNumber: 'b-1', expiresOn: '2027-02-01' },
        ],
      }),
    )
    const matched = matchLicenceImportRows(parse.rows, [])
    expect(matched[0].action).toBe('CREATE')
    expect(matched[1].action).toBe('SKIP')
    expect(matched[1].match?.status).toBe('DUPLICATE_IN_FILE')
  })

  it('summarises a row with holder, type, number and expiry', () => {
    const summary = licenceImportRowSummary({
      staffName: 'JANE DOE',
      licenceTypeName: 'LCQ',
      licenceNumber: 'LCQ-1',
      issuedOn: null,
      expiresOn: '2027-01-01',
      notes: null,
    })
    expect(summary.title).toContain('JANE DOE')
    expect(summary.title).toContain('LCQ')
    expect(summary.meta).toContain('LCQ-1')
    expect(summary.meta).toContain('EXPIRES 2027-01-01')
  })
})
