import { describe, expect, it } from 'vitest'
import { generateDigits, generateKioskCodeValue, generateStaffPin } from './secret-codes'
import { KIOSK_CODE_ALPHABET } from './parking-kiosk'

/** Deterministic source: yields the given fractions in order, then repeats. */
function seq(values: number[]): () => number {
  let i = 0
  return () => {
    const value = values[i % values.length]
    i += 1
    return value
  }
}

describe('secret-codes', () => {
  it('generates the requested number of digits', () => {
    expect(generateDigits(6, seq([0, 0.1, 0.2, 0.3, 0.4, 0.99]))).toBe('012349')
    expect(generateDigits(4, () => 0.5)).toBe('5555')
  })

  it('clamps a random source returning 1 instead of producing digit 10', () => {
    expect(generateDigits(3, () => 1)).toBe('999')
  })

  it('generates kiosk codes only from the unambiguous alphabet', () => {
    const code = generateKioskCodeValue(8, () => 0)
    expect(code).toBe(KIOSK_CODE_ALPHABET[0].repeat(8))
    const random = generateKioskCodeValue(8)
    expect(random).toHaveLength(8)
    for (const char of random) expect(KIOSK_CODE_ALPHABET).toContain(char)
    expect(random).not.toMatch(/[O0I1]/)
  })

  it('generates a four digit staff PIN', () => {
    expect(generateStaffPin(() => 0.1)).toBe('1111')
    expect(generateStaffPin()).toMatch(/^\d{4}$/)
  })
})
