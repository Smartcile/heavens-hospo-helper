'use client'

import { useEffect, useId, useRef, useState } from 'react'

interface Option {
  value: string
  label: string
}

interface OptionGroup {
  label: string
  options: Option[]
}

interface Props {
  options?: Option[]
  groups?: OptionGroup[]
  value: string
  onChange: (value: string) => void
  placeholder?: string
  className?: string
  /** Visible label rendered above the field and associated with the input. */
  label?: string
  /** Accessible name when no visible label is rendered. */
  'aria-label'?: string
  'aria-describedby'?: string
  /** Id on the focusable input, for a sibling `<label htmlFor>`. */
  id?: string
  footerAction?: { label: string; onClick: () => void }
  /** Shown inside the open list when there is nothing to pick. */
  emptyLabel?: string
  disabled?: boolean
}

interface Entry {
  option: Option
  group: string | null
}

export function SearchSelect({
  options,
  groups,
  value,
  onChange,
  placeholder,
  className,
  label,
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedBy,
  id,
  footerAction,
  emptyLabel,
  disabled,
}: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [highlightIdx, setHighlightIdx] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const generatedId = useId()
  const inputId = id ?? (label ? `${generatedId}-input` : undefined)
  const listboxId = `${generatedId}-listbox`
  const optionId = (index: number) => `${generatedId}-option-${index}`

  const allEntries: Entry[] = []

  if (groups) {
    for (const g of groups) {
      for (const o of g.options) allEntries.push({ option: o, group: g.label })
    }
  } else if (options) {
    for (const o of options) allEntries.push({ option: o, group: null })
  }

  const filtered = query
    ? allEntries.filter((e) => e.option.label.toLowerCase().includes(query.toLowerCase()))
    : allEntries

  // Consecutive entries sharing a group render inside one group block, so a
  // header is not lost when the group's first option is filtered out.
  const groupedEntries: { label: string | null; entries: { entry: Entry; index: number }[] }[] = []
  filtered.forEach((entry, index) => {
    const last = groupedEntries[groupedEntries.length - 1]
    if (last && last.label === entry.group) last.entries.push({ entry, index })
    else groupedEntries.push({ label: entry.group, entries: [{ entry, index }] })
  })

  const selectedLabel = allEntries.find((e) => e.option.value === value)?.option.label ?? ''
  const activeDescendant = open && filtered[highlightIdx] ? optionId(highlightIdx) : undefined

  useEffect(() => {
    setHighlightIdx(0)
  }, [query])

  useEffect(() => {
    if (!open || !activeDescendant || typeof document === 'undefined') return
    const el = document.getElementById(activeDescendant)
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [open, activeDescendant])

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
        setQuery('')
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [])

  function select(id: string) {
    onChange(id)
    setOpen(false)
    setQuery('')
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (disabled) return
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        setOpen(true)
        e.preventDefault()
      }
      return
    }
    if (e.key === 'ArrowDown') {
      setHighlightIdx((p) => Math.min(p + 1, Math.max(filtered.length - 1, 0)))
      e.preventDefault()
    } else if (e.key === 'ArrowUp') {
      setHighlightIdx((p) => Math.max(p - 1, 0))
      e.preventDefault()
    } else if (e.key === 'Home') {
      setHighlightIdx(0)
      e.preventDefault()
    } else if (e.key === 'End') {
      setHighlightIdx(Math.max(filtered.length - 1, 0))
      e.preventDefault()
    } else if (e.key === 'Enter') {
      if (filtered[highlightIdx]) select(filtered[highlightIdx].option.value)
      e.preventDefault()
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      setOpen(false)
      setQuery('')
    }
  }

  function renderOption(entry: Entry, index: number) {
    return (
      <button
        key={`${entry.group ?? ''}:${entry.option.value}:${index}`}
        id={optionId(index)}
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={value === entry.option.value}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => select(entry.option.value)}
        onMouseEnter={() => setHighlightIdx(index)}
        className={`block w-full text-left px-3 py-2 font-mono text-xs uppercase ${
          index === highlightIdx
            ? 'bg-grey-mid/30 text-white'
            : value === entry.option.value
            ? 'bg-grey-mid/20 text-white'
            : 'text-grey-light hover:bg-grey-mid/20 hover:text-white'
        }`}
      >
        {entry.option.label}
      </button>
    )
  }

  return (
    <div className={`flex flex-col gap-1 ${className ?? ''}`}>
      {label && (
        <label htmlFor={inputId} className="label">
          {label}
        </label>
      )}
      <div ref={containerRef} className="relative">
        <div className="relative">
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            role="combobox"
            aria-label={ariaLabel}
            aria-describedby={ariaDescribedBy}
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-activedescendant={activeDescendant}
            aria-haspopup="listbox"
            value={open ? query : selectedLabel}
            onChange={(e) => { if (disabled) return; setQuery(e.target.value); setOpen(true) }}
            onFocus={() => { if (disabled) return; setOpen(true); setQuery('') }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            disabled={disabled}
            className={`w-full bg-black border font-mono text-xs px-3 py-2 outline-none placeholder:text-grey-light disabled:opacity-40 disabled:cursor-not-allowed ${
              open ? 'border-white text-white' : 'border-grey-mid text-white focus:border-white'
            }`}
          />
          {value && !disabled && (
            <button
              type="button"
              aria-label="CLEAR"
              onClick={(e) => { e.stopPropagation(); onChange(''); setQuery('') }}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-grey-light hover:text-danger font-mono text-xs leading-none"
            >
              ×
            </button>
          )}
        </div>
        {open && (filtered.length > 0 || footerAction) && (
          <div
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel ?? label ?? 'OPTIONS'}
            className="absolute top-full left-0 right-0 z-50 mt-1 border border-grey-mid bg-black max-h-60 overflow-y-auto shadow-lg"
          >
            {groupedEntries.map((group, gi) =>
              group.label ? (
                <div key={`${group.label}:${gi}`} role="group" aria-label={group.label}>
                  <div className="px-3 py-1 font-mono text-xs uppercase text-grey-light border-b border-grey-mid bg-grey-dark/30">
                    {group.label}
                  </div>
                  {group.entries.map(({ entry, index }) => renderOption(entry, index))}
                </div>
              ) : (
                <div key={`ungrouped:${gi}`}>
                  {group.entries.map(({ entry, index }) => renderOption(entry, index))}
                </div>
              ),
            )}
            {footerAction && (
              <button
                type="button"
                onClick={(e) => { e.preventDefault(); setOpen(false); setQuery(''); footerAction.onClick() }}
                className="block w-full text-left px-3 py-2 font-mono text-xs uppercase text-info hover:bg-grey-mid/20 border-t border-grey-mid sticky bottom-0 bg-black"
              >
                + {footerAction.label}
              </button>
            )}
          </div>
        )}
        {open && filtered.length === 0 && !footerAction && (query.trim() || emptyLabel) && (
          <div className="absolute top-full left-0 right-0 z-50 mt-1 border border-grey-mid bg-black p-3">
            <p className="font-mono text-xs text-grey-light uppercase">{query.trim() ? 'NO RESULTS' : emptyLabel}</p>
          </div>
        )}
      </div>
    </div>
  )
}
