'use client'

import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'

/**
 * One live reference that prevents a delete. Mirrors the shape returned by the
 * server (`{ kind, count, label, href }`); declared locally so this component
 * has no dependency on any specific usage lib.
 */
export interface InUseBlocker {
  kind: string
  count: number
  label: string
  href: string
}

interface InUseBlockersModalProps {
  open: boolean
  title: string
  /** The record the user tried to delete. */
  name: string
  /** Plain-English summary sentence above the list. */
  summary: string
  blockers: InUseBlocker[]
  onClose: () => void
}

/**
 * Shared "still in use" blocker list (floor plans, room layouts, and any future
 * delete-protected record). The DELETE route returns 409
 * `{ error: 'IN USE', blockers }`; the caller opens this modal instead of
 * reloading.
 */
export function InUseBlockersModal({ open, title, name, summary, blockers, onClose }: InUseBlockersModalProps) {
  return (
    <Modal isOpen={open} onClose={onClose} title={title} size="md">
      <div className="space-y-3">
        <p className="font-mono text-xs uppercase text-white">{name}</p>
        <p className="font-mono text-xs text-grey-light leading-relaxed">{summary}</p>
        <div className="border border-danger/60 divide-y divide-grey-mid">
          {blockers.map((blocker) => (
            <div key={blocker.kind} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="font-mono text-xs text-white">{blocker.label}</span>
              <a
                href={blocker.href}
                className="font-mono text-xs uppercase text-gold border border-grey-mid px-1.5 py-0.5 hover:border-white hover:text-white shrink-0"
              >
                OPEN →
              </a>
            </div>
          ))}
        </div>
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" onClick={onClose}>CANCEL</Button>
        </div>
      </div>
    </Modal>
  )
}
