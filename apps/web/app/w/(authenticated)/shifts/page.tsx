import { WorkerShiftsClient } from '@/components/worker/WorkerShiftsClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function WorkerShiftsPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.shifts.view'))) {
    return <WorkerAccessDenied title="AVAILABLE SHIFTS" />
  }
  return <WorkerShiftsClient />
}
