import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { isSupplierInfo } from '@/lib/guide-types'
import { loadMenuItemIndex } from '@/lib/reference-table.server'
import { hasTemplateSteps } from '@/lib/guide-templates'
import { loadGuideTemplateContexts } from '@/lib/guide-templates.server'
import {
  cleanAudiences,
  cleanBodyHtml,
  cleanGuideSteps,
  cleanTableColumns,
  cleanTableRows,
  cleanTaskGuides,
  guideStepsCreate,
  guideTypeValue,
  scopedFolderId,
  scopedMenuId,
  tableRowsCreate,
  type GuideStepInput,
  type GuideTableRowInput,
  type GuideTaskLinkInput,
  type GuideAudienceInput,
} from '@/lib/guides.server'
import { requireScopedVenueId, resolveVenueScopeIds, venueIdFilter } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { cleanDeliveryLocation, withoutGuideShareToken } from '@/lib/guide-share'
import { guideShareLinkForRow } from '@/lib/guide-share.server'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'training.playbook.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const scope = resolveVenueScopeIds(session, searchParams.get('venueId'))
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'training.playbook.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds

  const where = {
    deletedAt: null,
    venueId: venueIdFilter(scope.venueIds),
  }

  const guides = await prisma.guide.findMany({
    where,
    include: {
      steps: { orderBy: { order: 'asc' }, include: { links: true } },
      tableRows: { orderBy: { sortOrder: 'asc' } },
      taskGuides: { select: { id: true, taskId: true, isRequiredForCompetency: true } },
      audiences: { select: { kind: true, targetId: true } },
      department: { select: { id: true, name: true } },
      folder: { select: { id: true, name: true } },
      _count: { select: { tableRows: true } },
    },
    orderBy: [{ isOnboarding: 'desc' }, { category: 'asc' }, { title: 'asc' }],
  })

  // Resolve linked products once for every reference table in the list.
  const menuIndex = await loadMenuItemIndex(
    guides.flatMap((g) => g.tableRows.map((r) => r.menuItemId)),
  )
  // Template context is only fetched for guides that have template steps; the
  // TEMPLATES index reuses this list endpoint for search + copy (no new route).
  const templateEntries = guides
    .filter((g) => hasTemplateSteps(g.steps))
    .map((g) => ({ guideId: g.id, venueId: g.venueId }))
  const templateContexts = templateEntries.length
    ? await loadGuideTemplateContexts(templateEntries)
    : new Map()

  return NextResponse.json(
    guides.map((g) => ({
      ...withoutGuideShareToken(g),
      shareUrl: guideShareLinkForRow(g, req),
      templateContext: templateContexts.get(g.id) ?? null,
      tableRows: g.tableRows.map((r) => ({
        ...r,
        menuItem: r.menuItemId ? menuIndex.get(r.menuItemId) ?? null : null,
      })),
    })),
  )
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'training.playbook.create')
  if (denied) return denied

  const body = await req.json()
  const {
    title,
    description,
    category,
    guideType,
    bodyHtml,
    deliveryLocation,
    pdfPath,
    pdfUrl,
    departmentId,
    folderId,
    sourceMenuId,
    isTracked,
    isOnboarding,
    requiresSignOff,
    venueId,
    steps,
    taskGuides,
    audiences,
    tableColumns,
    rows,
  } = body as {
    title: string
    description?: string
    category?: string
    guideType?: string | null
    bodyHtml?: string | null
    deliveryLocation?: string | null
    pdfPath?: string | null
    pdfUrl?: string | null
    departmentId?: string | null
    folderId?: string | null
    sourceMenuId?: string | null
    isTracked?: boolean
    isOnboarding?: boolean
    requiresSignOff?: boolean
    venueId?: string
    steps: GuideStepInput[]
    taskGuides?: GuideTaskLinkInput[]
    audiences?: GuideAudienceInput[]
    tableColumns?: unknown
    rows?: GuideTableRowInput[]
  }

  if (!title?.trim()) {
    return NextResponse.json({ error: 'Title is required' }, { status: 400 })
  }

  const scopedVenue = requireScopedVenueId(session, req, venueId ?? null)
  if ('error' in scopedVenue) return venueScopeErrorResponse(scopedVenue.error)
  if (!(await staffHasPermission(session.user.id, scopedVenue.venueId, 'training.playbook.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const scopedVenueId = scopedVenue.venueId

  const cleanSteps = cleanGuideSteps(steps)
  const tgs = cleanTaskGuides(taskGuides)
  const auds = cleanAudiences(audiences)
  const cleanColumns = cleanTableColumns(tableColumns)
  const cleanRows = cleanTableRows(rows, cleanColumns)

  const cleanGuideType = guideTypeValue(guideType)
  // Supplier guides are reference documents opened from the delivery screen;
  // they are never tracked and never require sign-off.
  const referenceOnly = isSupplierInfo(cleanGuideType)

  const guide = await prisma.guide.create({
    data: {
      title: String(title).toUpperCase().trim(),
      description: description?.trim() || null,
      category: category ? String(category).toUpperCase().trim() : null,
      guideType: cleanGuideType,
      bodyHtml: cleanBodyHtml(bodyHtml),
      deliveryLocation: referenceOnly ? cleanDeliveryLocation(deliveryLocation) : null,
      pdfPath: pdfPath ? String(pdfPath).trim() : null,
      pdfUrl: pdfUrl ? String(pdfUrl).trim() : null,
      venueId: scopedVenueId,
      departmentId: departmentId || null,
      folderId: await scopedFolderId(folderId, scopedVenueId),
      sourceMenuId: await scopedMenuId(sourceMenuId, scopedVenueId),
      status: 'DRAFT',
      isTracked: referenceOnly ? false : !!isTracked,
      isOnboarding: !!isOnboarding,
      requiresSignOff: referenceOnly ? false : !!requiresSignOff,
      tableColumns: cleanColumns.length
        ? (cleanColumns as unknown as Prisma.InputJsonValue)
        : undefined,
      steps: cleanSteps.length ? { create: guideStepsCreate(cleanSteps) } : undefined,
      tableRows: cleanRows.length ? { create: tableRowsCreate(cleanRows) } : undefined,
      taskGuides: tgs.length ? { create: tgs } : undefined,
      audiences: auds.length ? { create: auds } : undefined,
    },
    include: {
      steps: { orderBy: { order: 'asc' }, include: { links: true } },
      tableRows: { orderBy: { sortOrder: 'asc' } },
      taskGuides: true,
      audiences: true,
    },
  })

  return NextResponse.json(
    { ...withoutGuideShareToken(guide), shareUrl: guideShareLinkForRow(guide, req) },
    { status: 201 },
  )
}
