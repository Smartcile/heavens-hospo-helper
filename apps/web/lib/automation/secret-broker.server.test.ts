import { beforeEach, describe, expect, it } from 'vitest'
import { SecretBrokerError } from './secret-broker'
import {
  brokerStatus,
  clearSecretBrokerLastError,
  createConfiguredBroker,
  getCredential,
  markSecretBrokerTest,
  missingVaultwardenEnv,
  resetSecretBrokerTestCooldown,
  secretBrokerTestCooldown,
  testSecretBroker,
  type SecretBrokerEnv,
} from './secret-broker.server'
import type { BwRunner } from './vaultwarden.server'

const ITEM_ID = '2f4d6c1e-8a3b-4c5d-9e0f-1a2b3c4d5e6f'
const SESSION = 'bw-session-key-0123456789abcdef'
const ITEM = {
  id: ITEM_ID,
  name: 'BIDFOOD PORTAL',
  notes: 'account 12345',
  login: {
    username: 'buyer@example.com',
    password: 'portal-password',
    totp: 'otpauth://totp/bidfood?secret=ABC',
  },
}

const ENV: SecretBrokerEnv = {
  AUTOMATION_SECRET_BROKER: 'vaultwarden',
  VAULTWARDEN_URL: 'https://vault.internal/',
  BW_CLIENTID: 'user.abc',
  BW_CLIENTSECRET: 'client-secret-123',
  BW_PASSWORD: 'master-password-123',
}

function fakeRunner(overrides: {
  unlock?: Record<string, unknown>
  get?: Record<string, unknown>
  login?: Record<string, unknown>
  list?: Record<string, unknown>
  calls?: string[][]
}): BwRunner {
  const calls = overrides.calls ?? []
  return async (args) => {
    calls.push(args)
    const key = args[0]
    const override =
      key === 'unlock'
        ? overrides.unlock
        : key === 'get'
          ? overrides.get
          : key === 'login'
            ? overrides.login
            : key === 'list'
              ? overrides.list
              : undefined
    return {
      code: 0,
      stdout: '',
      stderr: '',
      timedOut: false,
      failedToStart: false,
      outputOverflow: false,
      ...override,
    }
  }
}

async function failureOf(promise: Promise<unknown>): Promise<SecretBrokerError> {
  const error = await promise.then(
    () => {
      throw new Error('EXPECTED A REJECTION')
    },
    (reason: unknown) => reason,
  )
  if (!(error instanceof SecretBrokerError)) throw error
  return error
}

beforeEach(() => {
  clearSecretBrokerLastError()
  resetSecretBrokerTestCooldown()
})

describe('createConfiguredBroker', () => {
  it('fails closed when the flag is off, before any vault contact', () => {
    expect(() => createConfiguredBroker({})).toThrow(SecretBrokerError)
    try {
      createConfiguredBroker({})
    } catch (error) {
      expect((error as SecretBrokerError).code).toBe('BROKER_DISABLED')
      expect((error as SecretBrokerError).message).toContain('DISABLED')
    }
  })

  it('rejects an unrecognised flag instead of treating it as enabled', () => {
    try {
      createConfiguredBroker({ ...ENV, AUTOMATION_SECRET_BROKER: 'bitwarden' })
      throw new Error('EXPECTED A REJECTION')
    } catch (error) {
      expect((error as SecretBrokerError).code).toBe('BROKER_DISABLED')
      expect((error as SecretBrokerError).message).toContain("'none' OR 'vaultwarden'")
    }
  })

  it('names the missing env vars without printing any value', () => {
    const missing = missingVaultwardenEnv({ AUTOMATION_SECRET_BROKER: 'vaultwarden' })
    expect(missing).toEqual([
      'VAULTWARDEN_URL',
      'BW_CLIENTID',
      'BW_CLIENTSECRET',
      'BW_PASSWORD',
    ])

    try {
      createConfiguredBroker({
        AUTOMATION_SECRET_BROKER: 'vaultwarden',
        BW_CLIENTID: 'user.abc',
      })
      throw new Error('EXPECTED A REJECTION')
    } catch (error) {
      const typed = error as SecretBrokerError
      expect(typed.code).toBe('BROKER_DISABLED')
      expect(typed.message).toContain('BW_PASSWORD')
      expect(typed.message).not.toContain('user.abc')
    }
  })

  it('rejects a non-http(s) vault URL', () => {
    try {
      createConfiguredBroker({ ...ENV, VAULTWARDEN_URL: 'ftp://vault.internal' })
      throw new Error('EXPECTED A REJECTION')
    } catch (error) {
      expect((error as SecretBrokerError).code).toBe('BROKER_DISABLED')
      expect((error as SecretBrokerError).message).toContain('http(s)')
    }
  })

  it('rejects a vault URL that carries a query or fragment', () => {
    for (const url of [
      'https://vault.internal/?token=proxy-secret',
      'https://vault.internal/#fragment',
    ]) {
      try {
        createConfiguredBroker({ ...ENV, VAULTWARDEN_URL: url })
        throw new Error('EXPECTED A REJECTION')
      } catch (error) {
        expect((error as SecretBrokerError).code).toBe('BROKER_DISABLED')
        expect((error as SecretBrokerError).message).toContain('http(s)')
      }
    }
    // And the status route never exposes the token either.
    expect(
      brokerStatus({ ...ENV, VAULTWARDEN_URL: 'https://vault.internal/?token=proxy-secret' })
        .serverUrl,
    ).toBeNull()
  })
})

describe('test route cooldown', () => {
  it('reports the remaining cooldown and resets', () => {
    expect(secretBrokerTestCooldown(1_000)).toBe(0)
    markSecretBrokerTest(1_000)
    expect(secretBrokerTestCooldown(1_000)).toBe(5_000)
    expect(secretBrokerTestCooldown(5_000)).toBe(1_000)
    expect(secretBrokerTestCooldown(6_000)).toBe(0)
    resetSecretBrokerTestCooldown()
    expect(secretBrokerTestCooldown(1_000)).toBe(0)
  })
})

describe('testSecretBroker', () => {
  it('returns field metadata only — never a credential value', async () => {
    const run = fakeRunner({
      unlock: { stdout: SESSION },
      get: { stdout: JSON.stringify(ITEM) },
    })

    const result = await testSecretBroker(`vaultwarden://item/${ITEM_ID}`, ENV, run)
    expect(result).toEqual({
      ok: true,
      broker: 'vaultwarden',
      fields: { username: true, password: true, totp: true, notes: true },
      durationMs: expect.any(Number),
    })
    const serialised = JSON.stringify(result)
    expect(serialised).not.toContain('portal-password')
    expect(serialised).not.toContain('buyer@example.com')
    expect(serialised).not.toContain('account 12345')
    expect(serialised).not.toContain('otpauth://totp/bidfood')
    expect(serialised).not.toContain(SESSION)
  })

  it('reports the disabled broker without calling the CLI', async () => {
    let called = false
    const run: BwRunner = async () => {
      called = true
      return {
        code: 0,
        stdout: '',
        stderr: '',
        timedOut: false,
        failedToStart: false,
        outputOverflow: false,
      }
    }

    const result = await testSecretBroker(`vaultwarden://item/${ITEM_ID}`, {}, run)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toBe('BROKER_DISABLED')
      expect(result.broker).toBe('none')
    }
    expect(called).toBe(false)
    expect(brokerStatus({}).lastError?.code).toBe('BROKER_DISABLED')
  })

  it('reports a missing or ambiguous item through the typed code', async () => {
    const missing = await testSecretBroker(
      `vaultwarden://item/${ITEM_ID}`,
      ENV,
      fakeRunner({ unlock: { stdout: SESSION }, get: { code: 1, stderr: 'Not found.' } }),
    )
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error).toBe('SECRET_NOT_FOUND')

    const ambiguous = await testSecretBroker(
      'vaultwarden://item/BIDFOOD',
      ENV,
      fakeRunner({
        unlock: { stdout: SESSION },
        list: {
          stdout: JSON.stringify([
            { id: 'a', name: 'BIDFOOD' },
            { id: 'b', name: 'BIDFOOD' },
          ]),
        },
      }),
    )
    expect(ambiguous.ok).toBe(false)
    if (!ambiguous.ok) expect(ambiguous.error).toBe('SECRET_AMBIGUOUS')
  })

  it('rejects a bad reference before any CLI call', async () => {
    const calls: string[][] = []
    const result = await testSecretBroker(
      'https://example.com/not-a-ref',
      ENV,
      fakeRunner({ calls }),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toBe('INVALID_SECRET_REF')
    expect(calls).toEqual([])
  })

  it('records a redacted last error and clears it after a success', async () => {
    const failing = fakeRunner({
      unlock: { code: 1, stderr: `wrong master password ${ENV.BW_PASSWORD}` },
    })
    const result = await testSecretBroker(`vaultwarden://item/${ITEM_ID}`, ENV, failing)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toBe('VAULT_UNLOCK_FAILED')
      expect(result.message).not.toContain(ENV.BW_PASSWORD)
      expect(result.message).toContain('[REDACTED]')
    }

    const recorded = brokerStatus(ENV).lastError
    expect(recorded?.code).toBe('VAULT_UNLOCK_FAILED')
    expect(JSON.stringify(recorded)).not.toContain(ENV.BW_PASSWORD)

    const ok = await testSecretBroker(
      `vaultwarden://item/${ITEM_ID}`,
      ENV,
      fakeRunner({ unlock: { stdout: SESSION }, get: { stdout: JSON.stringify(ITEM) } }),
    )
    expect(ok.ok).toBe(true)
    expect(brokerStatus(ENV).lastError).toBeNull()
  })
})

describe('getCredential', () => {
  it('returns the real credential to an internal caller', async () => {
    const credential = await getCredential(
      `vaultwarden://item/${ITEM_ID}`,
      ENV,
      fakeRunner({ unlock: { stdout: SESSION }, get: { stdout: JSON.stringify(ITEM) } }),
    )
    expect(credential).toEqual({
      username: 'buyer@example.com',
      password: 'portal-password',
      totp: 'otpauth://totp/bidfood?secret=ABC',
      notes: 'account 12345',
    })
  })

  it('fails closed when the broker is disabled', async () => {
    const error = await failureOf(getCredential(`vaultwarden://item/${ITEM_ID}`, {}))
    expect(error.code).toBe('BROKER_DISABLED')
    expect(brokerStatus({}).lastError?.code).toBe('BROKER_DISABLED')
  })
})

describe('brokerStatus', () => {
  it('reports the flag, configuration, missing names and the server URL', () => {
    expect(brokerStatus({})).toMatchObject({
      mode: 'none',
      configured: false,
      missing: [],
      serverUrl: null,
      lastError: null,
    })
    expect(brokerStatus({ ...ENV, VAULTWARDEN_URL: 'https://vault.internal/' })).toMatchObject({
      mode: 'vaultwarden',
      configured: true,
      missing: [],
      serverUrl: 'https://vault.internal',
      lastError: null,
    })
    expect(brokerStatus({ ...ENV, BW_PASSWORD: '' })).toMatchObject({
      mode: 'vaultwarden',
      configured: false,
      missing: ['BW_PASSWORD'],
    })
    expect(brokerStatus({ ...ENV, AUTOMATION_SECRET_BROKER: 'nope' }).mode).toBe('invalid')
  })

  it('never includes a secret value', () => {
    const serialised = JSON.stringify(brokerStatus(ENV))
    expect(serialised).not.toContain(ENV.BW_PASSWORD)
    expect(serialised).not.toContain(ENV.BW_CLIENTSECRET)
    expect(serialised).not.toContain(ENV.BW_CLIENTID)
  })
})
