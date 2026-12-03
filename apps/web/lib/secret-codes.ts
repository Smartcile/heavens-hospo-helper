// Pure, client-safe generators for the optional GENERATE buttons (#242). The
// server routes also accept `{ generate: true }`; these helpers let the admin
// UI fill the input first so the value is visible before saving.

import { KIOSK_CODE_ALPHABET } from './parking-kiosk'

export type RandomSource = () => number

/**
 * `crypto.getRandomValues` when the runtime has it (browsers and Node 18+),
 * falling back to `Math.random` only for exotic test/legacy environments. The
 * generator signatures still take an injectable source so tests stay deterministic.
 */
const defaultRandom: RandomSource = (() => {
  if (typeof globalThis.crypto?.getRandomValues !== 'function') return Math.random
  return () => {
    const buffer = new Uint32Array(1)
    globalThis.crypto.getRandomValues(buffer)
    return buffer[0] / 2 ** 32
  }
})()

function index(random: RandomSource, max: number): number {
  const value = Math.floor(random() * max)
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(max - 1, value))
}

/** `length` decimal digits (PINs). */
export function generateDigits(length: number, random: RandomSource = defaultRandom): string {
  const size = Math.max(0, Math.floor(length))
  let value = ''
  for (let i = 0; i < size; i += 1) value += String(index(random, 10))
  return value
}

/** `length` characters from the unambiguous kiosk alphabet (no O/0 or I/1). */
export function generateKioskCodeValue(
  length = 8,
  random: RandomSource = defaultRandom,
): string {
  const size = Math.max(0, Math.floor(length))
  let value = ''
  for (let i = 0; i < size; i += 1) {
    value += KIOSK_CODE_ALPHABET[index(random, KIOSK_CODE_ALPHABET.length)]
  }
  return value
}

/** Four digits — the worker floor PIN length. */
export function generateStaffPin(random: RandomSource = defaultRandom): string {
  return generateDigits(4, random)
}
