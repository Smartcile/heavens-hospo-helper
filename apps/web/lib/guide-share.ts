// Pure shaping + helpers for a supplier-facing guide share link (#661).
// Prisma-free so the public page and its tests share one definition of what a
// supplier may see. The public payload is an explicit WHITELIST: step links,
// audiences, completions, internal ids, uploaded attachments and the share
// token itself are never copied into the public view.

import { mergeStepImages } from '@/lib/guide-media'
import type { ImageAnnotationLayer } from '@/lib/image-annotations'
import { sanitiseRichText } from '@/lib/rich-text'

/** Length floor for a share token in a public route (192-bit hex = 48 chars). */
export const GUIDE_SHARE_TOKEN_MIN_LENGTH = 20
export const DELIVERY_LOCATION_MAX_LENGTH = 120

export interface PublicGuideStep {
  heading: string | null
  content: string
  imageUrls: string[]
  videoUrl: string | null
  imageAnnotations: ImageAnnotationLayer[]
}

export interface PublicGuideView {
  venueName: string
  title: string
  description: string | null
  category: string | null
  guideType: string | null
  deliveryLocation: string | null
  bodyHtml: string | null
  steps: PublicGuideStep[]
}

export interface PublicGuideSourceStep {
  id: string
  heading: string | null
  content: string
  imageUrl: string | null
  imageUrls: string[]
  videoUrl: string | null
}

export interface PublicGuideSource {
  title: string
  description: string | null
  category: string | null
  guideType: string | null
  deliveryLocation?: string | null
  bodyHtml: string | null
  venue: { name: string }
  steps: PublicGuideSourceStep[]
}

/** Build the sanitised, read-only view a supplier sees behind a share link. */
export function buildPublicGuideView(
  guide: PublicGuideSource,
  annotationsByStep: ReadonlyMap<string, ImageAnnotationLayer[]> = new Map(),
): PublicGuideView {
  const html = guide.bodyHtml ? sanitiseRichText(guide.bodyHtml) : ''
  return {
    venueName: guide.venue.name,
    title: guide.title,
    description: guide.description,
    category: guide.category,
    guideType: guide.guideType,
    deliveryLocation: guide.deliveryLocation ?? null,
    bodyHtml: html.trim() ? html : null,
    steps: guide.steps.map((step) => {
      const imageUrls = mergeStepImages(step.imageUrls, step.imageUrl)
      const layers = (annotationsByStep.get(step.id) ?? []).filter((layer) =>
        imageUrls.includes(layer.imageUrl),
      )
      return {
        heading: step.heading,
        content: step.content,
        imageUrls,
        videoUrl: step.videoUrl,
        imageAnnotations: layers.map((layer) => ({ imageUrl: layer.imageUrl, data: layer.data })),
      }
    }),
  }
}

/** Normalised delivery-location label, or null when blank. */
export function cleanDeliveryLocation(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const clean = raw.replace(/\s+/g, ' ').trim().toUpperCase().slice(0, DELIVERY_LOCATION_MAX_LENGTH).trim()
  return clean || null
}

/** The public share URL for a token on a base origin. */
export function guideShareUrl(token: string, base: string): string {
  return `${base.replace(/\/+$/, '')}/g/${token}`
}

/**
 * Remove the raw share token from a guide row before it is returned to an
 * admin/worker client. Callers that need the link add a server-built shareUrl.
 */
export function withoutGuideShareToken<T extends { shareToken?: unknown }>(
  guide: T,
): Omit<T, 'shareToken'> {
  const copy = { ...guide }
  delete copy.shareToken
  return copy
}
