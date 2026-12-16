import { WorkerParkingClient } from '@/components/worker/WorkerParkingClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function ParkingPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.parking.view'))) {
    return <WorkerAccessDenied title="PARKING" />
  }
  return <WorkerParkingClient />
}
