import { describe, expect, it } from 'vitest'
import {
  buildSwiftPosLocationOwnership,
  emptySwiftPosLocationSkipSummary,
  findSwiftPosLocationClaimConflicts,
  formatSwiftPosLocationConflictError,
  parseSwiftPosLocationScopeView,
  parseSwiftPosLocationSkipSummary,
  resolveClockLocation,
  resolveScopedClockLocation,
  SWIFTPOS_NO_LOCATIONS_CONFIGURED_WARNING,
  swiftPosLocationOptionsForScope,
  swiftPosLocationWarnings,
} from '@/lib/swiftpos-venue-locations'

const A = { id: 'venue-a', name: 'EATERY', swiftPosLocationIds: [1, '2'] }
const B = { id: 'venue-b', name: 'EVENTS UPSTAIRS', swiftPosLocationIds: ['2'] }
const OWN_A = { id: 'venue-a', name: 'EATERY', swiftPosLocationIds: [1] }
const OWN_B = { id: 'venue-b', name: 'EVENTS UPSTAIRS', swiftPosLocationIds: [2] }

describe('buildSwiftPosLocationOwnership (#483)', () => {
  it('maps each claimed location to its owning venue and lists family venue ids', () => {
    const ownership = buildSwiftPosLocationOwnership([OWN_A, OWN_B])
    expect(ownership.venueIds).toEqual(['venue-a', 'venue-b'])
    expect([...ownership.byLocation.entries()]).toEqual([
      ['1', { venueId: 'venue-a', venueName: 'EATERY' }],
      ['2', { venueId: 'venue-b', venueName: 'EVENTS UPSTAIRS' }],
    ])
    expect(ownership.conflicts).toEqual([])
  })

  it('reports a location claimed by two venues as a conflict and never assigns it', () => {
    const ownership = buildSwiftPosLocationOwnership([A, B])
    expect(ownership.byLocation.get('1')).toEqual({ venueId: 'venue-a', venueName: 'EATERY' })
    expect(ownership.byLocation.has('2')).toBe(false)
    expect(ownership.conflicts).toEqual([
      {
        locationKey: '2',
        venueIds: ['venue-a', 'venue-b'],
        venueNames: ['EATERY', 'EVENTS UPSTAIRS'],
      },
    ])
  })

  it('empty configuration contributes no claims (shared family claims nothing)', () => {
    const ownership = buildSwiftPosLocationOwnership([
      { id: 'venue-a', name: 'EATERY', swiftPosLocationIds: [] },
      OWN_B,
    ])
    expect(ownership.byLocation.has('1')).toBe(false)
    expect(ownership.byLocation.get('2')?.venueId).toBe('venue-b')
  })

  it('falls back to the venue id when a venue has no name and dedupes venues', () => {
    const ownership = buildSwiftPosLocationOwnership([
      { id: 'venue-a', swiftPosLocationIds: ['1'] },
      { id: 'venue-a', name: 'DUP', swiftPosLocationIds: ['2'] },
    ])
    expect(ownership.venueIds).toEqual(['venue-a'])
    expect(ownership.byLocation.get('1')?.venueName).toBe('venue-a')
    expect(ownership.byLocation.has('2')).toBe(false)
  })
})

describe('resolveClockLocation (#483)', () => {
  const ownership = buildSwiftPosLocationOwnership([OWN_A, OWN_B])

  it('classifies numeric location ids as OWN / OTHER / UNMAPPED', () => {
    expect(resolveClockLocation({ location: '1' }, ownership, 'venue-a')).toBe('OWN')
    expect(resolveClockLocation({ location: '2', locationName: 'MAIN BAR' }, ownership, 'venue-a')).toBe('OTHER')
    expect(resolveClockLocation({ location: '9' }, ownership, 'venue-a')).toBe('UNMAPPED')
  })

  it('reports a conflicting location as AMBIGUOUS for every venue', () => {
    const conflictOwnership = buildSwiftPosLocationOwnership([A, B])
    expect(resolveClockLocation({ location: '2' }, conflictOwnership, 'venue-a')).toBe('AMBIGUOUS')
    expect(resolveClockLocation({ location: '2' }, conflictOwnership, 'venue-b')).toBe('AMBIGUOUS')
  })

  it('reports NO_LOCATION when neither location nor locationName is present', () => {
    expect(resolveClockLocation({}, ownership, 'venue-a')).toBe('NO_LOCATION')
    expect(resolveClockLocation({ location: '  ', locationName: null }, ownership, 'venue-a')).toBe('NO_LOCATION')
  })

  it('falls back to the cached lookup name only when there is no usable numeric id', () => {
    const lookups = [
      { id: '1', name: 'Main Bar' },
      { id: '2', name: 'Upstairs' },
    ]
    expect(resolveClockLocation({ location: null, locationName: 'upstairs' }, ownership, 'venue-b', lookups)).toBe('OWN')
    expect(resolveClockLocation({ location: 'Main Bar' }, ownership, 'venue-a', lookups)).toBe('OWN')
    // A numeric id is authoritative — an unmapped id never guesses by name.
    expect(
      resolveClockLocation({ location: '9', locationName: 'Upstairs' }, ownership, 'venue-b', lookups),
    ).toBe('UNMAPPED')
  })

  it('treats an ambiguous or unknown name as unmapped, never guessed', () => {
    const lookups = [
      { id: '1', name: 'SHARED NAME' },
      { id: '2', name: 'SHARED NAME' },
    ]
    expect(resolveClockLocation({ locationName: 'SHARED NAME' }, ownership, 'venue-a', lookups)).toBe(
      'UNMAPPED',
    )
    expect(resolveClockLocation({ locationName: 'UNKNOWN' }, ownership, 'venue-a', lookups)).toBe(
      'UNMAPPED',
    )
    expect(resolveClockLocation({ locationName: 'Upstairs' }, ownership, 'venue-b', [])).toBe(
      'UNMAPPED',
    )
  })

  it('SINGLE mode treats every row as OWN (today behaviour); SHARED resolves strict ownership', () => {
    const single = { mode: 'SINGLE' as const, ownVenueId: 'venue-a', ownership }
    const shared = { mode: 'SHARED' as const, ownVenueId: 'venue-a', ownership }
    expect(resolveScopedClockLocation({ location: '2' }, single)).toBe('OWN')
    expect(resolveScopedClockLocation({}, single)).toBe('OWN')
    expect(resolveScopedClockLocation({ location: '2' }, shared)).toBe('OTHER')
    expect(resolveScopedClockLocation({}, shared)).toBe('NO_LOCATION')
  })

  it('a shared venue with empty configured locations claims nothing', () => {
    const emptyA = { id: 'venue-a', name: 'EATERY', swiftPosLocationIds: [] }
    const emptyOwnership = buildSwiftPosLocationOwnership([emptyA, OWN_B])
    const shared = { mode: 'SHARED' as const, ownVenueId: 'venue-a', ownership: emptyOwnership }
    // Location 2 belongs to B → OTHER; location 1 is unclaimed → UNMAPPED.
    expect(resolveScopedClockLocation({ location: '2' }, shared)).toBe('OTHER')
    expect(resolveScopedClockLocation({ location: '1' }, shared)).toBe('UNMAPPED')
  })
})

describe('swiftPosLocationWarnings (#483)', () => {
  it('warns in SHARED mode when the venue has no configured locations, but not SINGLE', () => {
    expect(swiftPosLocationWarnings({ mode: 'SHARED', configured: [], conflicts: [] })).toEqual([
      SWIFTPOS_NO_LOCATIONS_CONFIGURED_WARNING,
    ])
    expect(swiftPosLocationWarnings({ mode: 'SINGLE', configured: [], conflicts: [] })).toEqual([])
    expect(swiftPosLocationWarnings({ mode: 'SHARED', configured: ['1'], conflicts: [] })).toEqual([])
  })

  it('names both venues on a claimed conflict', () => {
    const ownership = buildSwiftPosLocationOwnership([A, B])
    expect(
      swiftPosLocationWarnings({ mode: 'SHARED', configured: ['1'], conflicts: ownership.conflicts }),
    ).toEqual(['LOCATION 2 CLAIMED BY EATERY AND EVENTS UPSTAIRS — CLOCKS NOT IMPORTED'])
  })
})

describe('findSwiftPosLocationClaimConflicts / formatSwiftPosLocationConflictError (#483)', () => {
  it('finds a selected location already claimed by another family venue', () => {
    const conflicts = findSwiftPosLocationClaimConflicts({
      targetVenueId: 'venue-a',
      selectedIds: ['1', '2'],
      familyVenues: [OWN_A, OWN_B],
    })
    expect(conflicts).toEqual([
      { locationKey: '2', venueId: 'venue-b', venueName: 'EVENTS UPSTAIRS' },
    ])
    expect(formatSwiftPosLocationConflictError(conflicts)).toBe(
      'SWIFT POS LOCATION CONFLICT — LOCATION 2 ALREADY CLAIMED BY EVENTS UPSTAIRS',
    )
  })

  it('returns no conflicts for its own claims, an empty selection, or an unclaimed id', () => {
    expect(
      findSwiftPosLocationClaimConflicts({
        targetVenueId: 'venue-a',
        selectedIds: ['1'],
        familyVenues: [OWN_A, OWN_B],
      }),
    ).toEqual([])
    expect(
      findSwiftPosLocationClaimConflicts({
        targetVenueId: 'venue-a',
        selectedIds: [],
        familyVenues: [OWN_A, OWN_B],
      }),
    ).toEqual([])
    expect(
      findSwiftPosLocationClaimConflicts({
        targetVenueId: 'venue-a',
        selectedIds: ['7'],
        familyVenues: [OWN_A, OWN_B],
      }),
    ).toEqual([])
  })
})

describe('payload normalisers (#483)', () => {
  it('defaults old/missing locationScope and skip summaries without throwing', () => {
    expect(parseSwiftPosLocationScopeView(undefined)).toEqual({
      mode: 'SINGLE',
      configured: [],
      ownLocations: [],
      conflicts: [],
      warnings: [],
    })
    expect(parseSwiftPosLocationSkipSummary(null)).toEqual(emptySwiftPosLocationSkipSummary())
  })

  it('parses a scope view and skip summary tolerantly', () => {
    const scope = parseSwiftPosLocationScopeView({
      mode: 'SHARED',
      configured: ['1', '2'],
      ownLocations: [{ id: '1', name: 'MAIN BAR' }],
      conflicts: [{ locationKey: '2', venueIds: ['a', 'b'], venueNames: ['A', 'B'] }],
      warnings: ['WARN'],
    })
    expect(scope).toEqual({
      mode: 'SHARED',
      configured: ['1', '2'],
      ownLocations: [{ id: '1', name: 'MAIN BAR' }],
      conflicts: [{ locationKey: '2', venueIds: ['a', 'b'], venueNames: ['A', 'B'] }],
      warnings: ['WARN'],
    })
    const summary = parseSwiftPosLocationSkipSummary({
      count: 3,
      groups: [
        {
          location: '2',
          locationName: 'UPSTAIRS',
          verdict: 'OTHER',
          venueId: 'venue-b',
          venueName: 'EVENTS',
          venueNames: [],
          count: 2,
          samples: [
            { clerk: '17', clerkName: 'Jane', clockOn: '08:00', source: 'committed' },
            { clerk: '18', clerkName: null, clockOn: '09:00', source: 'weird' },
          ],
        },
        { verdict: 'not-a-verdict', count: 1 },
      ],
    })
    expect(summary.count).toBe(3)
    expect(summary.groups[0]).toMatchObject({
      location: '2',
      venueName: 'EVENTS',
      verdict: 'OTHER',
      count: 2,
    })
    expect(summary.groups[0].samples[1].source).toBe('live')
    expect(summary.groups[1].verdict).toBe('UNMAPPED')
  })
})

describe('swiftPosLocationOptionsForScope (#580)', () => {
  it('lists lookup locations in numeric order in SINGLE mode when unconfigured', () => {
    const options = swiftPosLocationOptionsForScope({
      mode: 'SINGLE',
      lookupLocations: [
        { id: '10', name: 'TERRACE' },
        { id: '2', name: 'UPSTAIRS' },
        { id: '1', name: 'MAIN BAR' },
      ],
    })
    expect(options).toEqual([
      { id: '1', name: 'MAIN BAR' },
      { id: '2', name: 'UPSTAIRS' },
      { id: '10', name: 'TERRACE' },
    ])
  })

  it('restricts SINGLE mode to configured locations when configured', () => {
    const options = swiftPosLocationOptionsForScope({
      mode: 'SINGLE',
      lookupLocations: [
        { id: '1', name: 'MAIN BAR' },
        { id: '2', name: 'UPSTAIRS' },
      ],
      ownLocations: [{ id: '2', name: '' }],
    })
    expect(options).toEqual([{ id: '2', name: 'UPSTAIRS' }])
  })

  it('lists only uniquely-owned family locations in SHARED mode (never conflicts or unclaimed)', () => {
    const ownership = buildSwiftPosLocationOwnership([
      { id: 'venue-a', name: 'EATERY', swiftPosLocationIds: ['1', '3'] },
      { id: 'venue-b', name: 'EVENTS', swiftPosLocationIds: ['2', '3'] },
    ])
    const options = swiftPosLocationOptionsForScope({
      mode: 'SHARED',
      lookupLocations: [
        { id: '1', name: 'MAIN BAR' },
        { id: '2', name: 'EVENTS BAR' },
        { id: '3', name: 'SHARED BAR' },
        { id: '4', name: 'UNCLAIMED' },
      ],
      ownership,
      ownLocations: [{ id: '1', name: 'MAIN BAR' }],
    })
    expect(options).toEqual([
      { id: '1', name: 'MAIN BAR' },
      { id: '2', name: 'EVENTS BAR' },
    ])
  })
})
