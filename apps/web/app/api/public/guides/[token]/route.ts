import { NextRequest, NextResponse } from 'next/server'
import { guideByShareToken } from '@/lib/guide-share.server'
import { loadStepAnnotations } from '@/lib/guides.server'
import { buildPublicGuideView } from '@/lib/guide-share'

type Params = { params: { token: string } }

const NO_STORE = { 'Cache-Control': 'no-store' }

/**
 * GET /api/public/guides/[token] — read-only supplier view. The opaque token is
 * the credential; every invalid/disabled/draft/deleted/re-typed link 404s with
 * no reason. `no-store` makes revoke/unpublish immediate.
 */
export async function GET(_req: NextRequest, { params }: Params) {
  const guide = await guideByShareToken(params.token)
  if (!guide) {
    return NextResponse.json({ error: 'Not found' }, { status: 404, headers: NO_STORE })
  }

  const annotations = await loadStepAnnotations(guide.steps.map((s) => s.id))
  return NextResponse.json(buildPublicGuideView(guide, annotations), { headers: NO_STORE })
}
