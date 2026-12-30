import { describe, expect, it } from 'vitest'
import {
  activityBoxContent,
  availabilityBoxContent,
  breachesBoxContent,
  buildStaffDirectoryGroups,
  buildStaffSummary,
  contactBoxContent,
  licencesBoxContent,
  parkingBoxContent,
  shiftsBoxContent,
  summariseStaffAccess,
  summaryBoxPermissions,
  trainingBoxContent,
  STAFF_SUMMARY_BOX_KEYS,
  type StaffDirectoryTile,
  type StaffSummaryDraft,
} from './staff-directory'
import { PERMISSION_TREE } from './permissions/registry'

function tile(id: string, firstName: string, positions: StaffDirectoryTile['positions']): StaffDirectoryTile {
  return {
    id,
    firstName,
    lastName: 'TEST',
    name: `${firstName} TEST`,
    workProfile: 'OPERATIONAL',
    isActive: true,
    venueId: 'v1',
    venueName: 'MAIN',
    shared: false,
    positions,
  }
}

describe('buildStaffDirectoryGroups', () => {
  it('groups tiles under the highest-ranked position and keeps unassigned last', () => {
    const bar = { id: 'p2', name: 'BAR', colour: '#F00' }
    const duty = { id: 'p1', name: 'DUTY MANAGER', colour: '#0F0' }
    const staff = [
      tile('s1', 'ANN', [bar]),
      tile('s2', 'BEA', [duty, bar]),
      tile('s3', 'CAT', []),
    ]
    const groups = buildStaffDirectoryGroups(staff, [duty, bar])
    expect(groups.map((g) => g.label)).toEqual(['DUTY MANAGER', 'BAR', 'NO POSITION'])
    expect(groups[0].items.map((s) => s.id)).toEqual(['s2'])
    expect(groups[1].items.map((s) => s.id)).toEqual(['s1'])
    expect(groups[2].items.map((s) => s.id)).toEqual(['s3'])
  })

  it('falls back to encounter order when no venue positions are given', () => {
    const bar = { id: 'p2', name: 'BAR', colour: null }
    const kitchen = { id: 'p3', name: 'KITCHEN', colour: null }
    const groups = buildStaffDirectoryGroups(
      [tile('s1', 'ANN', [bar]), tile('s2', 'BEA', [kitchen])],
      [],
    )
    expect(groups.map((g) => g.label)).toEqual(['BAR', 'KITCHEN'])
  })
})

describe('summaryBoxPermissions', () => {
  const ctx = (over: Partial<Parameters<typeof summaryBoxPermissions>[0]> = {}) => ({
    viewerGrants: [
      'team.staff.view',
      'training.playbook.view',
      'team.roster.view',
      'team.availability.view',
      'performance.reports.view',
      'team.staffbreaches.view',
      'team.licences.view',
      'team.staff.contacts',
      'performance.tips.view',
      'settings.integrations.manage',
    ],
    staffParkingEnabled: true,
    ...over,
  })

  it('allows exactly the boxes the viewer holds keys for', () => {
    const perms = summaryBoxPermissions(ctx())
    for (const key of STAFF_SUMMARY_BOX_KEYS) {
      expect(perms[key].allowed).toBe(true)
    }
  })

  it('denies boxes without the matching key (no role bypass)', () => {
    const perms = summaryBoxPermissions(ctx({ viewerGrants: ['team.roster.view', 'team.licences.view'] }))
    expect(perms.shifts.allowed).toBe(true)
    expect(perms.licences.allowed).toBe(true)
    expect(perms.training).toEqual({ allowed: false, reason: 'NO ACCESS' })
    expect(perms.availability.allowed).toBe(false)
    expect(perms.activity.allowed).toBe(false)
    expect(perms.breaches.allowed).toBe(false)
    expect(perms.parking.allowed).toBe(false)
    expect(perms.access.allowed).toBe(false)
    expect(perms.contact.allowed).toBe(false)
  })

  it('access box needs team.staff.view', () => {
    const perms = summaryBoxPermissions(ctx({ viewerGrants: ['team.staff.view'] }))
    expect(perms.access.allowed).toBe(true)
    expect(summaryBoxPermissions(ctx({ viewerGrants: [] })).access.allowed).toBe(false)
  })

  it('contact box needs admin team.staff.contacts or worker.team.contacts', () => {
    // team.staff.view alone must never expose contact details.
    expect(summaryBoxPermissions(ctx({ viewerGrants: ['team.staff.view'] })).contact).toEqual({
      allowed: false,
      reason: 'NO ACCESS',
    })
    expect(summaryBoxPermissions(ctx({ viewerGrants: ['team.staff.contacts'] })).contact.allowed).toBe(
      true,
    )
    expect(
      summaryBoxPermissions(
        ctx({ viewerGrants: [], viewerWorkerKeys: ['worker.team.view', 'worker.team.contacts'] }),
      ).contact.allowed,
    ).toBe(true)
    // worker.team.call alone (call-only worker) does not expose contacts.
    expect(
      summaryBoxPermissions(
        ctx({ viewerGrants: [], viewerWorkerKeys: ['worker.team.view', 'worker.team.call'] }),
      ).contact.allowed,
    ).toBe(false)
  })

  it('parking is gated on the integrations key, staff parking enabled and a broken share fails closed', () => {
    expect(summaryBoxPermissions(ctx({ staffParkingEnabled: false })).parking).toEqual({
      allowed: false,
      reason: 'STAFF PARKING IS NOT ENABLED',
    })
    expect(summaryBoxPermissions(ctx({ ftpShareBroken: true })).parking).toEqual({
      allowed: false,
      reason: 'FREE THE PARKING SHARE IS BROKEN',
    })
    expect(
      summaryBoxPermissions(ctx({ viewerGrants: ['team.staff.view'], staffParkingEnabled: true })).parking,
    ).toEqual({ allowed: false, reason: 'NO ACCESS' })
  })

  it('activity accepts either reports view or export grants', () => {
    const view = summaryBoxPermissions(ctx({ viewerGrants: ['performance.reports.view'] }))
    expect(view.activity.allowed).toBe(true)
    const exp = summaryBoxPermissions(ctx({ viewerGrants: ['performance.reports.export'] }))
    expect(exp.activity.allowed).toBe(true)
  })
})

describe('box content builders', () => {
  it('training headline counts missing/stale/sign-off and sets the tone', () => {
    const content = trainingBoxContent({
      requiredCount: 4,
      completedCount: 2,
      missingCount: 1,
      staleCount: 1,
      openFollowUps: 0,
      signOffPending: 0,
      overdue: 0,
      retrainRequests: 0,
      level: 'RED',
      missingGuides: ['SAFETY'],
      staleGuides: ['ALLERGENS'],
    })
    expect(content.headline).toBe('1 MISSING · 1 STALE')
    expect(content.tone).toBe('bad')
    expect(content.lines[0]).toContain('MISSING: SAFETY')
  })

  it('availability PARTIAL counts as available', () => {
    const content = availabilityBoxContent({
      today: {
        date: '2026-12-18',
        state: 'PARTIAL',
        available: true,
        timeOff: false,
        status: 'APPROVED',
      },
      days: [
        { date: '2026-12-18', state: 'PARTIAL', available: true, timeOff: false, status: 'APPROVED' },
        { date: '2026-12-19', state: 'AVAILABLE', available: true, timeOff: false, status: 'APPROVED' },
        { date: '2026-12-20', state: 'UNAVAILABLE', available: false, timeOff: true, status: 'APPROVED' },
      ],
      pendingRequests: 0,
    })
    expect(content.headline).toBe('PARTIAL TODAY')
    expect(content.tone).toBe('good')
    expect(content.lines.join(' ')).toContain('NEXT 7 DAYS: 1 AVAILABLE · 1 UNAVAILABLE')
  })

  it('shifts / activity / breaches / parking / licences headlines', () => {
    expect(shiftsBoxContent({ items: [], pendingClaims: 0, approvedClaims: 0 }).headline).toBe('NO SHIFTS')
    expect(
      shiftsBoxContent({
        items: [{ id: '1', date: '2026-12-19', startTime: '09:00', endTime: '17:00', positionName: 'BAR', tag: null, note: null }],
        pendingClaims: 1,
        approvedClaims: 0,
      }).headline,
    ).toBe('1 SHIFT NEXT 14 DAYS')
    expect(
      activityBoxContent({
        since: '2026-11-18',
        tasksDone: 5,
        guideCompletions: 2,
        noticeAcks: 3,
        approvedClockHours: 12.5,
        approvedClockSessions: 4,
      }).headline,
    ).toBe('5 TASKS DONE')
    expect(breachesBoxContent({ total: 2, open: 1, items: [] }).headline).toBe('1 OPEN')
    expect(
      parkingBoxContent({
        plates: [{ id: 'p', plate: 'ABC123', status: 'ACTIVE', areaName: 'BACK LOT' }],
        pendingRequests: [],
        sharedFrom: null,
        staffParkingEnabled: true,
      }).headline,
    ).toBe('ABC123')
    expect(
      licencesBoxContent({
        total: 2,
        expiring: 1,
        expired: 0,
        items: [],
      }).headline,
    ).toBe('1 NEED ATTENTION')
    expect(
      contactBoxContent({
        phone: '021 555 0100',
        contactEmail: 'staff@example.com',
        address: '12 TEST ST',
        emergencyContactName: null,
        emergencyContactPhone: null,
        emergencyContactRelationship: null,
        calls: [],
      }),
    ).toMatchObject({
      headline: '021 555 0100',
      tone: 'neutral',
    })
    expect(
      contactBoxContent({
        phone: null,
        contactEmail: null,
        address: null,
        emergencyContactName: null,
        emergencyContactPhone: null,
        emergencyContactRelationship: null,
        calls: [],
      }).headline,
    ).toBe('NO CONTACT DETAILS')
  })
})

describe('summariseStaffAccess', () => {
  it('reports the access role areas and worker profile keys per venue', () => {
    const access = summariseStaffAccess({
      workProfile: 'OPERATIONAL',
      canEdit: true,
      venues: [
        {
          venueId: 'v1',
          venueName: 'MAIN',
          isHome: true,
          operationalShare: false,
          adminAccessLink: true,
          customRole: { id: 'r1', name: 'ROSTER ONLY', permissionKeys: ['team.roster.view', 'team.roster.edit'] },
          workerProfile: { id: 'wp1', name: 'FLOOR ESSENTIALS', permissionKeys: ['worker.tasks.view', 'worker.kitchen.view'] },
        },
      ],
    })
    expect(access.canEdit).toBe(true)
    const venue = access.venues[0]
    expect(venue.customRoleName).toBe('ROSTER ONLY')
    expect(venue.adminAccess).toBe(true)
    expect(venue.adminAreas).toEqual(['TEAM & PAY'])
    expect(venue.workerProfileName).toBe('FLOOR ESSENTIALS')
    expect(venue.workerAreas).toEqual(['TASKS', 'KITCHEN'])
    expect(venue.workerDenied).toBe(false)
  })

  it('denies admin access with no access role and worker access with no profile', () => {
    const access = summariseStaffAccess({
      workProfile: 'ADMIN_ONLY',
      canEdit: false,
      venues: [
        {
          venueId: 'v1',
          venueName: 'MAIN',
          isHome: true,
          operationalShare: false,
          adminAccessLink: true,
          customRole: null,
          workerProfile: null,
        },
        {
          venueId: 'v2',
          venueName: 'OTHER',
          isHome: false,
          operationalShare: false,
          adminAccessLink: true,
          customRole: null,
          workerProfile: null,
        },
      ],
    })
    expect(access.venues[0].adminAccess).toBe(false)
    expect(access.venues[0].adminAreas).toEqual([])
    expect(access.venues[0].workerDenied).toBe(true)
    expect(access.venues[1].venueAccess).toBe('ADMIN ACCESS')
    expect(access.venues[1].workerDenied).toBe(true)
  })

  it('a dead worker profile assignment denies worker access', () => {
    const access = summariseStaffAccess({
      workProfile: 'OPERATIONAL',
      canEdit: false,
      venues: [
        {
          venueId: 'v1',
          venueName: 'MAIN',
          isHome: true,
          operationalShare: false,
          adminAccessLink: false,
          customRole: null,
          workerProfile: null,
          workerProfileDead: true,
        },
      ],
    })
    expect(access.venues[0].workerDenied).toBe(true)
  })
})

describe('buildStaffSummary', () => {
  const person = {
    id: 's1',
    firstName: 'JANE',
    lastName: 'SMITH',
    name: 'JANE SMITH',
    workProfile: 'OPERATIONAL' as const,
    isActive: true,
    venueId: 'v1',
    venueName: 'MAIN',
    shared: false,
    positions: [],
  }

  const draft = (over: Partial<StaffSummaryDraft> = {}): StaffSummaryDraft => ({
    venueId: 'v1',
    venueName: 'MAIN',
    today: '2026-12-18',
    generatedAt: '2026-12-18T00:00:00.000Z',
    person,
    permissions: summaryBoxPermissions({
      viewerGrants: ['team.roster.view'],
      staffParkingEnabled: true,
    }),
    // A denied box still carrying data must be stripped (second line of defence).
    training: {
      requiredCount: 1,
      completedCount: 0,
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
    shifts: { items: [], pendingClaims: 0, approvedClaims: 0 },
    ...over,
  })

  it('renders denied boxes as NO ACCESS and strips their data', () => {
    const summary = buildStaffSummary(draft())
    const training = summary.boxes.find((b) => b.key === 'training')!
    expect(training.allowed).toBe(false)
    expect(training.headline).toBe('NO ACCESS')
    expect(training.lines).toEqual([])
    expect(summary.training).toBeUndefined()
    expect(summary.shifts).toBeDefined()
    const shifts = summary.boxes.find((b) => b.key === 'shifts')!
    expect(shifts.allowed).toBe(true)
    expect(shifts.headline).toBe('NO SHIFTS')
    expect(summary.boxes.map((b) => b.key)).toEqual([...STAFF_SUMMARY_BOX_KEYS])
  })

  const contactData = {
    phone: '021 555 0100',
    contactEmail: 'staff@example.com',
    address: '12 TEST ST',
    emergencyContactName: 'SAM PLACEHOLDER',
    emergencyContactPhone: '021 555 0101',
    emergencyContactRelationship: 'PARTNER',
    calls: [
      {
        id: 'c1',
        staffId: 's1',
        calledById: 's2',
        calledByName: 'CALLER ONE',
        calledAt: '2026-12-18T09:30:00.000Z',
        note: 'Rang about shift',
      },
    ],
  }

  it('strips contact data when the contact box is denied and carries canLogCall', () => {
    const summary = buildStaffSummary(draft({ contact: contactData, canLogCall: true }))
    expect(summary.contact).toBeUndefined()
    expect(summary.boxes.find((b) => b.key === 'contact')).toMatchObject({
      allowed: false,
      headline: 'NO ACCESS',
    })
    expect(summary.canLogCall).toBe(true)
  })

  it('keeps contact data when the contact box is allowed', () => {
    const summary = buildStaffSummary(
      draft({
        permissions: summaryBoxPermissions({
          viewerGrants: ['team.staff.contacts'],
          staffParkingEnabled: true,
        }),
        contact: contactData,
      }),
    )
    expect(summary.contact).toEqual(contactData)
    expect(summary.boxes.find((b) => b.key === 'contact')?.allowed).toBe(true)
    expect(summary.canLogCall).toBe(false)
  })

  it('keeps allowed box data and builds its headline', () => {
    const summary = buildStaffSummary(
      draft({
        permissions: summaryBoxPermissions({
          viewerGrants: ['team.staff.view', 'training.playbook.view', 'settings.integrations.manage'],
          staffParkingEnabled: true,
        }),
        parking: {
          plates: [],
          pendingRequests: [{ id: 'r1', plate: 'XYZ99', areaName: 'BACK LOT' }],
          sharedFrom: null,
          staffParkingEnabled: true,
        },
      }),
    )
    expect(summary.training).toBeDefined()
    expect(summary.boxes.find((b) => b.key === 'training')?.headline).toBe('1 MISSING')
    expect(summary.boxes.find((b) => b.key === 'parking')?.headline).toBe('1 REQUEST PENDING')
  })
})
