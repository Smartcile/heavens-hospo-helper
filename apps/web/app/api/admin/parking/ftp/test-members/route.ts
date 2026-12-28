import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { Prisma, prisma } from '@hospo-ops/db'
import { guardFtpManage, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { normaliseTestMemberInput } from '@/lib/ftp-parking'
import { ftpMemberAdminView } from '@/lib/ftp-admin-views'
import {
  ftpContextFlags,
  ftpReadOnlyError,
  resolveFtpContext,
} from '@/lib/ftp-source.server'

// Temporary TEST MEMBERS list for the 4-hour kiosk. These are real Member rows
// (the future Members area will manage the same table); the panel exists so the
// kiosk can be tested before that hub is built.

const memberInclude = {
  parkingType: { select: { id: true, name: true } },
  plates: { where: { deletedAt: null } },
} satisfies Prisma.MemberInclude

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardFtpManage(session)
  if (denied) return denied
  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const resolved = await resolveFtpContext(scoped.venueId)
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  const ctx = resolved.context
  const effectiveVenueId = ctx.effectiveVenueId

  const [members, types, venue] = await Promise.all([
    prisma.member.findMany({
      where: { venueId: effectiveVenueId, deletedAt: null },
      orderBy: [{ isActive: 'desc' }, { lastName: 'asc' }, { firstName: 'asc' }],
      include: memberInclude,
    }),
    prisma.ftpParkingType.findMany({
      where: { venueId: effectiveVenueId, deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, isActive: true },
    }),
    prisma.venue.findUnique({ where: { id: effectiveVenueId }, select: { timezone: true } }),
  ])

  return NextResponse.json({
    members: members.map((member) => ftpMemberAdminView(member)),
    types,
    timezone: venue?.timezone || ctx.timezone,
    ...ftpContextFlags(ctx),
  })
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardFtpManage(session)
  if (denied) return denied
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : undefined,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const resolved = await resolveFtpContext(scoped.venueId)
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  const readOnly = ftpReadOnlyError(resolved.context)
  if (readOnly) return NextResponse.json({ error: readOnly.error }, { status: readOnly.status })
  const effectiveVenueId = resolved.context.effectiveVenueId

  const input = normaliseTestMemberInput(body)
  if (!input.ok) return NextResponse.json({ error: input.error }, { status: 422 })

  const type = await prisma.ftpParkingType.findFirst({
    where: {
      id: input.value.parkingTypeId,
      venueId: effectiveVenueId,
      deletedAt: null,
    },
    select: { id: true, name: true },
  })
  if (!type) return NextResponse.json({ error: 'CHOOSE A VALID PARKING TYPE' }, { status: 422 })

  const existing = await prisma.member.findFirst({
    where: {
      venueId: effectiveVenueId,
      membershipNumber: input.value.membershipNumber,
    },
    include: memberInclude,
  })

  if (existing && !existing.deletedAt) {
    return NextResponse.json(
      { error: 'THAT MEMBERSHIP NUMBER ALREADY EXISTS' },
      { status: 409 },
    )
  }

  const data = {
    venueId: effectiveVenueId,
    membershipNumber: input.value.membershipNumber,
    firstName: input.value.firstName,
    lastName: input.value.lastName,
    email: input.value.email,
    phone: input.value.phone,
    parkingTypeId: input.value.parkingTypeId,
    isActive: input.value.isActive,
    isTest: input.value.isTest,
    // Only write the preference when supplied: reviving/filling a member from a
    // caller that predates this field must not re-enable plate saving.
    ...(typeof body.savePlates === 'boolean' ? { savePlates: input.value.savePlates } : {}),
    notes: input.value.notes,
    deletedAt: null,
  }

  const row = existing
    ? await prisma.member.update({ where: { id: existing.id }, data, include: memberInclude })
    : await prisma.member.create({ data, include: memberInclude })

  return NextResponse.json({ member: ftpMemberAdminView(row) }, { status: 201 })
}
