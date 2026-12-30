// DB half of staff permanent-delete protection (#485).
//
// Every Staff relation is counted here, so a hard delete refuses to silently
// drop or null history. Counts are PHYSICAL rows (live and soft-deleted): a
// soft-deleted clock / task / completion still holds its FK and would make the
// delete fail. Excluded tables (removed by `onDelete: Cascade`):
// StaffSection, StaffPosition, StaffVenue — their counts go into the audit
// row's `removed` JSON in the delete transaction. SectionWorkReview is
// deliberately counted as a blocker even though its staff FK is Cascade, so
// review history is never silently destroyed.
//
// The relation catalogue mirrors schema.prisma; a new Staff FK must be added
// here and reviewed alongside `StaffPurgeEvent`.

import { prisma } from '@hospo-ops/db'
import {
  describeStaffBlocker,
  STAFF_BLOCKER_HREF,
  STAFF_BLOCKER_ORDER,
  type StaffBlocker,
  type StaffBlockerKind,
} from './staff-usage'

export async function findStaffBlockers(staffId: string): Promise<StaffBlocker[]> {
  const id = staffId

  const counts = await Promise.all([
    // ACCESS
    prisma.staffPermission.count({ where: { staffId: id } }),
    prisma.staffAccessRole.count({ where: { staffId: id } }),
    prisma.staffWorkerProfile.count({ where: { staffId: id } }),
    // STAFF CALLS (#665) — subject OR caller, physical rows like other blockers
    prisma.staffCall.count({ where: { OR: [{ staffId: id }, { calledById: id }] } }),
    // SHIFTS
    prisma.shift.count({ where: { staffId: id } }),
    prisma.shiftNote.count({ where: { staffId: id } }),
    prisma.openShiftClaim.count({ where: { staffId: id } }),
    prisma.openShift.count({ where: { filledById: id } }),
    // AVAILABILITY
    prisma.staffAvailability.count({ where: { staffId: id } }),
    prisma.availabilityComment.count({ where: { staffId: id } }),
    prisma.availabilityLockEvent.count({ where: { staffId: id } }),
    prisma.timeOffRequest.count({ where: { staffId: id } }),
    // CLOCKS
    prisma.timeClock.count({ where: { staffId: id } }),
    // PAYROLL
    prisma.payrollEntry.count({ where: { staffId: id } }),
    prisma.alternativeDay.count({ where: { staffId: id } }),
    // TASKS
    prisma.taskCompletion.count({ where: { OR: [{ staffId: id }, { undoneById: id }] } }),
    prisma.taskComment.count({ where: { staffId: id } }),
    prisma.taskProgress.count({ where: { staffId: id } }),
    prisma.taskPush.count({ where: { staffId: id } }),
    prisma.followUp.count({ where: { staffId: id } }),
    // TRAINING + GUIDES
    prisma.guideCompletion.count({ where: { staffId: id } }),
    prisma.guideAssignment.count({ where: { staffId: id } }),
    prisma.guideRetrainRequest.count({
      where: { OR: [{ staffId: id }, { requestedById: id }, { resolvedById: id }] },
    }),
    prisma.trainingAssignment.count({ where: { staffId: id } }),
    prisma.trainingCompletion.count({ where: { staffId: id } }),
    prisma.updateConfirmation.count({ where: { staffId: id } }),
    // NOTICES + STAFF EVENTS
    prisma.noticeAck.count({ where: { staffId: id } }),
    prisma.noticeRecipient.count({ where: { staffId: id } }),
    prisma.staffEventInvite.count({ where: { staffId: id } }),
    prisma.staffEvent.count({ where: { createdById: id } }),
    // MEETINGS
    prisma.managerMeeting.count({ where: { createdById: id } }),
    prisma.meetingAction.count({ where: { ownerStaffId: id } }),
    prisma.meetingAttendee.count({ where: { staffId: id } }),
    // SECTION WORK REVIEWS (deliberately a blocker even though staffId is Cascade)
    prisma.sectionWorkReview.count({
      where: { OR: [{ staffId: id }, { reviewedById: id }] },
    }),
    // LICENCES + DUTY MANAGERS
    prisma.staffLicence.count({ where: { OR: [{ staffId: id }, { verifiedById: id }] } }),
    prisma.venueLicence.count({ where: { verifiedById: id } }),
    prisma.dutyManagerChange.count({
      where: { OR: [{ staffId: id }, { replacedStaffId: id }, { recordedById: id }] },
    }),
    prisma.managerChangeNotification.count({ where: { notifiedById: id } }),
    // BREACHES
    prisma.staffBreach.count({
      where: {
        OR: [
          { staffId: id },
          { reportedById: id },
          { acknowledgedById: id },
          { resolvedById: id },
        ],
      },
    }),
    prisma.breachNotice.count({
      where: { OR: [{ submittedById: id }, { subjectStaffId: id }, { reviewedById: id }] },
    }),
    // PARKING
    prisma.staffParkingPlate.count({ where: { staffId: id } }),
    prisma.staffParkingPlateRequest.count({ where: { staffId: id } }),
    prisma.parkingRegistration.count({ where: { staffId: id } }),
    // COMPLIANCE + DELIVERIES
    prisma.delivery.count({ where: { receivedById: id } }),
    prisma.deliveryCapture.count({ where: { OR: [{ staffId: id }, { reviewedById: id }] } }),
    prisma.foodSafetyRecord.count({ where: { staffId: id } }),
    prisma.maintenanceLog.count({ where: { staffId: id } }),
    prisma.supplierCertificate.count({ where: { verifiedById: id } }),
    prisma.hsAlert.count({ where: { resolvedById: id } }),
    // STOCKTAKE
    prisma.stocktakeRecord.count({
      where: { OR: [{ completedById: id }, { assignedStaffId: id }] },
    }),
    // COLLECTION PICKUPS (#662)
    prisma.collectionPickup.count({ where: { createdById: id } }),
    // TIPS
    prisma.tipsShare.count({ where: { staffId: id } }),
  ])

  const [
    permissionCount,
    accessRoleCount,
    workerProfileCount,
    staffCallCount,
    shiftCount,
    shiftNoteCount,
    openShiftClaimCount,
    openShiftFilledCount,
    availabilityCount,
    commentCount,
    lockEventCount,
    timeOffCount,
    timeClockCount,
    payrollEntryCount,
    alternativeDayCount,
    taskCompletionCount,
    taskCommentCount,
    taskProgressCount,
    taskPushCount,
    followUpCount,
    guideCompletionCount,
    guideAssignmentCount,
    guideRetrainCount,
    trainingAssignmentCount,
    trainingCompletionCount,
    updateConfirmationCount,
    noticeAckCount,
    noticeRecipientCount,
    staffEventInviteCount,
    staffEventCreatedCount,
    meetingCreatedCount,
    meetingActionCount,
    meetingAttendeeCount,
    sectionWorkReviewCount,
    staffLicenceCount,
    venueLicenceCount,
    dutyManagerChangeCount,
    managerChangeNotificationCount,
    staffBreachCount,
    breachNoticeCount,
    staffParkingPlateCount,
    staffParkingPlateRequestCount,
    parkingRegistrationCount,
    deliveryCount,
    deliveryCaptureCount,
    foodSafetyRecordCount,
    maintenanceLogCount,
    supplierCertificateCount,
    hsAlertCount,
    stocktakeRecordCount,
    collectionPickupCount,
    tipsShareCount,
  ] = counts

  const totals: Record<StaffBlockerKind, number> = {
    ACCESS: permissionCount + accessRoleCount + workerProfileCount,
    CALLS: staffCallCount,
    SHIFTS: shiftCount + shiftNoteCount + openShiftClaimCount + openShiftFilledCount,
    AVAILABILITY: availabilityCount + commentCount + lockEventCount + timeOffCount,
    CLOCKS: timeClockCount,
    PAYROLL: payrollEntryCount + alternativeDayCount,
    TASKS: taskCompletionCount + taskCommentCount + taskProgressCount + taskPushCount + followUpCount,
    TRAINING:
      guideCompletionCount +
      guideAssignmentCount +
      guideRetrainCount +
      trainingAssignmentCount +
      trainingCompletionCount +
      updateConfirmationCount,
    NOTICES:
      noticeAckCount + noticeRecipientCount + staffEventInviteCount + staffEventCreatedCount,
    MEETINGS: meetingCreatedCount + meetingActionCount + meetingAttendeeCount,
    REVIEWS: sectionWorkReviewCount,
    LICENCES:
      staffLicenceCount +
      venueLicenceCount +
      dutyManagerChangeCount +
      managerChangeNotificationCount,
    BREACHES: staffBreachCount + breachNoticeCount,
    PARKING: staffParkingPlateCount + staffParkingPlateRequestCount + parkingRegistrationCount,
    COMPLIANCE:
      deliveryCount +
      deliveryCaptureCount +
      foodSafetyRecordCount +
      maintenanceLogCount +
      supplierCertificateCount +
      hsAlertCount,
    STOCKTAKE: stocktakeRecordCount,
    COLLECTIONS: collectionPickupCount,
    TIPS: tipsShareCount,
  }

  return STAFF_BLOCKER_ORDER.filter((kind) => totals[kind] > 0).map((kind) => ({
    kind,
    count: totals[kind],
    label: describeStaffBlocker(kind, totals[kind]),
    href: STAFF_BLOCKER_HREF[kind],
  }))
}
