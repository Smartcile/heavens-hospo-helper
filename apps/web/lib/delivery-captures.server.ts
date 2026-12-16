// Server half of the photo-only delivery capture (#316) — Prisma + filesystem,
// never imported by a client component.
//
// Photos are stored privately under UPLOAD_PATH/delivery-captures/<venueId>/
// <date>/ and can ONLY be read back through the session-gated photo routes.
// A capture is PENDING until a manager completes the real Delivery (which
// copies the photos onto Delivery.photoUrls) or dismisses it with a reason.

import { mkdir, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { prisma } from '@hospo-ops/db'
import { compressImage } from '@/lib/upload-image.server'
import { resolveWithinRoot, storageRoot } from '@/lib/storage'
import {
  captureDismissError,
  capturePhotoExtension,
  canReviewDeliveryCapture,
  deliveryCaptureStoragePath,
  deliveryEvidenceContentType,
} from './delivery-captures'

export interface SaveCapturePhotoInput {
  file: File
  venueId: string
  capturedAt: Date
  /** Venue timezone so the folder follows the venue's local goods-in day. */
  timeZone?: string | null
}

/**
 * Validate-then-store one capture photo. The caller has already run the pure
 * type/size gate; this writes a compressed copy and returns the
 * storage-relative path recorded on the capture row.
 */
export async function saveDeliveryCapturePhoto({
  file,
  venueId,
  capturedAt,
  timeZone,
}: SaveCapturePhotoInput): Promise<string> {
  const filename = `${randomUUID()}.${capturePhotoExtension(file.type)}`
  const relPath = deliveryCaptureStoragePath(venueId, capturedAt, filename, timeZone)
  const absolutePath = resolveWithinRoot(storageRoot(), relPath)
  if (!absolutePath) throw new Error('INVALID DELIVERY CAPTURE PATH')

  await mkdir(dirname(absolutePath), { recursive: true })
  const stored = await compressImage(Buffer.from(await file.arrayBuffer()))
  await writeFile(absolutePath, stored)
  return relPath
}

export type EvidencePhotoResult =
  | { ok: true; absolutePath: string; contentType: string }
  | { ok: false; status: number; error: string }

function evidencePhoto(paths: string[], index: number): EvidencePhotoResult {
  const relPath = paths[index]
  if (!relPath) return { ok: false, status: 404, error: 'PHOTO NOT FOUND' }
  const absolutePath = resolveWithinRoot(storageRoot(), relPath)
  if (!absolutePath) return { ok: false, status: 404, error: 'PHOTO NOT FOUND' }
  return { ok: true, absolutePath, contentType: deliveryEvidenceContentType(relPath) }
}

/** Resolve one PENDING capture photo, venue-checked. */
export async function deliveryCapturePhotoFile(params: {
  captureId: string
  index: number
  venueId: string
}): Promise<EvidencePhotoResult> {
  const capture = await prisma.deliveryCapture.findFirst({
    where: { id: params.captureId, venueId: params.venueId, deletedAt: null },
    select: { photoUrls: true },
  })
  if (!capture) return { ok: false, status: 404, error: 'CAPTURE NOT FOUND' }
  return evidencePhoto(capture.photoUrls, params.index)
}

/** Resolve one completed-delivery evidence photo, venue-checked. */
export async function deliveryPhotoFile(params: {
  deliveryId: string
  index: number
  venueId: string
}): Promise<EvidencePhotoResult> {
  const delivery = await prisma.delivery.findFirst({
    where: { id: params.deliveryId, venueId: params.venueId, deletedAt: null },
    select: { photoUrls: true },
  })
  if (!delivery) return { ok: false, status: 404, error: 'DELIVERY NOT FOUND' }
  return evidencePhoto(delivery.photoUrls, params.index)
}

export type CaptureReviewResult =
  | { ok: true; capture: { id: string; status: string; deliveryId: string | null } }
  | { ok: false; status: number; error: string }

/**
 * Dismiss a PENDING capture with a mandatory reason. A double review is a 409 —
 * the conditional updateMany closes the race, so a repeated tap never overwrites
 * the first reviewer.
 */
export async function dismissDeliveryCapture(params: {
  id: string
  venueId: string
  reviewerId: string
  reason: unknown
}): Promise<CaptureReviewResult> {
  const reasonError = captureDismissError(params.reason)
  if (reasonError) return { ok: false, status: 400, error: reasonError }

  const capture = await prisma.deliveryCapture.findFirst({
    where: { id: params.id, venueId: params.venueId, deletedAt: null },
    select: { id: true, status: true },
  })
  if (!capture) return { ok: false, status: 404, error: 'CAPTURE NOT FOUND' }
  if (!canReviewDeliveryCapture(capture.status)) {
    return { ok: false, status: 409, error: 'CAPTURE ALREADY REVIEWED' }
  }

  const updated = await prisma.deliveryCapture.updateMany({
    where: { id: params.id, status: 'PENDING', deletedAt: null },
    data: {
      status: 'DISMISSED',
      reviewedById: params.reviewerId,
      reviewedAt: new Date(),
      reviewNote: String(params.reason).trim().slice(0, 1000),
    },
  })
  if (updated.count === 0) return { ok: false, status: 409, error: 'CAPTURE ALREADY REVIEWED' }

  return { ok: true, capture: { id: capture.id, status: 'DISMISSED', deliveryId: null } }
}
