import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StaffClient } from './StaffClient'

const STAFF = {
  id: 's1',
  firstName: 'JANE',
  lastName: 'SMITH',
  email: 'jane@venue.nz',
  role: 'STAFF',
  venueId: 'v1',
  departmentId: null,
  isActive: true,
  restricted: false,
  profilePhotoUrl: null,
  hourlyRate: null,
  employmentType: null,
  minHoursPerWeek: null,
  wantedHoursPerWeek: null,
  targetHoursPerWeek: null,
  taxCode: null,
  kiwiSaverRate: null,
  studentLoan: false,
  swiftPosId: null,
  myHrId: null,
  loadedReportsId: null,
  venue: { id: 'v1', name: 'MAIN' },
  department: null,
  sections: [],
  positions: [],
  pinSet: true,
}

function jsonResponse(body: unknown): Promise<Response> {
  return Promise.resolve({ ok: true, json: async () => body } as Response)
}

describe('StaffClient — generated floor PIN', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff')) return jsonResponse([STAFF])
      if (url.startsWith('/api/admin/venues')) return jsonResponse([{ id: 'v1', name: 'MAIN' }])
      if (url.startsWith('/api/admin/positions')) return jsonResponse([])
      return jsonResponse([])
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows the generated PIN in plain text so it can be read and written down', async () => {
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)

    await screen.findByText('SMITH, JANE')
    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))

    const input = (await waitFor(() => screen.getByPlaceholderText('••••'))) as HTMLInputElement
    fireEvent.click(screen.getByRole('button', { name: 'GENERATE' }))

    expect(input.value).toMatch(/^\d{4}$/)
    // The input stays masked, so the same value must be visible as text.
    expect(screen.getByText(/GENERATED PIN:/).textContent).toContain(input.value)
  })
})
