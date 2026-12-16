import { NextRequest, NextResponse } from 'next/server'
import { resolveKioskAccess } from '@/lib/parking-kiosk-access.server'
import {
  createCredentialToken,
  ftpCredentialPublicView,
  resolveFtpCredential,
} from '@/lib/ftp-credentials.server'
import {
  recordSlotLimitRefusal,
  slotStateForType,
} from '@/lib/parking-capacity.server'
import { clientKey, createRateLimiter } from '@/lib/rate-limit'
import { isValidAdminPin, isValidMembershipNumber } from '@/lib/vpermit'

// Public 4-hour kiosk credential step. A membership number is the primary
// credential on a MEMBER type; a PIN-mode type asks for its shared event PIN
// instead. The type's optional admin PIN is a staff/testing fallback.
// The response is a short-lived signed token, never the member's contact data.

const limiter = createRateLimiter(8, 60_000)

function noStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(req: NextRequest) {
  const limit = limiter.take(clientKey(req.headers))
  if (!limit.allowed) {
    return noStore({ error: 'TOO MANY ATTEMPTS — WAIT A MINUTE' }, 429)
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const access = await resolveKioskAccess(body)
  if (!access.ok) return noStore({ error: access.error }, access.status)
  const consumerVenueId = access.consumerVenueId ?? access.venueId
  const effectiveVenueId = access.effectiveVenueId ?? access.venueId

  const typeId = typeof body.typeId === 'string' ? body.typeId : ''
  const credential = typeof body.credential === 'string' ? body.credential.trim() : ''
  const mode: 'MEMBER' | 'ADMIN' | 'PIN' =
    body.mode === 'ADMIN' ? 'ADMIN' : body.mode === 'PIN' ? 'PIN' : 'MEMBER'
  if (!typeId) return noStore({ error: 'CHOOSE A PARKING TYPE' }, 422)
  if (!credential) {
    return noStore(
      {
        error:
          mode === 'ADMIN'
            ? 'ENTER THE ADMIN PIN'
            : mode === 'PIN'
              ? 'ENTER THE EVENT PIN'
              : 'ENTER YOUR MEMBERSHIP NUMBER',
      },
      422,
    )
  }
  if (
    mode === 'MEMBER' ? !isValidMembershipNumber(credential) : !isValidAdminPin(credential)
  ) {
    return noStore({ error: 'NOT RECOGNISED — SPEAK WITH STAFF' }, 401)
  }

  const result = await resolveFtpCredential({
    venueId: effectiveVenueId,
    typeId,
    credential,
    mode,
  })
  if (!result.ok) {
    if (result.reason === 'TYPE_UNAVAILABLE') {
      return noStore({ error: 'THIS PARKING TYPE IS NOT AVAILABLE' }, 409)
    }
    return noStore({ error: 'NOT RECOGNISED — SPEAK WITH STAFF' }, 401)
  }

  // The soft slot pool is enforced before a token is issued so the kiosk can
  // show FULL instead of starting a claim that must fail. The claim re-checks
  // atomically; this check is the honest, early answer. A refusal is logged
  // with no plate so demand past the soft limit is measurable.
  const state = await slotStateForType(result.credential.type)
  if (state.full) {
    try {
      await recordSlotLimitRefusal({
        venueId: effectiveVenueId,
        type: result.credential.type,
        memberId: result.credential.member?.id ?? null,
        membershipNumber: result.credential.member?.membershipNumber ?? null,
        credentialKind: result.credential.kind,
        message: 'THIS PARKING TYPE IS FULL',
      })
    } catch {
      // Measurement only; the refusal below still applies.
    }
    return noStore(
      {
        error: 'THIS PARKING TYPE IS FULL',
        nextFreeAt: state.nextFreeAt?.toISOString() ?? null,
      },
      409,
    )
  }

  // Keep the consumer venue id in the token so a later revoke fails closed.
  const token = await createCredentialToken(result.credential, consumerVenueId)
  return noStore({ ...ftpCredentialPublicView(result.credential), token })
}
