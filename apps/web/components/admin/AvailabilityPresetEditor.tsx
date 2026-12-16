'use client'

// QUICK PICK PRESETS editor for Settings → GENERAL → ROSTER AVAILABILITY (#249).
// Sections group the presets shown in the day editor, each with an audience so
// the worker app and the admin grid can carry different picks. The whole config
// is stored on the existing `Venue.availabilityPresets` JSON column — no schema
// change.

import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import {
  DEFAULT_AVAILABILITY_PRESET_SECTIONS,
  MAX_AVAILABILITY_PRESET_SECTIONS,
  MAX_AVAILABILITY_PRESETS_TOTAL,
  fromMinutes,
  minutesOfTime,
  quarterHourEndOptions,
  quarterHourOptions,
  type AvailabilityPreset,
  type AvailabilityPresetAudience,
  type AvailabilityPresetSection,
} from '@/lib/availability'

const START_OPTIONS = quarterHourOptions().map((t) => ({ value: t, label: t }))
const END_OPTIONS = quarterHourEndOptions().map((t) => ({ value: t, label: t }))
const AUDIENCE_OPTIONS: { value: AvailabilityPresetAudience; label: string }[] = [
  { value: 'BOTH', label: 'BOTH' },
  { value: 'ADMIN', label: 'ADMIN ONLY' },
  { value: 'WORKER', label: 'WORKER ONLY' },
]

let fallbackId = 0
function newId(prefix: string): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return `${prefix}-${cryptoObj.randomUUID()}`
  fallbackId += 1
  return `${prefix}-${Date.now()}-${fallbackId}`
}

function cloneDefaults(): AvailabilityPresetSection[] {
  return DEFAULT_AVAILABILITY_PRESET_SECTIONS.map((section) => ({
    ...section,
    presets: section.presets.map((p) => ({ ...p })),
  }))
}

function totalPresets(sections: AvailabilityPresetSection[]): number {
  return sections.reduce((n, section) => n + section.presets.length, 0)
}

function renumber(sections: AvailabilityPresetSection[]): AvailabilityPresetSection[] {
  return sections.map((section, index) => ({ ...section, sortOrder: index }))
}

export function AvailabilityPresetEditor({
  value,
  onChange,
}: {
  value: AvailabilityPresetSection[]
  onChange: (next: AvailabilityPresetSection[]) => void
}) {
  const total = totalPresets(value)

  function updateSection(id: string, patch: Partial<AvailabilityPresetSection>) {
    onChange(value.map((section) => (section.id === id ? { ...section, ...patch } : section)))
  }

  function moveSection(index: number, delta: number) {
    const target = index + delta
    if (target < 0 || target >= value.length) return
    const next = [...value]
    const [row] = next.splice(index, 1)
    next.splice(target, 0, row)
    onChange(renumber(next))
  }

  function addSection() {
    if (value.length >= MAX_AVAILABILITY_PRESET_SECTIONS) return
    onChange([
      ...value,
      {
        id: newId('section'),
        name: `SECTION ${value.length + 1}`,
        sortOrder: value.length,
        audience: 'BOTH',
        presets: [],
      },
    ])
  }

  function removeSection(id: string) {
    if (!confirm('DELETE THIS SECTION AND EVERY PRESET IN IT?')) return
    onChange(renumber(value.filter((section) => section.id !== id)))
  }

  function updatePreset(sectionId: string, key: string, patch: Partial<AvailabilityPreset>) {
    const section = value.find((s) => s.id === sectionId)
    if (!section) return
    updateSection(sectionId, {
      presets: section.presets.map((p) => (p.key === key ? { ...p, ...patch } : p)),
    })
  }

  function addPreset(sectionId: string) {
    if (total >= MAX_AVAILABILITY_PRESETS_TOTAL) return
    const section = value.find((s) => s.id === sectionId)
    if (!section) return
    updateSection(sectionId, {
      presets: [
        ...section.presets,
        {
          key: newId('preset'),
          label: `PRESET ${section.presets.length + 1}`,
          startTime: '09:00',
          endTime: '17:00',
        },
      ],
    })
  }

  function removePreset(sectionId: string, key: string) {
    const section = value.find((s) => s.id === sectionId)
    if (!section) return
    updateSection(sectionId, { presets: section.presets.filter((p) => p.key !== key) })
  }

  function movePreset(sectionId: string, index: number, delta: number) {
    const section = value.find((s) => s.id === sectionId)
    if (!section) return
    const target = index + delta
    if (target < 0 || target >= section.presets.length) return
    const presets = [...section.presets]
    const [row] = presets.splice(index, 1)
    presets.splice(target, 0, row)
    updateSection(sectionId, { presets })
  }

  /**
   * Keep start < end while the selects change: moving the start past the end
   * pushes the end one slot later (24:00 at the latest), and moving the end
   * before the start pulls the start one slot earlier (00:00 at the earliest).
   */
  function setPresetTime(sectionId: string, key: string, field: 'startTime' | 'endTime', time: string) {
    const section = value.find((s) => s.id === sectionId)
    const preset = section?.presets.find((p) => p.key === key)
    if (!preset) return
    if (field === 'startTime') {
      const endTime = minutesOfTime(time) >= minutesOfTime(preset.endTime)
        ? fromMinutes(Math.min(24 * 60, minutesOfTime(time) + 15))
        : preset.endTime
      updatePreset(sectionId, key, { startTime: time, endTime })
    } else {
      const startTime = minutesOfTime(time) <= minutesOfTime(preset.startTime)
        ? fromMinutes(Math.max(0, minutesOfTime(time) - 15))
        : preset.startTime
      updatePreset(sectionId, key, { startTime, endTime: time })
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="font-mono text-2xs uppercase text-grey-light tracking-wider">QUICK PICK PRESETS</div>
          <p className="font-mono text-2xs uppercase text-grey-light mt-1">
            GROUPS OF TAP-TO-STACK WINDOWS ON THE AVAILABILITY DAY EDITOR. THE WORKER APP SHOWS BOTH + WORKER
            SECTIONS; THE ADMIN GRID SHOWS BOTH + ADMIN. TAP A SELECTED PICK AGAIN TO REMOVE IT.
          </p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            if (confirm('RESET THE QUICK PICK PRESETS TO THE DEFAULTS?')) onChange(cloneDefaults())
          }}
        >
          RESET TO DEFAULTS
        </Button>
      </div>

      {value.length === 0 && (
        <p className="font-mono text-2xs uppercase text-grey-light">NO PRESET SECTIONS — ADD ONE BELOW.</p>
      )}

      {value.map((section, sectionIndex) => (
        <div key={section.id} className="border border-grey-mid p-3 space-y-2">
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-40">
              <Input
                label="Section name"
                aria-label="Section name"
                value={section.name}
                onChange={(e) => updateSection(section.id, { name: e.target.value })}
              />
            </div>
            <div className="w-40">
              <Select
                label="Shows in"
                aria-label="Section audience"
                value={section.audience}
                onChange={(e) => updateSection(section.id, { audience: e.target.value as AvailabilityPresetAudience })}
                options={AUDIENCE_OPTIONS}
              />
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => moveSection(sectionIndex, -1)}
                disabled={sectionIndex === 0}
                aria-label={`Move section ${section.name} up`}
                className="w-9 h-9 border border-grey-mid font-mono text-xs text-grey-light hover:border-white hover:text-white transition-colors disabled:opacity-30"
              >
                ↑
              </button>
              <button
                type="button"
                onClick={() => moveSection(sectionIndex, 1)}
                disabled={sectionIndex === value.length - 1}
                aria-label={`Move section ${section.name} down`}
                className="w-9 h-9 border border-grey-mid font-mono text-xs text-grey-light hover:border-white hover:text-white transition-colors disabled:opacity-30"
              >
                ↓
              </button>
              <button
                type="button"
                onClick={() => removeSection(section.id)}
                aria-label={`Delete section ${section.name}`}
                className="h-9 px-3 border border-grey-mid font-mono text-2xs uppercase text-grey-light hover:border-danger hover:text-danger transition-colors"
              >
                DELETE
              </button>
            </div>
          </div>

          {section.presets.length === 0 && (
            <p className="font-mono text-2xs uppercase text-grey-mid">NO PRESETS IN THIS SECTION YET.</p>
          )}

          {section.presets.map((preset, presetIndex) => (
            <div key={preset.key} className="flex flex-wrap items-end gap-2 border-t border-grey-mid/60 pt-2">
              <div className="flex-1 min-w-32">
                <Input
                  label="Label"
                  aria-label="Preset label"
                  value={preset.label}
                  onChange={(e) => updatePreset(section.id, preset.key, { label: e.target.value })}
                />
              </div>
              <div className="w-28">
                <Select
                  label="Start"
                  aria-label="Preset start"
                  value={preset.startTime}
                  onChange={(e) => setPresetTime(section.id, preset.key, 'startTime', e.target.value)}
                  options={START_OPTIONS}
                />
              </div>
              <div className="w-28">
                <Select
                  label="End"
                  aria-label="Preset end"
                  value={preset.endTime}
                  onChange={(e) => setPresetTime(section.id, preset.key, 'endTime', e.target.value)}
                  options={END_OPTIONS}
                />
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => movePreset(section.id, presetIndex, -1)}
                  disabled={presetIndex === 0}
                  aria-label={`Move preset ${preset.label} up`}
                  className="w-9 h-9 border border-grey-mid font-mono text-xs text-grey-light hover:border-white hover:text-white transition-colors disabled:opacity-30"
                >
                  ↑
                </button>
                <button
                  type="button"
                  onClick={() => movePreset(section.id, presetIndex, 1)}
                  disabled={presetIndex === section.presets.length - 1}
                  aria-label={`Move preset ${preset.label} down`}
                  className="w-9 h-9 border border-grey-mid font-mono text-xs text-grey-light hover:border-white hover:text-white transition-colors disabled:opacity-30"
                >
                  ↓
                </button>
                <button
                  type="button"
                  onClick={() => removePreset(section.id, preset.key)}
                  aria-label={`Remove preset ${preset.label}`}
                  className="w-9 h-9 border border-grey-mid font-mono text-xs text-grey-light hover:border-danger hover:text-danger transition-colors"
                >
                  ✕
                </button>
              </div>
            </div>
          ))}

          <div className="border-t border-grey-mid pt-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => addPreset(section.id)}
              disabled={total >= MAX_AVAILABILITY_PRESETS_TOTAL}
            >
              + ADD PRESET
            </Button>
          </div>
        </div>
      ))}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={addSection}
          disabled={value.length >= MAX_AVAILABILITY_PRESET_SECTIONS}
        >
          + ADD SECTION
        </Button>
        <span className="font-mono text-2xs uppercase text-grey-mid">
          {total}/{MAX_AVAILABILITY_PRESETS_TOTAL} PRESETS · {value.length}/{MAX_AVAILABILITY_PRESET_SECTIONS} SECTIONS
        </span>
      </div>

      {/* Live preview — the grouped buttons as the day editor renders them. */}
      <div className="border border-grey-mid p-3 space-y-2">
        <div className="font-mono text-2xs uppercase text-grey-light tracking-wider">LIVE PREVIEW</div>
        {value.every((section) => section.presets.length === 0) && (
          <p className="font-mono text-2xs uppercase text-grey-mid">NO PRESETS TO PREVIEW YET.</p>
        )}
        {value.filter((section) => section.presets.length > 0).map((section) => (
          <div key={`preview-${section.id}`} className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-2xs uppercase text-grey-light">{section.name}</span>
              <span className="font-mono text-2xs uppercase text-grey-mid">{section.audience}</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {section.presets.map((preset) => (
                <div
                  key={`preview-${section.id}:${preset.key}`}
                  className="h-10 border border-grey-mid font-mono text-2xs uppercase text-grey-light flex flex-col items-center justify-center"
                >
                  {preset.label}
                  <span className="block font-mono text-2xs text-grey-mid">
                    {preset.startTime}–{preset.endTime}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
