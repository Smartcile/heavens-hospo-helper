import { describe, expect, it } from 'vitest'
import { parseCsvRows } from './csv'
import {
  REPORT_MAX_ROWS_PER_SECTION,
  buildFoodSafetyReportModel,
  type ReportCertificateInput,
  type ReportMethodInput,
  type ReportRecordInput,
  type ReportSupplierInput,
} from './food-safety-report'
import {
  formatFoodSafetyReportCsv,
  formatFoodSafetyReportJson,
  guardCsvFormula,
  isReportExportFormat,
  reportExportFilename,
} from './food-safety-report-export'
import type { MethodProofState } from './food-safety-methods'

function proof(overrides: Partial<MethodProofState> = {}): MethodProofState {
  return {
    proven: true,
    progress: 3,
    streak: 3,
    status: 'PROVEN',
    label: 'PROVEN',
    lastProofOn: '2026-12-01',
    lastCheckOn: '2026-12-02',
    lastBatchOn: null,
    lastBatchPassed: null,
    batchDueOn: '2026-12-08',
    attention: false,
    proofRuns: 3,
    batchChecks: 0,
    ...overrides,
  }
}

function record(
  overrides: Partial<ReportRecordInput> & Pick<ReportRecordInput, 'id' | 'type' | 'recordDate'>,
): ReportRecordInput {
  return {
    recordTime: '08:00',
    title: null,
    summary: null,
    result: 'PASS',
    recordedByName: 'JANE',
    notes: null,
    data: null,
    isProof: false,
    methodName: null,
    ...overrides,
  }
}

const RECORDS: ReportRecordInput[] = [
  record({
    id: 'r2',
    type: 'COOK_CHECK',
    recordDate: '2026-12-02',
    result: 'FAIL',
    isProof: true,
    methodName: 'ROAST CHICKEN',
    notes: 'RECHECKED',
    data: { food: 'CHICKEN', tempC: 60 },
  }),
  record({
    id: 'r1',
    type: 'FRIDGE_TEMP',
    recordDate: '2026-12-01',
    data: { fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: 3.2 },
  }),
  record({ id: 'r3', type: 'TRAINING', recordDate: '2026-11-01', data: { staffName: 'ALICE', topic: 'HYGIENE' } }),
]

const METHODS: ReportMethodInput[] = [
  { id: 'm2', name: 'ROAST CHICKEN', methodType: 'COOK_POULTRY_MINCE_LIVER', menuItemName: 'ROAST CHICKEN', proof: proof() },
  {
    id: 'm1',
    name: 'DUCK',
    methodType: 'ROAST_DUCK',
    menuItemName: null,
    proof: proof({ proven: false, progress: 1, status: 'UNPROVEN', label: '1/3', batchDueOn: null, attention: true }),
  },
]

const SUPPLIERS: ReportSupplierInput[] = [
  { id: 's1', name: 'BIDFOOD', contact: 'JANE', email: 'orders@bidfood.co.nz', phone: '0800 1', certificateCount: 2 },
]

const CERTIFICATES: ReportCertificateInput[] = [
  {
    id: 'c2',
    supplierName: 'BIDFOOD',
    title: 'OLD FCP CERTIFICATE',
    kind: 'FOOD_CONTROL_PLAN',
    reference: null,
    issuedOn: '2025-01-15',
    expiresOn: '2026-12-01',
    status: 'EXPIRED',
    hasFile: false,
    sourceUrl: null,
  },
  {
    id: 'c1',
    supplierName: 'BIDFOOD',
    title: 'MPI FOOD IMPORTER REGISTRATION',
    kind: 'FOOD_REGISTRATION',
    reference: 'FIMP000345',
    issuedOn: null,
    expiresOn: '2027-08-02',
    status: 'VALID',
    hasFile: true,
    sourceUrl: 'https://mpi.example',
  },
]

const ALERTS = {
  openWarning: 1,
  openCritical: 0,
  resolved: 2,
  openItems: [],
}

function fullModel(overrides: { includeSuppliers?: boolean; type?: string } = {}) {
  return buildFoodSafetyReportModel({
    venueName: 'AKARANA EATERY',
    timezone: 'Pacific/Auckland',
    from: '2026-12-01',
    to: '2026-12-15',
    generatedAt: '2026-12-15T09:00:00.000Z',
    scope: 'full',
    records: RECORDS,
    methods: METHODS,
    suppliers: SUPPLIERS,
    certificates: CERTIFICATES,
    includeSuppliers: overrides.includeSuppliers ?? true,
    alerts: ALERTS,
  })
}

describe('report export helpers', () => {
  it('builds filenames and validates formats', () => {
    expect(reportExportFilename('full', '2026-12-01', '2026-12-15', 'csv')).toBe(
      'food-safety-report-2026-12-01-to-2026-12-15.csv',
    )
    expect(reportExportFilename('methods', '2026-12-01', '2026-12-15', 'json')).toBe(
      'food-safety-report-methods-2026-12-01-to-2026-12-15.json',
    )
    expect(
      reportExportFilename('category', '2026-12-01', '2026-12-15', 'csv', { category: 'COOKING_COOLING' }),
    ).toBe('food-safety-report-category-cooking-cooling-2026-12-01-to-2026-12-15.csv')
    expect(isReportExportFormat('csv')).toBe(true)
    expect(isReportExportFormat('json')).toBe(true)
    expect(isReportExportFormat('xml')).toBe(false)
    expect(isReportExportFormat(null)).toBe(false)
  })

  it('guards CSV formula prefixes on strings only', () => {
    expect(guardCsvFormula('=SUM(A1)')).toBe("'=SUM(A1)")
    expect(guardCsvFormula('+1')).toBe("'+1")
    expect(guardCsvFormula('-18°C')).toBe("'-18°C")
    expect(guardCsvFormula('@cmd')).toBe("'@cmd")
    expect(guardCsvFormula('\tTAB')).toBe("'\tTAB")
    expect(guardCsvFormula('FRIDGE 1 · 3°C')).toBe('FRIDGE 1 · 3°C')
    expect(guardCsvFormula('')).toBe('')
  })
})

describe('formatFoodSafetyReportCsv — record scopes', () => {
  it('writes one row per record in a flat table for the full scope', () => {
    const model = fullModel()
    const rows = parseCsvRows(formatFoodSafetyReportCsv(model))
    expect(rows[0]).toEqual([
      'Date',
      'Time',
      'Type',
      'Type label',
      'Category',
      'Title',
      'Summary',
      'Result',
      'Recorded by',
      'Method',
      'Proof run',
      'Needs attention',
      'Notes',
      'Details',
    ])
    // r3 is out of range; r1 and r2 are in order (date ascending).
    expect(rows).toHaveLength(3)
    const fridge = rows[1]
    expect(fridge.slice(0, 12)).toEqual([
      '2026-12-01',
      '08:00',
      'FRIDGE_TEMP',
      'FRIDGE / CHILLER TEMPERATURE CHECK',
      'TEMPERATURES',
      'FRIDGE / CHILLER TEMPERATURE CHECK',
      'FRIDGE 1 · 3.2°C',
      'PASS',
      'JANE',
      '',
      'NO',
      'NO',
    ])
    expect(fridge[12]).toBe('')
    expect(fridge[13]).toContain('FRIDGE / FREEZER: FRIDGE 1')
    expect(fridge[13]).toContain('TEMPERATURE: 3.2°C')

    const cook = rows[2]
    expect(cook[2]).toBe('COOK_CHECK')
    expect(cook[4]).toBe('COOKING & COOLING')
    expect(cook[7]).toBe('FAIL')
    expect(cook[9]).toBe('ROAST CHICKEN')
    expect(cook[10]).toBe('YES')
    expect(cook[11]).toBe('YES')
    expect(cook[12]).toBe('RECHECKED')
  })

  it('filters to the category and type scopes and emits a header-only table when empty', () => {
    const category = buildFoodSafetyReportModel({
      venueName: 'V',
      from: '2026-11-01',
      to: '2026-12-31',
      scope: 'category',
      category: 'COOKING_COOLING',
      records: RECORDS,
      includeSuppliers: false,
    })
    const catRows = parseCsvRows(formatFoodSafetyReportCsv(category))
    expect(catRows).toHaveLength(2)
    expect(catRows[1][2]).toBe('COOK_CHECK')

    const type = buildFoodSafetyReportModel({
      venueName: 'V',
      from: '2026-11-01',
      to: '2026-12-31',
      scope: 'type',
      type: 'TRAINING',
      records: RECORDS,
      includeSuppliers: false,
    })
    const typeRows = parseCsvRows(formatFoodSafetyReportCsv(type))
    expect(typeRows).toHaveLength(2)
    expect(typeRows[1][2]).toBe('TRAINING')
    expect(typeRows[1][4]).toBe('HEALTH & TRAINING')

    const empty = buildFoodSafetyReportModel({
      venueName: 'V',
      from: '2026-12-01',
      to: '2026-12-15',
      scope: 'full',
      records: [],
      includeSuppliers: false,
    })
    const emptyRows = parseCsvRows(formatFoodSafetyReportCsv(empty))
    expect(emptyRows).toHaveLength(1)
    expect(emptyRows[0][0]).toBe('Date')
  })

  it('quotes commas/quotes/newlines, keeps UTF-8 characters and guards formula cells', () => {
    const model = buildFoodSafetyReportModel({
      venueName: 'V',
      from: '2026-12-01',
      to: '2026-12-15',
      scope: 'full',
      records: [
        record({
          id: 'q1',
          type: 'FRIDGE_TEMP',
          recordDate: '2026-12-10',
          summary: 'FRIDGE 1 · 3°C, "COLD"\nLINE 2',
          notes: '=HYPERLINK("http://evil","click")',
          data: { fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: 3 },
        }),
      ],
      includeSuppliers: false,
    })
    const csv = formatFoodSafetyReportCsv(model)
    expect(csv).toContain('°')
    expect(csv).toContain('·')
    const rows = parseCsvRows(csv)
    const row = rows[1]
    expect(row[6]).toBe('FRIDGE 1 · 3°C, "COLD"\nLINE 2')
    expect(row[12]).toMatch(/^'=HYPERLINK/)
    // Negative temperature details are guarded too.
    expect(guardCsvFormula('-18°C')).toBe("'-18°C")
  })

  it('truncates per section at REPORT_MAX_ROWS_PER_SECTION in CSV and keeps truncatedCount in JSON', () => {
    const total = REPORT_MAX_ROWS_PER_SECTION + 3
    const many = Array.from({ length: total }, (_, i) =>
      record({
        id: `t${String(i).padStart(4, '0')}`,
        type: 'FRIDGE_TEMP',
        recordDate: '2026-12-10',
        recordTime: '08:00',
        data: { fridgeName: `FRIDGE ${i}`, storageKind: 'CHILLED', temperatureC: 3 },
      }),
    )
    const model = buildFoodSafetyReportModel({
      venueName: 'V',
      from: '2026-12-01',
      to: '2026-12-15',
      scope: 'category',
      category: 'TEMPERATURES',
      records: many,
      includeSuppliers: false,
    })
    expect(model.sections[0].truncatedCount).toBe(3)
    const rows = parseCsvRows(formatFoodSafetyReportCsv(model))
    expect(rows).toHaveLength(REPORT_MAX_ROWS_PER_SECTION + 1)
    expect(rows[1][0]).toBe('2026-12-10')
    expect(rows[1][6]).toBe('FRIDGE 0 · 3°C')

    const json = JSON.parse(formatFoodSafetyReportJson(model))
    expect(json.sections[0].truncatedCount).toBe(3)
    expect(json.sections[0].rows).toHaveLength(REPORT_MAX_ROWS_PER_SECTION)
  })
})

describe('formatFoodSafetyReportCsv — methods scope', () => {
  it('writes one row per method sorted by name', () => {
    const model = buildFoodSafetyReportModel({
      venueName: 'V',
      from: '2026-12-01',
      to: '2026-12-15',
      scope: 'methods',
      records: RECORDS,
      methods: METHODS,
      includeSuppliers: false,
    })
    const rows = parseCsvRows(formatFoodSafetyReportCsv(model))
    expect(rows[0]).toEqual([
      'Name',
      'Type',
      'Dish',
      'Status',
      'Label',
      'Last check',
      'Next check due',
      'Needs attention',
    ])
    expect(rows).toHaveLength(3)
    // Sorted by name: DUCK before ROAST CHICKEN.
    expect(rows[1]).toEqual([
      'DUCK',
      'ROAST DUCK',
      'NO DISH LINKED',
      'UNPROVEN',
      '1/3',
      '2026-12-02',
      '',
      'YES',
    ])
    expect(rows[2]).toEqual([
      'ROAST CHICKEN',
      'COOKING POULTRY, MINCED MEAT & LIVER',
      'ROAST CHICKEN',
      'PROVEN',
      'PROVEN',
      '2026-12-02',
      '2026-12-08',
      'NO',
    ])

    const empty = buildFoodSafetyReportModel({
      venueName: 'V',
      from: '2026-12-01',
      to: '2026-12-15',
      scope: 'methods',
      records: [],
      methods: [],
      includeSuppliers: false,
    })
    expect(parseCsvRows(formatFoodSafetyReportCsv(empty))).toHaveLength(1)
  })
})

describe('formatFoodSafetyReportCsv — suppliers scope', () => {
  it('writes one row per certificate with supplier contact columns and ISO dates', () => {
    const model = buildFoodSafetyReportModel({
      venueName: 'V',
      from: '2026-12-01',
      to: '2026-12-15',
      scope: 'suppliers',
      records: [],
      suppliers: SUPPLIERS,
      certificates: CERTIFICATES,
      includeSuppliers: true,
    })
    const rows = parseCsvRows(formatFoodSafetyReportCsv(model))
    expect(rows[0]).toEqual([
      'Supplier',
      'Contact',
      'Email',
      'Phone',
      'Title',
      'Type',
      'Reference',
      'Issued on (YYYY-MM-DD)',
      'Expires on (YYYY-MM-DD)',
      'Status',
      'File stored',
      'Source URL',
    ])
    expect(rows).toHaveLength(3)
    // Sorted by expiry ascending: expired FCP first, then the valid registration.
    expect(rows[1]).toEqual([
      'BIDFOOD',
      'JANE',
      'orders@bidfood.co.nz',
      '0800 1',
      'OLD FCP CERTIFICATE',
      'FOOD CONTROL PLAN',
      '',
      '2025-01-15',
      '2026-12-01',
      'EXPIRED',
      'NO',
      '',
    ])
    expect(rows[2]).toEqual([
      'BIDFOOD',
      'JANE',
      'orders@bidfood.co.nz',
      '0800 1',
      'MPI FOOD IMPORTER REGISTRATION',
      'FOOD REGISTRATION',
      'FIMP000345',
      '',
      '2027-08-02',
      'VALID',
      'YES',
      'https://mpi.example',
    ])
  })

  it('omits supplier data when includeSuppliers is false and falls back to the omitted text section', () => {
    const model = buildFoodSafetyReportModel({
      venueName: 'V',
      from: '2026-12-01',
      to: '2026-12-15',
      scope: 'suppliers',
      records: [],
      suppliers: SUPPLIERS,
      certificates: CERTIFICATES,
      includeSuppliers: false,
    })
    const csv = formatFoodSafetyReportCsv(model)
    expect(csv).not.toContain('BIDFOOD')
    expect(csv).not.toContain('FIMP000345')
    expect(parseCsvRows(csv)).toEqual([
      ['SUPPLIER INFORMATION IS NOT AVAILABLE FOR THIS REPORT - INVENTORY VIEW ACCESS IS REQUIRED'],
    ])
  })

  it('omits supplier and certificate sections from the full JSON/CSV when includeSuppliers is false', () => {
    const model = fullModel({ includeSuppliers: false })
    expect(model.sections.some((s) => s.key === 'suppliers' || s.key === 'certificates')).toBe(false)
    const json = formatFoodSafetyReportJson(model)
    expect(json).not.toContain('BIDFOOD')
    expect(json).not.toContain('FIMP000345')
    const csv = formatFoodSafetyReportCsv(model)
    expect(csv).not.toContain('BIDFOOD')
  })
})

describe('formatFoodSafetyReportJson', () => {
  it('pretty-prints the full report model with timezone and raw ISO certificate dates', () => {
    const model = fullModel()
    const text = formatFoodSafetyReportJson(model)
    expect(text.charCodeAt(0)).not.toBe(0xfeff)
    expect(text).toContain('\n  "venueName": "AKARANA EATERY"')
    const parsed = JSON.parse(text)
    expect(parsed).toEqual(model)
    expect(parsed.timezone).toBe('Pacific/Auckland')
    expect(Object.keys(parsed)).toEqual([
      'venueName',
      'timezone',
      'title',
      'scope',
      'from',
      'to',
      'generatedAt',
      'includeSuppliers',
      'recordCount',
      'sections',
    ])
    const certs = parsed.sections.find((s: { key: string }) => s.key === 'certificates')
    expect(certs.certificates[1]).toMatchObject({
      supplierName: 'BIDFOOD',
      issuedOn: null,
      expiresOn: '2027-08-02',
      issued: '—',
      expires: '02-08-2027',
    })
    expect(parsed.sections.find((s: { key: string }) => s.key === 'alerts').alerts).toEqual(ALERTS)
  })
})
