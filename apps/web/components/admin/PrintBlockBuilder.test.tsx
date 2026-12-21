import { describe, expect, it, vi, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { PrintBlockBuilder } from '@/components/admin/PrintBlockBuilder'
import { newPrintBlock, type PrintBlock } from '@/lib/print-blocks'

function Harness({ initial, venueId = 'v1' }: { initial: PrintBlock[]; venueId?: string }) {
  const [blocks, setBlocks] = useState<PrintBlock[]>(initial)
  return (
    <>
      <PrintBlockBuilder blocks={blocks} onChange={setBlocks} venueId={venueId} />
      <pre data-testid="blocks">{JSON.stringify(blocks)}</pre>
    </>
  )
}

function currentBlocks(): PrintBlock[] {
  return JSON.parse(screen.getByTestId('blocks').textContent ?? '[]')
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('PrintBlockBuilder', () => {
  it('adds, edits, reorders, duplicates and deletes blocks', () => {
    render(<Harness initial={[]} />)
    expect(screen.getByText(/NO BLOCKS/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '+ TEXT' }))
    expect(currentBlocks()).toHaveLength(1)
    expect(currentBlocks()[0].type).toBe('TEXT')

    fireEvent.change(screen.getByLabelText('Block text'), {
      target: { value: 'Book now {{card.number}}' },
    })
    expect(currentBlocks()[0]).toMatchObject({ type: 'TEXT', text: 'Book now {{card.number}}' })

    fireEvent.click(screen.getByRole('button', { name: '+ OFFER' }))
    fireEvent.click(screen.getByRole('button', { name: '+ URL' }))
    expect(currentBlocks().map((b) => b.type)).toEqual(['TEXT', 'OFFER', 'URL'])

    // Move URL up to the middle.
    fireEvent.click(screen.getByRole('button', { name: 'Move URL block up' }))
    expect(currentBlocks().map((b) => b.type)).toEqual(['TEXT', 'URL', 'OFFER'])

    // Edge buttons are disabled.
    expect(screen.getByRole('button', { name: 'Move TEXT block up' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Move OFFER block down' })).toBeDisabled()

    // Duplicate the URL block.
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate URL block' }))
    expect(currentBlocks().map((b) => b.type)).toEqual(['TEXT', 'URL', 'URL', 'OFFER'])

    // Delete the middle URL block.
    const urlBlocks = screen.getAllByRole('button', { name: 'Delete URL block' })
    fireEvent.click(urlBlocks[0])
    expect(currentBlocks().map((b) => b.type)).toEqual(['TEXT', 'URL', 'OFFER'])

    // Edit structured block fields.
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://harbour.example/menu' } })
    fireEvent.change(screen.getByLabelText('Offer title'), { target: { value: 'LUNCH DEAL' } })
    const blocks = currentBlocks()
    expect(blocks[1]).toMatchObject({ type: 'URL', url: 'https://harbour.example/menu' })
    expect(blocks[2]).toMatchObject({ type: 'OFFER', title: 'LUNCH DEAL' })

    // FIELD key select lists internal keys only.
    fireEvent.click(screen.getByRole('button', { name: '+ FIELD' }))
    const keySelect = screen.getByLabelText('Field data key') as HTMLSelectElement
    expect(Array.from(keySelect.options).map((o) => o.value)).toContain('card.amount')
    expect(Array.from(keySelect.options).map((o) => o.value)).toContain('celebration.occasion')
    fireEvent.change(keySelect, { target: { value: 'brand.name' } })
    expect(currentBlocks()[3]).toMatchObject({ type: 'FIELD', key: 'brand.name' })
  })

  it('uploads an IMAGE block through the gated print-media endpoint', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ file: 'print-room.png', url: '/api/upload/print-room.png' }),
    } as Response)
    render(<Harness initial={[newPrintBlock('IMAGE')]} venueId="v2" />)

    const label = screen.getByText('UPLOAD IMAGE') as HTMLLabelElement
    const input = label.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['png'], 'room.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [file] } })

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
    const [url, init] = fetchSpy.mock.calls[0]
    expect(url).toBe('/api/admin/print-media?venueId=v2')
    expect((init as RequestInit).method).toBe('POST')
    const body = (init as RequestInit).body as FormData
    expect(body.get('file')).toBe(file)

    await waitFor(() => expect(currentBlocks()[0]).toMatchObject({ type: 'IMAGE', file: 'print-room.png' }))
    const img = screen.getByAltText('Advert image') as HTMLImageElement
    expect(img.getAttribute('src')).toBe('/api/upload/print-room.png')
  })

  it('shows the server error when an image upload is rejected', async () => {
    const onError = vi.fn()
    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      json: async () => ({ error: 'ONLY PNG, JPEG OR WEBP IMAGES ARE ALLOWED' }),
    } as Response)
    render(
      <div>
        <PrintBlockBuilder
          blocks={[newPrintBlock('IMAGE')]}
          onChange={() => {}}
          venueId="v1"
          onError={onError}
        />
      </div>,
    )
    const label = screen.getByText('UPLOAD IMAGE') as HTMLLabelElement
    const input = label.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, {
      target: { files: [new File(['svg'], 'logo.svg', { type: 'image/svg+xml' })] },
    })
    expect(await screen.findByText('ONLY PNG, JPEG OR WEBP IMAGES ARE ALLOWED')).toBeTruthy()
    expect(onError).toHaveBeenCalledWith('ONLY PNG, JPEG OR WEBP IMAGES ARE ALLOWED')
  })

  it('clears every block', () => {
    render(<Harness initial={[newPrintBlock('TEXT'), newPrintBlock('QR')]} />)
    fireEvent.click(screen.getByRole('button', { name: 'CLEAR BLOCKS' }))
    expect(currentBlocks()).toEqual([])
  })
})
