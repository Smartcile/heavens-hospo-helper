'use client'

import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { getWidgetHelp, type WidgetHelpId } from '@/lib/widget-help'

interface InfoTipProps {
  helpId: WidgetHelpId
  className?: string
}

/**
 * Small `?` disclosure that opens a plain-English explanation (#497).
 * Hover and keyboard focus open the popover; click/tap pins or toggles it;
 * Escape, blur and an outside pointerdown close it. The popover only renders
 * while open, so a closed tip adds no text or tooltip node to the DOM.
 */
export function InfoTip({ helpId, className }: InfoTipProps) {
  const help = getWidgetHelp(helpId)
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [align, setAlign] = useState<'start' | 'end'>('start')
  const [narrow, setNarrow] = useState(false)
  const wrapperRef = useRef<HTMLSpanElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const generatedId = useId()
  const tooltipId = `${generatedId}-tip`

  function close() {
    setPinned(false)
    setOpen(false)
  }

  useEffect(() => {
    if (!open) return
    function place() {
      const rect = wrapperRef.current?.getBoundingClientRect()
      if (!rect || typeof window === 'undefined') return
      const fullWidth = Math.min(256, window.innerWidth * 0.8)
      const narrowWidth = Math.min(192, window.innerWidth * 0.8)
      const spaceLeft = rect.right
      const spaceRight = window.innerWidth - rect.left
      if (spaceRight >= fullWidth) {
        setAlign('start')
        setNarrow(false)
      } else if (spaceLeft >= fullWidth) {
        setAlign('end')
        setNarrow(false)
      } else if (spaceLeft >= narrowWidth) {
        setAlign('end')
        setNarrow(true)
      } else if (spaceRight >= narrowWidth) {
        setAlign('start')
        setNarrow(true)
      } else {
        setAlign(spaceLeft >= spaceRight ? 'end' : 'start')
        setNarrow(true)
      }
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      // Focus first: focusing the button fires onFocus (which opens the tip),
      // so the close state updates below must land afterwards.
      buttonRef.current?.focus()
      setPinned(false)
      setOpen(false)
    }
    function handlePointerDown(e: PointerEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setPinned(false)
        setOpen(false)
      }
    }
    place()
    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('resize', place)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('resize', place)
    }
  }, [open])

  return (
    <span
      ref={wrapperRef}
      className={cn('relative inline-flex align-middle', className)}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => {
        if (!pinned) setOpen(false)
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-label={`WHAT IS ${help.term}?`}
        aria-expanded={open}
        aria-controls={tooltipId}
        onClick={() => {
          if (pinned) {
            close()
          } else {
            setPinned(true)
            setOpen(true)
          }
        }}
        onFocus={() => setOpen(true)}
        onBlur={close}
        className={cn(
          'inline-flex min-h-6 min-w-6 items-center justify-center border font-mono text-2xs leading-none',
          open
            ? 'border-white bg-grey-dark text-white'
            : 'border-grey-mid bg-black text-grey-light hover:border-white hover:text-white',
        )}
      >
        ?
      </button>
      {open && (
        <span
          id={tooltipId}
          role="tooltip"
          className={cn(
            'absolute top-full z-30 mt-1 block max-w-[80vw] border border-grey-mid bg-black p-2 font-mono text-2xs normal-case tracking-normal text-white shadow-lg',
            narrow ? 'w-48' : 'w-64',
            align === 'end' ? 'right-0' : 'left-0',
          )}
        >
          <span className="block uppercase tracking-wider text-grey-light">{help.term}</span>
          <span className="mt-1 block text-white">{help.body}</span>
        </span>
      )}
    </span>
  )
}

/**
 * A metric label heading with a trailing `?` info tip. `children` is rendered
 * as the label's own text node (so exact-text queries and the sibling value
 * element keep working) and the tip sits beside it.
 */
export function MetricLabel({
  helpId,
  children,
  className,
}: {
  helpId: WidgetHelpId
  children: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex items-center gap-1', className)}>
      {children}
      <InfoTip helpId={helpId} />
    </div>
  )
}
