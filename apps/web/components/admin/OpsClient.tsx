'use client'

import { useRouter, useSearchParams } from 'next/navigation'
import { OPS_SUB_TABS, resolveOps, hubUrl } from '@/lib/hub-tabs'
import { LineTabs } from '@/components/admin/LineTabs'
import { RecipesClient } from '@/app/admin/(protected)/recipes/RecipesClient'
import { MenuItemsClient } from '@/app/admin/(protected)/menu-items/MenuItemsClient'
import { MenusClient } from '@/components/admin/MenusClient'
import { ServicesClient } from '@/components/admin/ServicesClient'
import { BookingClient } from '@/app/admin/(protected)/bookings/BookingClient'
import { OrdersClient } from '@/app/admin/(protected)/orders/OrdersClient'
import { KitchenDocketsClient } from '@/components/admin/KitchenDocketsClient'
import { CustomersClient } from '@/app/admin/(protected)/customers/CustomersClient'
import { InventoryClient } from '@/app/admin/(protected)/inventory/InventoryClient'
import { ProductsClient } from '@/components/admin/ProductsClient'
import { PantryBibleClient } from '@/components/admin/PantryBibleClient'
import { StocktakeClient } from '@/app/admin/(protected)/stocktake/StocktakeClient'
import { PurchaseOrdersClient } from '@/components/admin/PurchaseOrdersClient'
import { SupplierInvoicesClient } from '@/components/admin/SupplierInvoicesClient'
import { SuppliersClient } from '@/app/admin/(protected)/suppliers/SuppliersClient'
import { UomsClient } from '@/app/admin/(protected)/uoms/UomsClient'
import { AutomationClient } from '@/components/admin/AutomationClient'
import { VenueScopeNotice } from '@/components/admin/VenueScopeNotice'
import { getActiveVenueId } from '@/lib/active-venue'

interface OpsClientProps {
  role: string
  sessionVenueId: string
  defaultVenueId?: string | null
  /** Restricted managers without training.playbook.view can't open a reference table. */
  canViewGuides?: boolean
  /** Without training.playbook.create the shortcut must not start a new table. */
  canCreateGuides?: boolean
  /** Saved menus that already have a product-reference table (openable read-only). */
  linkedMenuIds?: string[]
  /** Customers → Parking Members uses the FTP routes (admin + unrestricted managers). */
  canManageFtp?: boolean
  /** Ops → Inventory → Automation visibility (ops.automation.view). */
  canViewAutomation?: boolean
  /** Job definitions + saving an import preview as a change set. */
  canCreateAutomation?: boolean
  /** Stock ledger preview (#116 Phase 0) — read-only, needs ops.inventory.view. */
  canPreviewStock?: boolean
  /** Approve/reject change sets (ops.automation.approve). */
  canApproveAutomation?: boolean
  /** Apply an approved set (ops.automation.run AND ops.purchasing.edit). */
  canApplyAutomation?: boolean
  /** Venue timezone for the menu serving-hours "now" badge (#470). */
  venueTimezone?: string | null
}

export function OpsClient({
  role,
  sessionVenueId,
  defaultVenueId,
  canViewGuides = true,
  canCreateGuides = true,
  linkedMenuIds = [],
  canManageFtp = true,
  canViewAutomation = true,
  canCreateAutomation = true,
  canPreviewStock = true,
  canApproveAutomation = true,
  canApplyAutomation = true,
  venueTimezone = null,
}: OpsClientProps) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { area, sub } = resolveOps(searchParams.get('tab'), searchParams.get('sub'))
  // `?product=<id>` deep link from Settings → SWIFT POS → MENU LINKS (#465).
  const productParam = searchParams.get('product')

  function go(nextSub: string) {
    router.push(hubUrl('/admin/ops', area, nextSub), { scroll: false })
  }

  const venueProps = { role, sessionVenueId, defaultVenueId: defaultVenueId ?? undefined }
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  // The active area's fine tabs are the page's top bar (customers is a leaf).
  const fineTabs = OPS_SUB_TABS[area]

  return (
    <div className="min-h-screen bg-black flex flex-col">
      {fineTabs && sub && (
        <LineTabs tabs={fineTabs} tab={sub} onNavigate={go} />
      )}
      <div className="px-4 md:px-6 pt-3">
        <VenueScopeNotice />
      </div>

      {/* Active area */}
      <div className="flex-1 p-4 md:p-6">
        {area === 'menu' && sub === 'menus' && (
          <MenusClient
            {...venueProps}
            venueTimezone={venueTimezone}
            canViewGuides={canViewGuides}
            canCreateGuides={canCreateGuides}
            linkedMenuIds={linkedMenuIds}
          />
        )}
        {area === 'menu' && sub === 'services' && <ServicesClient {...venueProps} />}
        {area === 'bookings' && <BookingClient {...venueProps} sub={sub} />}
        {area === 'orders' && sub === 'dockets' && <KitchenDocketsClient {...venueProps} />}
        {area === 'orders' && sub !== 'dockets' && <OrdersClient {...venueProps} sub={sub} />}
        {area === 'customers' && (
          <CustomersClient {...venueProps} sub={sub} canManageFtp={canManageFtp} />
        )}
        {area === 'inventory' && sub === 'products' && (
          <ProductsClient {...venueProps} venueTimezone={venueTimezone} />
        )}
        {area === 'inventory' && sub === 'inventory' && (
          <InventoryClient
            {...venueProps}
            canPreviewStock={canPreviewStock}
            canViewGuides={canViewGuides}
          />
        )}
        {area === 'inventory' && sub === 'recipes' && <RecipesClient {...venueProps} />}
        {area === 'inventory' && sub === 'menu-items' && (
          <MenuItemsClient {...venueProps} initialProductId={productParam} />
        )}
        {area === 'inventory' && sub === 'pantry' && <PantryBibleClient {...venueProps} />}
        {area === 'inventory' && sub === 'uoms' && venueId && <UomsClient />}
        {area === 'inventory' && sub === 'stocktake' && <StocktakeClient {...venueProps} />}
        {area === 'inventory' && sub === 'purchasing' && <PurchaseOrdersClient {...venueProps} />}
        {area === 'inventory' && sub === 'invoices' && (
          <SupplierInvoicesClient {...venueProps} canSaveAsChangeSet={canCreateAutomation} />
        )}
        {area === 'inventory' && sub === 'suppliers' && venueId && <SuppliersClient />}
        {area === 'inventory' && sub === 'automation' && (
          <AutomationClient
            {...venueProps}
            canView={canViewAutomation}
            canCreate={canCreateAutomation}
            canApprove={canApproveAutomation}
            canApply={canApplyAutomation}
          />
        )}
      </div>
    </div>
  )
}
