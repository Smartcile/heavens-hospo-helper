'use client'

import { useRouter, useSearchParams } from 'next/navigation'
import { TEAM_TABS, resolveTab, hubUrl } from '@/lib/hub-tabs'
import { LineTabs } from '@/components/admin/LineTabs'
import { StaffClient } from '@/components/admin/StaffClient'
import { RosterClient } from '@/components/admin/RosterClient'
import { AvailabilityAdminClient } from '@/components/admin/AvailabilityAdminClient'
import { ClocksClient } from '@/components/admin/ClocksClient'
import { BreachNoticesPanel } from '@/components/admin/BreachNoticesPanel'
import { StaffBreachesPanel } from '@/components/admin/StaffBreachesPanel'
import { PayrollClient } from '@/components/admin/PayrollClient'

interface TeamClientProps {
  role: string
  sessionVenueId: string
  defaultVenueId?: string | null
  canEditAvailability?: boolean
  canViewStaffBreaches?: boolean
  canCreateStaffBreaches?: boolean
  canResolveStaffBreaches?: boolean
}

export function TeamClient({
  role,
  sessionVenueId,
  defaultVenueId,
  canEditAvailability = true,
  canViewStaffBreaches = false,
  canCreateStaffBreaches = false,
  canResolveStaffBreaches = false,
}: TeamClientProps) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { tab } = resolveTab(TEAM_TABS, searchParams.get('tab'), null)

  function go(nextTab: string) {
    router.push(hubUrl('/admin/team', nextTab), { scroll: false })
  }

  const venueProps = { role, sessionVenueId, defaultVenueId: defaultVenueId ?? undefined }

  return (
    <div className="min-h-screen bg-black flex flex-col">
      <LineTabs tabs={TEAM_TABS} tab={tab} onNavigate={go} />

      <div className="flex-1 p-4 md:p-6">
        {tab === 'staff' && <StaffClient {...venueProps} />}
        {tab === 'roster' && <RosterClient {...venueProps} />}
        {tab === 'availability' && <AvailabilityAdminClient {...venueProps} canEdit={canEditAvailability} />}
        {tab === 'clocks' && <ClocksClient {...venueProps} />}
        {tab === 'breaches' && <BreachNoticesPanel {...venueProps} />}
        {tab === 'staff-breaches' && (
          <StaffBreachesPanel
            {...venueProps}
            canView={canViewStaffBreaches}
            canCreate={canCreateStaffBreaches}
            canResolve={canResolveStaffBreaches}
          />
        )}
        {tab === 'payroll' && <PayrollClient {...venueProps} />}
      </div>
    </div>
  )
}
