import { describe, expect, it } from 'vitest'
import {
  DEFAULT_KIOSK_RESET_SECONDS,
  DEFAULT_STAFF_CARPARK_NAME,
  clampKioskResetSeconds,
  emailValidationError,
  ftpSettingsView,
  kioskUrlFor,
  normaliseEmail,
  normaliseFtpInput,
} from './ftp-settings'

describe('email', () => {
  it('trims and treats blank as none', () => {
    expect(normaliseEmail('  hello@venue.nz ')).toBe('hello@venue.nz')
    expect(normaliseEmail('')).toBeNull()
  })

  it('validates only when present', () => {
    expect(emailValidationError('')).toBeNull()
    expect(emailValidationError('nope')).toContain('VALID EMAIL')
    expect(emailValidationError('ok@venue.nz')).toBeNull()
  })
})

describe('clampKioskResetSeconds', () => {
  it('defaults and clamps', () => {
    expect(clampKioskResetSeconds(undefined)).toBe(DEFAULT_KIOSK_RESET_SECONDS)
    expect(clampKioskResetSeconds(1)).toBe(15)
    expect(clampKioskResetSeconds(5000)).toBe(300)
    expect(clampKioskResetSeconds(45)).toBe(45)
  })
})

describe('normaliseFtpInput', () => {
  it('fills defaults for an empty save', () => {
    const result = normaliseFtpInput({})
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.contactEmail).toBeNull()
    expect(result.value.kioskRequireCode).toBe(false)
    expect(result.value.kioskAutoResetSeconds).toBe(DEFAULT_KIOSK_RESET_SECONDS)
    expect(result.value.staffCarparkName).toBe(DEFAULT_STAFF_CARPARK_NAME)
  })

  it('no longer accepts or returns the legacy four-hour settings', () => {
    const result = normaliseFtpInput({
      fourHourName: 'long stay',
      fourHourEnabled: true,
      fourHourEntryUrl: 'not a url',
      fourHourDurationMinutes: 300,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect('fourHourName' in result.value).toBe(false)
    expect('fourHourEnabled' in result.value).toBe(false)
    expect('fourHourEntryUrl' in result.value).toBe(false)
    expect('fourHourDurationMinutes' in result.value).toBe(false)
  })

  it('refuses an invalid email', () => {
    const result = normaliseFtpInput({ contactEmail: 'bad' })
    expect(result.ok).toBe(false)
  })

  it('normalises a valid save', () => {
    const result = normaliseFtpInput({
      contactEmail: ' carpark@venue.nz ',
      kioskEnabled: true,
      kioskRequireCode: true,
      kioskAutoResetSeconds: 45,
      staffParkingEnabled: true,
      staffCarparkName: ' staff ',
      staffCarparkNotes: '  rear gate  ',
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value).toMatchObject({
      contactEmail: 'carpark@venue.nz',
      kioskEnabled: true,
      kioskRequireCode: true,
      kioskAutoResetSeconds: 45,
      staffParkingEnabled: true,
      staffCarparkName: 'STAFF',
      staffCarparkNotes: 'rear gate',
    })
  })
})

describe('ftpSettingsView', () => {
  it('fills defaults for a missing row', () => {
    expect(ftpSettingsView(null)).toMatchObject({
      kioskEnabled: false,
      kioskRequireCode: false,
      kioskAutoResetSeconds: DEFAULT_KIOSK_RESET_SECONDS,
      staffParkingEnabled: false,
    })
    expect('fourHourName' in ftpSettingsView(null)).toBe(false)
  })

  it('redacts the kiosk code hint for a shared receiver (#424)', () => {
    const row = { kioskEnabled: true, kioskCodeHint: '45', kioskCodeEncrypted: 'enc' }
    expect(ftpSettingsView(row).kioskCodeHint).toBe('45')
    const shared = ftpSettingsView(row, { redactSecrets: true })
    expect(shared.kioskCodeHint).toBeNull()
    expect('kioskCodeEncrypted' in shared).toBe(false)
  })
})

describe('kioskUrlFor', () => {
  it('builds /park and strips a trailing slash', () => {
    expect(kioskUrlFor('https://venue.nz/')).toBe('https://venue.nz/park')
    expect(kioskUrlFor('https://venue.nz/', 'v1')).toBe('https://venue.nz/park?venue=v1')
    expect(kioskUrlFor(undefined)).toBe('http://localhost:3000/park')
  })
})
