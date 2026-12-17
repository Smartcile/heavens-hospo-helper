import { describe, expect, it } from 'vitest'
import {
  FOOD_SAFETY_RECORD_TYPES,
  RECORD_CATEGORIES,
  RECORD_TYPE_DEFS,
  WORKER_FOOD_SAFETY_RECORD_TYPES,
  buildRecordSummary,
  evaluateAcidPh,
  evaluateCalibration,
  evaluateCook,
  evaluateCool,
  evaluateDeliveryNoteTemp,
  evaluateDuckTemp,
  evaluateFridgeTemp,
  evaluatePest,
  evaluateRecordVerdict,
  evaluateReheat,
  evaluateRicePh,
  evaluateSousVide,
  evaluateTransportTemp,
  evaluateWaterActivity,
  filterRecordRows,
  formatRecordFieldValue,
  isWorkerFoodSafetyRecordType,
  normaliseRecordInput,
  normalizeRecordData,
  parseRecordFilters,
  recordAlertSeverity,
  recordCategoryForType,
  recordFieldEntries,
  recordNeedsAttention,
  recordTypeDef,
  recordTypeLabel,
  sousVideRequiredMinutes,
  typesInCategory,
  workerRecordTypesByCategory,
} from './food-safety-records'

describe('food-safety record catalogue', () => {
  it('covers all 33 record blanks with a definition, fields and a category', () => {
    expect(FOOD_SAFETY_RECORD_TYPES).toHaveLength(33)
    expect(FOOD_SAFETY_RECORD_TYPES).toContain('ALLERGEN_CHECK')
    expect(FOOD_SAFETY_RECORD_TYPES).toContain('BILTONG_WEIGHT_LOSS_SETUP')
    expect(FOOD_SAFETY_RECORD_TYPES).toContain('BILTONG_BATCH')
    for (const type of FOOD_SAFETY_RECORD_TYPES) {
      const def = RECORD_TYPE_DEFS[type]
      expect(def.type).toBe(type)
      expect(def.label.length).toBeGreaterThan(2)
      expect(def.fields.length).toBeGreaterThan(0)
      const keys = def.fields.map((f) => f.key)
      expect(new Set(keys).size).toBe(keys.length)
      expect(RECORD_CATEGORIES.some((c) => c.id === def.category)).toBe(true)
    }
    const grouped = RECORD_CATEGORIES.flatMap((c) => typesInCategory(c.id))
    expect(new Set(grouped).size).toBe(FOOD_SAFETY_RECORD_TYPES.length)
  })

  it('exposes labels and defs', () => {
    expect(recordTypeLabel('FRIDGE_TEMP')).toBe('FRIDGE / CHILLER TEMPERATURE CHECK')
    expect(recordTypeLabel('BOGUS')).toBe('BOGUS')
    expect(recordTypeDef('SOUS_VIDE_CHECK').proofCapable).toBe(true)
    expect(recordCategoryForType('RECALL')).toBe('INCIDENTS_COMPLAINTS')
  })
})

describe('normaliseRecordData / normaliseRecordInput', () => {
  it('coerces numbers, checkboxes and trims text, dropping unknown keys', () => {
    const data = normalizeRecordData('FRIDGE_TEMP', {
      fridgeName: '  FRIDGE 1 ',
      storageKind: 'CHILLED',
      temperatureC: '3.2',
      initials: 'JS',
      bogus: 'nope',
    })
    expect(data).toEqual({ fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: 3.2, initials: 'JS' })
    const cool = normalizeRecordData('COOL_CHECK', { startTempC: '60', thirdTempC: ' 5 ', seconds: 9 })
    expect(cool.startTempC).toBe(60)
    expect(cool.thirdTempC).toBe(5)
    expect('seconds' in cool).toBe(false)
  })

  it('normalises checkbox YES/1/true', () => {
    expect(normalizeRecordData('OPENING_CHECK', { staffWell: 'YES', prepAreasClean: false, fridgesChecked: '1' }))
      .toEqual({ staffWell: true, prepAreasClean: false, fridgesChecked: true })
  })

  it('rejects missing type, invalid date and invalid time', () => {
    expect(normaliseRecordInput({}).ok).toBe(false)
    expect(normaliseRecordInput({ type: 'NOPE', recordDate: '2026-12-10' }).ok).toBe(false)
    const badDate = normaliseRecordInput({ type: 'FRIDGE_TEMP', recordDate: '2026-02-31' })
    expect(badDate.ok).toBe(false)
    const badTime = normaliseRecordInput({ type: 'FRIDGE_TEMP', recordDate: '2026-12-10', recordTime: '25:00' })
    expect(badTime.ok).toBe(false)
  })

  it('uses defaultDate when the record date is omitted', () => {
    const result = normaliseRecordInput({ type: 'FRIDGE_TEMP', data: { fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 3 } }, { defaultDate: '2026-12-15' })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.recordDate).toBe('2026-12-15')
  })

  it('computes and stores the verdict, title fallback, summary and temperatureC', () => {
    const pass = normaliseRecordInput({
      type: 'FRIDGE_TEMP',
      recordDate: '2026-12-10',
      data: { fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: '3.2' },
    })
    expect(pass.ok).toBe(true)
    if (!pass.ok) return
    expect(pass.value.result).toBe('PASS')
    expect(pass.value.temperatureC).toBe(3.2)
    expect(pass.value.title).toBe('FRIDGE / CHILLER TEMPERATURE CHECK')
    expect(pass.value.summary).toBe('FRIDGE 1 · 3.2°C')

    const fail = normaliseRecordInput({
      type: 'FRIDGE_TEMP',
      recordDate: '2026-12-10',
      data: { fridgeName: 'FRIDGE 2', storageKind: 'CHILLED', temperatureC: 8 },
    })
    expect(fail.ok && fail.value.result).toBe('FAIL')
  })

  it('only honours isProof on proof-capable types', () => {
    const nonProof = normaliseRecordInput({ type: 'OPENING_CHECK', recordDate: '2026-12-10', isProof: true, data: {} })
    expect(nonProof.ok && nonProof.value.isProof).toBe(false)
    const proof = normaliseRecordInput({ type: 'COOK_CHECK', recordDate: '2026-12-10', isProof: true, data: { food: 'CHICKEN', tempC: 75 } })
    expect(proof.ok && proof.value.isProof).toBe(true)
  })
})

describe('critical-limit evaluators', () => {
  it('fridge/chiller <=5C and freezer <=-18C', () => {
    expect(evaluateFridgeTemp('CHILLED', 5)).toBe('PASS')
    expect(evaluateFridgeTemp('CHILLED', 5.1)).toBe('FAIL')
    expect(evaluateFridgeTemp('FREEZER', -18)).toBe('PASS')
    expect(evaluateFridgeTemp('FREEZER', -17.9)).toBe('FAIL')
    expect(evaluateFridgeTemp('CHILLED', null)).toBe('NA')
  })

  it('cooking: 65C/15min, 70C/3min or 75C/30s', () => {
    expect(evaluateCook(76, null)).toBe('PASS')
    expect(evaluateCook(75, 0.5)).toBe('PASS')
    expect(evaluateCook(75, 0.4)).toBe('FAIL')
    expect(evaluateCook(70, 3)).toBe('PASS')
    expect(evaluateCook(70, 2.9)).toBe('FAIL')
    expect(evaluateCook(65, 15)).toBe('PASS')
    expect(evaluateCook(65, 14)).toBe('FAIL')
    expect(evaluateCook(64, 60)).toBe('FAIL')
    expect(evaluateCook(70, null)).toBe('NA')
    expect(evaluateCook(null, 15)).toBe('NA')
  })

  it('reheat >=75C', () => {
    expect(evaluateReheat(75)).toBe('PASS')
    expect(evaluateReheat(74.9)).toBe('FAIL')
    expect(evaluateReheat(null)).toBe('NA')
  })

  it('cooling 60 -> 21C in <=2h then -> 5C (15C sushi) in <=4h', () => {
    expect(evaluateCool({ startTempC: 60, secondTempC: 20, thirdTempC: 4 })).toBe('PASS')
    expect(evaluateCool({ secondTempC: 22, thirdTempC: 4 })).toBe('FAIL')
    expect(evaluateCool({ secondTempC: 20, thirdTempC: 6 })).toBe('FAIL')
    expect(evaluateCool({ coolType: 'SUSHI_RICE', secondTempC: 20, thirdTempC: 13 })).toBe('PASS')
    expect(evaluateCool({ coolType: 'SUSHI_RICE', secondTempC: 20, thirdTempC: 16 })).toBe('FAIL')
    expect(evaluateCool({ startTime: '10:00', secondTime: '12:00', secondTempC: 20 })).toBe('PASS')
    expect(evaluateCool({ startTime: '10:00', secondTime: '12:01', secondTempC: 20 })).toBe('FAIL')
    expect(evaluateCool({ secondTime: '12:00', thirdTime: '16:00', thirdTempC: 4 })).toBe('PASS')
    expect(evaluateCool({ secondTime: '12:00', thirdTime: '16:01', thirdTempC: 4 })).toBe('FAIL')
    expect(evaluateCool({})).toBe('NA')
  })

  it('rice pH 3.0-4.3, aw <=0.85, acid pH <=4.6 (<=3.6 uncooked)', () => {
    expect(evaluateRicePh(3.0)).toBe('PASS')
    expect(evaluateRicePh(4.3)).toBe('PASS')
    expect(evaluateRicePh(4.4)).toBe('FAIL')
    expect(evaluateRicePh(2.9)).toBe('FAIL')
    expect(evaluateWaterActivity(0.85)).toBe('PASS')
    expect(evaluateWaterActivity(0.86)).toBe('FAIL')
    expect(evaluateAcidPh(3.6, false)).toBe('PASS')
    expect(evaluateAcidPh(4.0, false)).toBe('FAIL')
    expect(evaluateAcidPh(4.0, true)).toBe('PASS')
    expect(evaluateAcidPh(4.7, true)).toBe('FAIL')
    expect(evaluateAcidPh(2.9, true)).toBe('FAIL')
  })

  it('duck <=25C, transport <=5C or >=60C, delivery note storage types', () => {
    expect(evaluateDuckTemp(25)).toBe('PASS')
    expect(evaluateDuckTemp(25.1)).toBe('FAIL')
    expect(evaluateTransportTemp(5)).toBe('PASS')
    expect(evaluateTransportTemp(60)).toBe('PASS')
    expect(evaluateTransportTemp(20)).toBe('FAIL')
    expect(evaluateDeliveryNoteTemp('CHILLED', 4)).toBe('PASS')
    expect(evaluateDeliveryNoteTemp('CHILLED', 6)).toBe('FAIL')
    expect(evaluateDeliveryNoteTemp('FROZEN', -19)).toBe('PASS')
    expect(evaluateDeliveryNoteTemp('AMBIENT', 20)).toBe('NA')
  })

  it('calibration iced 0+/-1C and boiling 100+/-1C', () => {
    expect(evaluateCalibration(0, 100)).toBe('PASS')
    expect(evaluateCalibration(1, 99)).toBe('PASS')
    expect(evaluateCalibration(1.1, 100)).toBe('FAIL')
    expect(evaluateCalibration(0, 98.9)).toBe('FAIL')
    expect(evaluateCalibration(null, null)).toBe('NA')
    expect(evaluateCalibration(-1, null)).toBe('PASS')
  })

  it('pest signs', () => {
    expect(evaluatePest(true)).toBe('FAIL')
    expect(evaluatePest(false)).toBe('PASS')
    expect(evaluatePest(undefined)).toBe('NA')
  })

  it('sous vide holding table by food type', () => {
    expect(sousVideRequiredMinutes(55, 'RED_MEAT')).toBe(420)
    expect(sousVideRequiredMinutes(60, 'RED_MEAT')).toBe(73)
    expect(sousVideRequiredMinutes(60, 'POULTRY')).toBe(56)
    expect(sousVideRequiredMinutes(60, 'COOK_CHILL')).toBe(91)
    expect(evaluateSousVide('RED_MEAT', 55, 420)).toBe('PASS')
    expect(evaluateSousVide('RED_MEAT', 55, 419)).toBe('FAIL')
    expect(evaluateSousVide('POULTRY', 58, 900)).toBe('FAIL')
    expect(evaluateSousVide('POULTRY', 60, 56)).toBe('PASS')
    expect(evaluateSousVide('COOK_CHILL', 60, 91)).toBe('PASS')
    expect(evaluateSousVide('COOK_CHILL', 60, 90)).toBe('FAIL')
    expect(evaluateSousVide('RED_MEAT', 75, 0.5)).toBe('PASS')
    expect(evaluateSousVide('RED_MEAT', null, 10)).toBe('NA')
  })

  it('evaluates opening/closing checklists and returns NA for types without limits', () => {
    expect(evaluateRecordVerdict('OPENING_CHECK', { staffWell: true, prepAreasClean: true, fridgesChecked: true })).toBe('PASS')
    expect(evaluateRecordVerdict('OPENING_CHECK', { staffWell: true, prepAreasClean: false, fridgesChecked: true })).toBe('FAIL')
    expect(evaluateRecordVerdict('OPENING_CHECK', {})).toBe('NA')
    expect(evaluateRecordVerdict('CLOSING_CHECK', { foodProtected: true, foodTempOk: true, pastUseByDiscarded: true, cleaningDone: true, rubbishRemoved: true })).toBe('PASS')
    expect(evaluateRecordVerdict('INCIDENT', { whatWentWrong: 'FREEZER DOOR AJAR' })).toBe('NA')
    expect(evaluateRecordVerdict('COOK_CHECK', { tempC: 76 })).toBe('PASS')
    expect(evaluateRecordVerdict('SOUS_VIDE_CHECK', { foodType: 'POULTRY', internalEndTempC: 60, holdingTimeMin: 56 })).toBe('PASS')
    expect(evaluateRecordVerdict('THERMOMETER_CALIBRATION', { icedTempC: 0, boilingTempC: 100 })).toBe('PASS')
    expect(evaluateRecordVerdict('BILTONG_BATCH', { aw: 0.82 })).toBe('PASS')
  })
})

describe('recordAlertSeverity (#409)', () => {
  it('fridge/chiller > 10C and freezer > -12C are CRITICAL; a FAIL inside the band is WARNING', () => {
    expect(recordAlertSeverity('FRIDGE_TEMP', { storageKind: 'CHILLED', temperatureC: 6 })).toBe('WARNING')
    expect(recordAlertSeverity('FRIDGE_TEMP', { storageKind: 'CHILLED', temperatureC: 10 })).toBe('WARNING')
    expect(recordAlertSeverity('FRIDGE_TEMP', { storageKind: 'CHILLED', temperatureC: 10.1 })).toBe('CRITICAL')
    expect(recordAlertSeverity('FRIDGE_TEMP', { storageKind: 'FREEZER', temperatureC: -14 })).toBe('WARNING')
    expect(recordAlertSeverity('FRIDGE_TEMP', { storageKind: 'FREEZER', temperatureC: -12 })).toBe('WARNING')
    expect(recordAlertSeverity('FRIDGE_TEMP', { storageKind: 'FREEZER', temperatureC: -11.9 })).toBe('CRITICAL')
    expect(recordAlertSeverity('FRIDGE_TEMP', { storageKind: 'CHILLED', temperatureC: 3 })).toBe('WARNING')
  })

  it('cook/reheat/hot-smoke/doner below 60C are CRITICAL; a hold-time shortfall at >= 60C is WARNING', () => {
    expect(recordAlertSeverity('COOK_CHECK', { tempC: 64, holdMinutes: 30 })).toBe('WARNING')
    expect(recordAlertSeverity('COOK_CHECK', { tempC: 60, holdMinutes: 60 })).toBe('WARNING')
    expect(recordAlertSeverity('COOK_CHECK', { tempC: 59.9, holdMinutes: 60 })).toBe('CRITICAL')
    expect(recordAlertSeverity('COOK_CHECK', { tempC: 76 })).toBe('WARNING')
    expect(recordAlertSeverity('DONER_CHECK', { cookedTempC: 62, timeAtTemp: 60 })).toBe('WARNING')
    expect(recordAlertSeverity('DONER_CHECK', { cookedTempC: 59 })).toBe('CRITICAL')
    expect(recordAlertSeverity('REHEAT_CHECK', { tempC: 70 })).toBe('WARNING')
    expect(recordAlertSeverity('REHEAT_CHECK', { tempC: 60 })).toBe('WARNING')
    expect(recordAlertSeverity('REHEAT_CHECK', { tempC: 59.9 })).toBe('CRITICAL')
    expect(recordAlertSeverity('HOT_SMOKE_COOK_CHECK', { coreTempC: 70 })).toBe('WARNING')
    expect(recordAlertSeverity('HOT_SMOKE_COOK_CHECK', { coreTempC: 59 })).toBe('CRITICAL')
  })

  it('sous vide below the pasteurisation minimum is CRITICAL; a hold shortfall above it is WARNING', () => {
    expect(recordAlertSeverity('SOUS_VIDE_CHECK', { foodType: 'RED_MEAT', internalEndTempC: 55, holdingTimeMin: 10 })).toBe('WARNING')
    expect(recordAlertSeverity('SOUS_VIDE_CHECK', { foodType: 'RED_MEAT', internalEndTempC: 54.9, holdingTimeMin: 420 })).toBe('CRITICAL')
    expect(recordAlertSeverity('SOUS_VIDE_CHECK', { foodType: 'POULTRY', internalEndTempC: 58, holdingTimeMin: 900 })).toBe('CRITICAL')
    expect(recordAlertSeverity('SOUS_VIDE_CHECK', { foodType: 'POULTRY', internalEndTempC: 60, holdingTimeMin: 10 })).toBe('WARNING')
    expect(recordAlertSeverity('SOUS_VIDE_CHECK', { foodType: 'COOK_CHILL', internalStartTempC: 59, holdingTimeMin: 200 })).toBe('CRITICAL')
  })

  it('delivery note FROZEN > 0C or CHILLED > 10C is CRITICAL; mild over-temp is WARNING', () => {
    expect(recordAlertSeverity('DELIVERY_NOTE', { storageType: 'CHILLED', temperatureC: 8 })).toBe('WARNING')
    expect(recordAlertSeverity('DELIVERY_NOTE', { storageType: 'CHILLED', temperatureC: 10 })).toBe('WARNING')
    expect(recordAlertSeverity('DELIVERY_NOTE', { storageType: 'CHILLED', temperatureC: 10.1 })).toBe('CRITICAL')
    expect(recordAlertSeverity('DELIVERY_NOTE', { storageType: 'FROZEN', temperatureC: -5 })).toBe('WARNING')
    expect(recordAlertSeverity('DELIVERY_NOTE', { storageType: 'FROZEN', temperatureC: 0 })).toBe('WARNING')
    expect(recordAlertSeverity('DELIVERY_NOTE', { storageType: 'FROZEN', temperatureC: 0.1 })).toBe('CRITICAL')
  })

  it('any failed thermometer calibration is CRITICAL', () => {
    expect(recordAlertSeverity('THERMOMETER_CALIBRATION', { icedTempC: 0, boilingTempC: 100 })).toBe('WARNING')
    expect(recordAlertSeverity('THERMOMETER_CALIBRATION', { icedTempC: 2 })).toBe('CRITICAL')
    expect(recordAlertSeverity('THERMOMETER_CALIBRATION', { boilingTempC: 98 })).toBe('CRITICAL')
  })

  it('stays WARNING for PASS/NA, blank or unparseable data and warning-only FAIL types', () => {
    expect(recordAlertSeverity('FRIDGE_TEMP', null)).toBe('WARNING')
    expect(recordAlertSeverity('FRIDGE_TEMP', {})).toBe('WARNING')
    expect(recordAlertSeverity('FRIDGE_TEMP', { storageKind: 'CHILLED', temperatureC: 'abc' })).toBe('WARNING')
    expect(recordAlertSeverity('COOK_CHECK', { tempC: 76 })).toBe('WARNING')
    expect(recordAlertSeverity('COOL_CHECK', { secondTempC: 30 })).toBe('WARNING')
    expect(recordAlertSeverity('RICE_ACIDIFY_CHECK', { ph: 5 })).toBe('WARNING')
    expect(recordAlertSeverity('WATER_ACTIVITY_CHECK', { labAw: 0.9 })).toBe('WARNING')
    expect(recordAlertSeverity('TRANSPORT_TEMP_CHECK', { temperatureC: 30 })).toBe('WARNING')
    expect(recordAlertSeverity('OPENING_CHECK', { staffWell: false })).toBe('WARNING')
    expect(recordAlertSeverity('PEST_CHECK', { signsFound: true })).toBe('WARNING')
  })
})

describe('summary, attention, fields and filters', () => {
  it('builds a readable summary from the primary fields', () => {
    expect(buildRecordSummary('REHEAT_CHECK', { food: 'CURRY', tempC: 80 })).toBe('CURRY · 80°C')
    expect(buildRecordSummary('CLEANING_TASK', { task: 'MOP FLOOR', doneBy: 'JS' })).toBe('MOP FLOOR · JS')
    expect(buildRecordSummary('OPENING_CHECK', {})).toBe('')
  })

  it('flags FAIL records and incidents/complaints/recalls', () => {
    expect(recordNeedsAttention({ type: 'FRIDGE_TEMP', result: 'FAIL' })).toBe(true)
    expect(recordNeedsAttention({ type: 'FRIDGE_TEMP', result: 'PASS' })).toBe(false)
    expect(recordNeedsAttention({ type: 'INCIDENT', result: 'NA' })).toBe(true)
    expect(recordNeedsAttention({ type: 'COMPLAINT', result: 'NA' })).toBe(true)
    expect(recordNeedsAttention({ type: 'RECALL', result: 'NA' })).toBe(true)
  })

  it('formats field values and lists non-empty entries', () => {
    const tempField = recordTypeDef('FRIDGE_TEMP').fields.find((f) => f.key === 'temperatureC')!
    expect(formatRecordFieldValue(tempField, 3.5)).toBe('3.5°C')
    const entries = recordFieldEntries('FRIDGE_TEMP', { fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 3.5, initials: 'JS' })
    expect(entries.map((e) => e.label)).toContain('FRIDGE / FREEZER')
    expect(entries.map((e) => e.value)).toContain('3.5°C')
    expect(entries.find((e) => e.label === 'TYPE')?.value).toBe('FRIDGE / CHILLER')
  })

  it('parses and applies record filters', () => {
    const params = new URLSearchParams('category=TEMPERATURES&type=FRIDGE_TEMP&from=2026-12-01&to=2026-12-10&result=fail&methodId=m1')
    const filters = parseRecordFilters(params)
    expect(filters).toEqual({
      category: 'TEMPERATURES',
      type: 'FRIDGE_TEMP',
      from: '2026-12-01',
      to: '2026-12-10',
      result: 'FAIL',
      methodId: 'm1',
    })
    const rows = [
      { id: '1', type: 'FRIDGE_TEMP', recordDate: '2026-12-05', result: 'FAIL', methodId: 'm1' },
      { id: '2', type: 'FRIDGE_TEMP', recordDate: '2026-12-05', result: 'PASS', methodId: 'm1' },
      { id: '3', type: 'COOK_CHECK', recordDate: '2026-12-05', result: 'FAIL', methodId: 'm1' },
    ]
    expect(filterRecordRows(rows, filters).map((r) => r.id)).toEqual(['1'])
    expect(filterRecordRows(rows, { category: 'COOKING_COOLING' }).map((r) => r.id)).toEqual(['3'])
  })
})

describe('worker food-safety allow-list (#406)', () => {
  it('contains only valid record types and covers the eight floor checks', () => {
    expect(WORKER_FOOD_SAFETY_RECORD_TYPES).toHaveLength(8)
    for (const type of WORKER_FOOD_SAFETY_RECORD_TYPES) {
      expect(FOOD_SAFETY_RECORD_TYPES).toContain(type)
      expect(RECORD_TYPE_DEFS[type]).toBeTruthy()
      expect(isWorkerFoodSafetyRecordType(type)).toBe(true)
    }
    expect([...WORKER_FOOD_SAFETY_RECORD_TYPES].sort()).toEqual(
      [
        'FRIDGE_TEMP',
        'OPENING_CHECK',
        'CLOSING_CHECK',
        'CLEANING_TASK',
        'DELIVERY_NOTE',
        'STAFF_SICKNESS',
        'THERMOMETER_CALIBRATION',
        'INCIDENT',
      ].sort(),
    )
  })

  it('rejects admin-only types and non-strings', () => {
    for (const type of ['INTERNAL_AUDIT', 'TRAINING', 'COOK_CHECK', 'BILTONG_BATCH', 'ALLERGEN_CHECK', 'RECALL']) {
      expect(isWorkerFoodSafetyRecordType(type)).toBe(false)
    }
    expect(isWorkerFoodSafetyRecordType(null)).toBe(false)
    expect(isWorkerFoodSafetyRecordType(undefined)).toBe(false)
    expect(isWorkerFoodSafetyRecordType('fridge_temp')).toBe(false)
  })

  it('groups only the worker allow-list by category and drops empty categories', () => {
    const groups = workerRecordTypesByCategory()
    expect(groups.map((g) => g.id)).toEqual([
      'OPENING_CLOSING',
      'TEMPERATURES',
      'DELIVERIES',
      'CLEANING_MAINTENANCE',
      'HEALTH_TRAINING',
      'INCIDENTS_COMPLAINTS',
    ])
    const all = groups.flatMap((g) => g.types)
    expect([...all].sort()).toEqual([...WORKER_FOOD_SAFETY_RECORD_TYPES].sort())
    expect(all).not.toContain('INTERNAL_AUDIT')
    expect(all).not.toContain('COOK_CHECK')
    expect(groups.every((g) => g.types.length > 0)).toBe(true)
  })
})
