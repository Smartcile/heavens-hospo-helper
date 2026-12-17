// Server half of the service opening-window helpers (#495): reads a venue's
// active services (weekly slots + date exceptions) and unions them for one
// venue-local date key. Read-only; the window algebra lives in
// `service-windows.ts` so it stays client-safe and shared with #470/#471.

import { prisma } from '@hospo-ops/db'
import {
  serviceWindowsForDate,
  type ServiceWindow,
  type ServiceWindowInput,
} from './service-windows'

export interface VenueServiceWindows {
  /**
   * True when the venue has at least one active service with a slot or
   * exception. A slot-less service does not mark every day closed — it falls
   * back to the legacy 24-hour trading day.
   */
  configured: boolean
  /** Merged opening windows for the date (empty when closed or not configured). */
  windows: ServiceWindow[]
}

export async function loadVenueServiceWindows(
  venueId: string,
  dateKey: string,
): Promise<VenueServiceWindows> {
  const services = await prisma.service.findMany({
    where: { venueId, isActive: true, deletedAt: null },
    include: { slots: true, exceptions: true },
    orderBy: { sortOrder: 'asc' },
  })
  const configured = services.some(
    (svc) => svc.slots.length > 0 || svc.exceptions.length > 0,
  )
  if (!configured) return { configured: false, windows: [] }

  const inputs: ServiceWindowInput[] = services.map((svc) => ({
    name: svc.name,
    slots: svc.slots.map((slot) => ({
      dayOfWeek: slot.dayOfWeek,
      startTime: slot.startTime,
      endTime: slot.endTime,
    })),
    exceptions: svc.exceptions.map((exception) => ({
      date: exception.date.toISOString().slice(0, 10),
      closed: exception.closed,
      startTime: exception.startTime,
      endTime: exception.endTime,
    })),
  }))

  return {
    configured: true,
    windows: serviceWindowsForDate(inputs, dateKey),
  }
}
