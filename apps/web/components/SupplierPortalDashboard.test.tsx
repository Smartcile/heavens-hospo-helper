import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SupplierPortalDashboard } from './SupplierPortalDashboard'
import type { SupplierPortalView } from '@/lib/supplier-portal'

const GUIDE_TOKEN = 'b'.repeat(48)

function fullView(): SupplierPortalView {
  return {
    venueName: 'AKARANA WATERFRONT',
    supplier: {
      name: 'BIDFOOD',
      contact: 'JO',
      email: 'orders@bidfood.co.nz',
      phone: '0800 123',
      repName: 'JANE DOE',
      repRole: 'ACCOUNT MANAGER',
      repEmail: 'jane@bidfood.co.nz',
      repPhone: '021 555',
    },
    terms: {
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
    },
    exceptions: [
      {
        date: '2026-12-25',
        kind: 'NO_DELIVERY',
        timeFrom: null,
        timeTo: null,
        replacementDate: '2026-12-24',
      },
      {
        date: '2026-12-10',
        kind: 'CHANGED_TIME',
        timeFrom: '14:00',
        timeTo: '15:00',
        replacementDate: null,
      },
    ],
    orders: [
      {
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
      },
      {
        number: 'PO-200',
        status: 'PARTIALLY_RECEIVED',
        orderedAt: '2026-11-22',
        expectedAt: null,
        createdAt: '2026-11-21',
        subtotal: 20,
        gst: 3,
        total: 23,
        lines: [],
      },
    ],
    deliveries: [
      {
        deliveredAt: '2026-11-28',
        poNumber: 'PO-100',
        invoiceRef: 'INV-1',
        items: [{ name: 'FLOUR', qty: 10, unit: 'KG' }],
      },
    ],
    guide: {
      title: 'BOAT SHED DELIVERY',
      url: `/g/${GUIDE_TOKEN}`,
      pdfUrl: `/api/public/guides/${GUIDE_TOKEN}/pdf`,
    },
  }
}

describe('SupplierPortalDashboard', () => {
  it('renders the supplier header, terms, schedule, exceptions, orders, deliveries and guide', () => {
    render(<SupplierPortalDashboard view={fullView()} />)

    expect(screen.getByText('AKARANA WATERFRONT · SUPPLIER PORTAL')).toBeTruthy()
    expect(screen.getByText('BIDFOOD')).toBeTruthy()
    expect(screen.getByText('JO')).toBeTruthy()
    expect(screen.getByText('orders@bidfood.co.nz')).toBeTruthy()
    expect(screen.getByText('0800 123')).toBeTruthy()
    expect(screen.getByText('YOUR REPRESENTATIVE')).toBeTruthy()
    expect(screen.getByText('JANE DOE')).toBeTruthy()
    expect(screen.getByText('ACCOUNT MANAGER')).toBeTruthy()
    expect(screen.getByText('jane@bidfood.co.nz')).toBeTruthy()
    expect(screen.getByText('021 555')).toBeTruthy()

    expect(screen.getByText('WEEKLY SCHEDULE')).toBeTruthy()
    expect(screen.getAllByText('DELIVERS')).toHaveLength(2)
    expect(screen.getAllByText('ORDERS')).toHaveLength(2)

    expect(screen.getByText('DELIVERS: MON, THU')).toBeTruthy()
    expect(screen.getByText('DELIVERY WINDOW: 06:00\u201312:00')).toBeTruthy()
    expect(screen.getByText('DELIVERY METHOD: COURIER')).toBeTruthy()
    expect(screen.getByText('LEAD TIME: 2 DAYS')).toBeTruthy()
    expect(screen.getByText('ORDERS: WED')).toBeTruthy()
    expect(screen.getByText('ORDER CUT-OFF: TUE 15:00')).toBeTruthy()
    expect(screen.getByText('ORDER VIA: EMAIL, PORTAL')).toBeTruthy()
    const orderingLink = screen.getByText('ORDERING LINK: https://portal.example.com/order')
    expect(orderingLink.getAttribute('href')).toBe('https://portal.example.com/order')
    expect(orderingLink.getAttribute('target')).toBe('_blank')
    expect(screen.getByText('ORDERING NOTES: CALL BEFORE 8AM')).toBeTruthy()
    expect(screen.getByText('MIN SPEND: $150.00')).toBeTruthy()
    expect(screen.getByText('MIN QTY: 2.5')).toBeTruthy()
    expect(screen.getByText('FREIGHT $20.00 · FREE OVER $250.00')).toBeTruthy()

    expect(screen.getByText('SPECIAL DELIVERY DAYS')).toBeTruthy()
    expect(screen.getByText('2026-12-25')).toBeTruthy()
    expect(screen.getByText('NO DELIVERY')).toBeTruthy()
    expect(screen.getByText('MOVED TO 2026-12-24')).toBeTruthy()
    expect(screen.getByText('2026-12-10')).toBeTruthy()
    expect(screen.getByText('CHANGED TIME')).toBeTruthy()
    expect(screen.getByText('14:00\u201315:00')).toBeTruthy()

    expect(screen.getByText('PO PO-200')).toBeTruthy()
    expect(screen.getByText('SENT')).toBeTruthy()
    expect(screen.getByText('PARTIALLY RECEIVED')).toBeTruthy()
    expect(screen.getByText('ORDERED 2026-11-20')).toBeTruthy()
    expect(screen.getByText('EXPECTED 2026-12-04')).toBeTruthy()
    expect(screen.getAllByText('FLOUR')).toHaveLength(2)
    expect(screen.getByText('10 KG × $5.00')).toBeTruthy()
    expect(screen.getByText('RECEIVED 4')).toBeTruthy()
    expect(screen.getByText('SUBTOTAL $100.00')).toBeTruthy()
    expect(screen.getByText('GST $15.00')).toBeTruthy()
    expect(screen.getByText('TOTAL $115.00')).toBeTruthy()

    expect(screen.getByText('DELIVERIES RECEIVED')).toBeTruthy()
    expect(screen.getByText('DELIVERED 2026-11-28')).toBeTruthy()
    expect(screen.getAllByText('PO PO-100')).toHaveLength(2)
    expect(screen.getByText('INVOICE INV-1')).toBeTruthy()
    expect(screen.getByText('10 KG')).toBeTruthy()

    expect(screen.getByText('DELIVERY INSTRUCTIONS')).toBeTruthy()
    expect(screen.getByText('BOAT SHED DELIVERY')).toBeTruthy()
    const guideLink = screen.getByText('OPEN DELIVERY GUIDE')
    expect(guideLink.getAttribute('href')).toBe(`/g/${GUIDE_TOKEN}`)
    expect(guideLink.getAttribute('target')).toBe('_blank')
    expect(guideLink.getAttribute('rel')).toBe('noopener noreferrer')
    const pdfLink = screen.getByText('⬇ PDF')
    expect(pdfLink.getAttribute('href')).toBe(`/api/public/guides/${GUIDE_TOKEN}/pdf`)
  })

  it('shows the preview banner only when previewing as admin', () => {
    const { rerender } = render(<SupplierPortalDashboard view={fullView()} />)
    expect(screen.queryByText('PREVIEW — THIS IS WHAT THE SUPPLIER SEES')).toBeNull()

    rerender(<SupplierPortalDashboard view={fullView()} preview />)
    expect(screen.getByText('PREVIEW — THIS IS WHAT THE SUPPLIER SEES')).toBeTruthy()
  })

  it('renders empty states and hides the guide card when nothing is shared', () => {
    const empty: SupplierPortalView = {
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
    }
    render(<SupplierPortalDashboard view={empty} />)

    expect(screen.getByText('PLAIN SUPPLIER')).toBeTruthy()
    expect(screen.getByText('NO WEEKLY SCHEDULE SET')).toBeTruthy()
    expect(screen.getByText('NO TERMS SET')).toBeTruthy()
    expect(screen.getByText('NO UPCOMING SPECIAL DELIVERY DAYS')).toBeTruthy()
    expect(screen.getByText('NO ORDERS YET')).toBeTruthy()
    expect(screen.getByText('NO DELIVERIES RECEIVED YET')).toBeTruthy()
    expect(screen.queryByText('DELIVERY INSTRUCTIONS')).toBeNull()
    expect(screen.queryByText('OPEN DELIVERY GUIDE')).toBeNull()
  })
})
