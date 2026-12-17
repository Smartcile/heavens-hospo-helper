import { describe, expect, it } from 'vitest'
import {
  adminServiceMenus,
  describeMenuServices,
  menuAvailabilityOnDate,
  menuRestrictionWarning,
  menuServiceRefs,
  normaliseMenuIds,
  publicServiceMenus,
  serviceRunsOnDate,
  type ServiceMenuAvailabilityInput,
} from './service-menus'

// 2026-12-14 is a Monday (dayOfWeek 1); 2026-12-15 is a Tuesday (2).
const MONDAY = '2026-12-14'
const TUESDAY = '2026-12-15'
const WEDNESDAY = '2026-12-16'

function mondayService(
  overrides: Partial<ServiceMenuAvailabilityInput> = {},
): ServiceMenuAvailabilityInput {
  return {
    id: 's1',
    name: 'FRIDAY MENU',
    isActive: true,
    deletedAt: null,
    slots: [{ dayOfWeek: 1, startTime: '17:00', endTime: '21:00', maxCovers: 20 }],
    exceptions: [],
    menus: [{ menuId: 'm1' }],
    ...overrides,
  }
}

describe('normaliseMenuIds', () => {
  it('trims, dedupes and keeps first-seen order', () => {
    expect(normaliseMenuIds([' m2 ', 'm1', 'm2', 'm3'])).toEqual({
      ok: true,
      menuIds: ['m2', 'm1', 'm3'],
    })
  })

  it('accepts an empty list and omitted/null as an empty list', () => {
    expect(normaliseMenuIds([])).toEqual({ ok: true, menuIds: [] })
    expect(normaliseMenuIds(null)).toEqual({ ok: true, menuIds: [] })
    expect(normaliseMenuIds(undefined)).toEqual({ ok: true, menuIds: [] })
  })

  it('rejects non-arrays, non-strings and blank entries', () => {
    expect(normaliseMenuIds('m1').ok).toBe(false)
    expect(normaliseMenuIds({ id: 'm1' }).ok).toBe(false)
    expect(normaliseMenuIds([123]).ok).toBe(false)
    expect(normaliseMenuIds([null]).ok).toBe(false)
    expect(normaliseMenuIds(['m1', '   ']).ok).toBe(false)
    expect(normaliseMenuIds(['   ']).error).toBe('MENU IDS MUST BE NON-EMPTY STRINGS')
  })
})

describe('serviceRunsOnDate', () => {
  it('is true on a matching ServiceSlot day and false on other days', () => {
    expect(serviceRunsOnDate(mondayService(), MONDAY)).toBe(true)
    expect(serviceRunsOnDate(mondayService(), TUESDAY)).toBe(false)
  })

  it('is false for inactive and soft-deleted services even on a slot day', () => {
    expect(serviceRunsOnDate(mondayService({ isActive: false }), MONDAY)).toBe(false)
    expect(serviceRunsOnDate(mondayService({ deletedAt: new Date('2026-12-01') }), MONDAY)).toBe(false)
  })
})

describe('menuAvailabilityOnDate', () => {
  it('leaves an unattached menu unrestricted', () => {
    const services = [mondayService({ menus: [{ menuId: 'other' }] })]
    expect(menuAvailabilityOnDate({ menuId: 'm1', dateKey: MONDAY, services })).toEqual({
      restricted: false,
      available: true,
      serviceNames: [],
    })
  })

  it('marks a menu attached to a service available on a matching ServiceSlot day', () => {
    expect(menuAvailabilityOnDate({ menuId: 'm1', dateKey: MONDAY, services: [mondayService()] })).toEqual({
      restricted: true,
      available: true,
      serviceNames: ['FRIDAY MENU'],
    })
  })

  it('is unavailable on a closed ServiceException date', () => {
    const services = [
      mondayService({
        exceptions: [
          { date: MONDAY, closed: true, startTime: null, endTime: null, maxCovers: null },
        ],
      }),
    ]
    expect(menuAvailabilityOnDate({ menuId: 'm1', dateKey: MONDAY, services })).toEqual({
      restricted: true,
      available: false,
      serviceNames: ['FRIDAY MENU'],
    })
  })

  it('honours an open ServiceException override window on a day with no weekly slot', () => {
    const services = [
      mondayService({
        exceptions: [
          { date: TUESDAY, closed: false, startTime: '12:00', endTime: '14:00', maxCovers: 12 },
        ],
      }),
    ]
    expect(menuAvailabilityOnDate({ menuId: 'm1', dateKey: TUESDAY, services }).available).toBe(true)
    expect(menuAvailabilityOnDate({ menuId: 'm1', dateKey: WEDNESDAY, services }).available).toBe(false)
  })

  it('unions multiple attached services', () => {
    const monday = mondayService({ id: 's1', name: 'MON SERVICE' })
    const tuesday = mondayService({
      id: 's2',
      name: 'TUE SERVICE',
      slots: [{ dayOfWeek: 2, startTime: '11:00', endTime: '14:00', maxCovers: 10 }],
    })
    const result = menuAvailabilityOnDate({ menuId: 'm1', dateKey: TUESDAY, services: [monday, tuesday] })
    expect(result).toEqual({
      restricted: true,
      available: true,
      serviceNames: ['MON SERVICE', 'TUE SERVICE'],
    })
    expect(menuAvailabilityOnDate({ menuId: 'm1', dateKey: WEDNESDAY, services: [monday, tuesday] }).available).toBe(false)
  })

  it('ignores inactive and soft-deleted services', () => {
    const off = mondayService({ id: 'off', name: 'OFF SERVICE', isActive: false })
    const gone = mondayService({ id: 'gone', name: 'GONE SERVICE', deletedAt: '2026-12-01T00:00:00.000Z' })
    expect(menuAvailabilityOnDate({ menuId: 'm1', dateKey: MONDAY, services: [off, gone] })).toEqual({
      restricted: false,
      available: true,
      serviceNames: [],
    })
    // Only the live service constrains the menu and appears in the message.
    const live = mondayService({ id: 'live', name: 'LIVE SERVICE' })
    expect(menuAvailabilityOnDate({ menuId: 'm1', dateKey: TUESDAY, services: [off, gone, live] })).toEqual({
      restricted: true,
      available: false,
      serviceNames: ['LIVE SERVICE'],
    })
  })

  it('accepts the admin service payload ({ id, name }) and explicit menuIds', () => {
    const adminShape = mondayService({
      menus: [{ id: 'm1', name: 'DINNER' } as { id: string; menuId?: string }],
    })
    expect(menuAvailabilityOnDate({ menuId: 'm1', dateKey: MONDAY, services: [adminShape] }).available).toBe(true)
    const explicit = mondayService({ menus: null, menuIds: ['m1'] })
    expect(menuAvailabilityOnDate({ menuId: 'm1', dateKey: MONDAY, services: [explicit] }).available).toBe(true)
  })
})

describe('describeMenuServices', () => {
  it('returns null when there are no services', () => {
    expect(describeMenuServices([])).toBeNull()
    expect(describeMenuServices(undefined)).toBeNull()
  })

  it('formats uppercase, deduped service names', () => {
    expect(describeMenuServices([{ name: 'lunch' }, { name: 'DINNER' }, { name: 'LUNCH' }])).toBe(
      'SERVICES: LUNCH, DINNER',
    )
  })
})

describe('menuRestrictionWarning', () => {
  it('is null when unrestricted or available', () => {
    expect(menuRestrictionWarning('DINNER', { restricted: false, available: true, serviceNames: [] }, TUESDAY)).toBeNull()
    expect(menuRestrictionWarning('DINNER', { restricted: true, available: true, serviceNames: ['FRIDAY MENU'] }, MONDAY)).toBeNull()
  })

  it('names the services when unavailable on the date', () => {
    expect(
      menuRestrictionWarning(
        'dinner',
        { restricted: true, available: false, serviceNames: ['FRIDAY MENU'] },
        TUESDAY,
      ),
    ).toBe('DINNER IS RESTRICTED TO FRIDAY MENU — NOT RUNNING ON 2026-12-15')
  })
})

describe('read-shape helpers', () => {
  function link(menu: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    return {
      sortOrder: 0,
      deletedAt: null,
      menu: {
        id: 'm1',
        name: 'MENU',
        description: null,
        minPax: null,
        maxPax: null,
        pricingMode: null,
        pricePerPerson: null,
        sortOrder: 0,
        isActive: true,
        deletedAt: null,
        venueId: 'v1',
        ...menu,
      },
      ...extra,
    }
  }

  it('publicServiceMenus filters inactive/deleted/cross-venue menus and sorts by Menu.sortOrder then name', () => {
    const links = [
      link({ id: 'm-z', name: 'ZULU', sortOrder: 2 }),
      link({ id: 'm-b', name: 'BRUNCH', sortOrder: 1 }),
      link({ id: 'm-a', name: 'DINNER', sortOrder: 1 }),
      link({ id: 'm-inactive', name: 'INACTIVE', isActive: false }),
      link({ id: 'm-deleted', name: 'DELETED', deletedAt: new Date('2026-12-01') }),
      link({ id: 'm-foreign', name: 'FOREIGN', venueId: 'v2' }),
      link({ id: 'm-link-deleted', name: 'LINK GONE' }, { deletedAt: new Date('2026-12-01') }),
    ]
    const out = publicServiceMenus(links, 'v1')
    expect(out.map((m) => m.id)).toEqual(['m-b', 'm-a', 'm-z'])
    expect(out[0]).toEqual({
      id: 'm-b',
      name: 'BRUNCH',
      description: null,
      minPax: null,
      maxPax: null,
      pricingMode: null,
      pricePerPerson: null,
    })
  })

  it('publicServiceMenus keeps the public pricing fields', () => {
    const out = publicServiceMenus(
      [
        link({
          id: 'm1',
          name: 'SET',
          description: 'THREE COURSES',
          minPax: 20,
          maxPax: 80,
          pricingMode: 'PER_PERSON',
          pricePerPerson: 65,
        }),
      ],
      'v1',
    )
    expect(out[0]).toMatchObject({
      description: 'THREE COURSES',
      minPax: 20,
      maxPax: 80,
      pricingMode: 'PER_PERSON',
      pricePerPerson: 65,
    })
  })

  it('adminServiceMenus keeps inactive menus, drops deleted ones, and sorts', () => {
    const out = adminServiceMenus([
      link({ id: 'm2', name: 'SECOND', sortOrder: 2 }),
      link({ id: 'm1', name: 'FIRST', sortOrder: 1, isActive: false }),
      link({ id: 'm3', name: 'GONE', deletedAt: new Date('2026-12-01') }),
    ])
    expect(out).toEqual([
      { id: 'm1', name: 'FIRST' },
      { id: 'm2', name: 'SECOND' },
    ])
  })

  it('menuServiceRefs keeps only live active services, sorted by name', () => {
    const out = menuServiceRefs([
      { sortOrder: 0, service: { id: 's2', name: 'LUNCH', isActive: true, deletedAt: null } },
      { service: { id: 's1', name: 'ALCOVE', isActive: true, deletedAt: null } },
      { service: { id: 's3', name: 'OFF', isActive: false, deletedAt: null } },
      { service: { id: 's4', name: 'GONE', isActive: true, deletedAt: new Date('2026-12-01') } },
    ])
    expect(out).toEqual([
      { id: 's1', name: 'ALCOVE' },
      { id: 's2', name: 'LUNCH' },
    ])
  })
})
