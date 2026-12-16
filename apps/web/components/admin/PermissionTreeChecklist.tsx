'use client'

import { completeGrantSet, PERMISSION_TREE, type PermissionArea } from '@/lib/permissions/registry'

interface PermissionTreeChecklistProps {
  selected: readonly string[]
  onChange: (next: string[]) => void
}

/**
 * Shared permission-tree checkbox grid (#451). Used by the Staff ACCESS drawer
 * and the Access Roles panel, so both edit the same leaf keys with the same
 * implied-view rules.
 */
export function PermissionTreeChecklist({ selected, onChange }: PermissionTreeChecklistProps) {
  const activeSet = new Set(selected)

  function toggleKey(key: string, on: boolean) {
    if (on) {
      // Granting any function brings its sub-area's view along.
      onChange(completeGrantSet([...selected, key]))
      return
    }
    let next = selected.filter((k) => k !== key)
    // Removing a function also drops its sub-area's view when nothing else in
    // that sub-area remains granted.
    if (!key.endsWith('.view')) {
      const subAreaPrefix = key.slice(0, key.lastIndexOf('.'))
      const viewKey = `${subAreaPrefix}.view`
      const stillGranted = next.some((k) => k !== viewKey && k.startsWith(`${subAreaPrefix}.`))
      if (!stillGranted) next = next.filter((k) => k !== viewKey)
    }
    onChange(next)
  }

  function subAreaGranted(area: PermissionArea): boolean {
    return area.subAreas.some((sub) =>
      sub.functions.some((fn) => activeSet.has(`${area.key}.${sub.key}.${fn.key}`)),
    )
  }

  return (
    <div className="space-y-3">
      {PERMISSION_TREE.map((area) => {
        const granted = subAreaGranted(area)
        return (
          <div
            key={area.key}
            className={`border p-3 ${granted ? 'border-white/40' : 'border-grey-mid'}`}
          >
            <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light mb-2">
              {area.label}
              {granted && <span className="text-success ml-2">✓</span>}
            </h3>
            <div className="space-y-2">
              {area.subAreas.map((sub) => (
                <div key={sub.key} className="border-l border-grey-mid ml-2 pl-3">
                  <div className="font-mono text-xs uppercase text-grey-light tracking-wider mb-1">
                    {sub.label}
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {sub.functions.map((fn) => {
                      const key = `${area.key}.${sub.key}.${fn.key}`
                      const checked = activeSet.has(key)
                      return (
                        <label
                          key={key}
                          className={`flex items-center gap-1.5 font-mono text-xs uppercase cursor-pointer transition-colors ${
                            checked ? 'text-white' : 'text-grey-light hover:text-white'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => toggleKey(key, e.target.checked)}
                            className="accent-white"
                          />
                          {fn.label}
                        </label>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}
