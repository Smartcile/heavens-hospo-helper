import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { WorkerSupplierCards } from './WorkerSupplierCards'

const SUPPLIERS = [
  {
    id: 's1',
    name: 'BIDFOOD',
    deliveryDays: [1, 4],
    orderingDays: [2],
    minimumDeliverySpend: 150,
    minimumOrderQty: 5,
    freightCharge: 20,
    freightFreeThreshold: 250,
    leadTimeDays: 2,
    deliveryWindowFrom: '06:00',
    deliveryWindowTo: '12:00',
    deliveryMethod: 'COURIER' as const,
    orderCutoffDay: 2,
    orderCutoffTime: '15:00',
    orderingMethods: ['EMAIL', 'PORTAL'] as const,
    orderingUrl: 'https://portal.example.com/order',
    orderingNotes: 'ORDER BEFORE 8AM',
    groups: [
      { id: 'g1', name: 'KITCHEN', sortOrder: 1, isActive: true },
      { id: 'g2', name: 'BAR', sortOrder: 2, isActive: true },
      { id: 'g-old', name: 'OLD GROUP', sortOrder: 0, isActive: false },
    ],
    contact: 'JO',
    phone: '0800 123',
    email: 'orders@bidfood.co.nz',
    repName: 'JANE DOE',
    repRole: 'ACCOUNT MANAGER',
    repPhone: '021 555',
    repEmail: 'jane@bidfood.co.nz',
    notes: 'NEVER SHOW NOTES',
  },
  {
    id: 's2',
    name: 'PLAIN SUPPLIER',
    groups: [],
  },
]

describe('WorkerSupplierCards', () => {
  it('groups cards by active master group with UNGROUPED last and shows terms', () => {
    render(<WorkerSupplierCards suppliers={SUPPLIERS} canViewSupplierContacts={false} />)

    expect(screen.getByText('SUPPLIERS (2)')).toBeTruthy()
    expect(screen.getByText('KITCHEN (1)')).toBeTruthy()
    expect(screen.getByText('BAR (1)')).toBeTruthy()
    expect(screen.getByText('UNGROUPED (1)')).toBeTruthy()
    expect(screen.getAllByText('BIDFOOD')).toHaveLength(2)
    expect(screen.getAllByText('DELIVERS: MON, THU').length).toBeGreaterThan(0)
    expect(screen.getAllByText('ORDERS: TUE').length).toBeGreaterThan(0)
    expect(screen.getAllByText('MIN SPEND: $150.00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('MIN QTY: 5').length).toBeGreaterThan(0)
    expect(screen.getAllByText('FREIGHT $20.00 · FREE OVER $250.00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('LEAD TIME: 2 DAYS').length).toBeGreaterThan(0)
    expect(screen.getAllByText('DELIVERY WINDOW: 06:00–12:00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('DELIVERY METHOD: COURIER').length).toBeGreaterThan(0)
    expect(screen.getAllByText('ORDER CUT-OFF: TUE 15:00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('ORDER VIA: EMAIL, PORTAL').length).toBeGreaterThan(0)
    expect(screen.getAllByText('ORDERING LINK: https://portal.example.com/order').length).toBeGreaterThan(0)
    expect(screen.getAllByText('ORDERING NOTES: ORDER BEFORE 8AM').length).toBeGreaterThan(0)
    expect(screen.queryByText('JO')).toBeNull()
    expect(screen.queryByText('JANE DOE · ACCOUNT MANAGER')).toBeNull()
    expect(screen.queryByText('NEVER SHOW NOTES')).toBeNull()
    expect(screen.queryByText('OLD GROUP')).toBeNull()
  })

  it('shows contact and rep details only when the worker has the contacts permission', () => {
    render(<WorkerSupplierCards suppliers={SUPPLIERS} canViewSupplierContacts />)

    expect(screen.getAllByText('JO').length).toBeGreaterThan(0)
    expect(screen.getAllByText('0800 123').length).toBeGreaterThan(0)
    expect(screen.getAllByText('orders@bidfood.co.nz').length).toBeGreaterThan(0)
    expect(screen.getAllByText('JANE DOE · ACCOUNT MANAGER').length).toBeGreaterThan(0)
    expect(screen.getAllByText('021 555').length).toBeGreaterThan(0)
    expect(screen.getAllByText('jane@bidfood.co.nz').length).toBeGreaterThan(0)
    expect(screen.queryByText('NEVER SHOW NOTES')).toBeNull()
  })
})
