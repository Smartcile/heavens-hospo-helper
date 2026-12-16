import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'
import { HelpClient } from '@/components/admin/HelpClient'

export default async function WorkerHelpPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.help.view'))) {
    return <WorkerAccessDenied title="HEAVENLY HELP" />
  }
  return (
    <div className="p-4">
      <HelpClient endpoint="/api/worker/help" />
    </div>
  )
}
