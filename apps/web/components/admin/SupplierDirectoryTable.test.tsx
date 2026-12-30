import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { SupplierDirectoryTable } from './SupplierDirectoryTable'
import type { SupplierDirectoryRow, SupplierGroupRef } from '@/lib/supplier-groups'

const GROUPS: SupplierGroupRef[] = [
  { id: 'g-old', name: 'OLD GROUP', sortOrder: 0, isActive: false },
  { id: 'g-kitchen', name: 'KITCHEN', sortOrder: 1, isActive: true },
  { id: 'g-bar', name: 'BAR', sortOrder: 2, isActive: true },
]

const SUPPLIERS: SupplierDirectoryRow[] = [
  {
    id: 's1',
    name: 'BIDFOOD',
    isActive: true,
    contact: 'JO',
    phone: '0800 123',
    email: 'orders@bidfood.co.nz',
    repName: 'JANE DOE',
    repRole: 'ACCOUNT MANAGER',
    repPhone: '021 555',
    repEmail: 'jane@bidfood.co.nz',
    deliveryDays: [1, 4],
    orderingDays: [3],
    minimumDeliverySpend: 150,
    minimumOrderQty: 2,
    freightCharge: 20,
    freightFreeThreshold: 250,
    leadTimeDays: 2,
    deliveryWindowFrom: '06:00',
    deliveryWindowTo: '12:00',
    deliveryMethod: 'COURIER',
    orderCutoffDay: 2,
    orderCutoffTime: '15:00',
    orderingMethods: ['EMAIL', 'PORTAL'],
    dropOffGuide: { title: 'BIDFOOD DROP-OFF', status: 'PUBLISHED' },
    groups: [GROUPS[1], GROUPS[2]],
  },
  {
    id: 's2',
    name: 'OLD SUPPLIER',
    isActive: false,
    deliveryDays: [],
    orderingDays: [],
    groups: [GROUPS[0]],
  },
  {
    id: 's3',
    name: 'PLAIN SUPPLIER',
    isActive: true,
    groups: [],
  },
]

describe('SupplierDirectoryTable', () => {
  it('renders grouped sections with counts, multi-group suppliers, columns and terms', () => {
    render(<SupplierDirectoryTable suppliers={SUPPLIERS} groups={GROUPS} onEdit={() => {}} />)

    expect(screen.getByText('KITCHEN (1)')).toBeTruthy()
    expect(screen.getByText('BAR (1)')).toBeTruthy()
    expect(screen.getByText('OLD GROUP [INACTIVE] (1)')).toBeTruthy()
    expect(screen.getByText('UNGROUPED (1)')).toBeTruthy()
    // Multi-group supplier appears under both KITCHEN and BAR.
    expect(screen.getAllByText('BIDFOOD')).toHaveLength(2)
    expect(screen.getByText('OLD SUPPLIER [INACTIVE]')).toBeTruthy()
    expect(screen.getAllByText('KITCHEN').length).toBeGreaterThan(0)
    expect(screen.getAllByText('OLD GROUP [INACTIVE]').length).toBeGreaterThan(0)
    expect(screen.getAllByText('MASTER GROUP').length).toBeGreaterThan(0)
    expect(screen.getAllByText('LEAD TIME').length).toBeGreaterThan(0)
    expect(screen.getAllByText('2 DAYS').length).toBeGreaterThan(0)
    expect(screen.getAllByText('MON, THU').length).toBeGreaterThan(0)
    expect(screen.getAllByText('06:00–12:00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('COURIER').length).toBeGreaterThan(0)
    expect(screen.getAllByText('WED').length).toBeGreaterThan(0)
    expect(screen.getAllByText('BY TUE 15:00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('VIA EMAIL, PORTAL').length).toBeGreaterThan(0)
    expect(screen.getAllByText('$150.00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('2').length).toBeGreaterThan(0)
    expect(screen.getAllByText('FREIGHT $20.00 · FREE OVER $250.00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('JO').length).toBeGreaterThan(0)
    expect(screen.getAllByText('JANE DOE · ACCOUNT MANAGER').length).toBeGreaterThan(0)
    expect(screen.getAllByText('BIDFOOD DROP-OFF · PUBLISHED').length).toBeGreaterThan(0)
    expect(screen.getAllByText('-').length).toBeGreaterThan(0)
  })

  it('filters by search and group and shows empty states', () => {
    render(<SupplierDirectoryTable suppliers={SUPPLIERS} groups={GROUPS} onEdit={() => {}} />)

    fireEvent.change(screen.getByLabelText('SEARCH SUPPLIERS'), { target: { value: 'jane' } })
    expect(screen.getAllByText('BIDFOOD')).toHaveLength(2)
    expect(screen.queryByText('PLAIN SUPPLIER')).toBeNull()
    expect(screen.queryByText('OLD SUPPLIER [INACTIVE]')).toBeNull()

    fireEvent.change(screen.getByLabelText('SEARCH SUPPLIERS'), { target: { value: 'nothing' } })
    expect(screen.getByText('NO SUPPLIERS MATCH')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('SEARCH SUPPLIERS'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('MASTER GROUP FILTER'), {
      target: { value: 'UNGROUPED' },
    })
    expect(screen.getByText('PLAIN SUPPLIER')).toBeTruthy()
    expect(screen.queryByText('BIDFOOD')).toBeNull()

    fireEvent.change(screen.getByLabelText('MASTER GROUP FILTER'), {
      target: { value: 'g-bar' },
    })
    expect(screen.getAllByText('BIDFOOD')).toHaveLength(1)
    expect(screen.queryByText('PLAIN SUPPLIER')).toBeNull()
  })

  it('renders an empty state without suppliers and calls onEdit', () => {
    const onEdit = vi.fn()
    const { rerender } = render(
      <SupplierDirectoryTable suppliers={[]} groups={GROUPS} onEdit={onEdit} />,
    )
    expect(screen.getByText('NO SUPPLIERS YET')).toBeTruthy()

    rerender(<SupplierDirectoryTable suppliers={SUPPLIERS} groups={GROUPS} onEdit={onEdit} />)
    fireEvent.click(screen.getAllByRole('button', { name: 'EDIT BIDFOOD' })[0])
    expect(onEdit).toHaveBeenCalledWith('s1')
  })
})
