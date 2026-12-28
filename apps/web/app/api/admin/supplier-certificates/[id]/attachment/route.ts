import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { certificateFileError } from '@/lib/supplier-certificates'
import {
  removeSupplierCertificateAttachment,
  saveSupplierCertificateAttachment,
} from '@/lib/supplier-certificates.server'

/**
 * POST /api/admin/supplier-certificates/[id]/attachment?venueId=
 * Upload a certificate file (PDF/JPG/PNG/WEBP, 25 MB) to PRIVATE storage under
 * UPLOAD_PATH/supplier-certificates/<venueId>/<id>/ — never the public
 * /api/upload route. Type + size are validated from File metadata BEFORE
 * buffering. DELETE clears the reference and leaves the stored file.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.edit')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const form = await req.formData().catch(() => null)
  const file = form?.get('file')
  if (!form || !(file instanceof File)) {
    return NextResponse.json({ error: 'A FILE IS REQUIRED' }, { status: 400 })
  }

  const problem = certificateFileError({ name: file.name, type: file.type, size: file.size })
  if (problem) return NextResponse.json({ error: problem }, { status: 400 })

  const bytes = new Uint8Array(await file.arrayBuffer())
  const result = await saveSupplierCertificateAttachment({
    id: params.id,
    venueId: scoped.venueId,
    file: { name: file.name, type: file.type, size: bytes.byteLength, bytes },
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ fileName: result.fileName }, { status: 201 })
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.edit')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await removeSupplierCertificateAttachment({ id: params.id, venueId: scoped.venueId })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}
