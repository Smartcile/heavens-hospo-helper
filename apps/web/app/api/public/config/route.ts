import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { venueFromApiKey } from '@/lib/public-api'
import { publicServiceMenus } from '@/lib/service-menus'
import { serviceMenusPublicInclude } from '@/lib/service-menus.server'

/**
 * Venue config for the WooCommerce plugin: venue basics + every active
 * service with its weekly slots and date exceptions. The plugin renders
 * checkout options from this — it never holds a schedule of its own.
 */
export async function GET(req: NextRequest) {
  const venue = await venueFromApiKey(req)
  if (!venue) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const [services, giftCardVenue] = await Promise.all([
    prisma.service.findMany({
      where: { venueId: venue.id, isActive: true, deletedAt: null },
      include: { slots: true, exceptions: true, menus: serviceMenusPublicInclude },
      orderBy: { sortOrder: 'asc' },
    }),
    prisma.venue.findUnique({
      where: { id: venue.id },
      select: { giftCardWooCategoryId: true, giftCardWooCategoryName: true },
    }),
  ])

  return NextResponse.json({
    venue: { id: venue.id, name: venue.name, timezone: venue.timezone },
    // The store category whose products are gift cards — the plugin uses it
    // to detect gift card orders and attach their PDFs to the order emails.
    giftCardCategoryId: giftCardVenue?.giftCardWooCategoryId ?? null,
    giftCardCategoryName: giftCardVenue?.giftCardWooCategoryName ?? null,
    services: services.map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      wooCategoryId: s.wooCategoryId,
      wooCategoryName: s.wooCategoryName,
      requiresBooking: s.requiresBooking,
      slots: s.slots.map((x) => ({
        dayOfWeek: x.dayOfWeek,
        startTime: x.startTime,
        endTime: x.endTime,
        maxCovers: x.maxCovers,
      })),
      exceptions: s.exceptions.map((e) => ({
        date: e.date.toISOString().slice(0, 10),
        closed: e.closed,
        startTime: e.startTime,
        endTime: e.endTime,
        maxCovers: e.maxCovers,
      })),
      // Attached live menus (#471) — additive; service menus are only offered
      // while this service runs (see /api/public/availability).
      menus: publicServiceMenus(s.menus ?? [], venue.id),
    })),
  })
}
