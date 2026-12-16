import { describe, expect, it } from 'vitest'
import { filterVisibleMenuItems, menuLineVisibleToVenue, shapeMenuLine } from './menu-lines.server'

function productLine(id: string, venueId: string | null, price: number) {
  return {
    id,
    groupId: null,
    menuItemId: id,
    inventoryItemId: null,
    minQty: null,
    maxQty: null,
    sortOrder: 0,
    sizeOptions: null,
    menuItem: {
      id,
      name: id.toUpperCase(),
      price,
      venueId,
      dietaryInfo: null,
      isActive: true,
      imageUrl: null,
      variations: null,
      optionGroups: [],
    },
    inventoryItem: null,
  }
}

describe('shared menu-line visibility', () => {
  it('keeps own lines, keeps live shared lines and drops revoked shares', () => {
    const items = [
      productLine('own', 'v1', 10),
      productLine('live-share', 'v2', 12),
      productLine('revoked', 'v3', 9),
    ]
    const visible = filterVisibleMenuItems(items, 'v1', new Set(['live-share']))
    expect(visible.map((line) => line.id)).toEqual(['own', 'live-share'])
    expect(menuLineVisibleToVenue(items[0], 'v1', new Set())).toBe(true)
    expect(menuLineVisibleToVenue(items[2], 'v1', new Set())).toBe(false)
    expect(
      menuLineVisibleToVenue(
        { menuItemId: null, menuItem: null },
        'v1',
        new Set(),
      ),
    ).toBe(true)
  })

  it('applies the receiving venue override to the shaped line', () => {
    const line = shapeMenuLine(productLine('live-share', 'v2', 12), 15)
    expect(line.price).toBe(15)
    expect(shapeMenuLine(productLine('live-share', 'v2', 12)).price).toBe(12)
  })
})
