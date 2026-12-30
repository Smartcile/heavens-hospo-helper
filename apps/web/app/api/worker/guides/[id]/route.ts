import { NextRequest, NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerGuideAccess, workerMayAssignTraining } from '@/lib/worker-guide-access'
import { diffGuideContent, guideChangeSnapshot } from '@/lib/guide-change'
import { previewGuideRetrain } from '@/lib/guide-retrain.server'
import { isSupplierInfo } from '@/lib/guide-types'
import { withoutGuideShareToken } from '@/lib/guide-share'
import { prisma } from '@hospo-ops/db'
import {
  cleanAudiences,
  cleanBodyHtml,
  cleanGuideSteps,
  cleanTaskGuides,
  guideStepsWrite,
  guideTypeValue,
  stepsManageLinks,
  syncStepLinks,
  type GuideStepInput,
} from '@/lib/guides.server'

interface Params {
  params: { id: string }
}

const FULL_INCLUDE = {
  steps: {
    orderBy: { order: 'asc' as const },
    include: { links: { orderBy: { order: 'asc' as const } } },
  },
  taskGuides: { select: { taskId: true, isRequiredForCompetency: true } },
  audiences: { select: { kind: true, targetId: true } },
  department: { select: { id: true, name: true } },
}

// Full guide for the worker editor (managers / granted staff).
export async function GET(_req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.guides.author')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const access = await workerGuideAccess(session)
  if (!access.canEdit) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const guide = await prisma.guide.findUnique({ where: { id: params.id }, include: FULL_INCLUDE })
  if (!guide || guide.deletedAt || guide.venueId !== session.venueId) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  return NextResponse.json(withoutGuideShareToken(guide))
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.guides.author')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const access = await workerGuideAccess(session)
  if (!access.canEdit) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const existing = await prisma.guide.findUnique({
    where: { id: params.id },
    include: { steps: { orderBy: { order: 'asc' }, include: { links: true } } },
  })
  if (!existing || existing.deletedAt || existing.venueId !== session.venueId) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const body = await req.json()
  const updates: Record<string, unknown> = {}

  if (body.title !== undefined) updates.title = String(body.title).toUpperCase().trim()
  if (body.description !== undefined) updates.description = body.description?.trim() || null
  if (body.category !== undefined) updates.category = body.category ? String(body.category).toUpperCase().trim() : null
  if (body.guideType !== undefined) updates.guideType = guideTypeValue(body.guideType)
  if (body.bodyHtml !== undefined) updates.bodyHtml = cleanBodyHtml(body.bodyHtml)
  if (body.departmentId !== undefined) updates.departmentId = body.departmentId || null
  if (body.isTracked !== undefined) updates.isTracked = !!body.isTracked
  if (body.isOnboarding !== undefined) updates.isOnboarding = !!body.isOnboarding
  if (body.requiresSignOff !== undefined) updates.requiresSignOff = !!body.requiresSignOff

  // Supplier guides stay reference-only even if the client sends the flags.
  const effectiveGuideType = body.guideType !== undefined ? guideTypeValue(body.guideType) : existing.guideType
  if (isSupplierInfo(effectiveGuideType)) {
    updates.isTracked = false
    updates.requiresSignOff = false
  } else if (isSupplierInfo(existing.guideType)) {
    // A linked supplier guide must not be re-typed away from SUPPLIER_INFO.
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

  // Filing a guide into a folder (the worker folder drag-and-drop) — the
  // target must be one of THIS venue's live folders.
  if (body.folderId !== undefined) {
    if (body.folderId) {
      const folder = await prisma.guideFolder.findFirst({
        where: { id: String(body.folderId), venueId: session.venueId, deletedAt: null },
        select: { id: true },
      })
      if (!folder) return NextResponse.json({ error: 'Folder not found' }, { status: 400 })
      updates.folderId = folder.id
    } else {
      updates.folderId = null
    }
  }

  // Steps are diffed by id so ids (and any admin-authored step links) survive.
  let cleanSteps: GuideStepInput[] | null = null
  if (body.steps !== undefined) {
    cleanSteps = cleanGuideSteps(body.steps)
    const existingIds = (
      await prisma.guideStep.findMany({ where: { guideId: params.id }, select: { id: true } })
    ).map((s) => s.id)
    updates.steps = guideStepsWrite(cleanSteps, existingIds)
  }

  // The worker editor sends `links` per step now, so a save replaces links for
  // the saved steps exactly like the admin editor. An older client that omits
  // `links` still leaves them untouched (stepsManageLinks gate).
  if (body.taskGuides !== undefined) {
    updates.taskGuides = { deleteMany: {}, create: cleanTaskGuides(body.taskGuides) }
  }

  // Audiences carry no children, so replacing them wholesale is safe. Only when
  // supplied, so an older client cannot wipe them.
  if (body.audiences !== undefined) {
    updates.audiences = { deleteMany: {}, create: cleanAudiences(body.audiences) }
  }

  // "Edited" is not "significant" — see lib/guide-change.ts. Only content a
  // person must re-read stamps lastContentChangeAt; cosmetic saves do not.
  // pdfPath/pdfUrl are carried through even though the worker editor does not
  // write them yet: omitting them normalises to null and a stored guide PDF
  // would read as "removed", so every save would falsely prompt.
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
      steps: {
        orderBy: { order: 'asc' },
        include: { links: { orderBy: { order: 'asc' } } },
      },
      taskGuides: true,
      audiences: true,
    },
  })

  // Only touched when the caller manages links (the editor sends `links`).
  if (cleanSteps && stepsManageLinks(cleanSteps)) {
    await syncStepLinks(guide.steps, cleanSteps)
  }

  // A significant change prompts; it never schedules by itself. Only people who
  // can schedule (managers/admins or the ASSIGN grant) get the prompt at all, so
  // a floor editor never sees a dead action.
  const retrain = { significant: changeDiff.significant, canSchedule: false, summaryText: changeDiff.summaryText }
  if (changeDiff.significant && guide.status === 'PUBLISHED' && guide.isTracked) {
    if (await workerMayAssignTraining(session)) {
      const preview = await previewGuideRetrain({ venueId: guide.venueId, guideId: guide.id })
      retrain.canSchedule = !!preview?.canSchedule
    }
  }

  return NextResponse.json({ ...withoutGuideShareToken(guide), retrain })
}
