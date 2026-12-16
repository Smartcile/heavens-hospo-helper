import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { workerTaskAccess } from '@/lib/worker-task-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'
import { WorkerTasksClient } from '@/components/worker/WorkerTasksClient'

export default async function WorkerTasksPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.tasks.view'))) {
    return <WorkerAccessDenied title="TASKS" />
  }
  const access = await workerTaskAccess(session)
  return (
    <WorkerTasksClient
      role={session?.role ?? null}
      sessionVenueId={session?.venueId ?? null}
      access={access}
    />
  )
}
