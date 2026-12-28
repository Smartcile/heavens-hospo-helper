import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { licenceFileError } from '@/lib/licences'
import { extractPdfText } from '@/lib/pdf-text.server'
import { parseLicenceText } from '@/lib/licence-extract'

/**
 * POST /api/admin/licences/extract?venueId=
 *
 * Read-only helper for the NEW LICENCE form: upload a certificate PDF, extract
 * its text server-side and return the parsed fields for review. Nothing is
 * written to disk or the database — SAVE LICENCE still creates the record.
 */
export async function POST(req: NextRequest) {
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
  // an oversized upload is refused without reading it into memory.
  const problem = licenceFileError({ name: file.name, type: file.type, size: file.size })
  if (problem) return NextResponse.json({ error: problem }, { status: 400 })

  let text = ''
  try {
    const bytes = Buffer.from(await file.arrayBuffer())
    const extracted = await extractPdfText(bytes)
    text = extracted.text
  } catch {
    return NextResponse.json(
      { error: 'COULD NOT READ THE PDF - ENTER THE DETAILS MANUALLY' },
      { status: 422 },
    )
  }

  if (!text.trim()) {
    return NextResponse.json(
      { error: 'NO TEXT WAS FOUND IN THE PDF - ENTER THE DETAILS MANUALLY' },
      { status: 422 },
    )
  }

  return NextResponse.json({ extraction: parseLicenceText(text) })
}
