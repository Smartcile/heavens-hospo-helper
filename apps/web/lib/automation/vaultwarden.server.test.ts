import { afterEach, describe, expect, it } from 'vitest'
import { SecretBrokerError } from './secret-broker'
import {
  createVaultwardenBroker,
  parseSessionKey,
  toRunResult,
  type BwEnv,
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
  const envs: BwEnv[] = []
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
      outputOverflow: false,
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
  delete process.env.DATABASE_URL
  delete process.env.NEXTAUTH_SECRET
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
      ['get', 'item', ITEM_ID],
      ['lock'],
    ])
    // Session key travels in the child env, never in argv.
    expect(calls.flat()).not.toContain(SESSION)
    expect(envs[3].BW_SESSION).toBe(SESSION)
    expect(envs[0].BITWARDENCLI_APPDATA_DIR).toBeTruthy()
    expect(envs[0].BW_PASSWORD).toBe(OPTIONS.password)
    expect(envs[0].BW_SESSION).toBeUndefined()
  })

  it('passes only a minimal env to the CLI', async () => {
    process.env.DATABASE_URL = 'postgresql://user:secret@db/hospo'
    process.env.NEXTAUTH_SECRET = 'nextauth-secret'
    const { run, envs } = makeRunner({
      unlock: { stdout: SESSION },
      get: { stdout: JSON.stringify(ITEM) },
    })

    await createVaultwardenBroker({ ...OPTIONS, run }).getCredential(
      `vaultwarden://item/${ITEM_ID}`,
    )

    for (const env of envs) {
      expect(env.DATABASE_URL).toBeUndefined()
      expect(env.NEXTAUTH_SECRET).toBeUndefined()
      expect(env.PATH).toBe(process.env.PATH)
      expect(env.HOME).toBeTruthy()
      expect(env.BITWARDENCLI_APPDATA_DIR).toBeTruthy()
      expect(env.BW_CLIENTID).toBe(OPTIONS.clientId)
      expect(env.BW_CLIENTSECRET).toBe(OPTIONS.clientSecret)
      expect(env.BW_PASSWORD).toBe(OPTIONS.password)
    }
  })

  it('never inherits an ambient BW_SESSION', async () => {
    process.env.BW_SESSION = 'ambient-session-must-not-be-used'
    const { run, calls, envs } = makeRunner({
      unlock: { stdout: SESSION },
      get: { stdout: JSON.stringify(ITEM) },
    })

    await createVaultwardenBroker({ ...OPTIONS, run }).getCredential(
      `vaultwarden://item/${ITEM_ID}`,
    )

    expect(envs[0].BW_SESSION).toBeUndefined()
    expect(envs[1].BW_SESSION).toBeUndefined()
    expect(envs[2].BW_SESSION).toBeUndefined()
    expect(calls.flat()).not.toContain('ambient-session-must-not-be-used')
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
    expect(calls[3]).toEqual(['list', 'items', '--search', 'Bidfood Portal'])
    expect(calls[4]).toEqual(['get', 'item', ITEM_ID])
    expect(calls[5]).toEqual(['lock'])
    expect(calls.flat()).not.toContain(SESSION)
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

  it('never echoes item JSON left on stdout by a failed read', async () => {
    const { run } = makeRunner({
      unlock: { stdout: SESSION },
      get: { code: 1, stdout: JSON.stringify(ITEM), stderr: 'could not read item' },
    })

    const result = await fail(
      createVaultwardenBroker({ ...OPTIONS, run }).getCredential(`vaultwarden://item/${ITEM_ID}`),
    )
    expect(result.message).toContain('could not read item')
    expect(result.message).not.toContain('portal-password')
    expect(result.message).not.toContain('buyer@example.com')
    expect(result.message).not.toContain('account 12345')
  })

  it('reports a buffer overflow as a bounded-output failure, not a missing CLI', async () => {
    const { run } = makeRunner({
      unlock: { stdout: SESSION },
      get: { code: null, outputOverflow: true },
    })

    const result = await fail(
      createVaultwardenBroker({ ...OPTIONS, run }).getCredential(`vaultwarden://item/${ITEM_ID}`),
    )
    expect(result.code).toBe('VAULT_UNAVAILABLE')
    expect(result.message).toContain('BUFFER LIMIT')
    expect(result.message).not.toContain('INSTALLED')
  })

  it('serialises overlapping lookups so CLI calls never interleave', async () => {
    const events: string[] = []
    const scripted = (label: string): BwRunner => async (args) => {
      events.push(`${label}:start:${args[0]}`)
      await new Promise((resolve) => setTimeout(resolve, 5))
      events.push(`${label}:end:${args[0]}`)
      const stdout =
        args[0] === 'unlock' ? SESSION : args[0] === 'get' ? JSON.stringify(ITEM) : ''
      return {
        code: 0,
        stdout,
        stderr: '',
        timedOut: false,
        failedToStart: false,
        outputOverflow: false,
      }
    }

    const first = createVaultwardenBroker({ ...OPTIONS, run: scripted('A') })
    const second = createVaultwardenBroker({ ...OPTIONS, run: scripted('B') })
    await Promise.all([
      first.getCredential(`vaultwarden://item/${ITEM_ID}`),
      second.getCredential(`vaultwarden://item/${ITEM_ID}`),
    ])

    const lastA = events.reduce((last, event, index) => (event === 'A:end:lock' ? index : last), -1)
    const firstB = events.findIndex((event) => event.startsWith('B:start:'))
    expect(lastA).toBeGreaterThan(-1)
    expect(firstB).toBeGreaterThan(lastA)
    expect(events.filter((event) => event === 'A:start:config')).toHaveLength(1)
    expect(events.filter((event) => event === 'B:start:config')).toHaveLength(1)
  })
})

describe('toRunResult', () => {
  it('maps a maxBuffer overflow to outputOverflow, not a missing CLI', () => {
    const result = toRunResult({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }, '', '')
    expect(result.outputOverflow).toBe(true)
    expect(result.failedToStart).toBe(false)
    expect(result.code).toBeNull()
  })

  it('maps ENOENT to a missing CLI and ETIMEDOUT to a timeout', () => {
    expect(toRunResult({ code: 'ENOENT' }, '', '').failedToStart).toBe(true)
    const timeout = toRunResult({ code: 'ETIMEDOUT', killed: true }, '', '')
    expect(timeout.timedOut).toBe(true)
    expect(timeout.failedToStart).toBe(false)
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
