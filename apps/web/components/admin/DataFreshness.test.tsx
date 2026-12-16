import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { DataFreshness } from '@/components/admin/DataFreshness'

describe('DataFreshness', () => {
  const now = new Date('2026-12-15T09:30:00Z')

  it('renders partial / truncated / last updated chips', () => {
    render(
      <DataFreshness
        partial
        truncated
        lastUpdatedAt="2026-12-15T09:25:00Z"
        timezone="UTC"
        now={now}
      />,
    )
    expect(screen.getByText('PARTIAL')).toBeTruthy()
    expect(screen.getByText('TRUNCATED')).toBeTruthy()
    expect(screen.getByText('LAST UPDATED 09:25')).toBeTruthy()
  })

  it('renders COMPLETE and MAY BE STALE labels', () => {
    render(
      <DataFreshness
        complete
        lastUpdatedAt="2026-12-15T08:00:00Z"
        timezone="UTC"
        now={now}
      />,
    )
    expect(screen.getByText('COMPLETE')).toBeTruthy()
    expect(screen.getByText('MAY BE STALE')).toBeTruthy()
  })

  it('renders nothing when there is nothing to say', () => {
    const { container } = render(<DataFreshness now={now} />)
    expect(container.firstChild).toBeNull()
  })
})
