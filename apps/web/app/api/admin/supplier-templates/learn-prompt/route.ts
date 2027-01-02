import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { extractPdfText } from '@/lib/pdf-text.server'
import { decodePdfBase64, pdfExtractionDetail } from '@/lib/pdf-upload'
import { buildInvoiceLearnPrompt } from '@/lib/invoice-import'
import { resolvePurchasingVenue } from '@/lib/purchasing-api'

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.purchasing.view')
  if (denied) return denied

  const body = await req.json().catch(() => null) as {
    venueId?: string
    supplierId?: string
    sampleText?: string
    fileBase64?: string
  } | null

  const venueId = resolvePurchasingVenue(session.user, body?.venueId)
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.purchasing.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!body?.supplierId) return NextResponse.json({ error: 'supplierId is required' }, { status: 400 })

  const supplier = await prisma.supplier.findFirst({
    where: { id: body.supplierId, venueId, deletedAt: null },
    select: { id: true, name: true },
  })
  if (!supplier) return NextResponse.json({ error: 'Supplier not found for this venue' }, { status: 404 })

  let text = typeof body.sampleText === 'string' ? body.sampleText : ''
  if (!text && body.fileBase64) {
    const decoded = decodePdfBase64(body.fileBase64)
    if (!decoded.ok) {
      return NextResponse.json(
        decoded.detail ? { error: decoded.error, detail: decoded.detail } : { error: decoded.error },
        { status: decoded.status },
      )
    }
    try {
      const extracted = await extractPdfText(decoded.buffer)
      text = extracted.text
    } catch (error) {
      return NextResponse.json(
        { error: 'COULD NOT READ THE PDF', detail: pdfExtractionDetail(error) },
        { status: 422 },
      )
    }
    if (!text.trim()) {
      return NextResponse.json(
        { error: 'COULD NOT READ THE PDF', detail: 'NO TEXT WAS FOUND IN THE PDF' },
        { status: 422 },
      )
    }
  }

  return NextResponse.json({ prompt: buildInvoiceLearnPrompt(supplier.name, text) })
}
