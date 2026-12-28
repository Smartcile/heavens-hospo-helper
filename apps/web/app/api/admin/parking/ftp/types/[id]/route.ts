import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardFtpManage, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { normaliseFtpTypeInput } from '@/lib/ftp-parking'
import { ftpReadOnlyError, resolveFtpContext } from '@/lib/ftp-source.server'
import { hashAdminPin } from '@/lib/ftp-credentials.server'
import { encryptSecret } from '@/lib/secret-encryption.server'
import { ftpTypeAdminView } from '@/lib/ftp-admin-views'
import { parkingWindowDate } from '@/lib/parking-window'
import { pinHint } from '@/lib/vpermit'

async function load(req: NextRequest, id: string) {
  const session = await getServerSession(authOptions)
  if (!session) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const denied = await guardFtpManage(session)
  if (denied) return { error: denied }
  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'))) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  const resolved = await resolveFtpContext(scoped.venueId)
  if (!resolved.ok) {
    return { error: NextResponse.json({ error: resolved.error }, { status: resolved.status }) }
  }
  // Owner-only writes on a shared receiver (#424).
  const readOnly = ftpReadOnlyError(resolved.context)
  if (readOnly) {
    return { error: NextResponse.json({ error: readOnly.error }, { status: readOnly.status }) }
  }
  const venueId = resolved.context.effectiveVenueId
  const row = await prisma.ftpParkingType.findFirst({
    where: { id, venueId, deletedAt: null },
  })
  if (!row) return { error: NextResponse.json({ error: 'NOT FOUND' }, { status: 404 }) }
  return { session, venueId, row }
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const loaded = await load(req, params.id)
  if ('error' in loaded) return loaded.error
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>

  const input = normaliseFtpTypeInput(body)
  if (!input.ok) return NextResponse.json({ error: input.error }, { status: 422 })

  const enabling = input.value.adminPinEnabled
  const newPin = input.value.adminPin
  if (
    input.value.plateRemovalRequiresPin &&
    (!enabling || (!newPin && !loaded.row.adminPinHash))
  ) {
    return NextResponse.json(
      { error: 'SET AN ADMIN PIN BEFORE REQUIRING IT FOR PLATE REMOVAL' },
      { status: 422 },
    )
  }
  if (enabling && !newPin && !loaded.row.adminPinHash) {
    return NextResponse.json(
      { error: 'SET AN ADMIN PIN BEFORE ENABLING IT' },
      { status: 422 },
    )
  }

  if (input.value.guestEntryEnabled && !loaded.row.guestEntryPinHash) {
    return NextResponse.json(
      { error: 'SET THE CUSTOMER ENTRY PIN BEFORE TURNING THIS LINK ON' },
      { status: 422 },
    )
  }

  if (input.value.credentialMode === 'PIN' && !loaded.row.kioskPinHash) {
    return NextResponse.json(
      { error: 'SET THE EVENT PIN BEFORE CHOOSING SHARED PIN ENTRY' },
      { status: 422 },
    )
  }

  const duplicate = await prisma.ftpParkingType.findFirst({
    where: {
      venueId: loaded.venueId,
      name: input.value.name,
      deletedAt: null,
      NOT: { id: loaded.row.id },
    },
    select: { id: true },
  })
  if (duplicate) {
    return NextResponse.json({ error: 'A PARKING TYPE WITH THAT NAME ALREADY EXISTS' }, { status: 409 })
  }

  const row = await prisma.ftpParkingType.update({
    where: { id: loaded.row.id },
    data: {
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
      ...(newPin
        ? {
            adminPinHash: await hashAdminPin(newPin),
            adminPinHint: pinHint(newPin),
            adminPinEncrypted: encryptSecret(newPin),
          }
        : {}),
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
  return NextResponse.json({ type: ftpTypeAdminView(row) })
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const loaded = await load(req, params.id)
  if ('error' in loaded) return loaded.error
  await prisma.ftpParkingType.update({
    where: { id: loaded.row.id },
    data: { deletedAt: new Date(), isActive: false },
  })
  return NextResponse.json({ ok: true })
}
