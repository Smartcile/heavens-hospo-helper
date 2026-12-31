'use client'

import { describeSupplierTerms } from '@/lib/supplier-terms'
import {
  UNGROUPED_LABEL,
  supplierGroupChips,
  workerSupplierSections,
  type SupplierDirectoryRow,
} from '@/lib/supplier-groups'

export function WorkerSupplierCards({
  suppliers,
  canViewSupplierContacts,
}: {
  suppliers: readonly SupplierDirectoryRow[]
  canViewSupplierContacts: boolean
}) {
  const sections = workerSupplierSections(suppliers)
  if (suppliers.length === 0) return null

  return (
    <section className="space-y-2" aria-label="SUPPLIERS">
      <h2 className="font-mono text-xs uppercase tracking-wider text-grey-light">
        SUPPLIERS ({suppliers.length})
      </h2>
      {sections.map((section) => (
        <div key={section.key} className="border border-grey-mid">
          <div className="px-3 py-2 border-b border-grey-mid bg-grey-dark/30 font-mono text-xs uppercase text-white">
            {section.name} ({section.suppliers.length})
          </div>
          <div className="divide-y divide-grey-mid">
            {section.suppliers.map((supplier) => {
              const terms = describeSupplierTerms(supplier)
              const chips = supplierGroupChips(supplier).filter((chip) => chip.isActive)
              const contactLines = canViewSupplierContacts
                ? [supplier.contact, supplier.phone, supplier.email].filter(
                    (value): value is string =>
                      typeof value === 'string' && value.trim() !== '',
                  )
                : []
              const repNameLine = canViewSupplierContacts
                ? [supplier.repName, supplier.repRole]
                    .filter(
                      (value): value is string =>
                        typeof value === 'string' && value.trim() !== '',
                    )
                    .join(' · ')
                : ''
              const repLines = canViewSupplierContacts
                ? [
                    ...(repNameLine ? [repNameLine] : []),
                    ...[supplier.repPhone, supplier.repEmail].filter(
                      (value): value is string =>
                        typeof value === 'string' && value.trim() !== '',
                    ),
                  ]
                : []
              return (
                <div key={supplier.id} className="px-3 py-2 space-y-1">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="font-mono text-xs text-white uppercase">{supplier.name}</span>
                    {chips.length > 0 ? (
                      chips.map((chip) => (
                        <span
                          key={chip.id}
                          className="font-mono text-2xs uppercase text-grey-light border border-grey-mid px-1.5 py-0.5"
                        >
                          {chip.name}
                        </span>
                      ))
                    ) : (
                      <span className="font-mono text-2xs uppercase text-grey-light border border-grey-mid px-1.5 py-0.5">
                        {UNGROUPED_LABEL}
                      </span>
                    )}
                  </div>
                  {terms.map((line) => (
                    <p key={line} className="font-mono text-xs text-grey-light uppercase">
                      {line}
                    </p>
                  ))}
                  {contactLines.length > 0 && (
                    <div className="pt-1 space-y-0.5">
                      <span className="block font-mono text-2xs uppercase tracking-wider text-grey-light">
                        CONTACT
                      </span>
                      {contactLines.map((line) => (
                        <p key={line} className="font-mono text-xs text-white break-all">
                          {line}
                        </p>
                      ))}
                    </div>
                  )}
                  {repLines.length > 0 && (
                    <div className="pt-1 space-y-0.5">
                      <span className="block font-mono text-2xs uppercase tracking-wider text-grey-light">
                        REP
                      </span>
                      {repLines.map((line) => (
                        <p key={line} className="font-mono text-xs text-white break-all">
                          {line}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      ))}
    </section>
  )
}
