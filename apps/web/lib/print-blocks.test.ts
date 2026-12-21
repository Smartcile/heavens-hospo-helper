import { describe, expect, it } from 'vitest'
import {
  MAX_PRINT_BLOCKS,
  buildPrintTokenData,
  duplicatePrintBlock,
  extractPrintTokens,
  movePrintBlock,
  newPrintBlock,
  normaliseImageFileRef,
  normalisePrintBlocks,
  renderPrintTokens,
  resolvePrintBranding,
  validateHttpUrl,
  validateQrValue,
  type PrintBlock,
} from './print-blocks'

describe('print-blocks validation', () => {
  it('accepts an empty / missing stack', () => {
    expect(normalisePrintBlocks(undefined)).toEqual({ ok: true, value: [] })
    expect(normalisePrintBlocks([])).toEqual({ ok: true, value: [] })
  })

  it('normalises every supported block type and preserves ids', () => {
    const result = normalisePrintBlocks([
      { id: 'a', type: 'TEXT', text: 'Hello {{card.number}}', style: 'HEADING' },
      { id: 'b', type: 'FIELD', key: 'card.amount', label: 'VALUE' },
      { id: 'c', type: 'OFFER', title: 'Lunch', body: '2 for 1', validUntil: '31 Dec', terms: 'T&Cs' },
      { id: 'd', type: 'URL', label: 'Site', url: 'https://example.com/menu' },
      { id: 'e', type: 'IMAGE', file: '/api/upload/print-a.png', caption: 'Our room' },
      { id: 'f', type: 'QR', value: 'https://example.com', label: 'Scan' },
    ])
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.map((b) => b.type)).toEqual(['TEXT', 'FIELD', 'OFFER', 'URL', 'IMAGE', 'QR'])
    expect(result.value[0]).toMatchObject({ id: 'a', text: 'Hello {{card.number}}', style: 'HEADING' })
    expect(result.value[1]).toMatchObject({ id: 'b', key: 'card.amount', label: 'VALUE', style: 'BODY' })
    expect(result.value[4]).toMatchObject({ id: 'e', file: 'print-a.png', caption: 'Our room' })
  })

  it('rejects unknown block types with 422-style errors', () => {
    const result = normalisePrintBlocks([{ type: 'VIDEO', url: 'https://example.com' }])
    expect(result).toEqual({ ok: false, error: 'UNKNOWN BLOCK TYPE "VIDEO"' })
  })

  it('rejects unknown tokens and unknown field keys', () => {
    const token = normalisePrintBlocks([{ type: 'TEXT', text: 'Hi {{secret.password}}' }])
    expect(token.ok).toBe(false)
    if (!token.ok) expect(token.error).toContain('UNKNOWN TOKEN')

    const field = normalisePrintBlocks([{ type: 'FIELD', key: 'card.pdfPath' }])
    expect(field.ok).toBe(false)
    if (!field.ok) expect(field.error).toContain('UNKNOWN FIELD KEY')
  })

  it('enforces block count and text caps', () => {
    const tooMany = Array.from({ length: MAX_PRINT_BLOCKS + 1 }, () =>
      newPrintBlock('TEXT'),
    )
    const count = normalisePrintBlocks(tooMany)
    expect(count.ok).toBe(false)
    if (!count.ok) expect(count.error).toContain(`AT MOST ${MAX_PRINT_BLOCKS}`)

    const longText = normalisePrintBlocks([{ type: 'TEXT', text: 'x'.repeat(1001) }])
    expect(longText.ok).toBe(false)
    if (!longText.ok) expect(longText.error).toContain('1000 CHARACTERS')
  })

  it('validates URL blocks as http/https only', () => {
    for (const good of ['http://example.com', 'https://example.com/a?b=1']) {
      expect(validateHttpUrl(good).ok).toBe(true)
      const block = normalisePrintBlocks([{ type: 'URL', url: good, label: 'GO' }])
      expect(block.ok).toBe(true)
    }
    for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'ftp://example.com', 'not a url', 'https://example.com/a b']) {
      expect(validateHttpUrl(bad).ok).toBe(false)
      const block = normalisePrintBlocks([{ type: 'URL', url: bad }])
      expect(block.ok).toBe(false)
    }
  })

  it('accepts only local uploaded raster image refs', () => {
    expect(normaliseImageFileRef('print-abc.png')).toBe('print-abc.png')
    expect(normaliseImageFileRef('/api/upload/print-abc.JPG')).toBe('print-abc.JPG')
    expect(normaliseImageFileRef('https://evil.example/x.png')).toBeNull()
    expect(normaliseImageFileRef('//evil.example/x.png')).toBeNull()
    expect(normaliseImageFileRef('../secret.png')).toBeNull()
    expect(normaliseImageFileRef('folder/x.png')).toBeNull()
    expect(normaliseImageFileRef('logo.svg')).toBeNull()
    expect(normaliseImageFileRef('data:image/png;base64,xx')).toBeNull()
    expect(normalisePrintBlocks([{ type: 'IMAGE', file: 'logo.svg' }]).ok).toBe(false)
  })

  it('validates QR payloads as http/https URLs or plain printable text', () => {
    expect(validateQrValue('https://example.com/menu').ok).toBe(true)
    expect(validateQrValue('TABLE 12').ok).toBe(true)
    expect(validateQrValue('javascript:alert(1)').ok).toBe(false)
    expect(validateQrValue('line\nbreak').ok).toBe(false)
    expect(validateQrValue('').ok).toBe(false)
  })

  it('rejects unknown text styles and blank required offer fields', () => {
    expect(normalisePrintBlocks([{ type: 'TEXT', text: 'Hi', style: 'HUGE' }]).ok).toBe(false)
    expect(normalisePrintBlocks([{ type: 'OFFER', title: '', body: 'x' }]).ok).toBe(false)
  })
})

describe('print-blocks editing helpers', () => {
  const blocks: PrintBlock[] = [
    newPrintBlock('TEXT'),
    newPrintBlock('URL'),
    newPrintBlock('QR'),
  ]

  it('moves blocks up and down without going out of bounds', () => {
    const moved = movePrintBlock(blocks, 2, -1)
    expect(moved.map((b) => b.type)).toEqual(['TEXT', 'QR', 'URL'])
    expect(movePrintBlock(blocks, 0, -1)).toBe(blocks)
    expect(movePrintBlock(blocks, 2, 1)).toBe(blocks)
  })

  it('duplicates with a fresh id and deletes by filtering', () => {
    const dup = duplicatePrintBlock(blocks, 1)
    expect(dup).toHaveLength(4)
    expect(dup[2].type).toBe('URL')
    expect(dup[2].id).not.toBe(blocks[1].id)
  })
})

describe('print token data + branding', () => {
  it('falls back to venue name/address and uses brand overrides when set', () => {
    expect(resolvePrintBranding({ name: 'Harbour Bar', address: '1 Wharf St' })).toEqual({
      name: 'Harbour Bar',
      address: '1 Wharf St',
      phone: '',
      email: '',
      website: '',
      logoFile: null,
    })
    expect(
      resolvePrintBranding({
        name: 'Harbour Bar',
        brandName: 'Harbour',
        brandPhone: '09 111',
        brandEmail: 'hi@harbour.nz',
        brandWebsite: 'harbour.nz',
        brandLogoFile: '/api/upload/logo.png',
      }),
    ).toMatchObject({
      name: 'Harbour',
      phone: '09 111',
      email: 'hi@harbour.nz',
      website: 'harbour.nz',
      logoFile: 'logo.png',
    })
  })

  it('builds token data for venue/brand, card and reserved celebration fields', () => {
    const data = buildPrintTokenData({
      venue: { name: 'Harbour Bar', address: '1 Wharf St', brandPhone: '09 111' },
      card: {
        number: '20260007',
        amount: 150,
        customerName: 'Sam',
        issueDate: '01-12-2026',
        message: 'Enjoy!',
      },
      celebration: {
        occasion: 'BIRTHDAY',
        date: '02-12-2026',
        recipient: 'Alex',
        event: 'Dinner',
      },
    })
    expect(data['brand.name']).toBe('Harbour Bar')
    expect(data['card.number']).toBe('20260007')
    expect(data['card.amount']).toBe('$150.00')
    expect(data['celebration.occasion']).toBe('BIRTHDAY')
    expect(data['celebration.event']).toBe('Dinner')
  })

  it('renders allowlisted tokens and leaves unknown ones untouched', () => {
    const data = buildPrintTokenData({
      venue: { name: 'Harbour Bar' },
      card: { number: '20260007', amount: 50, customerName: 'Sam' },
    })
    expect(renderPrintTokens('Hi {{card.customer}} — use {{ card.number }} with {{brand.name}} {{unknown}}', data)).toBe(
      'Hi Sam — use 20260007 with Harbour Bar {{unknown}}',
    )
    expect(extractPrintTokens('{{card.number}} {{brand.name}} {{card.number}}')).toEqual([
      'card.number',
      'brand.name',
    ])
  })
})
