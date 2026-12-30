// Server half of copyable guide templates (#664): builds the venue, service
// hours, linked supplier and venue-local date context the pure token engine
// substitutes into `{{token}}` placeholders. Prisma-backed — never import from
// a client component.

import { prisma } from '@hospo-ops/db'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'
import type {
  GuideTemplateContext,
  GuideTemplateSupplierContext,
  GuideTemplateVenueContext,
} from '@/lib/guide-templates'

// 0=Sun .. 6=Sat (ServiceSlot / Task.scheduleDays convention); display Mon-first.
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const
const DAY_LABELS: Record<number, string> = {
  0: 'SUN',
  1: 'MON',
  2: 'TUE',
  3: 'WED',
  4: 'THU',
  5: 'FRI',
  6: 'SAT',
}

interface HoursSlot {
  dayOfWeek: number
  startTime: string
  endTime: string
}

export interface ServiceHoursInput {
  slots: readonly HoursSlot[]
}

function parseMinutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value?.trim?.() ?? '')
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null
  return hours * 60 + minutes
}

function formatMinutes(total: number): string {
  const hours = Math.floor(total / 60)
  const minutes = total % 60
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

function dayWindows(slots: readonly HoursSlot[], dayOfWeek: number): string {
  const intervals: { start: number; end: number }[] = []
  for (const slot of slots) {
    if (slot.dayOfWeek !== dayOfWeek) continue
    const start = parseMinutes(slot.startTime)
    const end = parseMinutes(slot.endTime)
    if (start === null || end === null || end <= start) continue
    intervals.push({ start, end })
  }
  intervals.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: { start: number; end: number }[] = []
  for (const interval of intervals) {
    const last = merged[merged.length - 1]
    if (last && interval.start <= last.end) {
      last.end = Math.max(last.end, interval.end)
    } else {
      merged.push({ ...interval })
    }
  }
  return merged.map((w) => `${formatMinutes(w.start)}–${formatMinutes(w.end)}`).join(', ')
}

/**
 * Weekly opening-hours summary from the venue's active services' ServiceSlots,
 * e.g. `MON–FRI 11:30–14:30, 17:00–21:00`. Days with matching windows are
 * grouped; returns null when no usable weekly slots exist (never invented).
 */
export function summariseVenueHours(services: readonly ServiceHoursInput[]): string | null {
  const slots = services.flatMap((s) => s.slots ?? [])
  const perDay = DAY_ORDER.map((day) => ({ day, windows: dayWindows(slots, day) }))
  const groups: { days: number[]; windows: string }[] = []
  perDay.forEach((entry, index) => {
    if (!entry.windows) return
    const last = groups[groups.length - 1]
    // Only extend a range across adjacent DAY_ORDER days that are both open;
    // skipping a closed day must never make its neighbours look consecutive.
    const prevOpen = index > 0 && Boolean(perDay[index - 1].windows)
    if (last && prevOpen && last.windows === entry.windows) last.days.push(entry.day)
    else groups.push({ days: [entry.day], windows: entry.windows })
  })
  if (groups.length === 0) return null
  return groups
    .map((group) => {
      const first = DAY_LABELS[group.days[0]]
      const last = DAY_LABELS[group.days[group.days.length - 1]]
      const label = group.days.length > 1 ? `${first}–${last}` : first
      return `${label} ${group.windows}`
    })
    .join('; ')
}

export interface GuideTemplateContextEntry {
  guideId: string
  venueId: string
}

const EMPTY_VENUE: GuideTemplateVenueContext = {
  name: null,
  address: null,
  email: null,
  hours: null,
}

/**
 * Batch-build template context for the guides that actually contain template
 * steps. One query per table regardless of guide count; supplier rows are
 * limited to suppliers linked to THAT guide in the same venue (never the full
 * venue supplier list). Returns a map keyed by guide id.
 */
export async function loadGuideTemplateContexts(
  entries: readonly GuideTemplateContextEntry[],
): Promise<Map<string, GuideTemplateContext>> {
  const guideVenues = new Map<string, string>()
  for (const entry of entries) {
    if (!entry?.guideId || !entry?.venueId) continue
    if (!guideVenues.has(entry.guideId)) guideVenues.set(entry.guideId, entry.venueId)
  }
  const contexts = new Map<string, GuideTemplateContext>()
  if (guideVenues.size === 0) return contexts

  const guideIds = [...guideVenues.keys()]
  const venueIds = [...new Set(guideVenues.values())]

  const [venues, suppliers, services] = await Promise.all([
    prisma.venue.findMany({
      where: { id: { in: venueIds }, deletedAt: null },
      select: { id: true, name: true, address: true, brandEmail: true, timezone: true },
    }),
    prisma.supplier.findMany({
      where: { dropOffGuideId: { in: guideIds }, deletedAt: null },
      select: {
        id: true,
        venueId: true,
        dropOffGuideId: true,
        name: true,
        contact: true,
        email: true,
        phone: true,
        repName: true,
        repRole: true,
        repEmail: true,
        repPhone: true,
      },
      orderBy: { name: 'asc' },
    }),
    prisma.service.findMany({
      where: { venueId: { in: venueIds }, isActive: true, deletedAt: null },
      select: {
        venueId: true,
        slots: { select: { dayOfWeek: true, startTime: true, endTime: true } },
      },
    }),
  ])

  const venueById = new Map(venues.map((v) => [v.id, v]))
  const servicesByVenue = new Map<string, ServiceHoursInput[]>()
  for (const service of services) {
    const list = servicesByVenue.get(service.venueId) ?? []
    list.push({ slots: service.slots })
    servicesByVenue.set(service.venueId, list)
  }
  const hoursByVenue = new Map<string, string | null>()
  function hoursFor(venueId: string): string | null {
    if (!hoursByVenue.has(venueId)) {
      hoursByVenue.set(venueId, summariseVenueHours(servicesByVenue.get(venueId) ?? []))
    }
    return hoursByVenue.get(venueId) ?? null
  }

  const suppliersByGuide = new Map<string, GuideTemplateSupplierContext[]>()
  for (const supplier of suppliers) {
    const guideId = supplier.dropOffGuideId
    if (!guideId) continue
    // Only suppliers linked to this guide AND in the same venue as the guide.
    if (guideVenues.get(guideId) !== supplier.venueId) continue
    const list = suppliersByGuide.get(guideId) ?? []
    list.push({
      id: supplier.id,
      name: supplier.name,
      contact: supplier.contact ?? null,
      email: supplier.email ?? null,
      phone: supplier.phone ?? null,
      repName: supplier.repName ?? null,
      repRole: supplier.repRole ?? null,
      repEmail: supplier.repEmail ?? null,
      repPhone: supplier.repPhone ?? null,
    })
    suppliersByGuide.set(guideId, list)
  }

  for (const [guideId, venueId] of guideVenues) {
    const venueRow = venueById.get(venueId)
    const venue: GuideTemplateVenueContext = venueRow
      ? {
          name: venueRow.name ?? null,
          address: venueRow.address ?? null,
          email: venueRow.brandEmail ?? null,
          hours: hoursFor(venueId),
        }
      : { ...EMPTY_VENUE }
    contexts.set(guideId, {
      venue,
      suppliers: suppliersByGuide.get(guideId) ?? [],
      today: venueRow ? formatDateKey(getTodayDate(venueRow.timezone)) : null,
    })
  }

  return contexts
}

/** Single-guide convenience wrapper around the batch loader. */
export async function loadGuideTemplateContext(
  guideId: string,
  venueId: string,
): Promise<GuideTemplateContext | null> {
  const map = await loadGuideTemplateContexts([{ guideId, venueId }])
  return map.get(guideId) ?? null
}
