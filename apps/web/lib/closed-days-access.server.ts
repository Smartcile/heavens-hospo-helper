// Permission gates for venue closed days (#706). Reuses the existing venue
// edit/view grants across calendar, roster and budget — no new permission key
// (existing Access Roles store explicit keys, so a new key would hide the
// feature until every role was re-granted).

import { staffHasPermission } from '@/lib/permissions'
import {
  CLOSED_DAY_READ_PERMISSIONS,
  CLOSED_DAY_WRITE_PERMISSIONS,
} from '@/lib/closed-days'

async function hasAnyAtVenue(
  staffId: string,
  venueId: string,
  keys: readonly string[],
): Promise<boolean> {
  for (const key of keys) {
    if (await staffHasPermission(staffId, venueId, key)) return true
  }
  return false
}

/** Any of calendar/roster/budget view at the venue. */
export async function canReadClosedDays(staffId: string, venueId: string): Promise<boolean> {
  return hasAnyAtVenue(staffId, venueId, CLOSED_DAY_READ_PERMISSIONS)
}

/** Any of calendar/roster/budget edit at the venue. */
export async function canWriteClosedDays(staffId: string, venueId: string): Promise<boolean> {
  return hasAnyAtVenue(staffId, venueId, CLOSED_DAY_WRITE_PERMISSIONS)
}
