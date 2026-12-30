import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  params: new URLSearchParams(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
  useSearchParams: () => mocks.params,
}))

import { TrainingClient } from '@/components/admin/TrainingClient'

const props = { role: 'ADMIN', sessionVenueId: 'v-home' }

// The menu builder's shortcut lands on ?tab=playbook&menu=<id>; GuidesClient
// needs the venue + link-targets payload (with that MENU) before it can consume it.
function mockMenuFlowFetch() {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input)
    const res = (data: unknown) => ({ ok: true, status: 200, json: async () => data } as Response)
    if (url === '/api/admin/venues') return res([{ id: 'v1', name: 'TEST VENUE' }])
    if (url.startsWith('/api/admin/guides/link-targets')) {
      return res({
        ITEM: [], TASK: [], CHECKLIST: [], GUIDE: [], SECTION: [], RECIPE: [],
        MENU_ITEM: [], MENU: [{ value: 'menu1', label: 'TAP BEER', itemIds: [] }],
      })
    }
    return res([])
  })
}

describe('TrainingClient', () => {
  beforeEach(() => {
    mocks.push.mockClear()
    mocks.replace.mockClear()
    mocks.params = new URLSearchParams()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation(async () => {
      return { ok: true, json: async () => [] } as Response
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders the tab labels', () => {
    render(<TrainingClient {...props} />)
    for (const label of ['PLAYBOOK', 'TEMPLATES', 'PATHWAYS', 'STATUS']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy()
    }
  })

  it('defaults to the PLAYBOOK tab', async () => {
    render(<TrainingClient {...props} />)
    expect(await screen.findByText('PLAYBOOK GUIDES')).toBeTruthy()
  })

  it('switching tabs pushes the training URL', async () => {
    render(<TrainingClient {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'PATHWAYS' }))
    expect(mocks.push).toHaveBeenCalledWith('/admin/training?tab=pathways', { scroll: false })
  })

  it('mounts the PATHWAYS tab from the URL', async () => {
    mocks.params = new URLSearchParams('tab=pathways')
    render(<TrainingClient {...props} />)
    expect((await screen.findAllByText('PATHWAYS')).length).toBeGreaterThan(0)
  })

  it('navigates to and mounts the TEMPLATES tab', async () => {
    render(<TrainingClient {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'TEMPLATES' }))
    expect(mocks.push).toHaveBeenCalledWith('/admin/training?tab=templates', { scroll: false })
  })

  it('mounts the TEMPLATES index from the URL', async () => {
    mocks.params = new URLSearchParams('tab=templates')
    render(<TrainingClient {...props} />)
    expect(await screen.findByText('GUIDE TEMPLATES (0)')).toBeTruthy()
  })

  // REFERENCE TABLE → lands on ?menu=<id>; the shortcut is consumed once and
  // the param is stripped so a save/reload cannot reopen the popup.
  it('consumes ?menu= and strips it from the URL', async () => {
    mocks.params = new URLSearchParams('tab=playbook&menu=menu1')
    mockMenuFlowFetch()

    render(<TrainingClient {...props} />)

    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith('/admin/training?tab=playbook', { scroll: false }),
    )
  })

  it('shows the read-only notice instead of prefilling without create access', async () => {
    mocks.params = new URLSearchParams('tab=playbook&menu=menu1')
    mockMenuFlowFetch()

    render(<TrainingClient {...props} canCreateGuides={false} />)

    await waitFor(() => expect(screen.getByText('NO REFERENCE TABLE')).toBeTruthy())
    expect(mocks.replace).toHaveBeenCalledWith('/admin/training?tab=playbook', { scroll: false })
  })
})
