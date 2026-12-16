import { WorkerDeliveriesClient } from '@/components/worker/WorkerDeliveriesClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function DeliveriesPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.deliveries.view'))) {
    return <WorkerAccessDenied title="DELIVERIES" />
  }
  return <WorkerDeliveriesClient />
}
