// What counts as a "significant" guide change — the single pure rule behind the
// retraining prompt.
//
// The problem this exists to solve: `Guide.updatedAt` moves on ANY save, so a
// typo fix or a folder move used to mark every past completion stale and (with
// the old requireRetrain checkbox) could retrain the whole venue. "Edited" and
// "significant" are now separate ideas:
//
//   significant  content a person must re-read: the instructions body, a step
//                added / removed / reworded, a template subject changed, step
//                photos or video, step links, or the guide-level PDF.
//   cosmetic     title, description, category, guideType, folder, audiences,
//                task links, isTracked / requiresSignOff / isOnboarding,
//                department, step ORDER, the isTemplate toggle alone (adds or
//                removes the copy affordance only), and PRODUCT_REFERENCE
//                table data (prices change too often to prompt on).
//
// Prisma-free so the editor, the routes and the unit tests share one answer.

import { mergeStepImages } from '@/lib/guide-media'

export interface GuideChangeLink {
  kind: string
  targetId: string
  qty?: number | null
  note?: string | null
}

/** A step as either a stored row or a cleaned editor payload. */
export interface GuideChangeStepInput {
  id?: string | null
  heading?: string | null
  content?: string | null
  imageUrl?: string | null
  imageUrls?: readonly string[] | null
  videoUrl?: string | null
  videoPath?: string | null
  links?: readonly GuideChangeLink[] | null
  /** Copyable template flag — toggling alone is cosmetic. */
  isTemplate?: boolean | null
  /** Template email subject — changing it is significant. */
  templateSubject?: string | null
}

export interface GuideChangeStep {
  /** Null only for a step that has not been saved yet. */
  id: string | null
  heading: string | null
  content: string
  imageUrls: string[]
  videoUrl: string | null
  videoPath: string | null
  links: { kind: string; targetId: string; qty: number | null; note: string | null }[]
  isTemplate: boolean
  templateSubject: string | null
}

export interface GuideChangeSnapshotInput {
  bodyHtml?: string | null
  pdfPath?: string | null
  pdfUrl?: string | null
  steps?: readonly GuideChangeStepInput[] | null
}

export interface GuideChangeSnapshot {
  bodyHtml: string | null
  pdfPath: string | null
  pdfUrl: string | null
  steps: GuideChangeStep[]
}

export interface GuideChangeResult {
  /** Content a person must re-read changed. Cosmetic-only saves are false. */
  significant: boolean
  /** ALL CAPS lines, e.g. "STEP 2 CONTENT CHANGED". Empty when not significant. */
  changes: string[]
  /** `changes` joined for the "what changed" field; null when not significant. */
  summaryText: string | null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function cleanLink(l: GuideChangeLink) {
  return {
    kind: String(l?.kind ?? ''),
    targetId: String(l?.targetId ?? ''),
    qty: typeof l?.qty === 'number' ? l.qty : null,
    note: text(l?.note) || null,
  }
}

/** Normalise any step shape (stored row or cleaned payload) for comparison. */
export function guideChangeStep(input: GuideChangeStepInput): GuideChangeStep {
  const isTemplate = !!input?.isTemplate
  return {
    id: typeof input?.id === 'string' && input.id ? input.id : null,
    heading: text(input?.heading) || null,
    content: text(input?.content),
    imageUrls: mergeStepImages(input?.imageUrls, input?.imageUrl),
    videoUrl: text(input?.videoUrl) || null,
    videoPath: text(input?.videoPath) || null,
    links: (input?.links ?? []).map(cleanLink).sort(
      (a, b) => `${a.kind}:${a.targetId}`.localeCompare(`${b.kind}:${b.targetId}`),
    ),
    isTemplate,
    // Not a template → the stored subject is cleared, matching stepFields().
    templateSubject: isTemplate ? text(input?.templateSubject) || null : null,
  }
}

export function guideChangeSnapshot(input: GuideChangeSnapshotInput): GuideChangeSnapshot {
  return {
    bodyHtml: text(input?.bodyHtml) || null,
    pdfPath: text(input?.pdfPath) || null,
    pdfUrl: text(input?.pdfUrl) || null,
    steps: (input?.steps ?? []).map(guideChangeStep),
  }
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

function sameLinks(a: GuideChangeStep['links'], b: GuideChangeStep['links']): boolean {
  if (a.length !== b.length) return false
  return a.every((l, i) => {
    const other = b[i]
    return (
      l.kind === other.kind &&
      l.targetId === other.targetId &&
      l.qty === other.qty &&
      l.note === other.note
    )
  })
}

function sameStep(a: GuideChangeStep, b: GuideChangeStep): {
  content: boolean
  templateSubject: boolean
  photos: boolean
  video: boolean
  links: boolean
} {
  return {
    content: (a.heading ?? '') !== (b.heading ?? '') || a.content !== b.content,
    templateSubject: (a.templateSubject ?? '') !== (b.templateSubject ?? ''),
    photos: !sameStrings(a.imageUrls, b.imageUrls),
    video: (a.videoUrl ?? '') !== (b.videoUrl ?? '') || (a.videoPath ?? '') !== (b.videoPath ?? ''),
    links: !sameLinks(a.links, b.links),
  }
}

/**
 * Compare the pre-save guide with what the save will store. Steps are matched by
 * id, so a pure reorder is not a change and a reworded step keeps its identity.
 */
export function diffGuideContent(
  before: GuideChangeSnapshot,
  after: GuideChangeSnapshot,
): GuideChangeResult {
  const changes: string[] = []

  if ((before.bodyHtml ?? '') !== (after.bodyHtml ?? '')) {
    changes.push('INSTRUCTIONS UPDATED')
  }

  const beforeById = new Map<string, GuideChangeStep>()
  for (const step of before.steps) if (step.id) beforeById.set(step.id, step)

  const nextIds = new Set<string>()
  after.steps.forEach((step, i) => {
    const number = i + 1
    if (!step.id || !beforeById.has(step.id)) {
      changes.push(`STEP ${number} ADDED`)
      if (step.id) nextIds.add(step.id)
      return
    }
    nextIds.add(step.id)
    const diff = sameStep(beforeById.get(step.id)!, step)
    if (diff.content) changes.push(`STEP ${number} CONTENT CHANGED`)
    if (diff.templateSubject) changes.push(`STEP ${number} TEMPLATE SUBJECT CHANGED`)
    if (diff.photos) changes.push(`STEP ${number} PHOTOS CHANGED`)
    if (diff.video) changes.push(`STEP ${number} VIDEO CHANGED`)
    if (diff.links) changes.push(`STEP ${number} LINKS CHANGED`)
  })

  before.steps.forEach((step, i) => {
    if (step.id && !nextIds.has(step.id)) changes.push(`STEP ${i + 1} REMOVED`)
  })

  if ((before.pdfPath ?? '') !== (after.pdfPath ?? '') || (before.pdfUrl ?? '') !== (after.pdfUrl ?? '')) {
    changes.push('GUIDE PDF CHANGED')
  }

  return {
    significant: changes.length > 0,
    changes,
    summaryText: changes.length ? changes.join(' · ') : null,
  }
}
