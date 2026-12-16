import { describe, expect, it } from 'vitest'
import { ftpClaimAdminView, ftpTypeAdminView } from './ftp-admin-views'

const TYPE = {
  id: 't1',
  venueId: 'SRC',
  name: 'RAYC',
  windowLabel: null,
  durationMinutes: 240,
  claimUrl: 'https://vpermit.example/claim?code=SECRET',
  claimCode: 'SECRET',
  contactName: 'TEST',
  contactEmail: 'test@example.com',
  contactPhone: null,
  useContactEmail: true,
  useContactPhone: true,
  logPlates: true,
  plateRemovalRequiresPin: false,
  showOnKiosk: true,
  adminPinEnabled: true,
  adminPinHash: 'hash',
  adminPinHint: '12',
  credentialMode: 'MEMBER',
  kioskPinHash: 'hash',
  kioskPinHint: '34',
  availableFrom: null,
  availableUntil: null,
  slotLimit: null,
  guestEntryEnabled: true,
  guestEntryLabel: null,
  guestEntryPinHash: 'hash',
  guestEntryPinHint: '56',
  guestPlateLimitEnabled: false,
  guestPlateLimit: null,
  healthCheckMode: 'BROWSER',
  healthPlate: 'STELLA',
  lastCheckAt: null,
  lastCheckOk: null,
  lastCheckMessage: null,
  sortOrder: 0,
  isActive: true,
  notes: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
} as unknown as Parameters<typeof ftpTypeAdminView>[0]

const CLAIM = {
  id: 'c1',
  typeId: 't1',
  typeName: 'RAYC',
  memberId: null,
  membershipNumber: null,
  credentialKind: 'MEMBER',
  licensePlate: 'ABC123',
  contactName: null,
  contactEmail: null,
  contactPhone: null,
  claimCode: 'CLAIM-SECRET',
  status: 'CONFIRMED',
  message: 'OK',
  httpStatus: 200,
  validFrom: null,
  validUntil: null,
  locations: null,
  confirmationText: null,
  evidencePdfPath: null,
  evidenceImagePath: null,
  evidenceHtmlPath: null,
  durationMs: null,
  note: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
  venueId: 'SRC',
  member: null,
  type: null,
  venue: null,
} as unknown as Parameters<typeof ftpClaimAdminView>[0]

describe('ftp admin view redaction (#424)', () => {
  it('returns the full owner view by default', () => {
    const view = ftpTypeAdminView(TYPE)
    expect(view.claimUrl).toBe(TYPE.claimUrl)
    expect(view.claimCode).toBe('SECRET')
    expect(view.adminPinHint).toBe('12')
    expect(view.kioskPinHint).toBe('34')
    expect(view.guestEntryPinHint).toBe('56')
    expect(ftpClaimAdminView(CLAIM).claimCode).toBe('CLAIM-SECRET')
  })

  it('redacts claimUrl, claimCode and PIN hints for a shared receiver', () => {
    const view = ftpTypeAdminView(TYPE, undefined, undefined, undefined, null, {
      redactSecrets: true,
    })
    expect(view.claimUrl).toBeNull()
    expect(view.claimCode).toBeNull()
    expect(view.adminPinHint).toBeNull()
    expect(view.kioskPinHint).toBeNull()
    expect(view.guestEntryPinHint).toBeNull()
    // Presence booleans stay so the admin UI can still explain the config.
    expect(view.adminPinSet).toBe(true)
    expect(view.kioskPinSet).toBe(true)
    expect(view.guestEntryPinSet).toBe(true)
    expect(ftpClaimAdminView(CLAIM, { redactSecrets: true }).claimCode).toBeNull()
  })
})
