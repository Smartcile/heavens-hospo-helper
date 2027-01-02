import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SupplierSettingsLink } from './SupplierSettingsLink'

describe('SupplierSettingsLink', () => {
  it('links to Ops → Inventory & Stocktake → SUPPLIERS', () => {
    render(<SupplierSettingsLink />)

    const link = screen.getByText('MANAGE SUPPLIERS →')
    expect(link.getAttribute('href')).toBe('/admin/ops?tab=inventory&sub=suppliers')
  })
})
