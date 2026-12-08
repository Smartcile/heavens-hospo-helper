// Worker-side notice management. Deliberately stricter than the older worker
// helpers (`worker-guide-access.ts`, `worker-event-access.ts` let every MANAGER
// through): this mirrors the ADMIN ROUTES' effective rule —
//
//   ADMIN              → always allowed
//   MANAGER            → allowed unless `Staff.restricted`
//   restricted MANAGER → only with the matching StaffPermission grant
//   STAFF              → only with the matching grant
//
// The owner asked for worker-view notice create/edit/delete and response
// viewing, so a granted floor STAFF member does get the action. Writes stay
// grant-gated; response visibility is the separate per-role setting.
//
// Pure on purpose — the worker notices client imports the type, and must not
// drag the pg driver into the browser bundle. DB half: `.server.ts`.

export interface WorkerNoticeAccess {
  /** `notices.notices.view` — the manage/staff-event surfaces and reads. */
  canView: boolean
  /** `notices.notices.post` — create/edit a notice. */
  canPost: boolean
  /** `notices.notices.delete` — delete a notice. */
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

export function resolveWorkerNoticeAccess(
  role: string | null | undefined,
  restricted: boolean,
  grants: readonly string[],
): WorkerNoticeAccess {
  if (role === 'ADMIN') return { ...FULL_WORKER_NOTICE_ACCESS }
  if (role === 'MANAGER' && !restricted) return { ...FULL_WORKER_NOTICE_ACCESS }
  if (role !== 'MANAGER' && role !== 'STAFF') return { ...EMPTY_WORKER_NOTICE_ACCESS }

  const set = new Set(grants)
  return {
    canView: set.has('notices.notices.view'),
    canPost: set.has('notices.notices.post'),
    canDelete: set.has('notices.notices.delete'),
  }
}
