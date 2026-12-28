import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, waitFor, cleanup, act } from '@testing-library/react'

vi.stubGlobal('ResizeObserver', vi.fn(() => ({ observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() })))

/** Captures the canvas props so tests can drive the callbacks the Pixi canvas would fire. */
const canvas = vi.hoisted(() => ({ props: null as any }))
vi.mock('@/components/admin/floorplan-pixi', () => ({
  FloorPlanPixiCanvas: (props: any) => {
    canvas.props = props
    return null
  },
}))
vi.mock('@/components/admin/floorplan-elements', async () => {
  const actual = await vi.importActual('@/components/admin/floorplan-elements')
  return { ...(actual as any), computeSectionSummary: () => null }
})

const mockPlan = {
  id: 'plan-1',
  venueId: 'venue-1',
  name: 'TEST FLOOR',
  slug: 'test-floor',
  isDefault: true,
  roomWidth: 2000,
  roomDepth: 1500,
  gridUnit: 50,
}
const mockSections: any[] = []

import { FloorPlanEditor } from '@/components/admin/FloorPlanEditor'

const wallElement = {
  id: 'el-1',
  type: 'WALL',
  shape: 'RECTANGLE',
  x: 123,
  y: 321,
  width: 200,
  depth: 15,
  rotation: 0,
  fillColour: '#4A4A4A',
  opacity: 1,
  zIndex: 0,
  sortOrder: 0,
  isActive: true,
  label: 'WALL A',
  chairCount: 0,
  labelVisible: true,
}

/** Load one element so the layer list and inspector are usable. */
function mockPlanWithElement() {
  vi.spyOn(global, 'fetch').mockImplementation(((url: string, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') {
      return Promise.resolve({ ok: true, json: async () => ({}) } as Response)
    }
    if (url === '/api/admin/floorplan/plan-1') {
      return Promise.resolve({ ok: true, json: async () => ({ elements: [wallElement], zones: [] }) } as Response)
    }
    return Promise.resolve({ ok: true, json: async () => [] } as Response)
  }) as typeof fetch)
}

/** Load a plan carrying a reference-image underlay and record PUT bodies. */
function mockPlanWithUnderlay(
  puts: { url: string; body: Record<string, unknown> }[],
  overrides: Partial<Record<'backgroundScale' | 'backgroundOpacity' | 'backgroundOffsetX' | 'backgroundOffsetY', number>> = {},
) {
  const underlayPlan = {
    roomWidth: 2000,
    roomDepth: 1500,
    gridUnit: 50,
    elements: [] as any[],
    zones: [] as any[],
    backgroundImageUrl: '/api/upload/drawing.png',
    backgroundOpacity: 0.5,
    backgroundOffsetX: 0,
    backgroundOffsetY: 0,
    backgroundScale: 1,
    ...overrides,
  }
  vi.spyOn(global, 'fetch').mockImplementation(((url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && url === '/api/admin/upload') {
      return Promise.resolve({ ok: true, json: async () => ({ url: '/api/upload/replaced.png' }) } as Response)
    }
    if (init?.method === 'PUT') {
      puts.push({ url, body: JSON.parse(String(init.body ?? '{}')) })
      return Promise.resolve({ ok: true, json: async () => ({ saved: [] }) } as Response)
    }
    if (init?.method && init.method !== 'GET') {
      return Promise.resolve({ ok: true, json: async () => ({}) } as Response)
    }
    if (url === '/api/admin/floorplan/plan-1') {
      return Promise.resolve({ ok: true, json: async () => underlayPlan } as Response)
    }
    return Promise.resolve({ ok: true, json: async () => [] } as Response)
  }) as typeof fetch)
}

function numberInputValues(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('input[type="number"]')).map((el) => (el as HTMLInputElement).value)
}

const roundFurniture = {
  id: 'f-round', venueId: 'venue-1', name: 'ROUND', furnitureType: 'TABLE',
  shape: 'RECTANGLE', width: 80, depth: 80, vertices: null, colour: '#e6c347',
  imageUrl: null, totalQty: 20, placedCount: 0, defaultChairCount: 4,
  seatingDensity: 60, maxHeadChairs: 1, tableNumbers: null, chairItemId: null,
  categoryId: 'cat', isActive: true, bomItems: [],
}
const squareFurniture = {
  ...roundFurniture, id: 'f-square', name: 'SQUARE', seatingDensity: null, defaultChairCount: 4,
}

function setupItem(id: string, x: number, y = 0, furnitureItemId = 'f-round', tableGroupId: string | null = null) {
  return {
    id, furnitureItemId, tableProfileId: null, x, y, rotation: 0,
    tableGroupId, assignedNumber: null, label: id, chairEdges: null, chairs: null,
    furnitureItem: {
      id: furnitureItemId, name: furnitureItemId === 'f-round' ? 'ROUND' : 'SQUARE',
      elementWidth: 80, elementDepth: 80, elementShape: 'RECTANGLE', elementVertices: null,
      defaultColour: '#e6c347', defaultChairCount: 4, seatingDensity: furnitureItemId === 'f-round' ? 60 : null,
      maxHeadChairs: 1,
    },
  }
}

interface SetupEditorMock {
  itemSaves: { url: string; body: any }[]
  groupPosts: { url: string; body: any }[]
  groupDeletes: string[]
  furniturePuts: { url: string; body: any }[]
}

function mockSetupEditor(opts: {
  items: any[]
  groups?: any[]
  furniture?: any[]
  zones?: any[]
  inventory?: any[]
}): SetupEditorMock {
  const record: SetupEditorMock = { itemSaves: [], groupPosts: [], groupDeletes: [], furniturePuts: [] }
  const furniture = opts.furniture ?? [roundFurniture]
  vi.spyOn(global, 'fetch').mockImplementation(((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (method === 'PUT') {
      const body = JSON.parse(String(init?.body ?? '{}'))
      if (url === '/api/admin/floorplan/plan-1/setups/s1/items') {
        record.itemSaves.push({ url, body })
        const saved = (body.items ?? []).map((i: any) => ({
          id: `db-${i._clientId}`, _clientId: i._clientId,
        }))
        return Promise.resolve({ ok: true, json: async () => ({ saved }) } as Response)
      }
      if (url.startsWith('/api/admin/furniture/')) {
        record.furniturePuts.push({ url, body })
        const fid = url.split('/').pop()
        const existing = furniture.find((f: any) => f.id === fid) ?? {}
        return Promise.resolve({ ok: true, json: async () => ({ ...existing, ...body, id: fid }) } as Response)
      }
      return Promise.resolve({ ok: true, json: async () => ({}) } as Response)
    }
    if (method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}'))
      if (url === '/api/admin/floorplan/plan-1/setups/s1/groups') {
        record.groupPosts.push({ url, body })
        return Promise.resolve({ ok: true, json: async () => ({ id: `g-new-${record.groupPosts.length}` }) } as Response)
      }
      return Promise.resolve({ ok: true, json: async () => ({}) } as Response)
    }
    if (method === 'DELETE') {
      if (url.includes('/groups/')) record.groupDeletes.push(url)
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as Response)
    }
    if (url === '/api/admin/floorplan/plan-1') {
      return Promise.resolve({ ok: true, json: async () => ({ elements: [], zones: opts.zones ?? [] }) } as Response)
    }
    if (url === '/api/admin/floorplan/plan-1/setups') {
      return Promise.resolve({
        ok: true,
        json: async () => [{ id: 's1', name: 'DEFAULT', isDefault: true, imageUrls: [] }],
      } as Response)
    }
    if (url === '/api/admin/floorplan/plan-1/setups/s1') {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          id: 's1', name: 'DEFAULT', items: opts.items, groups: opts.groups ?? [],
        }),
      } as Response)
    }
    if (url === '/api/admin/furniture') {
      return Promise.resolve({ ok: true, json: async () => furniture } as Response)
    }
    if (url === '/api/admin/inventory') {
      return Promise.resolve({ ok: true, json: async () => opts.inventory ?? [] } as Response)
    }
    return Promise.resolve({ ok: true, json: async () => [] } as Response)
  }) as typeof fetch)
  return record
}

async function loadDefaultSetup(count: number) {
  const view = render(<FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />)
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/admin/floorplan/plan-1/setups'))
  // Flush the mount fetch chain into React state before clicking TABLE LAYOUT,
  // so the setup dropdown always has its default layout available.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  fireEvent.click(view.getByText('TABLE LAYOUT'))
  await waitFor(() => expect(canvas.props?.setupItems?.length).toBe(count))
  return view
}

/** Layer list row → select the wall element. */
async function selectWall(container: HTMLElement) {
  const label = await waitFor(() => {
    const el = Array.from(container.querySelectorAll('span')).find((s) => s.textContent === 'WALL A')
    if (!el) throw new Error('layer row not rendered')
    return el
  })
  fireEvent.click(label)
  await waitFor(() => expect(numberInputValues(container)).toContain('123'))
}

/** The editor root owns the keyboard handler. */
function canvasRoot(container: HTMLElement): HTMLElement {
  return container.querySelector('[tabindex="0"]') as HTMLElement
}

/** Load a plan with a default and a non-default layout; DELETE returns the given response. */
function mockSetupsWithDeleteResponse(deleteResponse: { ok: boolean; status: number; body: unknown }) {
  const setups = [
    { id: 's-default', name: 'DEFAULT LAYOUT', isDefault: true, imageUrls: [] },
    { id: 's-event', name: 'WEDDING', isDefault: false, imageUrls: [] },
  ]
  vi.spyOn(global, 'fetch').mockImplementation(((url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') {
      return Promise.resolve({
        ok: deleteResponse.ok,
        status: deleteResponse.status,
        json: async () => deleteResponse.body,
      } as Response)
    }
    if (init?.method && init.method !== 'GET') {
      return Promise.resolve({ ok: true, json: async () => ({}) } as Response)
    }
    if (url === '/api/admin/floorplan/plan-1') {
      return Promise.resolve({ ok: true, json: async () => ({ elements: [], zones: [] }) } as Response)
    }
    if (url === '/api/admin/floorplan/plan-1/setups') {
      return Promise.resolve({ ok: true, json: async () => setups } as Response)
    }
    if (url.startsWith('/api/admin/floorplan/plan-1/setups/')) {
      return Promise.resolve({ ok: true, json: async () => ({ items: [] }) } as Response)
    }
    return Promise.resolve({ ok: true, json: async () => [] } as Response)
  }) as typeof fetch)
}

describe('FloorPlanEditor', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation((() =>
      Promise.resolve({
        ok: true,
        json: async () => [],
      } as Response)) as typeof fetch)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('renders loading state on mount', () => {
    const { getByText } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    expect(getByText('LOADING')).toBeTruthy()
  })

  it('renders without crashing (hooks ordered correctly)', () => {
    const { container } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    expect(container).toBeTruthy()
  })

  it('calls fetch to load plan data on mount', () => {
    render(<FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />)
    expect(fetch).toHaveBeenCalled()
  })

  it('shows SAVED until an edit, then UNSAVED with the action', async () => {
    mockPlanWithElement()
    const { container, getByTestId } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await selectWall(container)
    expect(getByTestId('save-state').textContent).toBe('SAVED')
    fireEvent.keyDown(canvasRoot(container), { key: 'ArrowRight' })
    expect(getByTestId('save-state').textContent).toContain('UNSAVED')
    expect(getByTestId('save-state').textContent).toContain('NUDGED')
  })

  it('nudges the selected item by a grid unit and undo puts it back', async () => {
    mockPlanWithElement()
    const { container } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await selectWall(container)

    fireEvent.keyDown(canvasRoot(container), { key: 'ArrowRight' })
    await waitFor(() => expect(numberInputValues(container)).toContain('173')) // 123 + 50

    fireEvent.keyDown(canvasRoot(container), { key: 'z', ctrlKey: true })
    await waitFor(() => expect(numberInputValues(container)).toContain('123'))
  })

  it('nudges by 1cm with Shift held', async () => {
    mockPlanWithElement()
    const { container } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await selectWall(container)
    fireEvent.keyDown(canvasRoot(container), { key: 'ArrowDown', shiftKey: true })
    await waitFor(() => expect(numberInputValues(container)).toContain('322')) // 321 + 1
  })

  it('clamps a nudge inside the room', async () => {
    mockPlanWithElement()
    const { container } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await selectWall(container)
    // x=123 -> 73 -> 23 -> 0 (clamped), never negative
    fireEvent.keyDown(canvasRoot(container), { key: 'ArrowLeft' })
    fireEvent.keyDown(canvasRoot(container), { key: 'ArrowLeft' })
    fireEvent.keyDown(canvasRoot(container), { key: 'ArrowLeft' })
    await waitFor(() => expect(numberInputValues(container)).toContain('0'))
  })

  it('does not nudge while typing in a dimension field', async () => {
    mockPlanWithElement()
    const { container } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await selectWall(container)
    const xInput = Array.from(container.querySelectorAll('input[type="number"]'))
      .find((el) => (el as HTMLInputElement).value === '123') as HTMLInputElement
    fireEvent.keyDown(xInput, { key: 'ArrowRight' })
    expect(numberInputValues(container)).toContain('123')
  })

  it('marks a chair move as an unsaved change (blocking review item)', async () => {
    mockPlanWithElement()
    const { container, getByTestId } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await selectWall(container)
    expect(getByTestId('save-state').textContent).toBe('SAVED')

    // The canvas commits a chair drag once, on release.
    act(() => { canvas.props.onSetupChairMove('el-1', 'chair-1', 0.25) })

    await waitFor(() => expect(getByTestId('save-state').textContent).toBe('UNSAVED · MOVED CHAIR'))
  })

  it('marks undo dirty and keeps undo history across a save', async () => {
    mockPlanWithElement()
    const { container, getByTestId, getByText } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await selectWall(container)

    // Nudge, undo/redo and confirm undo marks the plan dirty.
    fireEvent.keyDown(canvasRoot(container), { key: 'ArrowRight' })
    await waitFor(() => expect(numberInputValues(container)).toContain('173'))
    fireEvent.keyDown(canvasRoot(container), { key: 'z', ctrlKey: true })
    await waitFor(() => expect(getByTestId('save-state').textContent).toBe('UNSAVED · UNDO'))
    expect(numberInputValues(container)).toContain('123')
    fireEvent.keyDown(canvasRoot(container), { key: 'z', ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(numberInputValues(container)).toContain('173'))

    // SAVE commits without dropping the stack (#635).
    fireEvent.click(getByText('SAVE'))
    await waitFor(() => expect(getByTestId('save-state').textContent).toBe('SAVED'))

    // Undo after SAVE restores the pre-nudge position and marks dirty again.
    fireEvent.keyDown(canvasRoot(container), { key: 'z', ctrlKey: true })
    await waitFor(() => expect(numberInputValues(container)).toContain('123'))
    expect(getByTestId('save-state').textContent).toBe('UNSAVED · UNDO')
  })

  it('undoes a rotate and a delete', async () => {
    mockPlanWithElement()
    const { container, getByText, queryByText } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await selectWall(container)

    const rotate90 = getByText('90°')
    expect(rotate90.className).not.toContain('bg-grey-mid')
    fireEvent.click(rotate90)
    await waitFor(() => expect(getByText('90°').className).toContain('bg-grey-mid'))
    fireEvent.keyDown(canvasRoot(container), { key: 'z', ctrlKey: true })
    await waitFor(() => expect(getByText('90°').className).not.toContain('bg-grey-mid'))

    // Delete the element, then undo the delete.
    fireEvent.keyDown(canvasRoot(container), { key: 'Delete' })
    await waitFor(() => expect(queryByText('WALL A')).toBeNull())
    fireEvent.keyDown(canvasRoot(container), { key: 'z', ctrlKey: true })
    await waitFor(() => expect(getByText('WALL A')).toBeTruthy())
  })

  it('loads the reference underlay and passes it to the canvas', async () => {
    canvas.props = null
    mockPlanWithUnderlay([])
    const { getByTestId } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )

    await waitFor(() => expect(canvas.props?.background?.imageUrl).toBe('/api/upload/drawing.png'))
    expect(canvas.props.background.opacity).toBe(0.5)
    expect(canvas.props.backgroundVisible).toBe(true)
    expect(getByTestId('underlay-panel').textContent).toContain('SHOWN')
  })

  it('hides and shows the underlay without touching the layout', async () => {
    canvas.props = null
    mockPlanWithUnderlay([])
    const { getByText } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await waitFor(() => expect(canvas.props?.background).toBeTruthy())

    fireEvent.click(getByText('HIDE'))
    await waitFor(() => expect(canvas.props.backgroundVisible).toBe(false))
    expect(getByText('SHOW')).toBeTruthy()

    fireEvent.click(getByText('SHOW'))
    await waitFor(() => expect(canvas.props.backgroundVisible).toBe(true))
  })

  it('locks the underlay controls by default', async () => {
    canvas.props = null
    mockPlanWithUnderlay([])
    const { getByTestId, getByText } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await waitFor(() => expect(canvas.props?.background).toBeTruthy())

    const panel = getByTestId('underlay-panel')
    const opacity = () => panel.querySelectorAll('input[type="number"]')[0] as HTMLInputElement
    expect(opacity().disabled).toBe(true)
    // LOCK protects the numeric settings only — calibration is always available.
    expect((getByText('CALIBRATE').closest('button') as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(getByText('LOCKED'))
    await waitFor(() => expect(opacity().disabled).toBe(false))
    expect(getByText('UNLOCKED')).toBeTruthy()
    expect((getByText('CALIBRATE').closest('button') as HTMLButtonElement).disabled).toBe(false)
  })

  it('calibrates the scale and resizes the plan immediately', async () => {
    const puts: { url: string; body: Record<string, unknown> }[] = []
    canvas.props = null
    mockPlanWithUnderlay(puts)
    const { getByText, getByTestId, queryByTestId } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await waitFor(() => expect(canvas.props?.background).toBeTruthy())

    fireEvent.click(getByText('LOCKED'))
    await waitFor(() => expect(getByText('UNLOCKED')).toBeTruthy())
    fireEvent.click(getByText('CALIBRATE'))
    await waitFor(() => expect(getByTestId('floorplan-calibration')).toBeTruthy())

    // The operator clicks two points on the drawing, then types the real distance.
    act(() => canvas.props.onCalibrationPoint(100, 100))
    act(() => canvas.props.onCalibrationPoint(300, 100))
    act(() => canvas.props.onBackgroundImageLoad({ width: 2000, height: 1000 }))
    await waitFor(() => expect(getByTestId('floorplan-calibration').textContent).toContain('POINTS: 2/2'))

    fireEvent.change(getByTestId('floorplan-calibration').querySelector('input[type="number"]')!, {
      target: { value: '400' },
    })
    await waitFor(() =>
      expect((getByText('APPLY CALIBRATION').closest('button') as HTMLButtonElement).disabled).toBe(false)
    )
    fireEvent.click(getByText('APPLY CALIBRATION'))

    // Scale = 400 cm / 200 px = 2; the room becomes the drawing extent at that scale.
    await waitFor(() => expect(canvas.props.roomWidth).toBe(4000))
    expect(canvas.props.roomDepth).toBe(2000)
    const saved = puts.find((p) => p.url === '/api/admin/floorplan/plan-1')
    expect(saved?.body).toMatchObject({ roomWidth: 4000, roomDepth: 2000, backgroundScale: 2 })
    expect(queryByTestId('floorplan-calibration')).toBeNull()
  })

  it('saves the underlay settings with the plan', async () => {
    const puts: { url: string; body: Record<string, unknown> }[] = []
    canvas.props = null
    mockPlanWithUnderlay(puts)
    const { getByText, getByTestId } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await waitFor(() => expect(canvas.props?.background).toBeTruthy())

    fireEvent.click(getByText('LOCKED'))
    await waitFor(() => expect(getByText('UNLOCKED')).toBeTruthy())
    const opacity = getByTestId('underlay-panel').querySelectorAll('input[type="number"]')[0] as HTMLInputElement
    fireEvent.change(opacity, { target: { value: '70' } })

    fireEvent.click(getByText('SAVE'))
    await waitFor(() => expect(puts.some((p) => p.url === '/api/admin/floorplan/plan-1')).toBe(true))
    const saved = puts.find((p) => p.url === '/api/admin/floorplan/plan-1')!
    expect(saved.body).toMatchObject({
      backgroundImageUrl: '/api/upload/drawing.png',
      backgroundOpacity: 0.7,
      backgroundScale: 1,
    })
  })

  it('removing the drawing keeps the calibration and the geometry', async () => {
    const puts: { url: string; body: Record<string, unknown> }[] = []
    canvas.props = null
    mockPlanWithUnderlay(puts)
    const { getByText } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await waitFor(() => expect(canvas.props?.background).toBeTruthy())

    fireEvent.click(getByText('REMOVE'))
    await waitFor(() => expect(canvas.props.background.imageUrl).toBeNull())
    // Offsets/scale/opacity survive the removal; only the drawing goes away.
    expect(canvas.props.background.scale).toBe(1)
    expect(canvas.props.background.opacity).toBe(0.5)

    fireEvent.click(getByText('SAVE'))
    await waitFor(() => expect(puts.some((p) => p.url === '/api/admin/floorplan/plan-1')).toBe(true))
    const saved = puts.find((p) => p.url === '/api/admin/floorplan/plan-1')!
    expect(saved.body).toMatchObject({
      backgroundImageUrl: null,
      backgroundOpacity: 0.5,
      backgroundScale: 1,
    })
  })

  it('replacing the drawing keeps the calibration', async () => {
    canvas.props = null
    mockPlanWithUnderlay([], {
      backgroundScale: 2,
      backgroundOffsetX: 40,
      backgroundOffsetY: 10,
      backgroundOpacity: 0.5,
    })
    const { container } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await waitFor(() => expect(canvas.props?.background?.scale).toBe(2))

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(fileInput, {
      target: { files: [new File(['drawing'], 'new.png', { type: 'image/png' })] },
    })

    await waitFor(() => expect(canvas.props.background.imageUrl).toBe('/api/upload/replaced.png'))
    expect(canvas.props.background.scale).toBe(2)
    expect(canvas.props.background.offsetX).toBe(40)
    expect(canvas.props.background.offsetY).toBe(10)
    expect(canvas.props.background.opacity).toBe(0.5)
  })

  it('keeps the typed scale string without snapping mid-edit', async () => {
    canvas.props = null
    mockPlanWithUnderlay([])
    const { getByText, getByTestId } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await waitFor(() => expect(canvas.props?.background).toBeTruthy())
    fireEvent.click(getByText('LOCKED'))
    await waitFor(() => expect(getByText('UNLOCKED')).toBeTruthy())

    const scaleInput = getByTestId('underlay-panel').querySelectorAll('input[type="number"]')[3] as HTMLInputElement
    fireEvent.change(scaleInput, { target: { value: '' } })
    expect(scaleInput.value).toBe('')
    expect(canvas.props.background.scale).toBe(1)

    fireEvent.change(scaleInput, { target: { value: '0.05' } })
    await waitFor(() => expect(canvas.props.background.scale).toBe(0.05))
  })

  it('opens the in-use blockers modal when deleting a layout that is still referenced', async () => {
    canvas.props = null
    mockSetupsWithDeleteResponse({
      ok: false,
      status: 409,
      body: {
        error: 'IN USE',
        blockers: [
          { kind: 'EVENT', count: 2, label: 'Used by 2 events', href: '/admin/events?tab=events' },
        ],
      },
    })
    vi.stubGlobal('confirm', vi.fn(() => true))

    const { container, findByText, getByText, getAllByText } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )

    // Select the non-default layout — the default cannot be deleted at all.
    fireEvent.click(await findByText('TABLE LAYOUT'))
    const select = await waitFor(() => {
      const el = container.querySelector('select')
      if (!el) throw new Error('setup select not rendered')
      return el as HTMLSelectElement
    })
    fireEvent.change(select, { target: { value: 's-event' } })

    fireEvent.click(await findByText('DELETE'))

    expect(await findByText('LAYOUT IS STILL IN USE')).toBeTruthy()
    expect(getAllByText('WEDDING').length).toBeGreaterThanOrEqual(2) // dropdown + modal
    expect(getByText('Used by 2 events')).toBeTruthy()
    expect(getByText(/still in use \(2 links\)/)).toBeTruthy()
  })

  it('keeps the old toast behaviour for a non-409 delete failure', async () => {
    canvas.props = null
    mockSetupsWithDeleteResponse({ ok: false, status: 403, body: { error: 'FORBIDDEN' } })
    vi.stubGlobal('confirm', vi.fn(() => true))

    const { container, findByText, queryByText } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )

    fireEvent.click(await findByText('TABLE LAYOUT'))
    const select = await waitFor(() => {
      const el = container.querySelector('select')
      if (!el) throw new Error('setup select not rendered')
      return el as HTMLSelectElement
    })
    fireEvent.change(select, { target: { value: 's-event' } })

    fireEvent.click(await findByText('DELETE'))

    expect(await findByText('FORBIDDEN')).toBeTruthy()
    expect(queryByText('LAYOUT IS STILL IN USE')).toBeNull()
  })

  // ── #633 — snap/join, undoable group/ungroup, auto-arrange, group rotate ──

  it('GROUP auto-arranges same-furniture tables and is undoable', async () => {
    canvas.props = null
    mockSetupEditor({ items: [setupItem('a', 0), setupItem('b', 200, 120)] })
    const { container, getByText } = await loadDefaultSetup(2)

    act(() => canvas.props.onSetupItemClick('a', false))
    act(() => canvas.props.onSetupItemClick('b', true))
    fireEvent.click(getByText('GROUP'))

    await waitFor(() => expect(canvas.props.setupItems[0].tableGroupId).toBeTruthy())
    const [a, b] = canvas.props.setupItems
    expect(a.tableGroupId).toBe(b.tableGroupId)
    expect(a.tableGroupId.startsWith('new_group_')).toBe(true)
    // Run: flush side-by-side, aligned on y.
    expect(a.y).toBeCloseTo(b.y, 3)
    expect(Math.abs(b.x - a.x)).toBeCloseTo(80, 3)

    // One undo reverts membership and positions together.
    fireEvent.keyDown(canvasRoot(container), { key: 'z', ctrlKey: true })
    await waitFor(() => expect(canvas.props.setupItems[0].tableGroupId).toBeNull())
    expect(canvas.props.setupItems[1].tableGroupId).toBeNull()
    expect(canvas.props.setupItems[0].x).toBe(0)
    expect(canvas.props.setupItems[0].y).toBe(0)
  })

  it('GROUP merges every member of all groups represented by the selection', async () => {
    canvas.props = null
    mockSetupEditor({
      items: [
        setupItem('a', 0, 0, 'f-round', 'g1'),
        setupItem('b', 80, 0, 'f-round', 'g1'),
        setupItem('c', 300, 0, 'f-round', 'g2'),
        setupItem('d', 380, 0, 'f-round', 'g2'),
      ],
      groups: [{ id: 'g1', name: null }, { id: 'g2', name: null }],
    })
    const { getByText } = await loadDefaultSetup(4)

    act(() => canvas.props.onSetupItemClick('a', false))
    act(() => canvas.props.onSetupItemClick('c', true))
    fireEvent.click(getByText('GROUP'))

    await waitFor(() => expect(canvas.props.setupItems[1].tableGroupId).toBe('g1'))
    for (const item of canvas.props.setupItems) {
      expect(item.tableGroupId).toBe('g1')
    }
  })

  it('rejects grouping mixed furniture without changing membership', async () => {
    canvas.props = null
    mockSetupEditor({
      items: [setupItem('a', 0, 0, 'f-round'), setupItem('b', 120, 0, 'f-square')],
      furniture: [roundFurniture, squareFurniture],
    })
    const { getByText, findByText } = await loadDefaultSetup(2)

    act(() => canvas.props.onSetupItemClick('a', false))
    act(() => canvas.props.onSetupItemClick('b', true))
    fireEvent.click(getByText('GROUP'))

    expect(await findByText('JOINED TABLES MUST ALL BE THE SAME FURNITURE.')).toBeTruthy()
    expect(canvas.props.setupItems[0].tableGroupId).toBeNull()
    expect(canvas.props.setupItems[1].tableGroupId).toBeNull()
  })

  it('UNGROUP clears membership and is undoable', async () => {
    canvas.props = null
    mockSetupEditor({
      items: [setupItem('a', 0, 0, 'f-round', 'g1'), setupItem('b', 80, 0, 'f-round', 'g1')],
      groups: [{ id: 'g1', name: null }],
    })
    const { container, getByText } = await loadDefaultSetup(2)

    act(() => canvas.props.onSetupItemClick('a', false))
    fireEvent.click(getByText('UNGROUP'))
    await waitFor(() => expect(canvas.props.setupItems[0].tableGroupId).toBeNull())
    expect(canvas.props.setupItems[1].tableGroupId).toBeNull()

    fireEvent.keyDown(canvasRoot(container), { key: 'z', ctrlKey: true })
    await waitFor(() => expect(canvas.props.setupItems[0].tableGroupId).toBe('g1'))
    expect(canvas.props.setupItems[1].tableGroupId).toBe('g1')
  })

  it('rotates a grouped selection as one unit around its centroid', async () => {
    canvas.props = null
    mockSetupEditor({
      items: [setupItem('a', 0, 0, 'f-round', 'g1'), setupItem('b', 80, 0, 'f-round', 'g1')],
      groups: [{ id: 'g1', name: null }],
    })
    const { container, getByText } = await loadDefaultSetup(2)

    act(() => canvas.props.onSetupItemClick('a', false))
    fireEvent.click(getByText('90°'))

    await waitFor(() => expect(canvas.props.setupItems[0].rotation).toBe(90))
    const [a, b] = canvas.props.setupItems
    // Rotated about centroid (80,40), then the block is clamped into the room
    // (its top edge would have been 40cm above y=0).
    expect(Math.round(a.x)).toBe(40)
    expect(Math.round(a.y)).toBe(0)
    expect(Math.round(b.x)).toBe(40)
    expect(Math.round(b.y)).toBe(80)
    expect(b.rotation).toBe(90)
    expect(a.y).toBeGreaterThanOrEqual(0)
    expect(b.y + b.depth).toBeLessThanOrEqual(mockPlan.roomDepth)

    fireEvent.keyDown(canvasRoot(container), { key: 'z', ctrlKey: true })
    await waitFor(() => expect(canvas.props.setupItems[0].rotation).toBe(0))
    expect(canvas.props.setupItems[0].x).toBe(0)
    expect(canvas.props.setupItems[1].x).toBe(80)
  })

  it('joins a dropped table on demand and undoes the move + join together', async () => {
    canvas.props = null
    mockSetupEditor({ items: [setupItem('a', 0), setupItem('b', 200, 120)] })
    const { container } = await loadDefaultSetup(2)

    act(() => {
      canvas.props.onSetupItemsDragEnd([{ id: 'b', x: 80, y: 0 }])
      canvas.props.onSetupItemsJoin('b', 'a')
    })

    await waitFor(() => expect(canvas.props.setupItems[1].tableGroupId).toBeTruthy())
    expect(canvas.props.setupItems[0].tableGroupId).toBe(canvas.props.setupItems[1].tableGroupId)
    expect(canvas.props.setupItems[0].tableGroupId.startsWith('new_group_')).toBe(true)
    expect(canvas.props.setupItems[1].x).toBe(80)

    fireEvent.keyDown(canvasRoot(container), { key: 'z', ctrlKey: true })
    await waitFor(() => expect(canvas.props.setupItems[1].tableGroupId).toBeNull())
    expect(canvas.props.setupItems[0].tableGroupId).toBeNull()
    expect(canvas.props.setupItems[1].x).toBe(200)
    expect(canvas.props.setupItems[1].y).toBe(120)
  })

  it('commits a multi-selection drag in one undo step', async () => {
    canvas.props = null
    mockSetupEditor({ items: [setupItem('a', 0), setupItem('b', 100, 50)] })
    const { container } = await loadDefaultSetup(2)

    act(() => canvas.props.onSetupItemsDragEnd([
      { id: 'a', x: 20, y: 10 },
      { id: 'b', x: 120, y: 60 },
    ]))
    await waitFor(() => expect(canvas.props.setupItems[0].x).toBe(20))
    expect(canvas.props.setupItems[1].x).toBe(120)
    expect(canvas.props.setupItems[1].y).toBe(60)

    fireEvent.keyDown(canvasRoot(container), { key: 'z', ctrlKey: true })
    await waitFor(() => expect(canvas.props.setupItems[0].x).toBe(0))
    expect(canvas.props.setupItems[1].x).toBe(100)
    expect(canvas.props.setupItems[1].y).toBe(50)
  })

  it('renders merged group chairs for null seatingDensity and falls back for single-member groups', async () => {
    canvas.props = null
    mockSetupEditor({
      items: [
        setupItem('a', 0, 0, 'f-square', 'g1'),
        setupItem('b', 80, 0, 'f-square', 'g1'),
        setupItem('solo', 200, 0, 'f-square', 'g2'),
      ],
      furniture: [squareFurniture],
      groups: [{ id: 'g1', name: null }, { id: 'g2', name: null }],
    })
    await loadDefaultSetup(3)

    const groups = canvas.props.setupGroups as { id: string; outline: any[]; chairs: any[] }[]
    expect(groups).toHaveLength(1)
    expect(groups[0].id).toBe('g1')
    expect(groups[0].outline.length).toBeGreaterThan(0)
    // Null seatingDensity → tables.length × defaultChairCount (2 × 4).
    expect(groups[0].chairs).toHaveLength(8)
  })

  it('SAVE materialises temp groups and deletes groups emptied by ungroup/regroup', async () => {
    canvas.props = null
    const mock = mockSetupEditor({
      items: [
        setupItem('a', 0, 0, 'f-round', 'g1'),
        setupItem('b', 80, 0, 'f-round', 'g1'),
        setupItem('c', 200, 0, 'f-round', null),
      ],
      groups: [{ id: 'g1', name: null }],
    })
    const { getByText } = await loadDefaultSetup(3)

    // Ungroup g1, then group b + c (a temp group).
    act(() => canvas.props.onSetupItemClick('a', false))
    fireEvent.click(getByText('UNGROUP'))
    await waitFor(() => expect(canvas.props.setupItems[0].tableGroupId).toBeNull())

    act(() => canvas.props.onSetupItemClick('b', false))
    act(() => canvas.props.onSetupItemClick('c', true))
    fireEvent.click(getByText('GROUP'))
    await waitFor(() => expect(canvas.props.setupItems[1].tableGroupId).toBeTruthy())

    fireEvent.click(getByText('SAVE'))
    await waitFor(() => expect(mock.itemSaves.length).toBe(1))

    // Temp group id never reaches the items PUT as a foreign key.
    const sentItems = mock.itemSaves[0].body.items as any[]
    expect(sentItems.every((i) => !String(i.tableGroupId ?? '').startsWith('new_group_'))).toBe(true)

    await waitFor(() => expect(mock.groupPosts.length).toBe(1))
    expect(mock.groupPosts[0].body.itemIds).toEqual(['db-b', 'db-c'])
    await waitFor(() => expect(mock.groupDeletes).toContain('/api/admin/floorplan/plan-1/setups/s1/groups/g1'))

    await waitFor(() => expect(canvas.props.setupItems[1].tableGroupId).toBe('g-new-1'))
    expect(canvas.props.setupItems[2].tableGroupId).toBe('g-new-1')
    expect(canvas.props.setupItems[0].tableGroupId).toBeNull()
  })

  // ── #635 — palette placement, drag, shortcuts, rename, resize, status bar, panels

  it('places furniture from the table-layout palette with chairs and a table number', async () => {
    canvas.props = null
    mockSetupEditor({
      items: [],
      furniture: [{ ...roundFurniture, tableNumbers: ['1', '2'] }],
    })
    const { getByTitle } = await loadDefaultSetup(0)
    fireEvent.click(getByTitle(/DRAG OR CLICK TO PLACE/))
    act(() => { canvas.props.onCanvasPlace(200, 150) })
    await waitFor(() => expect(canvas.props.setupItems?.length).toBe(1))
    const placed = canvas.props.setupItems[0]
    expect(placed.id.startsWith('new_setup_')).toBe(true)
    expect(placed.x).toBe(160) // room centre (200,150) minus half of 80×80
    expect(placed.y).toBe(110)
    expect(placed.chairs).toHaveLength(4)
    expect(placed.label).toBe('1')
    expect(placed.assignedNumber).toBe('1')
  })

  it('shows live inventory totals that update when a table is placed and removed', async () => {
    canvas.props = null
    const tableWithBom = {
      ...roundFurniture,
      id: 'f-bom',
      name: 'BOM TABLE',
      bomItems: [
        { inventoryItemId: 'inv-fork', name: 'DINNER FORK', quantity: 1, perChair: true, unit: 'EA' },
        { inventoryItemId: 'inv-salt', name: 'SALT SHAKER', quantity: 1, perChair: false, unit: 'EA' },
      ],
    }
    mockSetupEditor({
      items: [],
      furniture: [tableWithBom],
      inventory: [
        { id: 'inv-fork', name: 'DINNER FORK', totalQty: 3, unit: 'EA' },
        { id: 'inv-salt', name: 'SALT SHAKER', totalQty: 5, unit: 'EA' },
      ],
    })
    const { container, getByTitle, findByText } = await loadDefaultSetup(0)
    expect(await findByText('NO ATTACHED ITEMS ON THIS LAYOUT')).toBeTruthy()

    // Place one table: 4 chairs → 4 forks required (3 in stock) and 1 salt (5 in stock).
    fireEvent.click(getByTitle(/DRAG OR CLICK TO PLACE/))
    act(() => { canvas.props.onCanvasPlace(200, 150) })
    await waitFor(() => expect(canvas.props.setupItems?.length).toBe(1))
    await waitFor(() => expect(container.textContent).toContain('DINNER FORK — 1 SHORT'))
    expect(container.textContent).toContain('4 EA REQUIRED / 3 EA AVAILABLE')
    expect(container.textContent).toContain('SALT SHAKER')
    expect(container.textContent).toContain('1 EA REQUIRED / 5 EA AVAILABLE')

    // The selected single table gets the compact table-top preview card.
    act(() => canvas.props.onSetupItemClick(canvas.props.setupItems[0].id, false))
    await waitFor(() => expect(canvas.props.setupSelectedIds).toHaveLength(1))
    expect(container.querySelector('[data-testid="table-top-card"]')).toBeTruthy()
    const preview = container.querySelector('[data-testid="table-top-preview"]')!
    expect(preview).toBeTruthy()
    expect(container.querySelectorAll('[data-testid="table-top-item"][data-kind="CUTLERY"]').length).toBeGreaterThan(0)
    // Preview chairs use the canvas offset: a 45 cm chair's centre is 22.5 cm
    // outside the 80×80 table edge, so its inner edge sits at y = 0.
    const previewChairs = [...preview.querySelectorAll('[data-testid="table-top-chair"]')].map((g) => {
      const m = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(g.getAttribute('transform') ?? '')
      return { x: Number(m?.[1] ?? NaN), y: Number(m?.[2] ?? NaN) }
    })
    const topChair = previewChairs.reduce((a, b) => (b.y < a.y ? b : a))
    expect(topChair.x).toBeCloseTo(40, 1)
    expect(topChair.y).toBeCloseTo(-22.5, 1)
    expect(topChair.y + 22.5).toBeCloseTo(0, 1)

    // Removing the table clears the required lines.
    fireEvent.keyDown(canvasRoot(container), { key: 'Delete' })
    await waitFor(() => expect(canvas.props.setupItems).toHaveLength(0))
    await waitFor(() => expect(container.textContent).toContain('NO ATTACHED ITEMS ON THIS LAYOUT'))
  })

  it('moves a dragged setup item and undoes it', async () => {
    canvas.props = null
    mockSetupEditor({ items: [setupItem('a', 0)] })
    const { container } = await loadDefaultSetup(1)
    act(() => canvas.props.onSetupItemsDragEnd([{ id: 'a', x: 120, y: 80 }]))
    await waitFor(() => expect(canvas.props.setupItems[0].x).toBe(120))
    expect(canvas.props.setupItems[0].y).toBe(80)
    fireEvent.keyDown(canvasRoot(container), { key: 'z', ctrlKey: true })
    await waitFor(() => expect(canvas.props.setupItems[0].x).toBe(0))
    expect(canvas.props.setupItems[0].y).toBe(0)
  })

  it('multi-selects with ctrl-click, shows the selection tray and deselects on Escape', async () => {
    canvas.props = null
    mockSetupEditor({ items: [setupItem('a', 0), setupItem('b', 100)] })
    const { container, getByTestId } = await loadDefaultSetup(2)
    act(() => canvas.props.onSetupItemClick('a', false))
    act(() => canvas.props.onSetupItemClick('b', true))
    await waitFor(() => expect(canvas.props.setupSelectedIds).toEqual(['a', 'b']))
    expect(getByTestId('status-bar').textContent).toContain('2 SELECTED')
    const tray = getByTestId('selection-tray')
    fireEvent.click(tray.querySelectorAll('button')[0])
    await waitFor(() => expect(canvas.props.setupSelectedIds).toEqual(['b']))
    fireEvent.keyDown(canvasRoot(container), { key: 'Escape' })
    await waitFor(() => expect(canvas.props.setupSelectedIds).toEqual([]))
  })

  it('supports Ctrl+A, Ctrl+C/V and Ctrl+D with fresh ids, offsets and table numbers', async () => {
    canvas.props = null
    mockSetupEditor({
      items: [{ ...setupItem('a', 0), assignedNumber: '1' }],
      furniture: [{ ...roundFurniture, tableNumbers: ['1', '2', '3', '4', '5'] }],
    })
    const { container } = await loadDefaultSetup(1)
    fireEvent.keyDown(canvasRoot(container), { key: 'a', ctrlKey: true })
    await waitFor(() => expect(canvas.props.setupSelectedIds).toEqual(['a']))

    fireEvent.keyDown(canvasRoot(container), { key: 'c', ctrlKey: true })
    fireEvent.keyDown(canvasRoot(container), { key: 'v', ctrlKey: true })
    await waitFor(() => expect(canvas.props.setupItems).toHaveLength(2))
    const pasted = canvas.props.setupItems[1]
    expect(pasted.id.startsWith('new_setup_')).toBe(true)
    expect(pasted.id).not.toBe('a')
    expect(pasted.x).toBe(50)
    expect(pasted.y).toBe(50)
    expect(pasted.assignedNumber).toBe('2')
    expect(pasted.label).toBe('2')
    expect(canvas.props.setupSelectedIds).toEqual([pasted.id])

    fireEvent.keyDown(canvasRoot(container), { key: 'd', ctrlKey: true })
    await waitFor(() => expect(canvas.props.setupItems).toHaveLength(3))
    const dup = canvas.props.setupItems[2]
    expect(dup.id.startsWith('new_setup_')).toBe(true)
    expect(dup.id).not.toBe(pasted.id)
    expect(dup.x).toBe(100)
    expect(dup.y).toBe(100)
    expect(dup.assignedNumber).toBe('3')
  })

  it('groups with Ctrl+G and ungroups with Ctrl+Shift+G', async () => {
    canvas.props = null
    mockSetupEditor({ items: [setupItem('a', 0), setupItem('b', 200, 100)] })
    const { container } = await loadDefaultSetup(2)
    fireEvent.keyDown(canvasRoot(container), { key: 'a', ctrlKey: true })
    await waitFor(() => expect(canvas.props.setupSelectedIds).toHaveLength(2))
    fireEvent.keyDown(canvasRoot(container), { key: 'g', ctrlKey: true })
    await waitFor(() => expect(canvas.props.setupItems[0].tableGroupId).toBeTruthy())
    expect(canvas.props.setupItems[0].tableGroupId).toBe(canvas.props.setupItems[1].tableGroupId)
    fireEvent.keyDown(canvasRoot(container), { key: 'a', ctrlKey: true })
    fireEvent.keyDown(canvasRoot(container), { key: 'g', ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(canvas.props.setupItems[0].tableGroupId).toBeNull())
  })

  it('renames inline on double-click (Enter commits, Escape cancels)', async () => {
    canvas.props = null
    mockSetupEditor({ items: [setupItem('a', 0)] })
    const { container, findByTestId, queryByTestId } = await loadDefaultSetup(1)
    act(() => canvas.props.onSetupItemDoubleClick('a'))
    const input = await findByTestId('inline-rename') as HTMLInputElement
    expect(input.value).toBe('a')
    fireEvent.change(input, { target: { value: '12' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(canvas.props.setupItems[0].assignedNumber).toBe('12'))
    expect(canvas.props.setupItems[0].label).toBe('12')
    expect(queryByTestId('inline-rename')).toBeNull()
    expect(container.textContent).toContain('UNSAVED · RENAMED')

    act(() => canvas.props.onSetupItemDoubleClick('a'))
    const input2 = await findByTestId('inline-rename')
    fireEvent.change(input2, { target: { value: '99' } })
    fireEvent.keyDown(input2, { key: 'Escape' })
    await waitFor(() => expect(queryByTestId('inline-rename')).toBeNull())
    expect(canvas.props.setupItems[0].assignedNumber).toBe('12')
  })

  it('exposes the table number in the inspector and commits on blur', async () => {
    canvas.props = null
    mockSetupEditor({ items: [setupItem('a', 0)] })
    const { container, getByDisplayValue } = await loadDefaultSetup(1)
    act(() => canvas.props.onSetupItemClick('a', false))
    await waitFor(() => expect(getByDisplayValue('a')).toBeTruthy())
    const input = getByDisplayValue('a') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'T7' } })
    fireEvent.blur(input)
    await waitFor(() => expect(canvas.props.setupItems[0].assignedNumber).toBe('T7'))
    expect(canvas.props.setupItems[0].label).toBe('T7')
    expect(container.textContent).toContain('UNSAVED · RENAMED')

    // Escape cancels a draft edit instead of committing on the blur it triggers.
    const input2 = container.querySelector('[data-testid="setup-number-input"]') as HTMLInputElement
      ?? (Array.from(container.querySelectorAll('input')).find((el) => (el as HTMLInputElement).value === 'T7') as HTMLInputElement)
    fireEvent.change(input2, { target: { value: 'ZZ' } })
    fireEvent.keyDown(input2, { key: 'Escape' })
    expect(canvas.props.setupItems[0].assignedNumber).toBe('T7')

    // Enter commits the draft too.
    fireEvent.change(input2, { target: { value: 'T8' } })
    fireEvent.keyDown(input2, { key: 'Enter' })
    await waitFor(() => expect(canvas.props.setupItems[0].assignedNumber).toBe('T8'))
    expect(canvas.props.setupItems[0].label).toBe('T8')
  })

  it('resizes via handles, confirms the furniture master and resizes every placement', async () => {
    canvas.props = null
    const mock = mockSetupEditor({ items: [setupItem('a', 0), setupItem('b', 200)] })
    vi.stubGlobal('confirm', vi.fn(() => true))
    const { container } = await loadDefaultSetup(2)
    act(() => canvas.props.onSetupItemResizeStart('a'))
    act(() => canvas.props.onSetupItemResize('a', 0, 0, 120, 80))
    await waitFor(() => expect(canvas.props.setupItems[0].width).toBe(120))
    await act(async () => { await canvas.props.onSetupItemResizeEnd('a', 120, 80) })
    await waitFor(() => expect(mock.furniturePuts).toHaveLength(1))
    expect(mock.furniturePuts[0].url).toBe('/api/admin/furniture/f-round')
    expect(mock.furniturePuts[0].body).toMatchObject({ width: 120, depth: 80 })
    await waitFor(() => expect(canvas.props.setupItems[1].width).toBe(120))
    expect(canvas.props.setupItems[1].depth).toBe(80)
    expect(container.textContent).toContain('RESIZED')
  })

  it('reverts a resize when the user cancels the furniture-master confirmation', async () => {
    canvas.props = null
    const mock = mockSetupEditor({ items: [setupItem('a', 0)] })
    vi.stubGlobal('confirm', vi.fn(() => false))
    await loadDefaultSetup(1)
    act(() => canvas.props.onSetupItemResizeStart('a'))
    act(() => canvas.props.onSetupItemResize('a', 0, 0, 150, 60))
    await waitFor(() => expect(canvas.props.setupItems[0].width).toBe(150))
    await act(async () => { await canvas.props.onSetupItemResizeEnd('a', 150, 60) })
    await waitFor(() => expect(canvas.props.setupItems[0].width).toBe(80))
    expect(canvas.props.setupItems[0].depth).toBe(80)
    expect(mock.furniturePuts).toHaveLength(0)
  })

  it('moves a polygon zone vertex and recomputes its bounding box', async () => {
    canvas.props = null
    mockSetupEditor({
      items: [],
      zones: [{
        id: 'z1', x: 100, y: 100, width: 100, height: 80, sectionId: 'sec1',
        vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }],
      }],
    })
    await loadDefaultSetup(0)
    await waitFor(() => expect(canvas.props.zones).toHaveLength(1))
    act(() => canvas.props.onZoneResizeStart())
    act(() => canvas.props.onZoneVertexMove('z1', 0, 80, 90))
    await waitFor(() => expect(canvas.props.zones[0].x).toBe(80))
    expect(canvas.props.zones[0].y).toBe(90)
    expect(canvas.props.zones[0].width).toBe(120)
    expect(canvas.props.zones[0].height).toBe(90)
  })

  it('opens a canvas context menu with duplicate and rotate actions', async () => {
    canvas.props = null
    mockSetupEditor({ items: [setupItem('a', 0)] })
    const { findByTestId, queryByTestId } = await loadDefaultSetup(1)
    act(() => canvas.props.onSetupItemClick('a', false))
    act(() => canvas.props.onContextMenu({ kind: 'setup', id: 'a', clientX: 30, clientY: 40 }))
    let menu = await findByTestId('canvas-context-menu')
    expect(menu.textContent).toContain('ROTATE 90°')
    fireEvent.click(Array.from(menu.querySelectorAll('button')).find((b) => b.textContent === 'DUPLICATE')!)
    await waitFor(() => expect(canvas.props.setupItems).toHaveLength(2))
    expect(queryByTestId('canvas-context-menu')).toBeNull()

    act(() => canvas.props.onSetupItemClick('a', false))
    act(() => canvas.props.onContextMenu({ kind: 'setup', id: 'a', clientX: 30, clientY: 40 }))
    menu = await findByTestId('canvas-context-menu')
    fireEvent.click(Array.from(menu.querySelectorAll('button')).find((b) => b.textContent === 'ROTATE 90°')!)
    await waitFor(() => expect(canvas.props.setupItems[0].rotation).toBe(90))
  })

  it('shows mode-aware collapsible panels and keeps the underlay mounted in base mode', async () => {
    canvas.props = null
    mockPlanWithUnderlay([])
    const { getByTestId, queryByTestId } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />
    )
    await waitFor(() => expect(canvas.props?.background).toBeTruthy())
    expect(getByTestId('right-panel').getAttribute('data-mode')).toBe('base-plan')
    expect(getByTestId('underlay-panel')).toBeTruthy()
    expect(queryByTestId('palette-section')).toBeNull()
    const section = getByTestId('underlay-section')
    const toggle = section.querySelector('button')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  })

  it('shows palette, inventory totals and layers in table layout mode', async () => {
    canvas.props = null
    mockSetupEditor({ items: [] })
    const { getByTestId, queryByTestId, getByTitle } = await loadDefaultSetup(0)
    expect(getByTestId('right-panel').getAttribute('data-mode')).toBe('table-layout')
    expect(getByTestId('palette-section')).toBeTruthy()
    expect(getByTestId('inventory-section')).toBeTruthy()
    expect(getByTestId('layers-section')).toBeTruthy()
    expect(queryByTestId('underlay-panel')).toBeNull()
    expect(getByTitle(/DRAG OR CLICK TO PLACE/)).toBeTruthy()
  })

  it('shows cursor cm, zoom % and updates zoom via FIT / SEL', async () => {
    canvas.props = null
    mockSetupEditor({ items: [setupItem('a', 0)] })
    const wSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
    const hSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    try {
      const { getByTestId, getByText } = await loadDefaultSetup(1)
      act(() => canvas.props.onCursorMove({ x: 123.4, y: 56.7 }))
      await waitFor(() => expect(getByTestId('cursor-position').textContent).toContain('123, 57 CM'))
      act(() => canvas.props.onCursorMove(null))
      await waitFor(() => expect(getByTestId('cursor-position').textContent).toContain('—'))
      expect(getByTestId('zoom-level').textContent).toContain('100%')

      act(() => canvas.props.onSetupItemClick('a', false))
      await waitFor(() => expect((getByText('SEL').closest('button') as HTMLButtonElement).disabled).toBe(false))
      fireEvent.click(getByText('SEL'))
      await waitFor(() => expect(getByTestId('zoom-level').textContent).toContain('500%'))
      fireEvent.click(getByText('FIT'))
      await waitFor(() => expect(getByTestId('zoom-level').textContent).toContain('100%'))
    } finally {
      wSpy.mockRestore()
      hSpy.mockRestore()
    }
  })

  it('wires the 45° rotation snap checkbox to the canvas', async () => {
    canvas.props = null
    mockSetupEditor({ items: [setupItem('a', 0)] })
    const { getByLabelText } = await loadDefaultSetup(1)
    const box = getByLabelText(/45°/) as HTMLInputElement
    expect(canvas.props.snap45Enabled).toBe(false)
    fireEvent.click(box)
    await waitFor(() => expect(canvas.props.snap45Enabled).toBe(true))
  })

  it('ignores canvas shortcuts while typing in a panel input', async () => {
    canvas.props = null
    mockSetupEditor({ items: [setupItem('a', 0), setupItem('b', 100)] })
    const { getByPlaceholderText } = await loadDefaultSetup(2)
    const search = getByPlaceholderText('SEARCH...')
    fireEvent.keyDown(search, { key: 'a', ctrlKey: true })
    fireEvent.keyDown(search, { key: 'Delete' })
    expect(canvas.props.setupSelectedIds ?? []).toEqual([])
    expect(canvas.props.setupItems).toHaveLength(2)
  })

  it('saves setup items with override, chairs, and remaps undo ids across SAVE', async () => {
    canvas.props = null
    const mock = mockSetupEditor({ items: [setupItem('a', 0)] })
    const { container, getByText, getByTestId } = await loadDefaultSetup(1)
    act(() => canvas.props.onSetupItemClick('a', false))
    act(() => canvas.props.onSetupItemsDragEnd([{ id: 'a', x: 100, y: 0 }]))
    await waitFor(() => expect(canvas.props.setupItems[0].x).toBe(100))

    act(() => canvas.props.onSetupItemDoubleClick('a'))
    const input = container.querySelector('[data-testid="inline-rename"]') as HTMLInputElement
    fireEvent.change(input, { target: { value: '12' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(canvas.props.setupItems[0].assignedNumber).toBe('12'))

    fireEvent.click(getByText('SAVE'))
    await waitFor(() => expect(mock.itemSaves).toHaveLength(1))
    const sent = mock.itemSaves[0].body.items[0]
    expect(sent).toMatchObject({ _clientId: 'a', assignedNumber: '12', label: '12' })
    expect(sent.chairs).toHaveLength(4)

    await waitFor(() => expect(canvas.props.setupItems[0].id).toBe('db-a'))
    await waitFor(() => expect(getByTestId('save-state').textContent).toBe('SAVED'))

    // Undo after SAVE restores with the remapped real id (never temp ids).
    fireEvent.keyDown(canvasRoot(container), { key: 'z', ctrlKey: true })
    await waitFor(() => expect(canvas.props.setupItems[0].assignedNumber).toBeNull())
    expect(canvas.props.setupItems[0].id).toBe('db-a')
    fireEvent.keyDown(canvasRoot(container), { key: 'z', ctrlKey: true })
    await waitFor(() => expect(canvas.props.setupItems[0].x).toBe(0))
    expect(canvas.props.setupItems[0].id).toBe('db-a')
  })

  // ── Review follow-ups: polygon resize, cancel, legacy numbering, menus, zones

  it('resizes polygon furniture once across live preview + confirm (no double-scale)', async () => {
    canvas.props = null
    const polyVerts = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }]
    const polyFurniture = {
      ...roundFurniture, id: 'f-poly', name: 'TRI', shape: 'POLYGON',
      width: 100, depth: 50, vertices: polyVerts,
    }
    const makePoly = (id: string, x: number) => {
      const it = setupItem(id, x, 0, 'f-poly') as any
      it.furnitureItem = {
        ...it.furnitureItem,
        elementWidth: 100, elementDepth: 50, elementShape: 'POLYGON', elementVertices: polyVerts,
      }
      return it
    }
    const mock = mockSetupEditor({
      items: [makePoly('a', 0), makePoly('b', 300)],
      furniture: [polyFurniture],
    })
    vi.stubGlobal('confirm', vi.fn(() => true))
    await loadDefaultSetup(2)
    expect(canvas.props.setupItems[0].vertices).toEqual(polyVerts)

    act(() => canvas.props.onSetupItemResizeStart('a'))
    act(() => canvas.props.onSetupItemResize('a', 0, 0, 200, 100))
    await waitFor(() => expect(canvas.props.setupItems[0].width).toBe(200))
    // Live preview scales the polygon once to the new bounding box.
    expect(canvas.props.setupItems[0].vertices).toEqual([
      { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 },
    ])

    await act(async () => { await canvas.props.onSetupItemResizeEnd('a', 200, 100) })
    await waitFor(() => expect(mock.furniturePuts).toHaveLength(1))
    expect(mock.furniturePuts[0].body).toMatchObject({ width: 200, depth: 100, shape: 'POLYGON' })
    expect(mock.furniturePuts[0].body.vertices).toEqual([
      { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 },
    ])
    await waitFor(() => expect(canvas.props.setupItems[1].width).toBe(200))
    // Confirm must not scale the already-scaled preview vertices again (400 would be the bug).
    expect(canvas.props.setupItems[0].vertices).toEqual([
      { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 },
    ])
    expect(canvas.props.setupItems[1].vertices).toEqual([
      { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 },
    ])
  })

  it('reverts polygon resize vertices when the resize is cancelled', async () => {
    canvas.props = null
    const polyVerts = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }]
    const polyFurniture = {
      ...roundFurniture, id: 'f-poly', name: 'TRI', shape: 'POLYGON',
      width: 100, depth: 50, vertices: polyVerts,
    }
    const it = setupItem('a', 0, 0, 'f-poly') as any
    it.furnitureItem = {
      ...it.furnitureItem,
      elementWidth: 100, elementDepth: 50, elementShape: 'POLYGON', elementVertices: polyVerts,
    }
    mockSetupEditor({ items: [it], furniture: [polyFurniture] })
    await loadDefaultSetup(1)
    act(() => canvas.props.onSetupItemResizeStart('a'))
    act(() => canvas.props.onSetupItemResize('a', 0, 0, 150, 75))
    await waitFor(() => expect(canvas.props.setupItems[0].width).toBe(150))
    expect(canvas.props.setupItems[0].vertices).toEqual([
      { x: 0, y: 0 }, { x: 150, y: 0 }, { x: 150, y: 75 }, { x: 0, y: 75 },
    ])
    act(() => canvas.props.onSetupItemResizeCancel('a'))
    await waitFor(() => expect(canvas.props.setupItems[0].width).toBe(100))
    expect(canvas.props.setupItems[0].depth).toBe(50)
    expect(canvas.props.setupItems[0].vertices).toEqual(polyVerts)
  })

  it('allocates fresh table numbers for legacy tableProfileId-only placements', async () => {
    canvas.props = null
    const legacy = setupItem('a', 0, 0, 'f-legacy') as any
    legacy.furnitureItemId = null
    legacy.tableProfileId = 'f-legacy'
    legacy.assignedNumber = '1'
    legacy.label = '1'
    mockSetupEditor({
      items: [legacy],
      furniture: [{ ...roundFurniture, id: 'f-legacy', name: 'LEGACY', tableNumbers: ['1', '2'] }],
    })
    const { container } = await loadDefaultSetup(1)
    fireEvent.keyDown(canvasRoot(container), { key: 'a', ctrlKey: true })
    await waitFor(() => expect(canvas.props.setupSelectedIds).toEqual(['a']))
    fireEvent.keyDown(canvasRoot(container), { key: 'd', ctrlKey: true })
    await waitFor(() => expect(canvas.props.setupItems).toHaveLength(2))
    expect(canvas.props.setupItems[1].assignedNumber).toBe('2')
    expect(canvas.props.setupItems[1].label).toBe('2')
  })

  it('context menu can group, ungroup and delete a selection', async () => {
    canvas.props = null
    mockSetupEditor({ items: [setupItem('a', 0), setupItem('b', 200, 100)] })
    const { findByTestId, getByTestId } = await loadDefaultSetup(2)
    act(() => canvas.props.onSetupItemClick('a', false))
    act(() => canvas.props.onSetupItemClick('b', true))
    act(() => canvas.props.onContextMenu({ kind: 'setup', id: 'a', clientX: 10, clientY: 10 }))
    let menu = await findByTestId('canvas-context-menu')
    fireEvent.click(Array.from(menu.querySelectorAll('button')).find((b) => b.textContent === 'GROUP')!)
    await waitFor(() => expect(canvas.props.setupItems[0].tableGroupId).toBeTruthy())

    act(() => canvas.props.onSetupItemClick('a', false))
    act(() => canvas.props.onContextMenu({ kind: 'setup', id: 'a', clientX: 10, clientY: 10 }))
    menu = await findByTestId('canvas-context-menu')
    fireEvent.click(Array.from(menu.querySelectorAll('button')).find((b) => b.textContent === 'UNGROUP')!)
    await waitFor(() => expect(canvas.props.setupItems[0].tableGroupId).toBeNull())

    act(() => canvas.props.onSetupItemClick('a', false))
    act(() => canvas.props.onContextMenu({ kind: 'setup', id: 'a', clientX: 10, clientY: 10 }))
    menu = await findByTestId('canvas-context-menu')
    fireEvent.click(Array.from(menu.querySelectorAll('button')).find((b) => b.textContent === 'DELETE')!)
    await waitFor(() => expect(canvas.props.setupItems).toHaveLength(1))
    expect(getByTestId('status-bar')).toBeTruthy()
  })

  it('selecting a zone from the base-plan zones list enters zone mode so inspector/delete work', async () => {
    canvas.props = null
    mockSetupEditor({
      items: [],
      zones: [{
        id: 'z1', x: 100, y: 100, width: 100, height: 80, sectionId: 'sec1',
        vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }],
      }],
    })
    const { getByTestId } = render(
      <FloorPlanEditor plan={mockPlan} sections={mockSections} onBack={vi.fn()} />,
    )
    await waitFor(() => expect(canvas.props.zones).toHaveLength(1))
    const section = getByTestId('zones-section')
    fireEvent.click(section.querySelector('div.cursor-pointer')!)
    await waitFor(() => expect(canvas.props.zoneDrawing).toBe(true))
    expect(canvas.props.selectedZoneId).toBe('z1')
  })
})
