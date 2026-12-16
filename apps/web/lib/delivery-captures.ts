// Photo-only delivery capture (#316) — the pure, Prisma-free brain.
//
// At goods-in a worker photographs the delivery docket/packing slip and submits
// a PENDING capture. Later a manager enters the real Delivery, which copies the
// photos onto the receipt as H&S evidence. A capture on its own is NEVER a
// delivery: no temperature, verdict or HsAlert exists until the full delivery
// is saved.
//
// The photos are private evidence (they can carry supplier pricing/PII), so
// they live under UPLOAD_PATH/delivery-captures/<venueId>/<date>/ and are served
// only by the session-gated worker/admin photo routes — never /api/upload.

export const DELIVERY_CAPTURE_PHOTO_MAX_BYTES = 25 * 1024 * 1024
export const DELIVERY_CAPTURE_MAX_PHOTOS = 6
export const DELIVERY_CAPTURE_NOTE_MAX = 1000
export const DELIVERY_CAPTURE_SUPPLIER_MAX = 120

const PHOTO_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
}

export interface CapturePhotoInput {
  type: string
  size: number
}

export interface CapturePhotoProblem {
  status: number
  error: string
}

/** One-photo type/size gate — shared by the worker upload route and its tests. */
export function deliveryCapturePhotoError(file: CapturePhotoInput): CapturePhotoProblem | null {
  if (!PHOTO_EXTENSIONS[file.type]) {
    return { status: 400, error: 'PHOTOS MUST BE JPEG, PNG, WEBP OR HEIC' }
  }
  if (file.size <= 0) return { status: 400, error: 'A PHOTO IS EMPTY' }
  if (file.size > DELIVERY_CAPTURE_PHOTO_MAX_BYTES) {
    return { status: 413, error: 'PHOTO IS TOO LARGE (MAX 25MB)' }
  }
  return null
}

/** Whole-capture gate: at least one photo, a bounded count, every photo valid. */
export function deliveryCapturePhotosError(
  files: CapturePhotoInput[],
  max = DELIVERY_CAPTURE_MAX_PHOTOS,
): CapturePhotoProblem | null {
  if (files.length === 0) return { status: 400, error: 'TAKE AT LEAST ONE PHOTO' }
  if (files.length > max) return { status: 400, error: `UP TO ${max} PHOTOS AT A TIME` }
  for (const file of files) {
    const problem = deliveryCapturePhotoError(file)
    if (problem) return problem
  }
  return null
}

/** File extension for a validated image type (the stored name never trusts the client name). */
export function capturePhotoExtension(type: string): string {
  return PHOTO_EXTENSIONS[type] ?? 'jpg'
}

/** Venue-local day folder key (YYYY-MM-DD) for the storage path. */
export function capturePhotoDayKey(capturedAt: Date, timeZone?: string | null): string {
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(capturedAt)
      const part = (type: string) => parts.find((p) => p.type === type)?.value
      const year = part('year')
      const month = part('month')
      const day = part('day')
      if (year && month && day) return `${year}-${month}-${day}`
    } catch {
      // Invalid/unknown time zone — fall back to UTC rather than failing a capture.
    }
  }
  return capturedAt.toISOString().slice(0, 10)
}

/** Storage-relative path under UPLOAD_PATH. Always forward slashes. */
export function deliveryCaptureStoragePath(
  venueId: string,
  capturedAt: Date,
  filename: string,
  timeZone?: string | null,
): string {
  return ['delivery-captures', venueId, capturePhotoDayKey(capturedAt, timeZone), filename].join('/')
}

export type DeliveryEvidenceScope = 'admin' | 'worker'

/**
 * Client-facing row shape for a delivery or capture. The private storage paths
 * never leave the server; the client gets a count and addresses each photo
 * through the authenticated route by id + index.
 */
export function withEvidencePhotoCount<T extends { photoUrls: string[] }>(
  row: T,
): Omit<T, 'photoUrls'> & { photoCount: number } {
  const { photoUrls, ...rest } = row
  return { ...rest, photoCount: photoUrls.length }
}

/**
 * The ONLY way a pending capture photo is addressed — an authenticated,
 * session-gated route. There is deliberately no public /api/upload URL.
 */
export function deliveryCapturePhotoUrl(
  captureId: string,
  index: number,
  scope: DeliveryEvidenceScope = 'admin',
): string {
  return `/api/${scope}/delivery-captures/${encodeURIComponent(captureId)}/photos/${index}`
}

/** The private route for a completed delivery's evidence photos. */
export function deliveryEvidencePhotoUrl(
  deliveryId: string,
  index: number,
  scope: DeliveryEvidenceScope = 'admin',
): string {
  return `/api/${scope}/deliveries/${encodeURIComponent(deliveryId)}/photos/${index}`
}

/** Content type for a stored evidence file (used by the private serving routes). */
export function deliveryEvidenceContentType(relPath: string): string {
  const ext = relPath.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'png') return 'image/png'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'heic') return 'image/heic'
  if (ext === 'heif') return 'image/heif'
  return 'image/jpeg'
}

/** Trimmed, capped note (empty = null). */
export function normaliseCaptureNote(note: unknown): string | null {
  if (typeof note !== 'string') return null
  const trimmed = note.trim()
  return trimmed ? trimmed.slice(0, DELIVERY_CAPTURE_NOTE_MAX) : null
}

/** Free-text supplier label, stored ALL CAPS like every other supplier name. */
export function normaliseCaptureSupplierName(name: unknown): string | null {
  if (typeof name !== 'string') return null
  const trimmed = name.trim().replace(/\s+/g, ' ').toUpperCase()
  return trimmed ? trimmed.slice(0, DELIVERY_CAPTURE_SUPPLIER_MAX) : null
}

/** Only a PENDING capture can be completed or dismissed. */
export function canReviewDeliveryCapture(status: string): boolean {
  return status === 'PENDING'
}

/** DISMISS archives with a reason — never silent. */
export function captureDismissError(reason: unknown): string | null {
  if (typeof reason !== 'string' || reason.trim() === '') return 'A REASON IS REQUIRED'
  return null
}
