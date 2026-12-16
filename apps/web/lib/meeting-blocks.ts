// The meeting block library (#269 Phase 2).
//
// A manager meeting is a list of blocks: ATTENDEES, METRICS, AGENDA,
// DISCUSSION, NOTES, ACTIONS and CUSTOM FIELDS. `type` is stored verbatim on
// MeetingBlock, so a new block type is a library entry, not a migration (the
// BeoBlock pattern). Pure and Prisma-free: the editor, the API and the tests
// share one set of rules.
//
// Permission stripping is server-side and per block: a def may carry a
// `permission`, and the API drops blocks the viewer is not granted. The METRICS
// block additionally filters its metric groups (see lib/meeting-metrics.ts) —
// revenue is never merely hidden with CSS.

export type MeetingBlockKind =
  | 'ATTENDEES'
  | 'METRICS'
  | 'AGENDA'
  | 'DISCUSSION'
  | 'NOTES'
  | 'ACTIONS'
  | 'CUSTOM_FIELDS'

export interface MeetingBlockDef {
  type: MeetingBlockKind
  label: string
  description: string
  defaultConfig: Record<string, unknown>
  /** Derived from another table (attendee/action rows), never config-edited. */
  readOnly?: boolean
  /** When set, the whole block is stripped from a viewer without this grant. */
  permission?: string
}

/** The minimum shape the pure helpers need — matches a MeetingBlock row. */
export interface MeetingBlockLike {
  id: string
  type: string
  title: string | null
  config: Record<string, unknown>
  sortOrder: number
}

export interface CustomFieldRow {
  label: string
  value: string
}

export interface AgendaRow {
  topic: string
  presenter: string
  minutes: string
}

export const MEETING_BLOCKS: MeetingBlockDef[] = [
  {
    type: 'ATTENDEES',
    label: 'ATTENDEES',
    description: 'WHO WAS INVITED AND WHETHER THEY ATTENDED.',
    defaultConfig: {},
    readOnly: true,
  },
  {
    type: 'METRICS',
    label: 'METRICS',
    description: 'APP DATA SNAPSHOTTED FOR DISCUSSION — REFRESH TO RE-READ.',
    defaultConfig: {},
  },
  {
    type: 'AGENDA',
    label: 'AGENDA',
    description: 'TOPICS, WHO PRESENTS AND THE MINUTES ALLOWED.',
    defaultConfig: { rows: [] },
  },
  {
    type: 'DISCUSSION',
    label: 'DISCUSSION',
    description: 'WHAT WAS DISCUSSED.',
    defaultConfig: { text: '' },
  },
  {
    type: 'NOTES',
    label: 'NOTES',
    description: 'FREE NOTES FOR THE MEETING.',
    defaultConfig: { text: '' },
  },
  {
    type: 'ACTIONS',
    label: 'ACTION ITEMS',
    description: 'TO-DOS WITH AN OWNER AND A DUE DATE.',
    defaultConfig: {},
    readOnly: true,
  },
  {
    type: 'CUSTOM_FIELDS',
    label: 'CUSTOM FIELDS',
    description: 'ANY LABEL / VALUE PAIRS THE VENUE NEEDS.',
    defaultConfig: { fields: [] },
  },
]

export const MEETING_BLOCK_TYPES: string[] = MEETING_BLOCKS.map((b) => b.type)

/** The blocks a new custom meeting starts with (a template supplies its own). */
export function defaultMeetingBlocks(): { type: MeetingBlockKind; title: null; config: Record<string, unknown> }[] {
  return (['ATTENDEES', 'METRICS', 'AGENDA', 'NOTES', 'ACTIONS'] as MeetingBlockKind[]).map((type) => ({
    type,
    title: null,
    config: defaultMeetingConfig(type),
  }))
}

/** The library definition for a type, or undefined when the key is unknown. */
export function meetingBlockDef(
  type: string,
  library: MeetingBlockDef[] = MEETING_BLOCKS,
): MeetingBlockDef | undefined {
  return library.find((b) => b.type === type)
}

export function meetingBlockLabel(type: string): string {
  return meetingBlockDef(type)?.label ?? type
}

export function isBuiltInMeetingBlock(type: string): boolean {
  return MEETING_BLOCK_TYPES.includes(type)
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function defaultMeetingConfig(type: string): Record<string, unknown> {
  const def = meetingBlockDef(type)
  if (!def) return {}
  return clone(def.defaultConfig)
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {}
}

function trim(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Normalise the structured config a block's editor owns. */
function normaliseStructuredConfig(
  type: string,
  base: Record<string, unknown>,
): Record<string, unknown> {
  if (type === 'AGENDA') {
    const rows = Array.isArray(base.rows) ? base.rows : []
    base.rows = rows
      .map((row) => {
        const r = asObject(row)
        return {
          topic: trim(r.topic),
          presenter: trim(r.presenter),
          minutes: trim(r.minutes),
        }
      })
      .filter((row) => row.topic || row.presenter || row.minutes)
  }
  if (type === 'CUSTOM_FIELDS') {
    const fields = Array.isArray(base.fields) ? base.fields : []
    base.fields = fields
      .map((field) => {
        const f = asObject(field)
        return { label: trim(f.label), value: trim(f.value) }
      })
      .filter((field) => field.label)
  }
  if (type === 'DISCUSSION' || type === 'NOTES') {
    base.text = trim(base.text)
  }
  return base
}

/**
 * Backfill a stored config against the current definition so a block saved
 * before a field existed still renders. Never drops unknown keys — the METRICS
 * snapshot and a future build's config are preserved rather than trimmed.
 */
export function normaliseMeetingConfig(type: string, config: unknown): Record<string, unknown> {
  const def = meetingBlockDef(type)
  const base = asObject(config)
  if (!def) return base
  for (const [key, value] of Object.entries(def.defaultConfig)) {
    if (!(key in base)) base[key] = clone(value)
  }
  return normaliseStructuredConfig(type, base)
}

/**
 * Drop blocks the viewer may not see. Unknown types are kept (never discard
 * data a newer build wrote); a def with no permission is visible to anyone who
 * can view the meeting page at all.
 */
export function filterMeetingBlocksForViewer<T extends { type: string }>(
  blocks: readonly T[],
  can: (key: string) => boolean,
  library: MeetingBlockDef[] = MEETING_BLOCKS,
): T[] {
  return blocks.filter((block) => {
    const def = meetingBlockDef(block.type, library)
    if (!def?.permission) return true
    return can(def.permission)
  })
}

export function makeMeetingBlock(
  type: string,
  sortOrder: number,
  overrides: Partial<MeetingBlockLike> = {},
): MeetingBlockLike {
  return {
    id: overrides.id ?? '',
    type,
    title: overrides.title ?? null,
    config: overrides.config ?? defaultMeetingConfig(type),
    sortOrder,
  }
}

/** Reorder a block within the list. Returns a new array with `sortOrder` reset. */
export function moveMeetingBlock<T extends { sortOrder: number }>(
  blocks: T[],
  index: number,
  direction: -1 | 1,
): T[] {
  const target = index + direction
  if (index < 0 || index >= blocks.length || target < 0 || target >= blocks.length) return blocks
  const next = [...blocks]
  ;[next[index], next[target]] = [next[target], next[index]]
  return next.map((b, i) => ({ ...b, sortOrder: i }))
}

export interface MeetingBlockInput {
  id?: unknown
  type?: unknown
  title?: unknown
  config?: unknown
}

export interface NormalisedMeetingBlock {
  id: string | null
  type: MeetingBlockKind
  title: string | null
  config: Record<string, unknown>
  sortOrder: number
}

export type MeetingBlocksResult =
  | { ok: true; blocks: NormalisedMeetingBlock[] }
  | { ok: false; error: string }

/**
 * Validate a submitted block list (meeting save or template JSON). Unknown
 * types are rejected in v1 — Phase 4 (`MeetingBlockDef`) is not implemented.
 * An omitted id means a new block; a supplied id is trusted only for an
 * existing row by the server, never for the type.
 */
export function normaliseMeetingBlocks(raw: unknown): MeetingBlocksResult {
  if (!Array.isArray(raw)) return { ok: false, error: 'THE BLOCKS ARE INVALID' }
  const seen = new Set<string>()
  const blocks: NormalisedMeetingBlock[] = []
  for (const item of raw) {
    const input = asObject(item) as MeetingBlockInput
    const type = trim(input.type).toUpperCase()
    if (!isBuiltInMeetingBlock(type)) {
      return { ok: false, error: `UNKNOWN MEETING BLOCK: ${type || '(BLANK)'}` }
    }
    const id = trim(input.id)
    const key = id || `new:${type}`
    if (seen.has(key)) return { ok: false, error: 'A BLOCK IS LISTED TWICE' }
    seen.add(key)
    blocks.push({
      id: id || null,
      type: type as MeetingBlockKind,
      title: trim(input.title) || null,
      config: normaliseMeetingConfig(type, input.config),
      sortOrder: blocks.length,
    })
  }
  return { ok: true, blocks }
}

export interface TemplateBlock {
  type: MeetingBlockKind
  title: string | null
  config: Record<string, unknown>
}

export type TemplateBlocksResult =
  | { ok: true; blocks: TemplateBlock[] }
  | { ok: false; error: string }

/**
 * Validate a template's `blocks Json` (no ids — they are minted on apply).
 * The METRICS config is always reset: a template stores definitions, never a
 * stale snapshot from the meeting it was saved from.
 */
export function normaliseTemplateBlocks(raw: unknown): TemplateBlocksResult {
  const parsed = normaliseMeetingBlocks(Array.isArray(raw) ? raw : [])
  if (!parsed.ok) return parsed
  return {
    ok: true,
    blocks: parsed.blocks.map((block) => ({
      type: block.type,
      title: block.title,
      config: block.type === 'METRICS' ? {} : block.config,
    })),
  }
}

/** A one-line collapsed summary, matching the BEO block card pattern. */
export function summariseMeetingBlock(block: { type: string; config: Record<string, unknown> }): string {
  const cfg = block.config ?? {}
  if (block.type === 'AGENDA') {
    const rows = Array.isArray(cfg.rows) ? cfg.rows : []
    return rows.length === 0 ? 'NO ROWS' : `${rows.length} ROW${rows.length === 1 ? '' : 'S'}`
  }
  if (block.type === 'CUSTOM_FIELDS') {
    const fields = Array.isArray(cfg.fields) ? cfg.fields : []
    return fields.length === 0 ? 'NO FIELDS' : `${fields.length} FIELD${fields.length === 1 ? '' : 'S'}`
  }
  if (block.type === 'METRICS') {
    const groups = Array.isArray(cfg.groups) ? cfg.groups : []
    return groups.length === 0 ? 'NOT CAPTURED' : `${groups.length} GROUP${groups.length === 1 ? '' : 'S'}`
  }
  const text = typeof cfg.text === 'string' ? cfg.text.trim() : ''
  if (text) return text.toUpperCase().slice(0, 60)
  return meetingBlockDef(block.type)?.description ?? ''
}
