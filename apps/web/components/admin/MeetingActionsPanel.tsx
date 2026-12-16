'use client'

import { useState } from 'react'
import Link from 'next/link'
import { formatDateDMY, localDayKey } from '@/lib/date-nav'
import { actionDueDateKey, isMeetingActionOverdue } from '@/lib/meeting-actions'
import type { MeetingActionDTO, MeetingStaffOption } from '@/components/admin/meeting-types'

interface MeetingActionsPanelProps {
  meetingId: string
  actions: MeetingActionDTO[]
  staff: MeetingStaffOption[]
  canManage: boolean
  canCreateTask: boolean
  onChanged: () => void
}

async function send(url: string, method: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'REQUEST FAILED')
  return data
}

export function MeetingActionsPanel({
  meetingId,
  actions,
  staff,
  canManage,
  canCreateTask,
  onChanged,
}: MeetingActionsPanelProps) {
  const [text, setText] = useState('')
  const [ownerStaffId, setOwnerStaffId] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const today = localDayKey()

  async function addAction() {
    if (!text.trim()) return
    setBusy('add')
    setError('')
    setNotice('')
    try {
      await send(`/api/admin/meetings/${meetingId}/actions`, 'POST', {
        text,
        ownerStaffId: ownerStaffId || null,
        dueDate: dueDate || null,
      })
      setText('')
      setOwnerStaffId('')
      setDueDate('')
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function patchAction(action: MeetingActionDTO, patch: { status?: 'OPEN' | 'DONE' }) {
    setBusy(action.id)
    setError('')
    setNotice('')
    try {
      await send(`/api/admin/meeting-actions/${action.id}`, 'PUT', {
        text: action.text,
        ownerStaffId: action.ownerStaffId,
        dueDate: actionDueDateKey(action.dueDate),
        status: patch.status ?? action.status,
      })
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function removeAction(action: MeetingActionDTO) {
    if (!confirm('DELETE THIS ACTION?')) return
    setBusy(action.id)
    setError('')
    try {
      await send(`/api/admin/meeting-actions/${action.id}`, 'DELETE')
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function makeTask(action: MeetingActionDTO) {
    setBusy(action.id)
    setError('')
    setNotice('')
    try {
      await send(`/api/admin/meeting-actions/${action.id}/task`, 'POST')
      setNotice('TASK CREATED')
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-3">
      {actions.length === 0 ? (
        <p className="font-mono text-xs text-grey-light">NO ACTIONS RECORDED.</p>
      ) : (
        <div className="space-y-1">
          {actions.map((action) => {
            const overdue = isMeetingActionOverdue(
              { status: action.status, dueDate: action.dueDate },
              today,
            )
            return (
              <div
                key={action.id}
                className={`border p-2 space-y-1 ${overdue ? 'border-danger/60' : 'border-grey-mid'}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className={`font-mono text-xs ${action.status === 'DONE' ? 'text-grey-light line-through' : 'text-white'}`}>
                    {action.text}
                  </div>
                  {canManage && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        onClick={() => patchAction(action, { status: action.status === 'DONE' ? 'OPEN' : 'DONE' })}
                        disabled={busy === action.id}
                        className="font-mono text-2xs uppercase text-grey-light hover:text-white transition-colors disabled:opacity-40"
                      >
                        {action.status === 'DONE' ? 'REOPEN' : 'DONE'}
                      </button>
                      <button
                        onClick={() => removeAction(action)}
                        disabled={busy === action.id}
                        className="font-mono text-2xs uppercase text-grey-light hover:text-danger transition-colors disabled:opacity-40"
                      >
                        DEL
                      </button>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2 flex-wrap font-mono text-2xs uppercase text-grey-light">
                  <span>{action.ownerName ?? 'UNASSIGNED'}</span>
                  <span>·</span>
                  <span className={overdue ? 'text-danger' : ''}>
                    {action.dueDate ? `DUE ${formatDateDMY(actionDueDateKey(action.dueDate)!)}` : 'NO DUE DATE'}
                    {overdue ? ' · OVERDUE' : ''}
                  </span>
                  <span>·</span>
                  <span>{action.status}</span>
                  {action.taskId && !action.taskRemoved && (
                    <span className="text-success">· TASK: {action.taskTitle ?? 'LINKED'}</span>
                  )}
                  {action.taskRemoved && <span className="text-danger">· TASK REMOVED</span>}
                </div>
                <div className="flex items-center gap-3">
                  {action.taskId && !action.taskRemoved ? (
                    <Link
                      href="/admin/execution?tab=tasks"
                      className="font-mono text-2xs uppercase text-accent hover:text-white transition-colors"
                    >
                      OPEN TASK →
                    </Link>
                  ) : canManage && canCreateTask ? (
                    <button
                      onClick={() => makeTask(action)}
                      disabled={busy === action.id}
                      className="font-mono text-2xs uppercase text-accent hover:text-white transition-colors disabled:opacity-40"
                    >
                      MAKE TASK
                    </button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {error && <p className="font-mono text-xs text-danger">{error}</p>}
      {notice && <p className="font-mono text-xs text-success">{notice}</p>}

      {canManage && (
        <div className="border-t border-grey-mid pt-3 space-y-2">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="NEW ACTION — WHAT NEEDS DOING"
            rows={2}
            className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light"
          />
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={ownerStaffId}
              onChange={(e) => setOwnerStaffId(e.target.value)}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            >
              <option value="">UNASSIGNED</option>
              {staff.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </select>
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            />
            <button
              onClick={addAction}
              disabled={busy === 'add' || !text.trim()}
              className="border border-grey-mid px-3 py-1.5 font-mono text-xs uppercase text-white hover:border-white transition-colors disabled:opacity-40"
            >
              {busy === 'add' ? 'SAVING_' : '+ ADD ACTION'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
