import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveFeedbackReadVenueIds } from '@/lib/feedback.server'
import { buildFeedbackReports } from '@/lib/feedback-reports'
import {
  analyseFeedbackThemes,
  buildFeedbackAnalysisPrompt,
  feedbackAnalysisPromptSample,
} from '@/lib/feedback-themes'

const MAX_REPORT_ITEMS = 20_000

/**
 * GET /api/admin/feedback/reports?venueId=
 *
 * Reports are always source-labelled and never blend raw scores across
 * sources. A MANAGER is venue-locked; an ADMIN reads one accessible venue or
 * every accessible venue. Deterministic theme analysis runs server-side; the
 * optional LLM prompt is returned for copy-paste only (no model call here).
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.inbox.view')
  if (denied) return denied

  const scope = resolveFeedbackReadVenueIds(session, req)
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'feedback.inbox.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds

  const [fetchedItems, menuRows, staffRows, venues] = await Promise.all([
    prisma.feedbackItem.findMany({
      where: { venueId: { in: scope.venueIds }, deletedAt: null },
      select: {
        id: true,
        venueId: true,
        source: true,
        status: true,
        rating: true,
        ratingScale: true,
        subscores: true,
        body: true,
        receivedAt: true,
        riskFlag: true,
        authorLabel: true,
        history: true,
        deletedAt: true,
      },
      orderBy: [{ receivedAt: 'desc' }, { createdAt: 'desc' }],
      take: MAX_REPORT_ITEMS + 1,
    }),
    prisma.menuItem.findMany({
      where: { venueId: { in: scope.venueIds }, deletedAt: null },
      select: { name: true },
      take: 1000,
    }),
    prisma.staff.findMany({
      where: { venueId: { in: scope.venueIds }, deletedAt: null },
      select: { firstName: true, lastName: true },
      take: 1000,
    }),
    prisma.venue.findMany({
      where: { id: { in: scope.venueIds }, deletedAt: null },
      select: { id: true, name: true },
    }),
  ])

  const itemsTruncated = fetchedItems.length > MAX_REPORT_ITEMS
  const items = itemsTruncated ? fetchedItems.slice(0, MAX_REPORT_ITEMS) : fetchedItems
  const reports = buildFeedbackReports(items)
  const dishes = menuRows.map((row) => row.name)
  const staffNames: string[] = []
  for (const row of staffRows) {
    const first = (row.firstName ?? '').trim()
    const full = `${first} ${(row.lastName ?? '').trim()}`.trim()
    if (full) staffNames.push(full)
    if (first.length >= 3 && first.toLowerCase() !== full.toLowerCase()) staffNames.push(first)
  }
  const analysis = analyseFeedbackThemes(items, { dishes, staff: staffNames })
  const singleVenueName =
    scope.venueIds.length === 1 ? venues.find((venue) => venue.id === scope.venueIds[0])?.name : undefined
  const prompt = buildFeedbackAnalysisPrompt(items, { venueName: singleVenueName })
  const promptSample = feedbackAnalysisPromptSample(items)

  return NextResponse.json({
    venueId: scope.venueId,
    venueIds: scope.venueIds,
    venues,
    reports,
    analysis,
    prompt,
    promptSample,
    itemsTruncated,
    generatedAt: new Date().toISOString(),
  })
}
