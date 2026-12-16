import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  decryptSecret,
  encryptSecret,
  isEncryptedSecret,
} from './secret-encryption.server'

const ORIGINAL = {
  parking: process.env.PARKING_SECRET_KEY,
  nextauth: process.env.NEXTAUTH_SECRET,
}

function restore(key: 'parking' | 'nextauth') {
  const name = key === 'parking' ? 'PARKING_SECRET_KEY' : 'NEXTAUTH_SECRET'
  const value = key === 'parking' ? ORIGINAL.parking : ORIGINAL.nextauth
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

beforeEach(() => {
  delete process.env.PARKING_SECRET_KEY
  process.env.NEXTAUTH_SECRET = 'test-nextauth-secret'
})

afterEach(() => {
  restore('parking')
  restore('nextauth')
})

describe('secret-encryption', () => {
  it('round-trips a value with the v1 envelope', () => {
    const encrypted = encryptSecret('ABCD2345')
    expect(encrypted.startsWith('v1:')).toBe(true)
    expect(encrypted.split(':')).toHaveLength(4)
    expect(encrypted).not.toContain('ABCD2345')
    expect(decryptSecret(encrypted)).toBe('ABCD2345')
  })

  it('uses a fresh IV so the same plaintext encrypts differently', () => {
    const a = encryptSecret('1234')
    const b = encryptSecret('1234')
    expect(a).not.toBe(b)
    expect(decryptSecret(a)).toBe('1234')
    expect(decryptSecret(b)).toBe('1234')
  })

  it('prefers PARKING_SECRET_KEY and cannot decrypt across a key change', () => {
    const encrypted = encryptSecret('9876')
    process.env.PARKING_SECRET_KEY = 'a-different-parking-key'
    expect(decryptSecret(encrypted)).toBeNull()
    expect(isEncryptedSecret(encrypted)).toBe(true)
  })

  it('falls back to NEXTAUTH_SECRET when PARKING_SECRET_KEY is unset', () => {
    const encrypted = encryptSecret('5678')
    process.env.NEXTAUTH_SECRET = 'a-different-nextauth-secret'
    expect(decryptSecret(encrypted)).toBeNull()
  })

  it('rejects a tampered ciphertext, tag or IV', () => {
    const encrypted = encryptSecret('2468')
    const [version, iv, tag, ciphertext] = encrypted.split(':')

    const flipped = Buffer.from(ciphertext, 'base64')
    flipped[0] ^= 0xff
    expect(decryptSecret(`${version}:${iv}:${tag}:${flipped.toString('base64')}`)).toBeNull()

    const tagBytes = Buffer.from(tag, 'base64')
    tagBytes[0] ^= 0xff
    expect(decryptSecret(`${version}:${iv}:${tagBytes.toString('base64')}:${ciphertext}`)).toBeNull()

    const ivBytes = Buffer.from(iv, 'base64')
    ivBytes[0] ^= 0xff
    expect(decryptSecret(`${version}:${ivBytes.toString('base64')}:${tag}:${ciphertext}`)).toBeNull()
  })

  it('returns null for missing, legacy and garbage values', () => {
    expect(decryptSecret(null)).toBeNull()
    expect(decryptSecret(undefined)).toBeNull()
    expect(decryptSecret('')).toBeNull()
    expect(decryptSecret('a-bcrypt-hash')).toBeNull()
    expect(decryptSecret('v2:aaaa:bbbb:cccc')).toBeNull()
    expect(decryptSecret('v1:not-base64:not-base64:not-base64')).toBeNull()
    expect(decryptSecret('v1:aaaa:bbbb')).toBeNull()
  })

  it('identifies the envelope shape without treating hashes as encrypted', () => {
    expect(isEncryptedSecret(encryptSecret('1234'))).toBe(true)
    expect(isEncryptedSecret(null)).toBe(false)
    expect(isEncryptedSecret('')).toBe(false)
    expect(isEncryptedSecret('$2a$10$abcdefghijklmnopqrstuv')).toBe(false)
    expect(isEncryptedSecret('v1:aaaa:bbbb:cccc')).toBe(false)
  })

  it('throws in production instead of silently using the dev fallback key', () => {
    delete process.env.PARKING_SECRET_KEY
    delete process.env.NEXTAUTH_SECRET
    vi.stubEnv('NODE_ENV', 'production')
    try {
      expect(() => encryptSecret('1234')).toThrow(/PARKING_SECRET_KEY/)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('warns once and still works in development when no key is set', () => {
    delete process.env.PARKING_SECRET_KEY
    delete process.env.NEXTAUTH_SECRET
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const encrypted = encryptSecret('1234')
      expect(decryptSecret(encrypted)).toBe('1234')
      encryptSecret('5678')
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0][0])).toMatch(/INSECURE development key/)
    } finally {
      warn.mockRestore()
    }
  })
})
