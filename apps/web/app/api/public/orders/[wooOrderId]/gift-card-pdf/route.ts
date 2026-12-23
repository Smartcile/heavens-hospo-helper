import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import type { GiftCard } from '@hospo-ops/db'
import { venueFromApiKey } from '@/lib/public-api'
import { issueGiftCardPdf, giftCardPdfBuffer, mergedGiftCardPdf } from '@/lib/gift-card-issue'
import { existsSync } from 'fs'

/**
 * GET /api/public/orders/:wooOrderId/gift-card-pdf
 *
 * The gift card PDF(s) for a WooCommerce order — fetched by the HOSPO OPS
 * WordPress plugin on `woocommerce_email_attachments` so the store's order
 * emails carry the issued card. Auth: the venue's API key (Bearer).
 *
 * Resolves the pushed WooCommerce purchase first (#609): PENDING/CANCELLED/
 * VOIDED purchases return 404 (the plugin sends the email without a PDF until
 * staff issue the card), ISSUED resolves the linked card. Legacy cards linked
 * through a local `WooOrder` row keep working via fallback.
 *
 * PDFs are generated lazily when missing (covers legacy DRAFT cards), and
 * a successful fetch marks the cards SENT — the plugin download IS the
 * digital delivery. Returns 404 when the order has no gift cards, which the
 * plugin treats as "nothing to attach" (the email still sends).
 */
export async function GET(req: NextRequest, { params }: { params: { wooOrderId: string } }) {
  const venue = await venueFromApiKey(req)
  if (!venue) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // The plugin passes the STORE's numeric order id. New flow: the purchase
  // row keyed (venueId, wooOrderId); legacy fallback: the local WooOrder row.
  const purchase = await prisma.giftCardWooPurchase.findFirst({
    where: { venueId: venue.id, wooOrderId: params.wooOrderId, deletedAt: null },
    select: { id: true, status: true, giftCardId: true },
  })

  let cards: GiftCard[] = []
  if (purchase) {
    if (purchase.status !== 'ISSUED' || !purchase.giftCardId) {
      return NextResponse.json({ error: 'No gift cards on this order' }, { status: 404 })
    }
    cards = await prisma.giftCard.findMany({
      where: {
        id: purchase.giftCardId,
        venueId: venue.id,
        deletedAt: null,
        status: { not: 'VOIDED' },
      },
      orderBy: { number: 'asc' },
    })
  } else {
    const order = await prisma.wooOrder.findFirst({
      where: { venueId: venue.id, wooOrderId: params.wooOrderId, deletedAt: null },
      select: { id: true },
    })
    if (!order) {
      return NextResponse.json({ error: 'No gift cards on this order' }, { status: 404 })
    }

    cards = await prisma.giftCard.findMany({
      where: {
        venueId: venue.id,
        wooOrderId: order.id,
        deletedAt: null,
        status: { not: 'VOIDED' },
      },
      orderBy: { number: 'asc' },
    })
  }
  if (cards.length === 0) {
    return NextResponse.json({ error: 'No gift cards on this order' }, { status: 404 })
  }

  const now = new Date()
  for (const card of cards) {
    let pdfPath = card.pdfPath
    if (!pdfPath || !existsSync(pdfPath)) {
      pdfPath = await issueGiftCardPdf(card)
      // Lazy repair changes status only for DRAFT / ISSUED cards; never rewrite
      // SENT / REDEEMED / EXPIRED cards from the email-attachment fetch.
      if (card.status === 'DRAFT' || card.status === 'ISSUED') {
        await prisma.giftCard.updateMany({
          where: {
            id: card.id,
            venueId: venue.id,
            deletedAt: null,
            status: { in: ['DRAFT', 'ISSUED'] },
          },
          data: { pdfPath, status: 'ISSUED', issuedAt: card.issuedAt ?? now },
        })
      } else if (card.status === 'SENT') {
        // Persist the regenerated file path only (no status/issuedAt change)
        // so subsequent fetches reuse the file instead of regenerating it.
        await prisma.giftCard.updateMany({
          where: {
            id: card.id,
            venueId: venue.id,
            deletedAt: null,
            status: 'SENT',
          },
          data: { pdfPath },
        })
      } else if (card.status === 'REDEEMED' || card.status === 'EXPIRED') {
        // Keep the generated file path without touching the terminal status.
        await prisma.giftCard.updateMany({
          where: {
            id: card.id,
            venueId: venue.id,
            deletedAt: null,
            status: card.status,
          },
          data: { pdfPath },
        })
      }
      card.pdfPath = pdfPath
    }
  }

  // The fetch is the delivery — the store emailed the PDF to the customer.
  // Only DRAFT / ISSUED cards may transition to SENT; REDEEMED / EXPIRED keep
  // their terminal status.
  await prisma.giftCard.updateMany({
    where: {
      id: { in: cards.map((c) => c.id) },
      venueId: venue.id,
      status: { in: ['DRAFT', 'ISSUED'] },
      deletedAt: null,
    },
    data: { status: 'SENT', sentAt: now },
  })

  const buffer = cards.length === 1 ? await giftCardPdfBuffer(cards[0]) : await mergedGiftCardPdf(cards)
  const filename = cards.length === 1
    ? `Gift Card - ${cards[0].number}.pdf`
    : `Gift Cards - ${cards.length} cards.pdf`

  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  })
}
