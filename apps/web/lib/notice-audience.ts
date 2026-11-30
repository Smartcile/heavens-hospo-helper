// Notice targeting — who sees a notice. A notice can target several
// departments, sections and positions at once (mirrors GuideAudience). Pure and
// Prisma-free so the admin route, worker route and lists agree.

export type NoticeAudienceKind = 'DEPARTMENT' | 'SECTION' | 'POSITION'

export interface NoticeAudienceRow {
  kind: NoticeAudienceKind
  targetId: string
}

export interface NoticeTargeting {
  /** Legacy single-department targeting; still honoured. */
  departmentId: string | null
  audiences: readonly NoticeAudienceRow[]
  /**
   * Individual recipients (`NoticeRecipient`). Per-person targeting, so a notice
   * with recipients is NOT whole-venue even when it carries no audiences.
   */
  recipientIds?: readonly string[] | null
}

export interface NoticeStaffContext {
  staffId: string
  departmentId: string | null
  sectionIds: ReadonlySet<string>
  positionIds: ReadonlySet<string>
}

const KINDS: NoticeAudienceKind[] = ['DEPARTMENT', 'SECTION', 'POSITION']

/** Validate + de-dupe submitted audiences; unknown kinds are dropped. */
export function cleanNoticeAudiences(raw: unknown): NoticeAudienceRow[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: NoticeAudienceRow[] = []
  for (const a of raw) {
    const kind = (a as { kind?: unknown })?.kind as NoticeAudienceKind
    const targetId = (a as { targetId?: unknown })?.targetId
    if (!KINDS.includes(kind) || typeof targetId !== 'string' || !targetId) continue
    const key = `${kind}:${targetId}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ kind, targetId })
  }
  return out
}

/**
 * True when this notice applies to the person. Empty targeting (no audiences, no
 * department, no recipients) = whole venue. A recipient match always applies.
 */
export function noticeAppliesTo(notice: NoticeTargeting, ctx: NoticeStaffContext): boolean {
  const recipients = notice.recipientIds ?? []
  if (notice.audiences.length === 0 && notice.departmentId == null && recipients.length === 0) return true
  if (ctx.staffId && recipients.includes(ctx.staffId)) return true
  if (ctx.departmentId) {
    if (notice.departmentId === ctx.departmentId) return true
    if (notice.audiences.some((a) => a.kind === 'DEPARTMENT' && a.targetId === ctx.departmentId)) return true
  }
  if (notice.audiences.some((a) => a.kind === 'SECTION' && ctx.sectionIds.has(a.targetId))) return true
  if (notice.audiences.some((a) => a.kind === 'POSITION' && ctx.positionIds.has(a.targetId))) return true
  return false
}

/** The Prisma `OR` matching `noticeAppliesTo`. Kept beside the predicate. */
export function noticeWhereOr(ctx: NoticeStaffContext) {
  return [
    // Whole venue: nothing narrows it. A recipient-only notice must NOT land in
    // this clause, or a personally-addressed retrain notice would go to everyone.
    { AND: [{ audiences: { none: {} } }, { departmentId: null }, { recipients: { none: {} } }] },
    ...(ctx.staffId ? [{ recipients: { some: { staffId: ctx.staffId } } }] : []),
    ...(ctx.departmentId
      ? [
          { departmentId: ctx.departmentId },
          { audiences: { some: { kind: 'DEPARTMENT' as const, targetId: ctx.departmentId } } },
        ]
      : []),
    ...(ctx.sectionIds.size
      ? [{ audiences: { some: { kind: 'SECTION' as const, targetId: { in: [...ctx.sectionIds] } } } }]
      : []),
    ...(ctx.positionIds.size
      ? [{ audiences: { some: { kind: 'POSITION' as const, targetId: { in: [...ctx.positionIds] } } } }]
      : []),
  ]
}
