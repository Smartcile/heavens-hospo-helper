import { WorkerInventoryClient } from '@/components/worker/WorkerInventoryClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function WorkerInventoryPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.inventory.view'))) {
    return <WorkerAccessDenied title="INVENTORY" />
  }
  return <WorkerInventoryClient />
}
