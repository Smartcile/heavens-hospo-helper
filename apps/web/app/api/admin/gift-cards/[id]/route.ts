import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { appendHistoryEvent, type GiftCardHistoryEvent } from '@/lib/gift-card-history'
import { syncGiftCardMembership } from '@/lib/customer-memberships.server'
import { deleteGiftCards } from '@/lib/gift-cards'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { wooCardLockError, wooPurchaseBlocksCard } from '@/lib/gift-card-woo-purchases'

const STATUSES = ['DRAFT', 'ISSUED', 'SENT', 'REDEEMED', 'VOIDED', 'EXPIRED']

const FIELD_LABELS: Record<string, string> = {
  customerName: 'CUSTOMER NAME',
  customerEmail: 'CUSTOMER EMAIL',
  amount: 'AMOUNT',
  message: 'MESSAGE',
}

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'performance.giftcards.view')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, _req)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const card = await prisma.giftCard.findFirst({
    where: { id: params.id, venueId: scoped.venueId, deletedAt: null },
    include: { wooOrder: { select: { wooOrderId: true, customerName: true } } },
  })

  if (!card) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  return NextResponse.json(card)
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.redeem')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.redeem'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const card = await prisma.giftCard.findFirst({
    where: { id: params.id, venueId: scoped.venueId, deletedAt: null },
    select: {
      id: true, number: true, customerName: true, customerEmail: true, amount: true, message: true,
      notes: true, status: true, history: true, swiftPosReconciledAt: true,
      swiftPosPointsBalance: true, swiftPosBalanceSyncedAt: true,
    },
  })
  if (!card) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // SwiftPOS-reconciled cards stay read-only in HHH until #568 Phase 3.
  if (card.swiftPosReconciledAt) {
    return NextResponse.json(
      {
        error: `CARD #${card.number} WAS USED IN SWIFT POS — IT IS READ-ONLY IN HHH — REDEEM IN SWIFT POS`,
      },
      { status: 409 },
    )
  }

  // Cards linked to any WooCommerce purchase row stay locked for their whole
  // life (SwiftPOS controls the credit, Q1=B). Contact fields and notes stay
  // editable and an explicit VOID remains allowed, but amount/status edits are
  // blocked — including after the purchase/card is VOIDED or CANCELLED.
  const wooPurchase = await prisma.giftCardWooPurchase.findFirst({
    where: { venueId: scoped.venueId, giftCardId: card.id, deletedAt: null },
    select: { id: true, status: true },
  })
  const lockedWoo = wooPurchaseBlocksCard(wooPurchase) ? wooPurchase : null

  const { customerName, customerEmail, amount, message, notes, status } = await req.json()

  const data: Record<string, unknown> = {}
  if (customerName !== undefined) data.customerName = customerName || null
  if (customerEmail !== undefined) data.customerEmail = customerEmail || null
  if (amount !== undefined) {
    if (lockedWoo && Number(amount) !== card.amount) {
      return NextResponse.json(
        { error: wooCardLockError(card, wooPurchase, 'editAmount') ?? 'CARD AMOUNT IS LOCKED' },
        { status: 409 },
      )
    }
    if (!lockedWoo) data.amount = amount
  }
  if (message !== undefined) data.message = message || null
  if (notes !== undefined) data.notes = notes || null
  if (status !== undefined) {
    if (!STATUSES.includes(status)) {
      return NextResponse.json({ error: `Invalid status "${status}"` }, { status: 400 })
    }
    if (lockedWoo && status !== card.status) {
      const voidAllowed =
        status === 'VOIDED' && (card.status === 'ISSUED' || card.status === 'SENT')
      if (!voidAllowed) {
        return NextResponse.json(
          { error: wooCardLockError(card, wooPurchase, 'editStatus') ?? 'CARD STATUS IS LOCKED' },
          { status: 409 },
        )
      }
    }
    data.status = status
  }

  // Record what actually changed in the lifecycle log.
  const history = (card.history as unknown as GiftCardHistoryEvent[]) ?? []
  const events: GiftCardHistoryEvent[] = []
  if (status && status !== card.status) {
    const note =
      lockedWoo && status === 'VOIDED'
        ? `${card.status} → VOIDED — WOO PURCHASE VOIDED — REMOVE/ADJUST CREDIT IN SWIFT POS IF ALREADY LOADED`
        : `${card.status} → ${status}`
    events.push(...appendHistoryEvent(history, 'STATUS', note))
  }
  if (notes !== undefined && notes !== card.notes) {
    events.push(...appendHistoryEvent(history, 'NOTE', notes?.trim() ? `"${notes.trim()}"` : 'NOTE REMOVED'))
  }
  const changedFields: string[] = []
  if (customerName !== undefined && (customerName || null) !== card.customerName) changedFields.push('customerName')
  if (customerEmail !== undefined && (customerEmail || null) !== card.customerEmail) changedFields.push('customerEmail')
  if (message !== undefined && (message || null) !== card.message) changedFields.push('message')
  if (amount !== undefined && Number(amount) !== card.amount) changedFields.push('amount')
  if (changedFields.length > 0) {
    const labels = changedFields.map((f) => FIELD_LABELS[f] ?? f)
    events.push(...appendHistoryEvent(history, 'DETAILS_UPDATED', labels.join(', ')))
  }

  if (events.length > 0) {
    data.history = JSON.parse(JSON.stringify(events))
  }

  const updated = await prisma.giftCard.update({ where: { id: params.id }, data })

  if (lockedWoo && status === 'VOIDED' && lockedWoo.status !== 'VOIDED') {
    try {
      await prisma.giftCardWooPurchase.updateMany({
        where: {
          id: lockedWoo.id,
          venueId: scoped.venueId,
          status: { in: ['PENDING', 'ISSUED'] },
          giftCardId: card.id,
          deletedAt: null,
        },
        data: { status: 'VOIDED', voidedAt: new Date() },
      })
    } catch (error) {
      console.error('Woo purchase void sync failed (non-blocking):', error)
    }
  }

  try {
    await syncGiftCardMembership(params.id)
  } catch (error) {
    console.error('gift card membership sync failed (non-blocking):', error)
  }

  return NextResponse.json(updated)
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'performance.giftcards.redeem')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, _req)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.redeem'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // Shared with the bulk delete route: only DRAFT / VOIDED cards can be
  // deleted. The row is soft-deleted (the number stays retired and the history
  // is kept) and any linked membership is deactivated, never removed.
  try {
    const result = await deleteGiftCards(scoped.venueId, [params.id])
    if (result.deleted > 0) return NextResponse.json({ success: true })
    if (result.skipped.length === 0) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }
    const card = result.skipped[0]
    return NextResponse.json(
      { error: `CARD #${card.number} IS ${card.status} — ONLY DRAFT OR VOIDED CARDS CAN BE DELETED` },
      { status: 400 },
    )
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 })
  }
}
