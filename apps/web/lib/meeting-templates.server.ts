// Meeting template CRUD (#269 Phase 2). Prisma only.
//
// A template is `[{ type, title, config }]` JSON. Applying one COPIES the
// blocks and the default attendee set into a meeting — editing or deleting a
// template never rewrites an existing meeting. Built-ins (venueId null,
// isBuiltIn) are read-only but duplicable.

import { prisma, Prisma } from '@hospo-ops/db'
import { cleanNoticeAudiences } from '@/lib/notice-audience'
import { validateNoticeTargets } from '@/lib/notice-audiences.server'
import {
  normaliseTemplateBlocks,
  type TemplateBlock,
} from '@/lib/meeting-blocks'
import {
  normaliseDefaultAttendees,
  invalidExplicitAttendees,
  type MeetingDefaultAttendees,
} from '@/lib/meetings.server'

export type MeetingTemplateResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string }

export interface MeetingTemplateRow {
  id: string
  venueId: string | null
  isBuiltIn: boolean
  name: string
  description: string | null
  blocks: TemplateBlock[]
  defaultAttendees: MeetingDefaultAttendees
  defaultDurationMinutes: number | null
}

export interface MeetingTemplateListRow extends MeetingTemplateRow {
  sortOrder: number
  isActive: boolean
  meetingCount: number
}

function trim(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function shapeTemplate(row: {
  id: string
  venueId: string | null
  isBuiltIn: boolean
  name: string
  description: string | null
  blocks: unknown
  defaultAttendees: unknown
  defaultDurationMinutes: number | null
}): MeetingTemplateRow {
  const parsed = normaliseTemplateBlocks(row.blocks)
  return {
    id: row.id,
    venueId: row.venueId,
    isBuiltIn: row.isBuiltIn,
    name: row.name,
    description: row.description,
    blocks: parsed.ok ? parsed.blocks : [],
    defaultAttendees: normaliseDefaultAttendees(row.defaultAttendees),
    defaultDurationMinutes: row.defaultDurationMinutes,
  }
}

/** Venue templates plus the global built-ins, ordered by sortOrder then name. */
export async function listMeetingTemplates(venueId: string): Promise<MeetingTemplateListRow[]> {
  const rows = await prisma.meetingTemplate.findMany({
    where: {
      deletedAt: null,
      isActive: true,
      OR: [{ venueId }, { venueId: null, isBuiltIn: true }],
    },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: { _count: { select: { meetings: { where: { deletedAt: null } } } } },
  })
  return rows.map((row) => ({
    ...shapeTemplate(row),
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    meetingCount: row._count.meetings,
  }))
}

export interface MeetingTemplateInput {
  name?: unknown
  description?: unknown
  blocks?: unknown
  defaultAttendees?: unknown
  defaultDurationMinutes?: unknown
  isActive?: unknown
}

export interface NormalisedTemplateFields {
  name: string
  description: string | null
  blocks: TemplateBlock[]
  defaultAttendees: MeetingDefaultAttendees
  defaultDurationMinutes: number | null
  isActive: boolean
}

export type TemplateFieldsResult =
  | { ok: true; value: NormalisedTemplateFields }
  | { ok: false; error: string }

function parseDuration(raw: unknown): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null }
  const minutes = typeof raw === 'number' ? raw : Number(trim(raw))
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 480) {
    return { ok: false, error: 'THE DEFAULT DURATION MUST BE BETWEEN 1 AND 480 MINUTES' }
  }
  return { ok: true, value: Math.round(minutes) }
}

/**
 * Validate a template payload. Explicit attendees and audience targets are
 * checked against the venue, so a template can never point at another venue's
 * person or section.
 */
export async function buildMeetingTemplateFields(
  venueId: string,
  input: MeetingTemplateInput,
  existing?: {
    name: string
    description?: string | null
    blocks?: unknown
    defaultAttendees?: unknown
    defaultDurationMinutes?: number | null
    isActive?: boolean
  },
): Promise<TemplateFieldsResult> {
  const name = (trim(input.name) || existing?.name || '').toUpperCase()
  if (!name) return { ok: false, error: 'A TEMPLATE NAME IS REQUIRED' }

  // Omitted fields on an edit preserve the stored value; an explicit empty
  // array clears it. Only a SUPPLIED attendee set is validated, so a stored
  // default person who has since left cannot block a rename.
  const parsedBlocks = normaliseTemplateBlocks(
    input.blocks === undefined && existing ? existing.blocks : (input.blocks ?? []),
  )
  if (!parsedBlocks.ok) return { ok: false, error: parsedBlocks.error }

  const defaultsSupplied = input.defaultAttendees !== undefined
  const defaults = normaliseDefaultAttendees(
    !defaultsSupplied && existing ? existing.defaultAttendees : input.defaultAttendees,
  )
  const audiences = cleanNoticeAudiences(defaults.audiences)
  if (defaultsSupplied) {
    const invalidTarget = await validateNoticeTargets(venueId, null, audiences)
    if (invalidTarget) return { ok: false, error: invalidTarget }

    if (defaults.staffIds.length > 0) {
      const staff = await prisma.staff.findMany({
        where: { venueId, deletedAt: null, isActive: true },
        select: { id: true },
      })
      if (invalidExplicitAttendees(staff, defaults.staffIds).length > 0) {
        return { ok: false, error: 'ONE OR MORE DEFAULT ATTENDEES ARE NOT ACTIVE STAFF AT THIS VENUE' }
      }
    }
  }

  const description =
    input.description === undefined && existing
      ? (existing.description ?? null)
      : trim(input.description) || null

  const duration = parseDuration(
    input.defaultDurationMinutes === undefined && existing
      ? existing.defaultDurationMinutes
      : input.defaultDurationMinutes,
  )
  if (!duration.ok) return { ok: false, error: duration.error }

  return {
    ok: true,
    value: {
      name,
      description,
      blocks: parsedBlocks.blocks,
      defaultAttendees: { audiences, staffIds: defaults.staffIds },
      defaultDurationMinutes: duration.value,
      isActive: typeof input.isActive === 'boolean' ? input.isActive : (existing?.isActive ?? true),
    },
  }
}

export async function createMeetingTemplate(
  venueId: string,
  input: MeetingTemplateInput,
): Promise<MeetingTemplateResult<MeetingTemplateRow>> {
  const fields = await buildMeetingTemplateFields(venueId, input)
  if (!fields.ok) return { ok: false, status: 422, error: fields.error }
  const max = await prisma.meetingTemplate.aggregate({
    where: { venueId, deletedAt: null },
    _max: { sortOrder: true },
  })
  const created = await prisma.meetingTemplate.create({
    data: {
      venueId,
      name: fields.value.name,
      description: fields.value.description,
      blocks: fields.value.blocks as unknown as Prisma.InputJsonValue,
      defaultAttendees: fields.value.defaultAttendees as unknown as Prisma.InputJsonValue,
      defaultDurationMinutes: fields.value.defaultDurationMinutes,
      isActive: fields.value.isActive,
      sortOrder: (max._max.sortOrder ?? -1) + 1,
    },
  })
  return { ok: true, value: shapeTemplate(created) }
}

export async function updateMeetingTemplate(
  venueId: string,
  id: string,
  input: MeetingTemplateInput,
): Promise<MeetingTemplateResult<MeetingTemplateRow>> {
  const template = await prisma.meetingTemplate.findFirst({
    where: { id, deletedAt: null },
  })
  if (!template) return { ok: false, status: 404, error: 'TEMPLATE NOT FOUND' }
  if (template.isBuiltIn || !template.venueId) {
    return { ok: false, status: 403, error: 'BUILT-IN TEMPLATES ARE READ-ONLY — DUPLICATE IT INSTEAD' }
  }
  if (template.venueId !== venueId) return { ok: false, status: 403, error: 'TEMPLATE NOT FOUND' }

  const fields = await buildMeetingTemplateFields(venueId, input, {
    name: template.name,
    description: template.description,
    blocks: template.blocks,
    defaultAttendees: template.defaultAttendees,
    defaultDurationMinutes: template.defaultDurationMinutes,
    isActive: template.isActive,
  })
  if (!fields.ok) return { ok: false, status: 422, error: fields.error }

  const updated = await prisma.meetingTemplate.update({
    where: { id },
    data: {
      name: fields.value.name,
      description: fields.value.description,
      blocks: fields.value.blocks as unknown as Prisma.InputJsonValue,
      defaultAttendees: fields.value.defaultAttendees as unknown as Prisma.InputJsonValue,
      defaultDurationMinutes: fields.value.defaultDurationMinutes,
      isActive: fields.value.isActive,
    },
  })
  return { ok: true, value: shapeTemplate(updated) }
}

/** Duplicate a venue template OR a built-in into a new venue row. */
export async function duplicateMeetingTemplate(
  venueId: string,
  id: string,
  name?: unknown,
): Promise<MeetingTemplateResult<MeetingTemplateRow>> {
  const source = await prisma.meetingTemplate.findFirst({
    where: {
      id,
      deletedAt: null,
      OR: [{ venueId }, { venueId: null, isBuiltIn: true }],
    },
  })
  if (!source) return { ok: false, status: 404, error: 'TEMPLATE NOT FOUND' }

  const duplicateName = (trim(name) || `${source.name} COPY`).toUpperCase()
  const max = await prisma.meetingTemplate.aggregate({
    where: { venueId, deletedAt: null },
    _max: { sortOrder: true },
  })
  const created = await prisma.meetingTemplate.create({
    data: {
      venueId,
      isBuiltIn: false,
      name: duplicateName,
      description: source.description,
      blocks: source.blocks as unknown as Prisma.InputJsonValue,
      defaultAttendees: source.defaultAttendees === null ? Prisma.JsonNull : (source.defaultAttendees as unknown as Prisma.InputJsonValue),
      defaultDurationMinutes: source.defaultDurationMinutes,
      isActive: true,
      sortOrder: (max._max.sortOrder ?? -1) + 1,
    },
  })
  return { ok: true, value: shapeTemplate(created) }
}

/**
 * Soft-delete a venue template and null the link on every live meeting. Blocks
 * were copied at apply time, so the meeting itself is untouched.
 */
export async function deleteMeetingTemplate(
  venueId: string,
  id: string,
): Promise<MeetingTemplateResult<{ id: string }>> {
  const template = await prisma.meetingTemplate.findFirst({
    where: { id, deletedAt: null },
  })
  if (!template) return { ok: false, status: 404, error: 'TEMPLATE NOT FOUND' }
  if (template.isBuiltIn || !template.venueId) {
    return { ok: false, status: 403, error: 'BUILT-IN TEMPLATES ARE READ-ONLY — DUPLICATE IT INSTEAD' }
  }
  if (template.venueId !== venueId) return { ok: false, status: 403, error: 'TEMPLATE NOT FOUND' }

  await prisma.$transaction(async (tx) => {
    await tx.meetingTemplate.update({ where: { id }, data: { deletedAt: new Date() } })
    await tx.managerMeeting.updateMany({
      where: { templateId: id, deletedAt: null },
      data: { templateId: null },
    })
  })
  return { ok: true, value: { id } }
}

/** Reorder venue templates; built-ins keep their seeded order. */
export async function reorderMeetingTemplates(
  venueId: string,
  orderedIds: readonly string[],
): Promise<MeetingTemplateResult<{ updated: number }>> {
  const rows = await prisma.meetingTemplate.findMany({
    where: { venueId, deletedAt: null },
    select: { id: true },
  })
  const known = new Set(rows.map((row) => row.id))
  const ordered = [...new Set(orderedIds.filter((id) => known.has(id)))]
  if (ordered.length !== rows.length) {
    return { ok: false, status: 422, error: 'SEND EVERY VENUE TEMPLATE EXACTLY ONCE' }
  }
  await prisma.$transaction(
    ordered.map((id, index) =>
      prisma.meetingTemplate.update({ where: { id }, data: { sortOrder: index } }),
    ),
  )
  return { ok: true, value: { updated: ordered.length } }
}
