import { WorkerBreachesClient } from '@/components/worker/WorkerBreachesClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function WorkerBreachesPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.breaches.view'))) {
    return <WorkerAccessDenied title="STAFF BREACHES" />
  }
  return <WorkerBreachesClient />
}
