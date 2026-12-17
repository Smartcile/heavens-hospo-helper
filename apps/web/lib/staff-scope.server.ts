import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { staffVenueAccessWhere } from '@/lib/staff-venues.server'

type SessionLike = Parameters<typeof getAccessibleVenueIds>[0]

/**
 * Shared staff lookup scope (#317/#423/#485). By default only live rows are
 * returned (`deletedAt: null`); restore and permanent-delete lookups pass
 * `{ includeDeleted: true }` so a soft-deleted person can be found.
 */
export function staffScopeWhere(
  session: SessionLike,
  sourceVenueIds: string[],
  options: { includeDeleted?: boolean } = {},
): Record<string, unknown> {
  const accessible = getAccessibleVenueIds(session)
  return {
    ...(options.includeDeleted ? {} : { deletedAt: null }),
    ...staffVenueAccessWhere(accessible, sourceVenueIds),
  }
}
