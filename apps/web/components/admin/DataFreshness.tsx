'use client'

// Shared presentational completeness chip row for SwiftPOS-derived widgets
// (#373): PARTIAL / TRUNCATED / COMPLETE / LAST UPDATED HH:mm / MAY BE STALE.

import { describeCompleteness, type CompletenessInput } from '@/lib/data-health'

export function DataFreshness(props: CompletenessInput & { now?: Date }) {
  const view = describeCompleteness(props, props.now ?? new Date())
  if (view.labels.length === 0) return null
  return (
    <span className="inline-flex flex-wrap items-center gap-1 font-mono text-2xs uppercase tracking-wider">
      {view.labels.map((label) => {
        const tone =
          label === 'COMPLETE'
            ? 'border-success text-success'
            : label.startsWith('LAST UPDATED')
              ? 'border-grey-mid text-grey-light'
              : 'border-warning text-warning'
        return (
          <span key={label} className={`border px-1.5 py-0.5 ${tone}`}>
            {label}
          </span>
        )
      })}
    </span>
  )
}
