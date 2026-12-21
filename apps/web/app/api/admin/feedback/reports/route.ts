import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { resolveFeedbackReadVenueIds } from '@/lib/feedback.server'
import { buildFeedbackReports } from '@/lib/feedback-reports'
import {
  analyseFeedbackThemes,
  buildFeedbackAnalysisPrompt,
} from '@/lib/feedback-themes'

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

  const [items, menuRows, staffRows, venues] = await Promise.all([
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
      orderBy: { receivedAt: 'asc' },
      take: 20_000,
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

  return NextResponse.json({
    venueId: scope.venueId,
    venueIds: scope.venueIds,
    venues,
    reports,
    analysis,
    prompt,
    generatedAt: new Date().toISOString(),
  })
}
