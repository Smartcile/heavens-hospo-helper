import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { TableTopPreview } from '@/components/TableTopPreview'

// Real 45 cm chair footprints seated flush against the table edge: the chair
// centre sits depth/2 outside the edge (same offset as the canvas).
const CHAIRS = [
  { x: 60, y: -22.5, rotation: -90 },
  { x: 60, y: 82.5, rotation: 90 },
  { x: -22.5, y: 30, rotation: 180 },
  { x: 142.5, y: 30, rotation: 0 },
]

const DEMO_BOM = [
  { inventoryItemId: 'inv-cutlery', name: 'CUTLERY SET', quantity: 2, perChair: true },
  { inventoryItemId: 'inv-napkin', name: 'LINEN NAPKIN', quantity: 1, perChair: true },
  { inventoryItemId: 'inv-glass', name: 'WINE GLASS', quantity: 2, perChair: true },
  { inventoryItemId: 'inv-plate', name: 'DINNER PLATE', quantity: 1, perChair: true },
  { inventoryItemId: 'inv-salt', name: 'SALT & PEPPER SET', quantity: 1, perChair: false },
  { inventoryItemId: 'inv-candle', name: 'TABLE CANDLE', quantity: 1, perChair: false },
  { inventoryItemId: 'inv-cloth', name: 'WHITE TABLECLOTH', quantity: 1, perChair: false },
]

describe('TableTopPreview', () => {
  it('draws the outline, chairs and auto-arranged place-setting markers', () => {
    const { container } = render(
      <TableTopPreview shape="RECTANGLE" width={120} depth={60} chairs={CHAIRS} bomItems={DEMO_BOM} />,
    )
    expect(container.querySelector('[data-testid="table-top-outline"]')).toBeTruthy()
    expect(container.querySelectorAll('[data-testid="table-top-chair"]')).toHaveLength(CHAIRS.length)

    const markers = [...container.querySelectorAll('[data-testid="table-top-item"]')]
    // 4 per-chair items × 4 seats + 3 per-table items.
    expect(markers).toHaveLength(4 * CHAIRS.length + 3)

    const countKind = (kind: string) => markers.filter((m) => m.getAttribute('data-kind') === kind).length
    expect(countKind('CUTLERY')).toBe(4)
    expect(countKind('NAPKIN')).toBe(4)
    expect(countKind('GLASS')).toBe(4)
    expect(countKind('PLATE')).toBe(4)
    expect(countKind('SALT_PEPPER')).toBe(1)
    expect(countKind('CANDLE')).toBe(1)
    expect(countKind('CLOTH')).toBe(1)

    // Per-table items are the only ones tagged with data-seat="table".
    expect(markers.filter((m) => m.getAttribute('data-seat') === 'table')).toHaveLength(3)
  })

  it('labels markers, including the ×N quantity badge', () => {
    const { container } = render(
      <TableTopPreview shape="RECTANGLE" width={120} depth={60} chairs={CHAIRS} bomItems={DEMO_BOM} />,
    )
    const cutlery = container.querySelector('[data-kind="CUTLERY"]')!
    expect(cutlery.getAttribute('aria-label')).toBe('CUTLERY SET ×2')
    expect(cutlery.querySelector('title')?.textContent).toBe('CUTLERY SET ×2')
    expect(cutlery.textContent).toContain('×2')

    const plate = container.querySelector('[data-kind="PLATE"]')!
    expect(plate.getAttribute('aria-label')).toBe('DINNER PLATE')
  })

  it('uses the real chair footprint instead of a fixed 14px square and fits the viewBox to chairs', () => {
    const { container } = render(
      <TableTopPreview
        shape="RECTANGLE"
        width={120}
        depth={60}
        chairs={CHAIRS}
        chairWidth={38}
        chairDepth={40}
        bomItems={[]}
      />,
    )
    const chairRect = container.querySelector('[data-testid="table-top-chair"] rect')!
    expect(chairRect.getAttribute('width')).toBe('38')
    expect(chairRect.getAttribute('height')).toBe('40')
    expect(chairRect.getAttribute('width')).not.toBe('14')

    const svg = container.querySelector('svg')!
    const [x, y, w, h] = svg.getAttribute('viewBox')!.split(' ').map(Number)
    // Chairs sit outside the 120×60 table, so the fitted view must extend past it.
    expect(x).toBeLessThan(0)
    expect(y).toBeLessThan(0)
    expect(x + w).toBeGreaterThan(120)
    expect(y + h).toBeGreaterThan(60)
  })

  it('renders a neutral marker with a short label for unknown item names', () => {
    const { container } = render(
      <TableTopPreview
        shape="CIRCLE"
        width={150}
        depth={150}
        chairs={[]}
        bomItems={[{ inventoryItemId: 'inv-weird', name: 'MYSTERY THING', quantity: 1, perChair: false }]}
      />,
    )
    const marker = container.querySelector('[data-testid="table-top-item"]')!
    expect(marker.getAttribute('data-kind')).toBe('OTHER')
    expect(marker.getAttribute('aria-label')).toBe('MYSTERY THING')
    expect(marker.querySelector('text')?.textContent).toBe('MT')
  })

  it('shows just the outline when no BOM items are attached', () => {
    const { container } = render(
      <TableTopPreview shape="RECTANGLE" width={120} depth={60} chairs={[]} bomItems={[]} />,
    )
    expect(container.querySelector('[data-testid="table-top-outline"]')).toBeTruthy()
    expect(container.querySelectorAll('[data-testid="table-top-item"]')).toHaveLength(0)
    expect(container.querySelectorAll('[data-testid="table-top-chair"]')).toHaveLength(0)
  })

  it('renders polygon/round shapes without clipping', () => {
    const verts = [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 100 },
      { x: 100, y: 100 },
      { x: 100, y: 200 },
      { x: 0, y: 200 },
    ]
    const { container } = render(
      <TableTopPreview shape="POLYGON" width={200} depth={200} vertices={verts} chairs={[]} bomItems={[]} />,
    )
    expect(container.querySelector('[data-testid="table-top-outline"]')).toBeTruthy()
  })
})
