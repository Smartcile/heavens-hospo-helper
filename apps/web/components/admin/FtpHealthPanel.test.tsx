import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FtpHealthPanel } from './FtpHealthPanel'

const fetchMock = vi.fn()

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response)
}

const TYPE = {
  id: 't1',
  name: 'EVENT DAY',
  healthCheckMode: 'BROWSER',
  lastCheckAt: new Date().toISOString(),
  lastCheckOk: true,
  lastCheckMessage: 'FORM READY',
  pipelineCheckAt: new Date().toISOString(),
  pipelineCheckOk: false,
  pipelineCheckMessage: 'CLAIM PIPELINE FAILED: database down',
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockResolvedValue(
    jsonResponse({ types: [TYPE], timezone: 'Pacific/Auckland' }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('FtpHealthPanel', () => {
  it('shows each type’s last check and the automatic claim-pipeline result', async () => {
    render(<FtpHealthPanel venueId="v1" />)

    expect(await screen.findByText('EVENT DAY')).toBeInTheDocument()
    expect(screen.getByText(/FORM READY/)).toBeInTheDocument()
    expect(screen.getByText(/CLAIM PIPELINE FAILED ·/)).toBeInTheDocument()
    expect(screen.getByText(/database down/)).toBeInTheDocument()
    expect(screen.getByText('OK')).toBeInTheDocument()
  })

  it('runs a BROWSER check and a confirmed FULL check', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<FtpHealthPanel venueId="v1" />)
    await screen.findByText('EVENT DAY')

    fireEvent.click(screen.getByRole('button', { name: 'BROWSER CHECK' }))
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url) === '/api/admin/parking/ftp/health' &&
            (init as RequestInit)?.method === 'POST',
        ),
      ).toBe(true),
    )
    const browserCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url) === '/api/admin/parking/ftp/health' &&
        (init as RequestInit)?.method === 'POST',
    )
    expect(JSON.parse(String((browserCall?.[1] as RequestInit).body))).toMatchObject({
      venueId: 'v1',
      typeId: 't1',
      mode: 'BROWSER',
    })

    fetchMock.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'FULL CHECK (USES A SLOT)' }))
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url) === '/api/admin/parking/ftp/health' &&
            (init as RequestInit)?.method === 'POST',
        ),
      ).toBe(true),
    )
    const fullCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url) === '/api/admin/parking/ftp/health' &&
        (init as RequestInit)?.method === 'POST',
    )
    expect(JSON.parse(String((fullCall?.[1] as RequestInit).body))).toMatchObject({
      mode: 'FULL',
      confirm: true,
    })
  })

  it('shows the shared-from banner and disables manual health runs for a shared receiver (#424)', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        types: [TYPE],
        timezone: 'Pacific/Auckland',
        shared: true,
        canEdit: false,
        sharedFrom: { venueId: 'SRC', venueName: 'SOURCE VENUE' },
      }),
    )
    render(<FtpHealthPanel venueId="v1" />)
    expect(
      await screen.findByText('SHARED FROM SOURCE VENUE - MANAGE FREE THE PARKING IN SOURCE VENUE'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'CHECK ALL (BROWSER)' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'CHECK ALL (FULL — USES SLOTS)' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'BROWSER CHECK' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'FULL CHECK (USES A SLOT)' })).toBeDisabled()
    // RELOAD stays usable (read-only).
    expect(screen.getByRole('button', { name: /RELOAD/ })).not.toBeDisabled()
  })

  it('shows an empty state when there are no parking types', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ types: [], timezone: 'Pacific/Auckland' }))
    render(<FtpHealthPanel venueId="v1" />)
    expect(await screen.findByText(/NO PARKING TYPES YET/)).toBeInTheDocument()
  })
})
