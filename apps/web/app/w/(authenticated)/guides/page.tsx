import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'
import { WorkerGuidesClient } from '@/components/worker/WorkerGuidesClient'

export default async function GuidesPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.guides.view'))) {
    return <WorkerAccessDenied title="MY GUIDES" />
  }
  return <WorkerGuidesClient role={session?.role ?? 'STAFF'} />
}
