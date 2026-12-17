// Everything a guide step or audience can point at, for one venue, in one round
// trip. Shared by the admin link-targets route and the worker guide editor
// options route so the ~8-query fan-out is defined once.

import { prisma } from '@hospo-ops/db'
import { REFERENCE_MENU_ITEM_SELECT, toReferenceMenuItem } from '@/lib/reference-table.server'
import { describeMenuServing } from '@/lib/menu-availability'
import { describeMenuServices, menuServiceRefs } from '@/lib/service-menus'
import { menuServicesAdminInclude } from '@/lib/service-menus.server'

export interface GuideLinkTargetOption {
  value: string
  label: string
}

export async function loadGuideLinkTargets(venueId: string) {
  const scope = { venueId, deletedAt: null }

  const [items, tasks, checklists, guides, sections, recipes, menuItems, menus] = await Promise.all([
    prisma.inventoryItem.findMany({
      where: scope,
      select: { id: true, name: true, unit: true },
      orderBy: { name: 'asc' },
    }),
    prisma.task.findMany({
      where: { ...scope, isActive: true },
      select: { id: true, title: true, department: { select: { name: true } } },
      orderBy: { title: 'asc' },
    }),
    prisma.checklist.findMany({
      where: scope,
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.guide.findMany({
      where: scope,
      select: { id: true, title: true, category: true },
      orderBy: { title: 'asc' },
    }),
    prisma.section.findMany({
      where: scope,
      select: { id: true, name: true, department: { select: { name: true } } },
      orderBy: { name: 'asc' },
    }),
    prisma.recipe.findMany({
      where: scope,
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.menuItem.findMany({
      where: { ...scope, isActive: true },
      select: REFERENCE_MENU_ITEM_SELECT,
      orderBy: { name: 'asc' },
    }),
    // Menus (groups) with their ordered, live product ids — lets a reference
    // table pull its rows from a menu in one round trip.
    prisma.menu.findMany({
      where: scope,
      select: {
        id: true,
        name: true,
        servingWindows: { orderBy: [{ dayOfWeek: 'asc' }, { fromTime: 'asc' }] },
        services: menuServicesAdminInclude,
        items: {
          where: { menuItem: { deletedAt: null, isActive: true } },
          orderBy: { sortOrder: 'asc' },
          select: { menuItemId: true },
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    }),
  ])

  return {
    ITEM: items.map((i) => ({ value: i.id, label: i.unit ? `${i.name} (${i.unit})` : i.name })),
    TASK: tasks.map((t) => ({
      value: t.id,
      label: t.department ? `${t.title} — ${t.department.name}` : t.title,
    })),
    CHECKLIST: checklists.map((c) => ({ value: c.id, label: c.name })),
    GUIDE: guides.map((g) => ({ value: g.id, label: g.category ? `${g.title} — ${g.category}` : g.title })),
    SECTION: sections.map((s) => ({
      value: s.id,
      label: s.department ? `${s.department.name} → ${s.name}` : s.name,
    })),
    RECIPE: recipes.map((r) => ({ value: r.id, label: r.name })),
    // Products for a product-reference table's linked-product column. The full
    // derived-cell shape (not just id/name/price) so the editor's columns render.
    MENU_ITEM: menuItems.map((m) => ({ ...toReferenceMenuItem(m), value: m.id, label: m.price ? `${m.name} — $${m.price.toFixed(2)}` : m.name })),
    // Menus a reference table can source its rows from. Serving hours (#470)
    // and service restrictions (#471) are display-only here — guides are never
    // gated by a menu's window or service.
    MENU: menus.map((m) => {
      const serving = describeMenuServing(m.servingWindows)
      const services = describeMenuServices(menuServiceRefs(m.services ?? []))
      const meta = [serving, services].filter(Boolean).join(' · ')
      return {
        value: m.id,
        label: meta ? `${m.name} (${meta})` : m.name,
        // Only product lines — a reference table sources MenuItems, not stock.
        itemIds: m.items.map((i) => i.menuItemId).filter((id): id is string => !!id),
      }
    }),
  }
}

export type GuideLinkTargets = Awaited<ReturnType<typeof loadGuideLinkTargets>>
