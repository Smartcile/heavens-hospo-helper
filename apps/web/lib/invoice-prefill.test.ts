import { describe, expect, it } from 'vitest'
import {
  formatCostPrice,
  gtinFromSupplierSku,
  packHintFromDescription,
  prefillInvoiceProduct,
  suggestCategoryName,
  suggestStorageType,
  suggestUnit,
} from './invoice-prefill'

describe('prefillInvoiceProduct (#717)', () => {
  it('prefills a Bidfood multipack line: name, unit, pack hint, cost and no barcode', () => {
    const prefill = prefillInvoiceProduct({
      description: 'BEER HEINEKEN BOT HEINEKEN 24X330ML',
      supplierSku: '29208',
      unit: 'CTN',
      unitPrice: 45.06,
    })
    expect(prefill.name).toBe('BEER HEINEKEN BOT HEINEKEN 24X330ML')
    expect(prefill.brand).toBe('')
    expect(prefill.categoryHint).toBe('BEER')
    expect(prefill.unit).toBe('EA')
    expect(prefill.storageType).toBe('AMBIENT')
    expect(prefill.costPrice).toBe('45.06')
    expect(prefill.barcode).toBe('')
    expect(prefill.packHint).toBe('24 × 330 ML')
    expect(prefill.searchQuery).toBe('BEER HEINEKEN BOT HEINEKEN')
  })

  it('folds a brand into the name with composeProductName when one is supplied', () => {
    const prefill = prefillInvoiceProduct({
      description: 'prosecco paradise black label 6x750ml',
      brand: ' paradise ',
      unitPrice: 120,
    })
    expect(prefill.name).toBe('PROSECCO PARADISE BLACK LABEL 6X750ML')
    expect(prefill.brand).toBe('PARADISE')
    expect(prefill.categoryHint).toBe('WINE')
    expect(prefill.packHint).toBe('6 × 750 ML')
    expect(prefill.searchQuery).toBe('PROSECCO PARADISE BLACK LABEL PARADISE')
  })

  it('maps single-size packs to measure units and multi-packs to EA', () => {
    expect(suggestUnit('FLOUR 500G')).toBe('GRAM')
    expect(suggestUnit('SUGAR 1KG')).toBe('KILOGRAM')
    expect(suggestUnit('WATER 1L')).toBe('LITRE')
    expect(suggestUnit('COLA 330ML')).toBe('ML')
    expect(suggestUnit('BEER HEINEKEN 24X330ML')).toBe('EA')
    expect(suggestUnit('WIDGET')).toBe('EA')
    expect(suggestUnit('FLOUR 2X500G')).toBe('EA')
  })

  it('formats pack hints', () => {
    expect(packHintFromDescription('BEER HEINEKEN 24X330ML')).toBe('24 × 330 ML')
    expect(packHintFromDescription('RUM BACARDI 6X1L')).toBe('6 × 1 L')
    expect(packHintFromDescription('FLOUR 500G')).toBe('500 G')
    expect(packHintFromDescription('SUGAR 1KG')).toBe('1 KG')
    expect(packHintFromDescription('WIDGET')).toBeNull()
  })

  it('suggests category and storage type from words in the description', () => {
    expect(suggestCategoryName('BEER HEINEKEN 24X330ML')).toBe('BEER')
    expect(suggestCategoryName('PROSECCO PARADISE BLACK LABEL')).toBe('WINE')
    expect(suggestCategoryName('APEROL 6X700ML')).toBe('LIQUOR')
    expect(suggestCategoryName('CHICKEN BREAST')).toBe('PROTEIN')
    expect(suggestCategoryName('TOMATO')).toBe('PRODUCE')
    expect(suggestCategoryName('FLOUR 25KG')).toBe('DRY GOODS')
    expect(suggestCategoryName('FROZEN PEAS')).toBe('PRODUCE')
    expect(suggestCategoryName('WIDGET')).toBeNull()
    expect(suggestCategoryName('')).toBeNull()

    expect(suggestStorageType('FROZEN BERRIES 1KG')).toBe('FROZEN')
    expect(suggestStorageType('CHILLED MILK 2L')).toBe('CHILLED')
    expect(suggestStorageType('FLOUR 25KG')).toBe('AMBIENT')
  })

  it('only prefill a barcode when the supplier SKU is a GTIN (UPC-A normalised)', () => {
    expect(gtinFromSupplierSku('036000291452')).toBe('0036000291452')
    expect(gtinFromSupplierSku(' 3017620422003 ')).toBe('3017620422003')
    expect(gtinFromSupplierSku('12345678')).toBe('12345678')
    expect(gtinFromSupplierSku('29208')).toBe('')
    expect(gtinFromSupplierSku('FLOUR-25')).toBe('')
    expect(gtinFromSupplierSku('')).toBe('')
    expect(gtinFromSupplierSku(null)).toBe('')
  })

  it('formats cost price and rejects missing/negative values', () => {
    expect(formatCostPrice(45.06)).toBe('45.06')
    expect(formatCostPrice(3)).toBe('3.00')
    expect(formatCostPrice(0)).toBe('0.00')
    expect(formatCostPrice(-1)).toBe('')
    expect(formatCostPrice(Number.NaN)).toBe('')
    expect(formatCostPrice(null)).toBe('')
  })
})
