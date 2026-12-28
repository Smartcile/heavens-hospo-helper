import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardFtpManage, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { normaliseFtpTypeInput } from '@/lib/ftp-parking'
import { hashAdminPin } from '@/lib/ftp-credentials.server'
import { encryptSecret } from '@/lib/secret-encryption.server'
import { ftpTypeAdminView } from '@/lib/ftp-admin-views'
import { FTP_CLAIM_PIPELINE_SOURCE } from '@/lib/parking'
import { guestEntryLinkView, guestSlotStateForType } from '@/lib/ftp-guest-entry.server'
import {
  loadCapacityClaimsForTypes,
  slotStateFromClaims,
} from '@/lib/parking-capacity.server'
import { parkingWindowDate } from '@/lib/parking-window'
import { guestEntryUrlFor } from '@/lib/ftp-settings'
import {
  ftpContextFlags,
  ftpReadOnlyError,
  resolveFtpContext,
} from '@/lib/ftp-source.server'
import { pinHint } from '@/lib/vpermit'

function appUrl() {
  return (
    process.env.PARKING_PUBLIC_URL ??
    process.env.APP_URL ??
    process.env.NEXTAUTH_URL ??
    ''
  )
}

// Settings -> FTP -> 4 HOUR parking types. The membership number selects the
// type; each type owns its vPermit claim URL, contact details and optional
// admin PIN.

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

  const [types, venue] = await Promise.all([
    prisma.ftpParkingType.findMany({
      where: { venueId: effectiveVenueId, deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { members: true, claims: true } } },
    }),
    prisma.venue.findUnique({ where: { id: effectiveVenueId }, select: { timezone: true } }),
  ])

  const now = new Date()
  // One query for every type's shared-pool claims; both the guest sub-limit and
  // the type usage are derived from the same rows so the numbers cannot drift.
  const claimsByType = await loadCapacityClaimsForTypes(types, now)
  const views = await Promise.all(
    types.map(async (type) => {
      const claims = claimsByType.get(type.id) ?? []
      const state = await guestSlotStateForType(type, now, claims)
      const usage = slotStateFromClaims(type, claims, now)
      const guest = guestEntryLinkView(type, state, now)
      // Latest 5-minute claim-pipeline probe (#241). One indexed lookup per
      // configured type; the growing health table is never scanned wholesale.
      const pipeline = await prisma.parkingHealthCheck.findFirst({
        where: {
          venueId: effectiveVenueId,
          source: FTP_CLAIM_PIPELINE_SOURCE,
          typeId: type.id,
          deletedAt: null,
        },
        orderBy: { checkedAt: 'desc' },
        select: { checkedAt: true, ok: true, message: true },
      })
      return ftpTypeAdminView(
        type,
        { members: type._count.members, claims: type._count.claims },
        {
          used: guest.used,
          limit: guest.limit,
          remaining: guest.remaining,
          full: guest.full,
          nextFreeAt: guest.nextFreeAt,
          // Keep the consumer venue id in the guest link (#424).
          entryUrl: guestEntryUrlFor(appUrl(), scoped.venueId, type.id),
        },
        {
          used: usage.used,
          remaining: usage.remaining,
          full: usage.full,
          nextFreeAt: usage.nextFreeAt?.toISOString() ?? null,
        },
        pipeline,
        { redactSecrets: ctx.shared },
      )
    }),
  )

  return NextResponse.json({
    types: views,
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

  const input = normaliseFtpTypeInput(body)
  if (!input.ok) return NextResponse.json({ error: input.error }, { status: 422 })
  if (
    input.value.plateRemovalRequiresPin &&
    (!input.value.adminPinEnabled || !input.value.adminPin)
  ) {
    return NextResponse.json(
      { error: 'SET AN ADMIN PIN BEFORE REQUIRING IT FOR PLATE REMOVAL' },
      { status: 422 },
    )
  }
  if (input.value.adminPinEnabled && !input.value.adminPin) {
    return NextResponse.json(
      { error: 'SET AN ADMIN PIN BEFORE ENABLING IT' },
      { status: 422 },
    )
  }
  if (input.value.guestEntryEnabled) {
    return NextResponse.json(
      {
        error:
          'SAVE THE TYPE FIRST, THEN SET THE CUSTOMER PIN AND TURN THE CUSTOMER ENTRY LINK ON',
      },
      { status: 422 },
    )
  }
  if (input.value.credentialMode === 'PIN') {
    return NextResponse.json(
      {
        error:
          'SAVE THE TYPE FIRST, THEN SET THE EVENT PIN AND CHOOSE SHARED PIN ENTRY',
      },
      { status: 422 },
    )
  }

  const duplicate = await prisma.ftpParkingType.findFirst({
    where: { venueId: effectiveVenueId, name: input.value.name, deletedAt: null },
    select: { id: true },
  })
  if (duplicate) {
    return NextResponse.json({ error: 'A PARKING TYPE WITH THAT NAME ALREADY EXISTS' }, { status: 409 })
  }

  const adminPinHash = input.value.adminPin ? await hashAdminPin(input.value.adminPin) : null
  const row = await prisma.ftpParkingType.create({
    data: {
      venueId: effectiveVenueId,
      name: input.value.name,
      windowLabel: input.value.windowLabel,
      durationMinutes: input.value.durationMinutes,
      claimUrl: input.value.claimUrl,
      claimCode: input.value.claimCode,
      contactName: input.value.contactName,
      contactEmail: input.value.contactEmail,
      contactPhone: input.value.contactPhone,
      useContactEmail: input.value.useContactEmail,
      useContactPhone: input.value.useContactPhone,
      logPlates: input.value.logPlates,
      plateRemovalRequiresPin: input.value.plateRemovalRequiresPin,
      showOnKiosk: input.value.showOnKiosk,
      adminPinEnabled: input.value.adminPinEnabled,
      adminPinHash,
      adminPinHint: input.value.adminPin ? pinHint(input.value.adminPin) : null,
      adminPinEncrypted: input.value.adminPin ? encryptSecret(input.value.adminPin) : null,
      credentialMode: input.value.credentialMode,
      availableFrom: parkingWindowDate(input.value.availableFrom),
      availableUntil: parkingWindowDate(input.value.availableUntil),
      slotLimit: input.value.slotLimit,
      guestEntryEnabled: input.value.guestEntryEnabled,
      guestEntryLabel: input.value.guestEntryLabel,
      guestPlateLimitEnabled: input.value.guestPlateLimitEnabled,
      guestPlateLimit: input.value.guestPlateLimit,
      healthCheckMode: input.value.healthCheckMode,
      healthPlate: input.value.healthPlate,
      sortOrder: input.value.sortOrder,
      notes: input.value.notes,
      isActive: input.value.isActive,
    },
  })

  return NextResponse.json({ type: ftpTypeAdminView(row) }, { status: 201 })
}
