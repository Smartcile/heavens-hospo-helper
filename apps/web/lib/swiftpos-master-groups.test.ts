import { describe, expect, it } from 'vitest'
import {
  MASTER_GROUP_ATTRIBUTION_OLD_BUILD_REASON,
  buildMasterGroupAttributionStatus,
  buildMasterGroupOptions,
  masterGroupAttributionCaption,
  masterGroupAttributionWarning,
  masterGroupDisplayLabel,
  masterGroupKey,
  masterGroupLabel,
  masterGroupLocationFor,
  masterGroupLocationRows,
  normaliseMasterGroupAttributionStatus,
  normaliseMasterGroupLocationMap,
  normaliseMasterGroupOptions,
  parseMasterGroupLocationMapInput,
  planMasterGroupAttribution,
  serialiseMasterGroupAttribution,
  type MasterGroupSalesRow,
} from './swiftpos-master-groups'
import { venueMasterGroupLocationMap } from './swiftpos-location-filter.server'

describe('masterGroupKey / masterGroupLabel', () => {
  it('uses the numeric MasterGroup id as the key when present, else the uppercased name', () => {
    expect(masterGroupKey({ masterGroup: 12, masterGroupName: 'Old Name' })).toBe('12')
    expect(masterGroupKey({ masterGroup: ' 7 ', masterGroupName: 'Food' })).toBe('7')
    expect(masterGroupKey({ masterGroup: '', masterGroupName: ' Food ' })).toBe('FOOD')
    expect(masterGroupKey({ masterGroupName: 'Coffee' })).toBe('COFFEE')
  })

  it('treats no group, 0 and (unassigned) as unmappable', () => {
    for (const product of [
      {},
      { masterGroup: 0, masterGroupName: '' },
      { masterGroup: '0', masterGroupName: '   ' },
      { masterGroup: '', masterGroupName: '(unassigned)' },
      { masterGroupName: 'UNASSIGNED' },
    ]) {
      expect(masterGroupKey(product)).toBeNull()
    }
    // Non-numeric group ids still canonicalise by uppercased text (mirrors clerkGroupKey).
    expect(masterGroupKey({ masterGroup: 'abc' })).toBe('ABC')
  })

  it('labels products by name with a key fallback / UNASSIGNED', () => {
    expect(masterGroupLabel({ masterGroup: 4, masterGroupName: 'Food' })).toBe('Food')
    expect(masterGroupLabel({ masterGroup: '4', masterGroupName: '' })).toBe('MASTER GROUP 4')
    expect(masterGroupLabel({ masterGroupName: '' })).toBe('UNASSIGNED')
  })

  it('keeps the numeric id key when a master group is renamed', () => {
    const renamed = { masterGroup: '12', masterGroupName: 'NEW NAME' }
    expect(masterGroupKey(renamed)).toBe('12')
    expect(
      masterGroupDisplayLabel(masterGroupKey(renamed)!, [{ key: '12', name: 'NEW NAME' }]),
    ).toBe('NEW NAME')
  })
})

describe('master group options', () => {
  it('builds distinct sorted { key, name } options from products', () => {
    const options = buildMasterGroupOptions([
      { masterGroup: 10, masterGroupName: 'Food' },
      { masterGroup: '10', masterGroupName: 'Food' },
      { masterGroup: 2, masterGroupName: 'Coffee' },
      { masterGroup: '', masterGroupName: 'Events' },
      { masterGroup: 0, masterGroupName: '(unassigned)' },
    ])
    // The name-only fallback is keyed by its uppercased name.
    expect(options).toEqual([
      { key: '2', name: 'Coffee' },
      { key: 'EVENTS', name: 'Events' },
      { key: '10', name: 'Food' },
    ])
  })

  it('falls back to MASTER GROUP <key> when the name is blank and prefers a real name', () => {
    const options = buildMasterGroupOptions([
      { masterGroup: 5, masterGroupName: '' },
      { masterGroup: '5', masterGroupName: 'Desserts' },
    ])
    expect(options).toEqual([{ key: '5', name: 'Desserts' }])
    expect(normaliseMasterGroupOptions(undefined)).toEqual([])
    expect(normaliseMasterGroupOptions([{ key: 5 }, { key: 5, name: 'Desserts' }])).toEqual([
      { key: '5', name: 'Desserts' },
    ])
    expect(normaliseMasterGroupOptions([{ key: 9 }])).toEqual([
      { key: '9', name: 'MASTER GROUP 9' },
    ])
  })

  it('renders unknown / removed groups as UNKNOWN MASTER GROUP and keeps a renamed name', () => {
    const options = [{ key: '10', name: 'FOOD' }]
    expect(masterGroupDisplayLabel('10', options)).toBe('FOOD')
    expect(masterGroupDisplayLabel('99', options)).toBe('UNKNOWN MASTER GROUP')
    expect(masterGroupDisplayLabel('10', [{ key: '10', name: '' }])).toBe('MASTER GROUP 10')
  })
})

describe('normaliseMasterGroupLocationMap', () => {
  it('tolerantly reads a stored map: canonical keys, deduped/sorted, empties dropped', () => {
    expect(
      normaliseMasterGroupLocationMap({
        '2': ['10', '10', 'food'],
        '01': ['Food'],
        '3': [],
        '0': ['1'],
        abc: ['5'],
        '4': 'nope',
      }),
    ).toEqual({
      '1': ['FOOD'],
      '2': ['10'],
    })
    expect(normaliseMasterGroupLocationMap(null)).toEqual({})
    expect(normaliseMasterGroupLocationMap(['1'])).toEqual({})
  })

  it('keeps the lowest location when corrupt data maps one group twice', () => {
    expect(normaliseMasterGroupLocationMap({ '9': ['10'], '2': ['10', '11'] })).toEqual({
      '2': ['10', '11'],
    })
  })
})

describe('parseMasterGroupLocationMapInput', () => {
  it('accepts and normalises a map (deduped, sorted, numeric ids)', () => {
    expect(
      parseMasterGroupLocationMapInput({
        '2': ['11', 10, '10'],
        '1': ['coffee', '2'],
      }),
    ).toEqual({
      ok: true,
      map: {
        '1': ['2', 'COFFEE'],
        '2': ['10', '11'],
      },
    })
  })

  it('treats null and {} as clearing the map', () => {
    expect(parseMasterGroupLocationMapInput(null)).toEqual({ ok: true, map: {} })
    expect(parseMasterGroupLocationMapInput({})).toEqual({ ok: true, map: {} })
    expect(parseMasterGroupLocationMapInput({ '1': [] })).toEqual({ ok: true, map: {} })
  })

  it('rejects bad shapes, bad location ids and bad keys with a clear error', () => {
    for (const bad of [
      'nope',
      [],
      123,
      { '0': ['10'] },
      { '32768': ['10'] },
      { abc: ['10'] },
      { '1': 'Food' },
      { '1': [''] },
      { '1': [0] },
      { '1': [null] },
      { '1': [{}] },
    ]) {
      const parsed = parseMasterGroupLocationMapInput(bad)
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.error.length).toBeGreaterThan(0)
    }
  })

  it('rejects a master group mapped to more than one location with 422 copy', () => {
    const parsed = parseMasterGroupLocationMapInput({ '1': ['10'], '2': ['10'] })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.error).toBe('MASTER GROUP 10 IS MAPPED TO MORE THAN ONE LOCATION (1 AND 2)')
    }
  })
})

describe('masterGroupLocationFor', () => {
  it('finds the owning location for a canonical key, null when unmapped', () => {
    const map = { '1': ['10', 'FOOD'], '2': ['20'] }
    expect(masterGroupLocationFor('10', map)).toBe('1')
    expect(masterGroupLocationFor('food', map)).toBe('1')
    expect(masterGroupLocationFor('20', map)).toBe('2')
    expect(masterGroupLocationFor('99', map)).toBeNull()
    expect(masterGroupLocationFor('', map)).toBeNull()
  })
})

describe('masterGroupLocationRows + venueMasterGroupLocationMap', () => {
  const lookups = [
    { id: '1', name: 'AKARANA EATERY' },
    { id: '2', name: 'UPSTAIRS' },
    { id: 'T1', name: 'TERMINAL' },
  ]

  it('uses the configured locations (sorted numerically) and keeps saved extras', () => {
    const rows = masterGroupLocationRows({
      configuredLocationIds: ['2', '1'],
      lookupLocations: lookups,
      map: { '1': ['10'], '9': ['99'] },
    })
    expect(rows).toEqual([
      { id: '1', label: 'AKARANA EATERY', selected: true, groups: ['10'] },
      { id: '2', label: 'UPSTAIRS', selected: true, groups: [] },
      { id: '9', label: 'LOCATION 9', selected: false, groups: ['99'] },
    ])
  })

  it('falls back to numeric lookup locations when none are configured', () => {
    const rows = masterGroupLocationRows({
      configuredLocationIds: [],
      lookupLocations: lookups,
      map: {},
    })
    expect(rows.map((row) => [row.id, row.label, row.selected])).toEqual([
      ['1', 'AKARANA EATERY', true],
      ['2', 'UPSTAIRS', true],
    ])
  })

  it('reads a venue map through the server helper', () => {
    expect(
      venueMasterGroupLocationMap({ swiftPosMasterGroupLocationMap: { '2': ['Food'] } }),
    ).toEqual({ '2': ['FOOD'] })
    expect(venueMasterGroupLocationMap({})).toEqual({})
  })
})

describe('serialiseMasterGroupAttribution (#552)', () => {
  it('serialises numeric ids sorted by location then group, deduped, matching the live example', () => {
    expect(
      serialiseMasterGroupAttribution({
        '1': ['8', '1', '2', '3', '4', '5', '8'],
        '2': ['6'],
      }),
    ).toEqual({
      param: '1:1,2:1,3:1,4:1,5:1,8:1,6:2',
      configured: true,
      ignoredKeys: [],
      pairCount: 7,
    })
  })

  it('ignores name-only keys and returns null when no numeric pair can be sent', () => {
    expect(serialiseMasterGroupAttribution({ '1': ['Food', '10'] })).toEqual({
      param: '10:1',
      configured: true,
      ignoredKeys: ['FOOD'],
      pairCount: 1,
    })
    expect(serialiseMasterGroupAttribution({ '1': ['Food', 'Beverage'] })).toEqual({
      param: null,
      configured: true,
      ignoredKeys: ['BEVERAGE', 'FOOD'],
      pairCount: 0,
    })
  })

  it('treats empty / corrupt maps as not configured', () => {
    expect(serialiseMasterGroupAttribution(null)).toEqual({
      param: null,
      configured: false,
      ignoredKeys: [],
      pairCount: 0,
    })
    expect(serialiseMasterGroupAttribution({ '1': [], abc: ['10'] })).toEqual({
      param: null,
      configured: false,
      ignoredKeys: [],
      pairCount: 0,
    })
  })
})

describe('masterGroupAttributionStatus / captions (#552)', () => {
  const map = { '1': ['10'], '2': ['20'] }

  it('is unconfigured with no map and no caption/warning', () => {
    const status = buildMasterGroupAttributionStatus({ map: {}, vendorConfirmed: true })
    expect(status).toEqual({ configured: false, applied: false, reason: null })
    expect(masterGroupAttributionCaption(status)).toBeNull()
    expect(masterGroupAttributionWarning(status)).toBeNull()
  })

  it('applies only when the vendor confirms the echo', () => {
    const status = buildMasterGroupAttributionStatus({ map, vendorConfirmed: true })
    expect(status).toEqual({ configured: true, applied: true, reason: null })
    expect(masterGroupAttributionCaption(status)).toBe('SALES ATTRIBUTED BY MASTER GROUP')
    expect(masterGroupAttributionWarning(status)).toBeNull()
  })

  it('fails soft with a reason when the vendor omits the echo (old build)', () => {
    const status = buildMasterGroupAttributionStatus({ map, vendorConfirmed: false })
    expect(status).toEqual({
      configured: true,
      applied: false,
      reason: MASTER_GROUP_ATTRIBUTION_OLD_BUILD_REASON,
    })
    expect(masterGroupAttributionCaption(status)).toBeNull()
    expect(masterGroupAttributionWarning(status)).toContain('MASTER GROUP ATTRIBUTION NOT APPLIED')
    expect(masterGroupAttributionWarning(status)).toContain('OLD BUILD')
  })

  it('explains name-only keys ignored alongside numeric ones and when none can be sent', () => {
    const partial = buildMasterGroupAttributionStatus({
      map: { '1': ['Food', '10'] },
      vendorConfirmed: true,
    })
    expect(partial).toEqual({
      configured: true,
      applied: true,
      reason: null,
      ignoredMasterGroupKeys: ['FOOD'],
    })
    expect(masterGroupAttributionWarning(partial)).toContain('NAME-ONLY MASTER GROUP KEYS')
    expect(masterGroupAttributionWarning(partial)).toContain('FOOD')

    const none = buildMasterGroupAttributionStatus({
      map: { '1': ['Food'] },
      vendorConfirmed: false,
    })
    expect(none.configured).toBe(true)
    expect(none.applied).toBe(false)
    expect(none.reason).toContain('NO NUMERIC MASTER GROUP IDS')
    expect(none.ignoredMasterGroupKeys).toEqual(['FOOD'])
  })

  it('normalises additive metadata tolerantly for client payloads', () => {
    expect(
      normaliseMasterGroupAttributionStatus({
        configured: true,
        applied: true,
        reason: ' ',
        ignoredMasterGroupKeys: ['FOOD', 'FOOD', 9],
      }),
    ).toEqual({
      configured: true,
      applied: true,
      reason: null,
      ignoredMasterGroupKeys: ['FOOD'],
    })
    expect(normaliseMasterGroupAttributionStatus(null)).toBeNull()
    expect(normaliseMasterGroupAttributionStatus('nope')).toBeNull()
  })
})

describe('planMasterGroupAttribution', () => {
  const row = (over: Partial<MasterGroupSalesRow>): MasterGroupSalesRow => ({
    locationId: '2',
    masterGroupKey: null,
    gross: 100,
    net: 86.96,
    gst: 13.04,
    receipts: 2,
    qty: 4,
    ...over,
  })

  it('attributes a mapped master group to its owning location even when rung up elsewhere', () => {
    const plan = planMasterGroupAttribution(
      {
        rows: [
          row({ locationId: '2', masterGroupKey: '10', gross: 120, net: 104.35, gst: 15.65, receipts: 3, qty: 6 }),
        ],
        truncated: false,
      },
      { '1': ['10'] },
    )
    expect(plan.rows).toEqual([
      {
        key: '1',
        label: '1',
        gross: 120,
        net: 104.35,
        gst: 15.65,
        receipts: 3,
        qty: 6,
        avg: 40,
      },
    ])
    expect(plan.attributedRows).toBe(1)
    expect(plan.fallbackRows).toBe(0)
    expect(plan.unmappedMasterGroupKeys).toEqual([])
    expect(plan.complete).toBe(true)
  })

  it('falls back to the receipt POS location for unmapped groups and rows with no group', () => {
    const plan = planMasterGroupAttribution(
      {
        rows: [
          row({ locationId: '1', masterGroupKey: '10' }),
          row({ locationId: '2', masterGroupKey: '77', gross: 50, net: 43.48, gst: 6.52, receipts: 1, qty: 2 }),
          row({ locationId: '1', masterGroupKey: null, gross: 25, net: 21.74, gst: 3.26, receipts: 1, qty: 1 }),
        ],
        truncated: false,
      },
      { '1': ['10'] },
      { locationLabels: { '1': 'EATERY', '2': 'EVENTS' } },
    )
    expect(plan.rows.map((r) => [r.key, r.label, r.gross, r.receipts])).toEqual([
      ['1', 'EATERY', 125, 3],
      ['2', 'EVENTS', 50, 1],
    ])
    expect(plan.attributedRows).toBe(1)
    expect(plan.fallbackRows).toBe(2)
    expect(plan.unmappedMasterGroupKeys).toEqual(['77'])
  })

  it('counts a mixed-group receipt in each bucket (matches grouped SQL)', () => {
    const plan = planMasterGroupAttribution(
      {
        rows: [
          // One receipt with an eatery group (mapped to 1) rung at location 2
          row({ locationId: '2', masterGroupKey: '10', gross: 40, net: 34.78, gst: 5.22, receipts: 1, qty: 1 }),
          // and an events group (mapped to 2) on the same receipt
          row({ locationId: '2', masterGroupKey: '20', gross: 60, net: 52.17, gst: 7.83, receipts: 1, qty: 1 }),
        ],
        truncated: false,
      },
      { '1': ['10'], '2': ['20'] },
    )
    expect(plan.rows.map((r) => [r.key, r.gross, r.receipts, r.avg])).toEqual([
      ['1', 40, 1, 40],
      ['2', 60, 1, 60],
    ])
    expect(plan.totals.gross).toBe(100)
    expect(plan.totals.receipts).toBe(2)
  })

  it('behaves as POS-location aggregation when the map is empty', () => {
    const plan = planMasterGroupAttribution(
      {
        rows: [
          row({ locationId: '1', masterGroupKey: '10', gross: 100, receipts: 2 }),
          row({ locationId: '1', masterGroupKey: '11', gross: 50, receipts: 1 }),
          row({ locationId: '2', masterGroupKey: '20', gross: 70, receipts: 1 }),
        ],
        truncated: false,
      },
      null,
    )
    expect(plan.rows.map((r) => [r.key, r.gross, r.receipts])).toEqual([
      ['1', 150, 3],
      ['2', 70, 1],
    ])
    expect(plan.unmappedMasterGroupKeys).toEqual(['10', '11', '20'])
    expect(plan.attributedRows).toBe(0)
    expect(plan.fallbackRows).toBe(3)
  })

  it('still attributes a removed/renamed master-group key stored in the map', () => {
    const plan = planMasterGroupAttribution(
      {
        rows: [row({ locationId: '2', masterGroupKey: '99', gross: 30, receipts: 1 })],
        truncated: false,
      },
      { '1': ['99'] },
    )
    expect(plan.rows[0]).toMatchObject({ key: '1', gross: 30 })
    expect(plan.attributedRows).toBe(1)
  })

  it('propagates truncated, partial and complete flags and drops rows with no location', () => {
    const truncated = planMasterGroupAttribution(
      {
        rows: [row({ locationId: '1' })],
        truncated: true,
        partial: false,
        complete: true,
      },
      {},
    )
    expect(truncated.truncated).toBe(true)
    expect(truncated.partial).toBe(true)
    expect(truncated.complete).toBe(false)

    const partial = planMasterGroupAttribution(
      { rows: [row({ locationId: '1' })], truncated: false, partial: true },
      {},
    )
    expect(partial.partial).toBe(true)
    expect(partial.complete).toBe(false)

    const skipped = planMasterGroupAttribution(
      {
        rows: [
          row({ locationId: 'not-a-location', masterGroupKey: '99' }),
          row({ locationId: '1', masterGroupKey: '10' }),
        ],
        truncated: false,
      },
      { '1': ['10'] },
    )
    expect(skipped.skippedRows).toBe(1)
    expect(skipped.rows.map((r) => r.key)).toEqual(['1'])
  })
})
