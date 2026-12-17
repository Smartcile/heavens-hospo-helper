import { describe, expect, it } from 'vitest'
import {
  DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER,
  FREEZER_FOOD_SAFETY_TEMPERATURE_PICKER,
  MAX_QUICK_TEMPERATURE_VALUES,
  parseTemperaturePickerSetting,
  quickTemperatureValues,
  resolveTemperaturePickerSetting,
  temperaturePickerFor,
} from './food-safety-temperature'
import {
  RECORD_TYPE_DEFS,
  evaluateRecordVerdict,
  normaliseRecordInput,
  recordTypeDef,
  type FoodSafetyRecordType,
} from './food-safety-records'

const tempField = (type: FoodSafetyRecordType, key: string) =>
  recordTypeDef(type).fields.find((field) => field.key === key)!

describe('food-safety temperature picker — venue setting (#498)', () => {
  it('falls back to the chilled defaults for null/garbage values', () => {
    expect(DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER).toEqual({
      defaultC: 4.5,
      minC: 0,
      maxC: 10,
      stepC: 0.5,
    })
    for (const garbage of [
      null,
      undefined,
      'nope',
      42,
      [],
      {},
      { defaultC: 4.5, minC: 0, maxC: 10 },
      { defaultC: 'x', minC: 0, maxC: 10, stepC: 0.5 },
      { defaultC: 4.5, minC: 0, maxC: 10, stepC: 0 },
      { defaultC: 4.5, minC: 10, maxC: 0, stepC: 0.5 },
      { defaultC: 20, minC: 0, maxC: 10, stepC: 0.5 },
      { defaultC: true, minC: 0, maxC: 10, stepC: 0.5 },
    ]) {
      expect(resolveTemperaturePickerSetting(garbage)).toEqual(DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER)
    }
  })

  it('returns a valid stored setting and accepts numeric strings', () => {
    expect(resolveTemperaturePickerSetting({ defaultC: 2.5, minC: 1, maxC: 5, stepC: 0.25 })).toEqual({
      defaultC: 2.5,
      minC: 1,
      maxC: 5,
      stepC: 0.25,
    })
    expect(resolveTemperaturePickerSetting({ defaultC: '3', minC: '-2', maxC: '8', stepC: '0.5' })).toEqual({
      defaultC: 3,
      minC: -2,
      maxC: 8,
      stepC: 0.5,
    })
  })

  it('null clears the setting and malformed/out-of-range payloads are rejected with 422 messages', () => {
    expect(parseTemperaturePickerSetting(null)).toEqual({ ok: true, value: null })
    expect(parseTemperaturePickerSetting({ defaultC: 4.5, minC: 0, maxC: 10, stepC: 0.5 })).toEqual({
      ok: true,
      value: { defaultC: 4.5, minC: 0, maxC: 10, stepC: 0.5 },
    })

    const notObject = parseTemperaturePickerSetting('bad')
    expect(notObject.ok).toBe(false)
    if (!notObject.ok) expect(notObject.error).toContain('OBJECT OR NULL')

    const missing = parseTemperaturePickerSetting({ defaultC: 4.5, minC: 0, maxC: 10 })
    expect(missing).toEqual({ ok: false, error: 'TEMPERATURE PICKER VALUES MUST BE NUMBERS' })

    const emptyString = parseTemperaturePickerSetting({ defaultC: '', minC: 0, maxC: 10, stepC: 0.5 })
    expect(emptyString.ok).toBe(false)

    const reversed = parseTemperaturePickerSetting({ defaultC: 4.5, minC: 10, maxC: 10, stepC: 0.5 })
    expect(reversed).toEqual({ ok: false, error: 'TEMPERATURE PICKER MIN MUST BE BELOW MAX' })

    const zeroStep = parseTemperaturePickerSetting({ defaultC: 4.5, minC: 0, maxC: 10, stepC: 0 })
    expect(zeroStep).toEqual({ ok: false, error: 'TEMPERATURE PICKER STEP MUST BE GREATER THAN 0' })

    const outside = parseTemperaturePickerSetting({ defaultC: 12, minC: 0, maxC: 10, stepC: 0.5 })
    expect(outside).toEqual({ ok: false, error: 'TEMPERATURE PICKER DEFAULT MUST BE WITHIN MIN AND MAX' })
  })
})

describe('food-safety temperature picker — band + chips (#498)', () => {
  it('returns the chilled band with 0.5 steps and default 4.5 for FRIDGE_TEMP', () => {
    const field = tempField('FRIDGE_TEMP', 'temperatureC')
    expect(field.picker).toBe('temperature')
    expect(temperaturePickerFor('FRIDGE_TEMP', field, {})).toEqual({
      minC: 0,
      maxC: 10,
      stepC: 0.5,
      defaultValueC: 4.5,
    })
    expect(temperaturePickerFor('FRIDGE_TEMP', field, { storageKind: 'CHILLED' })).toEqual({
      minC: 0,
      maxC: 10,
      stepC: 0.5,
      defaultValueC: 4.5,
    })
  })

  it('uses the venue setting for the chilled band', () => {
    const field = tempField('FRIDGE_TEMP', 'temperatureC')
    const setting = { defaultC: 2.5, minC: 1, maxC: 6, stepC: 0.25 }
    expect(temperaturePickerFor('FRIDGE_TEMP', field, {}, setting)).toEqual({
      minC: 1,
      maxC: 6,
      stepC: 0.25,
      defaultValueC: 2.5,
    })
    // A garbage setting falls back to the field's declared metadata.
    expect(temperaturePickerFor('FRIDGE_TEMP', field, {}, { defaultC: 99, minC: 0, maxC: 1, stepC: 0.5 })).toEqual({
      minC: 0,
      maxC: 10,
      stepC: 0.5,
      defaultValueC: 4.5,
    })
  })

  it('returns the fixed freezer band so a freezer is never prefilled with 4.5', () => {
    const field = tempField('FRIDGE_TEMP', 'temperatureC')
    expect(FREEZER_FOOD_SAFETY_TEMPERATURE_PICKER).toEqual({
      minC: -25,
      maxC: -15,
      stepC: 0.5,
      defaultValueC: -18,
    })
    expect(
      temperaturePickerFor('FRIDGE_TEMP', field, { storageKind: 'FREEZER' }, {
        defaultC: 2.5,
        minC: 1,
        maxC: 6,
        stepC: 0.25,
      }),
    ).toEqual(FREEZER_FOOD_SAFETY_TEMPERATURE_PICKER)
  })

  it('returns null for every other field and record type', () => {
    expect(temperaturePickerFor('FRIDGE_TEMP', tempField('FRIDGE_TEMP', 'fridgeName'), {})).toBeNull()
    expect(temperaturePickerFor('FRIDGE_TEMP', tempField('FRIDGE_TEMP', 'storageKind'), {})).toBeNull()
    expect(temperaturePickerFor('DELIVERY_NOTE', tempField('DELIVERY_NOTE', 'temperatureC'), {})).toBeNull()
    expect(temperaturePickerFor('TRANSPORT_TEMP_CHECK', tempField('TRANSPORT_TEMP_CHECK', 'temperatureC'), {})).toBeNull()
    expect(temperaturePickerFor('COOK_CHECK', tempField('COOK_CHECK', 'tempC'), {})).toBeNull()
    expect(temperaturePickerFor('OPENING_CHECK', tempField('OPENING_CHECK', 'staffWell'), {})).toBeNull()
  })
})

describe('quickTemperatureValues (#498)', () => {
  it('lists 0 to 10 in 0.5 steps on the default chilled band', () => {
    const values = quickTemperatureValues({ minC: 0, maxC: 10, stepC: 0.5 })
    expect(values).toHaveLength(21)
    expect(values[0]).toBe(0)
    expect(values[1]).toBe(0.5)
    expect(values[9]).toBe(4.5)
    expect(values[20]).toBe(10)
    expect(values.every((v, i) => Math.abs(v - i * 0.5) < 1e-9)).toBe(true)
  })

  it('lists the freezer band from -25 to -15 and includes -18', () => {
    const values = quickTemperatureValues(FREEZER_FOOD_SAFETY_TEMPERATURE_PICKER)
    expect(values).toHaveLength(21)
    expect(values[0]).toBe(-25)
    expect(values[values.length - 1]).toBe(-15)
    expect(values).toContain(-18)
  })

  it('appends the max value when the range is not an exact multiple of the step', () => {
    const values = quickTemperatureValues({ minC: 0, maxC: 10.2, stepC: 0.5 })
    expect(values[values.length - 2]).toBe(10)
    expect(values[values.length - 1]).toBe(10.2)
  })

  it('returns an empty list for invalid ranges and bounds huge ranges', () => {
    expect(quickTemperatureValues({ minC: 0, maxC: 10, stepC: 0 })).toEqual([])
    expect(quickTemperatureValues({ minC: 10, maxC: 0, stepC: 0.5 })).toEqual([])
    expect(quickTemperatureValues({ minC: 0, maxC: Number.NaN, stepC: 0.5 })).toEqual([])
    const huge = quickTemperatureValues({ minC: -100, maxC: 100, stepC: 0.01 })
    expect(huge.length).toBeLessThanOrEqual(MAX_QUICK_TEMPERATURE_VALUES + 2)
    expect(huge[0]).toBe(-100)
    expect(huge[huge.length - 1]).toBe(100)
    // Every sampled chip stays on the declared step grid.
    expect(huge.every((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-9)).toBe(true)
  })
})

describe('temperature picker feeds the existing verdict unchanged (#498)', () => {
  it('a tap on the 4.5 default stores PASS and 8 stores FAIL as before', () => {
    const ok = normaliseRecordInput(
      {
        type: 'FRIDGE_TEMP',
        data: { fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: 4.5 },
      },
      { defaultDate: '2026-12-15' },
    )
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.value.result).toBe('PASS')
      expect(ok.value.data.temperatureC).toBe(4.5)
      expect(ok.value.temperatureC).toBe(4.5)
    }

    const fail = normaliseRecordInput(
      {
        type: 'FRIDGE_TEMP',
        data: { fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: 8 },
      },
      { defaultDate: '2026-12-15' },
    )
    expect(fail.ok).toBe(true)
    if (fail.ok) expect(fail.value.result).toBe('FAIL')

    // A freezer default is a PASS, not the 4.5 instant FAIL.
    expect(evaluateRecordVerdict('FRIDGE_TEMP', { storageKind: 'FREEZER', temperatureC: -18 })).toBe('PASS')
    expect(evaluateRecordVerdict('FRIDGE_TEMP', { storageKind: 'CHILLED', temperatureC: '4.5' })).toBe('PASS')
  })

  it('FRIDGE_TEMP temperatureC is still a number field with its unit and bounds', () => {
    const field = tempField('FRIDGE_TEMP', 'temperatureC')
    expect(field.kind).toBe('number')
    expect(field.unit).toBe('°C')
    expect(field.required).toBe(true)
    expect({ min: field.min, max: field.max, step: field.step, defaultValue: field.defaultValue }).toEqual({
      min: 0,
      max: 10,
      step: 0.5,
      defaultValue: 4.5,
    })
    expect(RECORD_TYPE_DEFS.FRIDGE_TEMP.fields.map((f) => f.key)).toEqual([
      'fridgeName',
      'storageKind',
      'temperatureC',
      'initials',
    ])
  })
})
