// Server-side manager-triggered customer merge (#119). One transaction:
// re-point every record (soft-deleted included), clear the loser's keys and
// hide it, fill the winner's blank contact fields, and write the audit row.

import { prisma, Prisma } from '@hospo-ops/db'
import { customerMergeSnapshot, planCustomerMerge, type MergeCustomerLike } from './customer-merge'

export interface MergeCustomersInput {
  /** The shared venue of both customers — required so an audit row is never orphaned. */
  venueId: string
  winner: MergeCustomerLike
  loser: MergeCustomerLike
  actor?: { id?: string | null; name?: string | null }
  now?: Date
}

export interface MergeCustomersResult {
  moved: {
    bookings: number
    orders: number
    events: number
    memberships: number
    reviewRequests: number
  }
  eventId: string
}

export async function mergeCustomers(
  input: MergeCustomersInput,
  client: Pick<typeof prisma, '$transaction'> = prisma,
): Promise<MergeCustomersResult> {
  const { winner, loser } = input
  const plan = planCustomerMerge(winner, loser)
  const now = input.now ?? new Date()

  return client.$transaction(async (tx) => {
    // Re-point every relation, including soft-deleted rows (they keep their
    // history and a future restore must still point at the surviving person).
    const bookings = await tx.booking.updateMany({
      where: { customerId: loser.id },
      data: { customerId: winner.id },
    })
    const orders = await tx.wooOrder.updateMany({
      where: { customerId: loser.id },
      data: { customerId: winner.id },
    })
    const events = await tx.event.updateMany({
      where: { customerId: loser.id },
      data: { customerId: winner.id },
    })
    const memberships = await tx.customerMembership.updateMany({
      where: { customerId: loser.id },
      data: { customerId: winner.id },
    })
    // Review requests + opt-outs (#537): a later request/opt-out must follow the
    // surviving person, not the hidden loser.
    const reviewRequests = await tx.reviewRequest.updateMany({
      where: { customerId: loser.id },
      data: { customerId: winner.id },
    })
    await tx.reviewRequestOptOut.updateMany({
      where: { customerId: loser.id },
      data: { customerId: winner.id },
    })

    // CustomerVenue is unused (cross-venue identity is out of scope); drop the
    // loser's rows rather than risk a unique collision on the winner.
    await tx.customerVenue.deleteMany({ where: { customerId: loser.id } })

    // Clear the loser's keys BEFORE writing the winner, so a transferred email
    // key cannot collide with the loser's still-present unique row.
    await tx.customer.update({
      where: { id: loser.id },
      data: { deletedAt: now, emailKey: plan.loserPatch.emailKey, phoneKey: plan.loserPatch.phoneKey },
    })

    if (Object.keys(plan.winnerPatch).length > 0) {
      await tx.customer.update({
        where: { id: winner.id },
        data: plan.winnerPatch,
      })
    }

    const audit = await tx.customerMergeEvent.create({
      data: {
        venueId: input.venueId,
        winnerId: winner.id,
        loserId: loser.id,
        actorId: input.actor?.id ?? null,
        actorName: input.actor?.name ?? null,
        loserSnapshot: customerMergeSnapshot(loser) as Prisma.InputJsonValue,
        bookingsMoved: bookings.count,
        ordersMoved: orders.count,
        eventsMoved: events.count,
        membershipsMoved: memberships.count,
      },
      select: { id: true },
    })

    return {
      moved: {
        bookings: bookings.count,
        orders: orders.count,
        events: events.count,
        memberships: memberships.count,
        reviewRequests: reviewRequests.count,
      },
      eventId: audit.id,
    }
  })
}
