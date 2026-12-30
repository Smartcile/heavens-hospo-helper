import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { diffGuideContent, guideChangeSnapshot } from '@/lib/guide-change'
import { previewGuideRetrain } from '@/lib/guide-retrain.server'
import { resolveStepLinks } from '@/lib/guide-links.server'
import { loadMenuItemIndex } from '@/lib/reference-table.server'
import { hasTemplateSteps } from '@/lib/guide-templates'
import { loadGuideTemplateContext } from '@/lib/guide-templates.server'
import type { ReferenceColumn } from '@/lib/reference-table'
import { prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { isSupplierInfo } from '@/lib/guide-types'
import {
  cleanAudiences,
  cleanBodyHtml,
  cleanGuideSteps,
  cleanTableColumns,
  cleanTableRows,
  cleanTaskGuides,
  guideStepsWrite,
  guideTypeValue,
  loadStepAnnotations,
  scopedFolderId,
  scopedMenuId,
  stepAnnotationsFor,
  stepsManageLinks,
  syncStepLinks,
  tableRowsWrite,
  type GuideStepInput,
} from '@/lib/guides.server'
import { sessionCanAccessVenue } from '@/lib/venue-scope'
import { cleanDeliveryLocation, withoutGuideShareToken } from '@/lib/guide-share'
import { guideShareLinkForRow } from '@/lib/guide-share.server'

interface Params {
  params: { id: string }
}

export async function GET(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'training.playbook.view')
  if (denied) return denied

  const guide = await prisma.guide.findUnique({
    where: { id: params.id },
    include: {
      steps: { orderBy: { order: 'asc' }, include: { links: true } },
      tableRows: { orderBy: { sortOrder: 'asc' } },
      taskGuides: { select: { id: true, taskId: true, isRequiredForCompetency: true } },
      audiences: { select: { kind: true, targetId: true } },
      department: { select: { id: true, name: true } },
    },
  })
  if (!guide || guide.deletedAt) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  if (!sessionCanAccessVenue(session, guide.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, guide.venueId, 'training.playbook.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // One batched resolve for the whole guide rather than per step.
  const allLinks = guide.steps.flatMap((s) => s.links)
  const templateContextPromise = hasTemplateSteps(guide.steps)
    ? loadGuideTemplateContext(guide.id, guide.venueId)
    : Promise.resolve(null)
  const [resolved, menuIndex, annotationByStep, templateContext] = await Promise.all([
    resolveStepLinks(allLinks),
    loadMenuItemIndex(guide.tableRows.map((r) => r.menuItemId)),
    loadStepAnnotations(guide.steps.map((s) => s.id)),
    templateContextPromise,
  ])
  const byId = new Map(resolved.map((l) => [l.id, l]))

  return NextResponse.json({
    ...withoutGuideShareToken(guide),
    shareUrl: guideShareLinkForRow(guide, _req),
    templateContext,
    steps: guide.steps.map((s) => ({
      ...s,
      links: s.links.map((l) => byId.get(l.id)).filter(Boolean),
      imageAnnotations: stepAnnotationsFor(annotationByStep, s.id),
    })),
    tableRows: guide.tableRows.map((r) => ({
      ...r,
      menuItem: r.menuItemId ? menuIndex.get(r.menuItemId) ?? null : null,
    })),
  })
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'training.playbook.edit')
  if (denied) return denied

  const existing = await prisma.guide.findUnique({
    where: { id: params.id },
    include: { steps: { orderBy: { order: 'asc' }, include: { links: true } } },
  })
  if (!existing || existing.deletedAt) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  if (!sessionCanAccessVenue(session, existing.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, existing.venueId, 'training.playbook.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  const updates: Record<string, unknown> = {}

  if (body.title !== undefined) updates.title = String(body.title).toUpperCase().trim()
  if (body.description !== undefined) updates.description = body.description?.trim() || null
  if (body.category !== undefined)
    updates.category = body.category ? String(body.category).toUpperCase().trim() : null
  if (body.guideType !== undefined) updates.guideType = guideTypeValue(body.guideType)
  if (body.bodyHtml !== undefined) updates.bodyHtml = cleanBodyHtml(body.bodyHtml)
  if (body.deliveryLocation !== undefined) updates.deliveryLocation = cleanDeliveryLocation(body.deliveryLocation)
  if (body.pdfUrl !== undefined) updates.pdfUrl = body.pdfUrl ? String(body.pdfUrl).trim() : null
  if (body.pdfPath !== undefined) updates.pdfPath = body.pdfPath ? String(body.pdfPath).trim() : null
  if (body.departmentId !== undefined) updates.departmentId = body.departmentId || null
  if (body.folderId !== undefined) updates.folderId = await scopedFolderId(body.folderId, existing.venueId)
  if (body.sourceMenuId !== undefined) updates.sourceMenuId = await scopedMenuId(body.sourceMenuId, existing.venueId)
  if (body.isTracked !== undefined) updates.isTracked = !!body.isTracked
  if (body.isOnboarding !== undefined) updates.isOnboarding = !!body.isOnboarding
  if (body.requiresSignOff !== undefined) updates.requiresSignOff = !!body.requiresSignOff

  // A supplier guide is reference-only — never tracked and never signed off,
  // even when an older client still sends the flags.
  const effectiveGuideType = body.guideType !== undefined ? guideTypeValue(body.guideType) : existing.guideType
  if (isSupplierInfo(effectiveGuideType)) {
    updates.isTracked = false
    updates.requiresSignOff = false
  } else if (isSupplierInfo(existing.guideType)) {
    // A linked supplier guide must not be re-typed away from SUPPLIER_INFO:
    // /w/deliveries would keep offering it while the supplier picker rejects it.
    const linked = await prisma.supplier.count({ where: { dropOffGuideId: params.id } })
    if (linked > 0) {
      return NextResponse.json(
        { error: 'UNLINK THIS GUIDE FROM ITS SUPPLIERS BEFORE CHANGING ITS TYPE' },
        { status: 409 },
      )
    }
    // Sharing is SUPPLIER_INFO-only — a public link must never survive a re-type.
    updates.shareEnabled = false
    updates.shareToken = null
  }

  // Steps are diffed by id rather than deleted and recreated, so step ids stay
  // stable across saves. Anything hanging off a step (links, completions) would
  // otherwise be orphaned by an unrelated edit.
  let cleanSteps: GuideStepInput[] | null = null
  if (body.steps !== undefined) {
    cleanSteps = cleanGuideSteps(body.steps)
    const existingIds = (
      await prisma.guideStep.findMany({ where: { guideId: params.id }, select: { id: true } })
    ).map((s) => s.id)
    updates.steps = guideStepsWrite(cleanSteps, existingIds)
  }

  if (body.taskGuides !== undefined) {
    updates.taskGuides = {
      deleteMany: {},
      create: cleanTaskGuides(body.taskGuides),
    }
  }

  // Audiences carry no children, so replacing them wholesale is safe (unlike
  // steps, which own links).
  if (body.audiences !== undefined) {
    updates.audiences = {
      deleteMany: {},
      create: cleanAudiences(body.audiences),
    }
  }

  // Product-reference table: columns are stored on the guide, rows are diffed by
  // id (like steps). An empty column list clears the table.
  let columnsForRows: ReferenceColumn[] | null = null
  if (body.tableColumns !== undefined) {
    columnsForRows = cleanTableColumns(body.tableColumns)
    updates.tableColumns = columnsForRows.length ? columnsForRows : null
  }
  if (body.rows !== undefined) {
    const cols = columnsForRows ?? cleanTableColumns(existing.tableColumns)
    const cleanRows = cleanTableRows(body.rows, cols)
    const existingRowIds = (
      await prisma.guideTableRow.findMany({
        where: { guideId: params.id, deletedAt: null },
        select: { id: true },
      })
    ).map((r) => r.id)
    updates.tableRows = tableRowsWrite(cleanRows, existingRowIds)
  }

  // "Edited" is not "significant": the diff decides whether this save changed
  // content a person must re-read (body, steps, step media/links, guide PDF).
  // Cosmetic saves (title, folder, audiences, task links, step order, reference
  // table data) never prompt and never touch the retraining clock.
  const changeDiff = diffGuideContent(
    guideChangeSnapshot(existing),
    guideChangeSnapshot({
      bodyHtml: 'bodyHtml' in updates ? (updates.bodyHtml as string | null) : existing.bodyHtml,
      pdfPath: 'pdfPath' in updates ? (updates.pdfPath as string | null) : existing.pdfPath,
      pdfUrl: 'pdfUrl' in updates ? (updates.pdfUrl as string | null) : existing.pdfUrl,
      steps: cleanSteps ?? existing.steps,
    }),
  )
  if (changeDiff.significant) updates.lastContentChangeAt = new Date()

  const guide = await prisma.guide.update({
    where: { id: params.id },
    data: updates,
    include: {
      steps: { orderBy: { order: 'asc' } },
      tableRows: { orderBy: { sortOrder: 'asc' } },
      taskGuides: true,
      audiences: { select: { kind: true, targetId: true } },
    },
  })

  // Links are synced after the step diff, because a newly created step has no id
  // until it exists. Steps come back ordered 0..n-1 matching cleanSteps, so index
  // is a safe join. Links themselves are replaced wholesale — nothing hangs off
  // a link, so there is no id to preserve.
  if (cleanSteps && stepsManageLinks(cleanSteps)) {
    await syncStepLinks(guide.steps, cleanSteps)
  }

  // A significant change never schedules by itself. The editor is prompted, and
  // a schedule only happens when the manager confirms it (see the /retrain route,
  // which is what actually bumps the version and stamps the significant change).
  const retrain = { significant: changeDiff.significant, canSchedule: false, summaryText: changeDiff.summaryText }
  if (changeDiff.significant && guide.status === 'PUBLISHED' && guide.isTracked) {
    const canAssign = await canAccess(session, req, 'training.playbook.assign')
    if (canAssign) {
      const preview = await previewGuideRetrain({ venueId: guide.venueId, guideId: guide.id })
      retrain.canSchedule = !!preview?.canSchedule
    }
  }

  return NextResponse.json({
    ...withoutGuideShareToken(guide),
    shareUrl: guideShareLinkForRow(guide, req),
    retrain,
  })
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'training.playbook.delete')
  if (denied) return denied

  const existing = await prisma.guide.findUnique({
    where: { id: params.id },
    select: { venueId: true, deletedAt: true },
  })
  if (!existing || existing.deletedAt) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  if (!sessionCanAccessVenue(session, existing.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, existing.venueId, 'training.playbook.delete'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // A supplier must never point at a deleted guide. Clear the links in the same
  // transaction as the soft delete so no supplier is left with a dead page.
  // Area attachments (e.g. Gift Cards, #568 Phase 1) are cleaned the same way.
  await prisma.$transaction([
    prisma.supplier.updateMany({
      where: { dropOffGuideId: params.id },
      data: { dropOffGuideId: null },
    }),
    prisma.guideAreaLink.deleteMany({
      where: { guideId: params.id },
    }),
    prisma.guide.update({
      where: { id: params.id },
      data: { deletedAt: new Date(), shareEnabled: false, shareToken: null },
    }),
  ])

  return NextResponse.json({ success: true })
}
