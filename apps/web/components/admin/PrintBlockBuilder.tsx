'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import {
  MAX_PRINT_BLOCKS,
  PRINT_BLOCK_CATALOG,
  PRINT_DATA_FIELDS,
  PRINT_TEXT_STYLES,
  duplicatePrintBlock,
  movePrintBlock,
  newPrintBlock,
  type PrintBlock,
  type PrintBlockType,
} from '@/lib/print-blocks'

interface Props {
  blocks: PrintBlock[]
  onChange: (blocks: PrintBlock[]) => void
  venueId: string
  onError?: (message: string) => void
}

const INPUT_CLASS =
  'bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white w-full'

/** Ordered single-column block editor for the A5 advert/remainder area. */
export function PrintBlockBuilder({ blocks, onChange, venueId, onError }: Props) {
  const [uploadingId, setUploadingId] = useState<string | null>(null)
  const [uploadError, setUploadError] = useState('')

  function update(index: number, patch: Record<string, unknown>) {
    onChange(
      blocks.map((block, i) => (i === index ? ({ ...block, ...patch } as PrintBlock) : block)),
    )
  }

  function addBlock(type: PrintBlockType) {
    if (blocks.length >= MAX_PRINT_BLOCKS) return
    setUploadError('')
    onChange([...blocks, newPrintBlock(type)])
  }

  async function uploadImage(index: number, blockId: string, file: File) {
    setUploadingId(blockId)
    setUploadError('')
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await fetch(`/api/admin/print-media?venueId=${encodeURIComponent(venueId)}`, {
        method: 'POST',
        body: form,
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.file) {
        const msg = data?.error ?? 'IMAGE UPLOAD FAILED'
        setUploadError(msg)
        onError?.(msg)
        return
      }
      update(index, { file: data.file })
    } catch {
      setUploadError('IMAGE UPLOAD FAILED')
      onError?.('IMAGE UPLOAD FAILED')
    } finally {
      setUploadingId(null)
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="font-mono text-xs uppercase tracking-wider text-grey-light">
          ADVERT BLOCKS ({blocks.length}/{MAX_PRINT_BLOCKS})
        </span>
      </div>

      <div className="flex items-center gap-1 flex-wrap">
        {PRINT_BLOCK_CATALOG.map((item) => (
          <button
            key={item.type}
            type="button"
            title={item.description}
            disabled={blocks.length >= MAX_PRINT_BLOCKS}
            onClick={() => addBlock(item.type)}
            className="font-mono text-xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:border-white hover:text-white transition-colors disabled:opacity-40"
          >
            + {item.label}
          </button>
        ))}
      </div>

      {blocks.length === 0 && (
        <p className="border border-grey-mid p-3 font-mono text-xs uppercase text-grey-light">
          NO BLOCKS — ADD TEXT, FIELDS, OFFERS, URLS, IMAGES OR QR CODES TO THE ADVERT AREA.
        </p>
      )}

      <ol className="space-y-2">
        {blocks.map((block, index) => (
          <li
            key={block.id}
            data-testid={`print-block-${index}`}
            className="border border-grey-mid p-2 space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-xs uppercase text-white">
                {index + 1}. {block.type}
              </span>
              <span className="flex items-center gap-1 flex-wrap">
                <button
                  type="button"
                  aria-label={`Move ${block.type} block up`}
                  disabled={index === 0}
                  onClick={() => onChange(movePrintBlock(blocks, index, -1))}
                  className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-1 text-grey-light hover:border-white hover:text-white disabled:opacity-30"
                >
                  UP
                </button>
                <button
                  type="button"
                  aria-label={`Move ${block.type} block down`}
                  disabled={index === blocks.length - 1}
                  onClick={() => onChange(movePrintBlock(blocks, index, 1))}
                  className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-1 text-grey-light hover:border-white hover:text-white disabled:opacity-30"
                >
                  DOWN
                </button>
                <button
                  type="button"
                  aria-label={`Duplicate ${block.type} block`}
                  onClick={() => onChange(duplicatePrintBlock(blocks, index))}
                  className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-1 text-grey-light hover:border-white hover:text-white"
                >
                  DUPLICATE
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${block.type} block`}
                  onClick={() => onChange(blocks.filter((_, i) => i !== index))}
                  className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-1 text-grey-light hover:border-danger hover:text-danger"
                >
                  DELETE
                </button>
              </span>
            </div>

            {block.type === 'TEXT' && (
              <div className="space-y-1.5">
                <textarea
                  aria-label="Block text"
                  value={block.text}
                  rows={2}
                  onChange={(e) => update(index, { text: e.target.value })}
                  placeholder="CUSTOM COPY — USE {{card.number}}, {{card.amount}}, {{brand.name}}..."
                  className={`${INPUT_CLASS} font-sans resize-none`}
                />
                <div className="flex items-center gap-2">
                  <label className="font-mono text-2xs uppercase text-grey-light shrink-0">STYLE</label>
                  <select
                    aria-label="Block text style"
                    value={block.style}
                    onChange={(e) => update(index, { style: e.target.value })}
                    className={INPUT_CLASS}
                  >
                    {PRINT_TEXT_STYLES.map((s) => (
                      <option key={s.value} value={s.value}>{s.label}</option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {block.type === 'FIELD' && (
              <div className="space-y-1.5">
                <select
                  aria-label="Field data key"
                  value={block.key}
                  onChange={(e) => update(index, { key: e.target.value })}
                  className={INPUT_CLASS}
                >
                  {PRINT_DATA_FIELDS.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.group} — {f.label}
                    </option>
                  ))}
                </select>
                <Input
                  aria-label="Field label"
                  value={block.label}
                  onChange={(e) => update(index, { label: e.target.value })}
                  placeholder="LABEL (OPTIONAL)"
                />
                <div className="flex items-center gap-2">
                  <label className="font-mono text-2xs uppercase text-grey-light shrink-0">STYLE</label>
                  <select
                    aria-label="Field style"
                    value={block.style}
                    onChange={(e) => update(index, { style: e.target.value })}
                    className={INPUT_CLASS}
                  >
                    {PRINT_TEXT_STYLES.map((s) => (
                      <option key={s.value} value={s.value}>{s.label}</option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {block.type === 'OFFER' && (
              <div className="space-y-1.5">
                <Input
                  aria-label="Offer title"
                  value={block.title}
                  onChange={(e) => update(index, { title: e.target.value })}
                  placeholder="OFFER TITLE"
                />
                <textarea
                  aria-label="Offer body"
                  value={block.body}
                  rows={2}
                  onChange={(e) => update(index, { body: e.target.value })}
                  placeholder="OFFER DETAILS"
                  className={`${INPUT_CLASS} font-sans resize-none`}
                />
                <Input
                  aria-label="Offer valid until"
                  value={block.validUntil}
                  onChange={(e) => update(index, { validUntil: e.target.value })}
                  placeholder="VALID UNTIL (OPTIONAL)"
                />
                <textarea
                  aria-label="Offer terms"
                  value={block.terms}
                  rows={2}
                  onChange={(e) => update(index, { terms: e.target.value })}
                  placeholder="TERMS (OPTIONAL)"
                  className={`${INPUT_CLASS} font-sans resize-none`}
                />
              </div>
            )}

            {block.type === 'URL' && (
              <div className="space-y-1.5">
                <Input
                  aria-label="URL label"
                  value={block.label}
                  onChange={(e) => update(index, { label: e.target.value })}
                  placeholder="LABEL (OPTIONAL)"
                />
                <Input
                  aria-label="URL"
                  value={block.url}
                  onChange={(e) => update(index, { url: e.target.value })}
                  placeholder="https://example.com"
                />
              </div>
            )}

            {block.type === 'IMAGE' && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 flex-wrap">
                  {block.file ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={`/api/upload/${encodeURIComponent(block.file)}`}
                      alt={block.caption || 'Advert image'}
                      className="h-12 w-12 border border-grey-mid object-cover"
                    />
                  ) : (
                    <span className="font-mono text-2xs uppercase text-grey-light">NO IMAGE</span>
                  )}
                  <label className="cursor-pointer font-mono text-2xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:border-white hover:text-white transition-colors">
                    {uploadingId === block.id ? 'UPLOADING…' : block.file ? 'REPLACE IMAGE' : 'UPLOAD IMAGE'}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0]
                        e.target.value = ''
                        if (f) void uploadImage(index, block.id, f)
                      }}
                    />
                  </label>
                  {block.file && (
                    <span className="font-mono text-2xs text-grey-light truncate max-w-[160px]">
                      {block.file}
                    </span>
                  )}
                </div>
                <Input
                  aria-label="Image caption"
                  value={block.caption}
                  onChange={(e) => update(index, { caption: e.target.value })}
                  placeholder="CAPTION (OPTIONAL)"
                />
              </div>
            )}

            {block.type === 'QR' && (
              <div className="space-y-1.5">
                <Input
                  aria-label="QR value"
                  value={block.value}
                  onChange={(e) => update(index, { value: e.target.value })}
                  placeholder="https://example.com OR TEXT"
                />
                <Input
                  aria-label="QR label"
                  value={block.label}
                  onChange={(e) => update(index, { label: e.target.value })}
                  placeholder="LABEL (OPTIONAL)"
                />
              </div>
            )}
          </li>
        ))}
      </ol>

      {uploadError && <p className="font-mono text-xs text-danger">{uploadError}</p>}

      {blocks.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onChange([])}
            title="REMOVE EVERY BLOCK FROM THIS ADVERT AREA"
          >
            CLEAR BLOCKS
          </Button>
        </div>
      )}
    </div>
  )
}
