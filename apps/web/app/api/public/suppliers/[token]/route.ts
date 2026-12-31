import { NextRequest, NextResponse } from 'next/server'
import { loadSupplierPortalPayload, supplierByPortalToken } from '@/lib/supplier-portal.server'

type Params = { params: { token: string } }

const NO_STORE = { 'Cache-Control': 'no-store' }

/**
 * GET /api/public/suppliers/[token] — read-only supplier portal dashboard. The
 * opaque token is the credential; every invalid, short, revoked, disabled,
 * deleted or inactive link 404s with no reason. `no-store` makes revoke and
 * rotation immediate.
 */
export async function GET(_req: NextRequest, { params }: Params) {
  const target = await supplierByPortalToken(params.token)
  if (!target) {
    return NextResponse.json({ error: 'Not found' }, { status: 404, headers: NO_STORE })
  }

  const payload = await loadSupplierPortalPayload(target.id, target.venueId)
  if (!payload) {
    return NextResponse.json({ error: 'Not found' }, { status: 404, headers: NO_STORE })
  }
  return NextResponse.json(payload, { headers: NO_STORE })
}
