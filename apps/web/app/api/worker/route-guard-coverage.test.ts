import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  WORKER_INFRA_ROUTE_ALLOWLIST,
  WORKER_SELF_SCOPED_ROUTE_ALLOWLIST,
} from '@/lib/worker-route-guard'

const WORKER_API_ROOT = path.resolve(process.cwd(), 'app/api/worker')

function routeFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...routeFiles(full))
    else if (entry.name === 'route.ts') out.push(full)
  }
  return out
}

describe('worker route guard coverage (#450)', () => {
  const allowlist = new Set<string>(WORKER_INFRA_ROUTE_ALLOWLIST)
  const selfScoped = new Set<string>(WORKER_SELF_SCOPED_ROUTE_ALLOWLIST)
  const files = routeFiles(WORKER_API_ROOT).map((file) => ({
    file,
    relative: path.relative(WORKER_API_ROOT, file).replaceAll('\\', '/'),
    content: fs.readFileSync(file, 'utf8'),
  }))

  it('finds the worker routes', () => {
    expect(files.length).toBeGreaterThan(80)
  })

  it('every non-infrastructure worker route imports and calls requireWorkerKey', () => {
    const unguarded: string[] = []
    for (const { relative, content } of files) {
      if (allowlist.has(relative)) continue
      if (selfScoped.has(relative)) {
        if (!/workerStaffBreachAccess/.test(content)) unguarded.push(relative)
        continue
      }
      const importsGuard = /from ['"]@\/lib\/worker-route-guard['"]/.test(content)
      const callsGuard = /requireWorkerKey\s*\(/.test(content)
      if (!importsGuard || !callsGuard) unguarded.push(relative)
    }
    expect(unguarded).toEqual([])
  })

  it('self-scoped routes stay out of requireWorkerKey and enforce the breach resolver', () => {
    for (const { relative, content } of files) {
      if (!selfScoped.has(relative)) continue
      expect(content).toContain('workerStaffBreachAccess')
      expect(/requireWorkerKey/.test(content)).toBe(false)
    }
  })

  it('infrastructure routes stay unguarded (documented allowlist)', () => {
    const guarded: string[] = []
    for (const { relative, content } of files) {
      if (!allowlist.has(relative)) continue
      if (/requireWorkerKey/.test(content)) guarded.push(relative)
    }
    expect(guarded).toEqual([])
  })

  it('the allowlist contains only real route files', () => {
    const known = new Set(files.map((f) => f.relative))
    for (const allowed of allowlist) expect(known.has(allowed)).toBe(true)
    for (const allowed of selfScoped) expect(known.has(allowed)).toBe(true)
  })
})
