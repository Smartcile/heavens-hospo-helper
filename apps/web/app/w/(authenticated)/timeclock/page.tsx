import { WorkerTimeclockClient } from '@/components/worker/WorkerTimeclockClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function WorkerTimeclockPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.timeclock.view'))) {
    return <WorkerAccessDenied title="TIME CLOCK" />
  }
  return <WorkerTimeclockClient />
}
