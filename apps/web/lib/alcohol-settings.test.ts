import { describe, expect, it } from 'vitest'
import {
  ALCOHOL_CONTACT_FAX_MAX,
  ALCOHOL_CONTACT_PHONE_MAX,
  ALCOHOL_SIGNATORY_NAME_MAX,
  ALCOHOL_SIGNATORY_POSITION_MAX,
  ALCOHOL_VENUE_SETTING_KEYS,
  cleanAlcoholSetting,
  parseAlcoholSetting,
  parseAlcoholVenueSettings,
} from './alcohol-settings'

describe('cleanAlcoholSetting', () => {
  it('trims, collapses whitespace, caps length and treats blank as null', () => {
    expect(cleanAlcoholSetting('  09   555   0100  ', ALCOHOL_CONTACT_PHONE_MAX)).toBe('09 555 0100')
    expect(cleanAlcoholSetting('   ', ALCOHOL_SIGNATORY_NAME_MAX)).toBeNull()
    expect(cleanAlcoholSetting('', ALCOHOL_SIGNATORY_NAME_MAX)).toBeNull()
    expect(cleanAlcoholSetting(null, ALCOHOL_SIGNATORY_NAME_MAX)).toBeNull()
    expect(cleanAlcoholSetting('x'.repeat(200), ALCOHOL_SIGNATORY_POSITION_MAX)).toHaveLength(
      ALCOHOL_SIGNATORY_POSITION_MAX,
    )
    expect(cleanAlcoholSetting('y'.repeat(200), ALCOHOL_CONTACT_FAX_MAX)).toHaveLength(
      ALCOHOL_CONTACT_FAX_MAX,
    )
  })
})

describe('parseAlcoholSetting', () => {
  it('accepts strings, null and undefined; rejects other types with a field label', () => {
    expect(parseAlcoholSetting('alcoholContactPhone', ' 09 555 0100 ')).toEqual({
      ok: true,
      value: '09 555 0100',
    })
    expect(parseAlcoholSetting('alcoholContactFax', null)).toEqual({ ok: true, value: null })
    expect(parseAlcoholSetting('alcoholSignatoryName', '   ')).toEqual({ ok: true, value: null })
    expect(parseAlcoholSetting('alcoholSignatoryPosition', 123)).toEqual({
      ok: false,
      error: 'SIGNATORY POSITION MUST BE TEXT',
    })
    expect(parseAlcoholSetting('alcoholContactPhone', ['09'])).toEqual({
      ok: false,
      error: 'CONTACT PHONE MUST BE TEXT',
    })
  })
})

describe('parseAlcoholVenueSettings', () => {
  it('returns only the keys present in the body (omitted stays untouched)', () => {
    const parsed = parseAlcoholVenueSettings({
      name: 'IGNORED',
      alcoholContactPhone: ' 09 555 0100 ',
      alcoholSignatoryPosition: 'Director',
    })
    expect(parsed).toEqual({
      ok: true,
      data: {
        alcoholContactPhone: '09 555 0100',
        alcoholSignatoryPosition: 'Director',
      },
    })
  })

  it('maps blank/null to null and skips undefined values', () => {
    const parsed = parseAlcoholVenueSettings({
      alcoholContactPhone: undefined,
      alcoholContactFax: '  ',
      alcoholSignatoryName: null,
      alcoholSignatoryPosition: '',
    })
    expect(parsed).toEqual({
      ok: true,
      data: {
        alcoholContactFax: null,
        alcoholSignatoryName: null,
        alcoholSignatoryPosition: null,
      },
    })
    expect(Object.keys(ALCOHOL_VENUE_SETTING_KEYS)).not.toContain('name')
  })

  it('caps overlong strings and rejects non-string values', () => {
    const capped = parseAlcoholVenueSettings({
      alcoholSignatoryName: 'N'.repeat(500),
    })
    expect(capped.ok).toBe(true)
    if (capped.ok) {
      expect(capped.data.alcoholSignatoryName).toHaveLength(ALCOHOL_SIGNATORY_NAME_MAX)
    }
    expect(parseAlcoholVenueSettings({ alcoholContactFax: 555 })).toEqual({
      ok: false,
      error: 'CONTACT FAX MUST BE TEXT',
    })
    expect(parseAlcoholVenueSettings(null)).toEqual({ ok: true, data: {} })
  })
})
