import { redirect } from 'next/navigation'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'
import { WorkerStaffDirectoryClient } from '@/components/worker/WorkerStaffDirectoryClient'

// Manager-only staff directory in the worker chrome. Floor staff are redirected
// like /w/training-status; the worker key + role double-check cannot be widened
// by a worker profile.
export default async function WorkerTeamPage() {
  const session = await getWorkerSession()
  if (!session || (session.role !== 'ADMIN' && session.role !== 'MANAGER')) {
    redirect('/w/dashboard')
  }
  if (!(await workerPageAllowed(session, 'worker.team.view'))) {
    return <WorkerAccessDenied title="STAFF DIRECTORY" />
  }
  return <WorkerStaffDirectoryClient />
}
