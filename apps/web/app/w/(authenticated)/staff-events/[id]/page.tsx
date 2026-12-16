import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'
import { WorkerStaffEventClient } from '@/components/worker/WorkerStaffEventClient'

export default async function WorkerStaffEventPage({ params }: { params: { id: string } }) {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.notices.view'))) {
    return <WorkerAccessDenied title="STAFF EVENTS" />
  }
  return <WorkerStaffEventClient id={params.id} />
}
