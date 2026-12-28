import { NextRequest, NextResponse } from 'next/server'
import { readFile } from 'fs/promises'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { getManagerVenueId, getAccessibleVenueIds } from '@/lib/venue-scope'
import {
  findIvvyBeo,
  ivvyBeoAbsolutePath,
  ivvyBookingInVenue,
} from '@/lib/ivvy.server'

// Serve one cached BEO privately. `?inline=1` is what the in-app PDF viewer and
// the print iframe request; the default is an attachment.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.events.view')
  if (denied) return denied

  const beo = await findIvvyBeo(params.id)
  if (!beo) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const managerVenue = getManagerVenueId(session, req)
  if (managerVenue && !(await ivvyBookingInVenue(managerVenue, beo.ivvyBookingId))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!managerVenue && !getAccessibleVenueIds(session).includes(beo.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, beo.venueId, 'events.events.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const absPath = ivvyBeoAbsolutePath(beo)
  if (!absPath) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  let file: Buffer
  try {
    file = await readFile(absPath)
  } catch {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const inline = req.nextUrl.searchParams.get('inline') === '1'
  const filename = beo.filename.replace(/["\\\r\n]/g, '_')

  return new NextResponse(new Uint8Array(file), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
