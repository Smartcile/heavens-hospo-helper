import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolvePurchasingVenue } from '@/lib/purchasing-api'
import {
  commitSupplierInvoice,
  type InvoiceCommitHeader,
  type InvoiceCommitLine,
} from '@/lib/automation/supplier-invoice-commit.server'

interface CommitBody {
  venueId?: string
  supplierId?: string
  purchaseOrderId?: string | null
  fileUrl?: string | null
  header?: InvoiceCommitHeader | null
  lines?: InvoiceCommitLine[]
  pricesIncludeTax?: boolean
  confirmAliases?: boolean
  confirmItemCodes?: boolean
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.purchasing.create')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as CommitBody | null

  const venueId = resolvePurchasingVenue(session.user, body?.venueId)
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.purchasing.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await commitSupplierInvoice({
    venueId,
    supplierId: body?.supplierId,
    purchaseOrderId: body?.purchaseOrderId ?? null,
    fileUrl: body?.fileUrl ?? null,
    header: body?.header ?? null,
    lines: Array.isArray(body?.lines) ? body.lines : [],
    pricesIncludeTax: body?.pricesIncludeTax,
    confirmAliases: body?.confirmAliases,
    confirmItemCodes: body?.confirmItemCodes,
  })

  if (!result.ok) {
    return NextResponse.json(
      result.invoiceId ? { error: result.error, invoiceId: result.invoiceId } : { error: result.error },
      { status: result.status },
    )
  }

  return NextResponse.json({ invoice: result.invoice, summary: result.summary }, { status: 201 })
}
