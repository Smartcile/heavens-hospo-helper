import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { buildGuidePdfData } from '@/lib/guide-pdf-build.server'
import {
  mergedGuidePdf,
  guidePdfToBuffer,
  guidePdfFilename,
  loadGuideAttachmentBuffer,
} from '@/lib/guide-pdf'
import { mergePdfBuffers } from '@/lib/gift-card-template'
import { isVenueLocked, sessionCanAccessVenue } from '@/lib/venue-scope'

// PDF export for a GROUP of guides — `?ids=a,b,c` (or every published guide
// for the venue when ids is omitted). One merged PDF, each guide on its own
// page, in the order the worker bible lists them.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'training.playbook.view')
  if (denied) return denied

  const venueId =
    isVenueLocked(session)
      ? session.user.venueId
      : new URL(req.url).searchParams.get('venueId')
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!sessionCanAccessVenue(session, venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, venueId, 'training.playbook.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const ids = (new URL(req.url).searchParams.get('ids') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  const guides = await prisma.guide.findMany({
    where: { venueId, deletedAt: null, ...(ids.length ? { id: { in: ids } } : {}) },
    include: {
      venue: { select: { name: true } },
      steps: { orderBy: { order: 'asc' }, include: { links: true } },
      tableRows: { orderBy: { sortOrder: 'asc' } },
    },
    orderBy: [{ isOnboarding: 'desc' }, { title: 'asc' }],
  })
  if (guides.length === 0) return NextResponse.json({ error: 'No guides found' }, { status: 404 })

  const pages = await buildGuidePdfData(guides, 'admin')

  // One PDF for the whole selection, then any guide-level attachments appended
  // after the generated pages (in guide order).
  const master = Buffer.from(guidePdfToBuffer(mergedGuidePdf(guides[0].venue.name, pages)))
  const attachments: Buffer[] = []
  for (const g of guides) {
    const attachment = await loadGuideAttachmentBuffer(g.pdfPath)
    if (attachment) attachments.push(attachment)
  }
  const buffer = attachments.length ? await mergePdfBuffers([master, ...attachments]) : master
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${guidePdfFilename(`PLAYBOOK - ${guides.length} GUIDES`)}"`,
    },
  })
}
