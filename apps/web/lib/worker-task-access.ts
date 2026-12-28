// Worker-side task/checklist authoring (#631). Profile-only: the assigned
// Worker Profile's `worker.tasks.author` key grants full authoring; view alone
// is read-only.
//
// Pure on purpose — the worker task list is a client component and must not
// drag the pg driver into the browser bundle. The DB half is
// `worker-task-access.server.ts`.

export interface WorkerTaskAccess {
  canCreateTask: boolean
  canEditTask: boolean
  canDeleteTask: boolean
  canCreateList: boolean
  canEditList: boolean
  canDeleteList: boolean
  /** Any authoring ability — controls EDIT MODE and the authoring data loads. */
  canAuthor: boolean
}

export const EMPTY_WORKER_TASK_ACCESS: WorkerTaskAccess = {
  canCreateTask: false,
  canEditTask: false,
  canDeleteTask: false,
  canCreateList: false,
  canEditList: false,
  canDeleteList: false,
  canAuthor: false,
}

export const FULL_WORKER_TASK_ACCESS: WorkerTaskAccess = {
  canCreateTask: true,
  canEditTask: true,
  canDeleteTask: true,
  canCreateList: true,
  canEditList: true,
  canDeleteList: true,
  canAuthor: true,
}

/** Resolve a worker's authoring flags from the assigned profile's keys. */
export function resolveWorkerTaskAccess(allowedKeys: readonly string[]): WorkerTaskAccess {
  if (!allowedKeys.includes('worker.tasks.author')) return { ...EMPTY_WORKER_TASK_ACCESS }
  return { ...FULL_WORKER_TASK_ACCESS }
}
