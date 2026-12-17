import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

import { RecallWatchPanel } from '@/components/admin/RecallWatchPanel'

function mockRecallResponse(body: unknown) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url.includes('/api/admin/food-safety/recalls/check')) {
      return { ok: true, json: async () => body } as Response
    }
    return { ok: true, json: async () => ({}) } as Response
  })
}

describe('RecallWatchPanel', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows an amber warning and no green NO MATCHES when the page layout is unexpected', async () => {
    mockRecallResponse({
      checkedAt: '2026-12-17T01:00:00.000Z',
      status: 'UNEXPECTED',
      recallCount: 0,
      recalls: [],
      matches: [],
      warning: 'MPI RECALLS PAGE LAYOUT CHANGED - 0 RECALLS PARSED - CHECK THE MPI LIST DIRECTLY',
    })
    render(<RecallWatchPanel venueId="v1" />)
    fireEvent.click(screen.getByText('CHECK RECALLS'))

    expect(await screen.findByText(/LAYOUT CHANGED/)).toBeDefined()
    expect(screen.queryByText('NO MATCHES FOUND')).toBeNull()
  })

  it('does not show green NO MATCHES when the healthy page currently lists 0 recalls', async () => {
    mockRecallResponse({
      checkedAt: '2026-12-17T01:00:00.000Z',
      status: 'EMPTY',
      recallCount: 0,
      recalls: [],
      matches: [],
    })
    render(<RecallWatchPanel venueId="v1" />)
    fireEvent.click(screen.getByText('CHECK RECALLS'))

    expect(await screen.findByText('NO RECALLS CURRENTLY LISTED - CHECK THE MPI LIST DIRECTLY')).toBeDefined()
    expect(screen.queryByText('NO MATCHES FOUND')).toBeNull()
  })

  it('shows NO MATCHES FOUND only after checking a healthy page that has recalls', async () => {
    mockRecallResponse({
      checkedAt: '2026-12-17T01:00:00.000Z',
      status: 'OK',
      recallCount: 1,
      recalls: [{ title: 'Tasti sesame snack recalled', url: 'https://www.mpi.govt.nz/recalls/tasti' }],
      matches: [],
    })
    render(<RecallWatchPanel venueId="v1" />)
    fireEvent.click(screen.getByText('CHECK RECALLS'))

    expect(await screen.findByText('NO MATCHES FOUND')).toBeDefined()
    expect(screen.queryByText(/NO RECALLS CURRENTLY LISTED/)).toBeNull()
  })

  it('shows the match reason and low-confidence flag beside each match', async () => {
    mockRecallResponse({
      checkedAt: '2026-12-17T01:00:00.000Z',
      status: 'OK',
      recallCount: 2,
      recalls: [],
      matches: [
        {
          recallTitle: 'Tasti sesame snack recalled',
          recallUrl: 'https://www.mpi.govt.nz/recalls/tasti',
          kind: 'SUPPLIER',
          id: 's1',
          name: 'TASTI',
          reason: 'BRAND',
          confidence: 'HIGH',
        },
        {
          recallTitle: 'Milk brand recall',
          recallUrl: 'https://www.mpi.govt.nz/recalls/milk',
          kind: 'INVENTORY_ITEM',
          id: 'i1',
          name: 'MILK',
          reason: 'PRODUCT',
          confidence: 'LOW',
        },
      ],
    })
    render(<RecallWatchPanel venueId="v1" />)
    fireEvent.click(screen.getByText('CHECK RECALLS'))

    expect(await screen.findByText('BRAND MATCH')).toBeDefined()
    expect(screen.getByText('PRODUCT MATCH - LOW CONFIDENCE')).toBeDefined()
    expect(screen.getByText(/Tasti sesame snack recalled/)).toBeDefined()
    expect(screen.getByText(/Milk brand recall/)).toBeDefined()
  })

  it('shows the request error when the check endpoint fails', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      json: async () => ({ error: 'forbidden' }),
    } as Response)
    render(<RecallWatchPanel venueId="v1" />)
    fireEvent.click(screen.getByText('CHECK RECALLS'))

    expect(await screen.findByText('FORBIDDEN')).toBeDefined()
  })
})
