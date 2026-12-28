import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { reportFileBaseName } from '@/lib/food-safety-report'
import { resolveFoodSafetyReportRequest } from '@/lib/food-safety-report-request.server'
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

  const resolved = await resolveFoodSafetyReportRequest(req, session)
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  if (
    !(await staffHasPermission(
      session.user.id,
      resolved.venueId,
      'compliance.records.view',
    ))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const inline = req.nextUrl.searchParams.get('inline') === '1'
  const doc = generateFoodSafetyReportPdf(resolved.model)
  const buffer = Buffer.from(foodSafetyReportPdfToBuffer(doc))
  const filename = `${reportFileBaseName(resolved.scope, resolved.range.from, resolved.range.to, {
    category: resolved.category,
    type: resolved.type,
  })}.pdf`

  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
