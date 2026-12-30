// Shared guide-PDF data assembly for the admin PDF routes and the public
// supplier share PDF (#661). Keeping one builder means the admin and supplier
// variants cannot drift: the page layout is identical, the `supplier` variant
// simply omits step links (and never merges a guide-level PDF attachment).
// Prisma-backed — never import from a client component.

import { attachTargets, type StepLinkRow } from '@/lib/guide-links'
import { buildTargetIndex } from '@/lib/guide-links.server'
import { mergeStepImages } from '@/lib/guide-media'
import { loadStepAnnotations, stepAnnotationsFor } from '@/lib/guides.server'
import { annotationForUrl } from '@/lib/image-annotations'
import { sanitiseColumns } from '@/lib/reference-table'
import { buildPdfTable } from '@/lib/reference-table.server'
import { richTextToPlainText } from '@/lib/rich-text'
import { loadImageDataUrl, type GuidePdfData, type GuidePdfLink } from '@/lib/guide-pdf'

export type GuidePdfVariant = 'admin' | 'supplier'

export interface GuidePdfSourceStep {
  id: string
  heading: string | null
  content: string
  imageUrl: string | null
  imageUrls: string[]
  videoUrl: string | null
  videoPath: string | null
  links?: StepLinkRow[]
}

export interface GuidePdfSourceGuide {
  title: string
  description: string | null
  category: string | null
  guideType: string | null
  deliveryLocation?: string | null
  bodyHtml: string | null
  requiresSignOff: boolean
  isTracked: boolean
  tableColumns: unknown
  venue: { name: string }
  steps: GuidePdfSourceStep[]
  tableRows: { menuItemId: string | null; cells: unknown }[]
}

/**
 * Build the data for one or more guide PDFs in a batch (one target-index query
 * and one annotation query for the whole set). The supplier variant drops step
 * links and prints the supplier-facing header/meta only.
 */
export async function buildGuidePdfData(
  guides: GuidePdfSourceGuide[],
  variant: GuidePdfVariant = 'admin',
): Promise<GuidePdfData[]> {
  const supplier = variant === 'supplier'

  const allLinks = supplier
    ? []
    : guides.flatMap((g) => g.steps.flatMap((s) => s.links ?? []))
  const targetIndex = allLinks.length ? await buildTargetIndex(allLinks) : new Map<string, never>()

  const allStepIds = guides.flatMap((g) => g.steps.map((s) => s.id))
  const annotationByStep = allStepIds.length
    ? await loadStepAnnotations(allStepIds)
    : new Map<string, never>()

  const pages: GuidePdfData[] = []
  for (const guide of guides) {
    const steps: GuidePdfData['steps'] = []
    for (const s of guide.steps) {
      const images = mergeStepImages(s.imageUrls, s.imageUrl)
      const layers = stepAnnotationsFor(annotationByStep, s.id)
      const loaded = await Promise.all(
        images.map(async (u) => ({
          dataUrl: await loadImageDataUrl(u),
          annotations: annotationForUrl(layers, u),
        })),
      )
      const stepImages = loaded
        .filter((i) => !!i.dataUrl)
        .map((i) => ({ dataUrl: i.dataUrl as string, annotations: i.annotations }))

      let links: GuidePdfLink[] = []
      if (!supplier) {
        const resolved = attachTargets(s.links ?? [], targetIndex)
        links = await Promise.all(
          resolved.map(async (l) => ({
            kind: l.kind,
            label: l.target.label,
            note: l.note,
            qty: l.qty,
            sub: l.target.sub,
            missing: l.target.missing,
            imageDataUrl: await loadImageDataUrl(l.target.imageUrl),
          })),
        )
      }

      steps.push({
        heading: s.heading,
        content: s.content,
        videoUrl: s.videoUrl,
        videoPath: s.videoPath,
        links,
        images: stepImages,
      })
    }

    pages.push({
      venueName: guide.venue.name,
      title: guide.title,
      description: guide.description,
      category: guide.category,
      guideType: guide.guideType,
      deliveryLocation: guide.deliveryLocation ?? null,
      variant,
      body: richTextToPlainText(guide.bodyHtml),
      requiresSignOff: guide.requiresSignOff,
      isTracked: guide.isTracked,
      steps,
      table: await buildPdfTable(sanitiseColumns(guide.tableColumns), guide.tableRows),
    })
  }

  return pages
}
