import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { FeedbackStars } from '@/components/admin/FeedbackStars'

function slotKinds(root: HTMLElement): (string | null)[] {
  return Array.from(root.querySelectorAll('[data-star]')).map((slot) => slot.getAttribute('data-star'))
}

describe('FeedbackStars', () => {
  it('renders an accessible 5-star track for a 5-point rating', () => {
    render(<FeedbackStars rating={4} ratingScale={5} />)
    const stars = screen.getByRole('img', { name: '4 out of 5 stars' })
    expect(stars.getAttribute('data-testid')).toBe('feedback-stars')
    expect(slotKinds(stars)).toEqual(['full', 'full', 'full', 'full', 'empty'])
    const slots = Array.from(stars.querySelectorAll('[data-star]'))
    expect(slots).toHaveLength(5)
    for (const slot of slots) {
      expect(slot.getAttribute('aria-hidden')).toBe('true')
    }
    expect(slots.map((slot) => slot.textContent)).toEqual(['★', '★', '★', '★', '☆'])
  })

  it('renders a half star and the exact 10-point label for a 9/10 rating', () => {
    render(<FeedbackStars rating={9} ratingScale={10} />)
    const stars = screen.getByRole('img', { name: '9 out of 10 stars' })
    expect(slotKinds(stars)).toEqual(['full', 'full', 'full', 'full', 'half'])
    const half = stars.querySelector('[data-star="half"]') as HTMLElement
    expect(half.querySelector('.w-1\\/2.overflow-hidden')?.textContent).toBe('★')
  })

  it('renders nothing for missing ratings, missing scales, or unsupported scales', () => {
    const { container, rerender } = render(<FeedbackStars rating={null} ratingScale={5} />)
    expect(container.firstChild).toBeNull()

    rerender(<FeedbackStars rating={4} ratingScale={null} />)
    expect(container.firstChild).toBeNull()

    rerender(<FeedbackStars rating={3} ratingScale={3} />)
    expect(container.firstChild).toBeNull()

    rerender(<FeedbackStars rating={80} ratingScale={100} />)
    expect(container.firstChild).toBeNull()
  })
})
