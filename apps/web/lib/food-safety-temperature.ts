// Quick temperature picker helpers for the worker food-safety screen (#498).
// Pure and Prisma-free: the venue setting parser/resolver, the FRIDGE_TEMP
// band selection and the chip/step list are shared by the worker client, the
// worker GET route, the admin venue PUT and Settings -> GENERAL.
//
// The picker only fills data.temperatureC — evaluateFridgeTemp and every other
// verdict evaluator stay untouched.

import type { FoodSafetyRecordType, RecordFieldDef } from './food-safety-records'

/** Stored shape of Venue.foodSafetyTemperaturePicker (chilled band, °C). */
export interface FoodSafetyTemperaturePickerSetting {
  defaultC: number
  minC: number
  maxC: number
  stepC: number
}

/** The band the picker renders for the current field. */
export interface TemperaturePickerRange {
  minC: number
  maxC: number
  stepC: number
  defaultValueC: number
}

/** Chilled defaults (used when the venue setting is null / unreadable). */
export const DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER: FoodSafetyTemperaturePickerSetting = {
  defaultC: 4.5,
  minC: 0,
  maxC: 10,
  stepC: 0.5,
}

/** Freezer band (owner-approved v1: fixed in code — never prefill 4.5 on a freezer). */
export const FREEZER_FOOD_SAFETY_TEMPERATURE_PICKER: TemperaturePickerRange = {
  minC: -25,
  maxC: -15,
  stepC: 0.5,
  defaultValueC: -18,
}

/** Cap the chip row for extreme custom ranges while keeping on-step values. */
export const MAX_QUICK_TEMPERATURE_VALUES = 80

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.trim())
    return Number.isFinite(n) ? n : null
  }
  return null
}

function roundTemperature(value: number): number {
  return Math.round(value * 100) / 100
}

export type TemperaturePickerSettingParse =
  | { ok: true; value: FoodSafetyTemperaturePickerSetting | null }
  | { ok: false; error: string }

/**
 * Validate a `PUT /api/admin/venues/[id]` `foodSafetyTemperaturePicker` payload.
 * Null clears the setting back to the defaults; anything present must be an
 * object with four finite numbers, min < max, step > 0 and default inside the
 * range. Malformed/out-of-range payloads are rejected (422) — nothing is
 * silently clamped on write.
 */
export function parseTemperaturePickerSetting(raw: unknown): TemperaturePickerSettingParse {
  if (raw === null) return { ok: true, value: null }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'TEMPERATURE PICKER SETTING MUST BE AN OBJECT OR NULL' }
  }
  const row = raw as Record<string, unknown>
  const minC = finiteNumber(row.minC)
  const maxC = finiteNumber(row.maxC)
  const stepC = finiteNumber(row.stepC)
  const defaultC = finiteNumber(row.defaultC)
  if (minC === null || maxC === null || stepC === null || defaultC === null) {
    return { ok: false, error: 'TEMPERATURE PICKER VALUES MUST BE NUMBERS' }
  }
  if (minC >= maxC) return { ok: false, error: 'TEMPERATURE PICKER MIN MUST BE BELOW MAX' }
  if (stepC <= 0) return { ok: false, error: 'TEMPERATURE PICKER STEP MUST BE GREATER THAN 0' }
  if (defaultC < minC || defaultC > maxC) {
    return { ok: false, error: 'TEMPERATURE PICKER DEFAULT MUST BE WITHIN MIN AND MAX' }
  }
  return { ok: true, value: { defaultC, minC, maxC, stepC } }
}

/**
 * Tolerant read of the stored setting (venue GET / worker GET / Settings): a
 * null/garbage/out-of-range JSON value falls back to the chilled defaults.
 */
export function resolveTemperaturePickerSetting(raw: unknown): FoodSafetyTemperaturePickerSetting {
  if (raw === null || raw === undefined) return { ...DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER }
  const parsed = parseTemperaturePickerSetting(raw)
  return parsed.ok && parsed.value ? parsed.value : { ...DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER }
}

/**
 * The picker config for one record field, or null for everything except the
 * FRIDGE_TEMP temperature field. `setting` is the venue's chilled band
 * (resolved `{ defaultC, minC, maxC, stepC }`); `data.storageKind === 'FREEZER'`
 * selects the fixed freezer band so a freezer check is never prefilled with
 * 4.5 °C. With no usable setting the field's declared metadata is the fallback.
 */
export function temperaturePickerFor(
  type: FoodSafetyRecordType | string,
  field: RecordFieldDef,
  data: Record<string, unknown> | null | undefined,
  setting?: FoodSafetyTemperaturePickerSetting | null,
): TemperaturePickerRange | null {
  if (type !== 'FRIDGE_TEMP' || field.key !== 'temperatureC' || field.picker !== 'temperature') return null
  const kind = String(data?.storageKind ?? 'CHILLED').toUpperCase()
  if (kind === 'FREEZER') return { ...FREEZER_FOOD_SAFETY_TEMPERATURE_PICKER }
  const fieldDefaults: FoodSafetyTemperaturePickerSetting = {
    defaultC: field.defaultValue ?? DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER.defaultC,
    minC: field.min ?? DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER.minC,
    maxC: field.max ?? DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER.maxC,
    stepC: field.step ?? DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER.stepC,
  }
  const parsed = setting == null ? null : parseTemperaturePickerSetting(setting)
  const band = parsed?.ok && parsed.value ? parsed.value : fieldDefaults
  return {
    minC: band.minC,
    maxC: band.maxC,
    stepC: band.stepC,
    defaultValueC: band.defaultC,
  }
}

/**
 * The quick-pick chip values from minC to maxC on the stepC grid (0, 0.5 … 10
 * for the default chilled band), rounded to 2dp so 0.5 steps stay exact. When
 * the range is not an exact multiple of the step the max value is appended so
 * both ends stay tappable; extreme ranges are sampled so the chip row stays
 * bounded.
 */
export function quickTemperatureValues(
  range: Pick<TemperaturePickerRange, 'minC' | 'maxC' | 'stepC'>,
): number[] {
  const { minC, maxC, stepC } = range
  if (!Number.isFinite(minC) || !Number.isFinite(maxC) || !Number.isFinite(stepC)) return []
  if (stepC <= 0 || maxC < minC) return []
  const steps = Math.floor((maxC - minC) / stepC + 1e-9)
  const stride = steps > MAX_QUICK_TEMPERATURE_VALUES ? Math.ceil(steps / MAX_QUICK_TEMPERATURE_VALUES) : 1
  const values: number[] = []
  for (let i = 0; i <= steps; i += stride) values.push(roundTemperature(minC + i * stepC))
  const last = roundTemperature(minC + steps * stepC)
  if (values[values.length - 1] !== last) values.push(last)
  const maxRounded = roundTemperature(maxC)
  if (values[values.length - 1] !== maxRounded) values.push(maxRounded)
  return values
}
