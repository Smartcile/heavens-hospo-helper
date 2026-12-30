import { SupplierGuideShareClient } from '@/components/SupplierGuideShareClient'

export default function SupplierGuideSharePage({ params }: { params: { token: string } }) {
  return <SupplierGuideShareClient token={params.token} />
}
