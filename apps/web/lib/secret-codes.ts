// Pure, client-safe generators for the optional GENERATE buttons (#242). The
// server routes also accept `{ generate: true }`; these helpers let the admin
// UI fill the input first so the value is visible before saving.

import { KIOSK_CODE_ALPHABET } from './parking-kiosk'

export type RandomSource = () => number

function index(random: RandomSource, max: number): number {
  const value = Math.floor(random() * max)
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(max - 1, value))
}

/** `length` decimal digits (PINs). */
export function generateDigits(length: number, random: RandomSource = Math.random): string {
  const size = Math.max(0, Math.floor(length))
  let value = ''
  for (let i = 0; i < size; i += 1) value += String(index(random, 10))
  return value
}

/** `length` characters from the unambiguous kiosk alphabet (no O/0 or I/1). */
export function generateKioskCodeValue(
  length = 8,
  random: RandomSource = Math.random,
): string {
  const size = Math.max(0, Math.floor(length))
  let value = ''
  for (let i = 0; i < size; i += 1) {
    value += KIOSK_CODE_ALPHABET[index(random, KIOSK_CODE_ALPHABET.length)]
  }
  return value
}

/** Four digits — the worker floor PIN length. */
export function generateStaffPin(random: RandomSource = Math.random): string {
  return generateDigits(4, random)
}
