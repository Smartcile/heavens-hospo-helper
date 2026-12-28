import { NextRequest, NextResponse } from 'next/server'
import { readFile } from 'node:fs/promises'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { venueLicenceFileForDownload } from '@/lib/venue-licences.server'

/**
 * GET /api/admin/venue-licences/[id]/file?venueId=&inline=1
 *
 * The ONLY way a venue licence PDF is served. Session + `team.licences.view`
 * gated, venue-scoped (the row must be recorded at the acting venue) and never
 * cached (`Cache-Control: private, no-store`). `?inline=1` for the in-app
 * viewer; the default is a download. The public /api/upload route is never used.
 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.licences.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.licences.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const found = await venueLicenceFileForDownload({
    id: params.id,
    venueId: scoped.venueId,
  })
  if (!found.ok) return NextResponse.json({ error: found.error }, { status: found.status })

  let data: Buffer
  try {
    data = await readFile(found.absolutePath)
  } catch {
    return NextResponse.json({ error: 'CERTIFICATE FILE IS MISSING' }, { status: 404 })
  }

  const inline = req.nextUrl.searchParams.get('inline') === '1'
  const safeName =
    found.fileName.replace(/[^a-z0-9._ -]/gi, '_') || `venue-licence-${params.id}.pdf`
  return new NextResponse(new Uint8Array(data), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
