'use client'

// The supplier's read-only delivery instructions behind a share link (#661).
// Public: the opaque token in the URL is the only credential. Reuses the same
// reader as the worker phone with `variant="supplier"` (no internal badge, no
// step links, no uploaded attachments) and opens the supplier-safe PDF in the
// in-app viewer.

import { useCallback, useEffect, useState } from 'react'
import { GuideReaderContent, type GuideReaderGuide } from '@/components/GuideReaderContent'
import { PdfViewerModal, type PdfViewerTarget } from '@/components/ui/PdfViewerModal'
import { inlinePdfUrl } from '@/lib/pdf-actions'
import type { PublicGuideView } from '@/lib/guide-share'

export function SupplierGuideShareClient({ token }: { token: string }) {
  const [view, setView] = useState<PublicGuideView | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [pdfTarget, setPdfTarget] = useState<PdfViewerTarget | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await fetch(`/api/public/guides/${token}`)
      if (!r.ok) {
        setNotFound(true)
        setLoading(false)
        return
      }
      setView((await r.json()) as PublicGuideView)
    } catch {
      setNotFound(true)
    }
    setLoading(false)
  }, [token])

  useEffect(() => { load() }, [load])

  if (loading) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center">
        <p className="font-mono text-sm text-grey-light loading-cursor">LOADING</p>
      </div>
    )
  }

  if (notFound || !view) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center p-6">
        <div className="w-full max-w-sm border border-grey-mid p-6 text-center space-y-2">
          <p className="font-mono text-sm font-bold uppercase text-white">LINK NOT AVAILABLE</p>
          <p className="font-mono text-xs text-grey-light">
            THIS LINK HAS BEEN DISABLED, EXPIRED, OR NEVER EXISTED.
          </p>
        </div>
      </div>
    )
  }

  const readerGuide: GuideReaderGuide = {
    title: view.title,
    description: view.description,
    category: view.category,
    guideType: view.guideType,
    bodyHtml: view.bodyHtml,
    isTracked: true,
    steps: view.steps.map((step, index) => ({
      id: `step-${index + 1}`,
      heading: step.heading,
      content: step.content,
      imageUrl: step.imageUrls[0] ?? null,
      imageUrls: step.imageUrls,
      videoUrl: step.videoUrl,
      imageAnnotations: step.imageAnnotations,
    })),
  }

  function openPdf() {
    if (!view) return
    const downloadUrl = `/api/public/guides/${token}/pdf`
    setPdfTarget({
      url: inlinePdfUrl(downloadUrl),
      downloadUrl,
      filename: `${view.title}.pdf`,
      title: view.title,
    })
  }

  return (
    <div className="min-h-screen bg-black">
      <div className="max-w-3xl mx-auto p-4 md:p-6 pb-[calc(1rem+env(safe-area-inset-bottom))] space-y-4">
        <div className="flex items-start justify-between gap-3 border-b border-grey-mid pb-3">
          <div className="space-y-1 min-w-0">
            <p className="font-mono text-xs uppercase tracking-widest text-grey-light">{view.venueName}</p>
            {view.deliveryLocation && (
              <span className="inline-block font-mono text-xs border border-grey-mid px-2 py-0.5 text-white">
                {view.deliveryLocation}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={openPdf}
            className="font-mono text-xs uppercase border border-grey-mid px-3 py-2 text-white hover:border-white transition-colors shrink-0"
          >
            ⬇ PDF
          </button>
        </div>

        <div className="space-y-6">
          <GuideReaderContent guide={readerGuide} variant="supplier" />
        </div>
      </div>

      {pdfTarget && <PdfViewerModal target={pdfTarget} onClose={() => setPdfTarget(null)} />}
    </div>
  )
}
