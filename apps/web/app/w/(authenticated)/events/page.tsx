import { WorkerEventsClient } from '@/components/worker/WorkerEventsClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function WorkerEventsPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.events.view'))) {
    return <WorkerAccessDenied title="EVENTS" />
  }
  return <WorkerEventsClient />
}
