import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  SwiftPosHttpError,
  fetchLookups,
  fetchMemberTypes,
  fetchProducts,
  isSwiftPosAuthFailure,
  swiftPosFailureResponse,
} from '@/lib/swiftpos.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import {
  SWIFTPOS_GIFT_CARD_LOOKUPS_CACHE_TTL_MS,
  swiftPosGiftCardLookupsCache,
} from '@/lib/swiftpos-route-cache.server'
import { buildMasterGroupOptions, type MasterGroupOption } from '@/lib/swiftpos-master-groups'
import type { SwiftPosMemberType } from '@/lib/swiftpos-member-lookups'
import {
  buildGiftCardProductLookups,
  parseSwiftPosMediaLookups,
  type GiftCardProductLookup,
  type SwiftPosMediaOption,
} from '@/lib/swiftpos-gift-cards'

// Settings → SWIFT POS → GIFT CARDS lookups (#568 Phase 2). Read-only vendor
// GETs (`/api/lookups` medias, `/api/products` product master + master groups,
// `/api/members/types`), cached ~5 min per venue + connection fingerprint.
// Partial vendor failure degrades honestly (`state: 'PARTIAL'` with per-section
// errors) so the editor keeps saved mappings and never invents options. Nothing
// is written to SwiftPOS.
// Guard: session → performance.giftcards.view → scoped venue (MANAGER
// venue-locked) → grant at the resolved venue → shared connection + identity →
// cache.

const NO_STORE = { 'Cache-Control': 'no-store' }

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

const EMPTY = {
  medias: [] as SwiftPosMediaOption[],
  products: [] as GiftCardProductLookup[],
  masterGroups: [] as MasterGroupOption[],
  memberTypes: [] as SwiftPosMemberType[],
}

function sectionError(reason: unknown): string {
  if (reason instanceof SwiftPosHttpError && reason.status === 404) {
    return 'NOT AVAILABLE ON THIS SWIFTDOSNET BUILD'
  }
  if (isSwiftPosAuthFailure(reason)) return 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN'
  if (reason instanceof SyntaxError) return 'INVALID RESPONSE FROM SWIFTDOSNET'
  if (reason instanceof Error && reason.message.trim()) return reason.message.trim()
  return 'COULD NOT READ SWIFT POS'
}

interface CachedGiftCardLookups {
  medias: SwiftPosMediaOption[]
  products: GiftCardProductLookup[]
  masterGroups: MasterGroupOption[]
  memberTypes: SwiftPosMemberType[]
  mediasError: string | null
  productsError: string | null
  memberTypesError: string | null
  truncated: boolean
  partial: boolean
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'performance.giftcards.view')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return json({ error: 'Forbidden' }, 403)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  if (!(await canAccessAtVenue(session, venueId, 'performance.giftcards.view'))) {
    return json({ error: 'Forbidden' }, 403)
  }

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: SWIFTPOS_CONSUMER_SELECT,
  })
  if (!venue) return json({ error: 'Venue not found' }, 404)

  const base = { venueId, venueName: venue.name }
  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    return json(
      { state: 'ERROR', ...base, ...EMPTY, cached: false, error: resolved.error },
      resolved.status,
    )
  }
  const linked = resolved.context.connection
  if (!linked || !resolved.context.baseUrl) {
    return json({
      state: 'NOT_CONNECTED',
      ...base,
      ...EMPTY,
      cached: false,
      error: 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
    })
  }

  const identity = await resolveSwiftPosIdentity(linked)
  if (!identity.canProceed) {
    return json({
      state: 'AUTH_FAILED',
      ...base,
      ...EMPTY,
      cached: false,
      error: identity.message,
      ...(identity.status === 'AUTH_REQUIRED' ? { authFailed: true } : {}),
      identity,
    })
  }

  const force = req.nextUrl.searchParams.get('refresh') === '1'
  const key = buildCacheKey({
    scope: 'swiftpos:gift-card-lookups',
    venueId,
    query: {},
    fingerprint: resolved.context.fingerprint,
  })

  try {
    const loaded = await swiftPosGiftCardLookupsCache.getOrLoad<CachedGiftCardLookups>(
      key,
      SWIFTPOS_GIFT_CARD_LOOKUPS_CACHE_TTL_MS,
      async () => {
        const [lookupsRes, productsRes, typesRes] = await Promise.allSettled([
          fetchLookups(linked),
          fetchProducts(linked),
          fetchMemberTypes(linked),
        ])
        if (
          lookupsRes.status === 'rejected' &&
          productsRes.status === 'rejected' &&
          typesRes.status === 'rejected'
        ) {
          throw lookupsRes.reason
        }

        let medias: SwiftPosMediaOption[] = []
        let mediasError: string | null = null
        if (lookupsRes.status === 'fulfilled') {
          medias = parseSwiftPosMediaLookups(lookupsRes.value)
        } else {
          mediasError = sectionError(lookupsRes.reason)
        }

        let products: GiftCardProductLookup[] = []
        let masterGroups: MasterGroupOption[] = []
        let truncated = false
        let productsError: string | null = null
        if (productsRes.status === 'fulfilled') {
          products = buildGiftCardProductLookups(productsRes.value.rows)
          masterGroups = buildMasterGroupOptions(productsRes.value.rows)
          truncated = productsRes.value.truncated === true
        } else {
          productsError = sectionError(productsRes.reason)
        }

        let memberTypes: SwiftPosMemberType[] = []
        let memberTypesError: string | null = null
        if (typesRes.status === 'fulfilled') {
          memberTypes = typesRes.value.types
        } else {
          memberTypesError = sectionError(typesRes.reason)
        }

        const partial = Boolean(mediasError || productsError || memberTypesError)
        return {
          medias,
          products,
          masterGroups,
          memberTypes,
          mediasError,
          productsError,
          memberTypesError,
          truncated,
          partial,
        }
      },
      { force },
    )

    const value = loaded.value
    return json({
      state: value.partial ? 'PARTIAL' : 'OK',
      ...base,
      medias: value.medias,
      products: value.products,
      masterGroups: value.masterGroups,
      memberTypes: value.memberTypes,
      ...(value.mediasError ? { mediasError: value.mediasError } : {}),
      ...(value.productsError ? { productsError: value.productsError } : {}),
      ...(value.memberTypesError ? { memberTypesError: value.memberTypesError } : {}),
      truncated: value.truncated,
      cached: loaded.cached,
      error: value.partial ? 'SOME SWIFT POS LOOKUPS ARE UNAVAILABLE' : null,
    })
  } catch (e) {
    if (e instanceof SwiftPosHttpError && e.status === 404) {
      const buildSuffix = identity.build ? ` — BUILD ${identity.build}` : ''
      return json({
        state: 'NOT_AVAILABLE',
        ...base,
        ...EMPTY,
        cached: false,
        error: `SWIFT POS GIFT-CARD LOOKUPS ARE NOT AVAILABLE ON THIS SWIFTDOSNET BUILD${buildSuffix}`,
        ...(identity.build ? { build: identity.build } : {}),
      })
    }
    if (isSwiftPosAuthFailure(e)) {
      const failure = swiftPosFailureResponse(e)
      return json({
        state: 'AUTH_FAILED',
        ...base,
        ...EMPTY,
        cached: false,
        ...failure.body,
      })
    }
    if (e instanceof SyntaxError) {
      return json({
        state: 'UNAVAILABLE',
        ...base,
        ...EMPTY,
        cached: false,
        error: 'SWIFTDOSNET RETURNED AN INVALID GIFT-CARD LOOKUPS RESPONSE',
      })
    }
    const failure = swiftPosFailureResponse(e)
    const detail = failure.body.error
    return json({
      state: 'UNAVAILABLE',
      ...base,
      ...EMPTY,
      cached: false,
      error:
        typeof detail === 'string' && detail.trim()
          ? detail.trim()
          : 'COULD NOT REACH SWIFTDOSNET',
    })
  }
}
