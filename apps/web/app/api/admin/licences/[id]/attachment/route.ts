import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { licenceFileError } from '@/lib/licences'
import { removeLicenceAttachment, saveLicenceAttachment } from '@/lib/licences.server'

/**
 * POST /api/admin/licences/[id]/attachment?venueId=
 *
 * Upload the certificate PDF. Stored PRIVATELY under UPLOAD_PATH (never the
 * public /api/upload helper); PDF only, 25MB max. DELETE clears the reference
 * and leaves the stored file, matching the guide attachment policy.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.licences.edit')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.licences.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const form = await req.formData().catch(() => null)
  const file = form?.get('file')
  if (!form || !(file instanceof File)) {
    return NextResponse.json({ error: 'A PDF FILE IS REQUIRED' }, { status: 400 })
  }

  // Validate type + size from the File metadata BEFORE buffering the body, so
  // an oversized upload is refused without reading it into memory (the same
  // ordering as the guide attachment route). `file.size` is the authoritative
  // byte count the browser reports.
  const problem = licenceFileError({ name: file.name, type: file.type, size: file.size })
  if (problem) return NextResponse.json({ error: problem }, { status: 400 })

  const bytes = new Uint8Array(await file.arrayBuffer())
  const result = await saveLicenceAttachment({
    id: params.id,
    venueId: scoped.venueId,
    file: { name: file.name, type: file.type, size: bytes.byteLength, bytes },
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ filePath: result.filePath, fileName: result.fileName }, { status: 201 })
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.licences.edit')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.licences.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await removeLicenceAttachment({ id: params.id, venueId: scoped.venueId })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}
