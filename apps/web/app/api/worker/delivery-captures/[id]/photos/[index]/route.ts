import { NextRequest, NextResponse } from 'next/server'
import { readFile } from 'node:fs/promises'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { deliveryCapturePhotoFile } from '@/lib/delivery-captures.server'

interface Params {
  params: { id: string; index: string }
}

/**
 * GET /api/worker/delivery-captures/[id]/photos/[index]
 *
 * Private delivery evidence. Worker session + venue checked; never cached.
 * The public /api/upload route is deliberately NOT used for these photos.
 */
export async function GET(_req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.deliveries.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const index = Number.parseInt(params.index, 10)
  if (!Number.isInteger(index) || index < 0) {
    return NextResponse.json({ error: 'PHOTO NOT FOUND' }, { status: 404 })
  }

  const found = await deliveryCapturePhotoFile({
    captureId: params.id,
    index,
    venueId: session.venueId,
  })
  if (!found.ok) return NextResponse.json({ error: found.error }, { status: found.status })

  let data: Buffer
  try {
    data = await readFile(found.absolutePath)
  } catch {
    return NextResponse.json({ error: 'PHOTO FILE IS MISSING' }, { status: 404 })
  }

  return new NextResponse(new Uint8Array(data), {
    headers: {
      'Content-Type': found.contentType,
      'Cache-Control': 'private, no-store',
    },
  })
}
