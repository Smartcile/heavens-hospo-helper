import { describe, expect, it } from 'vitest'
import {
  BUILT_IN_GUIDE_TEMPLATES,
  extractTemplateTokens,
  hasTemplateSteps,
  substituteTemplate,
  templateFields,
  templateTokenValue,
  templateWarnings,
  usesSupplierTokens,
  type GuideTemplateContext,
} from './guide-templates'

const context: GuideTemplateContext = {
  venue: {
    name: 'HARBOUR KITCHEN',
    address: '1 QUAY STREET',
    email: 'hello@harbour.example',
    hours: 'MON–FRI 11:30–14:30, 17:00–21:00',
  },
  suppliers: [
    {
      id: 'sup-1',
      name: 'AKARANA COLLECTION',
      contact: 'SUPPLIER CONTACT',
      email: 'orders@supplier.example',
      phone: '09 555 0100',
      repName: 'REP NAME',
      repRole: 'OPERATIONS',
      repEmail: 'rep@supplier.example',
      repPhone: '021 555 0200',
    },
    {
      id: 'sup-2',
      name: 'SECOND SUPPLIER',
      contact: null,
      email: null,
      phone: null,
      repName: null,
      repRole: null,
      repEmail: null,
      repPhone: null,
    },
  ],
  today: '2026-12-30',
}

const noSuppliers: GuideTemplateContext = { ...context, suppliers: [] }

describe('extractTemplateTokens', () => {
  it('finds auto, manual and unknown tokens once, in order, ignoring malformed braces', () => {
    const tokens = extractTemplateTokens(
      'Hi {{venue.name}}, send {{ item_qty }} to {{venue.name}}. {{venu.name}} {{unclosed {{}}',
    )
    expect(tokens.map((t) => [t.key, t.kind, t.label])).toEqual([
      ['venue.name', 'AUTO', 'VENUE NAME'],
      ['item_qty', 'MANUAL', 'ITEM QTY'],
      ['venu.name', 'UNKNOWN', 'VENU NAME'],
    ])
    expect(tokens[0].group).toBe('venue')
  })

  it('does not parse bracket placeholders as tokens', () => {
    expect(extractTemplateTokens('[INSERT ITEM & QTY] {{item_qty}}').map((t) => t.key)).toEqual(['item_qty'])
  })

  it('warns only about unknown dotted tokens, non-blocking', () => {
    expect(templateWarnings('{{venue.name}} {{item_qty}} {{venu.name}}')).toEqual([
      'UNKNOWN TOKEN {{venu.name}} — IT WILL STAY AS TYPED WHEN COPIED',
    ])
    expect(templateWarnings('{{venue.unknown}}')).toHaveLength(1)
  })
})

describe('substituteTemplate', () => {
  it('substitutes every venue, supplier and date token from the context', () => {
    const text =
      'From {{venue.name}}, {{venue.address}}, {{venue.email}} ({{venue.hours}}) on {{date.today}}. ' +
      'Supplier {{supplier.name}} / {{supplier.contact}} / {{supplier.email}} / {{supplier.phone}} — ' +
      'rep {{supplier.rep_name}} ({{supplier.rep_role}}) {{supplier.rep_email}} {{supplier.rep_phone}}.'

    const result = substituteTemplate(text, context, {}, { supplierId: 'sup-1' })

    expect(result.unresolved).toEqual([])
    expect(result.text).toBe(
      'From HARBOUR KITCHEN, 1 QUAY STREET, hello@harbour.example (MON–FRI 11:30–14:30, 17:00–21:00) on 30-12-2026. ' +
      'Supplier AKARANA COLLECTION / SUPPLIER CONTACT / orders@supplier.example / 09 555 0100 — ' +
      'rep REP NAME (OPERATIONS) rep@supplier.example 021 555 0200.',
    )
  })

  it('auto-resolves the only linked supplier without a selection', () => {
    const oneSupplier: GuideTemplateContext = { ...context, suppliers: [context.suppliers[0]] }
    const result = substituteTemplate('{{supplier.name}}', oneSupplier)
    expect(result.text).toBe('AKARANA COLLECTION')
  })

  it('fills manual placeholders and leaves blank ones literal, never empty', () => {
    const text = 'Collect {{item_qty}} of {{item}}.'
    expect(substituteTemplate(text, context, { item_qty: '3 KEGS', item: 'LAGER' }).text).toBe(
      'Collect 3 KEGS of LAGER.',
    )
    const blank = substituteTemplate(text, context, { item_qty: '  ' })
    expect(blank.text).toBe('Collect {{item_qty}} of {{item}}.')
    expect(blank.unresolved.map((u) => u.key)).toEqual(['item_qty', 'item'])
  })

  it('keeps missing record values and unknown dotted tokens literal and lists them', () => {
    const missing: GuideTemplateContext = {
      venue: { name: '  ', address: null, email: '', hours: null },
      suppliers: [],
      today: null,
    }
    const text = '{{venue.name}} {{venue.email}} {{date.today}} {{supplier.name}} {{venu.name}}'
    const result = substituteTemplate(text, missing)

    expect(result.text).toBe(text)
    expect(result.unresolved.map((u) => u.key)).toEqual([
      'venue.name', 'venue.email', 'date.today', 'supplier.name', 'venu.name',
    ])
    // A manual fill-in for a missing auto token is substituted instead.
    expect(
      substituteTemplate('{{venue.name}} {{supplier.name}}', missing, {
        'venue.name': 'FILLED VENUE',
        'supplier.name': 'FILLED SUPPLIER',
      }).text,
    ).toBe('FILLED VENUE FILLED SUPPLIER')
  })

  it('uses the selected supplier when several are linked', () => {
    const text = '{{supplier.name}} — {{supplier.rep_name}}'
    expect(substituteTemplate(text, context).text).toBe('{{supplier.name}} — {{supplier.rep_name}}')
    expect(substituteTemplate(text, context, {}, { supplierId: 'sup-1' }).text).toBe(
      'AKARANA COLLECTION — REP NAME',
    )
    // The selected supplier has blank fields: left literal, never invented.
    const second = substituteTemplate('{{supplier.name}}/{{supplier.contact}}', context, {}, { supplierId: 'sup-2' })
    expect(second.text).toBe('SECOND SUPPLIER/{{supplier.contact}}')
  })
})

describe('templateFields', () => {
  it('asks only for manual tokens and missing/missing-supplier auto tokens', () => {
    const fields = templateFields(
      '{{venue.name}} {{supplier.name}} {{venue.hours}} {{item_qty}} {{venu.name}} {{item_qty}}',
      { ...context, venue: { ...context.venue, hours: null } },
    )
    expect(fields.map((f) => [f.key, f.kind, f.missingNote, f.supplierDependent])).toEqual([
      ['supplier.name', 'AUTO', 'SELECT A SUPPLIER', true],
      ['venue.hours', 'AUTO', 'NOT SET IN VENUE RECORD', false],
      ['item_qty', 'MANUAL', null, false],
    ])
    // Dedupe: item_qty appears once only.
    expect(fields.filter((f) => f.key === 'item_qty')).toHaveLength(1)
  })

  it('labels missing venue/supplier fields when the records are blank or unlinked', () => {
    const fields = templateFields('{{venue.email}} {{supplier.email}}', {
      venue: { name: null, address: null, email: null, hours: null },
      suppliers: [],
      today: '2026-12-30',
    })
    expect(fields).toMatchObject([
      { key: 'venue.email', missingNote: 'NOT SET IN VENUE RECORD' },
      { key: 'supplier.email', missingNote: 'NO SUPPLIER LINKED TO THIS GUIDE' },
    ])
    expect(templateFields('{{venue.email}}', context)).toEqual([])
  })

  it('uses rep fields from the selected supplier and notes blank ones', () => {
    const fields = templateFields('{{supplier.rep_email}} {{supplier.rep_phone}}', context, 'sup-1')
    expect(fields).toEqual([])
    expect(templateFields('{{supplier.rep_email}}', context, 'sup-2').map((f) => f.missingNote)).toEqual([
      'NOT SET IN SUPPLIER RECORD',
    ])
  })
})

describe('templateTokenValue / helpers', () => {
  it('resolves allowed auto tokens and rejects manual/unknown keys', () => {
    expect(templateTokenValue('date.today', context)).toBe('30-12-2026')
    expect(templateTokenValue('venue.name', context)).toBe('HARBOUR KITCHEN')
    expect(templateTokenValue('item_qty', context)).toBeNull()
    expect(templateTokenValue('venu.name', context)).toBeNull()
  })

  it('detects supplier token usage and template steps', () => {
    expect(usesSupplierTokens('{{venue.name}}')).toBe(false)
    expect(usesSupplierTokens('{{supplier.rep_name}}')).toBe(true)
    expect(hasTemplateSteps([{ isTemplate: false }, { isTemplate: true }])).toBe(true)
    expect(hasTemplateSteps([])).toBe(false)
  })
})

describe('BUILT_IN_GUIDE_TEMPLATES', () => {
  it('lists the link-only built-in templates and marks the collection email planned', () => {
    const byId = new Map(BUILT_IN_GUIDE_TEMPLATES.map((t) => [t.id, t]))
    expect(byId.get('licence-email')?.href).toBe('/admin/team?tab=licences')
    expect(byId.get('duty-manager-notice')?.href).toBe('/admin/team?tab=licences')
    expect(byId.get('review-request')?.href).toBe('/admin/feedback?tab=requests')
    expect(byId.get('collection-request')).toMatchObject({
      href: null,
      disabled: true,
      plannedIssue: '#662',
    })
  })
})
