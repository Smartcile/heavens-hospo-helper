// Server-only print-media helpers (#538): uploaded raster images for the
// advert page builder and venue print-branding logo.
//
// Uploads are validated as PNG/JPEG/WEBP, stripped of metadata, downscaled and
// re-encoded with sharp before landing in the existing UPLOAD_PATH root. The
// PDF renderer only embeds these local files — remote URLs are never fetched.

import sharp from 'sharp'
import { existsSync } from 'fs'
import { mkdir, writeFile } from 'fs/promises'
import path from 'path'
import { normaliseImageFileRef, type PrintImageAsset } from '@/lib/print-blocks'
import { resolveWithinRoot, storageRoot } from '@/lib/storage'

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const MAX_DIMENSION = 1600
const RASTER_FORMATS = new Set(['jpeg', 'png', 'webp'])

export type { PrintImageAsset }

export type PrintMediaSaveResult =
  | { ok: true; file: string; url: string }
  | { ok: false; status: number; error: string }

interface UploadLike {
  name?: string
  size?: number
  type?: string
  arrayBuffer: () => Promise<ArrayBuffer>
}

/**
 * Validate, normalise and store one uploaded raster image under UPLOAD_PATH.
 * Returns the stored filename (and its /api/upload URL) or a user-facing error.
 */
export async function savePrintMediaUpload(file: UploadLike | null): Promise<PrintMediaSaveResult> {
  if (!file) return { ok: false, status: 400, error: 'NO FILE PROVIDED' }
  if (file.size !== undefined && file.size > MAX_UPLOAD_BYTES) {
    return { ok: false, status: 413, error: 'IMAGE IS TOO LARGE (MAX 10MB)' }
  }
  if (file.type && (!file.type.startsWith('image/') || /svg/i.test(file.type))) {
    return { ok: false, status: 422, error: 'ONLY PNG, JPEG OR WEBP IMAGES ARE ALLOWED' }
  }
  const original = Buffer.from(await file.arrayBuffer())
  if (original.length === 0) return { ok: false, status: 400, error: 'IMAGE IS EMPTY' }

  let meta: sharp.Metadata
  try {
    meta = await sharp(original).metadata()
  } catch {
    return { ok: false, status: 422, error: 'IMAGE COULD NOT BE READ' }
  }
  if (!meta.format || !RASTER_FORMATS.has(meta.format) || (meta.pages ?? 1) > 1) {
    return { ok: false, status: 422, error: 'ONLY PNG, JPEG OR WEBP IMAGES ARE ALLOWED' }
  }

  let out: Buffer
  let isJpeg = false
  try {
    const pipeline = sharp(original).rotate().resize({
      width: MAX_DIMENSION,
      height: MAX_DIMENSION,
      fit: 'inside',
      withoutEnlargement: true,
    })
    if (meta.format === 'jpeg') {
      out = await pipeline.jpeg({ quality: 85, mozjpeg: true }).toBuffer()
      isJpeg = true
    } else {
      out = await pipeline.png({ compressionLevel: 9 }).toBuffer()
    }
  } catch {
    return { ok: false, status: 422, error: 'IMAGE COULD NOT BE READ' }
  }

  const ext = isJpeg ? 'jpg' : 'png'
  const filename = `print-${crypto.randomUUID()}.${ext}`
  try {
    const root = storageRoot()
    await mkdir(root, { recursive: true })
    await writeFile(path.join(root, filename), out)
  } catch {
    return { ok: false, status: 500, error: 'COULD NOT SAVE IMAGE' }
  }
  return { ok: true, file: filename, url: `/api/upload/${filename}` }
}

/** Read + normalise an uploaded raster for jsPDF embedding. Never throws. */
export async function loadPrintImage(fileOrRef: string): Promise<PrintImageAsset | null> {
  const file = normaliseImageFileRef(fileOrRef)
  if (!file) return null
  const root = storageRoot()
  const target = resolveWithinRoot(root, file)
  if (!target || !existsSync(target)) return null

  try {
    const meta = await sharp(target).metadata()
    if (!meta.format || !RASTER_FORMATS.has(meta.format) || (meta.pages ?? 1) > 1) return null
    const pipeline = sharp(target).rotate().resize({
      width: MAX_DIMENSION,
      height: MAX_DIMENSION,
      fit: 'inside',
      withoutEnlargement: true,
    })
    const isJpeg = meta.format === 'jpeg'
    const out = isJpeg
      ? await pipeline.jpeg({ quality: 85, mozjpeg: true }).toBuffer()
      : await pipeline.png({ compressionLevel: 9 }).toBuffer()
    const outMeta = await sharp(out).metadata()
    const width = outMeta.width ?? 1
    const height = outMeta.height ?? 1
    const format = isJpeg ? 'JPEG' : 'PNG'
    return {
      dataUrl: `data:image/${isJpeg ? 'jpeg' : 'png'};base64,${out.toString('base64')}`,
      format,
      width,
      height,
    }
  } catch {
    return null
  }
}
