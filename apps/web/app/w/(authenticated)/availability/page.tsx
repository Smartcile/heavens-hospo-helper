import { WorkerAvailabilityClient } from '@/components/worker/WorkerAvailabilityClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function WorkerAvailabilityPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.availability.view'))) {
    return <WorkerAccessDenied title="MY AVAILABILITY" />
  }
  return <WorkerAvailabilityClient />
}
