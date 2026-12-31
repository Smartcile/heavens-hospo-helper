import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SupplierSettingsLink } from './SupplierSettingsLink'

describe('SupplierSettingsLink', () => {
  it('links to Settings → Suppliers', () => {
    render(<SupplierSettingsLink />)

    const link = screen.getByText('MANAGE SUPPLIERS →')
    expect(link.getAttribute('href')).toBe('/admin/settings?tab=suppliers')
  })
})
