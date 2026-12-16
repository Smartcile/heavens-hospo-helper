import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib'
import {
  NOTICE_FORM_PAGE_HEIGHT,
  NOTICE_FORM_PAGE_WIDTH,
  NOTICE_TICK_BOXES,
  buildManagementChangeNoticeData,
  layoutNoticeText,
  missingManagementChangeFields,
  noticeDrawOps,
  noticePdfFilename,
  renderManagementChangeNoticePdf,
  sanitiseWinAnsi,
  splitPhoneForForm,
  wrapNoticeText,
  type ManagementChangeFormData,
  type NoticeTextOp,
} from './management-change-pdf'
import type { ManagerChangeKind } from './manager-changes'

const templatePath = fileURLToPath(new URL('../content/forms/notice-management-change.pdf', import.meta.url))

function sampleData(
  kind: ManagerChangeKind,
  overrides: Partial<ManagementChangeFormData['change']> = {},
  venueOverrides: Partial<ManagementChangeFormData['venue']> = {},
): ManagementChangeFormData {
  const tempOrActing = kind === 'TEMPORARY_MANAGER' || kind === 'ACTING_MANAGER'
  return {
    venue: {
      premisesName: 'EXAMPLE EATERY',
      licenseeName: 'EXAMPLE TRUST',
      licenceNumber: '007/ON/0000/2026',
      premisesAddress: '1 Example Street, Auckland',
      contactPhone: '09 555 0100',
      contactFax: null,
      signatoryName: 'JANE LICENSEE',
      signatoryPosition: 'DIRECTOR',
      ...venueOverrides,
    },
    change: {
      kind,
      staffName: 'JANE DOE',
      effectiveFrom: '2026-12-18',
      effectiveTo: tempOrActing ? '2026-12-31' : null,
      replacedName: 'BEN SMITH',
      reason: 'Annual leave',
      certificateNumber: 'DM-2026/00417',
      certificateExpiry: '2027-06-05',
      dateOfBirth: '1990-01-02',
      residentialAddress: '42 Example Road, Auckland',
      ...overrides,
    },
  }
}

describe('council notice template asset', () => {
  it('is sanitised: one A4 page, no form fields, only the mailto link annotation', async () => {
    const bytes = await readFile(templatePath)
    const doc = await PDFDocument.load(bytes)

    expect(doc.getPageCount()).toBe(1)
    const page = doc.getPage(0)
    const { width, height } = page.getSize()
    expect(width).toBeCloseTo(595.32, 1)
    expect(height).toBeCloseTo(842.04, 1)
    expect(doc.getForm().getFields()).toHaveLength(0)

    const annots = page.node.Annots()
    expect(annots?.size()).toBe(1)
    const annot = doc.context.lookup(annots!.get(0))
    expect(annot).toBeInstanceOf(PDFDict)
    expect((annot as PDFDict).get(PDFName.of('Subtype'))?.toString()).toBe('/Link')

    const raw = Buffer.from(bytes).toString('latin1')
    expect(raw).not.toContain('FreeText')
    expect(raw).not.toContain('/Widget')
    expect(raw).not.toContain('/AcroForm')
    expect(raw).not.toContain('/Metadata')
    expect(raw).toContain('mailto')
  })
})

describe('missingManagementChangeFields', () => {
  it('accepts a complete record for every kind (fax optional)', () => {
    for (const kind of Object.keys(NOTICE_TICK_BOXES) as ManagerChangeKind[]) {
      expect(missingManagementChangeFields(sampleData(kind))).toEqual([])
    }
  })

  it('lists the required venue/licence fields and allows a missing fax', () => {
    const data = sampleData('NEW_CERTIFICATE_HOLDER', {}, {
      premisesName: null,
      licenseeName: '  ',
      licenceNumber: null,
      premisesAddress: null,
      contactPhone: null,
      contactFax: null,
      signatoryName: null,
      signatoryPosition: '',
    })
    expect(missingManagementChangeFields(data)).toEqual([
      'PREMISES NAME',
      'LICENSEE',
      'LICENCE NUMBER',
      'PREMISES ADDRESS',
      'CONTACT PHONE',
      'SIGNATORY NAME',
      'SIGNATORY POSITION',
    ])
  })

  it('requires certificate number + expiry for new holder and termination', () => {
    for (const kind of ['NEW_CERTIFICATE_HOLDER', 'TERMINATION'] as const) {
      const data = sampleData(kind, { certificateNumber: null, certificateExpiry: null })
      expect(missingManagementChangeFields(data)).toEqual([
        'CERTIFICATE NUMBER',
        'CERTIFICATE EXPIRY',
      ])
    }
  })

  it('requires DOB, residential address, replacement, reason and certificate number for temporary/acting', () => {
    for (const kind of ['TEMPORARY_MANAGER', 'ACTING_MANAGER'] as const) {
      const data = sampleData(kind, {
        effectiveTo: null,
        dateOfBirth: null,
        residentialAddress: null,
        replacedName: null,
        reason: null,
        certificateNumber: null,
      })
      expect(missingManagementChangeFields(data)).toEqual([
        'EFFECTIVE TO',
        'DATE OF BIRTH',
        'RESIDENTIAL ADDRESS',
        'REPLACING MANAGER',
        'REASON',
        'CERTIFICATE NUMBER',
      ])
      // Certificate expiry is not printed on the s.229 / s.230 sections.
      expect(missingManagementChangeFields(sampleData(kind, { certificateExpiry: null }))).toEqual([])
    }
  })
})

describe('buildManagementChangeNoticeData', () => {
  it('uses the current venue licence header and falls back to the venue for premises only', () => {
    const withLicence = buildManagementChangeNoticeData({
      venue: {
        name: 'VENUE NAME',
        address: 'VENUE ADDRESS',
        alcoholContactPhone: ' 09 555 0100 ',
        alcoholContactFax: '09 555 0101',
        alcoholSignatoryName: ' JANE LICENSEE ',
        alcoholSignatoryPosition: 'DIRECTOR',
      },
      licence: {
        premisesName: 'LICENCE PREMISES',
        licenseeName: 'LICENSEE TRUST',
        licenceNumber: '007/ON/0000/2026',
        premisesAddress: 'LICENCE ADDRESS',
      },
      change: {
        kind: 'NEW_CERTIFICATE_HOLDER',
        staffName: 'JANE DOE',
        effectiveFrom: '2026-12-18',
        replacedStaffName: 'BEN SMITH',
        replacesName: 'ENTERED NAME',
      },
    })
    expect(withLicence.venue).toEqual({
      premisesName: 'LICENCE PREMISES',
      licenseeName: 'LICENSEE TRUST',
      licenceNumber: '007/ON/0000/2026',
      premisesAddress: 'LICENCE ADDRESS',
      contactPhone: '09 555 0100',
      contactFax: '09 555 0101',
      signatoryName: 'JANE LICENSEE',
      signatoryPosition: 'DIRECTOR',
    })
    expect(withLicence.change.replacedName).toBe('ENTERED NAME')

    const noLicence = buildManagementChangeNoticeData({
      venue: { name: 'VENUE NAME', address: 'VENUE ADDRESS' },
      licence: null,
      change: {
        kind: 'TERMINATION',
        staffName: 'JANE DOE',
        effectiveFrom: '2026-12-18',
        replacedStaffName: 'BEN SMITH',
        replacesName: null,
      },
    })
    expect(noLicence.venue.premisesName).toBe('VENUE NAME')
    expect(noLicence.venue.premisesAddress).toBe('VENUE ADDRESS')
    expect(noLicence.venue.licenseeName).toBeNull()
    expect(noLicence.venue.licenceNumber).toBeNull()
    expect(noLicence.change.replacedName).toBe('BEN SMITH')
  })
})

describe('sanitiseWinAnsi + phone splitting', () => {
  it('strips macrons and non-WinAnsi characters, mapping punctuation to ASCII', () => {
    expect(sanitiseWinAnsi('Tāmaki MĀORI — “quoted” 🍷')).toBe('Tamaki MAORI - "quoted" ')
    expect(sanitiseWinAnsi('Café Münster – Rēhua')).toBe('Cafe Munster - Rehua')
    expect(sanitiseWinAnsi('line\nbreak\ttext')).toBe('line break text')
    expect(sanitiseWinAnsi(null)).toBe('')
  })

  it('splits phone/fax into area code + number blanks', () => {
    expect(splitPhoneForForm('09 555 0100')).toEqual({ area: '09', number: '555 0100' })
    expect(splitPhoneForForm('(09) 555-0100')).toEqual({ area: '09', number: '555-0100' })
    expect(splitPhoneForForm('09-555-0100')).toEqual({ area: '09', number: '555-0100' })
    expect(splitPhoneForForm('021 555 0100')).toEqual({ area: '021', number: '555 0100' })
    expect(splitPhoneForForm('5550100')).toEqual({ area: '', number: '5550100' })
    expect(splitPhoneForForm('09')).toEqual({ area: '09', number: '' })
    expect(splitPhoneForForm('')).toEqual({ area: '', number: '' })
  })
})

describe('layoutNoticeText (shrink then wrap)', () => {
  const measure = (text: string, size: number) => text.length * size * 0.5

  it('shrinks the font before wrapping', () => {
    const layout = layoutNoticeText('ABCDEFGHIJKLMNOPQRSTUVWXY', {
      measure,
      maxWidth: 100,
      maxSize: 10,
      minSize: 5,
      maxLines: 1,
    })
    expect(layout.lines).toEqual(['ABCDEFGHIJKLMNOPQRSTUVWXY'])
    expect(layout.fontSize).toBe(8)
  })

  it('wraps at words and caps with an ellipsis when it still does not fit', () => {
    const wrapped = wrapNoticeText('ALPHA BETA GAMMA DELTA', 30, 6, measure)
    expect(wrapped).toEqual(['ALPHA BETA', 'GAMMA', 'DELTA'])

    const capped = layoutNoticeText('ALPHA BETA GAMMA DELTA EPSILON ZETA', {
      measure,
      maxWidth: 30,
      maxSize: 6,
      minSize: 6,
      maxLines: 1,
    })
    expect(capped.lines).toHaveLength(1)
    expect(capped.lines[0].endsWith('...')).toBe(true)
    expect(measure(capped.lines[0], capped.fontSize)).toBeLessThanOrEqual(30)
  })
})

describe('noticeDrawOps', () => {
  const kinds = Object.keys(NOTICE_TICK_BOXES) as ManagerChangeKind[]

  it('draws exactly one tick inside the page for every kind', () => {
    for (const kind of kinds) {
      const ops = noticeDrawOps(sampleData(kind))
      const ticks = ops.filter((op) => op.type === 'tick')
      expect(ticks).toHaveLength(1)
      expect(ticks[0]).toMatchObject({ type: 'tick', kind, box: NOTICE_TICK_BOXES[kind] })
      const box = ticks[0].type === 'tick' ? ticks[0].box : null
      expect(box).not.toBeNull()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.y).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(NOTICE_FORM_PAGE_WIDTH)
      expect(box!.y + box!.height).toBeLessThanOrEqual(NOTICE_FORM_PAGE_HEIGHT)
    }
  })

  it('keeps every text and tick coordinate inside the template page', () => {
    for (const kind of kinds) {
      const ops = noticeDrawOps(
        sampleData(kind, {
          staffName: 'A VERY LONG MANAGER NAME WITH MANY WORDS TO WRAP',
          residentialAddress: 'UNIT 12, 345 A LONG RESIDENTIAL ROAD, SUBURB, AUCKLAND 1010',
        }, {
          premisesAddress: '123 A VERY LONG PREMISES ADDRESS LINE, SUBURB, AUCKLAND 1010',
        }),
      )
      for (const op of ops) {
        if (op.type === 'text') {
          expect(op.x, `${kind} ${op.id} x`).toBeGreaterThanOrEqual(0)
          expect(op.y, `${kind} ${op.id} y`).toBeGreaterThanOrEqual(0)
          expect(op.y, `${kind} ${op.id} top`).toBeLessThanOrEqual(NOTICE_FORM_PAGE_HEIGHT)
          expect(op.x + op.maxWidth, `${kind} ${op.id} right`).toBeLessThanOrEqual(
            NOTICE_FORM_PAGE_WIDTH,
          )
        } else {
          expect(op.box.x).toBeGreaterThanOrEqual(0)
          expect(op.box.y).toBeGreaterThanOrEqual(0)
          expect(op.box.x + op.box.width).toBeLessThanOrEqual(NOTICE_FORM_PAGE_WIDTH)
          expect(op.box.y + op.box.height).toBeLessThanOrEqual(NOTICE_FORM_PAGE_HEIGHT)
        }
      }
    }
  })

  it('maps the header fields and splits phone/fax at the printed blanks', () => {
    const ops = noticeDrawOps(
      sampleData('NEW_CERTIFICATE_HOLDER', {}, {
        contactPhone: '09 555 0100',
        contactFax: '(09) 555 0101',
      }),
    )
    const byId = new Map(ops.filter((op): op is NoticeTextOp => op.type === 'text').map((op) => [op.id, op]))
    expect(byId.get('header.premisesName')).toMatchObject({
      text: 'EXAMPLE EATERY',
      x: 171.3,
      y: 748.3,
    })
    expect(byId.get('header.licenseeName')).toMatchObject({
      text: 'EXAMPLE TRUST',
      x: 83.4,
      y: 724.9,
    })
    expect(byId.get('header.licenceNumber')).toMatchObject({
      text: '007/ON/0000/2026',
      x: 393.8,
      y: 724.9,
    })
    expect(byId.get('header.premisesAddress')).toMatchObject({
      text: '1 Example Street, Auckland',
      x: 187.8,
      y: 701.5,
    })
    expect(byId.get('header.phone.area')).toMatchObject({ text: '09', x: 122, y: 678 })
    expect(byId.get('header.phone.number')).toMatchObject({ text: '555 0100', x: 158, y: 678 })
    expect(byId.get('header.fax.area')).toMatchObject({ text: '09', y: 678 })
    expect(byId.get('header.fax.number')).toMatchObject({ text: '555 0101', y: 678 })

    const noFax = noticeDrawOps(sampleData('NEW_CERTIFICATE_HOLDER'))
    expect(noFax.some((op) => op.type === 'text' && op.id.startsWith('header.fax'))).toBe(false)
  })

  it('maps the NEW CERTIFICATE HOLDER section and never prints DOB/residential there', () => {
    const ops = noticeDrawOps(sampleData('NEW_CERTIFICATE_HOLDER'))
    const byId = new Map(ops.filter((op): op is NoticeTextOp => op.type === 'text').map((op) => [op.id, op]))
    expect(byId.get('change.staffName')).toMatchObject({ text: 'JANE DOE', y: 602.3 })
    expect(byId.get('change.effectiveFrom.day')?.text).toBe('18')
    expect(byId.get('change.effectiveFrom.month')?.text).toBe('12')
    expect(byId.get('change.effectiveFrom.year')?.text).toBe('26')
    expect(byId.get('change.certificateNumber')?.text).toBe('DM-2026/00417')
    expect(byId.get('change.certificateExpiry')?.text).toBe('05/06/2027')
    expect(byId.has('change.dateOfBirth')).toBe(false)
    expect(byId.has('change.residentialAddress')).toBe(false)
    expect(byId.has('change.reason')).toBe(false)
    expect(byId.has('change.effectiveTo.day')).toBe(false)
  })

  it('maps the TEMPORARY and ACTING sections with DOB, residential address, replacement and reason', () => {
    for (const [kind, baseY] of [
      ['TEMPORARY_MANAGER', 500.8],
      ['ACTING_MANAGER', 345.1],
    ] as const) {
      const ops = noticeDrawOps(sampleData(kind))
      const byId = new Map(ops.filter((op): op is NoticeTextOp => op.type === 'text').map((op) => [op.id, op]))
      expect(byId.get('change.effectiveFrom.day')?.text).toBe('18')
      expect(byId.get('change.effectiveFrom.month')?.text).toBe('12')
      expect(byId.get('change.effectiveFrom.year')?.text).toBe('26')
      expect(byId.get('change.effectiveTo.day')?.text).toBe('31')
      expect(byId.get('change.effectiveTo.month')?.text).toBe('12')
      expect(byId.get('change.effectiveTo.year')?.text).toBe('26')
      expect(byId.get('change.staffName')).toMatchObject({ text: 'JANE DOE', y: baseY })
      expect(byId.get('change.dateOfBirth')?.text).toBe('02/01/1990')
      expect(byId.get('change.residentialAddress')?.text).toBe('42 Example Road, Auckland')
      expect(byId.get('change.replacingName')?.text).toBe('BEN SMITH')
      expect(byId.get('change.certificateNumber')?.text).toBe('DM-2026/00417')
      expect(byId.get('change.reason')?.text).toBe('Annual leave')
      expect(byId.has('change.certificateExpiry')).toBe(false)
    }
  })

  it('maps the TERMINATION section and never prints DOB/residential there', () => {
    const ops = noticeDrawOps(sampleData('TERMINATION'))
    const byId = new Map(ops.filter((op): op is NoticeTextOp => op.type === 'text').map((op) => [op.id, op]))
    expect(byId.get('change.staffName')).toMatchObject({ text: 'JANE DOE', y: 217 })
    expect(byId.get('change.effectiveFrom.day')?.text).toBe('18')
    expect(byId.get('change.certificateNumber')?.text).toBe('DM-2026/00417')
    expect(byId.get('change.certificateExpiry')?.text).toBe('05/06/2027')
    expect(byId.has('change.dateOfBirth')).toBe(false)
    expect(byId.has('change.residentialAddress')).toBe(false)
  })

  it('prefills footer Name/Position and leaves Signature and Date blank', () => {
    const ops = noticeDrawOps(sampleData('NEW_CERTIFICATE_HOLDER'))
    const textOps = ops.filter((op): op is NoticeTextOp => op.type === 'text')
    const byId = new Map(textOps.map((op) => [op.id, op]))
    expect(byId.get('footer.signatoryName')).toMatchObject({ text: 'JANE LICENSEE', y: 19.7 })
    expect(byId.get('footer.signatoryPosition')).toMatchObject({ text: 'DIRECTOR', y: 19.7 })
    expect(textOps.some((op) => /signature|footer\.date/i.test(op.id))).toBe(false)
    // Nothing is drawn on the signature/date baseline (y=43).
    expect(textOps.some((op) => Math.abs(op.y - 43) < 0.1)).toBe(false)
  })
})

describe('renderManagementChangeNoticePdf', () => {
  it('renders a valid single-page PDF for every kind and long wrapped text', async () => {
    const template = new Uint8Array(await readFile(templatePath))
    for (const kind of Object.keys(NOTICE_TICK_BOXES) as ManagerChangeKind[]) {
      const data = sampleData(kind, {
        staffName: 'A VERY LONG MANAGER NAME WITH MANY WORDS TO WRAP ACROSS THE BLANK',
      }, {
        premisesAddress: '123 A VERY LONG PREMISES ADDRESS LINE, SUBURB, AUCKLAND 1010',
      })
      const rendered = await renderManagementChangeNoticePdf(template, data)
      expect(Buffer.from(rendered).subarray(0, 5).toString('latin1')).toBe('%PDF-')
      const doc = await PDFDocument.load(rendered)
      expect(doc.getPageCount()).toBe(1)
      const { width, height } = doc.getPage(0).getSize()
      expect(width).toBeCloseTo(595.32, 1)
      expect(height).toBeCloseTo(842.04, 1)
      expect(doc.getForm().getFields()).toHaveLength(0)
      expect(doc.getPage(0).node.Annots()?.size()).toBe(1)
    }
  })

  it('rejects a template that is not a single page', async () => {
    const template = new Uint8Array(await readFile(templatePath))
    const doc = await PDFDocument.load(template)
    doc.addPage()
    const twoPages = await doc.save()
    await expect(
      renderManagementChangeNoticePdf(twoPages, sampleData('NEW_CERTIFICATE_HOLDER')),
    ).rejects.toThrow('SINGLE PAGE')
  })
})

describe('noticePdfFilename', () => {
  it('builds a safe filename from the staff name and effective date only', () => {
    expect(
      noticePdfFilename({ staffName: 'Jane Doe', effectiveFrom: '2026-12-18' }),
    ).toBe('notice-of-management-change-jane-doe-2026-12-18.pdf')
    expect(noticePdfFilename({ staffName: 'Tāmaki / O\'Brien', effectiveFrom: 'bad' })).toBe(
      'notice-of-management-change-tamaki-o-brien.pdf',
    )
    expect(noticePdfFilename({ staffName: null, effectiveFrom: '2026-12-18' })).toBe(
      'notice-of-management-change-manager-2026-12-18.pdf',
    )
  })
})
