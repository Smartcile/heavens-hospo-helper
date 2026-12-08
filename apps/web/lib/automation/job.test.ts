import { describe, expect, it } from 'vitest'
import { isIsoDate, parseJobScope } from './job'

describe('automation job scope validation', () => {
  it('accepts an empty scope, a one-sided scope and a full date window', () => {
    expect(parseJobScope(undefined)).toEqual({ ok: true, scope: null })
    expect(parseJobScope(null)).toEqual({ ok: true, scope: null })
    expect(parseJobScope({})).toEqual({ ok: true, scope: null })
    expect(parseJobScope({ from: '2026-11-01' })).toEqual({
      ok: true,
      scope: { from: '2026-11-01', to: null },
    })
    expect(parseJobScope({ from: '2026-11-01', to: '2026-11-30' })).toEqual({
      ok: true,
      scope: { from: '2026-11-01', to: '2026-11-30' },
    })
  })

  it('validates real calendar dates only', () => {
    expect(isIsoDate('2026-02-28')).toBe(true)
    expect(isIsoDate('2026-02-29')).toBe(false)
    expect(isIsoDate('2026-13-01')).toBe(false)
    expect(isIsoDate('2026-1-1')).toBe(false)
    expect(isIsoDate('not-a-date')).toBe(false)
  })

  it('rejects a reversed window', () => {
    expect(parseJobScope({ from: '2026-12-01', to: '2026-11-01' })).toEqual({
      ok: false,
      error: 'SCOPE FROM MUST BE ON OR BEFORE TO',
    })
  })

  it('rejects nested credential/password keys instead of persisting them', () => {
    expect(parseJobScope({ credential: 'vaultwarden://item/x' })).toEqual({
      ok: false,
      error: 'SCOPE ONLY ALLOWS FROM AND TO',
    })
    expect(parseJobScope({ from: '2026-11-01', password: 'hunter2' })).toEqual({
      ok: false,
      error: 'SCOPE ONLY ALLOWS FROM AND TO',
    })
    expect(parseJobScope({ from: { credential: 'x' } })).toEqual({
      ok: false,
      error: 'SCOPE FROM MUST BE A VALID YYYY-MM-DD DATE',
    })
    expect(parseJobScope({ session: { token: 'abc' } })).toEqual({
      ok: false,
      error: 'SCOPE ONLY ALLOWS FROM AND TO',
    })
  })

  it('rejects non-object scopes', () => {
    expect(parseJobScope('2026-11-01')).toEqual({ ok: false, error: 'SCOPE MUST BE AN OBJECT' })
    expect(parseJobScope(['2026-11-01'])).toEqual({ ok: false, error: 'SCOPE MUST BE AN OBJECT' })
  })
})
