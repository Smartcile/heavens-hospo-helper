import { describe, expect, it } from 'vitest'
import {
  SWIFTPOS_MEMBER_LOOKUP_LABEL_MAX,
  filterMemberTypeOptions,
  memberLookupFallbackNotice,
  memberStatusOptions,
  memberTypeOptions,
  parseSwiftPosMemberLookups,
} from './swiftpos-member-lookups'

describe('parseSwiftPosMemberLookups', () => {
  it('parses the contract envelope, dedupes and sorts codes numerically', () => {
    const parsed = parseSwiftPosMemberLookups({
      types: [
        { value: '10', text: 'Corporate', groupDescription: 'Group A' },
        { value: '4', text: 'Gift Cards', groupDescription: null },
        { value: 2, text: 'Member' },
      ],
      statuses: [
        { value: '1', text: 'Active' },
        { value: 0, text: 'Inactive' },
      ],
    })
    expect(parsed).toEqual({
      types: [
        { value: '2', text: 'Member', groupDescription: null },
        { value: '4', text: 'Gift Cards', groupDescription: null },
        { value: '10', text: 'Corporate', groupDescription: 'Group A' },
      ],
      statuses: [
        { value: '0', text: 'Inactive' },
        { value: '1', text: 'Active' },
      ],
    })
  })

  it('tolerates PascalCase/snake keys and a nested wrapper', () => {
    const parsed = parseSwiftPosMemberLookups({
      Data: {
        Types: [
          {
            Value: '04',
            Description: 'Gift Cards',
            Group_Description: 'Membership Group',
          },
        ],
        Statuses: [{ Code: '1', Message: 'Active' }],
      },
    })
    expect(parsed).toEqual({
      types: [{ value: '4', text: 'Gift Cards', groupDescription: 'Membership Group' }],
      statuses: [{ value: '1', text: 'Active' }],
    })
  })

  it('drops malformed rows, dedupes preferring real labels and canonicalises codes', () => {
    const parsed = parseSwiftPosMemberLookups({
      types: [
        null,
        'nope',
        [],
        {},
        { value: '' },
        { value: 'abc' },
        { value: -1 },
        { value: 1.5 },
        { value: ' 04 ', text: '' },
        { value: 4, text: 'Gift Cards', groupDescription: 'Group' },
        { value: '4', text: 'Other' },
      ],
      statuses: 'not-a-list',
    })
    expect(parsed).toEqual({
      types: [{ value: '4', text: 'Gift Cards', groupDescription: 'Group' }],
      statuses: [],
    })
  })

  it('bounds long labels and collapses whitespace', () => {
    const parsed = parseSwiftPosMemberLookups({
      types: [{ value: 1, text: `  ${'A'.repeat(300)}\n  B  ` }],
    })
    expect(parsed.types[0].text).toHaveLength(SWIFTPOS_MEMBER_LOOKUP_LABEL_MAX)
    expect(parsed.types[0].text).not.toMatch(/\s{2,}/)
  })

  it('returns empty lists for missing/malformed payloads and missing keys', () => {
    for (const bad of [null, undefined, [], 'x', 42, {}]) {
      expect(parseSwiftPosMemberLookups(bad)).toEqual({ types: [], statuses: [] })
    }
    expect(parseSwiftPosMemberLookups({ types: 'x', statuses: null })).toEqual({
      types: [],
      statuses: [],
    })
  })

  it('reads the HHH route body shape (state wrapper with top-level lookups)', () => {
    const parsed = parseSwiftPosMemberLookups({
      state: 'OK',
      venueId: 'v1',
      types: [{ value: '4', text: 'Gift Cards', groupDescription: null }],
      statuses: [],
    })
    expect(parsed.types).toEqual([{ value: '4', text: 'Gift Cards', groupDescription: null }])
    expect(parsed.statuses).toEqual([])
  })
})

describe('memberTypeOptions / memberStatusOptions', () => {
  const types = [
    { value: '4', text: 'Gift Cards', groupDescription: null },
    { value: '3', text: '', groupDescription: null },
    { value: '5', text: 'Member', groupDescription: 'Loyalty' },
  ]

  it('renders code - description labels sorted numerically with a fallback', () => {
    expect(memberTypeOptions(types)).toEqual([
      { value: '3', label: '3 - TYPE 3' },
      { value: '4', label: '4 - Gift Cards' },
      { value: '5', label: '5 - Member (Loyalty)' },
    ])
  })

  it('does not repeat a group description identical to the description', () => {
    expect(
      memberTypeOptions([{ value: '6', text: 'Gift Cards', groupDescription: 'Gift Cards' }]),
    ).toEqual([{ value: '6', label: '6 - Gift Cards' }])
  })

  it('appends the saved code as SAVED (NOT IN SWIFTPOS LIST) when missing, never duplicates', () => {
    const withSaved = memberTypeOptions(types, 9)
    expect(withSaved).toHaveLength(4)
    expect(withSaved[3]).toEqual({ value: '9', label: '9 - SAVED (NOT IN SWIFTPOS LIST)' })

    expect(memberTypeOptions(types, '4')).toHaveLength(3)
    expect(memberTypeOptions(types, '4').map((o) => o.value)).toEqual(['3', '4', '5'])

    // Blank/invalid saved codes do not add a bogus option.
    expect(memberTypeOptions(types, '')).toHaveLength(3)
    expect(memberTypeOptions(types, 'abc')).toHaveLength(3)
    expect(memberTypeOptions(types, null)).toHaveLength(3)
  })

  it('keeps the saved code even when the live list is empty', () => {
    expect(memberTypeOptions([], 3)).toEqual([
      { value: '3', label: '3 - SAVED (NOT IN SWIFTPOS LIST)' },
    ])
  })

  it('builds status options with the same saved-code rule', () => {
    const statuses = [
      { value: '1', text: 'Active' },
      { value: '0', text: '' },
    ]
    expect(memberStatusOptions(statuses)).toEqual([
      { value: '0', label: '0 - STATUS 0' },
      { value: '1', label: '1 - Active' },
    ])
    expect(memberStatusOptions(statuses, 9)).toEqual([
      { value: '0', label: '0 - STATUS 0' },
      { value: '1', label: '1 - Active' },
      { value: '9', label: '9 - SAVED (NOT IN SWIFTPOS LIST)' },
    ])
    expect(memberStatusOptions(statuses, 1)).toHaveLength(2)
  })
})

describe('filterMemberTypeOptions', () => {
  const options = memberTypeOptions(
    [
      { value: '3', text: 'Member', groupDescription: null },
      { value: '4', text: 'Gift Cards', groupDescription: null },
      { value: '7', text: 'Staff', groupDescription: null },
    ],
    9,
  )

  it('returns all options for a blank query and filters by code or label otherwise', () => {
    expect(filterMemberTypeOptions(options, '   ')).toHaveLength(4)
    expect(filterMemberTypeOptions(options, 'gift')).toEqual([
      { value: '4', label: '4 - Gift Cards' },
    ])
    expect(filterMemberTypeOptions(options, '7')).toEqual([{ value: '7', label: '7 - Staff' }])
  })

  it('always keeps the currently selected option so filtering never blanks a select', () => {
    expect(filterMemberTypeOptions(options, 'gift', '9').map((o) => o.value)).toEqual(['4', '9'])
    expect(filterMemberTypeOptions(options, 'gift', 3).map((o) => o.value)).toEqual(['4', '3'])
    // Already matched: no duplicate.
    expect(filterMemberTypeOptions(options, 'gift', 4).map((o) => o.value)).toEqual(['4'])
  })
})

describe('memberLookupFallbackNotice', () => {
  it('names each degraded state clearly and keeps manual entry explicit', () => {
    expect(memberLookupFallbackNotice('NOT_CONNECTED')).toBe(
      'SWIFTPOS NOT CONNECTED — ENTER MAPPING CODES MANUALLY',
    )
    expect(memberLookupFallbackNotice('AUTH_FAILED')).toMatch(
      /AUTH FAILED.*CHECK THE SWIFTPOS TOKEN.*ENTER MAPPING CODES MANUALLY/,
    )
    expect(memberLookupFallbackNotice('NOT_AVAILABLE')).toMatch(
      /NOT AVAILABLE.*CHECK THE SWIFTDOSNET BUILD.*ENTER MAPPING CODES MANUALLY/,
    )
    expect(memberLookupFallbackNotice('UNAVAILABLE', 'COULD NOT REACH SWIFTDOSNET: timeout')).toBe(
      'SWIFT POS MEMBER LOOKUPS UNAVAILABLE — COULD NOT REACH SWIFTDOSNET: timeout — ENTER MAPPING CODES MANUALLY',
    )
    expect(memberLookupFallbackNotice('ERROR', '')).toBe(
      'SWIFT POS MEMBER LOOKUPS UNAVAILABLE — ENTER MAPPING CODES MANUALLY',
    )
    expect(memberLookupFallbackNotice(undefined, null)).toBe(
      'SWIFT POS MEMBER LOOKUPS UNAVAILABLE — ENTER MAPPING CODES MANUALLY',
    )
  })
})
