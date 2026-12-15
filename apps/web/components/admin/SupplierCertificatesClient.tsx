'use client'

import { getActiveVenueId } from '@/lib/active-venue'
import { SupplierCertificatesPanel } from '@/components/admin/SupplierCertificatesPanel'

interface Props {
  role: string
  sessionVenueId: string
  defaultVenueId?: string | null
}

export function SupplierCertificatesClient({ role, sessionVenueId, defaultVenueId }: Props) {
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  return <SupplierCertificatesPanel venueId={venueId} />
}
