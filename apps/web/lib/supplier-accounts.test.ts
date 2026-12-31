import { describe, expect, it } from 'vitest'
import {
  normaliseSupplierAccountCreateInput,
  normaliseSupplierAccountUpdateInput,
  parseSupplierAccountClearPassword,
  parseSupplierAccountLabel,
  parseSupplierAccountNotes,
  parseSupplierAccountPassword,
  parseSupplierAccountSortOrder,
  parseSupplierAccountUrl,
  parseSupplierAccountUsername,
} from './supplier-accounts'

describe('supplier account validation (#679)', () => {
  it('requires a label, trims + uppercases it and caps at 120 chars', () => {
    expect(parseSupplierAccountLabel('  bidfood portal ')).toEqual({
      ok: true,
      value: 'BIDFOOD PORTAL',
    })
    expect(parseSupplierAccountLabel('   ')).toEqual({ ok: false, error: 'LABEL IS REQUIRED' })
    expect(parseSupplierAccountLabel(42)).toEqual({ ok: false, error: 'LABEL IS REQUIRED' })
    expect(parseSupplierAccountLabel('x'.repeat(121)).ok).toBe(false)
    expect(parseSupplierAccountLabel('x'.repeat(120)).ok).toBe(true)
  })

  it('accepts only absolute http(s) URLs, blank -> null, and caps at 2000 chars', () => {
    expect(parseSupplierAccountUrl('')).toEqual({ ok: true, value: null })
    expect(parseSupplierAccountUrl(null)).toEqual({ ok: true, value: null })
    expect(parseSupplierAccountUrl(' https://portal.example.com/order?x=1 ')).toEqual({
      ok: true,
      value: 'https://portal.example.com/order?x=1',
    })
    expect(parseSupplierAccountUrl('http://portal.example.com').ok).toBe(true)
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,hi',
      'portal.example.com',
      'https://',
      'ftp://example.com',
      'not a url',
      123,
    ]) {
      const parsed = parseSupplierAccountUrl(bad)
      expect(parsed.ok, String(bad)).toBe(false)
      if (!parsed.ok) expect(parsed.error).toBe('URL MUST BE A VALID http(s) URL')
    }
    expect(parseSupplierAccountUrl(`https://example.com/${'x'.repeat(2000)}`).ok).toBe(false)
  })

  it('trims optional username/notes, clears blank values and enforces lengths', () => {
    expect(parseSupplierAccountUsername('  jane@example.com ')).toEqual({
      ok: true,
      value: 'jane@example.com',
    })
    expect(parseSupplierAccountUsername('   ')).toEqual({ ok: true, value: null })
    expect(parseSupplierAccountUsername(null)).toEqual({ ok: true, value: null })
    expect(parseSupplierAccountUsername('x'.repeat(256)).ok).toBe(false)
    expect(parseSupplierAccountUsername('x'.repeat(255)).ok).toBe(true)
    expect(parseSupplierAccountNotes('  account 123 ')).toEqual({
      ok: true,
      value: 'account 123',
    })
    expect(parseSupplierAccountNotes(undefined)).toEqual({ ok: true, value: null })
    expect(parseSupplierAccountNotes('x'.repeat(2001)).ok).toBe(false)
    expect(parseSupplierAccountNotes('x'.repeat(2000)).ok).toBe(true)
  })

  it('treats password as write-only text: no trimming, blank -> null, max 500', () => {
    expect(parseSupplierAccountPassword('  p@ss  ')).toEqual({ ok: true, value: '  p@ss  ' })
    expect(parseSupplierAccountPassword('')).toEqual({ ok: true, value: null })
    expect(parseSupplierAccountPassword(null)).toEqual({ ok: true, value: null })
    expect(parseSupplierAccountPassword(undefined)).toEqual({ ok: true, value: null })
    expect(parseSupplierAccountPassword('x'.repeat(501)).ok).toBe(false)
    expect(parseSupplierAccountPassword('x'.repeat(500)).ok).toBe(true)
    expect(parseSupplierAccountPassword(123).ok).toBe(false)
  })

  it('parses clearPassword as a boolean and sortOrder as a whole integer', () => {
    expect(parseSupplierAccountClearPassword(undefined)).toEqual({ ok: true, value: false })
    expect(parseSupplierAccountClearPassword(true)).toEqual({ ok: true, value: true })
    expect(parseSupplierAccountClearPassword('true').ok).toBe(false)
    expect(parseSupplierAccountSortOrder(undefined)).toEqual({ ok: true, value: null })
    expect(parseSupplierAccountSortOrder('2')).toEqual({ ok: true, value: 2 })
    expect(parseSupplierAccountSortOrder(-1)).toEqual({ ok: true, value: -1 })
    expect(parseSupplierAccountSortOrder(1.5).ok).toBe(false)
    expect(parseSupplierAccountSortOrder('nope').ok).toBe(false)
  })

  it('normalises create input and requires a supplierId', () => {
    const ok = normaliseSupplierAccountCreateInput({
      supplierId: ' s1 ',
      label: ' bidfood portal ',
      url: 'https://portal.example.com',
      username: ' jane ',
      password: ' secret ',
      notes: ' account 1 ',
      sortOrder: '3',
    })
    expect(ok).toEqual({
      ok: true,
      value: {
        supplierId: 's1',
        label: 'BIDFOOD PORTAL',
        url: 'https://portal.example.com',
        username: 'jane',
        password: ' secret ',
        notes: 'account 1',
        sortOrder: 3,
      },
    })
    expect(normaliseSupplierAccountCreateInput(null)).toEqual({
      ok: false,
      error: 'INVALID REQUEST',
    })
    expect(normaliseSupplierAccountCreateInput({ label: 'X' })).toEqual({
      ok: false,
      error: 'SUPPLIER IS REQUIRED',
    })
    expect(normaliseSupplierAccountCreateInput({ supplierId: 's1' })).toEqual({
      ok: false,
      error: 'LABEL IS REQUIRED',
    })
    expect(
      normaliseSupplierAccountCreateInput({ supplierId: 's1', label: 'X', url: 'javascript:x' }),
    ).toEqual({ ok: false, error: 'URL MUST BE A VALID http(s) URL' })
  })

  it('normalises update input as a patch and rejects set + clear together', () => {
    expect(normaliseSupplierAccountUpdateInput({ label: ' new label ' })).toEqual({
      ok: true,
      value: { clearPassword: false, label: 'NEW LABEL' },
    })
    expect(normaliseSupplierAccountUpdateInput({ url: '  ', username: null, notes: '' })).toEqual({
      ok: true,
      value: { clearPassword: false, url: null, username: null, notes: null },
    })
    expect(
      normaliseSupplierAccountUpdateInput({ password: 'new-secret', clearPassword: false }),
    ).toEqual({
      ok: true,
      value: { clearPassword: false, password: 'new-secret' },
    })
    expect(normaliseSupplierAccountUpdateInput({ clearPassword: true })).toEqual({
      ok: true,
      value: { clearPassword: true },
    })
    expect(normaliseSupplierAccountUpdateInput({ password: '', clearPassword: true })).toEqual({
      ok: true,
      value: { clearPassword: true },
    })
    expect(
      normaliseSupplierAccountUpdateInput({ password: 'new-secret', clearPassword: true }),
    ).toEqual({
      ok: false,
      error: 'CANNOT SET AND CLEAR THE PASSWORD AT THE SAME TIME',
    })
    expect(normaliseSupplierAccountUpdateInput({ label: '  ' })).toEqual({
      ok: false,
      error: 'LABEL IS REQUIRED',
    })
  })
})
