import { describe, expect, it } from 'vitest'
import {
  generateSupplierListPdf,
  supplierListFileName,
  supplierListPdfToBuffer,
  type SupplierListPdfRow,
} from './supplier-list-pdf'

const BASE_ROW: SupplierListPdfRow = {
  name: 'BIDFOOD',
  isActive: true,
  contact: 'JO',
  email: 'orders@bidfood.co.nz',
  phone: '0800 123',
  deliveryDays: [1, 4],
  orderingDays: [3],
  minimumDeliverySpend: 150,
  minimumOrderQty: 2,
  freightCharge: 20,
  freightFreeThreshold: 250,
  repName: 'JANE DOE',
  repRole: 'ACCOUNT MANAGER',
  repEmail: 'jane@bidfood.co.nz',
  repPhone: '021 555',
  leadTimeDays: 2,
  deliveryWindowFrom: '06:00',
  deliveryWindowTo: '12:00',
  deliveryMethod: 'COURIER',
  orderCutoffDay: 2,
  orderCutoffTime: '15:00',
  orderingMethods: ['EMAIL', 'PORTAL'],
  groups: [{ name: 'KITCHEN' }, { name: 'BAR' }],
}

function modelWith(suppliers: SupplierListPdfRow[]) {
  return {
    venueName: 'AKARANA EATERY',
    generatedAt: '2026-12-30T09:00:00.000Z',
    suppliers,
  }
}

function pdfStream(doc: ReturnType<typeof generateSupplierListPdf>): string {
  return JSON.stringify((doc as unknown as { internal: { pages: unknown } }).internal.pages)
}

describe('generateSupplierListPdf', () => {
  it('builds a valid A4 landscape PDF buffer and file name', () => {
    const doc = generateSupplierListPdf(modelWith([BASE_ROW]))
    const buffer = supplierListPdfToBuffer(doc)
    expect(buffer).toBeInstanceOf(ArrayBuffer)
    expect(buffer.byteLength).toBeGreaterThan(100)
    expect(doc.internal.pageSize.getWidth()).toBeGreaterThan(doc.internal.pageSize.getHeight())
    expect(doc.getNumberOfPages()).toBe(1)
    expect(supplierListFileName('2026-12-30')).toBe('supplier-list-2026-12-30.pdf')
  })

  it('includes terms, rep contact and an INACTIVE marker while omitting notes', () => {
    const doc = generateSupplierListPdf(
      modelWith([
        BASE_ROW,
        { ...BASE_ROW, name: 'OLD SUPPLIER', isActive: false, notes: 'DO NOT SHOW' } as SupplierListPdfRow,
      ]),
    )
    const stream = pdfStream(doc)
    expect(stream).toContain('SUPPLIER LIST')
    expect(stream).toContain('MASTER GROUP')
    expect(stream).toContain('LEAD TIME')
    expect(stream).toContain('WINDOW')
    expect(stream).toContain('KITCHEN')
    expect(stream).toContain('BAR')
    expect(stream).toContain('BIDFOOD')
    expect(stream).toContain('OLD SUPPLIER [INACTIVE]')
    expect(stream).toContain('2 DAYS')
    expect(stream).toContain('MON, THU')
    expect(stream).toContain('06:00-12:00')
    expect(stream).toContain('COURIER')
    expect(stream).toContain('WED')
    expect(stream).toContain('CUT-OFF TUE 15:00')
    expect(stream).toContain('VIA EMAIL, PORTAL')
    expect(stream).toContain('$150.00')
    expect(stream).toContain('FREIGHT $20.00')
    expect(stream).toContain('FREE OVER $250.00')
    expect(stream).toContain('JANE DOE - ACCOUNT MANAGER')
    expect(stream).toContain('jane@bidfood.co.nz')
    expect(stream).not.toContain('DO NOT SHOW')
  })

  it('adds pages for a long supplier directory', () => {
    const suppliers: SupplierListPdfRow[] = Array.from({ length: 80 }, (_, i) => ({
      ...BASE_ROW,
      name: `SUPPLIER ${i + 1} WITH A LONG NAME FOR WRAPPING`,
      contact: 'A CONTACT NAME',
      email: 'long@example.com',
      repName: 'A REPRESENTATIVE',
    }))
    const doc = generateSupplierListPdf(modelWith(suppliers))
    expect(doc.getNumberOfPages()).toBeGreaterThan(1)
    expect(supplierListPdfToBuffer(doc).byteLength).toBeGreaterThan(100)
  })

  it('handles an empty supplier list and unset terms', () => {
    const empty = generateSupplierListPdf(modelWith([]))
    expect(empty.getNumberOfPages()).toBe(1)
    expect(supplierListPdfToBuffer(empty).byteLength).toBeGreaterThan(100)
    expect(pdfStream(empty)).toContain('NO SUPPLIERS RECORDED')

    const bare = generateSupplierListPdf(
      modelWith([
        {
          name: 'BARE SUPPLIER',
          isActive: true,
          contact: null,
          email: null,
          phone: null,
          deliveryDays: [],
          orderingDays: [],
          minimumDeliverySpend: null,
          minimumOrderQty: null,
          freightCharge: null,
          freightFreeThreshold: null,
          repName: null,
          repRole: null,
          repEmail: null,
          repPhone: null,
        },
      ]),
    )
    expect(bare.getNumberOfPages()).toBe(1)
    const bareStream = pdfStream(bare)
    expect(bareStream).toContain('MASTER GROUP')
    expect(bareStream).toContain('LEAD TIME')
    expect(bareStream).toContain('WINDOW')
    expect(bareStream).not.toContain('SAME DAY')
    expect(bareStream).not.toContain('CUT-OFF')
  })
})
