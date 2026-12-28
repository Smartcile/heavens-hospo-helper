import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react'

vi.stubGlobal('ResizeObserver', vi.fn(() => ({ observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() })))

const canvas = vi.hoisted(() => ({ props: null as any }))
vi.mock('@/components/admin/floorplan-pixi', () => ({
  FloorPlanPixiCanvas: (props: any) => {
    canvas.props = props
    return null
  },
}))

import { WorkerFloorPlan } from '@/components/worker/WorkerFloorPlan'

const setupItems = [
  {
    id: 'a', x: 0, y: 0, rotation: 0, label: '1', width: 80, depth: 80,
    shape: 'RECTANGLE', vertices: null, colour: '#e6c347', chairCount: 4,
    seatingDensity: 60, maxHeadChairs: 1, chairs: null,
    chairWidth: 42, chairDepth: 40,
    furnitureItemId: 'f1', tableProfileId: null, tableGroupId: 'g1', sectionId: null,
  },
  {
    id: 'b', x: 80, y: 0, rotation: 0, label: '2', width: 80, depth: 80,
    shape: 'RECTANGLE', vertices: null, colour: '#e6c347', chairCount: 4,
    seatingDensity: 60, maxHeadChairs: 1, chairs: null,
    furnitureItemId: 'f1', tableProfileId: null, tableGroupId: 'g1', sectionId: null,
  },
  {
    id: 'solo', x: 300, y: 0, rotation: 0, label: '3', width: 80, depth: 80,
    shape: 'RECTANGLE', vertices: null, colour: '#e6c347', chairCount: 4,
    seatingDensity: 60, maxHeadChairs: 1, chairs: null,
    furnitureItemId: 'f1', tableProfileId: null, tableGroupId: 'g-solo', sectionId: null,
  },
]

describe('WorkerFloorPlan', () => {
  beforeEach(() => {
    canvas.props = null
    vi.spyOn(global, 'fetch').mockImplementation(((url: string) => {
      if (url.startsWith('/api/worker/floorplan/setups?')) {
        return Promise.resolve({
          ok: true,
          json: async () => [{ id: 's1', name: 'WEDDING', isDefault: true, imageUrls: [] }],
        } as Response)
      }
      if (url === '/api/worker/floorplan/setups/s1') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ id: 's1', name: 'WEDDING', items: setupItems }),
        } as Response)
      }
      if (url === '/api/worker/session') {
        return Promise.resolve({ ok: true, json: async () => ({ allowedKeys: [] }) } as Response)
      }
      if (url === '/api/worker/floorplan/views') {
        return Promise.resolve({ ok: true, json: async () => [] } as Response)
      }
      if (url === '/api/worker/floorplan') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            id: 'plan-1', name: 'MAIN', slug: 'main', isDefault: true,
            roomWidth: 1000, roomDepth: 800, gridUnit: 50, elements: [],
          }),
        } as Response)
      }
      return Promise.resolve({ ok: true, json: async () => [] } as Response)
    }) as typeof fetch)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('renders default chairs and merged group outlines/chairs on the read-only canvas', async () => {
    const { container } = render(<WorkerFloorPlan />)
    await waitFor(() => expect(canvas.props?.setupItems).toBeDefined())

    let select!: HTMLSelectElement
    await waitFor(() => {
      select = container.querySelector('select') as HTMLSelectElement
      if (!select) throw new Error('setup select not rendered')
      expect(select.querySelector('option[value="s1"]')).toBeTruthy()
    })
    fireEvent.change(select, { target: { value: 's1' } })

    await waitFor(() => expect(canvas.props.setupItems?.length).toBe(3))

    // Untouched items get default chairs, even in the read-only view.
    expect(canvas.props.setupItems[0].chairs).toHaveLength(4)
    expect(canvas.props.setupItems[2].chairs).toHaveLength(4)

    // The route's real chair dimensions are forwarded to items + groups.
    expect(canvas.props.setupItems[0].chairWidth).toBe(42)
    expect(canvas.props.setupItems[0].chairDepth).toBe(40)
    // Items without chair dims fall back to 45 cm.
    expect(canvas.props.setupItems[1].chairWidth).toBe(45)
    expect(canvas.props.setupItems[1].chairDepth).toBe(45)

    // Two-member group gets a merged outline + perimeter chairs; a single-member
    // group renders through normal per-item chairs instead.
    expect(canvas.props.setupGroups).toHaveLength(1)
    expect(canvas.props.setupGroups[0].id).toBe('g1')
    expect(canvas.props.setupGroups[0].outline.length).toBeGreaterThan(0)
    expect(canvas.props.setupGroups[0].chairs.length).toBeGreaterThan(0)
    expect(canvas.props.setupGroups[0].chairWidth).toBe(42)
    expect(canvas.props.setupGroups[0].chairDepth).toBe(40)

    // Read-only: no drag/rotate/join handlers are wired.
    expect(canvas.props.onSetupItemsDragEnd).toBeUndefined()
    expect(canvas.props.onSetupItemClick).toBeUndefined()
    expect(canvas.props.onSetupSelectionRotate).toBeUndefined()
    expect(canvas.props.onSetupItemsJoin).toBeUndefined()
  })
})
