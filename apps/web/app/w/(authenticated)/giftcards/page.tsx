import { WorkerGiftCardsClient } from '@/components/worker/WorkerGiftCardsClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerPageAllowed } from '@/lib/worker-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function WorkerGiftCardsPage() {
  const session = await getWorkerSession()
  if (!(await workerPageAllowed(session, 'worker.giftcards.view'))) {
    return <WorkerAccessDenied title="GIFT CARDS" />
  }
  return <WorkerGiftCardsClient />
}
