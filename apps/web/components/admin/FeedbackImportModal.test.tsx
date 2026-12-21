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
