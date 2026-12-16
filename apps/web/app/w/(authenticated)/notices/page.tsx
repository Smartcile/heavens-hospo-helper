import { WorkerNoticesClient } from '@/components/worker/WorkerNoticesClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function WorkerNoticesPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.notices.view'))) {
    return <WorkerAccessDenied title="NOTICES" />
  }
  return <WorkerNoticesClient />
}
