import { describe, expect, it } from 'vitest'
import {
  STAFF_ADDRESS_MAX,
  STAFF_CONTACT_EMAIL_MAX,
  STAFF_EMERGENCY_NAME_MAX,
  STAFF_EMERGENCY_RELATIONSHIP_MAX,
  STAFF_PHONE_MAX,
  stripStaffContactFields,
  suppliedStaffContactFields,
  telHref,
  validateStaffContactFields,
} from './staff-contact'

describe('validateStaffContactFields', () => {
  it('trims/normalises supplied values and lowercases contact email', () => {
    const result = validateStaffContactFields({
      phone: '  +64 21-555-0100  ',
      contactEmail: '  Staff@Example.com ',
      address: '  12 Test Street, Auckland ',
      emergencyContactName: '  Sam Placeholder ',
      emergencyContactPhone: ' 021 555 0101 ',
      emergencyContactRelationship: '  Partner ',
    })
    expect(result).toEqual({
      ok: true,
      values: {
        phone: '+64 21-555-0100',
        contactEmail: 'staff@example.com',
        address: '12 Test Street, Auckland',
        emergencyContactName: 'Sam Placeholder',
        emergencyContactPhone: '021 555 0101',
        emergencyContactRelationship: 'Partner',
      },
    })
  })

  it('clears blank strings to null and leaves omitted fields out', () => {
    const result = validateStaffContactFields({
      phone: '   ',
      contactEmail: '',
      address: null,
      emergencyContactName: '   ',
      emergencyContactPhone: '',
      emergencyContactRelationship: '',
    })
    expect(result).toEqual({
      ok: true,
      values: {
        phone: null,
        contactEmail: null,
        address: null,
        emergencyContactName: null,
        emergencyContactPhone: null,
        emergencyContactRelationship: null,
      },
    })
    expect(validateStaffContactFields({})).toEqual({ ok: true, values: {} })
    expect(validateStaffContactFields({ phone: '021 555 0100' })).toEqual({
      ok: true,
      values: { phone: '021 555 0100' },
    })
  })

  it('rejects invalid phones and emails with UPPERCASE messages', () => {
    expect(validateStaffContactFields({ phone: '021 555 ABC' })).toEqual({
      ok: false,
      error: 'PHONE NUMBER IS INVALID',
    })
    expect(validateStaffContactFields({ phone: '12' })).toEqual({
      ok: false,
      error: 'PHONE NUMBER IS INVALID',
    })
    expect(validateStaffContactFields({ emergencyContactPhone: 'call me' })).toEqual({
      ok: false,
      error: 'EMERGENCY CONTACT PHONE IS INVALID',
    })
    expect(validateStaffContactFields({ contactEmail: 'not-an-email' })).toEqual({
      ok: false,
      error: 'CONTACT EMAIL IS INVALID',
    })
    expect(validateStaffContactFields({ phone: 12345 })).toEqual({
      ok: false,
      error: 'PHONE NUMBER IS INVALID',
    })
  })

  it('enforces max lengths', () => {
    expect(validateStaffContactFields({ phone: '1'.repeat(STAFF_PHONE_MAX + 1) })).toEqual({
      ok: false,
      error: 'PHONE NUMBER IS TOO LONG',
    })
    expect(
      validateStaffContactFields({ contactEmail: `${'a'.repeat(STAFF_CONTACT_EMAIL_MAX)}@x.com` }),
    ).toEqual({ ok: false, error: 'CONTACT EMAIL IS TOO LONG' })
    expect(validateStaffContactFields({ address: 'x'.repeat(STAFF_ADDRESS_MAX + 1) })).toEqual({
      ok: false,
      error: 'ADDRESS IS TOO LONG',
    })
    expect(
      validateStaffContactFields({ emergencyContactName: 'x'.repeat(STAFF_EMERGENCY_NAME_MAX + 1) }),
    ).toEqual({ ok: false, error: 'EMERGENCY CONTACT NAME IS TOO LONG' })
    expect(
      validateStaffContactFields({
        emergencyContactRelationship: 'x'.repeat(STAFF_EMERGENCY_RELATIONSHIP_MAX + 1),
      }),
    ).toEqual({ ok: false, error: 'EMERGENCY CONTACT RELATIONSHIP IS TOO LONG' })
  })
})

describe('suppliedStaffContactFields', () => {
  it('detects present contact keys including empty/null clears', () => {
    expect(
      suppliedStaffContactFields({
        firstName: 'JANE',
        phone: '',
        contactEmail: null,
        address: undefined,
      }),
    ).toEqual(['phone', 'contactEmail'])
    expect(suppliedStaffContactFields({})).toEqual([])
  })
})

describe('stripStaffContactFields', () => {
  it('removes every contact field and keeps the rest', () => {
    const row = {
      id: 's1',
      firstName: 'JANE',
      phone: '021 555 0100',
      contactEmail: 'staff@example.com',
      address: '12 TEST ST',
      emergencyContactName: 'SAM',
      emergencyContactPhone: '021 555 0101',
      emergencyContactRelationship: 'PARTNER',
      email: 'login@example.com',
    }
    const stripped = stripStaffContactFields(row)
    expect(stripped).toEqual({ id: 's1', firstName: 'JANE', email: 'login@example.com' })
    for (const key of [
      'phone',
      'contactEmail',
      'address',
      'emergencyContactName',
      'emergencyContactPhone',
      'emergencyContactRelationship',
    ]) {
      expect(stripped).not.toHaveProperty(key)
    }
  })
})

describe('telHref', () => {
  it('strips everything outside [0-9+] and rejects digit-less input', () => {
    expect(telHref('+64 (21) 555-0100')).toBe('tel:+64215550100')
    expect(telHref('021 555 0100')).toBe('tel:0215550100')
    expect(telHref('<script>alert(1)</script>021')).toBe('tel:1021')
    expect(telHref('call-me')).toBeNull()
    expect(telHref('')).toBeNull()
    expect(telHref(null)).toBeNull()
    expect(telHref(undefined)).toBeNull()
  })
})
