import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { GuidesClient } from '@/components/admin/GuidesClient'

const pdfMocks = vi.hoisted(() => ({ PdfViewerModal: vi.fn() }))

vi.mock('@/components/ui/PdfViewerModal', () => ({
  PdfViewerModal: (props: Record<string, unknown>) => {
    pdfMocks.PdfViewerModal(props)
    return null
  },
}))

vi.mock('@/lib/active-venue', () => ({ getActiveVenueId: () => 'v1' }))

const GUIDES = [
  {
    id: 'g1', title: 'FOOD SAFETY BASICS', description: null, category: 'FOOD SAFETY',
    venueId: 'v1', departmentId: null, status: 'PUBLISHED', isTracked: true,
    isOnboarding: true, requiresSignOff: false, legacyToolsNote: null,
    steps: [{ id: 's1', heading: null, content: 'Wash hands' }],
    taskGuides: [], audiences: [], department: null,
  },
  {
    id: 'g2', title: 'HOW TO READ THE FRIDGE TEMP LOG', description: null, category: 'BOH',
    venueId: 'v1', departmentId: null, status: 'DRAFT', isTracked: false,
    isOnboarding: false, requiresSignOff: false, legacyToolsNote: null,
    steps: [], taskGuides: [], audiences: [], department: null,
  },
]

// The single-guide GET resolves step links + adds image/video fields.
const RESOLVED_GUIDE = {
  ...GUIDES[0],
  guideType: 'HOW_TO',
  bodyHtml: '<p>Always sanitise.</p>',
  steps: [{ id: 's1', heading: null, content: 'Wash hands thoroughly', imageUrl: null, videoUrl: null, links: [] }],
}

// A save the server judged significant (and scheduleable), plus the preview the
// retraining prompt fetches on open.
function mockFetchWithRetrain(retrain: { significant: boolean; canSchedule: boolean; summaryText: string | null }) {
  return vi.fn((url: string, init?: RequestInit) => {
    const json = (data: unknown) => Promise.resolve({
      ok: true, status: 200,
      json: () => Promise.resolve(data),
      blob: () => Promise.resolve(new Blob(['pdf'], { type: 'application/pdf' })),
      headers: { get: () => null },
    })
    const u = String(url)
    if (u === '/api/admin/guides/g1/retrain') {
      return json({
        guideId: 'g1',
        guideTitle: 'FOOD SAFETY BASICS',
        guideStatus: 'PUBLISHED',
        isTracked: true,
        changeAt: '2026-11-01T00:00:00.000Z',
        applicable: 6,
        willAsk: 2,
        alreadyCompleted: 3,
        alreadyRequested: 1,
        canSchedule: retrain.canSchedule,
        blockedReason: null,
        canAssign: true,
      })
    }
    if (u === '/api/admin/guides/g1' && init?.method === 'PUT') return json({ ...RESOLVED_GUIDE, retrain })
    if (u === '/api/admin/guides/g1') return json(RESOLVED_GUIDE)
    if (u.startsWith('/api/admin/guides?') || u === '/api/admin/guides') return json(GUIDES)
    if (u.startsWith('/api/admin/guides/link-targets')) return json({ ITEM: [], TASK: [], CHECKLIST: [], GUIDE: [], SECTION: [], RECIPE: [] })
    if (u.startsWith('/api/admin/positions')) return json([])
    if (u.startsWith('/api/admin/departments')) return json([])
    if (u.startsWith('/api/admin/tasks')) return json([])
    if (u.startsWith('/api/admin/venues')) return json([{ id: 'v1', name: 'DEMO VENUE — AUCKLAND' }])
    return json(null)
  }) as unknown as typeof fetch
}

function mockFetch() {
  return vi.fn((url: string) => {
    const json = (data: unknown) => Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(data),
      blob: () => Promise.resolve(new Blob(['pdf'], { type: 'application/pdf' })),
      headers: { get: () => null },
    })
    const u = String(url)
    if (u === '/api/admin/guides/g1') return json(RESOLVED_GUIDE)
    if (u.startsWith('/api/admin/guides?') || u === '/api/admin/guides') return json(GUIDES)
    if (u.startsWith('/api/admin/guides/link-targets')) return json({ ITEM: [], TASK: [], CHECKLIST: [], GUIDE: [], SECTION: [], RECIPE: [] })
    if (u.startsWith('/api/admin/positions')) return json([])
    if (u.startsWith('/api/admin/departments')) return json([])
    if (u.startsWith('/api/admin/tasks')) return json([])
    if (u.startsWith('/api/admin/venues')) return json([{ id: 'v1', name: 'DEMO VENUE — AUCKLAND' }])
    return json(null)
  }) as unknown as typeof fetch
}

function cardFor(title: string): HTMLElement {
  return screen.getByText(title).closest('.bg-grey-dark') as HTMLElement
}

// One guide filed into WINE, one left unfiled.
const FOLDERS = [{ id: 'f1', name: 'WINE', venueId: 'v1', sortOrder: 0 }]
const FILED_GUIDES = [
  { ...GUIDES[0], folderId: 'f1' },
  { ...GUIDES[1], folderId: null },
]

function mockFetchWithFolders() {
  return vi.fn((url: string) => {
    const json = (data: unknown) => Promise.resolve({
      ok: true, status: 200,
      json: () => Promise.resolve(data),
      blob: () => Promise.resolve(new Blob(['pdf'], { type: 'application/pdf' })),
      headers: { get: () => null },
    })
    const u = String(url)
    if (u.startsWith('/api/admin/guide-folders')) return json(FOLDERS)
    if (u.startsWith('/api/admin/guides?') || u === '/api/admin/guides') return json(FILED_GUIDES)
    if (u.startsWith('/api/admin/guides/link-targets')) return json({ ITEM: [], TASK: [], CHECKLIST: [], GUIDE: [], SECTION: [], RECIPE: [] })
    if (u.startsWith('/api/admin/positions')) return json([])
    if (u.startsWith('/api/admin/departments')) return json([])
    if (u.startsWith('/api/admin/tasks')) return json([])
    if (u.startsWith('/api/admin/venues')) return json([{ id: 'v1', name: 'DEMO VENUE — AUCKLAND' }])
    return json(null)
  }) as unknown as typeof fetch
}

// A venue with one menu ("TAP BEER") holding two products.
function mockFetchWithMenu() {
  return vi.fn((url: string) => {
    const json = (data: unknown) => Promise.resolve({
      ok: true, status: 200,
      json: () => Promise.resolve(data),
      blob: () => Promise.resolve(new Blob(['pdf'], { type: 'application/pdf' })),
      headers: { get: () => null },
    })
    const u = String(url)
    if (u.startsWith('/api/admin/guides/link-targets')) {
      return json({
        ITEM: [], TASK: [], CHECKLIST: [], GUIDE: [], SECTION: [], RECIPE: [],
        MENU_ITEM: [
          { value: 'p1', label: 'ASAHI — $16.50', name: 'ASAHI', price: 16.5, description: null, imageUrl: null, dietaryInfo: null },
          { value: 'p2', label: 'PERONI — $16.50', name: 'PERONI', price: 16.5, description: null, imageUrl: null, dietaryInfo: null },
        ],
        MENU: [{ value: 'menu1', label: 'TAP BEER', itemIds: ['p1', 'p2'] }],
      })
    }
    if (u.startsWith('/api/admin/guides?') || u === '/api/admin/guides') return json(GUIDES)
    if (u.startsWith('/api/admin/positions')) return json([])
    if (u.startsWith('/api/admin/departments')) return json([])
    if (u.startsWith('/api/admin/tasks')) return json([])
    if (u.startsWith('/api/admin/venues')) return json([{ id: 'v1', name: 'DEMO VENUE — AUCKLAND' }])
    return json(null)
  }) as unknown as typeof fetch
}

function selectWithOptionValue(value: string): HTMLSelectElement | undefined {
  return [...document.querySelectorAll('select')].find((s) =>
    [...s.options].some((o) => o.value === value),
  ) as HTMLSelectElement | undefined
}

// A menu-linked PRODUCT_REFERENCE guide, for the REFERENCE TABLE → shortcut.
const TABLE_GUIDE = {
  id: 'g3', title: 'TAP BEER REFERENCE', description: null, category: 'BEVERAGE',
  guideType: 'PRODUCT_REFERENCE', bodyHtml: null, venueId: 'v1', departmentId: null,
  folderId: null, sourceMenuId: 'menu1', status: 'DRAFT', isTracked: false,
  isOnboarding: false, requiresSignOff: false, legacyToolsNote: null,
  steps: [], taskGuides: [], audiences: [], department: null,
  tableColumns: [{ key: 'item', label: 'ITEM', type: 'MENU_ITEM' }],
  tableRows: [], _count: { tableRows: 0 },
}

function mockFetchWithMenuTable() {
  const base = mockFetchWithMenu()
  return vi.fn((url: string) => {
    const u = String(url)
    if (u.startsWith('/api/admin/guides?') || u === '/api/admin/guides') {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([TABLE_GUIDE]) })
    }
    return base(url)
  }) as unknown as typeof fetch
}

describe('GuidesClient', () => {
  beforeEach(() => { globalThis.fetch = mockFetch(); pdfMocks.PdfViewerModal.mockReset() })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('lists guides with status badges', async () => {
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())
    expect(screen.getByText('HOW TO READ THE FRIDGE TEMP LOG')).toBeTruthy()
  })

  it('offers SUPPLIER INFO in the guide type dropdown', async () => {
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())

    fireEvent.click(screen.getByText('+ NEW GUIDE'))

    expect(screen.getByRole('option', { name: 'SUPPLIER INFO' })).toBeTruthy()
  })

  it('drops the legacy onboarding badge, controls and save payload', async () => {
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())

    // GUIDES[0] has isOnboarding: true — the card badge must no longer render.
    expect(screen.queryByText('ONBOARDING')).toBeNull()

    fireEvent.click(screen.getByText('+ NEW GUIDE'))
    expect(screen.queryByText('Auto-assign to department')).toBeNull()
    expect(screen.queryByText('PART OF ONBOARDING')).toBeNull()

    fireEvent.change(screen.getByPlaceholderText('HOW TO CLEAN THE COFFEE MACHINE'), {
      target: { value: 'NEW TIPS GUIDE' },
    })
    fireEvent.click(screen.getByText('SAVE GUIDE'))

    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      const post = calls.find(
        (c) => String(c[0]) === '/api/admin/guides' && (c[1] as RequestInit | undefined)?.method === 'POST',
      )
      expect(post).toBeTruthy()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body).not.toHaveProperty('departmentId')
      expect(body).not.toHaveProperty('isOnboarding')
    })
  })

  it('opens the single-guide PDF in the in-app viewer from a card', async () => {
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())

    fireEvent.click([...cardFor('FOOD SAFETY BASICS').querySelectorAll('button')].find((b) => b.textContent === '⬇ PDF')!)
    const target = (pdfMocks.PdfViewerModal.mock.calls.at(-1)?.[0] as { target?: { url: string; downloadUrl: string } }).target
    expect(target).toMatchObject({
      url: '/api/admin/guides/g1/pdf?inline=1',
      downloadUrl: '/api/admin/guides/g1/pdf',
    })
    expect(globalThis.fetch).not.toHaveBeenCalledWith('/api/admin/guides/g1/pdf')
  })

  it('bulk downloads the selected guides as one PDF', async () => {
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:fake'), revokeObjectURL: vi.fn() })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())

    fireEvent.click(screen.getByText('SELECT ALL'))
    expect(screen.getByText('⬇ PDF (2)')).toBeTruthy()
    fireEvent.click(screen.getByText('⬇ PDF (2)'))
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/admin/guides/pdf?ids=g1,g2&venueId=v1'))
  })

  it('opens the worker-style preview from a card', async () => {
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())

    fireEvent.click([...cardFor('FOOD SAFETY BASICS').querySelectorAll('button')].find((b) => b.textContent === 'VIEW')!)
    // The resolved step body only exists in the popup, not the card.
    await waitFor(() => expect(screen.getByText('Wash hands thoroughly')).toBeTruthy())
    expect(screen.getByText('Always sanitise.')).toBeTruthy()
  })

  it('groups guides into collapsible folders with an UNFILED bucket', async () => {
    globalThis.fetch = mockFetchWithFolders()
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText(/WINE/)).toBeTruthy())
    expect(screen.getByText(/UNFILED/)).toBeTruthy()

    // Both cards start visible under their folders.
    expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy()
    expect(screen.getByText('HOW TO READ THE FRIDGE TEMP LOG')).toBeTruthy()

    // Collapsing WINE hides its card but leaves the other folder alone.
    fireEvent.click(screen.getByText(/WINE/))
    await waitFor(() => expect(screen.queryByText('FOOD SAFETY BASICS')).toBeNull())
    expect(screen.getByText('HOW TO READ THE FRIDGE TEMP LOG')).toBeTruthy()
  })

  it('pulls a menu\'s products into the reference table on SYNC FROM MENU', async () => {
    globalThis.fetch = mockFetchWithMenu()
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())

    fireEvent.click(screen.getByText('+ NEW GUIDE'))

    // Switch the guide type to PRODUCT_REFERENCE (seeds the default columns).
    const typeSelect = selectWithOptionValue('PRODUCT_REFERENCE')!
    fireEvent.change(typeSelect, { target: { value: 'PRODUCT_REFERENCE' } })

    // The source menu arrives with the link-targets payload.
    await waitFor(() => expect(selectWithOptionValue('menu1')).toBeTruthy())
    fireEvent.change(selectWithOptionValue('menu1')!, { target: { value: 'menu1' } })

    fireEvent.click(screen.getByText('↻ SYNC FROM MENU'))

    // Both menu products become rows, drawn from the linked product.
    await waitFor(() => expect(screen.getByText('Items (2)')).toBeTruthy())
    expect(screen.getByText('ASAHI')).toBeTruthy()
    expect(screen.getByText('PERONI')).toBeTruthy()
  })

  // ?menu=<id> is the menu builder's REFERENCE TABLE → shortcut.
  it('opens the menu\'s existing reference table for ?menu=<id>', async () => {
    globalThis.fetch = mockFetchWithMenuTable()
    const onHandled = vi.fn()
    // VIEW is enough for an existing table — no CREATE grant needed.
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" initialMenuId="menu1" onInitialMenuHandled={onHandled} canCreateGuides={false} />)

    await waitFor(() => expect(screen.getByText('EDIT GUIDE')).toBeTruthy())
    expect(screen.getByPlaceholderText('HOW TO CLEAN THE COFFEE MACHINE')).toHaveValue('TAP BEER REFERENCE')
    await waitFor(() => expect(onHandled).toHaveBeenCalled())
  })

  it('starts a prefilled reference table when the menu has no table yet', async () => {
    globalThis.fetch = mockFetchWithMenu()
    const onHandled = vi.fn()
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" initialMenuId="menu1" onInitialMenuHandled={onHandled} />)

    await waitFor(() => expect(screen.getByText('NEW GUIDE')).toBeTruthy())
    expect(screen.getByPlaceholderText('HOW TO CLEAN THE COFFEE MACHINE')).toHaveValue('TAP BEER')
    // PRODUCT_REFERENCE is selected with the default columns and the menu's products.
    await waitFor(() => expect(screen.getByText('Items (2)')).toBeTruthy())
    expect(screen.getByText('ASAHI')).toBeTruthy()
    expect(screen.getByText('PERONI')).toBeTruthy()
    // The source menu is pinned, so re-sync and provenance keep pointing at it.
    expect(selectWithOptionValue('menu1')?.value).toBe('menu1')
    await waitFor(() => expect(onHandled).toHaveBeenCalled())

    fireEvent.click(screen.getByText('SAVE GUIDE'))
    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      const post = calls.find(
        (c) => String(c[0]) === '/api/admin/guides' && (c[1] as RequestInit | undefined)?.method === 'POST',
      )
      expect(post).toBeTruthy()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body).toMatchObject({ guideType: 'PRODUCT_REFERENCE', sourceMenuId: 'menu1', title: 'TAP BEER' })
      expect(body.rows.map((r: { menuItemId: string }) => r.menuItemId)).toEqual(['p1', 'p2'])
    })
  })

  it('explains a missing table instead of prefilling it without create access', async () => {
    globalThis.fetch = mockFetchWithMenu()
    const onHandled = vi.fn()
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" initialMenuId="menu1" onInitialMenuHandled={onHandled} canCreateGuides={false} />)

    await waitFor(() => expect(screen.getByText('NO REFERENCE TABLE')).toBeTruthy())
    expect(screen.getByText(/TAP BEER HAS NO REFERENCE TABLE YET/)).toBeTruthy()
    expect(screen.queryByText('SAVE GUIDE')).toBeNull()
    expect(screen.queryByText('NEW GUIDE')).toBeNull()
    await waitFor(() => expect(onHandled).toHaveBeenCalled())
  })

  it('files a guide into a folder when its card is dragged onto the folder', async () => {
    globalThis.fetch = mockFetchWithFolders()
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText(/UNFILED/)).toBeTruthy())

    const card = cardFor('HOW TO READ THE FRIDGE TEMP LOG')
    const target = document.querySelector('[data-folder-key="f1"]') as HTMLElement
    expect(target).toBeTruthy()

    const dataTransfer = {
      store: {} as Record<string, string>,
      setData(key: string, value: string) { this.store[key] = value },
      getData(key: string) { return this.store[key] ?? '' },
      dropEffect: '',
      effectAllowed: '',
    }

    fireEvent.dragStart(card, { dataTransfer })
    fireEvent.dragOver(target, { dataTransfer })
    fireEvent.drop(target, { dataTransfer })

    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      const put = calls.find(
        (c) =>
          (c[1] as RequestInit | undefined)?.method === 'PUT' &&
          String(c[0]).includes('/api/admin/guides/g2'),
      )
      expect(put).toBeTruthy()
      expect(JSON.parse((put![1] as RequestInit).body as string)).toMatchObject({ folderId: 'f1' })
    })
  })

  it('adds a step from the small button at the bottom of the steps list', async () => {
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())

    fireEvent.click(screen.getByText('+ NEW GUIDE'))
    expect(screen.getByText('STEP 1')).toBeTruthy()

    fireEvent.click(screen.getByText('+ ADD STEP'))
    expect(screen.getByText('STEP 2')).toBeTruthy()
  })

  // A guide created in this session must reach other guides' `+ LINK → GUIDE`
  // picker — the list is fetched on mount and must be refreshed after a save.
  it('refreshes the link-targets after a guide is saved', async () => {
    let linkCalls = 0
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      const json = (data: unknown) =>
        Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) } as Response)
      const u = String(url)
      if (u.startsWith('/api/admin/guides/link-targets')) {
        linkCalls += 1
        return json({ ITEM: [], TASK: [], CHECKLIST: [], GUIDE: [], SECTION: [], RECIPE: [] })
      }
      if (u === '/api/admin/guides' && (init?.method ?? 'GET') === 'POST') return json({ id: 'g3' })
      if (u.startsWith('/api/admin/guides')) return json(GUIDES)
      if (u.startsWith('/api/admin/guide-folders')) return json([])
      if (u.startsWith('/api/admin/positions')) return json([])
      if (u.startsWith('/api/admin/departments')) return json([])
      if (u.startsWith('/api/admin/tasks')) return json([])
      if (u.startsWith('/api/admin/venues')) return json([{ id: 'v1', name: 'DEMO VENUE — AUCKLAND' }])
      return json(null)
    }) as unknown as typeof fetch

    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())
    await waitFor(() => expect(linkCalls).toBeGreaterThan(0))
    const before = linkCalls

    fireEvent.click(screen.getByText('+ NEW GUIDE'))
    fireEvent.change(screen.getByPlaceholderText('HOW TO CLEAN THE COFFEE MACHINE'), {
      target: { value: 'NEW TIPS GUIDE' },
    })
    fireEvent.click(screen.getByText('SAVE GUIDE'))

    await waitFor(() => expect(linkCalls).toBeGreaterThan(before))
  })

  it('adds an "applies to" audience from the grouped picker, then hides it from the list', async () => {
    globalThis.fetch = vi.fn((url: string) => {
      const json = (data: unknown) =>
        Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) } as Response)
      const u = String(url)
      if (u.startsWith('/api/admin/departments')) return json([{ id: 'd1', name: 'BAR', venueId: 'v1' }])
      if (u.startsWith('/api/admin/guides/link-targets')) {
        return json({ ITEM: [], TASK: [], CHECKLIST: [], GUIDE: [], SECTION: [], RECIPE: [] })
      }
      if (u.startsWith('/api/admin/guides')) return json(GUIDES)
      if (u.startsWith('/api/admin/guide-folders')) return json([])
      if (u.startsWith('/api/admin/positions')) return json([])
      if (u.startsWith('/api/admin/tasks')) return json([])
      if (u.startsWith('/api/admin/venues')) return json([{ id: 'v1', name: 'DEMO VENUE — AUCKLAND' }])
      return json(null)
    }) as unknown as typeof fetch

    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())
    fireEvent.click(screen.getByText('+ NEW GUIDE'))

    const input = screen.getByPlaceholderText('+ ADD DEPARTMENT / SECTION / ROLE')
    fireEvent.focus(input)
    // The picker option is a button (the native department <select> option is not).
    fireEvent.click(screen.getByRole('option', { name: 'BAR' }))

    // Reopening the picker no longer offers BAR — it's already added.
    fireEvent.focus(input)
    expect(screen.queryAllByRole('option', { name: 'BAR' })).toHaveLength(0)

    // And the audience is actually saved.
    fireEvent.change(screen.getByPlaceholderText('HOW TO CLEAN THE COFFEE MACHINE'), {
      target: { value: 'NEW GUIDE' },
    })
    fireEvent.click(screen.getByText('SAVE GUIDE'))
    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      const post = calls.find(
        (c) => String(c[0]) === '/api/admin/guides' && (c[1] as RequestInit | undefined)?.method === 'POST',
      )
      expect(post).toBeTruthy()
      expect(JSON.parse((post![1] as RequestInit).body as string).audiences).toEqual([
        { kind: 'DEPARTMENT', targetId: 'd1' },
      ])
    })
  })

  it('offers SCHEDULE RETRAINING only while editing a published, tracked guide', async () => {
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())

    fireEvent.click(screen.getByText('+ NEW GUIDE'))
    expect(screen.queryByText('SCHEDULE RETRAINING')).toBeNull()
    fireEvent.click(screen.getByText('CANCEL'))

    const card = cardFor('FOOD SAFETY BASICS')
    fireEvent.click([...card.querySelectorAll('button')].find((b) => b.textContent === 'EDIT')!)
    expect(await screen.findByText('SCHEDULE RETRAINING')).toBeTruthy()
  })

  it('never sends the removed requireRetrain / changeSummary fields', async () => {
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())

    const card = cardFor('FOOD SAFETY BASICS')
    fireEvent.click([...card.querySelectorAll('button')].find((b) => b.textContent === 'EDIT')!)
    await screen.findByText('SCHEDULE RETRAINING')
    fireEvent.click(screen.getByText('SAVE GUIDE'))

    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      const put = calls.find(
        (c) => String(c[0]) === '/api/admin/guides/g1' && (c[1] as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      const body = JSON.parse((put![1] as RequestInit).body as string)
      expect(body).not.toHaveProperty('requireRetrain')
      expect(body).not.toHaveProperty('changeSummary')
    })
  })

  it('prompts to schedule retraining after a significant save', async () => {
    globalThis.fetch = mockFetchWithRetrain({
      significant: true,
      canSchedule: true,
      summaryText: 'STEP 1 CONTENT CHANGED',
    })
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())

    const card = cardFor('FOOD SAFETY BASICS')
    fireEvent.click([...card.querySelectorAll('button')].find((b) => b.textContent === 'EDIT')!)
    await screen.findByText('SCHEDULE RETRAINING')
    fireEvent.click(screen.getByText('SAVE GUIDE'))

    // The prompt appears with the auto "what changed" summary and the counts.
    expect(await screen.findByText('WILL BE ASKED')).toBeTruthy()
    expect((screen.getByPlaceholderText(/NEW GLASS-RINSE STEP/) as HTMLTextAreaElement).value).toBe(
      'STEP 1 CONTENT CHANGED',
    )
    expect(screen.getByRole('button', { name: 'NOT NOW' })).toBeTruthy()
  })

  it('does not prompt on a cosmetic save', async () => {
    globalThis.fetch = mockFetchWithRetrain({
      significant: false,
      canSchedule: false,
      summaryText: null,
    })
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())

    const card = cardFor('FOOD SAFETY BASICS')
    fireEvent.click([...card.querySelectorAll('button')].find((b) => b.textContent === 'EDIT')!)
    await screen.findByText('SCHEDULE RETRAINING')
    fireEvent.click(screen.getByText('SAVE GUIDE'))

    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      expect(
        calls.some(
          (c) => String(c[0]) === '/api/admin/guides/g1' && (c[1] as RequestInit | undefined)?.method === 'PUT',
        ),
      ).toBe(true)
    })
    expect(screen.queryByText('WILL BE ASKED')).toBeNull()
  })
})

const SUPPLIER_GUIDE = {
  id: 'gs1', title: 'BOAT SHED DELIVERY', description: 'Where to go', category: 'DELIVERY',
  guideType: 'SUPPLIER_INFO', bodyHtml: null, deliveryLocation: 'BOAT SHED',
  shareEnabled: false, shareUrl: null as string | null,
  venueId: 'v1', departmentId: null, folderId: null, sourceMenuId: null,
  status: 'PUBLISHED', isTracked: false, isOnboarding: false, requiresSignOff: false,
  legacyToolsNote: null,
  steps: [{ id: 's1', heading: null, content: 'Report to reception.', imageUrl: null, imageUrls: [], videoUrl: null, videoPath: null, links: [] }],
  taskGuides: [], audiences: [], tableRows: [], department: null,
}

const SHARE_URL = `https://hospo.example.com/g/${'a'.repeat(48)}`

function mockSupplierFetch(guide: typeof SUPPLIER_GUIDE = SUPPLIER_GUIDE) {
  return vi.fn((url: string, init?: RequestInit) => {
    const json = (data: unknown) => Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(data),
      blob: () => Promise.resolve(new Blob(['pdf'], { type: 'application/pdf' })),
      headers: { get: () => null },
    })
    const u = String(url)
    if (u === `/api/admin/guides/${guide.id}/share` && (init?.method ?? 'GET') === 'POST') {
      return json({ shareUrl: SHARE_URL, shareEnabled: true })
    }
    if (u === `/api/admin/guides/${guide.id}/share` && init?.method === 'DELETE') {
      return json({ shareUrl: null, shareEnabled: false })
    }
    if (u.startsWith('/api/admin/guides?') || u === '/api/admin/guides') return json([guide])
    if (u.startsWith('/api/admin/guides/link-targets')) return json({ ITEM: [], TASK: [], CHECKLIST: [], GUIDE: [], SECTION: [], RECIPE: [] })
    if (u.startsWith('/api/admin/guide-folders')) return json([])
    if (u.startsWith('/api/admin/positions')) return json([])
    if (u.startsWith('/api/admin/departments')) return json([])
    if (u.startsWith('/api/admin/tasks')) return json([])
    if (u.startsWith('/api/admin/venues')) return json([{ id: 'v1', name: 'DEMO VENUE — AUCKLAND' }])
    return json(null)
  }) as unknown as typeof fetch
}

describe('GuidesClient supplier delivery location and share link', () => {
  beforeEach(() => { globalThis.fetch = mockFetch(); pdfMocks.PdfViewerModal.mockReset() })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('shows DELIVERY LOCATION only for SUPPLIER_INFO and saves it', async () => {
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())

    fireEvent.click(screen.getByText('+ NEW GUIDE'))
    expect(screen.queryByLabelText('DELIVERY LOCATION')).toBeNull()

    fireEvent.change(selectWithOptionValue('SUPPLIER_INFO')!, { target: { value: 'SUPPLIER_INFO' } })
    const location = screen.getByLabelText('DELIVERY LOCATION')
    fireEvent.change(location, { target: { value: 'boat shed' } })
    fireEvent.change(screen.getByPlaceholderText('HOW TO CLEAN THE COFFEE MACHINE'), { target: { value: 'BOAT SHED DELIVERY' } })
    fireEvent.click(screen.getByText('SAVE GUIDE'))

    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      const post = calls.find(
        (c) => String(c[0]) === '/api/admin/guides' && (c[1] as RequestInit | undefined)?.method === 'POST',
      )
      expect(post).toBeTruthy()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body).toMatchObject({ guideType: 'SUPPLIER_INFO', deliveryLocation: 'boat shed' })
    })
  })

  it('shows the share panel only for a published SUPPLIER_INFO guide', async () => {
    globalThis.fetch = mockSupplierFetch({ ...SUPPLIER_GUIDE, id: 'gs2', title: 'DRAFT DROP-OFF', status: 'DRAFT' })
    const { unmount } = render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('DRAFT DROP-OFF')).toBeTruthy())
    const draftCard = cardFor('DRAFT DROP-OFF')
    fireEvent.click([...draftCard.querySelectorAll('button')].find((b) => b.textContent === 'EDIT')!)
    expect(await screen.findByLabelText('DELIVERY LOCATION')).toBeTruthy()
    expect(screen.queryByText('SHARE LINK')).toBeNull()
    expect(screen.queryByText('GENERATE LINK')).toBeNull()
    unmount()

    globalThis.fetch = mockFetch()
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())
    fireEvent.click([...cardFor('FOOD SAFETY BASICS').querySelectorAll('button')].find((b) => b.textContent === 'EDIT')!)
    await screen.findByText('SCHEDULE RETRAINING')
    expect(screen.queryByText('SHARE LINK')).toBeNull()
    expect(screen.queryByLabelText('DELIVERY LOCATION')).toBeNull()
  })

  it('generates, copies and revokes the share link for a published SUPPLIER_INFO guide', async () => {
    const fetchMock = mockSupplierFetch()
    globalThis.fetch = fetchMock
    const writeText = vi.fn()
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('BOAT SHED DELIVERY')).toBeTruthy())
    fireEvent.click([...cardFor('BOAT SHED DELIVERY').querySelectorAll('button')].find((b) => b.textContent === 'EDIT')!)

    expect(await screen.findByText('SHARE LINK')).toBeTruthy()
    expect(screen.getByText('NOT SHARED')).toBeTruthy()
    expect((screen.getByLabelText('DELIVERY LOCATION') as HTMLInputElement).value).toBe('BOAT SHED')

    fireEvent.click(screen.getByText('GENERATE LINK'))
    expect(await screen.findByText('SHARED — LINK ACTIVE')).toBeTruthy()
    expect(screen.getByText(SHARE_URL)).toBeTruthy()
    expect(screen.getByText('COPY LINK')).toBeTruthy()
    expect(screen.getByText('REGENERATE')).toBeTruthy()

    fireEvent.click(screen.getByText('COPY LINK'))
    expect(writeText).toHaveBeenCalledWith(SHARE_URL)

    fireEvent.click(screen.getByText('REVOKE'))
    expect(await screen.findByText('LINK REVOKED')).toBeTruthy()
    expect(screen.getByText('NOT SHARED')).toBeTruthy()
    expect(screen.getByText('GENERATE LINK')).toBeTruthy()

    const calls = (fetchMock as unknown as { mock: { calls: unknown[][] } }).mock.calls
    expect(calls.some(
      (c) => String(c[0]) === '/api/admin/guides/gs1/share' && (c[1] as RequestInit | undefined)?.method === 'POST',
    )).toBe(true)
    expect(calls.some(
      (c) => String(c[0]) === '/api/admin/guides/gs1/share' && (c[1] as RequestInit | undefined)?.method === 'DELETE',
    )).toBe(true)
  })

  it('shows an existing share link from the list payload and regenerates it', async () => {
    const fetchMock = mockSupplierFetch({ ...SUPPLIER_GUIDE, shareEnabled: true, shareUrl: SHARE_URL })
    globalThis.fetch = fetchMock
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('BOAT SHED DELIVERY')).toBeTruthy())
    fireEvent.click([...cardFor('BOAT SHED DELIVERY').querySelectorAll('button')].find((b) => b.textContent === 'EDIT')!)

    expect(await screen.findByText('SHARED — LINK ACTIVE')).toBeTruthy()
    expect(screen.getByText(SHARE_URL)).toBeTruthy()

    fireEvent.click(screen.getByText('REGENERATE'))
    await waitFor(() => {
      const calls = (fetchMock as unknown as { mock: { calls: unknown[][] } }).mock.calls
      expect(calls.some(
        (c) => String(c[0]) === '/api/admin/guides/gs1/share' && (c[1] as RequestInit | undefined)?.method === 'POST',
      )).toBe(true)
    })
  })
})

describe('GuidesClient template blocks', () => {
  const TEMPLATE_GUIDE = {
    ...GUIDES[0],
    steps: [
      {
        id: 's1',
        heading: null,
        content: 'Collect {{item_qty}} from {{venue.name}}.',
        imageUrl: null,
        imageUrls: [],
        videoUrl: null,
        videoPath: null,
        links: [],
        isTemplate: true,
        templateSubject: 'AKARANA COLLECTION',
      },
    ],
  }

  function mockTemplateFetch(guides: unknown[] = [TEMPLATE_GUIDE]) {
    return vi.fn((url: string, init?: RequestInit) => {
      const json = (data: unknown) => Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(data),
      } as Response)
      const u = String(url)
      if (u === '/api/admin/guides/g1' && init?.method === 'PUT') {
        return json({ ...TEMPLATE_GUIDE, retrain: { significant: false, canSchedule: false, summaryText: null } })
      }
      if (u.startsWith('/api/admin/guides?') || u === '/api/admin/guides') return json(guides)
      if (u.startsWith('/api/admin/guides/link-targets')) return json({ ITEM: [], TASK: [], CHECKLIST: [], GUIDE: [], SECTION: [], RECIPE: [] })
      if (u.startsWith('/api/admin/positions')) return json([])
      if (u.startsWith('/api/admin/departments')) return json([])
      if (u.startsWith('/api/admin/tasks')) return json([])
      if (u.startsWith('/api/admin/venues')) return json([{ id: 'v1', name: 'DEMO VENUE' }])
      return json(null)
    }) as unknown as typeof fetch
  }

  it('marks a step as a template, shows the token hint and warnings, and saves the fields', async () => {
    globalThis.fetch = mockTemplateFetch()
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())

    fireEvent.click(screen.getByText('+ NEW GUIDE'))
    expect(screen.queryByRole('checkbox', { name: 'MARK AS TEMPLATE' })).toBeTruthy()
    expect(screen.queryByPlaceholderText('EMAIL SUBJECT (OPTIONAL)')).toBeNull()

    fireEvent.change(screen.getByPlaceholderText('HOW TO CLEAN THE COFFEE MACHINE'), {
      target: { value: 'COLLECTION TEMPLATE' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: 'MARK AS TEMPLATE' }))
    expect(screen.getByText(/MANUAL FILL-INS: \{\{item_qty\}\}/)).toBeTruthy()

    fireEvent.change(screen.getByPlaceholderText('EMAIL SUBJECT (OPTIONAL)'), {
      target: { value: '  BOOKING {{venue.name}}  ' },
    })
    fireEvent.change(screen.getByPlaceholderText('What to do in this step...'), {
      target: { value: 'Collect {{item_qty}} at {{venu.name}}' },
    })
    expect(screen.getByText('UNKNOWN TOKEN {{venu.name}} — IT WILL STAY AS TYPED WHEN COPIED')).toBeTruthy()

    fireEvent.click(screen.getByText('SAVE GUIDE'))

    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      const post = calls.find(
        (c) => String(c[0]) === '/api/admin/guides' && (c[1] as RequestInit | undefined)?.method === 'POST',
      )
      expect(post).toBeTruthy()
      const body = JSON.parse((post![1] as RequestInit).body as string)
      expect(body.steps[0]).toMatchObject({
        isTemplate: true,
        templateSubject: 'BOOKING {{venue.name}}',
      })
    })
  })

  it('loads template fields into the editor and round-trips them on save', async () => {
    globalThis.fetch = mockTemplateFetch()
    render(<GuidesClient role="ADMIN" sessionVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('FOOD SAFETY BASICS')).toBeTruthy())

    fireEvent.click([...cardFor('FOOD SAFETY BASICS').querySelectorAll('button')].find((b) => b.textContent === 'EDIT')!)
    expect(await screen.findByPlaceholderText('EMAIL SUBJECT (OPTIONAL)')).toHaveValue('AKARANA COLLECTION')
    expect(screen.getByRole('checkbox', { name: 'MARK AS TEMPLATE' })).toBeTruthy()

    fireEvent.click(screen.getByText('SAVE GUIDE'))

    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      const put = calls.find(
        (c) => String(c[0]) === '/api/admin/guides/g1' && (c[1] as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      const body = JSON.parse((put![1] as RequestInit).body as string)
      expect(body.steps[0]).toMatchObject({
        isTemplate: true,
        templateSubject: 'AKARANA COLLECTION',
        content: 'Collect {{item_qty}} from {{venue.name}}.',
      })
    })
  })
})
