import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'
import { WorkerBreachNoticeClient } from '@/components/worker/WorkerBreachNoticeClient'

export default async function WorkerBreachNoticePage({ params }: { params: { id: string } }) {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.breach-notices.view'))) {
    return <WorkerAccessDenied title="BREACH NOTICES" />
  }
  return <WorkerBreachNoticeClient initialId={params.id} />
}
