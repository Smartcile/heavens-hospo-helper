import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  buildInvoiceLearnPrompt,
  parseInvoiceText,
  validateTemplateConfig,
  type InvoiceTemplateConfig,
} from './invoice-import'

const sample = [
  'ACME FOODS LTD',
  'INVOICE NO: INV-1001',
  'INVOICE DATE: 15/08/2026',
  'DUE DATE: 14/09/2026',
  'SUBTOTAL: $100.00',
  'GST: $15.00',
  'AMOUNT DUE: $115.00',
  'DESCRIPTION  SKU  QTY  UNIT PRICE  LINE TOTAL',
  'FLOUR - 00  F001  10  2.50  25.00',
  'SUGAR  S002  5  3.00  15.00',
  'SPICE  P003  2  12,50  25.00',
  'TRAILER  X  1  n/a  0.00',
  'SHORT  X',
  'PAGE 1',
].join('\n')

const config: InvoiceTemplateConfig = {
  header: {
    invoiceNumber: ['INVOICE NO'],
    invoiceDate: ['INVOICE DATE'],
    dueDate: ['DUE DATE'],
    subtotal: ['SUBTOTAL'],
    gst: ['GST:'],
    total: ['AMOUNT DUE'],
  },
  lineRegion: { start: 'DESCRIPTION', end: 'PAGE' },
  columns: { description: 0, sku: 1, qty: 2, unitPrice: 3, lineTotal: 4 },
  dateFormat: 'DMY',
  ignorePatterns: ['PAGE'],
}

const bidfoodText = readFileSync(
  new URL('./__fixtures__/bidfood-111886303.txt', import.meta.url),
  'utf8',
)

const bidfoodLinePattern =
  '^(?<sku>\\d+)\\s+(?<description>.+?)\\s+(?<qty>\\d+(?:\\.\\d+)?)\\.?\\s+(?<unit>[A-Z]{2,4})\\s+\\.?\\s*(?<unitPrice>\\d+\\.\\d{2})\\s+(?<lineTotal>\\d+\\.\\d{2})(?:\\s+.*)?$'

const bidfoodConfig: InvoiceTemplateConfig = {
  header: {
    invoiceNumber: ['TAX INVOICE'],
    invoiceDate: ['DATE'],
    subtotal: ['SUB TOTAL'],
    gst: ['GST'],
    total: ['TOTAL'],
  },
  lineRegion: { start: 'CODE DESCRIPTION', end: 'SUB TOTAL' },
  columns: { description: 0, qty: 1, unitPrice: 2, lineTotal: 3 },
  linePattern: bidfoodLinePattern,
  dateFormat: 'DMY',
}

describe('validateTemplateConfig', () => {
  it('accepts a complete config', () => {
    expect(validateTemplateConfig(config)).toEqual([])
  })

  it('reports missing / invalid columns', () => {
    const errors = validateTemplateConfig({
      header: {},
      columns: { description: -1, qty: 1.5, unitPrice: 2, lineTotal: 3 },
    })
    expect(errors).toContain('columns.description must be a non-negative integer')
    expect(errors).toContain('columns.qty must be a non-negative integer')
  })

  it('reports an invalid date format', () => {
    const errors = validateTemplateConfig({
      header: {},
      columns: { description: 0, qty: 1, unitPrice: 2, lineTotal: 3 },
      dateFormat: 'YMD' as never,
    })
    expect(errors).toContain('dateFormat must be one of DMY, MDY, ISO')
  })

  it('accepts a linePattern template (columns optional when linePattern is set)', () => {
    expect(validateTemplateConfig(bidfoodConfig)).toEqual([])
    expect(
      validateTemplateConfig({
        header: { invoiceNumber: ['TAX INVOICE'] },
        linePattern: bidfoodLinePattern,
      } as never),
    ).toEqual([])
  })

  it('rejects a linePattern that is missing groups, invalid or too long', () => {
    const missing = validateTemplateConfig({
      header: {},
      linePattern: '^(?<description>.+)$',
    } as never)
    expect(missing.join(' ')).toContain('linePattern must define named groups: qty, unitPrice, lineTotal')

    const invalid = validateTemplateConfig({
      header: {},
      linePattern: '^[',
    } as never)
    expect(invalid).toContain('linePattern must be a valid regular expression')

    const overlong = validateTemplateConfig({
      header: {},
      linePattern: `${bidfoodLinePattern}${' '.repeat(500)}`,
    } as never)
    expect(overlong.join(' ')).toContain('linePattern must be 500 characters or fewer')
  })
})

describe('parseInvoiceText', () => {
  it('parses the header anchors', () => {
    const result = parseInvoiceText(sample, config)
    expect(result.header).toEqual({
      invoiceNumber: 'INV-1001',
      invoiceDate: '2026-08-15',
      dueDate: '2026-09-14',
      subtotal: 100,
      gst: 15,
      total: 115,
    })
  })

  it('parses the line region and columns', () => {
    const result = parseInvoiceText(sample, config)
    expect(result.lines).toEqual([
      { description: 'FLOUR - 00', supplierSku: 'F001', qty: 10, unitPrice: 2.5, lineTotal: 25 },
      { description: 'SUGAR', supplierSku: 'S002', qty: 5, unitPrice: 3, lineTotal: 15 },
      { description: 'SPICE', supplierSku: 'P003', qty: 2, unitPrice: 12.5, lineTotal: 25 },
    ])
  })

  it('records skipped rows in issues', () => {
    const result = parseInvoiceText(sample, config)
    expect(result.issues).toHaveLength(2)
    expect(result.issues[0]).toContain('could not parse numbers')
    expect(result.issues[1]).toContain('not enough columns')
  })

  it('honours an MDY date format', () => {
    const result = parseInvoiceText('INVOICE DATE: 08/15/2026', {
      header: { invoiceDate: ['INVOICE DATE'] },
      columns: { description: 0, qty: 1, unitPrice: 2, lineTotal: 3 },
      dateFormat: 'MDY',
    })
    expect(result.header.invoiceDate).toBe('2026-08-15')
  })

  it('starts at the beginning when no start anchor is found', () => {
    const result = parseInvoiceText('FLOUR  1  2.00  2.00', {
      header: {},
      columns: { description: 0, qty: 1, unitPrice: 2, lineTotal: 3 },
    })
    expect(result.lines).toHaveLength(1)
  })

  it('parses the Bidfood sample with linePattern: 8 lines and exact header values', () => {
    const result = parseInvoiceText(bidfoodText, bidfoodConfig)

    expect(result.issues).toEqual([])
    expect(result.header).toEqual({
      invoiceNumber: '111886303',
      invoiceDate: '2026-12-04',
      subtotal: 1712.54,
      gst: 256.88,
      total: 1969.42,
    })
    expect(result.lines).toEqual([
      {
        description: 'BEER HEINEKEN BOT HEINEKEN 24X330ML',
        supplierSku: '29208',
        qty: 4,
        unit: 'CTN',
        unitPrice: 45.06,
        lineTotal: 180.24,
      },
      {
        description: 'BEER PERONI NSTRO AZURO 0% BOT PERONI 12X330ML',
        supplierSku: '104673',
        qty: 8,
        unit: 'CTN',
        unitPrice: 22.71,
        lineTotal: 181.68,
      },
      {
        description: 'CIDER SOMERSBY APPLE BOT SOMERSBY 12X330ML',
        supplierSku: '104369',
        qty: 4,
        unit: 'CTN',
        unitPrice: 25.06,
        lineTotal: 100.24,
      },
      {
        description: 'BEER STEINLAGER LIGHT 2.5% BOT STEINLAGER 12X330ML',
        supplierSku: '106061',
        qty: 3,
        unit: 'CTN',
        unitPrice: 21.47,
        lineTotal: 64.41,
      },
      {
        description: 'LIQUEUR TRIPLE SEC SATURDAYS 6X750ML',
        supplierSku: '107642',
        qty: 1,
        unit: 'CTN',
        unitPrice: 96,
        lineTotal: 96,
      },
      {
        description: 'LIQUEUR APEROL APEROL 6X700ML',
        supplierSku: '104567',
        qty: 1,
        unit: 'CTN',
        unitPrice: 137.88,
        lineTotal: 137.88,
      },
      {
        description: 'RUM BACARDI SUPERIOR BACARDI 6X1L',
        supplierSku: '104640',
        qty: 1,
        unit: 'BOT',
        unitPrice: 52.09,
        lineTotal: 52.09,
      },
      {
        description: 'PROSECCO PARADISE BLACK LABEL PARADISE 6X750ML',
        supplierSku: '113251',
        qty: 15,
        unit: 'CTN',
        unitPrice: 60,
        lineTotal: 900,
      },
    ])
  })

  it('keeps anchor pitfalls out of the Bidfood header and ignores the repeated block', () => {
    const result = parseInvoiceText(bidfoodText, bidfoodConfig)
    expect(result.header.invoiceNumber).not.toContain('*0*')
    expect(result.header.gst).toBe(256.88)
    expect(result.header.total).toBe(1969.42)
    expect(result.header.subtotal).toBe(1712.54)
    // The repeated `CODE DESCRIPTION QTY` block after LINE VALUE stays out of the description.
    expect(result.lines[0].description).not.toContain('HEIN BOT')
  })

  it('still parses a legacy mid-line anchor when no strict line-start value exists', () => {
    const result = parseInvoiceText('TOTAL (INCL GST) $115.00', {
      header: { total: ['TOTAL'] },
      columns: { description: 0, qty: 1, unitPrice: 2, lineTotal: 3 },
    })
    expect(result.header.total).toBe(115)
  })

  it('skips non-numeric noise silently but reports numeric rows that miss linePattern', () => {
    const result = parseInvoiceText(
      ['CODE DESCRIPTION', 'OUTER INNER', '999 BROKEN ROW', 'COMMENTS:', 'SUB TOTAL 10.00'].join('\n'),
      bidfoodConfig,
    )
    expect(result.issues).toEqual(['line 2: did not match linePattern'])
  })

  it('falls back to column mode with an issue when a saved linePattern is invalid', () => {
    const result = parseInvoiceText('FLOUR  1  2.00  2.00', {
      header: {},
      columns: { description: 0, qty: 1, unitPrice: 2, lineTotal: 3 },
      linePattern: '^[',
    })
    expect(result.lines).toHaveLength(1)
    expect(result.issues).toContain('linePattern is invalid — falling back to columns')
  })
})

describe('buildInvoiceLearnPrompt', () => {
  it('includes the supplier, the sample text and the JSON-only instruction', () => {
    const prompt = buildInvoiceLearnPrompt('ACME FOODS', 'INVOICE NO: 1')
    expect(prompt).toContain('ACME FOODS')
    expect(prompt).toContain('INVOICE NO: 1')
    expect(prompt).toContain('ONLY')
    expect(prompt).toContain('"columns"')
  })

  it('documents linePattern and the anchor rules', () => {
    const prompt = buildInvoiceLearnPrompt('BIDFOOD', 'TAX INVOICE: 1')
    expect(prompt).toContain('`linePattern`')
    expect(prompt).toContain('named groups')
    expect(prompt).toContain('GST no.')
    expect(prompt).toContain('SUB TOTAL')
  })
})
