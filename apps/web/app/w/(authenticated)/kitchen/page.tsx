import { WorkerKitchenClient } from '@/components/worker/WorkerKitchenClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function KitchenPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.kitchen.view'))) {
    return <WorkerAccessDenied title="KITCHEN" />
  }
  return <WorkerKitchenClient />
}
