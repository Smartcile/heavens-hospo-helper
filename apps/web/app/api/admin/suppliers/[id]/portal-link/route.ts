import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { hashApiKey } from '@/lib/public-api'
import {
  generateSupplierPortalToken,
  supplierPortalLink,
} from '@/lib/supplier-portal.server'

type Params = { params: { id: string } }

const NO_STORE = { 'Cache-Control': 'no-store' }

async function readBody(req: NextRequest): Promise<Record<string, unknown>> {
  const body = (await req.json().catch(() => null)) as unknown
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {}
  return body as Record<string, unknown>
}

function requestedVenue(req: NextRequest, body: Record<string, unknown>): string | null {
  if (typeof body.venueId === 'string') return body.venueId
  return req.nextUrl.searchParams.get('venueId')
}

async function loadScopedSupplier(
  req: NextRequest,
  supplierId: string,
  body: Record<string, unknown>,
) {
  const session = await getServerSession(authOptions)
  if (!session) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE }),
    }
  }
  const denied = await guardAccess(session, req, 'ops.inventory.edit')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return { ok: false as const, response: denied }
  }

  const scoped = requireScopedVenueId(session, req, requestedVenue(req, body))
  if ('error' in scoped) {
    const response = venueScopeErrorResponse(scoped.error)
    response.headers.set('Cache-Control', 'no-store')
    return { ok: false as const, response }
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.edit'))) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE }),
    }
  }

  const supplier = await prisma.supplier.findFirst({
    where: { id: supplierId, venueId: scoped.venueId, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!supplier) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: 'Not found' }, { status: 404, headers: NO_STORE }),
    }
  }
  return { ok: true as const, supplier }
}

/**
 * POST /api/admin/suppliers/[id]/portal-link — mint (or rotate) the private
 * supplier portal link. Only the sha256 of the token is stored; the full
 * `/s/<token>` URL is returned once in this response (`no-store`).
 */
export async function POST(req: NextRequest, { params }: Params) {
  const body = await readBody(req)
  const resolved = await loadScopedSupplier(req, params.id, body)
  if (!resolved.ok) return resolved.response

  const token = generateSupplierPortalToken()
  const now = new Date()
  await prisma.supplier.update({
    where: { id: resolved.supplier.id },
    data: {
      portalShareTokenHash: hashApiKey(token),
      portalShareEnabled: true,
      portalShareCreatedAt: now,
    },
  })

  return NextResponse.json(
    {
      portalUrl: supplierPortalLink(token, req),
      portalEnabled: true,
      portalSharedAt: now.toISOString(),
    },
    { headers: NO_STORE },
  )
}

/**
 * DELETE /api/admin/suppliers/[id]/portal-link — revoke the portal link by
 * clearing the hash, enabled flag and mint timestamp.
 */
export async function DELETE(req: NextRequest, { params }: Params) {
  const body = await readBody(req)
  const resolved = await loadScopedSupplier(req, params.id, body)
  if (!resolved.ok) return resolved.response

  await prisma.supplier.update({
    where: { id: resolved.supplier.id },
    data: {
      portalShareTokenHash: null,
      portalShareEnabled: false,
      portalShareCreatedAt: null,
    },
  })

  return NextResponse.json({ portalUrl: null, portalEnabled: false }, { headers: NO_STORE })
}
