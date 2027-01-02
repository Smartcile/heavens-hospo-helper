import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

const zxing = vi.hoisted(() => ({
  decodeFromConstraints: vi.fn(),
  decodeFromImageUrl: vi.fn(),
  stop: vi.fn(),
}))

vi.mock('@zxing/browser', () => ({
  BrowserMultiFormatReader: class {
    decodeFromConstraints = (...args: unknown[]) =>
      zxing.decodeFromConstraints(...(args as Parameters<typeof zxing.decodeFromConstraints>))
    decodeFromImageUrl = (url: string) => zxing.decodeFromImageUrl(url)
  },
}))

vi.mock('@zxing/library', () => ({
  BarcodeFormat: {
    EAN_13: 'EAN_13',
    EAN_8: 'EAN_8',
    UPC_A: 'UPC_A',
    UPC_E: 'UPC_E',
    CODE_128: 'CODE_128',
    CODE_39: 'CODE_39',
    ITF: 'ITF',
    QR_CODE: 'QR_CODE',
  },
  DecodeHintType: {
    POSSIBLE_FORMATS: 'POSSIBLE_FORMATS',
    TRY_HARDER: 'TRY_HARDER',
  },
}))

import { BarcodeScanner } from './BarcodeScanner'

function setSecure(value: boolean | undefined) {
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value })
}

function setMediaDevices(value: unknown) {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value })
}

beforeEach(() => {
  vi.clearAllMocks()
  zxing.decodeFromConstraints.mockResolvedValue({ stop: zxing.stop })
  zxing.decodeFromImageUrl.mockResolvedValue({ getText: () => '' })
})

afterEach(() => {
  setSecure(undefined)
  setMediaDevices(undefined)
})

describe('BarcodeScanner (#703)', () => {
  it('scans live video on a secure context and normalises / debounces reads', async () => {
    setSecure(true)
    setMediaDevices({ getUserMedia: vi.fn() })
    const frame: {
      current: ((result: { getText: () => string } | undefined) => void) | null
    } = { current: null }
    zxing.decodeFromConstraints.mockImplementation(
      async (
        _constraints: unknown,
        _video: unknown,
        callback: (result: { getText: () => string } | undefined) => void,
      ) => {
        frame.current = callback
        return { stop: zxing.stop }
      },
    )
    const onDetected = vi.fn()
    const { unmount } = render(<BarcodeScanner onDetected={onDetected} />)

    await waitFor(() => expect(screen.getByText('POINT AT THE BARCODE')).toBeTruthy())
    expect(zxing.decodeFromConstraints).toHaveBeenCalledWith(
      { video: { facingMode: { ideal: 'environment' } } },
      expect.any(HTMLVideoElement),
      expect.any(Function),
    )
    expect(screen.queryByLabelText('PHOTO OF BARCODE')).toBeNull()

    const fireFrame = frame.current as (result: { getText: () => string } | undefined) => void
    expect(typeof fireFrame).toBe('function')
    fireFrame({ getText: () => '036000291452' })
    expect(onDetected).toHaveBeenCalledWith('0036000291452')
    // A repeated read of the same code is debounced.
    fireFrame({ getText: () => '0036000291452' })
    expect(onDetected).toHaveBeenCalledTimes(1)

    unmount()
    expect(zxing.stop).toHaveBeenCalled()
  })

  it('does not restart the live scanner when the parent passes a new callback', async () => {
    setSecure(true)
    setMediaDevices({ getUserMedia: vi.fn() })
    const frame: {
      current: ((result: { getText: () => string } | undefined) => void) | null
    } = { current: null }
    zxing.decodeFromConstraints.mockImplementation(
      async (
        _constraints: unknown,
        _video: unknown,
        callback: (result: { getText: () => string } | undefined) => void,
      ) => {
        frame.current = callback
        return { stop: zxing.stop }
      },
    )
    const first = vi.fn()
    const second = vi.fn()
    const { rerender, unmount } = render(<BarcodeScanner onDetected={first} />)
    await waitFor(() => expect(screen.getByText('POINT AT THE BARCODE')).toBeTruthy())
    expect(zxing.decodeFromConstraints).toHaveBeenCalledTimes(1)

    rerender(<BarcodeScanner onDetected={second} />)
    await waitFor(() => expect(screen.getByText('POINT AT THE BARCODE')).toBeTruthy())
    expect(zxing.decodeFromConstraints).toHaveBeenCalledTimes(1)
    expect(zxing.stop).not.toHaveBeenCalled()

    const fireFrame = frame.current as (result: { getText: () => string } | undefined) => void
    fireFrame({ getText: () => '00123' })
    expect(second).toHaveBeenCalledWith('00123')
    expect(first).not.toHaveBeenCalled()

    unmount()
    expect(zxing.stop).toHaveBeenCalled()
  })

  it('falls back to photo capture on an insecure origin (no live scanner)', async () => {
    setSecure(false)
    setMediaDevices({ getUserMedia: vi.fn() })
    render(<BarcodeScanner onDetected={vi.fn()} />)

    await waitFor(() => expect(screen.getByText(/LIVE SCANNING NEEDS HTTPS/)).toBeTruthy())
    const input = screen.getByLabelText('PHOTO OF BARCODE') as HTMLInputElement
    expect(input.type).toBe('file')
    expect(input.getAttribute('accept')).toBe('image/*')
    expect(input.getAttribute('capture')).toBe('environment')
    expect(document.querySelector('video')).toBeNull()
    expect(zxing.decodeFromConstraints).not.toHaveBeenCalled()
  })

  it('falls back to photo capture when the camera is denied', async () => {
    setSecure(true)
    setMediaDevices({ getUserMedia: vi.fn() })
    zxing.decodeFromConstraints.mockRejectedValue(new Error('NotAllowedError'))
    render(<BarcodeScanner onDetected={vi.fn()} />)

    await waitFor(() => expect(screen.getByText(/CAMERA UNAVAILABLE/)).toBeTruthy())
    expect(screen.getByLabelText('PHOTO OF BARCODE')).toBeTruthy()
    expect(document.querySelector('video')).toBeNull()
  })

  it('falls back when the device has no mediaDevices (older / plain HTTP phones)', async () => {
    setSecure(true)
    setMediaDevices(undefined)
    render(<BarcodeScanner onDetected={vi.fn()} />)

    await waitFor(() => expect(screen.getByText(/CAMERA UNAVAILABLE/)).toBeTruthy())
    expect(screen.getByLabelText('PHOTO OF BARCODE')).toBeTruthy()
    expect(zxing.decodeFromConstraints).not.toHaveBeenCalled()
  })
})
