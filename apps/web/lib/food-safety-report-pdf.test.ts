import { describe, expect, it } from 'vitest'
import { buildFoodSafetyReportModel } from './food-safety-report'
import { foodSafetyReportPdfToBuffer, generateFoodSafetyReportPdf } from './food-safety-report-pdf'

function baseModel(overrides: { recordCount?: number; includeFail?: boolean } = {}) {
  const count = overrides.recordCount ?? 2
  const records = Array.from({ length: count }, (_, i) => ({
    id: `r${i}`,
    type: 'FRIDGE_TEMP' as const,
    recordDate: '2026-12-10',
    recordTime: '08:00',
    title: 'FRIDGE / CHILLER TEMPERATURE CHECK',
    summary: `FRIDGE ${i} · 3°C`,
    result: overrides.includeFail && i === 1 ? 'FAIL' : 'PASS',
    recordedByName: 'JANE SMITH',
    notes: i === 0 ? 'MORNING CHECK' : null,
    data: { fridgeName: `FRIDGE ${i}`, storageKind: 'CHILLED', temperatureC: 3 },
    isProof: false,
  }))
  return buildFoodSafetyReportModel({
    venueName: 'AKARANA EATERY',
    from: '2026-12-01',
    to: '2026-12-15',
    generatedAt: '2026-12-15T09:00:00.000Z',
    scope: 'full',
    records,
    methods: [{
      id: 'm1',
      name: 'ROAST CHICKEN',
      methodType: 'COOK_POULTRY_MINCE_LIVER',
      menuItemName: 'ROAST CHICKEN',
      proof: {
        proven: true,
        progress: 3,
        streak: 3,
        status: 'DUE_WEEKLY',
        label: 'DUE WEEKLY',
        lastProofOn: '2026-12-01',
        lastCheckOn: '2026-12-02',
        lastBatchOn: null,
        lastBatchPassed: null,
        batchDueOn: '2026-12-08',
        attention: true,
        proofRuns: 3,
        batchChecks: 0,
      },
    }],
    suppliers: [{ id: 's1', name: 'BIDFOOD', contact: 'JANE', email: null, phone: '0800', certificateCount: 1 }],
    certificates: [{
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
    }],
    includeSuppliers: true,
    alerts: { openWarning: 1, openCritical: 0, resolved: 2, openItems: [] },
  })
}

describe('generateFoodSafetyReportPdf', () => {
  it('generates a valid PDF buffer', () => {
    const doc = generateFoodSafetyReportPdf(baseModel())
    const buffer = foodSafetyReportPdfToBuffer(doc)
    expect(buffer).toBeInstanceOf(ArrayBuffer)
    expect(buffer.byteLength).toBeGreaterThan(100)
  })

  it('fits a short category report on one page', () => {
    const model = buildFoodSafetyReportModel({
      venueName: 'AKARANA EATERY',
      from: '2026-12-01',
      to: '2026-12-15',
      scope: 'category',
      category: 'TEMPERATURES',
      records: [
        {
          id: 'r1',
          type: 'FRIDGE_TEMP',
          recordDate: '2026-12-10',
          recordTime: '08:00',
          title: 'FRIDGE CHECK',
          summary: 'FRIDGE 1 · 3°C',
          result: 'PASS',
          recordedByName: 'JANE',
          notes: null,
          data: { fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: 3 },
          isProof: false,
        },
      ],
      includeSuppliers: false,
    })
    const doc = generateFoodSafetyReportPdf(model)
    expect(doc.getNumberOfPages()).toBe(1)
  })

  it('adds pages for long reports', () => {
    const doc = generateFoodSafetyReportPdf(baseModel({ recordCount: 120, includeFail: true }))
    expect(doc.getNumberOfPages()).toBeGreaterThan(1)
  })

  it('renders a redacted supplier-scope report with no supplier data', () => {
    const model = buildFoodSafetyReportModel({
      venueName: 'TEST VENUE',
      from: '2026-12-01',
      to: '2026-12-15',
      scope: 'suppliers',
      records: [],
      includeSuppliers: false,
    })
    const doc = generateFoodSafetyReportPdf(model)
    expect(foodSafetyReportPdfToBuffer(doc).byteLength).toBeGreaterThan(100)
    expect(doc.getNumberOfPages()).toBe(1)
  })
})
