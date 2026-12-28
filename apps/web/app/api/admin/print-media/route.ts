import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { savePrintMediaUpload } from '@/lib/print-media.server'

/**
 * POST /api/admin/print-media — gated upload endpoint for A5 advert images and
 * venue print-branding logos. Raster PNG/JPEG/WEBP only; sharp-normalised and
 * stored under UPLOAD_PATH. SVG and remote URLs are rejected.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.issue')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.issue'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const form = await req.formData().catch(() => null)
  const file = form?.get('file') as File | null
  if (!file) return NextResponse.json({ error: 'NO FILE PROVIDED' }, { status: 400 })
  if (file.type && (!file.type.startsWith('image/') || /svg/i.test(file.type))) {
    return NextResponse.json({ error: 'ONLY PNG, JPEG OR WEBP IMAGES ARE ALLOWED' }, { status: 422 })
  }
  if (file.size > 10 * 1024 * 1024) {
    return NextResponse.json({ error: 'IMAGE IS TOO LARGE (MAX 10MB)' }, { status: 413 })
  }

  const saved = await savePrintMediaUpload(file)
  if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: saved.status })
  return NextResponse.json({ file: saved.file, url: saved.url }, { status: 201 })
}
