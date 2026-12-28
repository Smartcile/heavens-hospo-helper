// Worker TIPS desk (#631). Profile-only: the assigned Worker Profile's
// `worker.tips.view` opens the page/tile, and `worker.tips.approve` /
// `worker.tips.issue` gate the two actions independently.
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

/** Resolve phone capabilities from the assigned Worker Profile's keys. */
export function resolveWorkerTipsAccess(allowedKeys: readonly string[]): WorkerTipsAccess {
  const set = new Set(allowedKeys)
  const allowed = set.has('worker.tips.view')
  return {
    allowed,
    canApprove: allowed && set.has('worker.tips.approve'),
    canIssue: allowed && set.has('worker.tips.issue'),
  }
}
