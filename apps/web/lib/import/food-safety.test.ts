import { describe, expect, it } from 'vitest'
import {
  buildFoodSafetyImportPrompt,
  foodSafetyImportRowSummary,
  foodSafetyRefsToExisting,
  matchFoodSafetyImportRows,
  parseFoodSafetyImportAnswer,
  parseFoodSafetyImportDate,
  parseFoodSafetyImportTime,
  resolveFoodSafetyImportRefs,
  type FoodSafetyImportRefsWithExisting,
  type FoodSafetyImportValues,
} from './food-safety'
import type { ImportExisting, ImportRow } from './types'

const JSON_ANSWER = JSON.stringify({
  suppliers: [
    { name: 'Bidfood', contact: 'Jane Smith', phone: '0800 123', email: 'orders@bidfood.co.nz', notes: 'MON-THU' },
  ],
  certificates: [
    {
      supplier: 'Bidfood',
      kind: 'FOOD_REGISTRATION',
      title: 'MPI FOOD IMPORTER REGISTRATION',
      reference: 'FIMP000345',
      expiresOn: '02/08/2027',
      notes: 'Registered',
    },
  ],
  methods: [
    { name: 'ROAST CHICKEN', methodType: 'COOK_POULTRY_MINCE_LIVER', description: '180C oven', menuItem: 'ROAST CHICKEN' },
  ],
  records: [
    {
      type: 'FRIDGE_TEMP',
      recordDate: '10/12/2026',
      recordTime: '8:15',
      isProof: false,
      method: null,
      supplier: null,
      staff: null,
      menuItem: null,
      inventoryItem: null,
      recordedByName: 'Jane Smith',
      notes: 'MORNING CHECK',
      data: { fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: '3.2', initials: 'JS' },
    },
  ],
})

function parseOk(text: string) {
  const res = parseFoodSafetyImportAnswer(text)
  if ('error' in res) throw new Error(res.error)
  return res
}

describe('buildFoodSafetyImportPrompt', () => {
  it('lists the record types, field keys, kinds and method types', () => {
    const prompt = buildFoodSafetyImportPrompt({ venueName: 'AKARANA EATERY' })
    expect(prompt).toContain('AKARANA EATERY')
    expect(prompt).toContain('FRIDGE_TEMP')
    expect(prompt).toContain('SOUS_VIDE_CHECK')
    expect(prompt).toContain('temperatureC')
    expect(prompt).toContain('FOOD_REGISTRATION')
    expect(prompt).toContain('COOK_POULTRY_MINCE_LIVER')
    expect(prompt).toContain('"recipe"')
    expect(prompt).toContain('"recipe" names must match existing venue records')
    expect(prompt).toContain('STRICT JSON')
    expect(prompt).toContain('Markdown tables')
  })
})

describe('parseFoodSafetyImportAnswer', () => {
  it('parses strict and fenced JSON into supplier/certificate/method/record rows', () => {
    for (const text of [JSON_ANSWER, '```json\n' + JSON_ANSWER + '\n```']) {
      const res = parseOk(text)
      expect(res.rows.map((r) => r.id)).toEqual(['supplier-1', 'certificate-1', 'method-1', 'record-1'])
      const supplier = res.rows[0]
      expect(supplier.values.kind).toBe('SUPPLIER')
      expect(supplier.values.supplierName).toBe('BIDFOOD')
      expect(supplier.values.contact).toBe('Jane Smith')
      expect(supplier.action).toBe('CREATE')

      const cert = res.rows[1]
      expect(cert.values.certKind).toBe('FOOD_REGISTRATION')
      expect(cert.values.certSupplierName).toBe('BIDFOOD')
      expect(cert.values.certExpiresOn).toBe('2027-08-02')
      expect(cert.values.certReference).toBe('FIMP000345')

      const method = res.rows[2]
      expect(method.values.methodType).toBe('COOK_POULTRY_MINCE_LIVER')
      expect(method.values.menuItemName).toBe('ROAST CHICKEN')

      const record = res.rows[3]
      expect(record.values.recordType).toBe('FRIDGE_TEMP')
      expect(record.values.recordDate).toBe('2026-12-10')
      expect(record.values.recordTime).toBe('08:15')
      expect(record.values.data).toEqual({ fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: 3.2, initials: 'JS' })
      expect(record.values.recordSummary).toBe('FRIDGE 1 · 3.2°C')
      expect(record.values.recordedByName).toBe('Jane Smith')
    }
  })

  it('returns a clear error for non-JSON text with no tables', () => {
    const res = parseFoodSafetyImportAnswer('just some prose without a table')
    expect('error' in res).toBe(true)
  })

  it('marks invalid rows as ERROR + SKIP', () => {
    const res = parseOk(JSON.stringify({
      certificates: [{ supplier: '', kind: 'NOPE', title: '' }],
      methods: [{ name: '', methodType: 'NOPE' }],
      records: [
        { type: 'UNKNOWN_TYPE', recordDate: '2026-12-10' },
        { type: 'FRIDGE_TEMP', recordDate: 'not-a-date' },
        { type: 'FRIDGE_TEMP', recordDate: '2026-12-10', recordTime: '99:99' },
      ],
    }))
    for (const row of res.rows) {
      expect(row.action).toBe('SKIP')
      expect(row.include).toBe(false)
      expect(row.issues.some((issue) => issue.severity === 'ERROR')).toBe(true)
    }
    expect(res.issues.length).toBeGreaterThan(0)
  })

  it('parses markdown tables for suppliers and records under a record-type heading', () => {
    const md = [
      '| Business name | Contact person | Phone | Email |',
      '| --- | --- | --- | --- |',
      '| Bidfood | Jane Smith | 0800 123 | orders@bidfood.co.nz |',
      '',
      '## FRIDGE / CHILLER TEMPERATURE CHECK',
      '',
      '| Date | Type | Temperature | Initials |',
      '| --- | --- | --- | --- |',
      '| 10/12/2026 | CHILLED | 3.2 | JS |',
    ].join('\n')
    const res = parseOk(md)
    const supplier = res.rows.find((r) => r.values.kind === 'SUPPLIER')!
    expect(supplier.values.supplierName).toBe('BIDFOOD')
    expect(supplier.values.contact).toBe('Jane Smith')
    expect(supplier.values.phone).toBe('0800 123')
    const record = res.rows.find((r) => r.values.kind === 'RECORD')!
    expect(record.values.recordType).toBe('FRIDGE_TEMP')
    expect(record.values.recordDate).toBe('2026-12-10')
    expect(record.values.data).toMatchObject({ storageKind: 'CHILLED', temperatureC: 3.2, initials: 'JS' })
  })

  it('parses day-first dates and times tolerantly', () => {
    expect(parseFoodSafetyImportDate('02/08/2027')).toBe('2027-08-02')
    expect(parseFoodSafetyImportDate('2026-12-10T08:00:00Z')).toBe('2026-12-10')
    expect(parseFoodSafetyImportDate('15 Aug 2026')).toBe('2026-08-15')
    expect(parseFoodSafetyImportDate('31/02/2026')).toBeNull()
    expect(parseFoodSafetyImportTime('8:15')).toBe('08:15')
    expect(parseFoodSafetyImportTime('23:59:00')).toBe('23:59')
    expect(parseFoodSafetyImportTime('24:00')).toBeNull()
  })
})

describe('matching + ref resolution', () => {
  const baseValues = (row: ImportRow<FoodSafetyImportValues>): FoodSafetyImportValues => row.values

  it('matches existing suppliers and skips duplicate certificates/records', () => {
    const parsed = parseOk(JSON_ANSWER)
    const refs: FoodSafetyImportRefsWithExisting = {
      suppliers: [{ id: 's1', name: 'BIDFOOD' }],
      staff: [{ id: 'st1', name: 'JANE SMITH' }],
      menuItems: [{ id: 'mi1', name: 'ROAST CHICKEN' }],
      recipes: [],
      inventoryItems: [],
      methods: [],
      certificates: [{ id: 'c1', supplierName: 'BIDFOOD', title: 'MPI FOOD IMPORTER REGISTRATION', reference: 'FIMP000345' }],
      records: [{ id: 'r1', type: 'FRIDGE_TEMP', recordDate: '2026-12-10', summary: 'FRIDGE 1 · 3.2°C' }],
    }
    const existing: ImportExisting[] = foodSafetyRefsToExisting(refs)
    const matched = matchFoodSafetyImportRows(parsed.rows, existing)
    const supplier = matched.find((r) => r.values.kind === 'SUPPLIER')!
    expect(supplier.match).toMatchObject({ status: 'MATCH', targetId: 's1' })
    const cert = matched.find((r) => r.values.kind === 'SUPPLIER_CERTIFICATE')!
    expect(cert.match?.targetId).toBe('c1')
    expect(cert.action).toBe('SKIP')
    expect(cert.include).toBe(false)
    expect(cert.issues.some((i) => i.message.includes('DUPLICATE CERTIFICATE'))).toBe(true)
    const record = matched.find((r) => r.values.kind === 'RECORD')!
    expect(record.match?.targetId).toBe('r1')
    expect(record.action).toBe('SKIP')
    expect(record.issues.some((i) => i.message.includes('DUPLICATE RECORD'))).toBe(true)
    const method = matched.find((r) => r.values.kind === 'METHOD')!
    expect(method.match).toEqual({ status: 'NEW' })
    // untouched values widths: helper works
    expect(baseValues(method).kind).toBe('METHOD')
  })

  it('resolves known references, allows batch-created suppliers/methods, and skips unknown refs', () => {
    const parsed = parseOk(JSON.stringify({
      suppliers: [{ name: 'New Supplier' }],
      certificates: [
        { supplier: 'New Supplier', kind: 'OTHER', title: 'CERT A' },
        { supplier: 'Unknown Co', kind: 'OTHER', title: 'CERT B' },
      ],
      methods: [
        { name: 'New Method', methodType: 'CUSTOM', menuItem: 'Roast Chicken' },
        { name: 'Bad Dish Method', methodType: 'CUSTOM', menuItem: 'Not A Dish' },
      ],
      records: [
        { type: 'COOK_CHECK', recordDate: '2026-12-10', method: 'New Method', staff: 'Jane Smith', data: { food: 'CHICKEN', tempC: 75 } },
        { type: 'COOK_CHECK', recordDate: '2026-12-11', staff: 'Nobody Here', data: { food: 'CHICKEN', tempC: 75 } },
        { type: 'COOK_CHECK', recordDate: '2026-12-12', supplier: 'Unknown Co', data: { food: 'CHICKEN', tempC: 75 } },
      ],
    }))
    const rows = resolveFoodSafetyImportRefs(parsed.rows, {
      suppliers: [{ id: 's1', name: 'BIDFOOD' }],
      staff: [{ id: 'st1', name: 'JANE SMITH' }],
      menuItems: [{ id: 'mi1', name: 'ROAST CHICKEN' }],
      recipes: [],
      inventoryItems: [],
      methods: [],
    })
    const byTitle = (part: string) => rows.find((r) => JSON.stringify(r.values).toLowerCase().includes(part.toLowerCase()))!
    expect(byTitle('cert a').action).toBe('CREATE') // batch supplier allowed
    expect(byTitle('cert b').action).toBe('SKIP')
    expect(byTitle('cert b').issues.some((i) => i.message.toUpperCase().includes('UNKNOWN CO'))).toBe(true)
    expect(byTitle('new method').action).toBe('CREATE')
    expect(byTitle('bad dish method').action).toBe('SKIP')
    const records = rows.filter((r) => r.values.kind === 'RECORD')
    expect(records[0].action).toBe('CREATE') // batch method + known staff
    expect(records[1].action).toBe('SKIP')
    expect(records[1].issues.some((i) => i.message.toUpperCase().includes('NOBODY HERE'))).toBe(true)
    expect(records[2].action).toBe('SKIP')
    expect(records[2].issues.some((i) => i.message.toUpperCase().includes('UNKNOWN CO'))).toBe(true)
  })

  it('parses and resolves a method recipe separately from the menu item', () => {
    const parsed = parseOk(JSON.stringify({
      methods: [
        { name: 'CHICKEN STOCK COOK', methodType: 'COOK_POULTRY_MINCE_LIVER', menuItem: 'Roast Chicken', recipe: 'Roast Chicken Stock' },
      ],
    }))
    const method = parsed.rows[0]
    expect(method.values.menuItemName).toBe('Roast Chicken')
    expect(method.values.recipeName).toBe('Roast Chicken Stock')
    const rows = resolveFoodSafetyImportRefs(parsed.rows, {
      suppliers: [],
      staff: [],
      menuItems: [{ id: 'mi1', name: 'ROAST CHICKEN' }],
      recipes: [{ id: 'rec1', name: 'ROAST CHICKEN STOCK' }],
      inventoryItems: [],
      methods: [],
    })
    expect(rows[0].action).toBe('CREATE')
    expect(rows[0].issues).toEqual([])
    expect(rows[0].values.recipeName).toBe('Roast Chicken Stock')
  })

  it('parses a method recipeName alias', () => {
    const parsed = parseOk(JSON.stringify({
      methods: [{ name: 'STOCK COOK', methodType: 'CUSTOM', recipeName: 'STOCK' }],
    }))
    expect(parsed.rows[0].values.recipeName).toBe('STOCK')
    expect(parsed.rows[0].values.menuItemName).toBeNull()
  })

  it('skips a method whose recipe is unknown or ambiguous', () => {
    const parsed = parseOk(JSON.stringify({
      methods: [
        { name: 'UNKNOWN RECIPE METHOD', methodType: 'CUSTOM', recipe: 'Not A Recipe' },
        { name: 'AMBIGUOUS RECIPE METHOD', methodType: 'CUSTOM', recipe: 'Duplicate Stock' },
      ],
    }))
    const rows = resolveFoodSafetyImportRefs(parsed.rows, {
      suppliers: [],
      staff: [],
      menuItems: [],
      recipes: [
        { id: 'rec1', name: 'DUPLICATE STOCK' },
        { id: 'rec2', name: 'Duplicate Stock' },
      ],
      inventoryItems: [],
      methods: [],
    })
    expect(rows[0].action).toBe('SKIP')
    expect(rows[0].include).toBe(false)
    const missing = rows[0].issues.find((i) => i.code === 'UNKNOWN_REF')
    expect(missing?.field).toBe('recipeName')
    expect(missing?.message).toContain('Not A Recipe')
    expect(missing?.message).toContain('NOT FOUND')
    expect(rows[1].action).toBe('SKIP')
    expect(rows[1].include).toBe(false)
    expect(rows[1].issues.some((i) => i.code === 'UNKNOWN_REF' && i.field === 'recipeName')).toBe(true)
  })

  it('builds preview row summaries', () => {
    const parsed = parseOk(JSON_ANSWER)
    expect(foodSafetyImportRowSummary(parsed.rows[0].values).title).toBe('SUPPLIER: BIDFOOD')
    expect(foodSafetyImportRowSummary(parsed.rows[1].values).title).toBe('CERT: MPI FOOD IMPORTER REGISTRATION')
    expect(foodSafetyImportRowSummary(parsed.rows[2].values).title).toBe('METHOD: ROAST CHICKEN')
    expect(foodSafetyImportRowSummary(parsed.rows[3].values).title).toBe('RECORD: FRIDGE / CHILLER TEMPERATURE CHECK')
  })

  it('includes the recipe name in method row meta', () => {
    const parsed = parseOk(JSON.stringify({
      methods: [{ name: 'CHICKEN STOCK COOK', methodType: 'COOK_POULTRY_MINCE_LIVER', recipe: 'ROAST CHICKEN STOCK' }],
    }))
    const summary = foodSafetyImportRowSummary(parsed.rows[0].values)
    expect(summary.meta).toContain('ROAST CHICKEN STOCK')
  })
})
