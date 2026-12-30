// Server-only helpers for the supplier guide share link (#661): token minting,
// public lookup and the admin link URL. Prisma-backed — never import from a
// client component.

import { randomBytes } from 'node:crypto'
import { prisma } from '@hospo-ops/db'
import { GUIDE_SHARE_TOKEN_MIN_LENGTH, guideShareUrl } from '@/lib/guide-share'

/** Opaque 192-bit share token (48 hex chars). Stored plaintext on Guide. */
export function generateGuideShareToken(): string {
  return randomBytes(24).toString('hex')
}

type RequestLike = { url: string }

/** Same base-URL precedence as the customer share route. */
export function guideShareBase(req?: RequestLike): string {
  const configured = process.env.APP_URL || process.env.NEXTAUTH_URL
  if (configured) return configured.replace(/\/+$/, '')
  if (req?.url) {
    try {
      return new URL(req.url).origin
    } catch {
      // Fall through to empty base (tests / malformed request URLs).
    }
  }
  return ''
}

/** Full absolute URL for a token, using APP_URL/NEXTAUTH_URL or the request origin. */
export function guideShareLink(token: string, req?: RequestLike): string {
  return guideShareUrl(token, guideShareBase(req))
}

/** Share URL for a guide row when sharing is enabled, else null. */
export function guideShareLinkForRow(
  guide: { shareEnabled?: boolean | null; shareToken?: string | null },
  req?: RequestLike,
): string | null {
  if (!guide.shareEnabled || !guide.shareToken) return null
  return guideShareLink(guide.shareToken, req)
}

/**
 * Resolve a guide from a public share token. Only a live, PUBLISHED
 * SUPPLIER_INFO guide with sharing enabled matches; anything else is null (the
 * caller 404s without saying why). Links carry no step links so they can never
 * reach the public payload or the supplier PDF.
 */
export async function guideByShareToken(token: string) {
  if (!token || token.length < GUIDE_SHARE_TOKEN_MIN_LENGTH) return null
  return prisma.guide.findFirst({
    where: {
      shareToken: token,
      shareEnabled: true,
      status: 'PUBLISHED',
      deletedAt: null,
      guideType: 'SUPPLIER_INFO',
    },
    include: {
      venue: { select: { name: true } },
      steps: { orderBy: { order: 'asc' } },
      tableRows: { orderBy: { sortOrder: 'asc' } },
    },
  })
}

export type SharedGuide = NonNullable<Awaited<ReturnType<typeof guideByShareToken>>>
