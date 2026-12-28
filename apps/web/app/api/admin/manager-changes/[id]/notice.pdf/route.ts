import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  getManagerChange,
  managerChangeTodayForVenue,
  venueHolidayKeys,
  type ManagerChangeDetail,
} from '@/lib/manager-changes.server'
import {
  buildManagementChangeNoticeData,
  missingManagementChangeFields,
  noticePdfFilename,
} from '@/lib/management-change-pdf'
import {
  generateManagementChangeNoticePdf,
  loadManagementChangeFormVenue,
} from '@/lib/management-change-pdf.server'

/**
 * GET /api/admin/manager-changes/[id]/notice.pdf?venueId=&inline=1
 *
 * The prefilled council Notice of Management Change PDF (#434). Session +
 * `team.licences.view`, venue-scoped (cross-venue ids 404). The server reads the
 * edit-gated detail (including the private DOB / residential address needed for
 * the s.229 / s.230 sections) and draws it into the PDF only — those values are
 * never logged, returned as JSON or put in the filename. Missing required
 * venue/licence/change fields return 422 `{ error: 'MISSING FORM FIELDS',
 * missing: [labels] }`. Nothing is persisted or uploaded.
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

  const [today, holidays, venueContext] = await Promise.all([
    managerChangeTodayForVenue(scoped.venueId),
    venueHolidayKeys(scoped.venueId),
    loadManagementChangeFormVenue(scoped.venueId),
  ])

  const result = await getManagerChange({
    id: params.id,
    venueId: scoped.venueId,
    today,
    holidays,
    includeSensitive: true,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

  const change = result.change as ManagerChangeDetail
  const data = buildManagementChangeNoticeData({
    venue: venueContext.venue,
    licence: venueContext.licence,
    change,
  })

  const missing = missingManagementChangeFields(data)
  if (missing.length > 0) {
    return NextResponse.json({ error: 'MISSING FORM FIELDS', missing }, { status: 422 })
  }

  const pdf = await generateManagementChangeNoticePdf(data)
  const inline =
    req.nextUrl.searchParams.get('inline') === '1' ||
    req.nextUrl.searchParams.get('inline') === 'true'
  const filename = noticePdfFilename({
    staffName: data.change.staffName,
    effectiveFrom: data.change.effectiveFrom,
  })

  return new NextResponse(new Uint8Array(pdf), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
