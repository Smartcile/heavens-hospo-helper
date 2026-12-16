import { describe, expect, it } from 'vitest'
import {
  CERTIFICATE_FILE_MAX_BYTES,
  certificateContentType,
  certificateDaysLeft,
  certificateFileError,
  certificateFileType,
  certificateKindLabel,
  certificateStatusLabel,
  certificateStatusVariant,
  certificateSummary,
  describeCertificateDate,
  normaliseSupplierCertificateInput,
  supplierCertificateStatus,
  sortCertificatesByExpiry,
} from './supplier-certificates'

const TODAY = '2026-12-15'

describe('supplier certificate expiry status', () => {
  it('boundaries: EXPIRED, EXPIRES_TODAY, EXPIRING, VALID, NO_EXPIRY', () => {
    expect(supplierCertificateStatus({ expiresOn: '2026-12-14', reminderDays: 30, today: TODAY })).toBe('EXPIRED')
    expect(supplierCertificateStatus({ expiresOn: '2026-12-15', reminderDays: 30, today: TODAY })).toBe('EXPIRES_TODAY')
    expect(supplierCertificateStatus({ expiresOn: '2027-01-14', reminderDays: 30, today: TODAY })).toBe('EXPIRING')
    expect(supplierCertificateStatus({ expiresOn: '2027-01-15', reminderDays: 30, today: TODAY })).toBe('VALID')
    expect(supplierCertificateStatus({ expiresOn: null, reminderDays: 30, today: TODAY })).toBe('NO_EXPIRY')
  })

  it('days left and labels/variants', () => {
    expect(certificateDaysLeft('2026-12-20', TODAY)).toBe(5)
    expect(certificateDaysLeft(null, TODAY)).toBeNull()
    expect(certificateStatusLabel('EXPIRES_TODAY')).toBe('EXPIRES TODAY')
    expect(certificateStatusLabel('NO_EXPIRY')).toBe('NO EXPIRY')
    expect(certificateStatusVariant('EXPIRED')).toBe('danger')
    expect(certificateStatusVariant('EXPIRING')).toBe('warning')
    expect(certificateStatusVariant('VALID')).toBe('success')
    expect(certificateStatusVariant('NO_EXPIRY')).toBe('default')
    expect(describeCertificateDate('2026-12-15')).toBe('15-12-2026')
    expect(describeCertificateDate(null)).toBe('—')
  })

  it('summarises and sorts by expiry', () => {
    const summary = certificateSummary([
      { status: 'EXPIRED' },
      { status: 'EXPIRES_TODAY' },
      { status: 'EXPIRING' },
      { status: 'VALID' },
      { status: 'NO_EXPIRY' },
    ])
    expect(summary).toEqual({
      total: 5,
      expired: 1,
      expiresToday: 1,
      expiring: 1,
      valid: 1,
      noExpiry: 1,
      needsAttention: 3,
    })
    const sorted = sortCertificatesByExpiry([
      { id: 'none', expiresOn: null },
      { id: 'later', expiresOn: '2027-05-01' },
      { id: 'soon', expiresOn: '2026-12-20' },
    ])
    expect(sorted.map((c) => c.id)).toEqual(['soon', 'later', 'none'])
  })

  it('labels kinds', () => {
    expect(certificateKindLabel('FOOD_REGISTRATION')).toBe('FOOD REGISTRATION')
    expect(certificateKindLabel('BOGUS')).toBe('OTHER')
  })
})

describe('normaliseSupplierCertificateInput', () => {
  it('requires supplier and title and validates kind/dates/url', () => {
    expect(normaliseSupplierCertificateInput({}).ok).toBe(false)
    expect(normaliseSupplierCertificateInput({ supplierId: 's1', title: 'CERT', kind: 'NOPE' }).ok).toBe(false)
    expect(normaliseSupplierCertificateInput({ supplierId: 's1', kind: 'OTHER' }).ok).toBe(false)
    expect(normaliseSupplierCertificateInput({ supplierId: 's1', title: 'CERT', issuedOn: '2026-02-31' }).ok).toBe(false)
    expect(normaliseSupplierCertificateInput({ supplierId: 's1', title: 'CERT', issuedOn: '2026-06-01', expiresOn: '2026-05-01' }).ok).toBe(false)
    expect(normaliseSupplierCertificateInput({ supplierId: 's1', title: 'CERT', sourceUrl: 'ftp://x' }).ok).toBe(false)
  })

  it('normalises a valid certificate with defaults', () => {
    const res = normaliseSupplierCertificateInput({
      supplierId: ' s1 ',
      kind: 'food_registration',
      title: '  MPI REGISTRATION ',
      reference: ' FIMP1 ',
      issuedOn: '2026-01-01',
      expiresOn: '2027-08-02',
      reminderDays: '999',
      notes: 'NOTE',
      sourceUrl: 'https://mpi.example/register',
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.value).toEqual({
      supplierId: 's1',
      kind: 'FOOD_REGISTRATION',
      title: 'MPI REGISTRATION',
      reference: 'FIMP1',
      issuedOn: '2026-01-01',
      expiresOn: '2027-08-02',
      reminderDays: 365,
      notes: 'NOTE',
      sourceUrl: 'https://mpi.example/register',
    })
    const defaults = normaliseSupplierCertificateInput({ supplierId: 's1', title: 'T', kind: '' })
    expect(defaults.ok && defaults.value.kind).toBe('OTHER')
    expect(defaults.ok && defaults.value.reminderDays).toBe(30)
  })
})

describe('certificate file validation', () => {
  it('accepts PDF, JPG, PNG and WEBP by mime or extension', () => {
    expect(certificateFileType({ name: 'c.pdf', type: 'application/pdf' })).toBe('pdf')
    expect(certificateFileType({ name: 'c.jpg', type: '' })).toBe('jpg')
    expect(certificateFileType({ name: 'c.PNG', type: 'image/png' })).toBe('png')
    expect(certificateFileType({ name: 'c.webp', type: 'image/webp' })).toBe('webp')
    expect(certificateFileType({ name: 'c.txt', type: 'text/plain' })).toBeNull()
    expect(certificateFileError({ name: 'c.jpg', type: 'image/jpeg', size: 100 })).toBeNull()
  })

  it('rejects bad type, empty and oversized files', () => {
    expect(certificateFileError({ name: 'c.exe', type: '', size: 10 })).toContain('PDF, JPG, PNG OR WEBP')
    expect(certificateFileError({ name: 'c.pdf', type: 'application/pdf', size: 0 })).toContain('EMPTY')
    expect(certificateFileError({ name: 'c.pdf', type: 'application/pdf', size: CERTIFICATE_FILE_MAX_BYTES + 1 })).toContain('TOO LARGE')
    expect(certificateFileError({ name: 'c.pdf', type: 'application/pdf', size: CERTIFICATE_FILE_MAX_BYTES })).toBeNull()
  })

  it('maps content types from the stored extension', () => {
    expect(certificateContentType('/uploads/x/file.pdf')).toBe('application/pdf')
    expect(certificateContentType('/uploads/x/file.JPG')).toBe('image/jpeg')
    expect(certificateContentType('/uploads/x/file.png')).toBe('image/png')
    expect(certificateContentType('/uploads/x/file.webp')).toBe('image/webp')
    expect(certificateContentType('/uploads/x/file.bin')).toBe('application/octet-stream')
  })
})
