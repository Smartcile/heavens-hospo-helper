import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { InfoTip, MetricLabel } from '@/components/ui/InfoTip'
import { WIDGET_HELP } from '@/lib/widget-help'

const HELP_ID = 'SALES_PACE.EXPECTED_TO_DATE'
const HELP = WIDGET_HELP[HELP_ID]
const BUTTON_NAME = `WHAT IS ${HELP.term}?`

function renderTip() {
  render(<InfoTip helpId={HELP_ID} />)
  return screen.getByRole('button', { name: BUTTON_NAME })
}

describe('InfoTip', () => {
  it('renders a closed accessible ? button with no tooltip in the DOM', () => {
    const button = renderTip()
    expect(button.textContent).toBe('?')
    expect(button.getAttribute('type')).toBe('button')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.getAttribute('aria-controls')).toBeTruthy()
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(screen.queryByText(HELP.body)).toBeNull()
  })

  it('opens and closes on click, linking the tooltip by aria-controls', () => {
    const button = renderTip()
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    const tip = screen.getByRole('tooltip')
    expect(tip.id).toBe(button.getAttribute('aria-controls'))
    expect(tip.textContent).toContain(HELP.term)
    expect(tip.textContent).toContain(HELP.body)

    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(screen.queryByText(HELP.body)).toBeNull()
  })

  it('opens on hover and closes on mouse leave', () => {
    const button = renderTip()
    fireEvent.mouseEnter(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('tooltip').textContent).toContain(HELP.body)

    fireEvent.mouseLeave(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('opens on keyboard focus and closes on blur', () => {
    const button = renderTip()
    fireEvent.focus(button)
    expect(screen.getByRole('tooltip')).toBeTruthy()

    fireEvent.blur(button)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('pins the popover on click so leaving the hover area keeps it open', () => {
    const button = renderTip()
    fireEvent.mouseEnter(button)
    fireEvent.click(button)
    fireEvent.mouseLeave(button)
    expect(screen.getByRole('tooltip')).toBeTruthy()

    fireEvent.click(button)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('closes on Escape and returns focus to the button', () => {
    const button = renderTip()
    fireEvent.click(button)
    expect(screen.getByRole('tooltip')).toBeTruthy()

    fireEvent.keyDown(button, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(document.activeElement).toBe(button)
  })

  it('closes on an outside pointerdown but stays open for a pointerdown inside the popover', () => {
    const button = renderTip()
    fireEvent.click(button)
    const tip = screen.getByRole('tooltip')
    fireEvent.pointerDown(tip)
    expect(screen.getByRole('tooltip')).toBeTruthy()

    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(button.getAttribute('aria-expanded')).toBe('false')
  })

  it('flips the popover to the left edge when it would overflow the right side of the viewport', () => {
    const originalWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({
        x: 300,
        y: 100,
        left: 300,
        top: 100,
        right: 324,
        bottom: 124,
        width: 24,
        height: 24,
        toJSON: () => ({}),
      } as DOMRect)
    try {
      const button = renderTip()
      fireEvent.click(button)
      const tip = screen.getByRole('tooltip')
      expect(tip.className).toContain('right-0')
      expect(tip.className).not.toContain('left-0')
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
    }
  })
})

describe('MetricLabel', () => {
  it('keeps the label text as its own node and opens the explanation beside it', () => {
    render(
      <MetricLabel helpId="SALES_PACE.BUDGET" className="label-class">
        BUDGET
      </MetricLabel>,
    )
    const label = screen.getByText('BUDGET')
    expect(label.firstChild?.nodeType).toBe(Node.TEXT_NODE)
    expect(label.firstChild?.textContent).toBe('BUDGET')
    const button = screen.getByRole('button', { name: 'WHAT IS BUDGET?' })
    expect(label.contains(button)).toBe(true)

    fireEvent.click(button)
    expect(screen.getByRole('tooltip').textContent).toContain(
      WIDGET_HELP['SALES_PACE.BUDGET'].body,
    )
  })
})
