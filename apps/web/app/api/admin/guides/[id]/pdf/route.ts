import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { buildGuidePdfData } from '@/lib/guide-pdf-build.server'
import {
  generateGuidePdf,
  guidePdfToBuffer,
  guidePdfFilename,
  loadGuideAttachmentBuffer,
} from '@/lib/guide-pdf'
import { mergePdfBuffers } from '@/lib/gift-card-template'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'training.playbook.view')
  if (denied) return denied

  const guide = await prisma.guide.findUnique({
    where: { id: params.id },
    include: {
      venue: { select: { name: true } },
      steps: { orderBy: { order: 'asc' }, include: { links: true } },
      tableRows: { orderBy: { sortOrder: 'asc' } },
    },
  })
  if (!guide || guide.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, guide.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, guide.venueId, 'training.playbook.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const [data] = await buildGuidePdfData([guide], 'admin')

  let buffer: Buffer = Buffer.from(guidePdfToBuffer(generateGuidePdf(data)))
  // A guide-level PDF attachment is appended after the generated pages, so the
  // download is the whole guide: steps + the source document.
  const attachment = await loadGuideAttachmentBuffer(guide.pdfPath)
  if (attachment) {
    try {
      buffer = await mergePdfBuffers([buffer, attachment])
    } catch {
      // Corrupt/protected attachment — keep the generated PDF.
    }
  }
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${_req.nextUrl.searchParams.get('inline') === '1' ? 'inline' : 'attachment'}; filename="${guidePdfFilename(guide.title)}"`,
    },
  })
}
