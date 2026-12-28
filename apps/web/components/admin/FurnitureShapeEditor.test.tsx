import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { FurnitureShapeEditor } from '@/components/admin/FurnitureShapeEditor'

const L_SHAPE = [
  { x: 0, y: 0 },
  { x: 200, y: 0 },
  { x: 200, y: 100 },
  { x: 100, y: 100 },
  { x: 100, y: 200 },
  { x: 0, y: 200 },
]

function parseViewBox(attr: string | null) {
  const [x, y, width, height] = (attr ?? '').split(' ').map(Number)
  return { x, y, width, height }
}

function chairCentres(container: HTMLElement): { x: number; y: number }[] {
  return [...container.querySelectorAll('[data-testid="table-top-chair"]')].map((g) => {
    const m = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(g.getAttribute('transform') ?? '')
    return { x: Number(m?.[1] ?? NaN), y: Number(m?.[2] ?? NaN) }
  })
}

function base(over: Partial<Parameters<typeof FurnitureShapeEditor>[0]> = {}) {
  return {
    shape: 'RECTANGLE' as const,
    width: 120,
    depth: 60,
    vertices: null,
    seatingDensity: 60,
    maxHeadChairs: 1,
    onChange: vi.fn(),
    ...over,
  }
}

describe('FurnitureShapeEditor', () => {
  it('previews a rectangle without offering drawing tools', () => {
    render(<FurnitureShapeEditor {...base()} />)
    expect(screen.getByText('PREVIEW')).toBeTruthy()
    expect(screen.queryByText('DRAW SHAPE')).toBeNull()
  })

  it('offers drawing tools for a custom shape', () => {
    render(<FurnitureShapeEditor {...base({ shape: 'POLYGON', vertices: null })} />)
    expect(screen.getByText('SHAPE OUTLINE')).toBeTruthy()
    expect(screen.getByText('DRAW SHAPE')).toBeTruthy()
  })

  it('reports live seat count from the shape', () => {
    // A 120x60 at 60cm/chair seats 2 per long side, none on the 60cm heads
    // once the head cap of 1 is applied -> 4 total.
    render(<FurnitureShapeEditor {...base({ maxHeadChairs: 0 })} />)
    expect(screen.getByText(/4 SEATS/)).toBeTruthy()
  })

  it('reports area and edge length', () => {
    render(<FurnitureShapeEditor {...base()} />)
    // 120x60 cm = 0.72 m², perimeter 360cm
    expect(screen.getByText(/0\.72 m²/)).toBeTruthy()
    expect(screen.getByText(/360 cm EDGE/)).toBeTruthy()
  })

  it('offers REDRAW once a shape exists', () => {
    render(<FurnitureShapeEditor {...base({ shape: 'POLYGON', vertices: L_SHAPE })} />)
    expect(screen.getByText('REDRAW')).toBeTruthy()
  })

  it('draws a polygon outline for a custom shape', () => {
    const { container } = render(
      <FurnitureShapeEditor {...base({ shape: 'POLYGON', vertices: L_SHAPE, width: 200, depth: 200 })} />,
    )
    expect(container.querySelector('polygon')).toBeTruthy()
  })

  it('renders a draggable handle per vertex of a custom shape', () => {
    const { container } = render(
      <FurnitureShapeEditor {...base({ shape: 'POLYGON', vertices: L_SHAPE, width: 200, depth: 200 })} />,
    )
    // Chairs are circles too, so count only the vertex handles by their stroke.
    const handles = [...container.querySelectorAll('circle')].filter(
      (c) => c.getAttribute('stroke') === '#4488FF',
    )
    expect(handles.length).toBe(L_SHAPE.length)
  })

  it('shows drawing guidance and DONE while drawing', () => {
    render(<FurnitureShapeEditor {...base({ shape: 'POLYGON', vertices: null })} />)
    fireEvent.click(screen.getByText('DRAW SHAPE'))
    expect(screen.getByText(/CLICK TO PLACE POINTS/)).toBeTruthy()
    expect(screen.getByText('DONE (0)')).toBeTruthy()
  })

  it('cannot finish a shape with fewer than 3 points', () => {
    render(<FurnitureShapeEditor {...base({ shape: 'POLYGON', vertices: null })} />)
    fireEvent.click(screen.getByText('DRAW SHAPE'))
    expect(screen.getByText('DONE (0)').hasAttribute('disabled')).toBe(true)
  })

  it('returns to the idle state on cancel', () => {
    render(<FurnitureShapeEditor {...base({ shape: 'POLYGON', vertices: null })} />)
    fireEvent.click(screen.getByText('DRAW SHAPE'))
    fireEvent.click(screen.getByText('CANCEL'))
    expect(screen.getByText('DRAW SHAPE')).toBeTruthy()
  })

  it('warns about a self-crossing outline', () => {
    const bowtie = [
      { x: 0, y: 0 },
      { x: 100, y: 100 },
      { x: 100, y: 0 },
      { x: 0, y: 100 },
    ]
    render(<FurnitureShapeEditor {...base({ shape: 'POLYGON', vertices: bowtie, width: 100, depth: 100 })} />)
    expect(screen.getByText('EDGES CROSS OVER EACH OTHER')).toBeTruthy()
  })

  it('falls back to the bounding box when a custom shape has no vertices yet', () => {
    const { container } = render(
      <FurnitureShapeEditor {...base({ shape: 'POLYGON', vertices: null })} />,
    )
    // Still draws something rather than rendering an empty canvas.
    expect(container.querySelector('polygon')).toBeTruthy()
  })

  it('seats a round table all the way around', () => {
    render(<FurnitureShapeEditor {...base({ shape: 'CIRCLE', width: 150, depth: 150 })} />)
    // ~471cm circumference at 60cm each
    expect(screen.getByText(/7 SEATS/)).toBeTruthy()
  })

  // ── #634 — real-scale table-top preview

  it('draws chairs at their real footprint instead of fixed 14px squares', () => {
    const { container, unmount } = render(<FurnitureShapeEditor {...base()} />)
    const chairRect = container.querySelector('[data-testid="table-top-chair"] rect')!
    expect(chairRect.getAttribute('width')).toBe('45')
    expect(chairRect.getAttribute('height')).toBe('45')
    expect(chairRect.getAttribute('width')).not.toBe('14')
    unmount()

    const sized = render(
      <FurnitureShapeEditor {...base({ chairWidth: 38, chairDepth: 42 })} />,
    )
    const rect = sized.container.querySelector('[data-testid="table-top-chair"] rect')!
    expect(rect.getAttribute('width')).toBe('38')
    expect(rect.getAttribute('height')).toBe('42')
  })

  it('scales the viewBox with table size while chairs stay real-size', () => {
    const small = render(<FurnitureShapeEditor {...base({ width: 120, depth: 60 })} />)
    const smallView = parseViewBox(small.container.querySelector('svg')!.getAttribute('viewBox'))
    const smallChair = small.container.querySelector('[data-testid="table-top-chair"] rect')!
    expect(smallChair.getAttribute('width')).toBe('45')
    small.unmount()

    const large = render(<FurnitureShapeEditor {...base({ width: 240, depth: 120 })} />)
    const largeView = parseViewBox(large.container.querySelector('svg')!.getAttribute('viewBox'))
    const largeChair = large.container.querySelector('[data-testid="table-top-chair"] rect')!
    expect(largeChair.getAttribute('width')).toBe('45')
    expect(largeView.width / smallView.width).toBeGreaterThan(1.5)
  })

  it('seats chairs flush against the table edge (inner edge at y = 0), not over the table top', () => {
    const { container } = render(<FurnitureShapeEditor {...base()} />)
    const centres = chairCentres(container)
    expect(centres.length).toBeGreaterThan(0)
    const top = centres.reduce((a, b) => (b.y < a.y ? b : a))
    // 45 cm chair on a 120×60 table: centre sits depth/2 (22.5 cm) outside the
    // edge, so its inner edge is exactly the table edge at y = 0.
    expect(top.y).toBeCloseTo(-22.5, 1)
    expect(top.y + 22.5).toBeCloseTo(0, 1)

    const sized = render(
      <FurnitureShapeEditor {...base({ chairWidth: 38, chairDepth: 40 })} />,
    )
    const sizedTop = chairCentres(sized.container).reduce((a, b) => (b.y < a.y ? b : a))
    expect(sizedTop.y).toBeCloseTo(-20, 1)
    expect(sizedTop.y + 20).toBeCloseTo(0, 1)
  })

  it('fits the viewBox around chair extents for rectangle, circle and polygon shapes', () => {
    const rect = render(<FurnitureShapeEditor {...base()} />)
    const rectView = parseViewBox(rect.container.querySelector('svg')!.getAttribute('viewBox'))
    expect(rectView.x).toBeLessThan(0)
    expect(rectView.y).toBeLessThan(0)
    expect(rectView.x + rectView.width).toBeGreaterThan(120)
    expect(rectView.y + rectView.height).toBeGreaterThan(60)
    rect.unmount()

    const round = render(
      <FurnitureShapeEditor {...base({ shape: 'CIRCLE', width: 150, depth: 150 })} />,
    )
    const roundView = parseViewBox(round.container.querySelector('svg')!.getAttribute('viewBox'))
    expect(roundView.x).toBeLessThan(0)
    expect(roundView.y).toBeLessThan(0)
    expect(roundView.x + roundView.width).toBeGreaterThan(150)
    expect(roundView.y + roundView.height).toBeGreaterThan(150)
    round.unmount()

    const poly = render(
      <FurnitureShapeEditor {...base({ shape: 'POLYGON', vertices: L_SHAPE, width: 200, depth: 200 })} />,
    )
    const polyView = parseViewBox(poly.container.querySelector('svg')!.getAttribute('viewBox'))
    expect(polyView.x).toBeLessThan(0)
    expect(polyView.y).toBeLessThan(0)
    expect(polyView.x + polyView.width).toBeGreaterThan(200)
    expect(polyView.y + polyView.height).toBeGreaterThan(200)
  })

  it('renders attached BOM items auto-arranged around seats and centre', () => {
    const { container } = render(
      <FurnitureShapeEditor
        {...base({
          maxHeadChairs: 0,
          bomItems: [
            { inventoryItemId: 'inv-fork', name: 'CUTLERY SET', quantity: 2, perChair: true },
            { inventoryItemId: 'inv-salt', name: 'SALT & PEPPER SET', quantity: 1, perChair: false },
          ],
        })}
      />,
    )
    // 120×60 at 60cm/chair with no head chairs → 4 seats.
    expect(screen.getByText(/4 SEATS/)).toBeTruthy()
    const cutlery = container.querySelectorAll('[data-kind="CUTLERY"]')
    expect(cutlery).toHaveLength(4)
    expect(cutlery[0].getAttribute('aria-label')).toBe('CUTLERY SET ×2')
    expect(container.querySelectorAll('[data-kind="SALT_PEPPER"]')).toHaveLength(1)
  })
})
