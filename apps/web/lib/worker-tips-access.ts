// Tips are a manager-only feature: only an ADMIN or MANAGER logged into the
// worker view may open the page/tile and see any tip value. A restricted
// manager additionally needs the explicit grants (the role alone is never
// enough), and approval / issuance are separate capabilities — holding
// `performance.tips.approve` never implies `performance.tips.issue` or the
// other way round. The gate lives in one place so the dashboard tile, the page
// and every worker route agree.
//
// Pure on purpose: the page/client bundle must not drag the pg driver in. The
// DB half is `worker-tips-access.server.ts`.

export interface WorkerTipsAccess {
  /** May open `/w/tips`, read amounts and see the dashboard tile. */
  allowed: boolean
  /** May move a share PLANNED → APPROVED (per person or whole period). */
  canApprove: boolean
  /** May move a share APPROVED → ISSUED (mark paid). */
  canIssue: boolean
}

export const EMPTY_WORKER_TIPS_ACCESS: WorkerTipsAccess = {
  allowed: false,
  canApprove: false,
  canIssue: false,
}

export interface WorkerTipsAccessInput {
  role: string | null | undefined
  /** `Staff.restricted` — only meaningful for MANAGER. */
  restricted: boolean
  /** This person's grants at the session venue. */
  grants: readonly string[]
}

/**
 * Resolve the phone capabilities. Mirrors `resolveAccess`: ADMIN bypasses, an
 * unrestricted MANAGER keeps legacy full access, a restricted MANAGER needs
 * `performance.tips.view` plus the matching action grant, and floor STAFF never
 * see tip values.
 */
export function resolveWorkerTipsAccess(input: WorkerTipsAccessInput): WorkerTipsAccess {
  const { role, restricted, grants } = input

  if (role === 'ADMIN') {
    return { allowed: true, canApprove: true, canIssue: true }
  }
  if (role !== 'MANAGER') {
    return { ...EMPTY_WORKER_TIPS_ACCESS }
  }
  if (!restricted) {
    return { allowed: true, canApprove: true, canIssue: true }
  }

  const set = new Set(grants)
  const allowed = set.has('performance.tips.view')
  return {
    allowed,
    canApprove: allowed && set.has('performance.tips.approve'),
    canIssue: allowed && set.has('performance.tips.issue'),
  }
}
