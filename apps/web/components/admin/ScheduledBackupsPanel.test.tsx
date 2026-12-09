import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ScheduledBackupsPanel } from './ScheduledBackupsPanel'

const fetchMock = vi.fn()

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response)
}

const SETTINGS = {
  enabled: true,
  timeOfDay: '02:00',
  includeUploads: false,
  retainCount: 7,
  lastRunAt: '2026-12-08T02:00:00.000Z',
  lastStatus: 'OK',
  lastError: null as string | null,
  lastWarning: null as string | null,
  lastPath: 'backups/backup-2026-12-08-0200.json',
  lastBytes: 2048,
}

function install(overrides: {
  settings?: Record<string, unknown>
  getStatus?: number
  put?: { body: unknown; status?: number }
  run?: { body: unknown; status?: number }
} = {}) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const u = String(url)
    if (u === '/api/admin/backup/settings') {
      if (init?.method === 'PUT') {
        return jsonResponse(
          overrides.put?.body ?? { settings: { ...SETTINGS, includeUploads: true } },
          overrides.put?.status ?? 200,
        )
      }
      return jsonResponse(
        {
          settings: { ...SETTINGS, ...(overrides.settings ?? {}) },
          timezone: 'Pacific/Auckland',
        },
        overrides.getStatus ?? 200,
      )
    }
    if (u === '/api/admin/backup/run') {
      return jsonResponse(
        overrides.run?.body ?? {
          status: 'OK',
          path: 'backups/backup-2026-12-09-0200.json',
          bytes: 4096,
        },
        overrides.run?.status ?? 200,
      )
    }
    return jsonResponse({})
  })
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ScheduledBackupsPanel', () => {
  it('loads the schedule and the last-run status', async () => {
    install()
    render(<ScheduledBackupsPanel />)

    expect(await screen.findByText(/LAST RUN:/)).toBeInTheDocument()
    expect(screen.getByDisplayValue('02:00')).toBeInTheDocument()
    expect(screen.getByDisplayValue('7')).toBeInTheDocument()
    expect(screen.getByText('OK')).toBeInTheDocument()
    expect(screen.getByText('ENABLED')).toBeInTheDocument()
    expect(screen.getByText(/backup-2026-12-08-0200\.json/)).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/admin/backup/settings')
  })

  it('saves the edited schedule', async () => {
    install()
    render(<ScheduledBackupsPanel />)

    await screen.findByText(/LAST RUN:/)
    fireEvent.change(screen.getByDisplayValue('02:00'), { target: { value: '03:30' } })
    fireEvent.change(screen.getByDisplayValue('7'), { target: { value: '14' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE SCHEDULE' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        (c) => String(c[0]) === '/api/admin/backup/settings' && (c[1] as RequestInit)?.method === 'PUT',
      )
      expect(call).toBeTruthy()
      expect(JSON.parse(String((call?.[1] as RequestInit).body))).toEqual({
        enabled: true,
        timeOfDay: '03:30',
        includeUploads: false,
        retainCount: 14,
      })
    })
    expect(await screen.findByText('SAVED')).toBeInTheDocument()
  })

  it('runs BACK UP NOW and shows the archive path', async () => {
    install()
    render(<ScheduledBackupsPanel />)

    await screen.findByText(/LAST RUN:/)
    fireEvent.click(screen.getByRole('button', { name: 'BACK UP NOW' }))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/admin/backup/run', expect.objectContaining({ method: 'POST' })),
    )
    expect(
      await screen.findByText(/BACKED UP — backups\/backup-2026-12-09-0200\.json \(4 KB\)/),
    ).toBeInTheDocument()
  })

  it('surfaces the last error from a failed run', async () => {
    install({ settings: { lastStatus: 'FAILED', lastError: 'ENOSPC: no space left on device' } })
    render(<ScheduledBackupsPanel />)

    expect(await screen.findByText('FAILED')).toBeInTheDocument()
    expect(screen.getByText(/LAST ERROR: ENOSPC: no space left on device/)).toBeInTheDocument()
  })

  it('surfaces a partial-archive warning from the last successful run', async () => {
    install({ settings: { lastWarning: '2 TABLES SKIPPED' } })
    render(<ScheduledBackupsPanel />)

    expect(await screen.findByText(/LAST WARNING: 2 TABLES SKIPPED/)).toBeInTheDocument()
    expect(screen.queryByText(/LAST ERROR:/)).toBeNull()
  })

  it('renders the warning returned by BACK UP NOW', async () => {
    install({
      run: {
        body: {
          status: 'OK',
          path: 'backups/backup-2026-12-09-0200.json',
          bytes: 4096,
          warning: '1 TABLE SKIPPED',
        },
      },
    })
    render(<ScheduledBackupsPanel />)

    await screen.findByText(/LAST RUN:/)
    fireEvent.click(screen.getByRole('button', { name: 'BACK UP NOW' }))

    expect(await screen.findByText('WARNING: 1 TABLE SKIPPED')).toBeInTheDocument()
  })

  it('resets BACK UP NOW and shows an error when the request rejects', async () => {
    install()
    render(<ScheduledBackupsPanel />)
    await screen.findByText(/LAST RUN:/)

    fetchMock.mockImplementation((url: string) => {
      if (String(url) === '/api/admin/backup/run') return Promise.reject(new Error('network down'))
      return jsonResponse({ settings: SETTINGS, timezone: 'Pacific/Auckland' })
    })

    fireEvent.click(screen.getByRole('button', { name: 'BACK UP NOW' }))

    expect(await screen.findByText('network down')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'BACK UP NOW' })).toBeEnabled()
  })

  it('resets SAVE and shows an error when the request rejects', async () => {
    install()
    render(<ScheduledBackupsPanel />)
    await screen.findByText(/LAST RUN:/)

    fetchMock.mockImplementation((url: string) => {
      if (String(url) === '/api/admin/backup/settings') return Promise.reject(new Error('offline'))
      return jsonResponse({ settings: SETTINGS, timezone: 'Pacific/Auckland' })
    })

    fireEvent.click(screen.getByRole('button', { name: 'SAVE SCHEDULE' }))

    expect(await screen.findByText('offline')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'SAVE SCHEDULE' })).toBeEnabled()
  })

  it('shows an inline error when BACK UP NOW fails', async () => {
    install({ run: { body: { error: 'BACKUP ALREADY RUNNING' }, status: 409 } })
    render(<ScheduledBackupsPanel />)

    await screen.findByText(/LAST RUN:/)
    fireEvent.click(screen.getByRole('button', { name: 'BACK UP NOW' }))

    expect(await screen.findByText('BACKUP ALREADY RUNNING')).toBeInTheDocument()
  })

  it('warns when the settings cannot be loaded', async () => {
    install({ getStatus: 500 })
    render(<ScheduledBackupsPanel />)

    expect(await screen.findByText('COULD NOT LOAD BACKUP SETTINGS')).toBeInTheDocument()
  })
})
