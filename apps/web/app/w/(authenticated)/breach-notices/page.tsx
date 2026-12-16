import { WorkerBreachNoticeClient } from '@/components/worker/WorkerBreachNoticeClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function WorkerBreachNoticesPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.breach-notices.view'))) {
    return <WorkerAccessDenied title="BREACH NOTICES" />
  }
  return <WorkerBreachNoticeClient />
}
