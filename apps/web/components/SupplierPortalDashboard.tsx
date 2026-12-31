'use client'

// Shared read-only supplier portal dashboard (#681). Rendered by the public
// `/s/[token]` client AND the admin PREVIEW modal, so both show the exact same
// whitelisted payload. Mobile-first, same dark/mono public shell as `/e/`.

import {
  describeSupplierTerms,
  formatSupplierMoney,
  formatSupplierQty,
  orderedWeekdaysMonFirst,
  weekdayLabel,
} from '@/lib/supplier-terms'
import { SUPPLIER_DELIVERY_EXCEPTION_KIND_LABELS } from '@/lib/supplier-deliveries'
import type { SupplierPortalOrder, SupplierPortalView } from '@/lib/supplier-portal'

function money(value: number): string {
  return formatSupplierMoney(value)
}

function qtyText(value: number): string {
  return formatSupplierQty(value)
}

function orderStatusLabel(status: SupplierPortalOrder['status']): string {
  return status.replace(/_/g, ' ')
}

function Section({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <section className="space-y-2">
      <h2 className="font-mono text-xs uppercase tracking-widest text-grey-light border-b border-grey-mid pb-1">
        {title}
      </h2>
      {children}
    </section>
  )
}

export function SupplierPortalDashboard({
  view,
  preview = false,
}: {
  view: SupplierPortalView
  preview?: boolean
}) {
  const supplier = view.supplier
  const contactRows = [
    supplier.contact ? { label: 'CONTACT', value: supplier.contact } : null,
    supplier.email ? { label: 'EMAIL', value: supplier.email } : null,
    supplier.phone ? { label: 'PHONE', value: supplier.phone } : null,
  ].filter((row): row is { label: string; value: string } => row !== null)

  const repRows = [
    supplier.repName ? { label: 'REP', value: supplier.repName } : null,
    supplier.repRole ? { label: 'ROLE', value: supplier.repRole } : null,
    supplier.repEmail ? { label: 'REP EMAIL', value: supplier.repEmail } : null,
    supplier.repPhone ? { label: 'REP PHONE', value: supplier.repPhone } : null,
  ].filter((row): row is { label: string; value: string } => row !== null)

  const termLines = describeSupplierTerms(view.terms)
  const hasSchedule = view.terms.deliveryDays.length > 0 || view.terms.orderingDays.length > 0

  return (
    <div className="space-y-6 text-white">
      {preview && (
        <p className="font-mono text-xs uppercase border border-warning/60 px-2 py-1 text-warning">
          PREVIEW — THIS IS WHAT THE SUPPLIER SEES
        </p>
      )}

      <header className="border-b border-grey-mid pb-4 space-y-3">
        <div className="space-y-1">
          <p className="font-mono text-xs uppercase tracking-widest text-grey-light">
            {view.venueName} · SUPPLIER PORTAL
          </p>
          <h1 className="font-mono text-xl font-bold uppercase tracking-widest text-white break-words">
            {supplier.name}
          </h1>
        </div>

        {contactRows.length > 0 && (
          <dl className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono text-xs">
            {contactRows.map((row) => (
              <div key={row.label} className="min-w-0">
                <dt className="uppercase text-grey-light">{row.label}</dt>
                <dd className="text-white break-words">{row.value}</dd>
              </div>
            ))}
          </dl>
        )}

        {repRows.length > 0 && (
          <div className="border border-grey-mid p-2.5 space-y-1">
            <p className="font-mono text-xs uppercase text-grey-light tracking-wider">YOUR REPRESENTATIVE</p>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-xs">
              {repRows.map((row) => (
                <div key={row.label} className="min-w-0">
                  <dt className="uppercase text-grey-light">{row.label}</dt>
                  <dd className="text-white break-words">{row.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </header>

      <Section title="WEEKLY SCHEDULE">
        {hasSchedule ? (
          <div className="grid grid-cols-7 gap-1">
            {orderedWeekdaysMonFirst().map((day) => {
              const delivers = view.terms.deliveryDays.includes(day)
              const orders = view.terms.orderingDays.includes(day)
              return (
                <div
                  key={day}
                  className={`border p-1.5 text-center font-mono text-2xs uppercase space-y-0.5 ${
                    delivers || orders ? 'border-grey-mid text-white' : 'border-grey-mid/40 text-grey-light'
                  }`}
                >
                  <p>{weekdayLabel(day)}</p>
                  {delivers && <p className="text-success">DELIVERS</p>}
                  {orders && <p className="text-accent">ORDERS</p>}
                </div>
              )
            })}
          </div>
        ) : (
          <p className="font-mono text-xs uppercase text-grey-light">NO WEEKLY SCHEDULE SET</p>
        )}
      </Section>

      <Section title="ORDERING & DELIVERY TERMS">
        {termLines.length > 0 ? (
          <div className="space-y-1 font-mono text-xs">
            {termLines.map((line) => {
              if (line.startsWith('ORDERING LINK: ') && view.terms.orderingUrl) {
                return (
                  <a
                    key={line}
                    href={view.terms.orderingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block uppercase text-white underline break-all hover:text-grey-light"
                  >
                    {line}
                  </a>
                )
              }
              return (
                <p key={line} className="uppercase text-white break-words">
                  {line}
                </p>
              )
            })}
          </div>
        ) : (
          <p className="font-mono text-xs uppercase text-grey-light">NO TERMS SET</p>
        )}
      </Section>

      <Section title="SPECIAL DELIVERY DAYS">
        {view.exceptions.length === 0 ? (
          <p className="font-mono text-xs uppercase text-grey-light">NO UPCOMING SPECIAL DELIVERY DAYS</p>
        ) : (
          <div className="divide-y divide-grey-mid border border-grey-mid">
            {view.exceptions.map((exception, index) => (
              <div
                key={`${exception.date}-${exception.kind}-${index}`}
                className="p-2.5 flex items-start justify-between gap-2 flex-wrap font-mono text-xs"
              >
                <div className="space-y-0.5">
                  <p className="text-white">{exception.date}</p>
                  {exception.timeFrom && exception.timeTo && (
                    <p className="text-grey-light">
                      {exception.timeFrom}–{exception.timeTo}
                    </p>
                  )}
                </div>
                <div className="text-right space-y-0.5">
                  <p className="uppercase text-white">
                    {SUPPLIER_DELIVERY_EXCEPTION_KIND_LABELS[exception.kind] ?? exception.kind}
                  </p>
                  {exception.replacementDate && (
                    <p className="uppercase text-warning">MOVED TO {exception.replacementDate}</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title="ORDERS">
        {view.orders.length === 0 ? (
          <p className="font-mono text-xs uppercase text-grey-light">NO ORDERS YET</p>
        ) : (
          <div className="space-y-3">
            {view.orders.map((order) => (
              <article key={order.number} className="border border-grey-mid p-3 space-y-2">
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <p className="font-mono text-sm font-bold uppercase text-white break-all">
                    PO {order.number}
                  </p>
                  <span className="font-mono text-2xs uppercase border border-grey-mid px-2 py-0.5 text-white">
                    {orderStatusLabel(order.status)}
                  </span>
                </div>
                <div className="font-mono text-xs text-grey-light space-y-0.5">
                  {order.orderedAt && <p>ORDERED {order.orderedAt}</p>}
                  {order.expectedAt && <p>EXPECTED {order.expectedAt}</p>}
                </div>
                {order.lines.length > 0 && (
                  <div className="divide-y divide-grey-mid border border-grey-mid">
                    {order.lines.map((line, index) => (
                      <div key={`${order.number}-${index}`} className="p-2 space-y-0.5 font-mono text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-white break-words">{line.description}</span>
                          <span className="text-white shrink-0">{money(line.lineTotal)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-grey-light flex-wrap">
                          <span>
                            {qtyText(line.qty)}
                            {line.unit ? ` ${line.unit}` : ''} × {money(line.unitPrice)}
                          </span>
                          {line.receivedQty > 0 && <span>RECEIVED {qtyText(line.receivedQty)}</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <div className="font-mono text-xs uppercase text-grey-light flex flex-wrap gap-x-4 gap-y-1 justify-end">
                  <span>SUBTOTAL {money(order.subtotal)}</span>
                  <span>GST {money(order.gst)}</span>
                  <span className="text-white">TOTAL {money(order.total)}</span>
                </div>
              </article>
            ))}
          </div>
        )}
      </Section>

      <Section title="DELIVERIES RECEIVED">
        {view.deliveries.length === 0 ? (
          <p className="font-mono text-xs uppercase text-grey-light">NO DELIVERIES RECEIVED YET</p>
        ) : (
          <div className="space-y-3">
            {view.deliveries.map((delivery, index) => (
              <article
                key={`${delivery.deliveredAt}-${delivery.poNumber ?? 'no-po'}-${index}`}
                className="border border-grey-mid p-3 space-y-1.5"
              >
                <div className="flex items-start justify-between gap-2 flex-wrap font-mono text-xs">
                  <p className="text-white">DELIVERED {delivery.deliveredAt}</p>
                  <div className="text-right text-grey-light space-y-0.5">
                    {delivery.poNumber && <p>PO {delivery.poNumber}</p>}
                    {delivery.invoiceRef && <p>INVOICE {delivery.invoiceRef}</p>}
                  </div>
                </div>
                {delivery.items.length > 0 && (
                  <ul className="space-y-0.5 font-mono text-xs">
                    {delivery.items.map((item, itemIndex) => (
                      <li key={`${delivery.deliveredAt}-${itemIndex}`} className="flex justify-between gap-2">
                        <span className="text-white break-words">{item.name}</span>
                        <span className="text-grey-light shrink-0">
                          {item.qty != null ? qtyText(item.qty) : ''}
                          {item.unit ? ` ${item.unit}` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </article>
            ))}
          </div>
        )}
      </Section>

      {view.guide && (
        <Section title="DELIVERY INSTRUCTIONS">
          <div className="border border-grey-mid p-3 space-y-2">
            <p className="font-mono text-xs uppercase text-white break-words">{view.guide.title}</p>
            <div className="flex items-center gap-2 flex-wrap">
              <a
                href={view.guide.url}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-xs uppercase border border-white bg-white text-black px-3 py-2 hover:bg-grey-light"
              >
                OPEN DELIVERY GUIDE
              </a>
              <a
                href={view.guide.pdfUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-xs uppercase border border-grey-mid px-3 py-2 text-white hover:border-white"
              >
                ⬇ PDF
              </a>
            </div>
          </div>
        </Section>
      )}
    </div>
  )
}
