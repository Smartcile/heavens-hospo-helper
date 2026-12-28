import { describe, it, expect } from 'vitest'
import {
  resolveWorkerTaskAccess,
  EMPTY_WORKER_TASK_ACCESS,
  FULL_WORKER_TASK_ACCESS,
} from '@/lib/worker-task-access'

describe('resolveWorkerTaskAccess', () => {
  it('grants full authoring with worker.tasks.author', () => {
    expect(resolveWorkerTaskAccess(['worker.tasks.view', 'worker.tasks.author'])).toEqual(
      FULL_WORKER_TASK_ACCESS,
    )
  })

  it('gives view-only profiles no authoring abilities', () => {
    expect(resolveWorkerTaskAccess([])).toEqual(EMPTY_WORKER_TASK_ACCESS)
    expect(resolveWorkerTaskAccess(['worker.tasks.view'])).toEqual(EMPTY_WORKER_TASK_ACCESS)
  })

  it('ignores admin-side keys', () => {
    expect(resolveWorkerTaskAccess(['execution.tasks.edit', 'execution.tasks.create'])).toEqual(
      EMPTY_WORKER_TASK_ACCESS,
    )
  })
})
