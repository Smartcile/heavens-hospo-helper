// Per-role visibility of notice acknowledgements and staff-event RSVPs in the
// worker app. One venue-level JSON column (`Venue.noticeResponseVisibility`)
// instead of new permission keys: the setting applies to every person in a
// role, including PIN-only floor staff, and a null / partial value resolves to
// the defaults. Prisma-free so the worker client and the route handlers agree.

export const NOTICE_RESPONSE_KINDS = ['NOTICE_ACKS', 'STAFF_EVENT_RSVPS'] as const
export type NoticeResponseKind = (typeof NOTICE_RESPONSE_KINDS)[number]

export const NOTICE_RESPONSE_ROLES = ['ADMIN', 'MANAGER', 'STAFF'] as const
export type NoticeResponseRole = (typeof NOTICE_RESPONSE_ROLES)[number]

export interface NoticeResponseVisibility {
  noticeAcks: Record<NoticeResponseRole, boolean>
  staffEventRsvps: Record<NoticeResponseRole, boolean>
}

const KIND_KEY: Record<NoticeResponseKind, keyof NoticeResponseVisibility> = {
  NOTICE_ACKS: 'noticeAcks',
  STAFF_EVENT_RSVPS: 'staffEventRsvps',
}

/** STAFF defaults OFF so enabling a new setting never changes today's view. */
export const DEFAULT_NOTICE_RESPONSE_VISIBILITY: NoticeResponseVisibility = {
  noticeAcks: { ADMIN: true, MANAGER: true, STAFF: false },
  staffEventRsvps: { ADMIN: true, MANAGER: true, STAFF: false },
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * True when a submitted body actually carries visibility settings. A sparse or
 * unknown body (`{}`, `{ venueId }`, `{ foo: true }`) must be rejected by the
 * settings PUT instead of silently resetting every role to the defaults.
 */
export function isNoticeResponseVisibilityInput(raw: unknown): boolean {
  if (!isRecord(raw)) return false
  return isRecord(raw.noticeAcks) || isRecord(raw.staffEventRsvps)
}

/**
 * Merge a stored / submitted value over the defaults. Booleans only; unknown
 * keys and roles are dropped, a partial object keeps the defaults, and ADMIN is
 * forced on so the owner can never lock themselves out.
 */
export function parseNoticeResponseVisibility(raw: unknown): NoticeResponseVisibility {
  const settings: NoticeResponseVisibility = {
    noticeAcks: { ...DEFAULT_NOTICE_RESPONSE_VISIBILITY.noticeAcks },
    staffEventRsvps: { ...DEFAULT_NOTICE_RESPONSE_VISIBILITY.staffEventRsvps },
  }
  const source = isRecord(raw) ? raw : {}

  for (const kind of NOTICE_RESPONSE_KINDS) {
    const key = KIND_KEY[kind]
    const value = source[key]
    if (!isRecord(value)) continue
    for (const role of NOTICE_RESPONSE_ROLES) {
      if (typeof value[role] === 'boolean') settings[key][role] = value[role]
    }
  }

  // The owner cannot hide responses from themselves.
  settings.noticeAcks.ADMIN = true
  settings.staffEventRsvps.ADMIN = true
  return settings
}

/**
 * Can this role see the given response kind in the worker view? The setting is
 * worker-only: the admin Notices hub stays governed by `notices.notices.view`.
 */
export function canViewNoticeResponses(
  role: string | null | undefined,
  kind: NoticeResponseKind,
  settings: unknown,
): boolean {
  if (role === 'ADMIN') return true
  if (role !== 'MANAGER' && role !== 'STAFF') return false
  const visibility = parseNoticeResponseVisibility(settings)
  return visibility[KIND_KEY[kind]][role]
}
