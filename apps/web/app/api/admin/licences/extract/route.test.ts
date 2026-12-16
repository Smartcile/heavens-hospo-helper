import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  extractPdfText,
  writeFile,
  mkdir,
  unlink,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  extractPdfText: vi.fn(),
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  unlink: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
vi.mock('@/lib/pdf-text.server', () => ({ extractPdfText }))
vi.mock('node:fs/promises', () => ({ writeFile, mkdir, unlink }))

import { POST } from './route'
import { LICENCE_PDF_MAX_BYTES } from '@/lib/licences'
import { DUTY_MANAGER_CERTIFICATE_TEXT } from '@/lib/__fixtures__/licence-text'

function reqWith(form: FormData, qs = 'venueId=v1'): NextRequest {
  return {
    formData: async () => form,
    nextUrl: { searchParams: new URLSearchParams(qs) },
  } as unknown as NextRequest
}

function formWith(file: File): FormData {
  const form = new FormData()
  form.append('file', file)
  return form
}

function pdfFile(content = '%PDF-1.4'): File {
  return new File([content], 'cert.pdf', { type: 'application/pdf' })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  extractPdfText.mockResolvedValue({ text: DUTY_MANAGER_CERTIFICATE_TEXT, pages: 1 })
})

describe('POST /api/admin/licences/extract', () => {
  it('requires a session, the edit grant and a scoped venue', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(reqWith(formWith(pdfFile())))).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(reqWith(formWith(pdfFile())))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'team.licences.edit')

    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await POST(reqWith(formWith(pdfFile()), 'venueId=v2'))).status).toBe(403)
    expect(extractPdfText).not.toHaveBeenCalled()
  })

  it('rejects a missing file, a non-PDF and an empty PDF', async () => {
    expect((await POST(reqWith(new FormData()))).status).toBe(400)
    const png = new File(['x'], 'cert.png', { type: 'image/png' })
    const wrongType = await POST(reqWith(formWith(png)))
    expect(wrongType.status).toBe(400)
    expect((await wrongType.json()).error).toContain('PDF')

    const empty = new File([], 'cert.pdf', { type: 'application/pdf' })
    expect((await POST(reqWith(formWith(empty)))).status).toBe(400)
    expect(extractPdfText).not.toHaveBeenCalled()
  })

  it('refuses an oversized PDF before buffering the body', async () => {
    const file = pdfFile()
    Object.defineProperty(file, 'size', { value: LICENCE_PDF_MAX_BYTES + 1 })
    const readBody = vi.fn(async () => new ArrayBuffer(0))
    Object.defineProperty(file, 'arrayBuffer', { value: readBody })

    const res = await POST(reqWith(formWith(file)))

    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('TOO LARGE')
    expect(readBody).not.toHaveBeenCalled()
    expect(extractPdfText).not.toHaveBeenCalled()
  })

  it('extracts text and returns the parsed licence details', async () => {
    const res = await POST(reqWith(formWith(pdfFile('DM CERTIFICATE BODY'))))

    expect(res.status).toBe(200)
    expect(extractPdfText).toHaveBeenCalledTimes(1)
    expect(extractPdfText.mock.calls[0][0]).toBeInstanceOf(Buffer)
    const body = await res.json()
    expect(body.extraction).toMatchObject({
      layout: 'DUTY_MANAGER',
      licenceNumber: 'DM-2026/00417',
      issuedOn: '2026-06-05',
      expiresOn: '2027-06-05',
      holderName: 'JANE Q EXAMPLE',
      licenceTypeName: 'DUTY MANAGER CERTIFICATE',
    })
  })

  it('fails soft with 422 when the PDF cannot be read or has no text', async () => {
    extractPdfText.mockRejectedValueOnce(new Error('corrupt or encrypted PDF'))
    const unreadable = await POST(reqWith(formWith(pdfFile())))
    expect(unreadable.status).toBe(422)
    expect((await unreadable.json()).error).toContain('COULD NOT READ THE PDF')

    extractPdfText.mockResolvedValueOnce({ text: '  \n ', pages: 1 })
    const blank = await POST(reqWith(formWith(pdfFile())))
    expect(blank.status).toBe(422)
    expect((await blank.json()).error).toContain('NO TEXT WAS FOUND')
  })

  it('writes nothing to disk or the database', async () => {
    const res = await POST(reqWith(formWith(pdfFile())))
    expect(res.status).toBe(200)
    expect(writeFile).not.toHaveBeenCalled()
    expect(mkdir).not.toHaveBeenCalled()
    expect(unlink).not.toHaveBeenCalled()
  })
})
