'use client'

import {
  normaliseWorkerPermissionKeys,
  workerKey,
  WORKER_PERMISSION_TREE,
} from '@/lib/worker-permissions/registry'

interface WorkerPermissionChecklistProps {
  selected: string[]
  onChange: (keys: string[]) => void
}

/**
 * Grouped worker-permission checklist shared by the worker profile editor.
 * Ticking an action implies its area's VIEW; unticking VIEW clears the whole
 * area so a profile can never hold an orphan action key.
 */
export function WorkerPermissionChecklist({ selected, onChange }: WorkerPermissionChecklistProps) {
  const set = new Set(selected)

  function toggle(key: string) {
    if (set.has(key)) {
      if (key.endsWith('.view')) {
        const areaPrefix = key.slice(0, key.lastIndexOf('.'))
        onChange(normaliseWorkerPermissionKeys(selected.filter((k) => !k.startsWith(`${areaPrefix}.`))))
        return
      }
      onChange(normaliseWorkerPermissionKeys(selected.filter((k) => k !== key)))
      return
    }
    onChange(normaliseWorkerPermissionKeys([...selected, key]))
  }

  return (
    <div className="space-y-3">
      {WORKER_PERMISSION_TREE.map((area) => (
        <div key={area.key} className="border border-grey-mid p-3 space-y-2">
          <div className="font-mono text-xs uppercase tracking-wider text-grey-light">
            {area.label}
          </div>
          <div className="space-y-1.5">
            {area.functions.map((fn) => {
              const key = workerKey(area.key, fn.key)
              return (
                <label
                  key={key}
                  className="flex items-center gap-2 cursor-pointer font-mono text-xs uppercase text-white"
                >
                  <input
                    type="checkbox"
                    checked={set.has(key)}
                    onChange={() => toggle(key)}
                    className="accent-white"
                    aria-label={`${area.label} ${fn.label}`}
                  />
                  <span>{fn.label}</span>
                </label>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}
