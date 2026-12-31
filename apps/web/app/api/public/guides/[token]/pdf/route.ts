import { NextRequest, NextResponse } from 'next/server'
import { guideByShareToken } from '@/lib/guide-share.server'
import { buildGuidePdfData } from '@/lib/guide-pdf-build.server'
import { generateGuidePdf, guidePdfToBuffer, guidePdfFilename } from '@/lib/guide-pdf'

type Params = { params: { token: string } }

const NO_STORE = { 'Cache-Control': 'no-store' }

/**
 * GET /api/public/guides/[token]/pdf — supplier-safe PDF of the shared guide.
 * `?inline=1` serves inline for the in-app viewer, default is attachment. The
 * supplier variant skips internal meta, step links and the uploaded attachment.
 */
export async function GET(req: NextRequest, { params }: Params) {
  const guide = await guideByShareToken(params.token)
  if (!guide) {
    return NextResponse.json({ error: 'Not found' }, { status: 404, headers: NO_STORE })
  }

  const [data] = await buildGuidePdfData([guide], 'supplier')
  const buffer = Buffer.from(guidePdfToBuffer(generateGuidePdf(data)))
  const inline = req.nextUrl.searchParams.get('inline') === '1'
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${guidePdfFilename(guide.title)}"`,
      'Cache-Control': 'no-store',
    },
  })
}
