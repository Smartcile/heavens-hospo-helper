// Vaultwarden implementation of the automation secret broker (#231 Phase B).
//
// Strategy: one short-lived `bw` CLI session per credential lookup.
//
//   bw config server <url>                    (pin the self-hosted server)
//   bw login --apikey                         (BW_CLIENTID / BW_CLIENTSECRET)
//   bw unlock --passwordenv BW_PASSWORD       (API key alone cannot decrypt)
//   bw get item <id> --session <key>          (or exact name search first)
//   bw lock                                   (always, in finally)
//
// There is deliberately no cache: every lookup reads the current vault, so a
// rotated credential takes effect on the next run. The session key exists only
// in this process's memory. The CLI writes its encrypted state to a fresh
// temporary appdata directory per lookup, which is removed afterwards, so no
// account or session state survives a restart or leaks between runs.
//
// `bw` stderr can quote the master password back on some failures. All failure
// text is ANSI-stripped, capped and redacted against every secret we know
// before it can reach an error, log or API response.

import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  SecretBrokerError,
  parseSecretRef,
  parseVaultItem,
  redactSecrets,
  stripAnsi,
  toSecretBrokerError,
  type ParsedSecretRef,
  type SecretBroker,
  type VaultCredential,
} from './secret-broker'

export const BW_COMMAND = 'bw'
export const BW_TIMEOUT_MS = 20_000

const MAX_DETAIL_LENGTH = 200

export interface BwRunOptions {
  env: NodeJS.ProcessEnv
  timeoutMs: number
}

export interface BwRunResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  /** True when the binary could not be started at all (ENOENT/EACCES…). */
  failedToStart: boolean
}

/** Injectable seam: tests replace the real child process with a fake CLI. */
export type BwRunner = (args: string[], options: BwRunOptions) => Promise<BwRunResult>

interface ExecFailure {
  code?: number | string | null
  killed?: boolean
}

function toRunResult(
  error: ExecFailure | null,
  stdout: string | Buffer,
  stderr: string | Buffer,
): BwRunResult {
  const timedOut = Boolean(error && (error.killed === true || error.code === 'ETIMEDOUT'))
  // A string `code` is a spawn failure (ENOENT/EACCES…); a non-zero exit is a
  // number (or null when killed).
  const failedToStart = Boolean(error && typeof error.code === 'string')
  const code = error ? (typeof error.code === 'number' ? error.code : null) : 0
  return {
    code,
    stdout: String(stdout ?? ''),
    stderr: String(stderr ?? ''),
    timedOut,
    failedToStart,
  }
}

/** Default runner: the pinned `bw` binary from PATH, with a hard timeout. */
export const defaultBwRunner: BwRunner = (args, options) =>
  new Promise((resolve) => {
    execFile(
      BW_COMMAND,
      args,
      {
        env: options.env,
        timeout: options.timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        resolve(toRunResult(error as unknown as ExecFailure | null, stdout, stderr))
      },
    )
  })

function isVaultItemId(target: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target)
}

/**
 * `bw unlock --raw` prints the session key alone; older builds print a
 * `BW_SESSION="…"` line. Accept both, reject anything that does not look like a
 * session key rather than continuing with an empty session.
 */
export function parseSessionKey(output: string): string {
  const cleaned = stripAnsi(output)
  const explicit = cleaned.match(/BW_SESSION="([^"]+)"/)
  const candidate =
    explicit?.[1]?.trim() ??
    cleaned
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .pop() ??
    ''
  if (!candidate || candidate.length < 16 || /\s/.test(candidate)) {
    throw new SecretBrokerError('VAULT_UNLOCK_FAILED', 'VAULT UNLOCK DID NOT RETURN A SESSION KEY')
  }
  return candidate
}

type BwStep = 'CONFIG' | 'LOGIN' | 'UNLOCK' | 'SEARCH' | 'READ'

function classifyFailure(
  step: BwStep,
  result: BwRunResult,
  secrets: readonly string[],
): SecretBrokerError {
  if (result.failedToStart) {
    return new SecretBrokerError(
      'VAULT_UNAVAILABLE',
      'COULD NOT RUN THE BW CLI — IS IT INSTALLED IN THIS IMAGE?',
    )
  }
  if (result.timedOut) {
    return new SecretBrokerError('VAULT_UNAVAILABLE', `${step} TIMED OUT — VAULTWARDEN DID NOT RESPOND`)
  }
  const combined = `${result.stderr}\n${result.stdout}`
  const lower = stripAnsi(combined).toLowerCase()
  if (/two.?step|two.?factor|verification code|authenticator/.test(lower)) {
    return new SecretBrokerError(
      'TOTP_REQUIRED',
      `${step} REQUIRES A TWO-STEP LOGIN THAT CANNOT BE COMPLETED UNATTENDED`,
    )
  }
  const detail = redactSecrets(combined.replace(/\s+/g, ' ').trim(), secrets).slice(
    0,
    MAX_DETAIL_LENGTH,
  )
  const code = step === 'UNLOCK' ? 'VAULT_UNLOCK_FAILED' : 'VAULT_UNAVAILABLE'
  return new SecretBrokerError(code, detail ? `${step} FAILED — ${detail}` : `${step} FAILED`)
}

function itemReadFailure(result: BwRunResult, secrets: readonly string[]): SecretBrokerError {
  if (result.timedOut) return classifyFailure('READ', result, secrets)
  const text = `${result.stderr} ${result.stdout}`.toLowerCase()
  if (/not found|no item|does not exist|invalid id/.test(text)) {
    return new SecretBrokerError('SECRET_NOT_FOUND', 'VAULT ITEM WAS NOT FOUND')
  }
  return classifyFailure('READ', result, secrets)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new SecretBrokerError('VAULT_UNAVAILABLE', 'VAULT RESPONSE WAS NOT VALID JSON')
  }
}

interface BwContext {
  run: BwRunner
  timeoutMs: number
  env: NodeJS.ProcessEnv
}

async function execBw(context: BwContext, args: string[]): Promise<BwRunResult> {
  try {
    return await context.run(args, { env: context.env, timeoutMs: context.timeoutMs })
  } catch {
    // The rejection message could contain anything — never pass it through.
    throw new SecretBrokerError(
      'VAULT_UNAVAILABLE',
      'COULD NOT RUN THE BW CLI — IS IT INSTALLED IN THIS IMAGE?',
    )
  }
}

async function readItem(
  context: BwContext,
  ref: ParsedSecretRef,
  session: string,
  secrets: readonly string[],
): Promise<unknown> {
  if (isVaultItemId(ref.target)) {
    const result = await execBw(context, ['get', 'item', ref.target, '--session', session])
    if (result.code !== 0) throw itemReadFailure(result, secrets)
    return parseJson(result.stdout)
  }

  const list = await execBw(context, ['list', 'items', '--search', ref.target, '--session', session])
  if (list.code !== 0) throw classifyFailure('SEARCH', list, secrets)

  const parsed = parseJson(list.stdout)
  if (!Array.isArray(parsed)) {
    throw new SecretBrokerError('VAULT_UNAVAILABLE', 'VAULT SEARCH RESPONSE WAS NOT A LIST')
  }

  const wanted = ref.target.trim().toLowerCase()
  const matches = parsed.filter((entry): entry is Record<string, unknown> => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
    const record = entry as Record<string, unknown>
    return typeof record.name === 'string' && record.name.trim().toLowerCase() === wanted
  })
  if (matches.length === 0) {
    throw new SecretBrokerError('SECRET_NOT_FOUND', 'NO VAULT ITEM WITH THAT NAME WAS FOUND')
  }
  if (matches.length > 1) {
    throw new SecretBrokerError(
      'SECRET_AMBIGUOUS',
      `VAULT ITEM NAME MATCHES ${matches.length} ITEMS — REFERENCE THE ITEM BY ID`,
    )
  }

  const id = matches[0].id
  if (typeof id !== 'string' || !id) {
    throw new SecretBrokerError('VAULT_UNAVAILABLE', 'VAULT SEARCH RETURNED AN ITEM WITHOUT AN ID')
  }
  const result = await execBw(context, ['get', 'item', id, '--session', session])
  if (result.code !== 0) throw itemReadFailure(result, secrets)
  return parseJson(result.stdout)
}

// One bw session at a time: the vault enforces login rate limits, and a burst
// of concurrent unlocks is a good way to get a machine account throttled.
let queue: Promise<unknown> = Promise.resolve()

function serialise<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task)
  queue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

export interface VaultwardenBrokerOptions {
  url: string
  clientId: string
  clientSecret: string
  password: string
  run?: BwRunner
  timeoutMs?: number
}

async function resolveCredential(
  options: VaultwardenBrokerOptions,
  run: BwRunner,
  timeoutMs: number,
  secretRef: string,
): Promise<VaultCredential> {
  // Validate the ref before touching the vault: a typo must not cost a login.
  const ref = parseSecretRef(secretRef)

  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hospo-bw-'))
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    BITWARDENCLI_APPDATA_DIR: dataDir,
    BW_CLIENTID: options.clientId,
    BW_CLIENTSECRET: options.clientSecret,
    BW_PASSWORD: options.password,
  }
  // Never inherit an ambient session from the host process.
  delete env.BW_SESSION

  const context: BwContext = { run, timeoutMs, env }
  const secrets: string[] = [options.clientId, options.clientSecret, options.password]
  let session: string | null = null

  try {
    const config = await execBw(context, ['config', 'server', options.url])
    if (config.code !== 0) throw classifyFailure('CONFIG', config, secrets)

    const login = await execBw(context, ['login', '--apikey'])
    if (login.code !== 0) throw classifyFailure('LOGIN', login, secrets)

    const unlock = await execBw(context, ['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'])
    if (unlock.code !== 0) throw classifyFailure('UNLOCK', unlock, secrets)
    session = parseSessionKey(unlock.stdout)
    secrets.push(session)

    const item = await readItem(context, ref, session, secrets)
    return parseVaultItem(item)
  } finally {
    if (session) {
      try {
        await execBw(context, ['lock'])
      } catch {
        // Best effort: the temporary appdata directory is removed below anyway.
      }
    }
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Build the Vaultwarden broker. The caller supplies the resolved config so the
 * broker never reads `process.env` itself (the server module owns env parsing).
 */
export function createVaultwardenBroker(options: VaultwardenBrokerOptions): SecretBroker {
  const run = options.run ?? defaultBwRunner
  const timeoutMs = options.timeoutMs ?? BW_TIMEOUT_MS

  return {
    mode: 'vaultwarden',
    getCredential: (secretRef) =>
      serialise(() =>
        resolveCredential(options, run, timeoutMs, secretRef).catch((error: unknown) => {
          throw toSecretBrokerError(error)
        }),
      ),
  }
}
