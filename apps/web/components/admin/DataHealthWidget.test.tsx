import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { DataHealthWidget } from '@/components/admin/DataHealthWidget'
import type { DataHealthView } from '@/lib/data-health'

function view(overrides: Partial<DataHealthView> = {}): DataHealthView {
  return {
    configured: true,
    tone: 'OK',
    identityStatus: 'OK',
    authMode: 'TOKEN',
    authConfigured: true,
    lastCheckAt: '2026-11-12T15:55:00Z',
    lastCheckClock: '09:25',
    lastCheckAge: '5 MIN AGO',
    stale: false,
    failed: false,
    neverChecked: false,
    source: 'HEALTH',
    sources: [
      { name: 'RAW', state: 'FRESH', expected: true, ageLabel: '4 MIN AGO' },
      { name: 'TABLETRACKING', state: 'FRESH', expected: true, ageLabel: '3 MIN AGO' },
    ],
    warehouseAge: '4 MIN AGO',
    degraded: false,
    unreadable: false,
    warnings: [],
    ...overrides,
  }
}

describe('DataHealthWidget', () => {
  it('renders the fresh state with identity, auth, source rows, warehouse age and settings link', () => {
    render(<DataHealthWidget data={view()} />)

    expect(screen.getByText('SWIFTPOS DATA HEALTH')).toBeTruthy()
    expect(screen.getByText('OK')).toBeTruthy()
    expect(screen.getByText('IDENTITY: OK')).toBeTruthy()
    expect(screen.getByText('AUTH: TOKEN — TOKEN CONFIGURED')).toBeTruthy()
    expect(screen.getByText('LAST CHECK: 09:25 · 5 MIN AGO')).toBeTruthy()
    expect(screen.getByText('WAREHOUSE SYNC: 4 MIN AGO')).toBeTruthy()
    expect(screen.getByText('RAW')).toBeTruthy()
    expect(screen.getByText('FRESH · 4 MIN AGO')).toBeTruthy()
    expect(screen.getByText('TABLETRACKING')).toBeTruthy()
    const link = screen.getByRole('link', { name: /SETTINGS → SWIFT POS/ })
    expect(link.getAttribute('href')).toBe('/admin/settings?tab=swiftpos')
  })

  it('renders the stale state with a warning', () => {
    render(
      <DataHealthWidget
        data={view({
          tone: 'WARN',
          stale: true,
          lastCheckAge: '2 DAYS AGO',
          warnings: ['LAST CHECK IS STALE — 2 DAYS AGO'],
        })}
      />,
    )

    expect(screen.getByText('ATTENTION')).toBeTruthy()
    expect(screen.getByText('LAST CHECK IS STALE — 2 DAYS AGO')).toBeTruthy()
  })

  it('renders the unavailable state when the check failed / health is unreadable', () => {
    render(
      <DataHealthWidget
        data={view({
          tone: 'DANGER',
          failed: true,
          unreadable: true,
          degraded: true,
          sources: [],
          source: 'HEALTH',
          warnings: [
            'LAST CHECK FAILED — RUN TEST CONNECTION',
            'HEALTH UNAVAILABLE — ALL SOURCES UNREADABLE',
          ],
        })}
      />,
    )

    expect(screen.getByText('UNAVAILABLE')).toBeTruthy()
    expect(screen.getByText('LAST CHECK FAILED — RUN TEST CONNECTION')).toBeTruthy()
    expect(screen.getByText('HEALTH UNAVAILABLE — ALL SOURCES UNREADABLE')).toBeTruthy()
    expect(screen.getByText('NO PER-SOURCE DETAIL IN CACHED SNAPSHOT — RUN TEST CONNECTION')).toBeTruthy()
  })

  it('renders the not-configured state when there is no URL', () => {
    render(<DataHealthWidget data={null} />)

    expect(screen.getByText('SWIFTPOS DATA HEALTH')).toBeTruthy()
    expect(screen.getByText(/SWIFTDOSNET NOT CONFIGURED/)).toBeTruthy()
    expect(screen.getByRole('link', { name: /SETTINGS → SWIFT POS/ })).toBeTruthy()
  })
})

describe('DataHealthWidget location filter caption (#443)', () => {
  it('shows the venue-wide connection health caption when a location filter is active', () => {
    render(<DataHealthWidget data={view()} locationFilterActive />)
    expect(screen.getByText('CONNECTION HEALTH — VENUE-WIDE')).toBeTruthy()
  })

  it('omits the caption without a location filter', () => {
    render(<DataHealthWidget data={view()} />)
    expect(screen.queryByText('CONNECTION HEALTH — VENUE-WIDE')).toBeNull()
  })
})
