import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import sharp from 'sharp'
import { loadPrintImage, savePrintMediaUpload } from './print-media.server'

let tempDir: string
let previousUploadPath: string | undefined

beforeEach(() => {
  previousUploadPath = process.env.UPLOAD_PATH
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'print-media-'))
  process.env.UPLOAD_PATH = tempDir
})

afterEach(() => {
  if (previousUploadPath === undefined) delete process.env.UPLOAD_PATH
  else process.env.UPLOAD_PATH = previousUploadPath
  fs.rmSync(tempDir, { recursive: true, force: true })
})

async function pngBuffer(width = 32, height = 32): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 40, b: 40 } },
  })
    .png()
    .toBuffer()
}

function upload(buffer: Buffer, name: string, type: string) {
  return {
    name,
    type,
    size: buffer.length,
    arrayBuffer: async () => {
      const ab = new ArrayBuffer(buffer.byteLength)
      new Uint8Array(ab).set(buffer)
      return ab
    },
  }
}

describe('savePrintMediaUpload', () => {
  it('stores a sharp-normalised PNG under UPLOAD_PATH and returns its filename/url', async () => {
    const buffer = await pngBuffer(2400, 1200)
    const result = await savePrintMediaUpload(upload(buffer, 'advert.png', 'image/png'))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.file).toMatch(/^print-[0-9a-f-]+\.png$/)
    expect(result.url).toBe(`/api/upload/${result.file}`)
    const storedPath = path.join(tempDir, result.file)
    expect(fs.existsSync(storedPath)).toBe(true)
    const meta = await sharp(storedPath).metadata()
    expect(meta.format).toBe('png')
    expect(meta.width).toBe(1600)
    expect(meta.height).toBe(800)
  })

  it('re-encodes JPEG as jpg and converts WEBP to png', async () => {
    const jpeg = await sharp({
      create: { width: 40, height: 20, channels: 3, background: { r: 10, g: 120, b: 200 } },
    })
      .jpeg()
      .toBuffer()
    const savedJpeg = await savePrintMediaUpload(upload(jpeg, 'photo.jpg', 'image/jpeg'))
    expect(savedJpeg.ok).toBe(true)
    if (savedJpeg.ok) expect(savedJpeg.file.endsWith('.jpg')).toBe(true)

    const webp = await sharp({
      create: { width: 40, height: 20, channels: 3, background: { r: 10, g: 120, b: 200 } },
    })
      .webp()
      .toBuffer()
    const savedWebp = await savePrintMediaUpload(upload(webp, 'photo.webp', 'image/webp'))
    expect(savedWebp.ok).toBe(true)
    if (savedWebp.ok) expect(savedWebp.file.endsWith('.png')).toBe(true)
  })

  it('rejects SVG, non-raster content, empty and oversized uploads', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>')
    expect(await savePrintMediaUpload(upload(svg, 'logo.svg', 'image/svg+xml'))).toMatchObject({
      ok: false,
      status: 422,
    })
    // Mislabelled SVG (image/png MIME but SVG bytes) is rejected by sharp.
    expect(await savePrintMediaUpload(upload(svg, 'logo.png', 'image/png'))).toMatchObject({
      ok: false,
      status: 422,
    })
    expect(await savePrintMediaUpload(upload(Buffer.from('not an image'), 'x.png', 'image/png'))).toMatchObject({
      ok: false,
      status: 422,
    })
    expect(await savePrintMediaUpload(upload(Buffer.alloc(0), 'empty.png', 'image/png'))).toMatchObject({
      ok: false,
      status: 400,
    })
    const big = await pngBuffer(8, 8)
    expect(
      await savePrintMediaUpload({ ...upload(big, 'big.png', 'image/png'), size: 11 * 1024 * 1024 }),
    ).toMatchObject({ ok: false, status: 413 })
    expect(await savePrintMediaUpload(null)).toMatchObject({ ok: false, status: 400 })
  })
})

describe('loadPrintImage', () => {
  it('loads and normalises a stored PNG into a data URL with dimensions', async () => {
    const buffer = await pngBuffer(80, 40)
    fs.writeFileSync(path.join(tempDir, 'print-photo.png'), buffer)
    const asset = await loadPrintImage('print-photo.png')
    expect(asset).toBeTruthy()
    expect(asset!.format).toBe('PNG')
    expect(asset!.width).toBe(80)
    expect(asset!.height).toBe(40)
    expect(asset!.dataUrl.startsWith('data:image/png;base64,')).toBe(true)
    expect(await loadPrintImage('/api/upload/print-photo.png')).toEqual(asset)
  })

  it('downscales oversized stored images to 1600px', async () => {
    const buffer = await pngBuffer(3000, 1000)
    fs.writeFileSync(path.join(tempDir, 'print-huge.png'), buffer)
    const asset = await loadPrintImage('print-huge.png')
    expect(asset).toBeTruthy()
    expect(asset!.width).toBe(1600)
    expect(asset!.height).toBe(533)
  })

  it('returns null for missing, SVG, remote and traversal references', async () => {
    fs.writeFileSync(path.join(tempDir, 'print-vector.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    expect(await loadPrintImage('print-missing.png')).toBeNull()
    expect(await loadPrintImage('print-vector.svg')).toBeNull()
    expect(await loadPrintImage('https://evil.example/x.png')).toBeNull()
    expect(await loadPrintImage('../outside.png')).toBeNull()
    fs.writeFileSync(path.join(tempDir, 'print-broken.png'), Buffer.from('not an image'))
    expect(await loadPrintImage('print-broken.png')).toBeNull()
  })
})
