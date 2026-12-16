import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { saveDeliveryCapturePhoto } from '@/lib/delivery-captures.server'
import {
  deliveryCapturePhotosError,
  normaliseCaptureNote,
  normaliseCaptureSupplierName,
  withEvidencePhotoCount,
} from '@/lib/delivery-captures'

function text(form: FormData, key: string): string | null {
  const raw = form.get(key)
  return typeof raw === 'string' ? raw : null
}

/**
 * POST /api/worker/delivery-captures — photo-only goods-in log (#316).
 *
 * multipart: `photos` (1..6 images), optional `supplierId` / `supplierName`,
 * optional `note`. Creates a PENDING DeliveryCapture ONLY — deliberately no
 * Delivery, temperature, verdict or HsAlert. A manager completes the real
 * receipt later from Compliance → DELIVERIES.
 */
export async function POST(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.deliveries.record')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const form = await req.formData()
  const photos = form.getAll('photos').filter((entry): entry is File => entry instanceof File && entry.size > 0)
  const photoError = deliveryCapturePhotosError(photos)
  if (photoError) return NextResponse.json({ error: photoError.error }, { status: photoError.status })

  const supplierId = text(form, 'supplierId')
  const supplier = supplierId
    ? await prisma.supplier.findFirst({
        where: { id: supplierId, venueId: session.venueId, deletedAt: null },
        select: { id: true, name: true },
      })
    : null
  if (supplierId && !supplier) {
    return NextResponse.json({ error: 'SUPPLIER NOT FOUND' }, { status: 422 })
  }

  // One timestamp for the row and the folder so the storage path and the
  // queue agree on the day. The folder follows the venue's local day.
  const capturedAt = new Date()
  const venue = await prisma.venue.findUnique({
    where: { id: session.venueId },
    select: { timezone: true },
  })
  const photoUrls: string[] = []
  try {
    for (const photo of photos) {
      photoUrls.push(
        await saveDeliveryCapturePhoto({
          file: photo,
          venueId: session.venueId,
          capturedAt,
          timeZone: venue?.timezone ?? null,
        }),
      )
    }
  } catch {
    return NextResponse.json({ error: 'PHOTO COULD NOT BE SAVED' }, { status: 500 })
  }

  const capture = await prisma.deliveryCapture.create({
    data: {
      venueId: session.venueId,
      staffId: session.staffId,
      capturedAt,
      supplierId: supplier?.id ?? null,
      supplierName: supplier?.name ?? normaliseCaptureSupplierName(text(form, 'supplierName')),
      note: normaliseCaptureNote(text(form, 'note')),
      photoUrls,
      status: 'PENDING',
    },
  })

  return NextResponse.json(withEvidencePhotoCount(capture), { status: 201 })
}
