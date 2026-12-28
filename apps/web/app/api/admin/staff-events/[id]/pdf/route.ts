import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { sanitisePdfFilename } from '@/lib/pdf-actions'
import { generateStaffEventAttendancePdf, staffEventPdfToBuffer } from '@/lib/staff-event-pdf'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

interface Params {
  params: { id: string }
}

function managerBlocked(session: { user: { venueId: string } }, venueId: string): boolean {
  return !sessionCanAccessVenue(session, venueId)
}

/** Resolve audience target names for the report header (purged targets degrade). */
async function audienceLabels(
  venueId: string,
  audiences: { kind: string; targetId: string }[],
): Promise<string[]> {
  if (audiences.length === 0) return []
  const idsFor = (kind: string) => audiences.filter((a) => a.kind === kind).map((a) => a.targetId)
  const departmentIds = idsFor('DEPARTMENT')
  const sectionIds = idsFor('SECTION')
  const positionIds = idsFor('POSITION')

  const [departments, sections, positions] = await Promise.all([
    departmentIds.length
      ? prisma.department.findMany({ where: { id: { in: departmentIds }, venueId, deletedAt: null }, select: { id: true, name: true } })
      : Promise.resolve([]),
    sectionIds.length
      ? prisma.section.findMany({ where: { id: { in: sectionIds }, venueId, deletedAt: null }, select: { id: true, name: true } })
      : Promise.resolve([]),
    positionIds.length
      ? prisma.position.findMany({ where: { id: { in: positionIds }, venueId, deletedAt: null }, select: { id: true, name: true } })
      : Promise.resolve([]),
  ])

  const names = new Map<string, string>()
  for (const row of [...departments, ...sections, ...positions]) names.set(row.id, row.name)

  return audiences.map((a) => `${a.kind}: ${names.get(a.targetId) ?? 'REMOVED'}`)
}

/** GET /api/admin/staff-events/[id]/pdf — attendance sheet (?inline=1 for the viewer). */
export async function GET(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'notices.notices.view')
  if (denied) return denied

  const event = await prisma.staffEvent.findFirst({
    where: { id: params.id, deletedAt: null },
    include: {
      audiences: { select: { kind: true, targetId: true } },
      createdBy: { select: { firstName: true, lastName: true } },
      venue: { select: { name: true, timezone: true } },
      invites: {
        where: { deletedAt: null },
        include: {
          staff: {
            select: {
              firstName: true,
              lastName: true,
              department: { select: { name: true } },
              // StaffPosition has no deletedAt; a purged Position does.
              positions: {
                where: { position: { deletedAt: null } },
                select: { position: { select: { name: true } } },
              },
            },
          },
        },
        orderBy: [{ staff: { lastName: 'asc' } }],
      },
    },
  })
  if (!event) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })
  if (event.venueId && !(await staffHasPermission(session.user.id, event.venueId, 'notices.notices.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (managerBlocked(session, event.venueId)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const doc = generateStaffEventAttendancePdf({
    venueName: event.venue.name,
    venueTimezone: event.venue.timezone,
    title: event.title,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    allDay: event.allDay,
    location: event.location,
    organiserName: event.createdBy ? `${event.createdBy.firstName} ${event.createdBy.lastName}` : null,
    attendanceRequired: event.attendanceRequired,
    allowMaybe: event.allowMaybe,
    responseDeadline: event.responseDeadline,
    status: event.status,
    audienceLabels: await audienceLabels(event.venueId, event.audiences),
    invites: event.invites.map((invite) => ({
      name: `${invite.staff.firstName} ${invite.staff.lastName}`,
      department: invite.staff.department?.name ?? null,
      positions: invite.staff.positions.map((p) => p.position.name),
      response: invite.response,
      respondedAt: invite.respondedAt,
      reason: invite.reason,
    })),
  })

  const inline = req.nextUrl.searchParams.get('inline') === '1'
  const filename = sanitisePdfFilename(`Staff event attendance - ${event.title}.pdf`)
  return new NextResponse(staffEventPdfToBuffer(doc), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
    },
  })
}
