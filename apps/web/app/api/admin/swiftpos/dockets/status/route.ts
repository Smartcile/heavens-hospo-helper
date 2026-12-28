import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { isKitchenStatus, type KitchenStatusValue } from '@/lib/kitchen-status'
import {
  DOCKET_LINE_KEY_MAX_LENGTH,
  DOCKET_TRANSACTION_ID_MAX_LENGTH,
  isDocketSource,
} from '@/lib/swiftpos-dockets'

// HHH-local KVS line actions — nothing is written to SwiftDOSnet.
//
// STATUS (default, #396): COOKING / READY / SERVED / PENDING for one dish line
// on a live SwiftPOS docket. Stored in `SwiftPosDocketLineState`, keyed by venue
// + source + transaction id + line key. Reads stay guarded by
// `orders.orders.view`; this write requires `orders.orders.status` (CHANGE
// STATUS). Repeating the current status is a no-op that keeps the existing
// timestamp (the waiting clock never resets). PENDING undoes the status
// (soft-deletes the row, unless the line is still held); setting a status again
// revives it in place. Keys are capped (transactionId 64, lineKey 32) and a
// concurrent-create P2002 upsert retries once as an update, else 409. No
// schema/FK to Staff: `statusById` is a plain Staff id for attribution,
// mirroring `WooOrderItem.kitchenStatusById`.
//
// HOLD / UNHOLD (#464): `{ action: 'HOLD' | 'UNHOLD', target: 'LINE' | 'TICKET',
// source, transactionId, lineKey? }`. A LINE hold lives in the same
// `SwiftPosDocketLineState` row (`heldAt` / `heldById`) independently of the
// status — clearing the status never clears a hold, and clearing a hold-only
// row soft-deletes it. A TICKET hold (`HOLD ALL`) upserts/revives a
// `SwiftPosDocketHold` row keyed by `(venueId, source, transactionId)`; UNHOLD
// soft-deletes it. Same guard, venue scope, caps, no-op-keeps-stamp and
// P2002-retry semantics as the status action.

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      (error as { code?: unknown }).code === 'P2002',
  )
}

async function loadStaffNames(ids: readonly (string | null | undefined)[]): Promise<Map<string, string>> {
  const unique = [
    ...new Set(
      ids
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ]
  if (unique.length === 0) return new Map()
  try {
    const staff = await prisma.staff.findMany({
      where: { id: { in: unique } },
      select: { id: true, firstName: true, lastName: true },
    })
    return new Map(
      staff.map((person) => [person.id, `${person.firstName} ${person.lastName}`.trim()]),
    )
  } catch {
    return new Map()
  }
}

export async function PATCH(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'orders.orders.status')
  if (denied) return denied

  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST BODY' }, { status: 400 })
  }
  const raw = body as Record<string, unknown>

  const rawAction = raw.action
  const isHoldAction = rawAction === 'HOLD' || rawAction === 'UNHOLD'
  if (rawAction !== undefined && rawAction !== null && !isHoldAction) {
    return NextResponse.json({ error: 'UNKNOWN DOCKET ACTION' }, { status: 400 })
  }

  if (!isDocketSource(raw.source)) {
    return NextResponse.json({ error: 'UNKNOWN DOCKET SOURCE' }, { status: 400 })
  }
  const source = raw.source

  const transactionId =
    typeof raw.transactionId === 'string' || typeof raw.transactionId === 'number'
      ? String(raw.transactionId).trim()
      : ''
  if (!transactionId) {
    return NextResponse.json({ error: 'MISSING TRANSACTION ID' }, { status: 400 })
  }
  if (transactionId.length > DOCKET_TRANSACTION_ID_MAX_LENGTH) {
    return NextResponse.json(
      { error: `TRANSACTION ID TOO LONG (MAX ${DOCKET_TRANSACTION_ID_MAX_LENGTH} CHARACTERS)` },
      { status: 400 },
    )
  }

  if (isHoldAction) {
    const action: 'HOLD' | 'UNHOLD' = rawAction
    const rawTarget = raw.target
    if (rawTarget !== 'LINE' && rawTarget !== 'TICKET') {
      return NextResponse.json({ error: 'UNKNOWN HOLD TARGET' }, { status: 400 })
    }
    const holdTarget: 'LINE' | 'TICKET' = rawTarget
    let holdLineKey = ''
    if (holdTarget === 'LINE') {
      holdLineKey =
        typeof raw.lineKey === 'string' || typeof raw.lineKey === 'number'
          ? String(raw.lineKey).trim()
          : ''
      if (!holdLineKey) {
        return NextResponse.json({ error: 'MISSING LINE KEY' }, { status: 400 })
      }
      if (holdLineKey.length > DOCKET_LINE_KEY_MAX_LENGTH) {
        return NextResponse.json(
          { error: `LINE KEY TOO LONG (MAX ${DOCKET_LINE_KEY_MAX_LENGTH} CHARACTERS)` },
          { status: 400 },
        )
      }
    }

    const scoped = requireScopedVenueId(
      session,
      req,
      typeof raw.venueId === 'string' ? raw.venueId : null,
    )
    if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
    if (!(await staffHasPermission(session.user.id, scoped.venueId, 'orders.orders.status'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const venueId = scoped.venueId

    const venue = await prisma.venue.findUnique({
      where: { id: venueId },
      select: { id: true },
    })
    if (!venue) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })

    const actorId = typeof session.user?.id === 'string' ? session.user.id : null
    const noStore = { headers: { 'Cache-Control': 'no-store' } }
    const holdResponse = (params: {
      held: boolean
      heldAt: Date | string | null
      byName: string | null
    }) =>
      NextResponse.json(
        {
          action,
          target: holdTarget,
          source,
          transactionId,
          ...(holdTarget === 'LINE' ? { lineKey: holdLineKey } : {}),
          held: params.held,
          heldAt: isoOrNull(params.heldAt),
          byName: params.byName,
        },
        noStore,
      )

    if (holdTarget === 'LINE') {
      const keyWhere = {
        venueId_source_transactionId_lineKey: { venueId, source, transactionId, lineKey: holdLineKey },
      }
      const existing = await prisma.swiftPosDocketLineState.findUnique({
        where: keyWhere,
        select: { id: true, status: true, heldAt: true, heldById: true, deletedAt: true },
      })

      if (action === 'HOLD') {
        // Already held on a live row: no-op — keep the original stamp/actor.
        if (existing && !existing.deletedAt && existing.heldAt) {
          const names = await loadStaffNames([existing.heldById])
          return holdResponse({
            held: true,
            heldAt: existing.heldAt,
            byName: existing.heldById ? names.get(existing.heldById) ?? null : null,
          })
        }
        const names = await loadStaffNames([actorId])
        const heldAt = new Date()
        const writeUpdate = { heldAt, heldById: actorId, deletedAt: null }
        const writeSelect = { heldAt: true, heldById: true }
        let saved: { heldAt: Date | null; heldById: string | null }
        try {
          saved = await prisma.swiftPosDocketLineState.upsert({
            where: keyWhere,
            create: {
              venueId,
              source,
              transactionId,
              lineKey: holdLineKey,
              status: 'PENDING',
              heldAt,
              heldById: actorId,
            },
            update: writeUpdate,
            select: writeSelect,
          })
        } catch (error) {
          // Concurrent create race on the unique key: retry once as an update.
          if (!isUniqueConstraintError(error)) throw error
          try {
            saved = await prisma.swiftPosDocketLineState.update({
              where: keyWhere,
              data: writeUpdate,
              select: writeSelect,
            })
          } catch {
            return NextResponse.json(
              { error: 'HOLD CHANGED — TRY AGAIN' },
              { status: 409, headers: { 'Cache-Control': 'no-store' } },
            )
          }
        }
        return holdResponse({
          held: true,
          heldAt: saved.heldAt,
          byName: actorId ? names.get(actorId) ?? null : null,
        })
      }

      // UNHOLD: no live hold is already a no-op.
      if (!existing || existing.deletedAt || !existing.heldAt) {
        return holdResponse({ held: false, heldAt: null, byName: null })
      }
      if (existing.status === 'PENDING') {
        // Hold-only row: with the hold cleared there is nothing live left, so
        // soft-delete it (same semantics as a PENDING status undo).
        await prisma.swiftPosDocketLineState.update({
          where: { id: existing.id },
          data: { heldAt: null, heldById: null, deletedAt: new Date() },
        })
      } else {
        await prisma.swiftPosDocketLineState.update({
          where: { id: existing.id },
          data: { heldAt: null, heldById: null },
        })
      }
      return holdResponse({ held: false, heldAt: null, byName: null })
    }

    // TICKET hold (`HOLD ALL`) — a separate `SwiftPosDocketHold` row.
    const ticketWhere = {
      venueId_source_transactionId: { venueId, source, transactionId },
    }
    const existing = await prisma.swiftPosDocketHold.findUnique({
      where: ticketWhere,
      select: { id: true, heldAt: true, heldById: true, deletedAt: true },
    })

    if (action === 'HOLD') {
      // Already held live: no-op — keep the original stamp/actor.
      if (existing && !existing.deletedAt) {
        const names = await loadStaffNames([existing.heldById])
        return holdResponse({
          held: true,
          heldAt: existing.heldAt,
          byName: existing.heldById ? names.get(existing.heldById) ?? null : null,
        })
      }
      const names = await loadStaffNames([actorId])
      const heldAt = new Date()
      const writeUpdate = { heldAt, heldById: actorId, deletedAt: null }
      const writeSelect = { heldAt: true, heldById: true }
      let saved: { heldAt: Date; heldById: string | null }
      try {
        saved = await prisma.swiftPosDocketHold.upsert({
          where: ticketWhere,
          create: { venueId, source, transactionId, heldAt, heldById: actorId },
          update: writeUpdate,
          select: writeSelect,
        })
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error
        try {
          saved = await prisma.swiftPosDocketHold.update({
            where: ticketWhere,
            data: writeUpdate,
            select: writeSelect,
          })
        } catch {
          return NextResponse.json(
            { error: 'HOLD CHANGED — TRY AGAIN' },
            { status: 409, headers: { 'Cache-Control': 'no-store' } },
          )
        }
      }
      return holdResponse({
        held: true,
        heldAt: saved.heldAt,
        byName: actorId ? names.get(actorId) ?? null : null,
      })
    }

    // UNHOLD: soft-delete the live ticket hold; nothing live is a no-op.
    if (!existing || existing.deletedAt) {
      return holdResponse({ held: false, heldAt: null, byName: null })
    }
    await prisma.swiftPosDocketHold.update({
      where: { id: existing.id },
      data: { deletedAt: new Date() },
    })
    return holdResponse({ held: false, heldAt: null, byName: null })
  }

  const lineKey =
    typeof raw.lineKey === 'string' || typeof raw.lineKey === 'number'
      ? String(raw.lineKey).trim()
      : ''
  if (!lineKey) {
    return NextResponse.json({ error: 'MISSING LINE KEY' }, { status: 400 })
  }
  if (lineKey.length > DOCKET_LINE_KEY_MAX_LENGTH) {
    return NextResponse.json(
      { error: `LINE KEY TOO LONG (MAX ${DOCKET_LINE_KEY_MAX_LENGTH} CHARACTERS)` },
      { status: 400 },
    )
  }

  if (!isKitchenStatus(raw.status)) {
    return NextResponse.json({ error: 'UNKNOWN KITCHEN STATUS' }, { status: 400 })
  }
  const status = raw.status

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof raw.venueId === 'string' ? raw.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'orders.orders.status'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { id: true },
  })
  if (!venue) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })

  const keyWhere = {
    venueId_source_transactionId_lineKey: { venueId, source, transactionId, lineKey },
  }
  const existing = await prisma.swiftPosDocketLineState.findUnique({
    where: keyWhere,
    select: {
      id: true,
      status: true,
      statusAt: true,
      statusById: true,
      heldAt: true,
      deletedAt: true,
    },
  })

  // PENDING = undo. A live row is soft-deleted; no live row is already a no-op.
  // A held row keeps living with a PENDING status (the hold is not an undo).
  if (status === 'PENDING') {
    if (existing && !existing.deletedAt && existing.status !== 'PENDING') {
      if (existing.heldAt) {
        await prisma.swiftPosDocketLineState.update({
          where: { id: existing.id },
          data: {
            status: 'PENDING',
            statusAt: null,
            statusById: null,
          },
        })
      } else {
        await prisma.swiftPosDocketLineState.update({
          where: { id: existing.id },
          data: {
            status: 'PENDING',
            statusAt: null,
            statusById: null,
            deletedAt: new Date(),
          },
        })
      }
    }
    return NextResponse.json(
      {
        source,
        transactionId,
        lineKey,
        status: 'PENDING',
        statusAt: null,
        byName: null,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  }

  // Same status on a live row: no-op — keep the existing timestamp and actor.
  if (existing && !existing.deletedAt && existing.status === status) {
    const names = await loadStaffNames([existing.statusById])
    return NextResponse.json(
      {
        source,
        transactionId,
        lineKey,
        status: existing.status,
        statusAt: isoOrNull(existing.statusAt),
        byName: existing.statusById ? names.get(existing.statusById) ?? null : null,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  }

  const actorId = typeof session.user?.id === 'string' ? session.user.id : null
  const names = await loadStaffNames([actorId])
  const statusAt = new Date()
  const writeSelect = { status: true, statusAt: true }
  // Status writes never touch heldAt / heldById — a hold survives a status change.
  const writeUpdate = {
    status,
    statusAt,
    statusById: actorId,
    deletedAt: null,
  }
  let saved: { status: KitchenStatusValue; statusAt: Date | null }
  try {
    saved = await prisma.swiftPosDocketLineState.upsert({
      where: keyWhere,
      create: {
        venueId,
        source,
        transactionId,
        lineKey,
        status,
        statusAt,
        statusById: actorId,
      },
      update: writeUpdate,
      select: writeSelect,
    })
  } catch (error) {
    // Concurrent create race on the unique key: retry once as an update
    // (last-write-wins, same as the normal update path); if the retry still
    // fails return 409 rather than a 500.
    if (!isUniqueConstraintError(error)) throw error
    try {
      saved = await prisma.swiftPosDocketLineState.update({
        where: keyWhere,
        data: writeUpdate,
        select: writeSelect,
      })
    } catch {
      return NextResponse.json(
        { error: 'STATUS CHANGED — TRY AGAIN' },
        { status: 409, headers: { 'Cache-Control': 'no-store' } },
      )
    }
  }

  return NextResponse.json(
    {
      source,
      transactionId,
      lineKey,
      status: saved.status,
      statusAt: isoOrNull(saved.statusAt),
      byName: actorId ? names.get(actorId) ?? null : null,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
