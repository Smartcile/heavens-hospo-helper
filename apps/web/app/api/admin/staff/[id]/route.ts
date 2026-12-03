import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import bcrypt from 'bcryptjs'
import { guardAccess } from '@/lib/permissions'
import { dismissPendingSectionWorkForGrant } from '@/lib/section-work.server'
import { parseHourTarget } from '@/lib/roster-hours'
import { isStaffReasonPolicy } from '@/lib/task-outcomes'
import { encryptSecret } from '@/lib/secret-encryption.server'

interface Params {
  params: { id: string }
}

export async function GET(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'team.staff.view')
  if (denied) return denied

  const staff = await prisma.staff.findUnique({
    where: { id: params.id },
    select: {
      id: true, firstName: true, lastName: true, email: true, role: true, venueId: true,
      departmentId: true, isActive: true, hourlyRate: true, employmentType: true,
      outcomeReasonPolicy: true,
      minHoursPerWeek: true, wantedHoursPerWeek: true, targetHoursPerWeek: true,
      taxCode: true, kiwiSaverRate: true, studentLoan: true,
      swiftPosId: true, myHrId: true, loadedReportsId: true,
      pin: true,
      sections: { select: { sectionId: true } },
      sectionWorkReviews: {
        where: { deletedAt: null, status: 'PENDING' },
        select: { sectionId: true },
      },
      positions: { select: { positionId: true, hourlyRate: true } },
      staffVenues: { select: { venueId: true } },
    },
  })
  if (!staff) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { pin: pinHash, ...rest } = staff
  return NextResponse.json({ ...rest, pinSet: Boolean(pinHash) })
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.edit')
  if (denied) return denied

  const body = await req.json()
  const {
    firstName,
    lastName,
    pin,
    email,
    password,
    role,
    venueId,
    departmentId,
    isActive,
    hourlyRate,
    employmentType,
    defaultVenueId,
    swiftPosId,
    myHrId,
    loadedReportsId,
    venueIds,
  } = body

  const updates: Record<string, unknown> = {}

  if (firstName !== undefined) updates.firstName = String(firstName).toUpperCase().trim()
  if (lastName !== undefined) updates.lastName = String(lastName).toUpperCase().trim()
  // Only ADMIN can move a staff member to another venue.
  if (venueId !== undefined && session.user.role === 'ADMIN') updates.venueId = venueId
  if (departmentId !== undefined) updates.departmentId = departmentId ?? null
  if (isActive !== undefined) updates.isActive = isActive
  if (hourlyRate !== undefined) updates.hourlyRate = hourlyRate != null ? Number(hourlyRate) : null
  if (employmentType !== undefined) updates.employmentType = employmentType || null
  for (const field of ['minHoursPerWeek', 'wantedHoursPerWeek', 'targetHoursPerWeek'] as const) {
    if (body[field] !== undefined) {
      const parsed = parseHourTarget(body[field])
      if (!parsed.ok) {
        return NextResponse.json({ error: 'HOUR TARGETS MUST BE NON-NEGATIVE NUMBERS' }, { status: 400 })
      }
      updates[field] = parsed.value
    }
  }
  if (body.taxCode !== undefined) updates.taxCode = body.taxCode?.trim() || null
  if (body.kiwiSaverRate !== undefined) updates.kiwiSaverRate = body.kiwiSaverRate != null ? Number(body.kiwiSaverRate) : null
  if (body.studentLoan !== undefined) updates.studentLoan = !!body.studentLoan
  if (body.outcomeReasonPolicy !== undefined) {
    if (!isStaffReasonPolicy(body.outcomeReasonPolicy)) {
      return NextResponse.json({ error: 'INVALID REASON POLICY' }, { status: 400 })
    }
    updates.outcomeReasonPolicy = body.outcomeReasonPolicy
  }
  if (defaultVenueId !== undefined) updates.defaultVenueId = defaultVenueId || null
  if (swiftPosId !== undefined) updates.swiftPosId = swiftPosId?.trim() || null
  if (myHrId !== undefined) updates.myHrId = myHrId?.trim() || null
  if (loadedReportsId !== undefined) updates.loadedReportsId = loadedReportsId?.trim() || null

  // Replace the staff member's section membership when provided.
  if (body.sectionIds !== undefined) {
    const ids: string[] = Array.isArray(body.sectionIds) ? body.sectionIds : []
    updates.sections = { deleteMany: {}, create: ids.map((sectionId: string) => ({ sectionId })) }
  }

  // Roles — a person can hold several, each with an optional per-role rate.
  // `positions` (objects) supersedes `positionIds`.
  if (body.positions !== undefined || body.positionIds !== undefined) {
    const rows: { positionId: string; hourlyRate: number | null }[] = []
    if (Array.isArray(body.positions)) {
      const seen = new Set<string>()
      for (const p of body.positions) {
        const positionId = typeof p?.positionId === 'string' ? p.positionId : null
        if (!positionId || seen.has(positionId)) continue
        seen.add(positionId)
        rows.push({ positionId, hourlyRate: typeof p?.hourlyRate === 'number' ? p.hourlyRate : null })
      }
    } else if (Array.isArray(body.positionIds)) {
      for (const positionId of [...new Set(body.positionIds as string[])]) {
        if (positionId) rows.push({ positionId, hourlyRate: null })
      }
    }
    updates.positions = { deleteMany: {}, create: rows }
  }

  // PIN: empty/undefined leaves it unchanged; empty string clears it.
  if (pin) {
    if (!/^\d{2,4}$/.test(String(pin))) {
      return NextResponse.json({ error: 'PIN must be 2-4 digits' }, { status: 400 })
    }
    updates.pin = await bcrypt.hash(String(pin), 10)
    updates.pinEncrypted = encryptSecret(String(pin))
  }

  if (email !== undefined) {
    const normalisedEmail = email?.trim().toLowerCase() || null
    if (normalisedEmail) {
      const clash = await prisma.staff.findFirst({
        where: { email: normalisedEmail, deletedAt: null, NOT: { id: params.id } },
        select: { id: true },
      })
      if (clash) {
        return NextResponse.json({ error: 'That email is already in use' }, { status: 409 })
      }
    }
    updates.email = normalisedEmail
  }

  if (password) {
    if (String(password).length < 8) {
      return NextResponse.json({ error: 'Password must be at least 8 characters' }, { status: 400 })
    }
    updates.password = await bcrypt.hash(String(password), 10)
  }

  if (role !== undefined && session.user.role === 'ADMIN') {
    updates.role = role
  }

  const staff = await prisma.staff.update({
    where: { id: params.id },
    data: updates,
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      role: true,
      venueId: true,
      departmentId: true,
      profilePhotoUrl: true,
      isActive: true,
      swiftPosId: true,
      myHrId: true,
      loadedReportsId: true,
      hourlyRate: true,
      employmentType: true,
      outcomeReasonPolicy: true,
      minHoursPerWeek: true,
      wantedHoursPerWeek: true,
      targetHoursPerWeek: true,
      defaultVenueId: true,
      staffVenues: { select: { venueId: true } },
    },
  })

  // A manual grant from the Staff modal supersedes a pending review.
  if (body.sectionIds !== undefined) {
    const grantedIds: string[] = Array.isArray(body.sectionIds) ? body.sectionIds : []
    try {
      await dismissPendingSectionWorkForGrant(params.id, grantedIds, session.user.id)
    } catch { /* best-effort — the grant already succeeded */ }
  }

  // Sync additional venue assignments
  if (venueIds !== undefined) {
    const ids: string[] = Array.isArray(venueIds) ? venueIds : []
    await prisma.staffVenue.deleteMany({ where: { staffId: params.id } })
    if (ids.length > 0) {
      await prisma.staffVenue.createMany({
        data: ids.map((venueId) => ({ staffId: params.id, venueId })),
      })
    }
  }

  return NextResponse.json(staff)
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'team.staff.delete')
  if (denied) return denied

  await prisma.staff.update({
    where: { id: params.id },
    data: { deletedAt: new Date(), isActive: false },
  })

  return NextResponse.json({ success: true })
}
