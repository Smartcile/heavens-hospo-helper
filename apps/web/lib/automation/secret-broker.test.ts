import { describe, expect, it } from 'vitest'
import {
  SecretBrokerError,
  credentialFields,
  normaliseVaultwardenUrl,
  parseSecretBrokerMode,
  parseSecretRef,
  parseVaultItem,
  redactSecrets,
  stripAnsi,
  toSecretBrokerError,
} from './secret-broker'

const ITEM_ID = '2f4d6c1e-8a3b-4c5d-9e0f-1a2b3c4d5e6f'

function codeOf(task: () => unknown): string {
  try {
    task()
    return 'NO_ERROR'
  } catch (error) {
    return error instanceof SecretBrokerError ? error.code : 'NOT_TYPED'
  }
}

describe('parseSecretBrokerMode', () => {
  it('defaults to none', () => {
    expect(parseSecretBrokerMode(undefined)).toBe('none')
    expect(parseSecretBrokerMode(null)).toBe('none')
    expect(parseSecretBrokerMode('')).toBe('none')
    expect(parseSecretBrokerMode('none')).toBe('none')
    expect(parseSecretBrokerMode('  NONE ')).toBe('none')
  })

  it('accepts vaultwarden case-insensitively', () => {
    expect(parseSecretBrokerMode('vaultwarden')).toBe('vaultwarden')
    expect(parseSecretBrokerMode('VaultWarden')).toBe('vaultwarden')
  })

  it('reports anything else instead of guessing', () => {
    expect(parseSecretBrokerMode('bitwarden')).toBe('invalid')
    expect(parseSecretBrokerMode('1')).toBe('invalid')
  })
})

describe('parseSecretRef', () => {
  it('parses an item id and an item name', () => {
    expect(parseSecretRef(`vaultwarden://item/${ITEM_ID}`)).toEqual({
      raw: `vaultwarden://item/${ITEM_ID}`,
      target: ITEM_ID,
    })
    expect(parseSecretRef(' vaultwarden://item/Bidfood%20Portal ')).toEqual({
      raw: 'vaultwarden://item/Bidfood%20Portal',
      target: 'Bidfood Portal',
    })
  })

  it('rejects a non-string, a blank value and the wrong broker', () => {
    expect(codeOf(() => parseSecretRef(undefined))).toBe('INVALID_SECRET_REF')
    expect(codeOf(() => parseSecretRef(42))).toBe('INVALID_SECRET_REF')
    expect(codeOf(() => parseSecretRef('   '))).toBe('INVALID_SECRET_REF')
    expect(codeOf(() => parseSecretRef('bitwarden://item/x'))).toBe('INVALID_SECRET_REF')
    expect(codeOf(() => parseSecretRef(`vaultwarden://${ITEM_ID}`))).toBe('INVALID_SECRET_REF')
  })

  it('rejects only the item target kind', () => {
    expect(codeOf(() => parseSecretRef('vaultwarden://folder/x'))).toBe('INVALID_SECRET_REF')
    expect(codeOf(() => parseSecretRef('vaultwarden://item/'))).toBe('INVALID_SECRET_REF')
  })

  it('rejects credentials, a query, a fragment and a bad encoding', () => {
    expect(codeOf(() => parseSecretRef('vaultwarden://user:pass@item/x'))).toBe(
      'INVALID_SECRET_REF',
    )
    expect(codeOf(() => parseSecretRef('vaultwarden://item/x?reveal=1'))).toBe(
      'INVALID_SECRET_REF',
    )
    expect(codeOf(() => parseSecretRef('vaultwarden://item/x#top'))).toBe('INVALID_SECRET_REF')
    expect(codeOf(() => parseSecretRef('vaultwarden://item/%E0%A4%A'))).toBe('INVALID_SECRET_REF')
  })

  it('rejects control characters and over-long targets', () => {
    expect(codeOf(() => parseSecretRef('vaultwarden://item/bad%0Aname'))).toBe('INVALID_SECRET_REF')
    expect(codeOf(() => parseSecretRef(`vaultwarden://item/${'a'.repeat(257)}`))).toBe(
      'INVALID_SECRET_REF',
    )
  })
})

describe('normaliseVaultwardenUrl', () => {
  it('accepts http and https and strips trailing slashes', () => {
    expect(normaliseVaultwardenUrl(' https://vault.internal/ ')).toBe('https://vault.internal')
    expect(normaliseVaultwardenUrl('http://hospo-ops-vaultwarden:80')).toBe(
      'http://hospo-ops-vaultwarden:80',
    )
  })

  it('rejects missing, non-http(s) and credential-bearing URLs', () => {
    expect(normaliseVaultwardenUrl(undefined)).toBeNull()
    expect(normaliseVaultwardenUrl('')).toBeNull()
    expect(normaliseVaultwardenUrl('ftp://vault.internal')).toBeNull()
    expect(normaliseVaultwardenUrl('not a url')).toBeNull()
    expect(normaliseVaultwardenUrl('https://user:pass@vault.internal')).toBeNull()
  })

  it('rejects a query string or fragment so a proxy token cannot surface', () => {
    expect(normaliseVaultwardenUrl('https://vault.internal/?token=secret')).toBeNull()
    expect(normaliseVaultwardenUrl('https://vault.internal/#frag')).toBeNull()
  })
})

describe('redactSecrets', () => {
  it('removes every known secret, longest first, and strips ANSI colouring', () => {
    const output = redactSecrets(
      '\u001b[31mInvalid password hunter2 for user.abc\u001b[0m (hunter2)',
      ['hunter2', 'user.abc', 'hunter2-longer'],
    )
    expect(output).not.toContain('hunter2')
    expect(output).not.toContain('user.abc')
    expect(output).toContain('[REDACTED]')
    expect(stripAnsi('\u001b[32mok\u001b[0m')).toBe('ok')
  })

  it('ignores blank and tiny values so ordinary words are not redacted', () => {
    expect(redactSecrets('the vault is down', [null, undefined, '', 'a'])).toBe(
      'the vault is down',
    )
  })
})

describe('parseVaultItem', () => {
  it('parses username, password, totp and notes', () => {
    expect(
      parseVaultItem({
        name: 'BIDFOOD PORTAL',
        notes: 'account 12345',
        login: { username: 'buyer@example.com', password: 'p@ss', totp: ' otpauth://x ' },
      }),
    ).toEqual({
      username: 'buyer@example.com',
      password: 'p@ss',
      totp: 'otpauth://x',
      notes: 'account 12345',
    })
  })

  it('treats an item with no login fields as not found', () => {
    expect(codeOf(() => parseVaultItem({ login: { totp: 'x' } }))).toBe('SECRET_NOT_FOUND')
    expect(codeOf(() => parseVaultItem({ login: null }))).toBe('SECRET_NOT_FOUND')
  })

  it('rejects a non-object response as a vault failure', () => {
    expect(codeOf(() => parseVaultItem(null))).toBe('VAULT_UNAVAILABLE')
    expect(codeOf(() => parseVaultItem([]))).toBe('VAULT_UNAVAILABLE')
  })
})

describe('credentialFields', () => {
  it('reports presence only', () => {
    expect(
      credentialFields({
        username: 'u',
        password: 'p',
        totp: null,
        notes: '',
      }),
    ).toEqual({ username: true, password: true, totp: false, notes: false })
  })
})

describe('toSecretBrokerError', () => {
  it('passes a typed error through and replaces an unknown message', () => {
    const typed = new SecretBrokerError('SECRET_NOT_FOUND', 'missing')
    expect(toSecretBrokerError(typed)).toBe(typed)

    const replaced = toSecretBrokerError(new Error('password=hunter2'))
    expect(replaced.code).toBe('VAULT_UNAVAILABLE')
    expect(replaced.message).not.toContain('hunter2')
  })
})
