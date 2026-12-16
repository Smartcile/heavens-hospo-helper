import { WorkerFloorPlan } from '@/components/worker/WorkerFloorPlan'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function WorkerFloorPlanPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.floorplan.view'))) {
    return <WorkerAccessDenied title="FLOOR PLAN" />
  }
  return <WorkerFloorPlan />
}
