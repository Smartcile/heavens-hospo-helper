// Presentational 5-star track for feedback ratings (#615). Pure display: the
// scale/rounding logic lives in lib/feedback.ts `starRating`. Renders nothing
// when the rating or scale is missing/unsupported so numeric-only rows stay clean.

import { starRating } from '@/lib/feedback'

export function FeedbackStars({
  rating,
  ratingScale,
}: {
  rating: number | null | undefined
  ratingScale: number | null | undefined
}) {
  const stars = starRating(rating, ratingScale)
  if (!stars) return null
  return (
    <span
      role="img"
      aria-label={stars.label}
      data-testid="feedback-stars"
      className="inline-flex items-center gap-0.5 whitespace-nowrap"
    >
      {stars.slots.map((slot, index) => (
        <span
          key={index}
          aria-hidden="true"
          data-star={slot}
          className="relative inline-block leading-none"
        >
          {slot === 'full' && <span className="text-warning">★</span>}
          {slot === 'empty' && <span className="text-grey-mid">☆</span>}
          {slot === 'half' && (
            <>
              <span className="text-grey-mid">☆</span>
              <span className="absolute inset-y-0 left-0 w-1/2 overflow-hidden text-warning">★</span>
            </>
          )}
        </span>
      ))}
    </span>
  )
}
