// Worker-side notice management (#631). Profile-only: the assigned Worker
// Profile grants the notice workflow keys directly.
//
// Pure on purpose — the worker notices client imports the type, and must not
// drag the pg driver into the browser bundle. DB half: `.server.ts`.

export interface WorkerNoticeAccess {
  /** `worker.notices.view` — read notices and staff events. */
  canView: boolean
  /** `worker.notices.manage` — create/edit a notice or staff event. */
  canPost: boolean
  /** `worker.notices.manage` — delete a notice. */
  canDelete: boolean
}

export const EMPTY_WORKER_NOTICE_ACCESS: WorkerNoticeAccess = {
  canView: false,
  canPost: false,
  canDelete: false,
}

export const FULL_WORKER_NOTICE_ACCESS: WorkerNoticeAccess = {
  canView: true,
  canPost: true,
  canDelete: true,
}

export function resolveWorkerNoticeAccessFromKeys(
  allowedKeys: readonly string[],
): WorkerNoticeAccess {
  const set = new Set(allowedKeys)
  return {
    canView: set.has('worker.notices.view'),
    canPost: set.has('worker.notices.manage'),
    canDelete: set.has('worker.notices.manage'),
  }
}
