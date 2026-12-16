import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { LiveDocketsWidget } from '@/components/admin/LiveDocketsWidget'
import { DOCKETS_AUTH_PAUSED_MESSAGE, type DocketsFeedResult } from '@/lib/live-dockets'
import type { KitchenDocket } from '@/lib/swiftpos-dockets'

function docket(overrides: Partial<KitchenDocket> = {}): KitchenDocket {
  return {
    transactionId: 9001,
    tableNumber: 12,
    tableName: 'Table 12',
    booking: 'SMITH',
    covers: 4,
    clerk: '7',
    terminal: 'BAR',
    opened: '2026-12-15 17:40:00',
    lines: [
      {
        detailId: 1,
        addedAt: '2026-12-15 17:41:00',
        inventoryCode: 'STEAK',
        description: 'Steak',
        quantity: 1,
        value: 30,
        seat: 1,
        clerk: 7,
        printGroup: 'GRILL',
        pluText: '',
        system: false,
        instruction: false,
      },
    ],
    ...overrides,
  }
}

function ok(
  overrides: Partial<Extract<DocketsFeedResult, { status: 'OK' }>['feed']> = {},
): DocketsFeedResult {
  return {
    status: 'OK',
    feed: {
      venueName: 'TESTURANT',
      minutes: 60,
      from: '2026-12-15 17:10',
      to: '2026-12-15 18:10',
      generatedAt: '2026-12-15T08:05:00Z',
      dockets: [docket()],
      ...overrides,
    },
  }
}

describe('LiveDocketsWidget', () => {
  it('renders open count, oldest age, lines, top cards, LAST FETCHED and the dockets link', () => {
    render(<LiveDocketsWidget result={ok()} />)

    expect(screen.getByText('LIVE KITCHEN DOCKETS')).toBeTruthy()
    expect(screen.getByText(/LAST FETCHED \d{2}:\d{2}/)).toBeTruthy()
    expect(screen.queryByText('LIVE')).toBeNull()
    expect(screen.getByText('OPEN DOCKETS')).toBeTruthy()
    expect(screen.getByText('OLDEST TICKET')).toBeTruthy()
    // Oldest-ticket stat and the top card's age both read 30 MIN.
    expect(screen.getAllByText('30 MIN')).toHaveLength(2)
    expect(screen.getByText('SMITH')).toBeTruthy()
    expect(screen.getByText(/4 COVERS · 1 ITEM · 1 LINE/)).toBeTruthy()
    const link = screen.getByRole('link', { name: /OPEN DOCKETS PAGE/ })
    expect(link.getAttribute('href')).toBe('/admin/ops?tab=orders&sub=dockets')
  })

  it('renders the empty state', () => {
    render(<LiveDocketsWidget result={ok({ dockets: [] })} />)
    expect(screen.getByText('NO OPEN KITCHEN DOCKETS.')).toBeTruthy()
    expect(screen.getAllByText('0')).toHaveLength(2)
    expect(screen.getByText('—')).toBeTruthy()
  })

  it('maps the real #312 freshness marker to LIVE / SNAPSHOT / STALE / UNKNOWN badges', () => {
    const marker = (level: string) => ({
      freshness: {
        level,
        vendorState: 'fresh',
        checkedAt: '2026-12-15T08:05:00Z',
        lastSuccessAt: '2026-12-15T08:02:00Z',
        message: 'SYNCED 3 MIN AGO',
      },
      fetchedAt: '2026-12-15T08:05:00Z',
    })
    const { rerender } = render(
      <LiveDocketsWidget result={ok(marker('SNAPSHOT'))} />,
    )
    expect(screen.getByText('SNAPSHOT')).toBeTruthy()
    expect(screen.getByText('SNAPSHOT DATA — NOT LIVE')).toBeTruthy()
    expect(screen.queryByText('LIVE')).toBeNull()

    rerender(<LiveDocketsWidget result={ok(marker('STALE'))} />)
    expect(screen.getByText('STALE')).toBeTruthy()
    expect(screen.getByText('STALE DATA — MAY BE OLD')).toBeTruthy()

    rerender(<LiveDocketsWidget result={ok(marker('UNKNOWN'))} />)
    expect(screen.getByText('UNKNOWN')).toBeTruthy()
    expect(screen.getByText('FRESHNESS UNKNOWN — NOT CONFIRMED LIVE')).toBeTruthy()

    rerender(<LiveDocketsWidget result={ok(marker('LIVE'))} />)
    expect(screen.getByText('LIVE')).toBeTruthy()
    expect(screen.queryByText(/NOT LIVE/)).toBeNull()
  })

  it('keeps the LAST FETCHED fallback when freshness fields are absent', () => {
    render(<LiveDocketsWidget result={ok({ fetchedAt: '2026-12-15T08:05:00Z' })} />)
    expect(screen.getByText(/LAST FETCHED \d{2}:\d{2}/)).toBeTruthy()
    expect(screen.queryByText('LIVE')).toBeNull()
  })

  it('hides the widget when the viewer has no access (403)', () => {
    const { container } = render(<LiveDocketsWidget result={{ status: 'NO_ACCESS' }} />)
    expect(container.firstChild).toBeNull()
  })

  it('handles not configured (400) and identity blocked (409)', () => {
    const { rerender } = render(
      <LiveDocketsWidget
        result={{ status: 'NOT_CONNECTED', message: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL' }}
      />,
    )
    expect(screen.getByText('SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL')).toBeTruthy()

    rerender(
      <LiveDocketsWidget
        result={{ status: 'IDENTITY_BLOCKED', message: 'NOT A SWIFTDOSNET ENDPOINT' }}
      />,
    )
    expect(screen.getByText('SWIFT POS IDENTITY — NOT A SWIFTDOSNET ENDPOINT')).toBeTruthy()
  })

  it('shows an error state before any data loads', () => {
    render(
      <LiveDocketsWidget
        result={{ status: 'ERROR', message: 'COULD NOT REACH SWIFTDOSNET', authFailed: false }}
      />,
    )
    expect(screen.getByText('COULD NOT REACH SWIFTDOSNET')).toBeTruthy()
    expect(screen.getByRole('link', { name: /OPEN DOCKETS PAGE/ })).toBeTruthy()
  })

  it('keeps last good data on a 502 vendor error and shows the warning', () => {
    const { rerender } = render(<LiveDocketsWidget result={ok()} />)
    expect(screen.getByText('SMITH')).toBeTruthy()

    rerender(
      <LiveDocketsWidget
        result={{ status: 'ERROR', message: 'COULD NOT REACH SWIFTDOSNET — timeout', authFailed: false }}
      />,
    )
    expect(screen.getByText('SMITH')).toBeTruthy()
    expect(screen.getByText('REFRESH FAILED — COULD NOT REACH SWIFTDOSNET — timeout')).toBeTruthy()
  })

  it('pauses polling display on auth failure and offers manual refresh', () => {
    const onRefresh = vi.fn()
    const { rerender } = render(
      <LiveDocketsWidget
        result={{
          status: 'ERROR',
          message: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
          authFailed: true,
        }}
        onRefresh={onRefresh}
      />,
    )
    expect(screen.getByText('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')).toBeTruthy()
    expect(screen.getByText(/AUTO-REFRESH PAUSED — AUTH FAILED/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /REFRESH/ }))
    expect(onRefresh).toHaveBeenCalledTimes(1)

    rerender(<LiveDocketsWidget result={ok()} onRefresh={onRefresh} />)
    fireEvent.click(screen.getByRole('button', { name: /REFRESH/ }))
    expect(onRefresh).toHaveBeenCalledTimes(2)
  })

  it('does not duplicate the paused sentence when the paused result carries it', () => {
    const pausedResult: DocketsFeedResult = {
      status: 'ERROR',
      message: DOCKETS_AUTH_PAUSED_MESSAGE,
      authFailed: true,
      paused: true,
    }
    const { rerender } = render(<LiveDocketsWidget result={pausedResult} />)
    expect(screen.getAllByText(/AUTO-REFRESH PAUSED — AUTH FAILED/)).toHaveLength(1)

    rerender(<LiveDocketsWidget result={ok()} />)
    rerender(<LiveDocketsWidget result={pausedResult} />)
    expect(screen.getAllByText(/AUTO-REFRESH PAUSED — AUTH FAILED/)).toHaveLength(1)
  })
})

describe('LiveDocketsWidget location filter note (#443)', () => {
  it('shows the open-docket note from the server payload when a filter is active', () => {
    render(
      <LiveDocketsWidget
        result={ok({ appliedLocations: [1], openDocketsNote: 'OPEN DOCKETS NOT LOCATION-SCOPED' })}
        locationFilterActive
      />,
    )
    expect(screen.getByText('OPEN DOCKETS NOT LOCATION-SCOPED')).toBeTruthy()
  })

  it('falls back to the note when the filter is active but the payload omits it', () => {
    render(<LiveDocketsWidget result={ok()} locationFilterActive />)
    expect(screen.getByText('OPEN DOCKETS NOT LOCATION-SCOPED')).toBeTruthy()
  })

  it('omits the note without a location filter', () => {
    render(<LiveDocketsWidget result={ok()} />)
    expect(screen.queryByText('OPEN DOCKETS NOT LOCATION-SCOPED')).toBeNull()
  })
})
