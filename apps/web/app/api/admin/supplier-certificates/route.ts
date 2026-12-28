import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { isCertificateStatus } from '@/lib/supplier-certificates'
import {
  certificateTodayForVenue,
  createSupplierCertificate,
  listSupplierCertificates,
} from '@/lib/supplier-certificates.server'

/**
 * GET /api/admin/supplier-certificates?venueId=&supplierId=&status=
 * Live certificates for one venue with expiry status, summary and the supplier
 * register summary. Certificates are gated on the inventory/supplier grants
 * (they live with the supplier).
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const supplierId = (req.nextUrl.searchParams.get('supplierId') ?? '').trim() || undefined
  const rawStatus = (req.nextUrl.searchParams.get('status') ?? '').trim().toUpperCase()
  const status = isCertificateStatus(rawStatus) ? rawStatus : undefined

  const [today, canEdit] = await Promise.all([
    certificateTodayForVenue(scoped.venueId),
    canAccess(session, req, 'ops.inventory.edit'),
  ])
  const result = await listSupplierCertificates({
    venueId: scoped.venueId,
    today,
    filters: { supplierId, status },
  })

  return NextResponse.json({
    items: result.items,
    summary: result.summary,
    suppliers: result.suppliers,
    canEdit,
    today,
  })
}

/** POST /api/admin/supplier-certificates — create a certificate (metadata; files upload later). */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const scoped = resolveScopedVenueId(session, req, typeof body.venueId === 'string' ? body.venueId : null)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const today = await certificateTodayForVenue(scoped.venueId)
  const result = await createSupplierCertificate({
    venueId: scoped.venueId,
    input: body,
    actorId: session.user.id,
    today,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ certificate: result.certificate }, { status: 201 })
}
