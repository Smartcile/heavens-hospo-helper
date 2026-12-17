import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { StaffSummaryPanel } from './StaffSummaryPanel'
import {
  buildStaffSummary,
  summariseStaffAccess,
  summaryBoxPermissions,
  type StaffSummary,
  type StaffSummaryDraft,
} from '@/lib/staff-directory'

function makeSummary(over: Partial<StaffSummaryDraft> = {}): StaffSummary {
  const draft: StaffSummaryDraft = {
    venueId: 'v1',
    venueName: 'MAIN',
    today: '2026-12-18',
    generatedAt: '2026-12-18T00:00:00.000Z',
    person: {
      id: 's1',
      firstName: 'JANE',
      lastName: 'SMITH',
      name: 'JANE SMITH',
      role: 'MANAGER',
      workProfile: 'OPERATIONAL',
      isActive: true,
      venueId: 'v1',
      venueName: 'MAIN',
      shared: false,
      positions: [{ id: 'p1', name: 'DUTY MANAGER', colour: '#0F0' }],
    },
    permissions: summaryBoxPermissions({
      viewerRole: 'ADMIN',
      viewerRestricted: false,
      viewerGrants: [],
      staffParkingEnabled: true,
    }),
    training: {
      requiredCount: 2,
      completedCount: 1,
      missingCount: 1,
      staleCount: 0,
      openFollowUps: 0,
      signOffPending: 0,
      overdue: 0,
      retrainRequests: 0,
      level: 'YELLOW',
      missingGuides: ['SAFETY'],
      staleGuides: [],
    },
    shifts: {
      items: [
        {
          id: 'sh1',
          date: '2026-12-20',
          startTime: '09:00',
          endTime: '17:00',
          positionName: 'BAR',
          tag: null,
          note: null,
        },
      ],
      pendingClaims: 0,
      approvedClaims: 0,
    },
    availability: {
      today: {
        date: '2026-12-18',
        state: 'AVAILABLE',
        available: true,
        timeOff: false,
        status: 'APPROVED',
      },
      days: [
        { date: '2026-12-18', state: 'AVAILABLE', available: true, timeOff: false, status: 'APPROVED' },
        { date: '2026-12-19', state: 'UNAVAILABLE', available: false, timeOff: false, status: 'APPROVED' },
      ],
      pendingRequests: 0,
    },
    activity: {
      since: '2026-11-18',
      tasksDone: 4,
      guideCompletions: 1,
      noticeAcks: 2,
      approvedClockHours: 6.5,
      approvedClockSessions: 2,
    },
    breaches: { total: 0, open: 0, items: [] },
    parking: {
      plates: [{ id: 'pl1', plate: 'ABC123', status: 'ACTIVE', areaName: 'BACK LOT' }],
      pendingRequests: [],
      sharedFrom: null,
      staffParkingEnabled: true,
    },
    licences: {
      total: 1,
      expiring: 0,
      expired: 0,
      items: [
        { id: 'l1', typeName: 'MANAGERS CERT', licenceNumber: 'MC1', expiresOn: '2027-06-01', status: 'VALID' },
      ],
    },
    access: summariseStaffAccess({
      role: 'MANAGER',
      workProfile: 'OPERATIONAL',
      staffRestricted: true,
      viewerRole: 'ADMIN',
      venues: [
        {
          venueId: 'v1',
          venueName: 'MAIN',
          isHome: true,
          operationalShare: false,
          adminAccessLink: true,
          manualGrants: ['team.staff.view'],
          customRole: { id: 'r1', name: 'ROSTER ONLY', permissionKeys: ['team.roster.view'] },
          workerProfile: { id: 'wp1', name: 'FLOOR ESSENTIALS', permissionKeys: ['worker.tasks.view'] },
          anyRoleAssigned: true,
        },
      ],
    }),
    ...over,
  }
  return buildStaffSummary(draft)
}

describe('StaffSummaryPanel', () => {
  it('renders every box and routes worker taps to the worker training/breach views', () => {
    const summary = makeSummary()
    render(<StaffSummaryPanel summary={summary} mode="worker" />)

    expect(screen.getByText('TRAINING')).toBeTruthy()
    expect(screen.getByText('1 MISSING')).toBeTruthy()
    expect(screen.getByTestId('summary-box-training').getAttribute('href')).toBe(
      '/w/training-status?staffId=s1',
    )
    expect(screen.getByTestId('summary-box-breaches').getAttribute('href')).toBe(
      '/w/breaches?staffId=s1',
    )
    // Shifts has no worker page — tapping opens the in-panel detail list.
    fireEvent.click(screen.getByTestId('summary-box-shifts'))
    expect(screen.getByText('2026-12-20 · 09:00–17:00')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '← BOXES' }))
    expect(screen.getByTestId('summary-box-shifts')).toBeTruthy()
  })

  it('links admin box taps to the matching admin tabs with ?staffId=', () => {
    render(<StaffSummaryPanel summary={makeSummary()} mode="admin" />)
    expect(screen.getByTestId('summary-box-training').getAttribute('href')).toBe(
      '/admin/training?tab=status&staffId=s1',
    )
    expect(screen.getByTestId('summary-box-shifts').getAttribute('href')).toBe(
      '/admin/team?tab=roster&staffId=s1',
    )
    expect(screen.getByTestId('summary-box-availability').getAttribute('href')).toBe(
      '/admin/team?tab=availability&staffId=s1',
    )
    expect(screen.getByTestId('summary-box-activity').getAttribute('href')).toBe(
      '/admin/reports?staffId=s1',
    )
    expect(screen.getByTestId('summary-box-breaches').getAttribute('href')).toBe(
      '/admin/team?tab=staff-breaches&staffId=s1',
    )
    expect(screen.getByTestId('summary-box-parking').getAttribute('href')).toBe(
      '/admin/settings?tab=ftp',
    )
    expect(screen.getByTestId('summary-box-licences').getAttribute('href')).toBe(
      '/admin/team?tab=licences&staffId=s1',
    )
  })

  it('opens the read-only access detail and only offers OPEN ACCESS CONTROLS for an ADMIN viewer', () => {
    const onOpenAccessControls = vi.fn()
    const { rerender } = render(
      <StaffSummaryPanel
        summary={makeSummary()}
        mode="admin"
        onOpenAccessControls={onOpenAccessControls}
      />,
    )
    fireEvent.click(screen.getByTestId('summary-box-access'))
    expect(screen.getByText('ROSTER ONLY (1 KEYS)')).toBeTruthy()
    expect(screen.getByText('FLOOR ESSENTIALS')).toBeTruthy()
    expect(screen.getByText(/ADMIN AREAS:/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'OPEN ACCESS CONTROLS' }))
    expect(onOpenAccessControls).toHaveBeenCalledTimes(1)

    // A non-ADMIN viewer gets the same information read-only (no edit button).
    const managerSummary = makeSummary({
      access: summariseStaffAccess({
        role: 'MANAGER',
        workProfile: 'OPERATIONAL',
        staffRestricted: false,
        viewerRole: 'MANAGER',
        venues: [
          {
            venueId: 'v1',
            venueName: 'MAIN',
            isHome: true,
            operationalShare: false,
            adminAccessLink: true,
            manualGrants: [],
            customRole: null,
            workerProfile: null,
            anyRoleAssigned: false,
          },
        ],
      }),
    })
    rerender(
      <StaffSummaryPanel summary={managerSummary} mode="worker" onOpenAccessControls={onOpenAccessControls} />,
    )
    expect(screen.getByTestId('staff-summary-detail')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'OPEN ACCESS CONTROLS' })).toBeNull()
  })

  it('renders denied boxes as NO ACCESS (never hidden) with no tap target', () => {
    const summary = makeSummary({
      permissions: summaryBoxPermissions({
        viewerRole: 'MANAGER',
        viewerRestricted: true,
        viewerGrants: ['team.roster.view'],
        staffParkingEnabled: true,
      }),
    })
    render(<StaffSummaryPanel summary={summary} mode="worker" />)
    const training = screen.getByTestId('summary-box-training')
    expect(training.getAttribute('aria-disabled')).toBe('true')
    expect(training.tagName).not.toBe('A')
    expect(screen.getAllByText('NO ACCESS').length).toBeGreaterThanOrEqual(6)
    expect(screen.getByTestId('summary-box-shifts').tagName).toBe('BUTTON')
  })
})
