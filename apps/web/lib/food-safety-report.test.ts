import { describe, expect, it } from 'vitest'
import {
  REPORT_MAX_RANGE_DAYS,
  buildFoodSafetyReportModel,
  parseReportRange,
  reportFileBaseName,
  reportTitle,
  todayKeyForTimezone,
  type ReportCertificateInput,
  type ReportMethodInput,
  type ReportRecordInput,
  type ReportSupplierInput,
} from './food-safety-report'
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

function record(overrides: Partial<ReportRecordInput> & Pick<ReportRecordInput, 'id' | 'type' | 'recordDate'>): ReportRecordInput {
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
  record({ id: 'r1', type: 'FRIDGE_TEMP', recordDate: '2026-12-01', data: { fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: 3.2 } }),
  record({ id: 'r2', type: 'COOK_CHECK', recordDate: '2026-12-02', result: 'FAIL', data: { food: 'CHICKEN', tempC: 60 }, notes: 'RECHECKED' }),
  record({ id: 'r3', type: 'TRAINING', recordDate: '2026-11-01', data: { staffName: 'ALICE', topic: 'HYGIENE' } }),
]

const METHODS: ReportMethodInput[] = [
  { id: 'm1', name: 'ROAST CHICKEN', methodType: 'COOK_POULTRY_MINCE_LIVER', menuItemName: 'ROAST CHICKEN', proof: proof() },
]

const SUPPLIERS: ReportSupplierInput[] = [
  { id: 's1', name: 'BIDFOOD', contact: 'JANE', email: 'orders@bidfood.co.nz', phone: '0800 1', certificateCount: 1 },
]

const CERTIFICATES: ReportCertificateInput[] = [
  {
    id: 'c1',
    supplierName: 'BIDFOOD',
    title: 'MPI FOOD IMPORTER REGISTRATION',
    kind: 'FOOD_REGISTRATION',
    reference: 'FIMP000345',
    issuedOn: null,
    expiresOn: '2027-08-02',
    status: 'VALID',
    hasFile: false,
    sourceUrl: 'https://mpi.example',
  },
]

const ALERTS = {
  openWarning: 2,
  openCritical: 1,
  resolved: 4,
  openItems: [{ message: 'FRIDGE 1 - 8°C', severity: 'WARNING', kind: 'RECORD_FAIL', status: 'OPEN', createdAt: '2026-12-02T00:00:00.000Z' }],
}

describe('parseReportRange', () => {
  it('defaults to the last 90 days ending at the venue-local today', () => {
    const res = parseReportRange({ today: '2026-12-15' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.to).toBe('2026-12-15')
    const diff = Math.round((Date.parse(`${res.to}T00:00:00Z`) - Date.parse(`${res.from}T00:00:00Z`)) / 86_400_000)
    expect(diff).toBe(89)
  })

  it('validates dates, ordering and the 366-day cap', () => {
    expect(parseReportRange({ today: '2026-12-15', from: 'bogus' }).ok).toBe(false)
    expect(parseReportRange({ today: '2026-12-15', to: '2026-02-31' }).ok).toBe(false)
    expect(parseReportRange({ today: '2026-12-15', from: '2026-12-20', to: '2026-12-10' }).ok).toBe(false)
    const fromTooEarly = new Date(Date.parse('2026-12-15T00:00:00Z') - (REPORT_MAX_RANGE_DAYS + 1) * 86_400_000).toISOString().slice(0, 10)
    expect(parseReportRange({ today: '2026-12-15', from: fromTooEarly, to: '2026-12-15' }).ok).toBe(false)
    const fromAtCap = new Date(Date.parse('2026-12-15T00:00:00Z') - REPORT_MAX_RANGE_DAYS * 86_400_000).toISOString().slice(0, 10)
    expect(parseReportRange({ today: '2026-12-15', from: fromAtCap, to: '2026-12-15' }).ok).toBe(true)
  })

  it('computes the venue-local today key', () => {
    expect(todayKeyForTimezone('Pacific/Auckland', new Date('2026-12-15T11:30:00.000Z'))).toBe('2026-12-16')
    expect(todayKeyForTimezone('Pacific/Auckland', new Date('2026-12-15T10:30:00.000Z'))).toBe('2026-12-15')
  })
})

describe('buildFoodSafetyReportModel', () => {
  it('builds a full report with every category, methods, suppliers, certificates and alerts', () => {
    const model = buildFoodSafetyReportModel({
      venueName: 'AKARANA EATERY',
      from: '2026-12-01',
      to: '2026-12-15',
      generatedAt: '2026-12-15T00:00:00.000Z',
      scope: 'full',
      records: RECORDS,
      methods: METHODS,
      suppliers: SUPPLIERS,
      certificates: CERTIFICATES,
      includeSuppliers: true,
      alerts: ALERTS,
    })
    expect(model.title).toBe('FOOD SAFETY INSPECTION REPORT')
    expect(model.timezone).toBe('Pacific/Auckland')
    expect(model.recordCount).toBe(2) // r3 is out of range
    const keys = model.sections.map((s) => s.key)
    expect(keys).toContain('category_TEMPERATURES')
    expect(keys).toContain('category_COOKING_COOLING')
    expect(keys).toContain('category_SPECIALIST')
    expect(keys).toContain('methods')
    expect(keys).toContain('suppliers')
    expect(keys).toContain('certificates')
    expect(keys).toContain('alerts')

    const temps = model.sections.find((s) => s.key === 'category_TEMPERATURES')!
    expect(temps.rows).toHaveLength(1)
    expect(temps.rows![0].result).toBe('PASS')
    expect(temps.rows![0].details.map((d) => d.label)).toContain('FRIDGE / FREEZER')

    const cooking = model.sections.find((s) => s.key === 'category_COOKING_COOLING')!
    expect(cooking.rows).toHaveLength(1)
    expect(cooking.rows![0].failed).toBe(true)
    expect(cooking.rows![0].needsAttention).toBe(true)
    expect(cooking.rows![0].notes).toBe('RECHECKED')

    const methods = model.sections.find((s) => s.key === 'methods')!
    expect(methods.methods).toHaveLength(1)
    expect(methods.methods![0]).toMatchObject({ name: 'ROAST CHICKEN', dish: 'ROAST CHICKEN', label: 'PROVEN' })

    const certs = model.sections.find((s) => s.key === 'certificates')!
    expect(certs.certificates).toHaveLength(1)
    expect(certs.certificates![0]).toMatchObject({
      supplierName: 'BIDFOOD',
      reference: 'FIMP000345',
      statusLabel: 'VALID',
      issuedOn: null,
      expiresOn: '2027-08-02',
    })
    expect(model.sections.find((s) => s.key === 'alerts')!.alerts).toEqual(ALERTS)
  })

  it('filters to one category or type', () => {
    const cat = buildFoodSafetyReportModel({
      venueName: 'V', from: '2026-11-01', to: '2026-12-31', scope: 'category', category: 'COOKING_COOLING',
      records: RECORDS, includeSuppliers: true, suppliers: SUPPLIERS, certificates: CERTIFICATES, alerts: ALERTS,
    })
    expect(cat.title).toBe('COOKING & COOLING REPORT')
    expect(cat.sections.map((s) => s.key)).toEqual(['category_COOKING_COOLING'])
    expect(cat.sections[0].rows!.map((r) => r.id)).toEqual(['r2'])

    const type = buildFoodSafetyReportModel({
      venueName: 'V', from: '2026-11-01', to: '2026-12-31', scope: 'type', type: 'TRAINING',
      records: RECORDS, includeSuppliers: true, suppliers: SUPPLIERS, certificates: CERTIFICATES, alerts: ALERTS,
    })
    expect(type.title).toBe('TRAINING RECORD REPORT')
    expect(type.sections.map((s) => s.key)).toEqual(['type_TRAINING'])
    expect(type.sections[0].rows!.map((r) => r.id)).toEqual(['r3'])
  })

  it('methods scope only contains the proven methods section', () => {
    const model = buildFoodSafetyReportModel({
      venueName: 'V', from: '2026-12-01', to: '2026-12-15', scope: 'methods',
      records: RECORDS, methods: METHODS, includeSuppliers: false,
    })
    expect(model.title).toBe('PROVEN METHODS REPORT')
    expect(model.sections.map((s) => s.key)).toEqual(['methods'])
  })

  it('omits supplier data when includeSuppliers is false (full + suppliers scope)', () => {
    const full = buildFoodSafetyReportModel({
      venueName: 'V', from: '2026-12-01', to: '2026-12-15', scope: 'full',
      records: RECORDS, includeSuppliers: false, suppliers: SUPPLIERS, certificates: CERTIFICATES,
    })
    expect(full.sections.some((s) => s.key === 'suppliers' || s.key === 'certificates')).toBe(false)

    const suppliersOnly = buildFoodSafetyReportModel({
      venueName: 'V', from: '2026-12-01', to: '2026-12-15', scope: 'suppliers',
      records: RECORDS, includeSuppliers: false, suppliers: SUPPLIERS, certificates: CERTIFICATES,
    })
    const section = suppliersOnly.sections[0]
    expect(section.kind).toBe('text')
    expect(section.lines?.[0]).toContain('NOT AVAILABLE')
    expect(JSON.stringify(suppliersOnly)).not.toContain('BIDFOOD')
  })

  it('includes supplier sections for the suppliers scope when permitted', () => {
    const model = buildFoodSafetyReportModel({
      venueName: 'V', from: '2026-12-01', to: '2026-12-15', scope: 'suppliers',
      records: RECORDS, includeSuppliers: true, suppliers: SUPPLIERS, certificates: CERTIFICATES,
    })
    expect(model.title).toBe('SUPPLIER CERTIFICATES REPORT')
    expect(model.sections.map((s) => s.key)).toEqual(['suppliers', 'certificates'])
    expect(model.sections[0].suppliers![0].certificateCount).toBe(1)
  })

  it('truncates long sections with a visible count', () => {
    const many = Array.from({ length: 5 }, (_, i) =>
      record({ id: `t${i}`, type: 'FRIDGE_TEMP', recordDate: `2026-12-0${i + 1}`, data: { fridgeName: 'F', storageKind: 'CHILLED', temperatureC: 3 } }),
    )
    const model = buildFoodSafetyReportModel({
      venueName: 'V', from: '2026-12-01', to: '2026-12-15', scope: 'category', category: 'TEMPERATURES',
      records: many, includeSuppliers: false, maxRowsPerSection: 2,
    })
    expect(model.sections[0].rows).toHaveLength(2)
    expect(model.sections[0].truncatedCount).toBe(3)
  })

  it('builds report titles and file names', () => {
    expect(reportTitle('full')).toBe('FOOD SAFETY INSPECTION REPORT')
    expect(reportTitle('type', null, 'REHEAT_CHECK')).toBe('REHEATING CHECK REPORT')
    expect(reportFileBaseName('full', '2026-12-01', '2026-12-15')).toBe('food-safety-report-2026-12-01-to-2026-12-15')
    expect(reportFileBaseName('category', '2026-12-01', '2026-12-15', { category: 'COOKING_COOLING' })).toBe(
      'food-safety-report-category-cooking-cooling-2026-12-01-to-2026-12-15',
    )
  })
})
