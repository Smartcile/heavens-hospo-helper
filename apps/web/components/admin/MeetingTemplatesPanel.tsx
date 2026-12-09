'use client'

import { useState } from 'react'
import {
  MEETING_BLOCK_TYPES,
  defaultMeetingBlocks,
  defaultMeetingConfig,
  meetingBlockLabel,
  summariseMeetingBlock,
} from '@/lib/meeting-blocks'
import type { MeetingTemplateDTO } from '@/components/admin/meeting-types'

interface TemplateBlockDraft {
  type: string
  title: string | null
  config: Record<string, unknown>
}

interface MeetingTemplatesPanelProps {
  venueId: string
  templates: MeetingTemplateDTO[]
  canManage: boolean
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

export function MeetingTemplatesPanel({
  venueId,
  templates,
  canManage,
  onChanged,
}: MeetingTemplatesPanelProps) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [duration, setDuration] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editDescription, setEditDescription] = useState('')
  const [editDuration, setEditDuration] = useState('')
  const [editBlocks, setEditBlocks] = useState<TemplateBlockDraft[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  const venueTemplates = templates.filter((template) => !template.isBuiltIn)

  async function create() {
    if (!name.trim()) return
    setBusy('create')
    setError('')
    try {
      await send('/api/admin/meeting-templates', 'POST', {
        venueId,
        name,
        description,
        defaultDurationMinutes: duration || null,
        blocks: defaultMeetingBlocks(),
      })
      setName('')
      setDescription('')
      setDuration('')
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  function startEdit(template: MeetingTemplateDTO) {
    setEditingId(template.id)
    setEditName(template.name)
    setEditDescription(template.description ?? '')
    setEditDuration(template.defaultDurationMinutes ? String(template.defaultDurationMinutes) : '')
    setEditBlocks(template.blocks.map((block) => ({ ...block })))
    setError('')
  }

  async function saveEdit(id: string) {
    setBusy(id)
    setError('')
    try {
      await send(`/api/admin/meeting-templates/${id}`, 'PUT', {
        venueId,
        name: editName,
        description: editDescription,
        defaultDurationMinutes: editDuration || null,
        blocks: editBlocks,
      })
      setEditingId(null)
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function duplicate(template: MeetingTemplateDTO) {
    setBusy(template.id)
    setError('')
    try {
      await send(`/api/admin/meeting-templates/${template.id}/duplicate`, 'POST', { venueId })
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function remove(template: MeetingTemplateDTO) {
    if (!confirm(`DELETE "${template.name}"? EXISTING MEETINGS KEEP THEIR BLOCKS.`)) return
    setBusy(template.id)
    setError('')
    try {
      await send(
        `/api/admin/meeting-templates/${template.id}?venueId=${encodeURIComponent(venueId)}`,
        'DELETE',
      )
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function move(template: MeetingTemplateDTO, direction: -1 | 1) {
    const index = venueTemplates.findIndex((row) => row.id === template.id)
    const target = index + direction
    if (index < 0 || target < 0 || target >= venueTemplates.length) return
    const next = [...venueTemplates]
    ;[next[index], next[target]] = [next[target], next[index]]
    setBusy(template.id)
    setError('')
    try {
      await send('/api/admin/meeting-templates/reorder', 'POST', {
        venueId,
        orderedIds: next.map((row) => row.id),
      })
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        {templates.length === 0 ? (
          <p className="font-mono text-xs text-grey-light">NO TEMPLATES YET.</p>
        ) : (
          templates.map((template) => (
            <div key={template.id} className="border border-grey-mid p-2 space-y-1">
              {editingId === template.id ? (
                <div className="space-y-2">
                  <input
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                  />
                  <input
                    value={editDescription}
                    onChange={(e) => setEditDescription(e.target.value)}
                    placeholder="DESCRIPTION"
                    className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light"
                  />
                  <div className="space-y-1">
                    <div className="font-mono text-2xs uppercase text-grey-light">BLOCKS</div>
                    {editBlocks.length === 0 ? (
                      <p className="font-mono text-2xs uppercase text-grey-light">NO BLOCKS — A MEETING FROM THIS TEMPLATE STARTS EMPTY.</p>
                    ) : (
                      editBlocks.map((block, index) => (
                        <div key={`${block.type}-${index}`} className="flex items-center justify-between gap-2 border border-grey-mid/60 px-2 py-1">
                          <span className="font-mono text-2xs uppercase text-white">{meetingBlockLabel(block.type)}</span>
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => setEditBlocks((current) => {
                                if (index <= 0) return current
                                const next = [...current]
                                ;[next[index - 1], next[index]] = [next[index], next[index - 1]]
                                return next
                              })}
                              className="font-mono text-2xs uppercase text-grey-light hover:text-white"
                            >
                              ↑
                            </button>
                            <button
                              onClick={() => setEditBlocks((current) => {
                                if (index >= current.length - 1) return current
                                const next = [...current]
                                ;[next[index], next[index + 1]] = [next[index + 1], next[index]]
                                return next
                              })}
                              className="font-mono text-2xs uppercase text-grey-light hover:text-white"
                            >
                              ↓
                            </button>
                            <button
                              onClick={() => setEditBlocks((current) => current.filter((_, i) => i !== index))}
                              className="font-mono text-2xs uppercase text-grey-light hover:text-danger"
                            >
                              REMOVE
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                    <select
                      defaultValue=""
                      onChange={(e) => {
                        const type = e.target.value
                        if (!type) return
                        setEditBlocks((current) => [
                          ...current,
                          { type, title: null, config: defaultMeetingConfig(type) },
                        ])
                        e.currentTarget.value = ''
                      }}
                      className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                    >
                      <option value="">+ ADD BLOCK</option>
                      {MEETING_BLOCK_TYPES.filter(
                        (type) => !editBlocks.some((block) => block.type === type),
                      ).map((type) => (
                        <option key={type} value={type}>{meetingBlockLabel(type)}</option>
                      ))}
                    </select>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={480}
                      value={editDuration}
                      onChange={(e) => setEditDuration(e.target.value)}
                      placeholder="DURATION (MIN)"
                      className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light"
                    />
                    <button
                      onClick={() => saveEdit(template.id)}
                      disabled={busy === template.id}
                      className="border border-white bg-white text-black px-3 py-1.5 font-mono text-xs uppercase hover:opacity-80 disabled:opacity-40"
                    >
                      SAVE
                    </button>
                    <button
                      onClick={() => setEditingId(null)}
                      className="border border-grey-mid px-3 py-1.5 font-mono text-xs uppercase text-white hover:border-white"
                    >
                      CANCEL
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-mono text-xs text-white truncate">
                        {template.name}
                        {template.isBuiltIn && (
                          <span className="ml-2 font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light">
                            BUILT-IN
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-2xs uppercase text-grey-light">
                        {template.blocks.length} BLOCK{template.blocks.length === 1 ? '' : 'S'} · USED BY {template.meetingCount}
                        {template.defaultDurationMinutes ? ` · ${template.defaultDurationMinutes} MIN` : ''}
                      </div>
                      {template.description && (
                        <div className="font-mono text-2xs text-grey-light">{template.description}</div>
                      )}
                    </div>
                    {canManage && (
                      <div className="flex items-center gap-2 shrink-0">
                        {!template.isBuiltIn && (
                          <>
                            <button
                              onClick={() => startEdit(template)}
                              className="font-mono text-2xs uppercase text-grey-light hover:text-white transition-colors"
                            >
                              EDIT
                            </button>
                            <button
                              onClick={() => move(template, -1)}
                              disabled={busy === template.id}
                              className="font-mono text-2xs uppercase text-grey-light hover:text-white transition-colors disabled:opacity-40"
                            >
                              ↑
                            </button>
                            <button
                              onClick={() => move(template, 1)}
                              disabled={busy === template.id}
                              className="font-mono text-2xs uppercase text-grey-light hover:text-white transition-colors disabled:opacity-40"
                            >
                              ↓
                            </button>
                            <button
                              onClick={() => remove(template)}
                              disabled={busy === template.id}
                              className="font-mono text-2xs uppercase text-grey-light hover:text-danger transition-colors disabled:opacity-40"
                            >
                              DEL
                            </button>
                          </>
                        )}
                        <button
                          onClick={() => duplicate(template)}
                          disabled={busy === template.id}
                          className="font-mono text-2xs uppercase text-accent hover:text-white transition-colors disabled:opacity-40"
                        >
                          DUPLICATE
                        </button>
                      </div>
                    )}
                  </div>
                  {template.blocks.length > 0 && (
                    <div className="font-mono text-2xs text-grey-light">
                      {template.blocks
                        .map((block) => `${block.type} — ${summariseMeetingBlock(block)}`)
                        .join(' · ')}
                    </div>
                  )}
                </>
              )}
            </div>
          ))
        )}
      </div>

      {error && <p className="font-mono text-xs text-danger">{error}</p>}

      {canManage && (
        <div className="border-t border-grey-mid pt-3 space-y-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="NEW TEMPLATE NAME"
            className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light"
          />
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="DESCRIPTION (OPTIONAL)"
            className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light"
          />
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={1}
              max={480}
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
              placeholder="DURATION (MIN)"
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light"
            />
            <button
              onClick={create}
              disabled={busy === 'create' || !name.trim()}
              className="border border-grey-mid px-3 py-1.5 font-mono text-xs uppercase text-white hover:border-white transition-colors disabled:opacity-40"
            >
              {busy === 'create' ? 'SAVING_' : '+ NEW TEMPLATE'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
