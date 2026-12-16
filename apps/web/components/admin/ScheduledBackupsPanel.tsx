'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'

// Scheduled backups (#296 Phase 2) — ADMIN only, rendered under the existing
// BACKUP & RESTORE block in Settings → GENERAL. The schedule is install-wide
// because the database is shared by every venue.

interface BackupSettings {
  enabled: boolean
  timeOfDay: string
  includeUploads: boolean
  retainCount: number
  lastRunAt: string | null
  lastStatus: string | null
  lastError: string | null
  lastWarning: string | null
  lastPath: string | null
  lastBytes: number | null
}

function formatBytes(bytes: number | null): string {
  if (bytes == null) return ''
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${bytes} B`
}

/** The scheduler runs in DEFAULT_TIMEZONE, so show the stamp there too. */
function formatRunAt(iso: string | null, timezone: string): string {
  if (!iso) return 'NEVER'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  try {
    return date.toLocaleString('en-NZ', {
      timeZone: timezone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
  } catch {
    return date.toLocaleString()
  }
}

export function ScheduledBackupsPanel({ filesHref = '/admin/settings?tab=files&root=backups' }: { filesHref?: string }) {
  const [settings, setSettings] = useState<BackupSettings | null>(null)
  const [timezone, setTimezone] = useState('Pacific/Auckland')
  const [time, setTime] = useState('02:00')
  const [keep, setKeep] = useState('7')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [running, setRunning] = useState(false)
  const [message, setMessage] = useState('')
  const [warning, setWarning] = useState('')
  const [error, setError] = useState('')

  function applySettings(next: BackupSettings) {
    setSettings(next)
    setTime(next.timeOfDay)
    setKeep(String(next.retainCount))
  }

  async function load() {
    const r = await fetch('/api/admin/backup/settings')
    if (!r.ok) throw new Error('LOAD FAILED')
    const data = await r.json()
    if (!data?.settings) throw new Error('LOAD FAILED')
    applySettings(data.settings)
    if (typeof data.timezone === 'string' && data.timezone) setTimezone(data.timezone)
  }

  useEffect(() => {
    let active = true
    load()
      .catch(() => {
        if (active) setError('COULD NOT LOAD BACKUP SETTINGS')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function patch(next: Partial<BackupSettings>) {
    setSettings((prev) => (prev ? { ...prev, ...next } : prev))
  }

  async function save() {
    if (!settings) return
    setSaving(true)
    setMessage('')
    setWarning('')
    setError('')
    try {
      const res = await fetch('/api/admin/backup/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: settings.enabled,
          timeOfDay: time,
          includeUploads: settings.includeUploads,
          retainCount: Number(keep),
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error ?? 'SAVE FAILED')
        return
      }
      applySettings(body.settings)
      setMessage('SAVED')
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'SAVE FAILED')
    } finally {
      setSaving(false)
    }
  }

  async function runNow() {
    setRunning(true)
    setMessage('')
    setWarning('')
    setError('')
    try {
      const res = await fetch('/api/admin/backup/run', { method: 'POST' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error ?? 'BACK UP NOW FAILED')
        return
      }
      const size = formatBytes(body.bytes ?? null)
      setMessage(`BACKED UP — ${body.path ?? 'ARCHIVE'}${size ? ` (${size})` : ''}`)
      if (typeof body.warning === 'string' && body.warning) setWarning(body.warning)
      // Refresh the last-run strip from the row the run just wrote.
      await load().catch(() => {})
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'BACK UP NOW FAILED')
    } finally {
      setRunning(false)
    }
  }

  const statusTone =
    settings?.lastStatus === 'OK'
      ? 'text-success'
      : settings?.lastStatus === 'FAILED'
        ? 'text-danger'
        : 'text-warning'

  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-1">
        <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">SCHEDULED BACKUPS</h3>
        <Link
          href={filesHref}
          className="font-mono text-xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:text-white hover:border-white transition-colors"
        >
          VIEW IN FILES → BACKUPS
        </Link>
      </div>
      <p className="font-mono text-xs text-grey-light mb-3">
        RUNS INSIDE THE APP AT THE CHOSEN TIME (DEFAULT_TIMEZONE). ARCHIVES LIVE IN UPLOAD_PATH/BACKUPS ON THE UPLOADS VOLUME; RETENTION KEEPS THE NEWEST N AND NEVER DELETES THE NEWEST. INCLUDE UPLOADS ONLY IF THE VOLUME HAS ROOM.
      </p>

      {loading && <p className="font-mono text-xs text-grey-light">LOADING…</p>}
      {!loading && !settings && error && <p className="font-mono text-xs text-danger">{error}</p>}

      {!loading && settings && (
        <div className="space-y-3">
          <div className="flex items-center gap-3 flex-wrap">
            <button
              onClick={() => patch({ enabled: !settings.enabled })}
              className={`font-mono text-xs uppercase px-3 py-1.5 border ${settings.enabled ? 'border-success text-success' : 'border-grey-mid text-grey-light'}`}
            >
              {settings.enabled ? 'ENABLED' : 'DISABLED'}
            </button>
            <span className="font-mono text-xs text-grey-light">DAILY SCHEDULE</span>
          </div>

          <div className="grid grid-cols-2 gap-3 max-w-md">
            <Input label="Time of day" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
            <Input
              label="Keep archives"
              type="number"
              min={1}
              max={90}
              value={keep}
              onChange={(e) => setKeep(e.target.value)}
            />
          </div>

          <label className="flex items-center gap-1 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.includeUploads}
              onChange={(e) => patch({ includeUploads: e.target.checked })}
              className="accent-white"
            />
            <span className="font-mono text-xs uppercase text-grey-light">INCLUDE UPLOADED FILES</span>
          </label>
          <p className="font-mono text-2xs uppercase text-grey-light/70">
            AN UPLOADS-INCLUSIVE ARCHIVE IS BUILT IN MEMORY — EXPECT A LARGE JSON FILE AND A SHORT PAUSE.
          </p>

          <div className="flex items-center gap-2 flex-wrap">
            <Button onClick={save} loading={saving} size="sm" variant="ghost">SAVE SCHEDULE</Button>
            <Button onClick={runNow} loading={running} size="sm">BACK UP NOW</Button>
            {message && <span className="font-mono text-xs text-success">{message}</span>}
            {warning && <span className="font-mono text-xs text-warning">WARNING: {warning}</span>}
            {error && <span className="font-mono text-xs text-danger">{error}</span>}
          </div>

          <div className="border border-grey-mid p-3 space-y-1">
            <p className="font-mono text-xs text-grey-light">
              LAST RUN: <span className="text-white">{formatRunAt(settings.lastRunAt, timezone)}</span>
              {' · '}
              <span className={`${statusTone} uppercase`}>{settings.lastStatus ?? 'NEVER RUN'}</span>
            </p>
            {settings.lastPath && (
              <p className="font-mono text-xs text-grey-light break-all">
                LAST ARCHIVE: <span className="text-white">{settings.lastPath}</span>
                {settings.lastBytes != null ? ` (${formatBytes(settings.lastBytes)})` : ''}
              </p>
            )}
            {settings.lastWarning && (
              <p className="font-mono text-xs text-warning break-words">LAST WARNING: {settings.lastWarning}</p>
            )}
            {settings.lastError && (
              <p className="font-mono text-xs text-danger break-words">LAST ERROR: {settings.lastError}</p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
