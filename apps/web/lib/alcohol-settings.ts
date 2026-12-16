// Venue alcohol contact / signatory settings (#434). Pure and Prisma-free so
// both the venue settings route and the client settings screen share the same
// trim / cap / blank-to-null rules.
//
// These four optional strings are printed on the council Notice of Management
// Change form (contact phone, optional fax, licensee signatory name + position).
// A blank value is stored as null; an omitted key leaves the stored value
// untouched. Nothing is emailed automatically.

export const ALCOHOL_CONTACT_PHONE_MAX = 40
export const ALCOHOL_CONTACT_FAX_MAX = 40
export const ALCOHOL_SIGNATORY_NAME_MAX = 120
export const ALCOHOL_SIGNATORY_POSITION_MAX = 120

export interface AlcoholVenueSettings {
  alcoholContactPhone: string | null
  alcoholContactFax: string | null
  alcoholSignatoryName: string | null
  alcoholSignatoryPosition: string | null
}

export type AlcoholVenueSettingKey = keyof AlcoholVenueSettings

export const ALCOHOL_VENUE_SETTING_KEYS: AlcoholVenueSettingKey[] = [
  'alcoholContactPhone',
  'alcoholContactFax',
  'alcoholSignatoryName',
  'alcoholSignatoryPosition',
]

export const ALCOHOL_VENUE_SETTING_MAX: Record<AlcoholVenueSettingKey, number> = {
  alcoholContactPhone: ALCOHOL_CONTACT_PHONE_MAX,
  alcoholContactFax: ALCOHOL_CONTACT_FAX_MAX,
  alcoholSignatoryName: ALCOHOL_SIGNATORY_NAME_MAX,
  alcoholSignatoryPosition: ALCOHOL_SIGNATORY_POSITION_MAX,
}

export const ALCOHOL_VENUE_SETTING_LABEL: Record<AlcoholVenueSettingKey, string> = {
  alcoholContactPhone: 'CONTACT PHONE',
  alcoholContactFax: 'CONTACT FAX',
  alcoholSignatoryName: 'SIGNATORY NAME',
  alcoholSignatoryPosition: 'SIGNATORY POSITION',
}

/**
 * Clean one setting value: trim, collapse whitespace runs to a single space,
 * cap at `max` characters, and treat blank as null. Returns null for a
 * null/undefined input (used when a caller explicitly clears a field).
 */
export function cleanAlcoholSetting(value: string | null | undefined, max: number): string | null {
  if (typeof value !== 'string') return null
  const clean = value.replace(/\s+/g, ' ').trim().slice(0, Math.max(0, max))
  return clean ? clean : null
}

export type AlcoholSettingParse = { ok: true; value: string | null } | { ok: false; error: string }

/**
 * Parse a single submitted value. Blank/null clears; a non-string value is
 * rejected; strings are trimmed, whitespace-collapsed and capped.
 */
export function parseAlcoholSetting(
  key: AlcoholVenueSettingKey,
  value: unknown,
): AlcoholSettingParse {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value !== 'string') {
    return { ok: false, error: `${ALCOHOL_VENUE_SETTING_LABEL[key]} MUST BE TEXT` }
  }
  return { ok: true, value: cleanAlcoholSetting(value, ALCOHOL_VENUE_SETTING_MAX[key]) }
}

export type AlcoholSettingsVenueParse =
  | { ok: true; data: Partial<AlcoholVenueSettings> }
  | { ok: false; error: string }

/**
 * Parse the four alcohol form settings out of a venue PUT body. Only keys that
 * are present (and not `undefined`) are returned, so an unrelated venue save
 * never clears the saved values.
 */
export function parseAlcoholVenueSettings(body: unknown): AlcoholSettingsVenueParse {
  if (!body || typeof body !== 'object') return { ok: true, data: {} }
  const record = body as Record<string, unknown>
  const data: Partial<AlcoholVenueSettings> = {}
  for (const key of ALCOHOL_VENUE_SETTING_KEYS) {
    if (!(key in record) || record[key] === undefined) continue
    const parsed = parseAlcoholSetting(key, record[key])
    if (!parsed.ok) return { ok: false, error: parsed.error }
    data[key] = parsed.value
  }
  return { ok: true, data }
}
