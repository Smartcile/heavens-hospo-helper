import { describe, it, expect } from 'vitest'
import {
  BULK_LINK_MAX,
  buildClerkGroupOptions,
  buildClerkRows,
  clerkCodeConflict,
  clerkGroupKey,
  clerkGroupLabel,
  codeKey,
  diffClerks,
  filterClerksByGroup,
  filterClerksForLocations,
  findClerkGroupMapSuggestions,
  findPinClash,
  forecastLinkPin,
  ignoredClerkKeySet,
  isIgnoredClerkId,
  normaliseClerkGroupMap,
  normaliseName,
  parseClerks,
  planBulkLinkPairs,
  resolveClerkPin,
  resolveCreatedName,
  splitClerkName,
  summariseClerkGroups,
  suggestClerkGroupForLocation,
  validClerkPin,
  type ClerkLinkRow,
  type SwiftPosClerk,
  type SwiftPosStaffRef,
  type VenueStaffRow,
} from '@/lib/swiftpos-staff'

const staff = (over: Partial<SwiftPosStaffRef> & { id: string }): SwiftPosStaffRef => ({
  firstName: 'JANE',
  lastName: 'DOE',
  swiftPosId: null,
  ...over,
})

describe('parseClerks', () => {
  it('reads camelCase and PascalCase clerk rows', () => {
    expect(parseClerks({
      clerks: [
        { value: '1', text: 'Jane Doe' },
        { Value: '2', Text: 'John Smith' },
      ],
    })).toEqual([
      { clerkId: '1', name: 'Jane Doe' },
      { clerkId: '2', name: 'John Smith' },
    ])
  })

  it('accepts a numeric clerk id, trims, and dedupes', () => {
    expect(parseClerks({
      Clerks: [
        { value: 7, text: '  Jane Doe ' },
        { value: '7', text: 'Jane Doe (again)' },
        { value: '', text: 'No id' },
      ],
    })).toEqual([{ clerkId: '7', name: 'Jane Doe' }])
  })

  it('returns an empty list for unrelated payloads', () => {
    expect(parseClerks(null)).toEqual([])
    expect(parseClerks({ clerks: 'nope' })).toEqual([])
  })

  it('reads an optional email and employee number when the vendor supplies them', () => {
    expect(
      parseClerks({
        clerks: [
          {
            value: '8',
            text: 'Jane Doe',
            Email: ' Jane@Example.com ',
            employeeNumber: 4102,
          },
        ],
      }),
    ).toEqual([
      { clerkId: '8', name: 'Jane Doe', email: 'Jane@Example.com', employeeNumber: '4102' },
    ])
  })

  it('ignores a malformed email and a blank employee number', () => {
    expect(
      parseClerks({
        clerks: [{ value: '9', text: 'John Smith', email: 'not an email', EmployeeNo: '  ' }],
      }),
    ).toEqual([{ clerkId: '9', name: 'John Smith' }])
  })

  it('reads optional clerk group fields tolerantly and omits them on old builds (#444)', () => {
    expect(
      parseClerks({
        clerks: [
          { value: '1', text: 'Jane Doe', groupId: 3, groupName: 'EATERY' },
          { Value: '2', Text: 'John Smith', GroupId: ' 4 ', GroupName: ' EVENTS ' },
          { value: '3', text: 'Old Build Clerk' },
        ],
      }),
    ).toEqual([
      { clerkId: '1', name: 'Jane Doe', groupId: '3', groupName: 'EATERY' },
      { clerkId: '2', name: 'John Smith', groupId: '4', groupName: 'EVENTS' },
      { clerkId: '3', name: 'Old Build Clerk' },
    ])
  })

  it('pins the paired SwiftDOSnet#80 flat group fixture and tolerates nested group objects (#484)', () => {
    expect(
      parseClerks({
        clerks: [
          { value: '17', text: 'Jane Doe', groupId: '3', groupName: 'EATERY' },
          { value: '18', text: 'Nested Clerk', group: { value: 5, text: 'BAR' } },
          { value: '19', text: 'Alias Clerk', clerkGroup: { id: '6', name: 'KITCHEN' } },
          {
            value: '20',
            text: 'Flat Wins',
            groupId: '7',
            groupName: 'FLOOR',
            group: { value: 99, text: 'WRONG' },
          },
          { value: '21', text: 'Nested Id Only', group: { id: '8' } },
          { value: '22', text: 'Old Build Clerk' },
        ],
      }),
    ).toEqual([
      { clerkId: '17', name: 'Jane Doe', groupId: '3', groupName: 'EATERY' },
      { clerkId: '18', name: 'Nested Clerk', groupId: '5', groupName: 'BAR' },
      { clerkId: '19', name: 'Alias Clerk', groupId: '6', groupName: 'KITCHEN' },
      { clerkId: '20', name: 'Flat Wins', groupId: '7', groupName: 'FLOOR' },
      { clerkId: '21', name: 'Nested Id Only', groupId: '8' },
      { clerkId: '22', name: 'Old Build Clerk' },
    ])
  })
})

describe('splitClerkName', () => {
  it('splits first-name-first names', () => {
    expect(splitClerkName('Jane Doe')).toEqual({ firstName: 'JANE', lastName: 'DOE' })
  })

  it('splits surname-first names with a comma', () => {
    expect(splitClerkName('Doe, Jane')).toEqual({ firstName: 'JANE', lastName: 'DOE' })
  })

  it('keeps multi-part first names', () => {
    expect(splitClerkName('Mary Jane Smith')).toEqual({ firstName: 'MARY JANE', lastName: 'SMITH' })
  })

  it('handles a single token and blanks', () => {
    expect(splitClerkName('Jane')).toEqual({ firstName: 'JANE', lastName: '' })
    expect(splitClerkName('   ')).toEqual({ firstName: '', lastName: '' })
  })
})

describe('normaliseName', () => {
  it('uppercases, strips punctuation and collapses spaces', () => {
    expect(normaliseName("  Jane  O'Doe-Smith ")).toBe('JANE O DOE SMITH')
  })
})

describe('validClerkPin', () => {
  it('accepts 1–4 digits only', () => {
    expect(validClerkPin('1')).toBe(true)
    expect(validClerkPin('1234')).toBe(true)
    expect(validClerkPin(' 12 ')).toBe(true)
    expect(validClerkPin('12345')).toBe(false)
    expect(validClerkPin('12a')).toBe(false)
    expect(validClerkPin('')).toBe(false)
  })
})

describe('buildClerkRows', () => {
  it('marks a clerk LINKED by exact code, case-insensitively', () => {
    const rows = buildClerkRows(
      [{ clerkId: 'ab12', name: 'Jane Doe' }],
      [staff({ id: 's1', swiftPosId: 'AB12' })],
    )
    expect(rows[0]).toMatchObject({
      status: 'LINKED',
      staffId: 's1',
      staffName: 'JANE DOE',
      suggestedStaffId: null,
    })
  })

  it('suggests the one unlinked staff member with the same name tokens', () => {
    const rows = buildClerkRows(
      [{ clerkId: '2', name: 'Doe, Jane' }],
      [staff({ id: 's1' }), staff({ id: 's2', firstName: 'JOHN', lastName: 'SMITH' })],
    )
    expect(rows[0]).toMatchObject({ status: 'SUGGESTED', suggestedStaffId: 's1' })
  })

  it('does not suggest when two unlinked staff share the name', () => {
    const rows = buildClerkRows(
      [{ clerkId: '2', name: 'Jane Doe' }],
      [staff({ id: 's1' }), staff({ id: 's2' })],
    )
    expect(rows[0]).toMatchObject({ status: 'NEW', suggestedStaffId: null })
  })

  it('never suggests a staff member already linked to another clerk', () => {
    const rows = buildClerkRows(
      [{ clerkId: '2', name: 'Jane Doe' }],
      [staff({ id: 's1', swiftPosId: '9' })],
    )
    expect(rows[0]).toMatchObject({ status: 'NEW', suggestedStaffId: null })
  })

  it('leaves an unnamed clerk as NEW', () => {
    const rows = buildClerkRows([{ clerkId: '3', name: '' }], [staff({ id: 's1' })])
    expect(rows[0]).toMatchObject({ status: 'NEW', suggestedStaffId: null })
  })

  it('prefers an EMAIL match over an employee number or name (HIGH)', () => {
    const rows = buildClerkRows(
      [{ clerkId: '4', name: 'J DOE', email: 'jane@example.com' }],
      [
        staff({ id: 's1', email: 'JANE@example.com', firstName: 'JANE', lastName: 'DOE' }),
        staff({ id: 's2', firstName: 'J', lastName: 'DOE' }),
      ],
    )
    expect(rows[0]).toMatchObject({
      status: 'SUGGESTED',
      suggestedStaffId: 's1',
      suggestedStaffName: 'JANE DOE',
      suggestConfidence: 'HIGH',
      suggestReason: 'EMAIL MATCH',
      suggestNote: null,
    })
  })

  it('falls through to an EMPLOYEE NUMBER match when the email does not match', () => {
    const rows = buildClerkRows(
      [{ clerkId: '5', name: 'Nobody', email: 'nobody@example.com', employeeNumber: '4102' }],
      [staff({ id: 's1', employeeNumber: '4102' })],
    )
    expect(rows[0]).toMatchObject({
      status: 'SUGGESTED',
      suggestedStaffId: 's1',
      suggestConfidence: 'HIGH',
      suggestReason: 'EMPLOYEE NUMBER MATCH',
    })
  })

  it('uses the EXACT NAME rung (MEDIUM) when no email/employee number signal exists', () => {
    const rows = buildClerkRows([{ clerkId: '6', name: 'Doe, Jane' }], [staff({ id: 's1' })])
    expect(rows[0]).toMatchObject({
      status: 'SUGGESTED',
      suggestedStaffId: 's1',
      suggestConfidence: 'MEDIUM',
      suggestReason: 'EXACT NAME MATCH',
    })
  })

  it('reports ambiguity instead of guessing when a signal matches two people', () => {
    const rows = buildClerkRows(
      [{ clerkId: '7', name: 'Jane Doe', email: 'shared@example.com' }],
      [
        staff({ id: 's1', email: 'shared@example.com' }),
        staff({ id: 's2', email: 'shared@example.com', firstName: 'JOHN' }),
      ],
    )
    expect(rows[0]).toMatchObject({
      status: 'NEW',
      suggestedStaffId: null,
      suggestConfidence: null,
      suggestReason: null,
      suggestNote: 'AMBIGUOUS — 2 STAFF MATCH',
    })
  })

  it('never suggests an inactive staff member', () => {
    const rows = buildClerkRows(
      [{ clerkId: '8', name: 'Jane Doe', email: 'jane@example.com' }],
      [staff({ id: 's1', email: 'jane@example.com', isActive: false })],
    )
    expect(rows[0]).toMatchObject({ status: 'NEW', suggestedStaffId: null })
  })

  it('suggests one staff member to only the first matching clerk', () => {
    const rows = buildClerkRows(
      [
        { clerkId: '10', name: 'Jane Doe' },
        { clerkId: '11', name: 'Doe, Jane' },
      ],
      [staff({ id: 's1' })],
    )
    expect(rows[0]).toMatchObject({ status: 'SUGGESTED', suggestedStaffId: 's1' })
    expect(rows[1]).toMatchObject({ status: 'NEW', suggestedStaffId: null })
  })

  it('keeps the suggestion fields null on a LINKED row', () => {
    const rows = buildClerkRows(
      [{ clerkId: '12', name: 'Jane Doe', email: 'jane@example.com' }],
      [staff({ id: 's1', swiftPosId: '12' })],
    )
    expect(rows[0]).toMatchObject({
      status: 'LINKED',
      staffId: 's1',
      suggestedStaffId: null,
      suggestedStaffName: null,
      suggestConfidence: null,
      suggestReason: null,
      suggestNote: null,
    })
  })

  it('marks ignored clerks IGNORED and never lets them claim a staff suggestion (#444)', () => {
    const rows = buildClerkRows(
      [
        { clerkId: 'Ab12', name: 'Jane Doe', groupId: '1', groupName: 'EATERY' },
        { clerkId: '22', name: 'Jane Doe' },
      ],
      [staff({ id: 's1' })],
      { ignoredClerkIds: [' ab12 '] },
    )
    expect(rows[0]).toMatchObject({
      status: 'IGNORED',
      clerkId: 'Ab12',
      groupId: '1',
      groupName: 'EATERY',
      staffId: null,
      suggestedStaffId: null,
      suggestConfidence: null,
      suggestReason: null,
      suggestNote: null,
    })
    // The ignored clerk did not claim s1, so the second clerk gets the suggestion.
    expect(rows[1]).toMatchObject({ status: 'SUGGESTED', suggestedStaffId: 's1' })
  })

  it('keeps a linked clerk LINKED even if its code is on the ignore list', () => {
    const rows = buildClerkRows(
      [{ clerkId: '12', name: 'Jane Doe' }],
      [staff({ id: 's1', swiftPosId: '12' })],
      { ignoredClerkIds: ['12'] },
    )
    expect(rows[0]).toMatchObject({ status: 'LINKED', staffId: 's1' })
  })
})

describe('diffClerks', () => {
  const clerk = (clerkId: string, name: string): SwiftPosClerk => ({ clerkId, name })

  it('reports the first run as a saved baseline with no changes', () => {
    expect(diffClerks(null, [clerk('1', 'Jane Doe')])).toEqual({
      baseline: true,
      added: [],
      renamed: [],
      missing: [],
    })
  })

  it('reports added, renamed and missing clerks', () => {
    expect(
      diffClerks(
        [clerk('1', 'Jane Doe'), clerk('2', 'John Smith'), clerk('3', 'Old Name')],
        [clerk('1', 'Jane Doe'), clerk('3', 'New Name'), clerk('4', 'Alice Brown')],
      ),
    ).toEqual({
      baseline: false,
      added: [{ clerkId: '4', name: 'Alice Brown' }],
      renamed: [{ clerkId: '3', name: 'New Name', previousName: 'Old Name' }],
      missing: [{ clerkId: '2', name: 'John Smith' }],
    })
  })

  it('does not call case or spacing churn a rename', () => {
    expect(
      diffClerks([clerk('1', 'jane  doe')], [clerk('1', 'JANE DOE')]),
    ).toEqual({ baseline: false, added: [], renamed: [], missing: [] })
  })

  it('excludes ignored clerks from added/renamed/missing while the raw snapshot stays (caller stores it)', () => {
    expect(
      diffClerks(
        [clerk('1', 'Jane Doe'), clerk('4', 'Ignored Old'), clerk('2', 'Gone Person')],
        [clerk('1', 'Jane Doe'), clerk('3', 'Ignored New'), clerk('4', 'Ignored Renamed')],
        { ignoredClerkIds: ['3', '4'] },
      ),
    ).toEqual({
      baseline: false,
      added: [],
      renamed: [],
      missing: [{ clerkId: '2', name: 'Gone Person' }],
    })
  })
})

describe('planBulkLinkPairs', () => {
  const row = (over: Partial<ClerkLinkRow> & Pick<ClerkLinkRow, 'clerkId'>): ClerkLinkRow => ({
    name: 'JANE DOE',
    status: 'SUGGESTED',
    staffId: null,
    staffName: null,
    suggestedStaffId: 's1',
    suggestedStaffName: 'JANE DOE',
    suggestConfidence: 'MEDIUM',
    suggestReason: 'EXACT NAME MATCH',
    suggestNote: null,
    ...over,
  })

  it('plans only resolvable SUGGESTED pairs and explains every skip', () => {
    const plan = planBulkLinkPairs([
      row({ clerkId: '1' }),
      row({ clerkId: '2', status: 'LINKED', staffId: 's9', suggestedStaffId: null }),
      row({ clerkId: '3', status: 'NEW', suggestedStaffId: null, suggestNote: 'AMBIGUOUS — 2 STAFF MATCH' }),
      row({ clerkId: '4', suggestedStaffId: 's2' }),
    ])
    expect(plan.pairs.map((p) => p.clerkId)).toEqual(['1', '4'])
    expect(plan.skipped).toEqual([
      { clerkId: '2', clerkName: 'JANE DOE', reason: 'ALREADY LINKED' },
      { clerkId: '3', clerkName: 'JANE DOE', reason: 'AMBIGUOUS — 2 STAFF MATCH' },
    ])
    expect(plan.capped).toBe(false)
  })

  it('dedupes both the clerk and the staff member', () => {
    const plan = planBulkLinkPairs([
      row({ clerkId: '1', suggestedStaffId: 's1' }),
      row({ clerkId: '1', suggestedStaffId: 's2' }),
      row({ clerkId: '2', suggestedStaffId: 's1' }),
    ])
    expect(plan.pairs.map((p) => p.clerkId)).toEqual(['1'])
    expect(plan.skipped.map((s) => s.reason)).toEqual(['DUPLICATE CLERK', 'STAFF ALREADY SUGGESTED'])
  })

  it('caps the batch and reports the cap', () => {
    const rows = Array.from({ length: 3 }, (_, i) =>
      row({ clerkId: String(i + 1), suggestedStaffId: `s${i + 1}` }),
    )
    const plan = planBulkLinkPairs(rows, 2)
    expect(plan.pairs).toHaveLength(2)
    expect(plan.capped).toBe(true)
    expect(plan.skipped).toEqual([
      { clerkId: '3', clerkName: 'JANE DOE', reason: 'MAX 2 PER BATCH' },
    ])
  })

  it('defaults to the 20-pair cap', () => {
    expect(BULK_LINK_MAX).toBe(20)
  })

  it('skips IGNORED rows with a plain reason (#444)', () => {
    const plan = planBulkLinkPairs([
      row({ clerkId: '1', status: 'IGNORED', suggestedStaffId: null }),
      row({ clerkId: '2', suggestedStaffId: 's2' }),
    ])
    expect(plan.pairs.map((p) => p.clerkId)).toEqual(['2'])
    expect(plan.skipped).toEqual([{ clerkId: '1', clerkName: 'JANE DOE', reason: 'IGNORED' }])
  })
})

describe('forecastLinkPin', () => {
  it('keeps an existing PIN, sets the clerk id when absent, and warns on a bad clerk id', () => {
    expect(forecastLinkPin(true, '15')).toBe('EXISTING PIN KEPT')
    expect(forecastLinkPin(false, '15')).toBe('PIN SET FROM CLERK ID')
    expect(forecastLinkPin(false, '12345')).toBe('NO PIN — CLERK NUMBER IS NOT 1–4 DIGITS')
  })
})

const venueStaff = (over: Partial<VenueStaffRow> & { id: string }): VenueStaffRow => ({
  firstName: 'JANE',
  lastName: 'DOE',
  swiftPosId: null,
  isActive: true,
  pin: null,
  ...over,
})

describe('clerkCodeConflict (LINK)', () => {
  it('finds another staff member holding the code, case-insensitively', () => {
    const staffRows = [venueStaff({ id: 's1', swiftPosId: 'ab12' })]
    expect(clerkCodeConflict(staffRows, 'AB12')?.id).toBe('s1')
  })

  it('excludes the staff member being re-linked to its own code', () => {
    const staffRows = [venueStaff({ id: 's1', swiftPosId: 'AB12' })]
    expect(clerkCodeConflict(staffRows, 'AB12', 's1')).toBeNull()
  })

  it('ignores unlinked staff and a missing code', () => {
    const staffRows = [venueStaff({ id: 's1' }), venueStaff({ id: 's2', swiftPosId: null })]
    expect(clerkCodeConflict(staffRows, 'AB12')).toBeNull()
    expect(clerkCodeConflict(staffRows, '  ')).toBeNull()
  })
})

describe('resolveCreatedName / resolveClerkPin (CREATE)', () => {
  it('splits the clerk name when no explicit name is given', () => {
    expect(resolveCreatedName({}, 'Doe, Jane')).toEqual({ firstName: 'JANE', lastName: 'DOE' })
  })

  it('prefers an explicit name and uppercases it', () => {
    expect(resolveCreatedName({ firstName: ' jane ', lastName: 'Doe' }, 'John Smith')).toEqual({
      firstName: 'JANE',
      lastName: 'DOE',
    })
  })

  it('ignores malformed name parts instead of throwing', () => {
    expect(
      resolveCreatedName({ firstName: 42, lastName: { nope: true } }, 'Doe, Jane'),
    ).toEqual({ firstName: 'JANE', lastName: 'DOE' })
    expect(resolveCreatedName({}, 99)).toEqual({ firstName: '', lastName: '' })
  })

  it('defaults the PIN to the clerk number, unless a pin is supplied', () => {
    expect(resolveClerkPin(undefined, ' 42 ')).toBe('42')
    expect(resolveClerkPin('', '42')).toBe('42')
    expect(resolveClerkPin(' 9999 ', '42')).toBe('9999')
  })
})

describe('findPinClash (PIN clash handling)', () => {
  const compare = async (plain: string, hash: string) => hash === `h:${plain}`

  it('returns the active staff member whose PIN matches', async () => {
    const rows = [
      venueStaff({ id: 's1', pin: 'h:1234' }),
      venueStaff({ id: 's2', firstName: 'JOHN', pin: 'h:9999' }),
    ]
    expect((await findPinClash(rows, '9999', compare))?.id).toBe('s2')
  })

  it('skips inactive staff and staff with no PIN', async () => {
    const rows = [
      venueStaff({ id: 's1', isActive: false, pin: 'h:1234' }),
      venueStaff({ id: 's2', pin: null }),
    ]
    expect(await findPinClash(rows, '1234', compare)).toBeNull()
  })

  it('returns null when nothing matches', async () => {
    expect(await findPinClash([venueStaff({ id: 's1', pin: 'h:1111' })], '2222', compare)).toBeNull()
  })
})

describe('ignored clerk + security group helpers (#444)', () => {
  it('builds an uppercase key set and checks membership case-insensitively', () => {
    const keys = ignoredClerkKeySet([' ab ', '', 'CD', 'ab'])
    expect([...keys]).toEqual(['AB', 'CD'])
    expect(isIgnoredClerkId('aB', keys)).toBe(true)
    expect(isIgnoredClerkId('z', keys)).toBe(false)
    expect(isIgnoredClerkId('  ', keys)).toBe(false)
    expect(codeKey(' ab12 ')).toBe('AB12')
  })

  it('derives group key + label with groupId first, then groupName, else UNGROUPED', () => {
    expect(clerkGroupKey({ groupId: '3', groupName: 'EATERY' })).toBe('3')
    expect(clerkGroupKey({ groupId: null, groupName: 'EATERY' })).toBe('EATERY')
    expect(clerkGroupKey({})).toBeNull()
    expect(clerkGroupLabel({ groupId: '3', groupName: 'EATERY' })).toBe('EATERY')
    expect(clerkGroupLabel({ groupId: '3' })).toBe('GROUP 3')
    expect(clerkGroupLabel({})).toBe('UNGROUPED')
  })

  it('normalises a stored location -> group map and drops blanks', () => {
    expect(normaliseClerkGroupMap({ ' 1 ': ' 3 ', '2': '', '': '3', '3': null })).toEqual({
      '1': ['3'],
    })
    expect(normaliseClerkGroupMap(null)).toEqual({})
    expect(normaliseClerkGroupMap('nope')).toEqual({})
    expect(normaliseClerkGroupMap(['nope'])).toEqual({})
  })

  it('normalises multi-group maps: legacy string to one-item array, arrays trimmed/deduped/sorted, empty locations dropped (#484)', () => {
    expect(
      normaliseClerkGroupMap({
        ' 10 ': [' 2 ', '1', '2', '', '  ', null],
        '11': [],
        '12': ' 4 ',
        '13': ['5', 6],
        '14': [null, undefined, {}],
      }),
    ).toEqual({ '10': ['1', '2'], '12': ['4'], '13': ['5', '6'] })
  })

  it('summarises groups with counts (UNGROUPED last) and builds the mapping options', () => {
    const clerks: SwiftPosClerk[] = [
      { clerkId: '1', name: 'A', groupId: '1', groupName: 'EATERY' },
      { clerkId: '2', name: 'B', groupId: '1', groupName: 'EATERY' },
      { clerkId: '3', name: 'C', groupId: '2', groupName: 'EVENTS' },
      { clerkId: '4', name: 'D' },
      { clerkId: '5', name: 'E' },
    ]
    expect(summariseClerkGroups(clerks)).toEqual([
      { key: '1', label: 'EATERY', count: 2 },
      { key: '2', label: 'EVENTS', count: 1 },
      { key: null, label: 'UNGROUPED', count: 2 },
    ])
    expect(buildClerkGroupOptions(clerks)).toEqual([
      { key: '1', name: 'EATERY' },
      { key: '2', name: 'EVENTS' },
    ])
  })

  it('filters clerks by group key, ALL and UNGROUPED', () => {
    const clerks = [
      { clerkId: '1', groupId: '1', groupName: 'EATERY' },
      { clerkId: '2', groupId: '2', groupName: 'EVENTS' },
      { clerkId: '3' },
    ]
    expect(filterClerksByGroup(clerks, 'ALL').map((c) => c.clerkId)).toEqual(['1', '2', '3'])
    expect(filterClerksByGroup(clerks, '').map((c) => c.clerkId)).toEqual(['1', '2', '3'])
    expect(filterClerksByGroup(clerks, '1').map((c) => c.clerkId)).toEqual(['1'])
    expect(filterClerksByGroup(clerks, 'UNGROUPED').map((c) => c.clerkId)).toEqual(['3'])
    expect(filterClerksByGroup(clerks, '2').map((c) => c.clerkId)).toEqual(['2'])
  })

  it('filters clerks for selected locations: unmapped = all groups, mapped filter, ungrouped excluded', () => {
    const clerks = [
      { clerkId: '1', groupId: '1', groupName: 'EATERY' },
      { clerkId: '2', groupId: '2', groupName: 'EVENTS' },
      { clerkId: '3' },
    ]
    const map = { '1': '1', '2': '2' }
    expect(filterClerksForLocations(clerks, map, []).map((c) => c.clerkId)).toEqual(['1', '2', '3'])
    expect(filterClerksForLocations(clerks, map, ['1']).map((c) => c.clerkId)).toEqual(['1'])
    expect(filterClerksForLocations(clerks, map, ['1', '2']).map((c) => c.clerkId)).toEqual(['1', '2'])
    // Unmapped selected location → show all groups.
    expect(filterClerksForLocations(clerks, map, ['9']).map((c) => c.clerkId)).toEqual(['1', '2', '3'])
    // No map at all → show all groups.
    expect(filterClerksForLocations(clerks, null, ['1']).map((c) => c.clerkId)).toEqual(['1', '2', '3'])
  })

  it('keeps clerks in ANY mapped group for a location and across multiple selected locations (#484)', () => {
    const clerks = [
      { clerkId: '1', groupId: '1', groupName: 'EATERY' },
      { clerkId: '2', groupId: '2', groupName: 'EVENTS' },
      { clerkId: '3', groupId: '3', groupName: 'SUPERVISOR' },
      { clerkId: '4' },
    ]
    const map = { '1': ['1', '3'], '2': ['2'] }
    expect(filterClerksForLocations(clerks, map, ['1']).map((c) => c.clerkId)).toEqual(['1', '3'])
    expect(filterClerksForLocations(clerks, map, ['1', '2']).map((c) => c.clerkId)).toEqual([
      '1',
      '2',
      '3',
    ])
    // Legacy single-string map entries still filter.
    expect(
      filterClerksForLocations(clerks, { '1': '1', '2': '2' }, ['1']).map((c) => c.clerkId),
    ).toEqual(['1'])
    // Any selected location unmapped (missing or empty) → show all groups.
    expect(filterClerksForLocations(clerks, map, ['1', '9']).map((c) => c.clerkId)).toEqual([
      '1',
      '2',
      '3',
      '4',
    ])
    expect(filterClerksForLocations(clerks, { '1': [] }, ['1']).map((c) => c.clerkId)).toEqual([
      '1',
      '2',
      '3',
      '4',
    ])
  })

  it('suggests location -> group mappings by name and skips already-mapped locations', () => {
    const groups = [
      { key: '1', name: 'EATERY' },
      { key: '2', name: 'EVENTS' },
      { key: '3', name: 'BAR' },
    ]
    expect(
      suggestClerkGroupForLocation({ id: '1', name: 'Akarana Eatery' }, groups),
    ).toMatchObject({ locationId: '1', groupKey: '1', confidence: 'NAME' })
    expect(suggestClerkGroupForLocation({ id: '1', name: 'Events' }, groups)).toMatchObject({
      groupKey: '2',
      confidence: 'EXACT',
    })
    expect(suggestClerkGroupForLocation({ id: '1', name: 'Main Bar' }, groups)).toMatchObject({
      groupKey: '3',
      confidence: 'NAME',
    })
    expect(suggestClerkGroupForLocation({ id: '1', name: 'Upstairs' }, groups)).toBeNull()
    // Two groups matching equally is ambiguous → no suggestion.
    expect(
      suggestClerkGroupForLocation(
        { id: '1', name: 'Bar Eatery' },
        [
          { key: '1', name: 'EATERY' },
          { key: '3', name: 'BAR' },
        ],
      ),
    ).toBeNull()

    const locations = [
      { id: '1', name: 'Akarana Eatery' },
      { id: '2', name: 'Main Events Hall' },
      { id: '3', name: 'Upstairs' },
    ]
    expect(findClerkGroupMapSuggestions(locations, groups)).toEqual([
      expect.objectContaining({ locationId: '1', groupKey: '1' }),
      expect.objectContaining({ locationId: '2', groupKey: '2' }),
    ])
    // Already-mapped locations are not suggested again (legacy string or array).
    expect(
      findClerkGroupMapSuggestions(locations, groups, { '1': '2' }).map((s) => s.locationId),
    ).not.toContain('1')
    expect(
      findClerkGroupMapSuggestions(locations, groups, { '1': ['2', '3'] }).map((s) => s.locationId),
    ).not.toContain('1')
    // An empty array counts as unmapped → still suggested.
    expect(
      findClerkGroupMapSuggestions(locations, groups, { '1': [] }).map((s) => s.locationId),
    ).toContain('1')
  })
})
