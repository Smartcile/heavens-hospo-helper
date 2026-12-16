import { redirect } from 'next/navigation'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'
import { TrainingStatusClient } from '@/components/admin/TrainingStatusClient'

// Manager view of the training board inside the worker chrome. Managers reach
// this after switching from the admin panel, so the admin session that backs
// the training APIs is present.
export default async function WorkerTrainingStatusPage() {
  const session = await getWorkerSession()
  if (!session || (session.role !== 'ADMIN' && session.role !== 'MANAGER')) {
    redirect('/w/dashboard')
  }
  if (!(await workerPageAllowed(session, 'worker.training-status.view'))) {
    return <WorkerAccessDenied title="TRAINING STATUS" />
  }

  return (
    <div className="min-h-screen bg-black p-4">
      <TrainingStatusClient
        role={session.role}
        sessionVenueId={session.venueId}
        defaultVenueId={session.venueId}
      />
    </div>
  )
}
