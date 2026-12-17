import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { isKitchenStatus, type KitchenStatusValue } from '@/lib/kitchen-status'
import {
  DOCKET_LINE_KEY_MAX_LENGTH,
  DOCKET_TRANSACTION_ID_MAX_LENGTH,
  isDocketSource,
} from '@/lib/swiftpos-dockets'

// HHH-local KVS line status (#396): COOKING / READY / SERVED / PENDING for one
// dish line on a live SwiftPOS docket. Nothing is written to SwiftDOSnet — the
// state lives in `SwiftPosDocketLineState`, keyed by venue + source +
// transaction id + line key. Reads stay guarded by `orders.orders.view`; this
// write requires `orders.orders.status` (CHANGE STATUS). Repeating the current
// status is a no-op that keeps the existing timestamp (the waiting clock never
// resets). PENDING undoes the status (soft-deletes the row); setting a status
// again revives it in place. Keys are capped (transactionId 64, lineKey 32) and
// a concurrent-create P2002 upsert retries once as an update, else 409. No
// schema/FK to Staff: `statusById` is a plain Staff id for attribution,
// mirroring `WooOrderItem.kitchenStatusById`.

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
    select: { id: true, status: true, statusAt: true, statusById: true, deletedAt: true },
  })

  // PENDING = undo. A live row is soft-deleted; no live row is already a no-op.
  if (status === 'PENDING') {
    if (existing && !existing.deletedAt && existing.status !== 'PENDING') {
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
