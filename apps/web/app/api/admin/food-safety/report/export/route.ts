import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import {
  formatFoodSafetyReportCsv,
  formatFoodSafetyReportJson,
  isReportExportFormat,
  reportExportFilename,
} from '@/lib/food-safety-report-export'
import { resolveFoodSafetyReportRequest } from '@/lib/food-safety-report-request.server'

/**
 * GET /api/admin/food-safety/report/export?format=csv|json
 *   &scope=full|category|type|methods|suppliers&category=&type=&from=&to=&venueId=
 *
 * Guarded on compliance.records.view and the same venue/range/supplier gating
 * as the PDF report route. CSV is a flat table per scope with a UTF-8 BOM for
 * Excel; JSON is the pretty-printed report model (no BOM).
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.records.view')
  if (denied) return denied

  const formatRaw = (req.nextUrl.searchParams.get('format') ?? '').trim().toLowerCase()
  if (!isReportExportFormat(formatRaw)) {
    return NextResponse.json({ error: 'CHOOSE AN EXPORT FORMAT (CSV OR JSON)' }, { status: 400 })
  }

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

  const filename = reportExportFilename(
    resolved.scope,
    resolved.range.from,
    resolved.range.to,
    formatRaw,
    { category: resolved.category, type: resolved.type },
  )
  const headers = {
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'private, no-store',
  }

  if (formatRaw === 'csv') {
    return new NextResponse(`\uFEFF${formatFoodSafetyReportCsv(resolved.model)}`, {
      headers: { ...headers, 'Content-Type': 'text/csv; charset=utf-8' },
    })
  }
  return new NextResponse(formatFoodSafetyReportJson(resolved.model), {
    headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' },
  })
}
