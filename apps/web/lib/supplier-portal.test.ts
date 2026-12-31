import { describe, expect, it } from 'vitest'
import {
  buildSupplierPortalView,
  supplierPortalPath,
  supplierPortalState,
  withoutSupplierPortalSecret,
  type SupplierPortalSource,
} from './supplier-portal'

const TODAY = '2026-12-01'
const GUIDE_TOKEN = 'a'.repeat(48)

function d(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

function makeSource() {
  const supplier = {
    name: 'BIDFOOD',
    contact: 'JO',
    email: 'orders@bidfood.co.nz',
    phone: '0800 123',
    repName: 'JANE DOE',
    repRole: 'ACCOUNT MANAGER',
    repEmail: 'jane@bidfood.co.nz',
    repPhone: '021 555',
    deliveryDays: [4, 1, 1, 9],
    orderingDays: [3],
    minimumDeliverySpend: 150,
    minimumOrderQty: 2.5,
    freightCharge: 20,
    freightFreeThreshold: 250,
    leadTimeDays: 2,
    deliveryWindowFrom: '06:00',
    deliveryWindowTo: '12:00',
    deliveryMethod: 'COURIER',
    orderCutoffDay: 2,
    orderCutoffTime: '15:00',
    orderingMethods: ['PORTAL', 'EMAIL', 'DRONE'],
    orderingUrl: 'https://portal.example.com/order',
    orderingNotes: 'CALL BEFORE 8AM',
    // Decoys — none of these may reach the public payload.
    id: 'supplier-secret-id',
    venueId: 'v1',
    notes: 'INTERNAL SUPPLIER NOTE',
    portalShareTokenHash: 'HASH-SECRET-123',
    isActive: true,
    deletedAt: null,
    orderingAccounts: [{ id: 'acct1', passwordEncrypted: 'v1:secret-password' }],
    certificates: [{ id: 'cert1', title: 'CERT SECRET' }],
    credentialReveals: [{ id: 'rev1' }],
    supplierGroups: [{ supplierGroup: { name: 'SECRET GROUP' } }],
    dropOffGuide: {
      id: 'guide-secret-id',
      title: 'BOAT SHED DELIVERY',
      status: 'PUBLISHED',
      guideType: 'SUPPLIER_INFO',
      shareEnabled: true,
      shareToken: GUIDE_TOKEN,
      deletedAt: null,
    },
  }

  const exceptions = [
    {
      id: 'ex-secret',
      venueId: 'v1',
      supplierId: 's1',
      date: d('2026-12-25'),
      kind: 'NO_DELIVERY',
      timeFrom: null,
      timeTo: null,
      replacementDate: d('2026-12-24'),
      note: 'CHRISTMAS INTERNAL NOTE',
      source: 'PUBLIC_HOLIDAY',
      deletedAt: null,
    },
    {
      id: 'ex-2',
      date: d('2026-12-10'),
      kind: 'CHANGED_TIME',
      timeFrom: '14:00',
      timeTo: '15:00',
      replacementDate: null,
      note: 'AFTER LUNCH NOTE',
      source: 'ICS',
      deletedAt: null,
    },
    {
      id: 'ex-past',
      date: d('2026-11-01'),
      kind: 'NO_DELIVERY',
      timeFrom: null,
      timeTo: null,
      replacementDate: null,
      note: 'PAST EXCEPTION',
      source: 'MANUAL',
      deletedAt: null,
    },
    {
      id: 'ex-deleted',
      date: d('2026-12-12'),
      kind: 'SPECIAL_DELIVERY',
      timeFrom: null,
      timeTo: null,
      replacementDate: null,
      note: 'DELETED EXCEPTION',
      source: 'MANUAL',
      deletedAt: d('2026-12-02'),
    },
    {
      id: 'ex-moved-future',
      date: d('2026-11-20'),
      kind: 'NO_DELIVERY',
      timeFrom: null,
      timeTo: null,
      replacementDate: d('2026-12-22'),
      note: 'PAST DATE MOVED FORWARD',
      source: 'MANUAL',
      deletedAt: null,
    },
  ]

  const orders = [
    {
      id: 'po-secret',
      venueId: 'v1',
      supplierId: 's1',
      number: 'PO-100',
      status: 'SENT',
      orderedAt: d('2026-11-20'),
      expectedAt: d('2026-12-04'),
      createdAt: new Date('2026-11-19T10:00:00.000Z'),
      subtotal: 100,
      gst: 15,
      total: 115,
      notes: 'PO INTERNAL NOTE',
      deletedAt: null,
      lines: [
        {
          id: 'line-secret',
          inventoryItemId: 'item-secret',
          description: 'FLOUR',
          qty: 10,
          unitPrice: 5,
          lineTotal: 50,
          receivedQty: 4,
          uom: { name: 'KG' },
          deletedAt: null,
        },
        {
          id: 'line-deleted',
          description: 'DELETED LINE',
          qty: 1,
          unitPrice: 1,
          lineTotal: 1,
          receivedQty: 0,
          uom: { name: 'EA' },
          deletedAt: d('2026-11-21'),
        },
      ],
    },
    {
      number: 'PO-200',
      status: 'PARTIALLY_RECEIVED',
      orderedAt: d('2026-11-22'),
      expectedAt: null,
      createdAt: new Date('2026-11-21T10:00:00.000Z'),
      subtotal: 20,
      gst: 3,
      total: 23,
      lines: [],
    },
    {
      number: 'PO-300',
      status: 'RECEIVED',
      orderedAt: d('2026-11-10'),
      expectedAt: d('2026-11-15'),
      createdAt: new Date('2026-11-09T10:00:00.000Z'),
      subtotal: 10,
      gst: 1.5,
      total: 11.5,
      lines: [],
    },
    {
      number: 'PO-DRAFT',
      status: 'DRAFT',
      createdAt: new Date('2026-11-18T10:00:00.000Z'),
      subtotal: 0,
      gst: 0,
      total: 0,
      lines: [],
    },
    {
      number: 'PO-CANCELLED',
      status: 'CANCELLED',
      createdAt: new Date('2026-11-18T10:00:00.000Z'),
      subtotal: 0,
      gst: 0,
      total: 0,
      lines: [],
    },
    {
      number: 'PO-DELETED',
      status: 'SENT',
      createdAt: new Date('2026-11-18T10:00:00.000Z'),
      subtotal: 0,
      gst: 0,
      total: 0,
      lines: [],
      deletedAt: d('2026-11-19'),
    },
  ]

  const deliveries = [
    {
      id: 'delivery-secret',
      venueId: 'v1',
      supplierId: 's1',
      supplierName: 'OTHER SUPPLIER SNAPSHOT',
      deliveredAt: new Date('2026-11-28T10:00:00.000Z'),
      invoiceRef: 'INV-1',
      receivedById: 'staff-secret',
      vehicleTemp: 3.2,
      vehicleVerdict: 'PASS',
      photoUrls: ['delivery-captures/secret.jpg'],
      notes: 'DELIVERY INTERNAL NOTE',
      deletedAt: null,
      purchaseOrder: { number: 'PO-100', supplierId: 's1', deletedAt: null },
      items: [
        {
          id: 'di-secret',
          itemName: 'FLOUR',
          qty: 10,
          unit: 'KG',
          temp: 4,
          verdict: 'PASS',
          disposition: 'ACCEPTED',
          note: 'ITEM NOTE',
          deletedAt: null,
        },
        {
          itemName: 'DELETED ITEM',
          qty: 1,
          unit: 'EA',
          deletedAt: d('2026-11-29'),
        },
      ],
    },
    {
      deliveredAt: new Date('2026-11-29T10:00:00.000Z'),
      invoiceRef: 'INV-2',
      deletedAt: null,
      purchaseOrder: { number: 'PO-OTHER', supplierId: 'other-supplier', deletedAt: null },
      items: [],
    },
    {
      deliveredAt: new Date('2026-11-10T10:00:00.000Z'),
      invoiceRef: 'INV-DELETED',
      deletedAt: d('2026-11-11'),
      purchaseOrder: null,
      items: [],
    },
  ]

  const source: SupplierPortalSource = {
    today: TODAY,
    supplierId: 's1',
    venueName: 'AKARANA WATERFRONT',
    supplier,
    exceptions,
    orders,
    deliveries,
  }
  return source
}

describe('buildSupplierPortalView whitelist', () => {
  it('emits only the whitelisted supplier portal shape and drops every decoy', () => {
    const view = buildSupplierPortalView(makeSource())

    expect(Object.keys(view).sort()).toEqual([
      'deliveries',
      'exceptions',
      'guide',
      'orders',
      'supplier',
      'terms',
      'venueName',
    ])
    expect(view.venueName).toBe('AKARANA WATERFRONT')
    expect(view.supplier).toEqual({
      name: 'BIDFOOD',
      contact: 'JO',
      email: 'orders@bidfood.co.nz',
      phone: '0800 123',
      repName: 'JANE DOE',
      repRole: 'ACCOUNT MANAGER',
      repEmail: 'jane@bidfood.co.nz',
      repPhone: '021 555',
    })
    expect(view.terms).toEqual({
      deliveryDays: [1, 4],
      orderingDays: [3],
      minimumDeliverySpend: 150,
      minimumOrderQty: 2.5,
      freightCharge: 20,
      freightFreeThreshold: 250,
      leadTimeDays: 2,
      deliveryWindowFrom: '06:00',
      deliveryWindowTo: '12:00',
      deliveryMethod: 'COURIER',
      orderCutoffDay: 2,
      orderCutoffTime: '15:00',
      orderingMethods: ['EMAIL', 'PORTAL'],
      orderingUrl: 'https://portal.example.com/order',
      orderingNotes: 'CALL BEFORE 8AM',
    })
    expect(view.guide).toEqual({
      title: 'BOAT SHED DELIVERY',
      url: `/g/${GUIDE_TOKEN}`,
      pdfUrl: `/api/public/guides/${GUIDE_TOKEN}/pdf`,
    })

    // Exceptions: future live rows only (sorted by date), with no internal note/source.
    expect(view.exceptions).toEqual([
      {
        date: '2026-11-20',
        kind: 'NO_DELIVERY',
        timeFrom: null,
        timeTo: null,
        replacementDate: '2026-12-22',
      },
      {
        date: '2026-12-10',
        kind: 'CHANGED_TIME',
        timeFrom: '14:00',
        timeTo: '15:00',
        replacementDate: null,
      },
      {
        date: '2026-12-25',
        kind: 'NO_DELIVERY',
        timeFrom: null,
        timeTo: null,
        replacementDate: '2026-12-24',
      },
    ])
    for (const exception of view.exceptions) {
      expect(Object.keys(exception).sort()).toEqual([
        'date',
        'kind',
        'replacementDate',
        'timeFrom',
        'timeTo',
      ])
    }

    // Orders: only SENT / PARTIALLY_RECEIVED / RECEIVED, live, no notes.
    expect(view.orders.map((order) => order.number)).toEqual(['PO-100', 'PO-200', 'PO-300'])
    expect(view.orders[0]).toEqual({
      number: 'PO-100',
      status: 'SENT',
      orderedAt: '2026-11-20',
      expectedAt: '2026-12-04',
      createdAt: '2026-11-19',
      subtotal: 100,
      gst: 15,
      total: 115,
      lines: [
        {
          description: 'FLOUR',
          qty: 10,
          unit: 'KG',
          unitPrice: 5,
          lineTotal: 50,
          receivedQty: 4,
        },
      ],
    })
    expect(Object.keys(view.orders[0]).sort()).toEqual([
      'createdAt',
      'expectedAt',
      'gst',
      'lines',
      'number',
      'orderedAt',
      'status',
      'subtotal',
      'total',
    ])
    expect(Object.keys(view.orders[0].lines[0]).sort()).toEqual([
      'description',
      'lineTotal',
      'qty',
      'receivedQty',
      'unit',
      'unitPrice',
    ])

    // Deliveries: received history only, no H&S data/photos/staff/snapshots.
    expect(view.deliveries).toEqual([
      {
        deliveredAt: '2026-11-28',
        poNumber: 'PO-100',
        invoiceRef: 'INV-1',
        items: [{ name: 'FLOUR', qty: 10, unit: 'KG' }],
      },
      {
        deliveredAt: '2026-11-29',
        poNumber: null,
        invoiceRef: 'INV-2',
        items: [],
      },
    ])
    for (const delivery of view.deliveries) {
      expect(Object.keys(delivery).sort()).toEqual([
        'deliveredAt',
        'invoiceRef',
        'items',
        'poNumber',
      ])
      for (const item of delivery.items) {
        expect(Object.keys(item).sort()).toEqual(['name', 'qty', 'unit'])
      }
    }

    const raw = JSON.stringify(view)
    for (const secret of [
      'INTERNAL SUPPLIER NOTE',
      'HASH-SECRET-123',
      'v1:secret-password',
      'CERT SECRET',
      'SECRET GROUP',
      'CHRISTMAS INTERNAL NOTE',
      'AFTER LUNCH NOTE',
      'PAST EXCEPTION',
      'DELETED EXCEPTION',
      'PUBLIC_HOLIDAY',
      'PO INTERNAL NOTE',
      'po-secret',
      'line-secret',
      'item-secret',
      'DELETED LINE',
      'OTHER SUPPLIER SNAPSHOT',
      'DELIVERY INTERNAL NOTE',
      'staff-secret',
      'delivery-captures',
      'vehicleTemp',
      'vehicleVerdict',
      'photoUrls',
      'DELETED ITEM',
      'INV-DELETED',
      'supplier-secret-id',
      'guide-secret-id',
      'PO-DRAFT',
      'PO-CANCELLED',
      'PO-DELETED',
      'PO-OTHER',
      'orderingAccounts',
      'passwordEncrypted',
      'certificates',
      'credentialReveals',
      'supplierGroups',
      'portalShareTokenHash',
    ]) {
      expect(raw).not.toContain(secret)
    }
    expect(raw).not.toMatch(/"notes":|"note":|"source":|"temp":|"verdict":|"photoUrls":/)
  })

  it('emits the guide only when the drop-off guide is live, PUBLISHED, SUPPLIER_INFO and shared', () => {
    const base = makeSource().supplier.dropOffGuide!
    const cases: { label: string; patch: Record<string, unknown> }[] = [
      { label: 'draft', patch: { status: 'DRAFT' } },
      { label: 'deleted', patch: { deletedAt: d('2026-11-01') } },
      { label: 'wrong type', patch: { guideType: 'HOW_TO' } },
      { label: 'share disabled', patch: { shareEnabled: false } },
      { label: 'short token', patch: { shareToken: 'short' } },
      { label: 'missing token', patch: { shareToken: null } },
    ]
    for (const { label, patch } of cases) {
      const source = makeSource()
      source.supplier.dropOffGuide = { ...base, ...patch } as typeof base
      expect(buildSupplierPortalView(source).guide, label).toBeNull()
    }

    const unlinked = makeSource()
    unlinked.supplier.dropOffGuide = null
    expect(buildSupplierPortalView(unlinked).guide).toBeNull()
  })

  it('returns safe empty states for a bare supplier', () => {
    const view = buildSupplierPortalView({
      today: TODAY,
      supplierId: 's1',
      venueName: 'THE VENUE',
      supplier: { name: 'PLAIN SUPPLIER' },
    })

    expect(view).toEqual({
      venueName: 'THE VENUE',
      supplier: {
        name: 'PLAIN SUPPLIER',
        contact: null,
        email: null,
        phone: null,
        repName: null,
        repRole: null,
        repEmail: null,
        repPhone: null,
      },
      terms: {
        deliveryDays: [],
        orderingDays: [],
        minimumDeliverySpend: null,
        minimumOrderQty: null,
        freightCharge: null,
        freightFreeThreshold: null,
        leadTimeDays: null,
        deliveryWindowFrom: null,
        deliveryWindowTo: null,
        deliveryMethod: null,
        orderCutoffDay: null,
        orderCutoffTime: null,
        orderingMethods: [],
        orderingUrl: null,
        orderingNotes: null,
      },
      exceptions: [],
      orders: [],
      deliveries: [],
      guide: null,
    })
  })
})

describe('supplier portal admin helpers', () => {
  it('builds the /s/<token> path', () => {
    expect(supplierPortalPath('abc123')).toBe('/s/abc123')
  })

  it('strips the hash and raw share state from supplier payloads, adding only derived flags', () => {
    const payload = withoutSupplierPortalSecret({
      id: 's1',
      name: 'BIDFOOD',
      notes: 'INTERNAL',
      portalShareTokenHash: 'HASH-SECRET',
      portalShareEnabled: true,
      portalShareCreatedAt: new Date('2026-12-01T10:00:00.000Z'),
    })

    expect(payload).toEqual({
      id: 's1',
      name: 'BIDFOOD',
      notes: 'INTERNAL',
      portalEnabled: true,
      portalSharedAt: '2026-12-01T10:00:00.000Z',
    })
    expect(JSON.stringify(payload)).not.toContain('HASH-SECRET')
    expect(payload).not.toHaveProperty('portalShareTokenHash')
    expect(payload).not.toHaveProperty('portalShareEnabled')
    expect(payload).not.toHaveProperty('portalShareCreatedAt')
  })

  it('derives OFF/null state when the portal is not enabled', () => {
    expect(
      supplierPortalState({ portalShareEnabled: false, portalShareCreatedAt: null }),
    ).toEqual({ portalEnabled: false, portalSharedAt: null })
    expect(supplierPortalState({})).toEqual({ portalEnabled: false, portalSharedAt: null })
  })
})
