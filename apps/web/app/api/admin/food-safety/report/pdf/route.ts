import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  isRecordCategory,
  isFoodSafetyRecordType,
  type RecordCategoryId,
  type FoodSafetyRecordType,
} from '@/lib/food-safety-records'
import {
  isReportScope,
  parseReportRange,
  reportFileBaseName,
  todayKeyForTimezone,
} from '@/lib/food-safety-report'
import { loadFoodSafetyReport } from '@/lib/food-safety-report.server'
import {
  foodSafetyReportPdfToBuffer,
  generateFoodSafetyReportPdf,
} from '@/lib/food-safety-report-pdf'

/**
 * GET /api/admin/food-safety/report/pdf?scope=full|category|type|methods|suppliers
 *   &category=&type=&from=&to=&venueId=&inline=1
 *
 * Guarded on compliance.records.view. The supplier section is only included
 * when the caller also holds ops.inventory.view at the venue. Defaults to the
 * last 90 venue-local days; the range is capped at 366 days.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.records.view')
  if (denied) return denied

  const params = req.nextUrl.searchParams
  const scoped = resolveScopedVenueId(session, req, params.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const venueId = scoped.venueId

  const rawScope = (params.get('scope') ?? 'full').trim().toLowerCase()
  if (!isReportScope(rawScope)) {
    return NextResponse.json({ error: 'UNKNOWN REPORT SCOPE' }, { status: 400 })
  }
  const scope = rawScope

  let category: RecordCategoryId | null = null
  if (scope === 'category') {
    const raw = (params.get('category') ?? '').trim().toUpperCase()
    if (!isRecordCategory(raw)) {
      return NextResponse.json({ error: 'CHOOSE A RECORD CATEGORY' }, { status: 400 })
    }
    category = raw
  }

  let type: FoodSafetyRecordType | null = null
  if (scope === 'type') {
    const raw = (params.get('type') ?? '').trim().toUpperCase()
    if (!isFoodSafetyRecordType(raw)) {
      return NextResponse.json({ error: 'CHOOSE A RECORD TYPE' }, { status: 400 })
    }
    type = raw
  }

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { timezone: true },
  })
  const today = todayKeyForTimezone(venue?.timezone)
  const range = parseReportRange({
    from: params.get('from'),
    to: params.get('to'),
    today,
  })
  if (!range.ok) return NextResponse.json({ error: range.error }, { status: 400 })

  const includeSuppliers = await canAccessAtVenue(session, venueId, 'ops.inventory.view')

  const model = await loadFoodSafetyReport({
    venueId,
    from: range.from,
    to: range.to,
    scope,
    category,
    type,
    includeSuppliers,
  })
  const doc = generateFoodSafetyReportPdf(model)
  const buffer = Buffer.from(foodSafetyReportPdfToBuffer(doc))
  const inline = params.get('inline') === '1'
  const filename = `${reportFileBaseName(scope, range.from, range.to, { category, type })}.pdf`

  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
