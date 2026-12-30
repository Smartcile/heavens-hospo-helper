import Link from 'next/link'

/** Shared shortcut to Settings → Suppliers, placed beside supplier pickers. */
export function SupplierSettingsLink({ className }: { className?: string }) {
  return (
    <Link
      href="/admin/settings?tab=suppliers"
      className={
        className ??
        'inline-block font-mono text-2xs uppercase tracking-wider border border-grey-mid px-1.5 py-0.5 text-grey-light hover:border-white hover:text-white transition-colors'
      }
    >
      MANAGE SUPPLIERS →
    </Link>
  )
}
