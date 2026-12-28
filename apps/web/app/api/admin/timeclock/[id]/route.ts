import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  buildClockPositionEdit,
  clockSessionDateKey,
  isClockPositionAvailableAtVenue,
} from '@/lib/clock-transfer'
import { numericLocationKey } from '@/lib/swiftpos-location-filter'
import { loadVenueLocationScope } from '@/lib/swiftpos-venue-locations.server'
import { swiftPosLocationOptionsForScope } from '@/lib/swiftpos-venue-locations'

async function requireManager(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return null
  const denied = await guardAccess(session, req, 'team.clocks.manual')
  if (denied) return null
  return session
}

function hasOwn(body: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await requireManager(req)
  if (!session) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const existing = await prisma.timeClock.findUnique({ where: { id: params.id } })
  if (!existing || existing.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  // A manager may only edit clocks at their active venue; an admin only at an
  // accessible venue (#326).
  const scoped = requireScopedVenueId(session, req, existing.venueId)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, existing.venueId, 'team.clocks.manual'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>
  const { clockIn, clockOut, note, breaksMinutes } = body

  const update: Record<string, unknown> = {}
  const edits: { field: string; oldValue: string; newValue: string }[] = []

  if (clockIn !== undefined) {
    const next = new Date(clockIn as string | number | Date)
    if (next.getTime() !== existing.clockIn.getTime()) {
      edits.push({ field: 'clockIn', oldValue: existing.clockIn.toISOString(), newValue: next.toISOString() })
      update.clockIn = next
    }
  }
  if (clockOut !== undefined) {
    const next = clockOut ? new Date(clockOut as string | number | Date) : null
    const prev = existing.clockOut ? existing.clockOut.toISOString() : ''
    const nextVal = next ? next.toISOString() : ''
    if (nextVal !== prev) {
      edits.push({ field: 'clockOut', oldValue: prev, newValue: nextVal })
      update.clockOut = next
      update.isActive = !clockOut
    }
  }
  if (breaksMinutes !== undefined) {
    const next = Math.max(0, Math.round(Number(breaksMinutes) || 0))
    if (next !== existing.breaksMinutes) {
      edits.push({ field: 'breaksMinutes', oldValue: String(existing.breaksMinutes), newValue: String(next) })
      update.breaksMinutes = next
    }
  }
  if (note !== undefined) {
    const next = typeof note === 'string' && note.trim() ? note.trim() : null
    if (next !== existing.note) {
      edits.push({ field: 'note', oldValue: existing.note ?? '', newValue: next ?? '' })
      update.note = next
    }
  }

  // Role edit (#580): optional `positionId` (`null` = no role / base rate).
  // Absent/undefined leaves the current role untouched; approval status is kept.
  if (hasOwn(body, 'positionId')) {
    const raw = body.positionId
    if (raw !== null && typeof raw !== 'string') {
      return NextResponse.json(
        { error: 'INVALID ROLE SELECTION', code: 'INVALID_POSITION' },
        { status: 400 },
      )
    }
    const requestedPositionId = typeof raw === 'string' ? raw.trim() || null : null
    const currentPositionId = existing.positionId ?? null
    if (requestedPositionId && requestedPositionId !== currentPositionId) {
      const position = await prisma.position.findUnique({
        where: { id: requestedPositionId },
        select: { id: true, venueId: true, isActive: true, deletedAt: true },
      })
      if (!isClockPositionAvailableAtVenue(position, existing.venueId)) {
        return NextResponse.json(
          {
            error: 'SELECTED ROLE IS NOT AVAILABLE AT THIS VENUE',
            code: 'POSITION_NOT_AVAILABLE_AT_VENUE',
          },
          { status: 400 },
        )
      }
    }
    const edit = buildClockPositionEdit({ currentPositionId, nextPositionId: requestedPositionId })
    if (edit.changed && edit.audit) {
      edits.push(edit.audit)
      update.positionId = edit.positionId
    }
  }

  // SwiftPOS location snapshot edit (#580): optional `swiftPosLocationId`
  // (string | null). Only SwiftPOS-sourced clocks carry the snapshot; the
  // clock's venue, source and SwiftPOS clock id never change here. In a shared
  // family the location must be owned by one family venue, and pointing it at
  // another venue's location is refused when that venue already holds a clock
  // with the same SwiftPOS clock id (duplicate import identity).
  if (hasOwn(body, 'swiftPosLocationId')) {
    if (existing.source !== 'SWIFTPOS') {
      return NextResponse.json(
        {
          error: 'ONLY SWIFTPOS CLOCKS HAVE A SWIFTPOS LOCATION',
          code: 'SWIFT_POS_LOCATION_NOT_EDITABLE',
        },
        { status: 400 },
      )
    }
    const raw = body.swiftPosLocationId
    if (raw !== null && typeof raw !== 'string') {
      return NextResponse.json(
        { error: 'INVALID SWIFT POS LOCATION', code: 'INVALID_SWIFT_POS_LOCATION' },
        { status: 400 },
      )
    }
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    const nextKey = trimmed ? numericLocationKey(trimmed) : null
    const currentId = existing.swiftPosLocationId ?? null
    const currentName = existing.swiftPosLocationName ?? null
    const currentKey = currentId ? numericLocationKey(currentId) : null
    if (nextKey !== currentKey) {
      let nextName: string | null = null
      if (nextKey) {
        const locationScope = await loadVenueLocationScope(existing.venueId)
        const options = swiftPosLocationOptionsForScope({
          mode: locationScope.mode,
          lookupLocations: locationScope.lookupLocations,
          ownership: locationScope.ownership,
          ownLocations: locationScope.view.ownLocations,
        })
        const match = options.find((option) => option.id === nextKey) ?? null
        if (!match) {
          return NextResponse.json(
            {
              error: 'SWIFT POS LOCATION IS NOT AVAILABLE FOR THIS VENUE',
              code: 'SWIFT_POS_LOCATION_NOT_AVAILABLE_AT_VENUE',
            },
            { status: 400 },
          )
        }
        if (locationScope.mode === 'SHARED') {
          const owner = locationScope.ownership.byLocation.get(nextKey) ?? null
          if (!owner) {
            return NextResponse.json(
              {
                error: 'SWIFT POS LOCATION IS NOT AVAILABLE FOR THIS VENUE',
                code: 'SWIFT_POS_LOCATION_NOT_AVAILABLE_AT_VENUE',
              },
              { status: 400 },
            )
          }
          if (owner.venueId !== existing.venueId && existing.swiftPosClockId) {
            const duplicate = await prisma.timeClock.findFirst({
              where: {
                venueId: owner.venueId,
                swiftPosClockId: existing.swiftPosClockId,
                id: { not: existing.id },
              },
              select: { id: true },
            })
            if (duplicate) {
              return NextResponse.json(
                {
                  error: `CLOCK ALREADY EXISTS AT ${owner.venueName.toUpperCase()}`,
                  code: 'DUPLICATE_CLOCK',
                },
                { status: 409 },
              )
            }
          }
        }
        nextName = match.name.trim() || null
      }
      edits.push({
        field: 'swiftPosLocationId',
        oldValue: currentId ?? '',
        newValue: nextKey ?? '',
      })
      update.swiftPosLocationId = nextKey
      if (currentName !== nextName) {
        edits.push({
          field: 'swiftPosLocationName',
          oldValue: currentName ?? '',
          newValue: nextName ?? '',
        })
        update.swiftPosLocationName = nextName
      }
    }
  }

  // Closed / paid pay periods block every clock edit — time, break, note,
  // role and SwiftPOS location alike (#580). A no-op save writes nothing.
  if (Object.keys(update).length > 0) {
    const venue = await prisma.venue.findUnique({
      where: { id: existing.venueId },
      select: { name: true, timezone: true },
    })
    const dateKeys = new Set<string>()
    const existingKey = clockSessionDateKey(existing.clockIn, venue?.timezone)
    if (existingKey) dateKeys.add(existingKey)
    if (update.clockIn instanceof Date) {
      const nextKey = clockSessionDateKey(update.clockIn, venue?.timezone)
      if (nextKey) dateKeys.add(nextKey)
    }
    if (dateKeys.size > 0) {
      const ranges = [...dateKeys].map((key) => {
        const day = new Date(`${key}T00:00:00.000Z`)
        return { startDate: { lte: day }, endDate: { gte: day } }
      })
      const closed = await prisma.payPeriod.findFirst({
        where: {
          venueId: existing.venueId,
          status: 'CLOSED',
          deletedAt: null,
          ...(ranges.length === 1 ? ranges[0] : { OR: ranges }),
        },
        select: { id: true },
      })
      if (closed) {
        const venueName = (venue?.name?.trim() || existing.venueId).toUpperCase()
        return NextResponse.json(
          {
            error: `PAY PERIOD IS CLOSED AT ${venueName} — THIS CLOCK CANNOT BE EDITED`,
            code: 'PAY_PERIOD_CLOSED',
          },
          { status: 409 },
        )
      }
    }
  }

  await prisma.$transaction([
    prisma.timeClock.update({ where: { id: params.id }, data: update }),
    ...edits.map((e) =>
      prisma.timeClockEdit.create({
        data: { timeClockId: params.id, editedById: session.user.id, ...e },
      })
    ),
  ])

  const tc = await prisma.timeClock.findUnique({
    where: { id: params.id },
    include: {
      staff: {
        select: {
          firstName: true,
          lastName: true,
          department: { select: { name: true } },
          positions: { select: { position: { select: { name: true, colour: true } } } },
        },
      },
      position: { select: { id: true, name: true } },
    },
  })

  return NextResponse.json(tc)
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await requireManager(_req)
  if (!session) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const existing = await prisma.timeClock.findUnique({ where: { id: params.id } })
  if (!existing || existing.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const scoped = requireScopedVenueId(session, _req, existing.venueId)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, existing.venueId, 'team.clocks.manual'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  await prisma.timeClock.update({ where: { id: params.id }, data: { deletedAt: new Date() } })
  return NextResponse.json({ success: true })
}
