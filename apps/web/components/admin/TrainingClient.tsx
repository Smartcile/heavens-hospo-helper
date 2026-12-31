'use client'

import { useCallback } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { TRAINING_TABS, resolveTab, hubUrl } from '@/lib/hub-tabs'
import { LineTabs } from '@/components/admin/LineTabs'
import { GuidesClient } from '@/components/admin/GuidesClient'
import { GuideTemplatesIndex } from '@/components/admin/GuideTemplatesIndex'
import { PathwaysClient } from '@/components/admin/PathwaysClient'
import { TrainingStatusClient } from '@/components/admin/TrainingStatusClient'
import { VenueScopeNotice } from '@/components/admin/VenueScopeNotice'

interface TrainingClientProps {
  role: string
  sessionVenueId: string
  defaultVenueId?: string | null
  /** Without training.playbook.create, ?menu= shows a read-only notice, not a prefilled editor. */
  canCreateGuides?: boolean
}

export function TrainingClient({ role, sessionVenueId, defaultVenueId, canCreateGuides = true }: TrainingClientProps) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { tab } = resolveTab(TRAINING_TABS, searchParams.get('tab'), null)
  // `?menu=<id>` is the menu builder's REFERENCE TABLE → shortcut. GuidesClient
  // consumes it once, then we drop it so a reload cannot reopen the popup.
  const initialMenuId = searchParams.get('menu')
  // ?staffId= prefills the training board to one person (Staff summary deep link).
  const initialStaffId = searchParams.get('staffId') ?? undefined

  function go(nextTab: string) {
    router.push(hubUrl('/admin/training', nextTab), { scroll: false })
  }

  const handleInitialMenu = useCallback(() => {
    router.replace(hubUrl('/admin/training', 'playbook'), { scroll: false })
  }, [router])

  const venueProps = { role, sessionVenueId, defaultVenueId: defaultVenueId ?? undefined }

  return (
    <div className="min-h-screen bg-black flex flex-col">
      <LineTabs tabs={TRAINING_TABS} tab={tab} onNavigate={go} />
      <div className="px-4 md:px-6 pt-3">
        <VenueScopeNotice />
      </div>

      <div className="flex-1 p-4 md:p-6">
        {tab === 'playbook' && (
          <GuidesClient
            {...venueProps}
            initialMenuId={initialMenuId}
            onInitialMenuHandled={handleInitialMenu}
            canCreateGuides={canCreateGuides}
          />
        )}
        {tab === 'templates' && <GuideTemplatesIndex {...venueProps} />}
        {tab === 'pathways' && <PathwaysClient {...venueProps} />}
        {tab === 'status' && (
          <TrainingStatusClient {...venueProps} initialStaffId={initialStaffId} />
        )}
      </div>
    </div>
  )
}
