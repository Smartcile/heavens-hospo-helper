import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FeedbackImportModal } from '@/components/admin/FeedbackImportModal'

function json(data: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as unknown as Response
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('FeedbackImportModal', () => {
  it('previews CSV rows with presets + warnings and commits selected rows idempotently', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/admin/feedback/import?') && method === 'GET') {
        return json({ venueId: 'v1', items: [], existing: [], presets: [] })
      }
      if (url === '/api/admin/feedback/import' && method === 'POST') {
        return json({ created: 2, updated: 0, revived: 0, skipped: 0, warnings: [] }, 201)
      }
      return json({}, 404)
    })

    render(
      <FeedbackImportModal
        isOpen
        onClose={() => {}}
        venueId="v1"
        venues={[{ id: 'v1', name: 'Demo' }]}
        onImported={() => {}}
      />,
    )

    const presetSelect = screen.getByLabelText('CSV PRESET') as HTMLSelectElement
    expect(Array.from(presetSelect.options).map((option) => option.value)).toEqual([
      'GOOGLE',
      'TRIPADVISOR',
      'RESDIARY',
      'GENERIC',
    ])
    await waitFor(() =>
      expect(String(fetchMock.mock.calls[0][0])).toBe('/api/admin/feedback/import?venueId=v1'),
    )

    const csv = [
      'Reviewer Name,Star Rating,Review Text,Review Date',
      'Jane Doe,5,Great meal with a view,2026-12-01',
      'Bob,not-a-rating,Cold food,2026-12-02',
      'Sue,4,Missing date row,',
    ].join('\n')
    fireEvent.change(screen.getByLabelText('CSV TEXT'), { target: { value: csv } })
    fireEvent.click(screen.getByRole('button', { name: 'PREVIEW' }))

    expect(await screen.findByText('Jane Doe · 5/5')).toBeTruthy()
    expect(screen.getByText('Bob · NO RATING')).toBeTruthy()
    const starTracks = screen.getAllByTestId('feedback-stars')
    expect(starTracks).toHaveLength(2)
    const janeStars = screen.getByRole('img', { name: '5 out of 5 stars' })
    expect(janeStars.querySelectorAll('[data-star="full"]')).toHaveLength(5)
    expect(screen.getByRole('img', { name: '4 out of 5 stars' })).toBeTruthy()
    expect(screen.getAllByText(/IS NOT NUMERIC - LEFT BLANK/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/REVIEW DATE IS MISSING - ROW SKIPPED/).length).toBeGreaterThan(0)
    const checkboxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
    expect(checkboxes).toHaveLength(3)
    expect(checkboxes[0].checked).toBe(true)
    expect(checkboxes[1].checked).toBe(true)
    expect(checkboxes[2].checked).toBe(false)
    expect(checkboxes[2].disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'IMPORT SELECTED' }))

    const summary = await screen.findByTestId('feedback-import-summary')
    expect(summary.textContent).toContain('IMPORTED 2 · SKIPPED 0 · WARNINGS 0')
    const postCall = fetchMock.mock.calls.find(
      (call) => String(call[0]) === '/api/admin/feedback/import' && (call[1] as RequestInit).method === 'POST',
    )
    expect(postCall).toBeTruthy()
    const requestBody = JSON.parse(String((postCall![1] as RequestInit).body)) as {
      venueId: string
      rows: { action: string; values: Record<string, unknown> }[]
    }
    expect(requestBody.venueId).toBe('v1')
    expect(requestBody.rows).toHaveLength(2)
    expect(requestBody.rows[0]).toMatchObject({
      action: 'CREATE',
      values: {
        source: 'GOOGLE',
        preset: 'GOOGLE',
        authorLabel: 'Jane Doe',
        rating: 5,
        receivedAt: '2026-12-01',
        body: 'Great meal with a view',
      },
    })
    expect(requestBody.rows[1].values).toMatchObject({
      authorLabel: 'Bob',
      rating: null,
      receivedAt: '2026-12-02',
      body: 'Cold food',
    })
  })

  it('shows parsed ResDiary subscores in the preview and posts them on commit', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/admin/feedback/import?') && method === 'GET') {
        return json({ venueId: 'v1', items: [], existing: [], presets: [] })
      }
      if (url === '/api/admin/feedback/import' && method === 'POST') {
        return json({ created: 1, updated: 0, revived: 0, skipped: 0, warnings: [] }, 201)
      }
      return json({}, 404)
    })

    render(
      <FeedbackImportModal
        isOpen
        onClose={() => {}}
        venueId="v1"
        venues={[{ id: 'v1', name: 'Demo' }]}
        onImported={() => {}}
      />,
    )
    await waitFor(() =>
      expect(String(fetchMock.mock.calls[0][0])).toBe('/api/admin/feedback/import?venueId=v1'),
    )

    fireEvent.change(screen.getByLabelText('CSV PRESET'), { target: { value: 'RESDIARY' } })
    const csv = [
      'Venue Name,Visit Date/Time,Customer Name,Review Date/Time,Review Comments,Ratings,Display Name',
      'Akarana Eatery,2026-01-03T12:00:00,Jane Doe,2026-01-03T09:26:22,Lovely meal,"Likely To Recommend Rating: 5, Food And Drink Rating: 5, Atmosphere Rating: 5, Service Rating: 5, Value For Money Rating: 4",Anonymous',
    ].join('\n')
    fireEvent.change(screen.getByLabelText('CSV TEXT'), { target: { value: csv } })
    fireEvent.click(screen.getByRole('button', { name: 'PREVIEW' }))

    expect(await screen.findByText('Jane Doe · 4.8/5')).toBeTruthy()
    const resdiaryStars = screen.getByRole('img', { name: '4.8 out of 5 stars' })
    expect(Array.from(resdiaryStars.querySelectorAll('[data-star]')).map((slot) => slot.getAttribute('data-star'))).toEqual([
      'full',
      'full',
      'full',
      'full',
      'half',
    ])
    const chips = screen.getByTestId('feedback-import-subscores-feedback-1')
    expect(chips.textContent).toContain('Food And Drink: 5')
    expect(chips.textContent).toContain('Atmosphere: 5')
    expect(chips.textContent).toContain('Service: 5')
    expect(chips.textContent).toContain('Value For Money: 4')
    expect(chips.textContent).not.toContain('Likely To Recommend')

    fireEvent.click(screen.getByRole('button', { name: 'IMPORT SELECTED' }))
    await screen.findByTestId('feedback-import-summary')
    const postCall = fetchMock.mock.calls.find(
      (call) => String(call[0]) === '/api/admin/feedback/import' && (call[1] as RequestInit).method === 'POST',
    )
    const requestBody = JSON.parse(String((postCall![1] as RequestInit).body)) as {
      rows: { values: Record<string, unknown> }[]
    }
    expect(requestBody.rows[0].values).toMatchObject({
      source: 'RESDIARY',
      preset: 'RESDIARY',
      authorLabel: 'Jane Doe',
      rating: 4.8,
      ratingScale: 5,
      subscores: { 'Food And Drink': 5, Atmosphere: 5, Service: 5, 'Value For Money': 4 },
    })
  })

  it('previews and commits a rating-only CSV row with an empty body', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/admin/feedback/import?') && method === 'GET') {
        return json({ venueId: 'v1', items: [], existing: [], presets: [] })
      }
      if (url === '/api/admin/feedback/import' && method === 'POST') {
        return json({ created: 1, updated: 0, revived: 0, skipped: 0, warnings: [] }, 201)
      }
      return json({}, 404)
    })

    render(
      <FeedbackImportModal
        isOpen
        onClose={() => {}}
        venueId="v1"
        venues={[{ id: 'v1', name: 'Demo' }]}
        onImported={() => {}}
      />,
    )
    await waitFor(() =>
      expect(String(fetchMock.mock.calls[0][0])).toBe('/api/admin/feedback/import?venueId=v1'),
    )

    const csv = [
      'Reviewer Name,Star Rating,Review Text,Review Date,Review URL,Review ID',
      'Star Only,4,,2026-12-02,https://maps.example/r/2,g-star',
    ].join('\n')
    fireEvent.change(screen.getByLabelText('CSV TEXT'), { target: { value: csv } })
    fireEvent.click(screen.getByRole('button', { name: 'PREVIEW' }))

    expect(await screen.findByText('Star Only · 4/5')).toBeTruthy()
    const row = screen.getByTestId('feedback-import-row-feedback-1')
    expect(row.textContent).toContain('NEW')
    expect(row.textContent).toContain('RATING ONLY - NO REVIEW TEXT')
    expect(row.textContent).not.toContain('EMPTY REVIEW')
    expect(row.textContent).not.toContain('ERROR')
    expect(screen.queryByTestId('feedback-import-warnings')).toBeNull()
    expect(screen.getByRole('img', { name: '4 out of 5 stars' })).toBeTruthy()
    const checkbox = screen.getByRole('checkbox', { name: 'INCLUDE feedback-1' }) as HTMLInputElement
    expect(checkbox.checked).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'IMPORT SELECTED' }))
    await screen.findByTestId('feedback-import-summary')
    const postCall = fetchMock.mock.calls.find(
      (call) => String(call[0]) === '/api/admin/feedback/import' && (call[1] as RequestInit).method === 'POST',
    )
    expect(postCall).toBeTruthy()
    const requestBody = JSON.parse(String((postCall![1] as RequestInit).body)) as {
      rows: { action: string; values: Record<string, unknown> }[]
    }
    expect(requestBody.rows).toHaveLength(1)
    expect(requestBody.rows[0]).toMatchObject({
      action: 'CREATE',
      values: {
        source: 'GOOGLE',
        preset: 'GOOGLE',
        authorLabel: 'Star Only',
        rating: 4,
        ratingScale: 5,
        receivedAt: '2026-12-02',
        externalId: 'g-star',
        body: '',
      },
    })
  })

  it('blocks an empty or unreadable CSV before previewing', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async () => json({ venueId: 'v1', existing: [] }))
    render(
      <FeedbackImportModal
        isOpen
        onClose={() => {}}
        venueId="v1"
        venues={[{ id: 'v1', name: 'Demo' }]}
        onImported={() => {}}
      />,
    )

    // Empty input disables PREVIEW; a header-only/invalid CSV surfaces the error.
    expect((screen.getByRole('button', { name: 'PREVIEW' }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('CSV TEXT'), { target: { value: 'Author,Rating,Date\nJane,5,2026-12-01' } })
    fireEvent.click(screen.getByRole('button', { name: 'PREVIEW' }))
    expect(await screen.findByText(/NO REVIEW TEXT COLUMN/)).toBeTruthy()
  })
})
