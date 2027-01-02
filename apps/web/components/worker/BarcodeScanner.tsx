'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { normaliseBarcode } from '@/lib/inventory-barcodes'

/**
 * Barcode scanner for the worker inventory screen (#703).
 *
 * Primary path: on a secure context (the app is served over the Cloudflare
 * HTTPS tunnel) request the rear camera with getUserMedia and decode live video
 * with zxing (`@zxing/browser` + `@zxing/library`, dynamically imported so the
 * decoder stays out of the main bundle; iOS Safari has no BarcodeDetector).
 *
 * Fallback: on a plain LAN HTTP origin, when the camera is denied/unavailable
 * or the device has no `mediaDevices`, render a photo capture input
 * (`capture="environment"`) and decode the downscaled image with zxing. The
 * parent screen also offers manual code entry beside this scanner.
 */

type ScannerMode = 'starting' | 'live' | 'fallback'

interface BarcodeScannerProps {
  onDetected: (code: string) => void
  onCancel?: () => void
}

interface ZxingResult {
  getText: () => string
}

interface ZxingControls {
  stop: () => void
}

interface ZxingReader {
  decodeFromConstraints: (
    constraints: MediaStreamConstraints,
    video: HTMLVideoElement,
    callback: (result: ZxingResult | undefined, error?: unknown) => void,
  ) => Promise<ZxingControls>
  decodeFromImageUrl: (url: string) => Promise<ZxingResult>
}

async function createReader(): Promise<ZxingReader> {
  const browser = await import('@zxing/browser')
  const library = await import('@zxing/library')
  const { BrowserMultiFormatReader } = browser
  const { BarcodeFormat, DecodeHintType } = library
  const hints = new Map<unknown, unknown>()
  hints.set(DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.EAN_13,
    BarcodeFormat.EAN_8,
    BarcodeFormat.UPC_A,
    BarcodeFormat.UPC_E,
    BarcodeFormat.CODE_128,
    BarcodeFormat.CODE_39,
    BarcodeFormat.ITF,
    BarcodeFormat.QR_CODE,
  ])
  hints.set(DecodeHintType.TRY_HARDER, true)
  return new BrowserMultiFormatReader(hints as never) as unknown as ZxingReader
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('IMAGE LOAD FAILED'))
    img.src = url
  })
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('FILE READ FAILED'))
    reader.readAsDataURL(file)
  })
}

/** Build a decodeable URL, downscaling large phone photos first to save memory. */
async function prepareDecodeSource(
  file: File,
): Promise<{ url: string; cleanup: () => void }> {
  const canObjectUrl = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
  if (!canObjectUrl) {
    const dataUrl = await readFileAsDataUrl(file)
    return { url: dataUrl, cleanup: () => {} }
  }
  const objectUrl = URL.createObjectURL(file)
  const cleanupObjectUrl = () => {
    try {
      URL.revokeObjectURL(objectUrl)
    } catch {
      /* already revoked */
    }
  }
  try {
    const img = await loadImage(objectUrl)
    const width = img.naturalWidth || img.width
    const height = img.naturalHeight || img.height
    const maxSide = 1600
    const largest = Math.max(width, height)
    if (largest <= maxSide || typeof document === 'undefined') {
      return { url: objectUrl, cleanup: cleanupObjectUrl }
    }
    const scale = maxSide / largest
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return { url: objectUrl, cleanup: cleanupObjectUrl }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9)
    cleanupObjectUrl()
    return { url: dataUrl, cleanup: () => {} }
  } catch {
    return { url: objectUrl, cleanup: cleanupObjectUrl }
  }
}

export function BarcodeScanner({ onDetected, onCancel }: BarcodeScannerProps) {
  const [mode, setMode] = useState<ScannerMode>('starting')
  const [fallbackReason, setFallbackReason] = useState<'insecure' | 'unavailable'>('unavailable')
  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoError, setPhotoError] = useState('')
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const controlsRef = useRef<ZxingControls | null>(null)
  const lastReadRef = useRef<{ code: string; at: number } | null>(null)
  // Keep the latest callback in a ref so a parent re-render (inline callback)
  // never restarts the live camera effect.
  const onDetectedRef = useRef(onDetected)

  useEffect(() => {
    onDetectedRef.current = onDetected
  }, [onDetected])

  const emit = useCallback((raw: string) => {
    const code = normaliseBarcode(raw) ?? raw.trim()
    if (!code) return
    const now = Date.now()
    const last = lastReadRef.current
    if (last && last.code === code && now - last.at < 2000) return
    lastReadRef.current = { code, at: now }
    onDetectedRef.current(code)
  }, [])

  useEffect(() => {
    let cancelled = false
    // Capture the video node now so the cleanup stops the same element even
    // after the fallback path unmounts it.
    const videoEl = videoRef.current

    async function startLive() {
      const secure = typeof window !== 'undefined' && window.isSecureContext === true
      const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined
      if (!secure || !media || typeof media.getUserMedia !== 'function') {
        if (!cancelled) {
          setFallbackReason(secure ? 'unavailable' : 'insecure')
          setMode('fallback')
        }
        return
      }
      const video = videoEl
      if (!video) {
        if (!cancelled) {
          setFallbackReason('unavailable')
          setMode('fallback')
        }
        return
      }
      try {
        const reader = await createReader()
        if (cancelled) return
        const controls = await reader.decodeFromConstraints(
          { video: { facingMode: { ideal: 'environment' } } },
          video,
          (result) => {
            if (!result) return
            const text = result.getText?.()
            if (text) emit(text)
          },
        )
        if (cancelled) {
          try {
            controls.stop()
          } catch {
            /* already stopped */
          }
          return
        }
        controlsRef.current = controls
        setMode('live')
      } catch {
        // Camera denied / no camera / decoder unavailable → photo capture.
        if (!cancelled) {
          setFallbackReason('unavailable')
          setMode('fallback')
        }
      }
    }

    void startLive()

    return () => {
      cancelled = true
      try {
        controlsRef.current?.stop()
      } catch {
        /* already stopped */
      }
      controlsRef.current = null
      const stream = videoEl?.srcObject as MediaStream | null | undefined
      if (stream && typeof stream.getTracks === 'function') {
        for (const track of stream.getTracks()) {
          try {
            track.stop()
          } catch {
            /* already stopped */
          }
        }
      }
      if (videoEl) videoEl.srcObject = null
    }
  }, [emit])

  async function handlePhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target
    const file = input.files?.[0]
    if (!file) return
    setPhotoBusy(true)
    setPhotoError('')
    let cleanup: (() => void) | null = null
    try {
      const source = await prepareDecodeSource(file)
      cleanup = source.cleanup
      const reader = await createReader()
      const result = await reader.decodeFromImageUrl(source.url)
      const text = result?.getText?.() ?? ''
      const code = normaliseBarcode(text) ?? text.trim()
      if (!code) throw new Error('NO BARCODE')
      emit(code)
    } catch {
      setPhotoError('NO BARCODE FOUND IN THAT PHOTO — TRY AGAIN OR TYPE THE CODE ABOVE.')
    } finally {
      cleanup?.()
      setPhotoBusy(false)
      input.value = ''
    }
  }

  return (
    <div className="border border-grey-mid bg-grey-dark p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs font-bold uppercase tracking-wider text-white">
          {mode === 'fallback' ? 'SCAN A BARCODE — PHOTO' : 'SCAN A BARCODE'}
        </span>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="font-mono text-xs uppercase text-grey-light hover:text-white"
          >
            CLOSE
          </button>
        )}
      </div>

      {mode !== 'fallback' && (
        <div className="relative">
          <video
            ref={videoRef}
            className="w-full max-h-64 bg-black border border-grey-mid object-cover"
            muted
            playsInline
            autoPlay
          />
          <p className="font-mono text-xs text-grey-light mt-1">
            {mode === 'starting' ? 'OPENING CAMERA...' : 'POINT AT THE BARCODE'}
          </p>
        </div>
      )}

      {mode === 'fallback' && (
        <div className="space-y-2">
          <p className="font-mono text-xs text-grey-light leading-relaxed">
            {fallbackReason === 'insecure'
              ? 'LIVE SCANNING NEEDS HTTPS. TAKE A PHOTO OF THE BARCODE, OR TYPE THE CODE IN THE BOX ABOVE.'
              : 'CAMERA UNAVAILABLE. TAKE A PHOTO OF THE BARCODE, OR TYPE THE CODE IN THE BOX ABOVE.'}
          </p>
          <label className="block">
            <span className="font-mono text-xs uppercase text-grey-light block mb-1">
              PHOTO OF BARCODE
            </span>
            <input
              type="file"
              accept="image/*"
              capture="environment"
              aria-label="PHOTO OF BARCODE"
              onChange={handlePhoto}
              disabled={photoBusy}
              className="block w-full font-mono text-xs text-grey-light file:mr-2 file:border file:border-grey-mid file:bg-black file:px-2 file:py-1 file:font-mono file:text-xs file:uppercase file:text-white"
            />
          </label>
          {photoBusy && (
            <p className="font-mono text-xs text-grey-light loading-cursor">READING PHOTO</p>
          )}
          {photoError && <p className="font-mono text-xs text-danger">{photoError}</p>}
        </div>
      )}
    </div>
  )
}
