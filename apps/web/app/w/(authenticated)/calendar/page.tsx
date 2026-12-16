import { WorkerCalendarClient } from '@/components/worker/WorkerCalendarClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function WorkerCalendarPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.calendar.view'))) {
    return <WorkerAccessDenied title="MY SCHEDULE" />
  }
  return <WorkerCalendarClient />
}
