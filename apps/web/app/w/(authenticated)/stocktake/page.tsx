import { WorkerStocktakeClient } from './WorkerStocktakeClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function StocktakePage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.stocktake.view'))) {
    return <WorkerAccessDenied title="STOCKTAKE" />
  }
  return <WorkerStocktakeClient />
}
