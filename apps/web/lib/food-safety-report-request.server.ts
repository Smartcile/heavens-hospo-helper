// Shared request resolver for the food-safety report routes (#408). The PDF
// route and the CSV/JSON export route both go through here so their venue
// scope, permission gate, scope/category/type validation, venue-local 90-day
// default range and supplier section gate cannot drift. Prisma only.

import type { NextRequest } from 'next/server'
import type { Session } from 'next-auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  isFoodSafetyRecordType,
  isRecordCategory,
  type FoodSafetyRecordType,
  type RecordCategoryId,
} from '@/lib/food-safety-records'
import {
  isReportScope,
  parseReportRange,
  todayKeyForTimezone,
  type FoodSafetyReportModel,
  type ReportScope,
} from '@/lib/food-safety-report'
import { loadFoodSafetyReport } from '@/lib/food-safety-report.server'

export type FoodSafetyReportRequestResult =
  | {
      ok: true
      model: FoodSafetyReportModel
      venueId: string
      scope: ReportScope
      range: { from: string; to: string }
      category: RecordCategoryId | null
      type: FoodSafetyRecordType | null
      includeSuppliers: boolean
    }
  | { ok: false; status: number; error: string }

export async function resolveFoodSafetyReportRequest(
  req: NextRequest,
  session: Session | null,
): Promise<FoodSafetyReportRequestResult> {
  const params = req.nextUrl.searchParams
  const scoped = resolveScopedVenueId(session, req, params.get('venueId'))
  if ('error' in scoped) return { ok: false, status: 403, error: 'Forbidden' }
  const venueId = scoped.venueId

  const rawScope = (params.get('scope') ?? 'full').trim().toLowerCase()
  if (!isReportScope(rawScope)) {
    return { ok: false, status: 400, error: 'UNKNOWN REPORT SCOPE' }
  }
  const scope = rawScope

  let category: RecordCategoryId | null = null
  if (scope === 'category') {
    const raw = (params.get('category') ?? '').trim().toUpperCase()
    if (!isRecordCategory(raw)) {
      return { ok: false, status: 400, error: 'CHOOSE A RECORD CATEGORY' }
    }
    category = raw
  }

  let type: FoodSafetyRecordType | null = null
  if (scope === 'type') {
    const raw = (params.get('type') ?? '').trim().toUpperCase()
    if (!isFoodSafetyRecordType(raw)) {
      return { ok: false, status: 400, error: 'CHOOSE A RECORD TYPE' }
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
  if (!range.ok) return { ok: false, status: 400, error: range.error }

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

  return {
    ok: true,
    model,
    venueId,
    scope,
    range: { from: range.from, to: range.to },
    category,
    type,
    includeSuppliers,
  }
}
