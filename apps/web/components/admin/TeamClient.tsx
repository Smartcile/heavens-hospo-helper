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
import { MeetingsClient } from '@/components/admin/MeetingsClient'
import { LicenceRegisterClient } from '@/components/admin/LicenceRegisterClient'
import { VenueScopeNotice } from '@/components/admin/VenueScopeNotice'

interface TeamClientProps {
  role: string
  sessionVenueId: string
  defaultVenueId?: string | null
  /** Venue-local today for the Clocks tab date (#419); absent under ALL VENUES. */
  venueToday?: string
  canEditAvailability?: boolean
  canViewStaffBreaches?: boolean
  canCreateStaffBreaches?: boolean
  canResolveStaffBreaches?: boolean
  canViewMeetings?: boolean
  canManageMeetings?: boolean
  canViewLicences?: boolean
  canEditLicences?: boolean
  canManageWorkerProfiles?: boolean
  canTransfer?: boolean
  canViewHiddenPay?: boolean
  canViewContacts?: boolean
  canEditContacts?: boolean
}

export function TeamClient({
  role,
  sessionVenueId,
  defaultVenueId,
  venueToday,
  canEditAvailability = true,
  canViewStaffBreaches = false,
  canCreateStaffBreaches = false,
  canResolveStaffBreaches = false,
  canViewMeetings = false,
  canManageMeetings = false,
  canViewLicences = false,
  canEditLicences = false,
  canManageWorkerProfiles = false,
  canTransfer = false,
  canViewHiddenPay,
  canViewContacts = false,
  canEditContacts = false,
}: TeamClientProps) {
  const router = useRouter()
  const searchParams = useSearchParams()
  // Filter BEFORE resolveTab: a restricted manager opening a hidden
  // ?tab=meetings / ?tab=licences URL falls back to STAFF rather than rendering
  // an ungranted tab.
  const tabs = TEAM_TABS.filter(
    (t) => (t.id !== 'meetings' || canViewMeetings) && (t.id !== 'licences' || canViewLicences),
  )
  const { tab } = resolveTab(tabs, searchParams.get('tab'), null)

  function go(nextTab: string) {
    router.push(hubUrl('/admin/team', nextTab), { scroll: false })
  }

  const venueProps = { role, sessionVenueId, defaultVenueId: defaultVenueId ?? undefined }
  // Staff summary deep links carry ?staffId= — passed through once to the tab
  // client so it can pre-select the person.
  const initialStaffId = searchParams.get('staffId') ?? undefined

  return (
    <div className="min-h-screen bg-black flex flex-col">
      <LineTabs tabs={tabs} tab={tab} onNavigate={go} />
      <div className="px-4 md:px-6 pt-3">
        <VenueScopeNotice />
      </div>

      <div className="flex-1 p-4 md:p-6">
        {tab === 'staff' && (
          <StaffClient
            {...venueProps}
            canViewLicences={canViewLicences}
            canEditLicences={canEditLicences}
            canManageWorkerProfiles={canManageWorkerProfiles}
            canViewHiddenPay={canViewHiddenPay}
            canViewContacts={canViewContacts}
            canEditContacts={canEditContacts}
          />
        )}
        {tab === 'licences' && (
          <LicenceRegisterClient
            {...venueProps}
            canView={canViewLicences}
            canEdit={canEditLicences}
            initialStaffId={initialStaffId}
          />
        )}
        {tab === 'roster' && <RosterClient {...venueProps} initialStaffId={initialStaffId} />}
        {tab === 'meetings' && (
          <MeetingsClient {...venueProps} canManage={canManageMeetings} />
        )}
        {tab === 'availability' && (
          <AvailabilityAdminClient
            {...venueProps}
            canEdit={canEditAvailability}
            initialStaffId={initialStaffId}
          />
        )}
        {tab === 'clocks' && (
          <ClocksClient
            {...venueProps}
            venueToday={venueToday}
            initialStaffId={initialStaffId}
            canTransfer={canTransfer}
          />
        )}
        {tab === 'breaches' && <BreachNoticesPanel {...venueProps} />}
        {tab === 'staff-breaches' && (
          <StaffBreachesPanel
            {...venueProps}
            canView={canViewStaffBreaches}
            canCreate={canCreateStaffBreaches}
            canResolve={canResolveStaffBreaches}
            initialStaffId={initialStaffId}
          />
        )}
        {tab === 'payroll' && <PayrollClient {...venueProps} />}
      </div>
    </div>
  )
}
