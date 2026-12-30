import { beforeEach, describe, expect, it, vi } from 'vitest'

const modelNames = [
  'staffPermission',
  'staffAccessRole',
  'staffWorkerProfile',
  'staffCall',
  'shift',
  'shiftNote',
  'openShiftClaim',
  'openShift',
  'staffAvailability',
  'availabilityComment',
  'availabilityLockEvent',
  'timeOffRequest',
  'timeClock',
  'payrollEntry',
  'alternativeDay',
  'taskCompletion',
  'taskComment',
  'taskProgress',
  'taskPush',
  'followUp',
  'guideCompletion',
  'guideAssignment',
  'guideRetrainRequest',
  'trainingAssignment',
  'trainingCompletion',
  'updateConfirmation',
  'noticeAck',
  'noticeRecipient',
  'staffEventInvite',
  'staffEvent',
  'managerMeeting',
  'meetingAction',
  'meetingAttendee',
  'sectionWorkReview',
  'staffLicence',
  'venueLicence',
  'dutyManagerChange',
  'managerChangeNotification',
  'staffBreach',
  'breachNotice',
  'staffParkingPlate',
  'staffParkingPlateRequest',
  'parkingRegistration',
  'delivery',
  'deliveryCapture',
  'foodSafetyRecord',
  'maintenanceLog',
  'supplierCertificate',
  'hsAlert',
  'stocktakeRecord',
  'collectionPickup',
  'tipsShare',
] as const

const { prisma } = vi.hoisted(() => {
  const names = [
    'staffPermission',
    'staffAccessRole',
    'staffWorkerProfile',
    'staffCall',
    'shift',
    'shiftNote',
    'openShiftClaim',
    'openShift',
    'staffAvailability',
    'availabilityComment',
    'availabilityLockEvent',
    'timeOffRequest',
    'timeClock',
    'payrollEntry',
    'alternativeDay',
    'taskCompletion',
    'taskComment',
    'taskProgress',
    'taskPush',
    'followUp',
    'guideCompletion',
    'guideAssignment',
    'guideRetrainRequest',
    'trainingAssignment',
    'trainingCompletion',
    'updateConfirmation',
    'noticeAck',
    'noticeRecipient',
    'staffEventInvite',
    'staffEvent',
    'managerMeeting',
    'meetingAction',
    'meetingAttendee',
    'sectionWorkReview',
    'staffLicence',
    'venueLicence',
    'dutyManagerChange',
    'managerChangeNotification',
    'staffBreach',
    'breachNotice',
    'staffParkingPlate',
    'staffParkingPlateRequest',
    'parkingRegistration',
    'delivery',
    'deliveryCapture',
    'foodSafetyRecord',
    'maintenanceLog',
    'supplierCertificate',
    'hsAlert',
    'stocktakeRecord',
    'collectionPickup',
    'tipsShare',
  ]
  return {
    prisma: Object.fromEntries(names.map((name) => [name, { count: vi.fn() }])),
  }
})

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { findStaffBlockers } from './staff-usage.server'

type ModelName = (typeof modelNames)[number]
type CountMock = ReturnType<typeof vi.fn>

function model(name: ModelName) {
  return (prisma as Record<string, { count: CountMock }>)[name]
}

function zeroAll() {
  for (const name of modelNames) model(name).count.mockResolvedValue(0)
}

describe('findStaffBlockers (#485)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    zeroAll()
  })

  it('returns no blockers when the person is not referenced', async () => {
    expect(await findStaffBlockers('s1')).toEqual([])
  })

  it('reports each blocker kind with a label, count and management page', async () => {
    const cases: { model: ModelName; kind: string; label: string }[] = [
      { model: 'staffPermission', kind: 'ACCESS', label: 'Has 1 access record' },
      { model: 'staffCall', kind: 'CALLS', label: 'Has 1 staff call record' },
      { model: 'shift', kind: 'SHIFTS', label: 'Has 2 shift records' },
      { model: 'staffAvailability', kind: 'AVAILABILITY', label: 'Has 1 availability record' },
      { model: 'timeClock', kind: 'CLOCKS', label: 'Has 1 clock session' },
      { model: 'payrollEntry', kind: 'PAYROLL', label: 'Has 1 payroll record' },
      { model: 'taskCompletion', kind: 'TASKS', label: 'Has 1 task record' },
      { model: 'guideCompletion', kind: 'TRAINING', label: 'Has 1 training or guide record' },
      { model: 'noticeAck', kind: 'NOTICES', label: 'Has 1 notice or staff-event record' },
      { model: 'managerMeeting', kind: 'MEETINGS', label: 'Has 1 meeting record' },
      { model: 'sectionWorkReview', kind: 'REVIEWS', label: 'Has 1 section-work review' },
      { model: 'staffLicence', kind: 'LICENCES', label: 'Has 1 licence or duty-manager record' },
      { model: 'staffBreach', kind: 'BREACHES', label: 'Has 1 breach record' },
      { model: 'staffParkingPlate', kind: 'PARKING', label: 'Has 1 parking record' },
      { model: 'delivery', kind: 'COMPLIANCE', label: 'Has 1 compliance or delivery record' },
      { model: 'stocktakeRecord', kind: 'STOCKTAKE', label: 'Has 1 stocktake record' },
      { model: 'collectionPickup', kind: 'COLLECTIONS', label: 'Has 1 collection pickup record' },
      { model: 'tipsShare', kind: 'TIPS', label: 'Has 1 tip share' },
    ]

    for (const testCase of cases) {
      zeroAll()
      const count = testCase.kind === 'SHIFTS' ? 2 : 1
      model(testCase.model).count.mockResolvedValue(count)

      const blockers = await findStaffBlockers('s1')
      expect(blockers).toHaveLength(1)
      expect(blockers[0]).toMatchObject({ kind: testCase.kind, count, label: testCase.label })
      expect(blockers[0].href).toMatch(/^\/admin\//)
    }
  })

  it('sums every model in a group and drops zero-count kinds', async () => {
    model('staffPermission').count.mockResolvedValue(1)
    model('staffAccessRole').count.mockResolvedValue(2)
    model('staffWorkerProfile').count.mockResolvedValue(3)
    model('staffCall').count.mockResolvedValue(2)
    model('taskCompletion').count.mockResolvedValue(2)
    model('taskComment').count.mockResolvedValue(1)

    const blockers = await findStaffBlockers('s1')

    expect(blockers.map((b) => [b.kind, b.count])).toEqual([
      ['ACCESS', 6],
      ['CALLS', 2],
      ['TASKS', 3],
    ])
  })

  it('ORs models with two or more Staff FKs and counts physical rows with no deletedAt filter', async () => {
    await findStaffBlockers('s1')

    expect(model('staffCall').count).toHaveBeenCalledWith({
      where: { OR: [{ staffId: 's1' }, { calledById: 's1' }] },
    })
    expect(model('taskCompletion').count).toHaveBeenCalledWith({
      where: { OR: [{ staffId: 's1' }, { undoneById: 's1' }] },
    })
    expect(model('guideRetrainRequest').count).toHaveBeenCalledWith({
      where: { OR: [{ staffId: 's1' }, { requestedById: 's1' }, { resolvedById: 's1' }] },
    })
    expect(model('sectionWorkReview').count).toHaveBeenCalledWith({
      where: { OR: [{ staffId: 's1' }, { reviewedById: 's1' }] },
    })
    expect(model('staffLicence').count).toHaveBeenCalledWith({
      where: { OR: [{ staffId: 's1' }, { verifiedById: 's1' }] },
    })
    expect(model('dutyManagerChange').count).toHaveBeenCalledWith({
      where: { OR: [{ staffId: 's1' }, { replacedStaffId: 's1' }, { recordedById: 's1' }] },
    })
    expect(model('staffBreach').count).toHaveBeenCalledWith({
      where: {
        OR: [
          { staffId: 's1' },
          { reportedById: 's1' },
          { acknowledgedById: 's1' },
          { resolvedById: 's1' },
        ],
      },
    })
    expect(model('breachNotice').count).toHaveBeenCalledWith({
      where: { OR: [{ submittedById: 's1' }, { subjectStaffId: 's1' }, { reviewedById: 's1' }] },
    })
    expect(model('deliveryCapture').count).toHaveBeenCalledWith({
      where: { OR: [{ staffId: 's1' }, { reviewedById: 's1' }] },
    })
    expect(model('stocktakeRecord').count).toHaveBeenCalledWith({
      where: { OR: [{ completedById: 's1' }, { assignedStaffId: 's1' }] },
    })
    // Physical rows only: soft-deleted clocks/completions still hold their FK.
    expect(model('timeClock').count).toHaveBeenCalledWith({ where: { staffId: 's1' } })
    expect(model('taskCompletion').count).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ deletedAt: expect.anything() }) }),
    )
  })

  it('does not query cascade membership tables (StaffSection / StaffPosition / StaffVenue)', async () => {
    // These delegates are deliberately absent from the mocked Prisma client;
    // querying them would throw. Their counts are recorded by the purge audit.
    expect('staffSection' in prisma).toBe(false)
    expect('staffPosition' in prisma).toBe(false)
    expect('staffVenue' in prisma).toBe(false)
    await expect(findStaffBlockers('s1')).resolves.toEqual([])
  })
})
