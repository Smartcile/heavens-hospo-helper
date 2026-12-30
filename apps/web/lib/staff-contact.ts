// Staff directory contact details (#665) — pure, Prisma-free and client-safe.
// One validator + stripper shared by the admin staff routes and UI so the
// contact fields cannot drift between create/update/read.

export const STAFF_CONTACT_FIELDS = [
  'phone',
  'contactEmail',
  'address',
  'emergencyContactName',
  'emergencyContactPhone',
  'emergencyContactRelationship',
] as const

export type StaffContactField = (typeof STAFF_CONTACT_FIELDS)[number]

export const STAFF_PHONE_MAX = 40
export const STAFF_CONTACT_EMAIL_MAX = 254
export const STAFF_ADDRESS_MAX = 300
export const STAFF_EMERGENCY_NAME_MAX = 120
export const STAFF_EMERGENCY_PHONE_MAX = 40
export const STAFF_EMERGENCY_RELATIONSHIP_MAX = 80

const PHONE_PATTERN = /^[0-9+\-()\s]+$/
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function normalisePhone(value: unknown): string | null | 'invalid' {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') return 'invalid'
  const trimmed = value.trim()
  if (!trimmed) return null
  if (!PHONE_PATTERN.test(trimmed)) return 'invalid'
  const digits = trimmed.replace(/\D/g, '')
  if (digits.length < 3) return 'invalid'
  return trimmed
}

export type StaffContactValidation =
  | { ok: true; values: Partial<Record<StaffContactField, string | null>> }
  | { ok: false; error: string }

function hasField(body: Record<string, unknown>, field: StaffContactField): boolean {
  return Object.prototype.hasOwnProperty.call(body, field) && body[field] !== undefined
}

/**
 * Validate the contact fields present in a request body. Omitted fields are
 * left out of `values` (untouched); an empty/blank value normalises to null
 * (clears the stored value). Errors are UPPERCASE user-facing messages.
 */
export function validateStaffContactFields(
  body: Record<string, unknown>,
): StaffContactValidation {
  const values: Partial<Record<StaffContactField, string | null>> = {}

  if (hasField(body, 'phone')) {
    const raw = body.phone
    if (typeof raw !== 'string' && raw !== null) return { ok: false, error: 'PHONE NUMBER IS INVALID' }
    const phone = normalisePhone(raw)
    if (phone === 'invalid') return { ok: false, error: 'PHONE NUMBER IS INVALID' }
    if (phone && phone.length > STAFF_PHONE_MAX) return { ok: false, error: 'PHONE NUMBER IS TOO LONG' }
    values.phone = phone
  }

  if (hasField(body, 'contactEmail')) {
    const raw = body.contactEmail
    if (typeof raw !== 'string' && raw !== null) {
      return { ok: false, error: 'CONTACT EMAIL IS INVALID' }
    }
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    if (!trimmed) {
      values.contactEmail = null
    } else {
      const email = trimmed.toLowerCase()
      if (email.length > STAFF_CONTACT_EMAIL_MAX) {
        return { ok: false, error: 'CONTACT EMAIL IS TOO LONG' }
      }
      if (!EMAIL_PATTERN.test(email)) return { ok: false, error: 'CONTACT EMAIL IS INVALID' }
      values.contactEmail = email
    }
  }

  if (hasField(body, 'address')) {
    const raw = body.address
    if (typeof raw !== 'string' && raw !== null) return { ok: false, error: 'ADDRESS IS INVALID' }
    const address = typeof raw === 'string' ? raw.trim() : ''
    if (address.length > STAFF_ADDRESS_MAX) return { ok: false, error: 'ADDRESS IS TOO LONG' }
    values.address = address || null
  }

  if (hasField(body, 'emergencyContactName')) {
    const raw = body.emergencyContactName
    if (typeof raw !== 'string' && raw !== null) {
      return { ok: false, error: 'EMERGENCY CONTACT NAME IS INVALID' }
    }
    const name = typeof raw === 'string' ? raw.trim() : ''
    if (name.length > STAFF_EMERGENCY_NAME_MAX) {
      return { ok: false, error: 'EMERGENCY CONTACT NAME IS TOO LONG' }
    }
    values.emergencyContactName = name || null
  }

  if (hasField(body, 'emergencyContactPhone')) {
    const raw = body.emergencyContactPhone
    if (typeof raw !== 'string' && raw !== null) {
      return { ok: false, error: 'EMERGENCY CONTACT PHONE IS INVALID' }
    }
    const phone = normalisePhone(raw)
    if (phone === 'invalid') {
      return { ok: false, error: 'EMERGENCY CONTACT PHONE IS INVALID' }
    }
    if (phone && phone.length > STAFF_EMERGENCY_PHONE_MAX) {
      return { ok: false, error: 'EMERGENCY CONTACT PHONE IS TOO LONG' }
    }
    values.emergencyContactPhone = phone
  }

  if (hasField(body, 'emergencyContactRelationship')) {
    const raw = body.emergencyContactRelationship
    if (typeof raw !== 'string' && raw !== null) {
      return { ok: false, error: 'EMERGENCY CONTACT RELATIONSHIP IS INVALID' }
    }
    const relationship = typeof raw === 'string' ? raw.trim() : ''
    if (relationship.length > STAFF_EMERGENCY_RELATIONSHIP_MAX) {
      return { ok: false, error: 'EMERGENCY CONTACT RELATIONSHIP IS TOO LONG' }
    }
    values.emergencyContactRelationship = relationship || null
  }

  return { ok: true, values }
}

/** Contact field names present in the body (even when empty/null = clear). */
export function suppliedStaffContactFields(body: Record<string, unknown>): StaffContactField[] {
  if (!body || typeof body !== 'object') return []
  return STAFF_CONTACT_FIELDS.filter((field) => hasField(body, field))
}

/** Remove contact fields from a staff response when the viewer may not see them. */
export function stripStaffContactFields<T extends Partial<Record<StaffContactField, unknown>>>(
  row: T,
): Omit<T, StaffContactField> {
  const copy = { ...row }
  for (const field of STAFF_CONTACT_FIELDS) delete copy[field]
  return copy
}

/**
 * Build a safe `tel:` href from a stored phone number by stripping everything
 * outside `[0-9+]`. Returns null when no digits remain, so raw stored text is
 * never interpolated into a URL.
 */
export function telHref(phone: string | null | undefined): string | null {
  if (!phone) return null
  const cleaned = phone.replace(/[^0-9+]/g, '')
  return /\d/.test(cleaned) ? `tel:${cleaned}` : null
}
