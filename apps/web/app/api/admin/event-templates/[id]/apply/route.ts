import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { createEventFromTemplate } from '@/lib/events.server'
import { loadBlockLibrary } from '@/lib/beo-block-defs.server'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { resolveEventCustomerId } from '@/lib/customer-link.server'

type Params = { params: { id: string } }

/**
 * POST /api/admin/event-templates/[id]/apply — create an event from a template.
 * Body: { venueId?, name, eventDate, eventType?, guestCount?, diningStyle?,
 *         contactName?, contactEmail?, contactPhone? }.
 */
export async function POST(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.events.create')
  if (denied) return denied

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'events.events.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const scopedVenueId = scoped.venueId

  const name = String(body.name ?? '').trim()
  if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })
  const rawDate = String(body.eventDate ?? '')
  const eventDate = new Date(`${rawDate}T00:00:00Z`)
  if (!rawDate || Number.isNaN(eventDate.getTime())) {
    return NextResponse.json({ error: 'Event date is required' }, { status: 400 })
  }

  const library = await loadBlockLibrary(scopedVenueId)
  const customerId = await resolveEventCustomerId(scopedVenueId, {
    contactName: (body.contactName as string | undefined) ?? null,
    contactEmail: (body.contactEmail as string | undefined) ?? null,
    contactPhone: (body.contactPhone as string | undefined) ?? null,
  })
  const event = await createEventFromTemplate(
    params.id,
    scopedVenueId,
    {
      name,
      eventDate,
      eventType: (body.eventType as string | undefined) ?? null,
      guestCount: body.guestCount == null ? null : Number(body.guestCount),
      diningStyle: (body.diningStyle as string | undefined) ?? null,
      contactName: (body.contactName as string | undefined) ?? null,
      contactEmail: (body.contactEmail as string | undefined) ?? null,
      contactPhone: (body.contactPhone as string | undefined) ?? null,
      customerId,
    },
    library,
  )
  if (!event) return NextResponse.json({ error: 'Template not found' }, { status: 404 })

  return NextResponse.json(event, { status: 201 })
}
