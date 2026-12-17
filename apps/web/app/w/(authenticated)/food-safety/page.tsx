import { WorkerFoodSafetyClient } from '@/components/worker/WorkerFoodSafetyClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function FoodSafetyPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.food-safety.view'))) {
    return <WorkerAccessDenied title="FOOD SAFETY" />
  }
  return <WorkerFoodSafetyClient />
}
