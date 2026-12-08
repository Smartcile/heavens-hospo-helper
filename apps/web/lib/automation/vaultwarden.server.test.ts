import { afterEach, describe, expect, it } from 'vitest'
import { SecretBrokerError } from './secret-broker'
import {
  createVaultwardenBroker,
  parseSessionKey,
  type BwRunResult,
  type BwRunner,
} from './vaultwarden.server'

const ITEM_ID = '2f4d6c1e-8a3b-4c5d-9e0f-1a2b3c4d5e6f'
const SESSION = 'bw-session-key-0123456789abcdef'
const ITEM = {
  id: ITEM_ID,
  name: 'BIDFOOD PORTAL',
  notes: 'account 12345',
  login: { username: 'buyer@example.com', password: 'portal-password', totp: 'otpauth://totp/x' },
}

const OPTIONS = {
  url: 'https://vault.internal',
  clientId: 'user.abc',
  clientSecret: 'client-secret-123',
  password: 'master-password-123',
}

type StepOverride = Partial<BwRunResult>

interface RunnerOverrides {
  config?: StepOverride
  login?: StepOverride
  unlock?: StepOverride
  list?: StepOverride
  get?: StepOverride
  lock?: StepOverride
}

function makeRunner(overrides: RunnerOverrides = {}) {
  const calls: string[][] = []
  const envs: NodeJS.ProcessEnv[] = []
  const run: BwRunner = async (args, options) => {
    calls.push(args)
    envs.push(options.env)
    const key = args[0]
    const override =
      key === 'config'
        ? overrides.config
        : key === 'login'
          ? overrides.login
          : key === 'unlock'
            ? overrides.unlock
            : key === 'list'
              ? overrides.list
              : key === 'get'
                ? overrides.get
                : key === 'lock'
                  ? overrides.lock
                  : undefined
    return {
      code: 0,
      stdout: '',
      stderr: '',
      timedOut: false,
      failedToStart: false,
      ...override,
    }
  }
  return { run, calls, envs }
}

async function fail(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  const error = await promise.then(
    () => {
      throw new Error('EXPECTED A REJECTION')
    },
    (reason: unknown) => reason,
  )
  if (!(error instanceof SecretBrokerError)) throw error
  return { code: error.code, message: error.message }
}

afterEach(() => {
  delete process.env.BW_SESSION
})

describe('Vaultwarden broker', () => {
  it('logs in, unlocks and reads an item by id with a fresh temp appdata dir', async () => {
    const { run, calls, envs } = makeRunner({
      unlock: { stdout: SESSION },
      get: { stdout: JSON.stringify(ITEM) },
    })

    const credential = await createVaultwardenBroker({ ...OPTIONS, run }).getCredential(
      `vaultwarden://item/${ITEM_ID}`,
    )

    expect(credential).toEqual({
      username: 'buyer@example.com',
      password: 'portal-password',
      totp: 'otpauth://totp/x',
      notes: 'account 12345',
    })
    expect(calls).toEqual([
      ['config', 'server', 'https://vault.internal'],
      ['login', '--apikey'],
      ['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'],
      ['get', 'item', ITEM_ID, '--session', SESSION],
      ['lock'],
    ])
    expect(envs[0].BITWARDENCLI_APPDATA_DIR).toBeTruthy()
    expect(envs[0].BW_PASSWORD).toBe(OPTIONS.password)
    expect(envs[0].BW_SESSION).toBeUndefined()
  })

  it('never inherits an ambient BW_SESSION', async () => {
    process.env.BW_SESSION = 'ambient-session-must-not-be-used'
    const { run, envs } = makeRunner({
      unlock: { stdout: SESSION },
      get: { stdout: JSON.stringify(ITEM) },
    })

    await createVaultwardenBroker({ ...OPTIONS, run }).getCredential(
      `vaultwarden://item/${ITEM_ID}`,
    )

    for (const env of envs) expect(env.BW_SESSION).toBeUndefined()
  })

  it('searches by exact item name before reading it', async () => {
    const { run, calls } = makeRunner({
      unlock: { stdout: SESSION },
      list: {
        stdout: JSON.stringify([
          { id: 'other-id', name: 'BIDFOOD PORTAL OLD' },
          { id: ITEM_ID, name: 'Bidfood Portal' },
        ]),
      },
      get: { stdout: JSON.stringify(ITEM) },
    })

    const credential = await createVaultwardenBroker({ ...OPTIONS, run }).getCredential(
      'vaultwarden://item/Bidfood%20Portal',
    )

    expect(credential.username).toBe('buyer@example.com')
    expect(calls[3]).toEqual(['list', 'items', '--search', 'Bidfood Portal', '--session', SESSION])
    expect(calls[4]).toEqual(['get', 'item', ITEM_ID, '--session', SESSION])
    expect(calls[5]).toEqual(['lock'])
  })

  it('reports a missing item instead of matching a similar name', async () => {
    const { run } = makeRunner({
      unlock: { stdout: SESSION },
      list: { stdout: JSON.stringify([{ id: 'x', name: 'BIDFOOD PORTAL OLD' }]) },
    })

    const result = await fail(
      createVaultwardenBroker({ ...OPTIONS, run }).getCredential(
        'vaultwarden://item/Bidfood Portal',
      ),
    )
    expect(result.code).toBe('SECRET_NOT_FOUND')
  })

  it('reports an ambiguous name rather than guessing', async () => {
    const { run, calls } = makeRunner({
      unlock: { stdout: SESSION },
      list: {
        stdout: JSON.stringify([
          { id: 'a', name: 'BIDFOOD' },
          { id: 'b', name: 'bidfood' },
        ]),
      },
    })

    const result = await fail(
      createVaultwardenBroker({ ...OPTIONS, run }).getCredential('vaultwarden://item/BIDFOOD'),
    )
    expect(result.code).toBe('SECRET_AMBIGUOUS')
    expect(calls.some((args) => args[0] === 'get')).toBe(false)
    expect(calls[calls.length - 1]).toEqual(['lock'])
  })

  it('maps a missing id to not found', async () => {
    const { run } = makeRunner({
      unlock: { stdout: SESSION },
      get: { code: 1, stderr: 'Not found.' },
    })

    const result = await fail(
      createVaultwardenBroker({ ...OPTIONS, run }).getCredential(`vaultwarden://item/${ITEM_ID}`),
    )
    expect(result.code).toBe('SECRET_NOT_FOUND')
  })

  it('fails an unlock without a session and never reads an item', async () => {
    const { run, calls } = makeRunner({
      unlock: { code: 1, stderr: 'Invalid master password.' },
    })

    const result = await fail(
      createVaultwardenBroker({ ...OPTIONS, run }).getCredential(`vaultwarden://item/${ITEM_ID}`),
    )
    expect(result.code).toBe('VAULT_UNLOCK_FAILED')
    expect(result.message).toContain('Invalid master password.')
    expect(calls.some((args) => args[0] === 'get')).toBe(false)
  })

  it('reports a two-step login it cannot complete unattended', async () => {
    const { run } = makeRunner({
      login: { code: 1, stderr: 'Two-step login is required to continue.' },
    })

    const result = await fail(
      createVaultwardenBroker({ ...OPTIONS, run }).getCredential(`vaultwarden://item/${ITEM_ID}`),
    )
    expect(result.code).toBe('TOTP_REQUIRED')
  })

  it('reports a missing BW binary as unavailable', async () => {
    const { run } = makeRunner({ config: { code: null, failedToStart: true } })

    const result = await fail(
      createVaultwardenBroker({ ...OPTIONS, run }).getCredential(`vaultwarden://item/${ITEM_ID}`),
    )
    expect(result.code).toBe('VAULT_UNAVAILABLE')
    expect(result.message).toContain('COULD NOT RUN THE BW CLI')
  })

  it('reports an unreachable vault as unavailable before trying to log in', async () => {
    const { run, calls } = makeRunner({
      config: { code: 1, stderr: 'getaddrinfo ENOTFOUND vault.internal' },
    })

    const result = await fail(
      createVaultwardenBroker({ ...OPTIONS, run }).getCredential(`vaultwarden://item/${ITEM_ID}`),
    )
    expect(result.code).toBe('VAULT_UNAVAILABLE')
    expect(result.message).toContain('ENOTFOUND')
    expect(calls.map((args) => args[0])).toEqual(['config'])
  })

  it('reports a vault timeout as unavailable', async () => {
    const { run, calls } = makeRunner({ config: { code: null, timedOut: true } })

    const result = await fail(
      createVaultwardenBroker({ ...OPTIONS, run }).getCredential(`vaultwarden://item/${ITEM_ID}`),
    )
    expect(result.code).toBe('VAULT_UNAVAILABLE')
    expect(result.message).toContain('TIMED OUT')
    expect(calls).toHaveLength(1)
  })

  it('redacts known secrets from CLI failure text', async () => {
    const { run } = makeRunner({
      login: {
        code: 1,
        stderr: `could not sign in with client secret ${OPTIONS.clientSecret} / ${OPTIONS.password}`,
      },
    })

    const result = await fail(
      createVaultwardenBroker({ ...OPTIONS, run }).getCredential(`vaultwarden://item/${ITEM_ID}`),
    )
    expect(result.code).toBe('VAULT_UNAVAILABLE')
    expect(result.message).toContain('[REDACTED]')
    expect(result.message).not.toContain(OPTIONS.clientSecret)
    expect(result.message).not.toContain(OPTIONS.password)
  })

  it('replaces a rejected runner promise instead of forwarding its message', async () => {
    const run: BwRunner = async () => {
      throw new Error(`spawn failed with password ${OPTIONS.password}`)
    }

    const result = await fail(
      createVaultwardenBroker({ ...OPTIONS, run }).getCredential(`vaultwarden://item/${ITEM_ID}`),
    )
    expect(result.code).toBe('VAULT_UNAVAILABLE')
    expect(result.message).not.toContain(OPTIONS.password)
  })

  it('rejects an invalid reference before running the CLI', async () => {
    const { run, calls } = makeRunner()

    const result = await fail(
      createVaultwardenBroker({ ...OPTIONS, run }).getCredential('https://example.com/secret'),
    )
    expect(result.code).toBe('INVALID_SECRET_REF')
    expect(calls).toHaveLength(0)
  })

  it('still locks when reading the item fails', async () => {
    const { run, calls } = makeRunner({
      unlock: { stdout: SESSION },
      get: { code: 1, stderr: 'network error' },
    })

    await fail(
      createVaultwardenBroker({ ...OPTIONS, run }).getCredential(`vaultwarden://item/${ITEM_ID}`),
    )
    expect(calls[calls.length - 1]).toEqual(['lock'])
  })
})

describe('parseSessionKey', () => {
  it('accepts a raw session key and a BW_SESSION line, with or without ANSI colour', () => {
    expect(parseSessionKey(SESSION)).toBe(SESSION)
    expect(parseSessionKey(`\u001b[32m${SESSION}\u001b[0m\n`)).toBe(SESSION)
    expect(parseSessionKey(`Your vault is now unlocked!\nBW_SESSION="${SESSION}"`)).toBe(SESSION)
  })

  it('rejects missing or implausible output', () => {
    expect(() => parseSessionKey('')).toThrow(SecretBrokerError)
    expect(() => parseSessionKey('done')).toThrow(SecretBrokerError)
    expect(() => parseSessionKey(`two words ${SESSION}`)).toThrow(SecretBrokerError)
    try {
      parseSessionKey('')
    } catch (error) {
      expect((error as SecretBrokerError).code).toBe('VAULT_UNLOCK_FAILED')
    }
  })
})
