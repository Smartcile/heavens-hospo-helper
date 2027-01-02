import { describe, expect, it } from 'vitest'
import {
  classifyContainer,
  computePackConversion,
  parsePackSize,
} from './pack-size'

describe('parsePackSize', () => {
  it('parses multipacks and normalises to base units', () => {
    expect(parsePackSize('BEER HEINEKEN 24X330ML')).toMatchObject({
      raw: '24X330ML',
      packCount: 24,
      unitSize: 330,
      unitLabel: 'ML',
      dimension: 'VOLUME',
      basePerPack: 7920,
      baseUnit: 'mL',
    })
    expect(parsePackSize('6X1L')).toMatchObject({
      raw: '6X1L',
      packCount: 6,
      unitSize: 1,
      unitLabel: 'L',
      basePerPack: 6000,
      baseUnit: 'mL',
    })
    expect(parsePackSize('6X750ML')).toMatchObject({
      packCount: 6,
      unitSize: 750,
      unitLabel: 'ML',
      basePerPack: 4500,
    })
    expect(parsePackSize('6X1.5L')).toMatchObject({
      packCount: 6,
      unitSize: 1.5,
      basePerPack: 9000,
    })
  })

  it('parses single sizes', () => {
    expect(parsePackSize('FLOUR 500G')).toMatchObject({
      raw: '500G',
      packCount: 1,
      unitSize: 500,
      unitLabel: 'G',
      dimension: 'MASS',
      basePerPack: 500,
      baseUnit: 'g',
    })
    expect(parsePackSize('SUGAR 1KG')).toMatchObject({
      raw: '1KG',
      packCount: 1,
      unitSize: 1,
      unitLabel: 'KG',
      basePerPack: 1000,
      baseUnit: 'g',
    })
    expect(parsePackSize('250G')).toMatchObject({ basePerPack: 250, unitLabel: 'G' })
  })

  it('ignores percentages, pack-count-only codes and product codes without a unit', () => {
    expect(parsePackSize('BEER STEINLAGER LIGHT 2.5% BOT')).toBeNull()
    expect(parsePackSize('STEINLIG12PK')).toBeNull()
    expect(parsePackSize('12PK')).toBeNull()
    expect(parsePackSize('CODE 29208')).toBeNull()
    expect(parsePackSize('Aperol 11%')).toBeNull()
    expect(parsePackSize('')).toBeNull()
  })
})

describe('classifyContainer', () => {
  it('classifies multi-pack and single-unit tokens', () => {
    expect(classifyContainer('CTN')).toEqual({ kind: 'MULTI', assumed: false })
    expect(classifyContainer('case')).toEqual({ kind: 'MULTI', assumed: false })
    expect(classifyContainer('BOT')).toEqual({ kind: 'SINGLE', assumed: false })
    expect(classifyContainer('each')).toEqual({ kind: 'SINGLE', assumed: false })
    expect(classifyContainer('CAN')).toEqual({ kind: 'SINGLE', assumed: false })
  })

  it('normalises common plural containers and CASE n names', () => {
    expect(classifyContainer('BOTTLES')).toEqual({ kind: 'SINGLE', assumed: false })
    expect(classifyContainer('BOTTLE')).toEqual({ kind: 'SINGLE', assumed: false })
    expect(classifyContainer('CANS')).toEqual({ kind: 'SINGLE', assumed: false })
    expect(classifyContainer('CARTONS')).toEqual({ kind: 'MULTI', assumed: false })
    expect(classifyContainer('BOXES')).toEqual({ kind: 'MULTI', assumed: false })
    expect(classifyContainer('CASES')).toEqual({ kind: 'MULTI', assumed: false })
    expect(classifyContainer('PACKS')).toEqual({ kind: 'MULTI', assumed: false })
    expect(classifyContainer('CASE 12')).toEqual({ kind: 'MULTI', assumed: false })
    expect(classifyContainer('case24')).toEqual({ kind: 'MULTI', assumed: false })

    const bottles = computePackConversion({
      qty: 1,
      description: 'RUM BACARDI 6X1L',
      unit: 'BOTTLES',
      item: { unit: 'LITRE' },
    })
    expect(bottles).toMatchObject({
      container: 'SINGLE',
      assumed: false,
      units: 1,
      volumeMl: 1000,
      itemQty: { qty: 1, unit: 'LITRE' },
    })
    expect(bottles?.label).toBe('1 BOTTLE × 6X1L = 1 L')

    const caseTwelve = computePackConversion({
      qty: 1,
      description: 'RUM BACARDI 6X1L',
      unit: 'CASE 12',
      item: { unit: 'LITRE' },
    })
    expect(caseTwelve).toMatchObject({
      container: 'MULTI',
      assumed: false,
      units: 6,
      volumeMl: 6000,
    })
  })

  it('defaults missing or unknown units to MULTI marked assumed', () => {
    expect(classifyContainer(undefined)).toEqual({ kind: 'MULTI', assumed: true })
    expect(classifyContainer('')).toEqual({ kind: 'MULTI', assumed: true })
    expect(classifyContainer('PALLET')).toEqual({ kind: 'MULTI', assumed: true })
  })
})

describe('computePackConversion', () => {
  it('converts 4 CTN of 24X330ML to 96 units and 31.68 L', () => {
    const conversion = computePackConversion({
      qty: 4,
      description: 'BEER HEINEKEN BOT HEINEKEN 24X330ML',
      unit: 'CTN',
    })
    expect(conversion).not.toBeNull()
    expect(conversion).toMatchObject({
      container: 'MULTI',
      assumed: false,
      units: 96,
      volumeMl: 31680,
      massG: null,
      itemQty: null,
      label: '4 CTN × 24X330ML = 96 BOT · 31.68 L',
    })
  })

  it('converts to the inventory item unit (LITRE and EACH)', () => {
    const litre = computePackConversion({
      qty: 4,
      description: 'BEER HEINEKEN 24X330ML',
      unit: 'CTN',
      item: { unit: 'LITRE' },
    })
    expect(litre?.itemQty).toEqual({ qty: 31.68, unit: 'LITRE' })

    const each = computePackConversion({
      qty: 4,
      description: 'BEER HEINEKEN 24X330ML',
      unit: 'CTN',
      item: { unit: 'EACH' },
    })
    expect(each?.itemQty).toEqual({ qty: 96, unit: 'EACH' })
  })

  it('treats a BOT whole pack as a single unit and CTN as the whole multi-pack', () => {
    const bot = computePackConversion({
      qty: 1,
      description: 'RUM BACARDI 6X1L',
      unit: 'BOT',
      item: { unit: 'LITRE' },
    })
    expect(bot).toMatchObject({
      container: 'SINGLE',
      units: 1,
      volumeMl: 1000,
      itemQty: { qty: 1, unit: 'LITRE' },
      label: '1 BOT × 6X1L = 1 L',
    })

    const ctn = computePackConversion({
      qty: 1,
      description: 'RUM BACARDI 6X1L',
      unit: 'CTN',
      item: { unit: 'LITRE' },
    })
    expect(ctn).toMatchObject({
      container: 'MULTI',
      units: 6,
      volumeMl: 6000,
      itemQty: { qty: 6, unit: 'LITRE' },
    })
  })

  it('converts gram packs to KILOGRAM', () => {
    const one = computePackConversion({
      qty: 1,
      description: 'FLOUR 500G',
      unit: 'PKT',
      item: { unit: 'KILOGRAM' },
    })
    expect(one).toMatchObject({
      massG: 500,
      volumeMl: null,
      itemQty: { qty: 0.5, unit: 'KILOGRAM' },
    })

    const two = computePackConversion({
      qty: 2,
      description: 'FLOUR 500G',
      unit: 'PKT',
      item: { unit: 'KILOGRAM' },
    })
    expect(two?.itemQty).toEqual({ qty: 1, unit: 'KILOGRAM' })
  })

  it('marks a missing or unknown unit as an assumed MULTI pack', () => {
    const missing = computePackConversion({
      qty: 4,
      description: 'BEER HEINEKEN 24X330ML',
      item: { unit: 'LITRE' },
    })
    expect(missing).toMatchObject({
      container: 'MULTI',
      assumed: true,
      units: 96,
      volumeMl: 31680,
      itemQty: { qty: 31.68, unit: 'LITRE' },
    })
    expect(missing?.label).toContain('(ASSUMED)')

    expect(
      computePackConversion({ qty: 1, description: '24X330ML', unit: 'PALLET' })?.assumed,
    ).toBe(true)
  })

  it('returns null without a pack token or a usable quantity', () => {
    expect(
      computePackConversion({
        qty: 4,
        description: 'APPLES',
        unit: 'CTN',
        item: { unit: 'KG' },
      }),
    ).toBeNull()
    expect(
      computePackConversion({ qty: 0, description: '24X330ML', unit: 'CTN' }),
    ).toBeNull()
  })

  it('converts to an explicit target UoM override and reports that UoM name', () => {
    const litre = {
      id: 'builtin-litre',
      name: 'LITRE',
      baseUnit: 'mL',
      conversionRatio: 1000,
      kind: 'VOLUME',
    }
    const conversion = computePackConversion({
      qty: 2,
      description: 'BEER HEINEKEN 24X330ML',
      unit: 'CTN',
      item: { unit: 'EACH' },
      targetUom: litre,
    })
    expect(conversion?.itemQty).toEqual({ qty: 15.84, unit: 'LITRE' })

    // Without item.unit the explicit target still converts.
    const noItemUnit = computePackConversion({
      qty: 2,
      description: 'BEER HEINEKEN 24X330ML',
      unit: 'CTN',
      targetUom: litre,
    })
    expect(noItemUnit?.itemQty).toEqual({ qty: 15.84, unit: 'LITRE' })

    // Default item.unit path is unchanged when no targetUom is supplied.
    const defaultPath = computePackConversion({
      qty: 2,
      description: 'BEER HEINEKEN 24X330ML',
      unit: 'CTN',
      item: { unit: 'EACH' },
    })
    expect(defaultPath?.itemQty).toEqual({ qty: 48, unit: 'EACH' })
  })

  it('uses density and weight-per-unit to bridge dimensions', () => {
    const massToCount = computePackConversion({
      qty: 1,
      description: 'EGGS 500G',
      unit: 'PKT',
      item: { unit: 'EACH', weightPerUnitGrams: 50 },
    })
    expect(massToCount?.itemQty).toEqual({ qty: 10, unit: 'EACH' })

    const volumeToMass = computePackConversion({
      qty: 1,
      description: 'STOCK 6X750ML',
      unit: 'CTN',
      item: { unit: 'KILOGRAM', densityGramsPerMl: 1 },
    })
    expect(volumeToMass?.itemQty).toEqual({ qty: 4.5, unit: 'KILOGRAM' })

    const massToVolume = computePackConversion({
      qty: 1,
      description: 'SYRUP 1KG',
      unit: 'PKT',
      item: { unit: 'LITRE', densityGramsPerMl: 2 },
    })
    expect(massToVolume?.itemQty).toEqual({ qty: 0.5, unit: 'LITRE' })
  })

  it('uses the item counting unit to convert EACH counts and rounds to 2dp', () => {
    const case12 = {
      id: 'uom-case12',
      name: 'CASE 12',
      baseUnit: 'ea',
      conversionRatio: 12,
      kind: 'COUNT',
    }
    const conversion = computePackConversion({
      qty: 4,
      description: 'BEER HEINEKEN 24X330ML',
      unit: 'CTN',
      item: { unit: 'CASE 12', countingUnit: case12 },
    })
    expect(conversion?.itemQty).toEqual({ qty: 8, unit: 'CASE 12' })

    const rounded = computePackConversion({
      qty: 3,
      description: 'BEER 12X330ML',
      unit: 'CTN',
      item: { unit: 'LITRE' },
    })
    expect(rounded?.volumeMl).toBe(11880)
    expect(rounded?.itemQty).toEqual({ qty: 11.88, unit: 'LITRE' })
  })
})
