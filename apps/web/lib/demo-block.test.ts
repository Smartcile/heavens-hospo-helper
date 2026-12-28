import { describe, it, expect } from 'vitest'
import { shouldBlockDemoWrite, type DemoBlockToken } from '@/lib/demo-block'

describe('shouldBlockDemoWrite', () => {
  const demoRegular: DemoBlockToken = { venueIsDemo: true, systemAccess: false }
  const demoAdmin: DemoBlockToken = { venueIsDemo: true, systemAccess: true }
  const normalRegular: DemoBlockToken = { venueIsDemo: false, systemAccess: false }
  const normalAdmin: DemoBlockToken = { venueIsDemo: false, systemAccess: true }

  it('blocks writes on /api/admin for a demo venue without system access', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(shouldBlockDemoWrite('/api/admin/tasks', method, demoRegular)).toBe(true)
    }
  })

  it('allows GET on /api/admin for a demo venue without system access', () => {
    expect(shouldBlockDemoWrite('/api/admin/tasks', 'GET', demoRegular)).toBe(false)
  })

  it('allows writes for a demo venue with system access', () => {
    expect(shouldBlockDemoWrite('/api/admin/tasks', 'POST', demoAdmin)).toBe(false)
    expect(shouldBlockDemoWrite('/api/admin/staff/abc', 'PUT', demoAdmin)).toBe(false)
    expect(shouldBlockDemoWrite('/api/admin/tasks/abc', 'DELETE', demoAdmin)).toBe(false)
  })

  it('allows normal venues regardless of system access', () => {
    expect(shouldBlockDemoWrite('/api/admin/tasks', 'POST', normalRegular)).toBe(false)
    expect(shouldBlockDemoWrite('/api/admin/tasks', 'POST', normalAdmin)).toBe(false)
  })

  it('allows non-admin API paths, admin pages and missing tokens', () => {
    expect(shouldBlockDemoWrite('/api/worker/tasks', 'POST', demoRegular)).toBe(false)
    expect(shouldBlockDemoWrite('/admin/settings', 'POST', demoRegular)).toBe(false)
    expect(shouldBlockDemoWrite('/api/admin/tasks', 'POST', null)).toBe(false)
    expect(shouldBlockDemoWrite('/api/admin/tasks', 'POST', {})).toBe(false)
  })
})
