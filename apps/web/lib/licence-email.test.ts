import { describe, expect, it } from 'vitest'
import {
  buildLicenceNotificationEmail,
  parseLicenceNotificationEmail,
} from './licence-email'

const LICENCE = {
  staffName: 'JANE DOE',
  typeName: 'DUTY MANAGER CERTIFICATE',
  licenceNumber: 'DM-2026/00417',
  issuedOn: '2026-06-05',
  expiresOn: '2027-06-05',
}

const VENUE = { name: 'TEST VENUE', address: '1 Example Street, Auckland' }

describe('buildLicenceNotificationEmail', () => {
  it('builds a DLC template with holder, type, number, dates and venue details', () => {
    const email = buildLicenceNotificationEmail({
      recipient: 'DLC',
      licence: LICENCE,
      venue: VENUE,
      recipientEmail: 'dlc@example.org',
    })
    expect(email.to).toBe('dlc@example.org')
    expect(email.subject).toBe('DLC notification: JANE DOE — DUTY MANAGER CERTIFICATE')
    expect(email.body).toContain('To: DISTRICT LICENSING COMMITTEE (DLC)')
    expect(email.body).toContain('Holder: JANE DOE')
    expect(email.body).toContain('Licence type: DUTY MANAGER CERTIFICATE')
    expect(email.body).toContain('Licence number: DM-2026/00417')
    expect(email.body).toContain('Issued: 05-06-2026')
    expect(email.body).toContain('Expires: 05-06-2027')
    expect(email.body).toContain('Venue: TEST VENUE')
    expect(email.body).toContain('Address: 1 Example Street, Auckland')
    expect(email.mailto).toBe(
      `mailto:dlc@example.org?subject=${encodeURIComponent(email.subject)}&body=${encodeURIComponent(email.body)}`,
    )
  })

  it('builds a POLICE template addressed to New Zealand Police', () => {
    const email = buildLicenceNotificationEmail({
      recipient: 'POLICE',
      licence: LICENCE,
      venue: VENUE,
      recipientEmail: 'police@example.org',
    })
    expect(email.to).toBe('police@example.org')
    expect(email.subject).toBe('POLICE notification: JANE DOE — DUTY MANAGER CERTIFICATE')
    expect(email.body).toContain('To: NEW ZEALAND POLICE')
    expect(email.mailto).toContain('mailto:police@example.org?subject=')
  })

  it('does not invent missing fields', () => {
    const email = buildLicenceNotificationEmail({
      recipient: 'DLC',
      licence: { staffName: 'JANE DOE' },
      venue: {},
      recipientEmail: null,
    })
    expect(email.subject).toBe('DLC notification: JANE DOE — Licence')
    expect(email.body).toContain('Holder: JANE DOE')
    expect(email.body).not.toContain('Licence type:')
    expect(email.body).not.toContain('Licence number:')
    expect(email.body).not.toContain('Issued:')
    expect(email.body).not.toContain('Expires:')
    expect(email.body).not.toContain('Venue:')
    expect(email.body).not.toContain('Address:')
    expect(email.to).toBeNull()
    expect(email.mailto).toBeNull()
  })

  it('leaves mailto null when no recipient email is configured and trims the address', () => {
    const noRecipient = buildLicenceNotificationEmail({
      recipient: 'DLC',
      licence: LICENCE,
      venue: VENUE,
      recipientEmail: '   ',
    })
    expect(noRecipient.to).toBeNull()
    expect(noRecipient.mailto).toBeNull()

    const trimmed = buildLicenceNotificationEmail({
      recipient: 'DLC',
      licence: LICENCE,
      venue: VENUE,
      recipientEmail: '  dlc@example.org  ',
    })
    expect(trimmed.to).toBe('dlc@example.org')
    expect(trimmed.mailto?.startsWith('mailto:dlc@example.org?subject=')).toBe(true)
  })

  it('omits the holder from the subject when blank', () => {
    const email = buildLicenceNotificationEmail({
      recipient: 'DLC',
      licence: { typeName: 'LCQ' },
      venue: VENUE,
      recipientEmail: null,
    })
    expect(email.subject).toBe('DLC notification: LCQ')
  })
})

describe('parseLicenceNotificationEmail', () => {
  it('clears on blank/null and trims a valid address', () => {
    expect(parseLicenceNotificationEmail(null)).toEqual({ ok: true, value: null })
    expect(parseLicenceNotificationEmail('   ')).toEqual({ ok: true, value: null })
    expect(parseLicenceNotificationEmail('  a@b.co.nz ')).toEqual({ ok: true, value: 'a@b.co.nz' })
  })

  it('rejects malformed or over-long values', () => {
    for (const bad of ['not-an-email', 'a@b', 'a b@example.com', 42, true, `${'a'.repeat(250)}@b.com`]) {
      expect(parseLicenceNotificationEmail(bad)).toEqual({ ok: false })
    }
  })
})
