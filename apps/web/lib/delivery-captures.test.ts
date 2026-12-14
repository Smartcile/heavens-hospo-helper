import { describe, expect, it } from 'vitest'
import {
  DELIVERY_CAPTURE_MAX_PHOTOS,
  captureDismissError,
  capturePhotoDayKey,
  capturePhotoExtension,
  captureStatusLabel,
  canReviewDeliveryCapture,
  deliveryCapturePhotoError,
  deliveryCapturePhotoUrl,
  deliveryCapturePhotosError,
  deliveryCaptureStoragePath,
  deliveryEvidenceContentType,
  deliveryEvidencePhotoUrl,
  normaliseCaptureNote,
  normaliseCaptureSupplierName,
} from './delivery-captures'

const jpeg = { type: 'image/jpeg', size: 1024 }

describe('delivery capture photo rules', () => {
  it('accepts JPEG/PNG/WEBP/HEIC and rejects anything else', () => {
    expect(deliveryCapturePhotoError(jpeg)).toBeNull()
    expect(deliveryCapturePhotoError({ type: 'image/png', size: 10 })).toBeNull()
    expect(deliveryCapturePhotoError({ type: 'image/webp', size: 10 })).toBeNull()
    expect(deliveryCapturePhotoError({ type: 'image/heic', size: 10 })).toBeNull()
    expect(deliveryCapturePhotoError({ type: 'application/pdf', size: 10 })).toEqual({
      status: 400,
      error: 'PHOTOS MUST BE JPEG, PNG, WEBP OR HEIC',
    })
    expect(deliveryCapturePhotoError({ type: 'image/svg+xml', size: 10 })).not.toBeNull()
  })

  it('rejects an empty or oversized photo', () => {
    expect(deliveryCapturePhotoError({ type: 'image/jpeg', size: 0 })).toEqual({
      status: 400,
      error: 'A PHOTO IS EMPTY',
    })
    expect(deliveryCapturePhotoError({ type: 'image/jpeg', size: 25 * 1024 * 1024 + 1 })).toEqual({
      status: 413,
      error: 'PHOTO IS TOO LARGE (MAX 25MB)',
    })
  })

  it('requires at least one photo and caps the batch', () => {
    expect(deliveryCapturePhotosError([])).toEqual({ status: 400, error: 'TAKE AT LEAST ONE PHOTO' })
    expect(deliveryCapturePhotosError([jpeg, jpeg])).toBeNull()
    const tooMany = Array.from({ length: DELIVERY_CAPTURE_MAX_PHOTOS + 1 }, () => jpeg)
    expect(deliveryCapturePhotosError(tooMany)).toEqual({
      status: 400,
      error: `UP TO ${DELIVERY_CAPTURE_MAX_PHOTOS} PHOTOS AT A TIME`,
    })
    expect(deliveryCapturePhotosError([jpeg, { type: 'text/plain', size: 10 }])?.status).toBe(400)
  })

  it('derives a safe extension from the declared image type', () => {
    expect(capturePhotoExtension('image/jpeg')).toBe('jpg')
    expect(capturePhotoExtension('image/png')).toBe('png')
    expect(capturePhotoExtension('image/webp')).toBe('webp')
    expect(capturePhotoExtension('image/heic')).toBe('heic')
    expect(capturePhotoExtension('application/octet-stream')).toBe('jpg')
  })
})

describe('delivery capture storage paths', () => {
  it('stores under delivery-captures/<venue>/<YYYY-MM-DD>/', () => {
    const capturedAt = new Date('2026-12-15T03:04:05Z')
    expect(capturePhotoDayKey(capturedAt)).toBe('2026-12-15')
    expect(deliveryCaptureStoragePath('v1', capturedAt, 'abc.jpg')).toBe(
      'delivery-captures/v1/2026-12-15/abc.jpg',
    )
  })

  it('never exposes a public /api/upload URL for evidence', () => {
    expect(deliveryCapturePhotoUrl('c1', 0, 'worker')).toBe('/api/worker/delivery-captures/c1/photos/0')
    expect(deliveryCapturePhotoUrl('c1', 2, 'admin')).toBe('/api/admin/delivery-captures/c1/photos/2')
    expect(deliveryEvidencePhotoUrl('d1', 1, 'admin')).toBe('/api/admin/deliveries/d1/photos/1')
    for (const url of [
      deliveryCapturePhotoUrl('c1', 0),
      deliveryEvidencePhotoUrl('d1', 0),
    ]) {
      expect(url).not.toContain('/api/upload')
    }
  })

  it('serves content types from the stored extension', () => {
    expect(deliveryEvidenceContentType('delivery-captures/v1/2026-12-15/a.jpg')).toBe('image/jpeg')
    expect(deliveryEvidenceContentType('delivery-captures/v1/2026-12-15/a.png')).toBe('image/png')
    expect(deliveryEvidenceContentType('delivery-captures/v1/2026-12-15/a.webp')).toBe('image/webp')
    expect(deliveryEvidenceContentType('delivery-captures/v1/2026-12-15/a.heic')).toBe('image/heic')
  })
})

describe('delivery capture input + transitions', () => {
  it('normalises the note and supplier name (ALL CAPS)', () => {
    expect(normaliseCaptureNote('  three boxes, one crushed  ')).toBe('three boxes, one crushed')
    expect(normaliseCaptureNote('   ')).toBeNull()
    expect(normaliseCaptureNote(null)).toBeNull()
    expect(normaliseCaptureSupplierName('  bidfood   nz ')).toBe('BIDFOOD NZ')
    expect(normaliseCaptureSupplierName('')).toBeNull()
    expect(normaliseCaptureSupplierName(42)).toBeNull()
    expect(normaliseCaptureNote('x'.repeat(2000))?.length).toBe(1000)
  })

  it('only a PENDING capture can be reviewed', () => {
    expect(canReviewDeliveryCapture('PENDING')).toBe(true)
    expect(canReviewDeliveryCapture('COMPLETED')).toBe(false)
    expect(canReviewDeliveryCapture('DISMISSED')).toBe(false)
  })

  it('requires a reason to dismiss and labels statuses', () => {
    expect(captureDismissError('')).toBe('A REASON IS REQUIRED')
    expect(captureDismissError('   ')).toBe('A REASON IS REQUIRED')
    expect(captureDismissError(undefined)).toBe('A REASON IS REQUIRED')
    expect(captureDismissError('DUPLICATE LOG')).toBeNull()
    expect(captureStatusLabel('PENDING')).toBe('PENDING')
    expect(captureStatusLabel('COMPLETED')).toBe('COMPLETED')
    expect(captureStatusLabel('DISMISSED')).toBe('DISMISSED')
    expect(captureStatusLabel('WHATEVER')).toBe('PENDING')
  })
})
