import { NextRequest, NextResponse } from 'next/server'
import { readFile } from 'node:fs/promises'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { deliveryCapturePhotoFile } from '@/lib/delivery-captures.server'

interface Params {
  params: { id: string; index: string }
}

/**
 * GET /api/admin/delivery-captures/[id]/photos/[index]?venueId=
 *
 * Private capture evidence for the PENDING CAPTURES queue. Session +
 * `compliance.deliveries.view`, venue-scoped (`Cache-Control: private, no-store`).
 * Never the public /api/upload route.
 */
export async function GET(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.deliveries.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'compliance.deliveries.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const index = Number.parseInt(params.index, 10)
  if (!Number.isInteger(index) || index < 0) {
    return NextResponse.json({ error: 'PHOTO NOT FOUND' }, { status: 404 })
  }

  const found = await deliveryCapturePhotoFile({
    captureId: params.id,
    index,
    venueId: scoped.venueId,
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
