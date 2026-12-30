import { SupplierPortalClient } from '@/components/SupplierPortalClient'

export default function SupplierPortalPage({ params }: { params: { token: string } }) {
  return <SupplierPortalClient token={params.token} />
}
