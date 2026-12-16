import { prisma } from '@hospo-ops/db'

// ── File usage lookup ────────────────────────────────────────────────────
// The file manager shows WHERE each stored file is referenced, and the
// DELETE route refuses to remove a file that is still linked. Lookups match
// on the file's basename (upload filenames are uuid-prefixed so they are
// unique across the store). Soft-deleted rows do not count as usage.

export interface FileUsage {
  kind: 'template' | 'gift-card' | 'staff' | 'completion' | 'training-step' | 'guide-step' | 'inventory' | 'menu' | 'woo-image' | 'breach-notice' | 'supplier-certificate'
  label: string
  ref: string
  id: string
}

const contains = (basename: string) => ({ contains: basename })

function textListsContain(col: unknown, basename: string): boolean {
  return Array.isArray(col) && col.some((u) => typeof u === 'string' && u.includes(basename))
}

/** Every active DB reference to one file (by basename). */
export async function fileUsages(basename: string): Promise<FileUsage[]> {
  const [templates, cards, staff, completions, trainingSteps, guideSteps, items, menus, breachNotices, supplierCertificates] = await Promise.all([
    prisma.giftCardTemplate.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, filePath: true },
    }),
    prisma.giftCard.findMany({
      where: { deletedAt: null },
      select: { id: true, number: true, pdfPath: true },
    }),
    prisma.staff.findMany({
      where: { deletedAt: null, profilePhotoUrl: contains(basename) },
      select: { id: true, firstName: true, lastName: true },
    }),
    prisma.taskCompletion.findMany({
      where: { photoUrl: contains(basename), task: { deletedAt: null } },
      select: { id: true, task: { select: { title: true } } },
    }),
    prisma.trainingStep.findMany({
      where: { imageUrl: contains(basename), module: { deletedAt: null } },
      select: { id: true, module: { select: { title: true } } },
    }),
    // Guide steps carry an ordered photo list + video path, so scan the rows
    // and match in memory rather than filtering on a single column.
    prisma.guideStep.findMany({
      where: { guide: { deletedAt: null } },
      select: { id: true, imageUrl: true, imageUrls: true, videoPath: true, guide: { select: { title: true } } },
    }),
    prisma.inventoryItem.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, imageUrls: true },
    }),
    prisma.menuItem.findMany({
      where: { deletedAt: null, imageUrl: contains(basename) },
      select: { id: true, name: true, wooImageId: true },
    }),
    prisma.breachNotice.findMany({
      where: { deletedAt: null },
      select: { id: true, numberplate: true, breachDate: true, attachmentUrls: true },
    }),
    // Live certificate rows only — a soft-deleted certificate keeps its file
    // without blocking cleanup. A live row still blocks even if its supplier
    // was soft-deleted (the row's filePath is still in use).
    prisma.supplierCertificate.findMany({
      where: { deletedAt: null, filePath: contains(basename) },
      select: { id: true, title: true, filePath: true, supplier: { select: { name: true } } },
    }),
  ])

  const usages: FileUsage[] = []
  for (const t of templates) {
    if (t.filePath && t.filePath.endsWith(basename)) {
      usages.push({ kind: 'template', label: 'GIFT CARD TEMPLATE', ref: t.name, id: t.id })
    }
  }
  for (const c of cards) {
    if (c.pdfPath && c.pdfPath.endsWith(basename)) {
      usages.push({ kind: 'gift-card', label: 'GIFT CARD', ref: `CARD ${c.number}`, id: c.id })
    }
  }
  for (const s of staff) {
    usages.push({ kind: 'staff', label: 'STAFF PHOTO', ref: `${s.firstName} ${s.lastName}`.trim() || s.id, id: s.id })
  }
  for (const c of completions) {
    usages.push({ kind: 'completion', label: 'TASK PHOTO', ref: c.task?.title ?? '', id: c.id })
  }
  for (const s of trainingSteps) {
    usages.push({ kind: 'training-step', label: 'LEGACY TRAINING PHOTO', ref: s.module?.title ?? '', id: s.id })
  }
  for (const s of guideSteps) {
    const urls = [s.imageUrl, s.videoPath, ...(Array.isArray(s.imageUrls) ? s.imageUrls : [])]
    if (urls.some((u) => typeof u === 'string' && u.includes(basename))) {
      usages.push({ kind: 'guide-step', label: 'GUIDE PHOTO/VIDEO', ref: s.guide?.title ?? '', id: s.id })
    }
  }
  for (const it of items) {
    if (textListsContain(it.imageUrls, basename)) {
      usages.push({ kind: 'inventory', label: 'INVENTORY PHOTO', ref: it.name, id: it.id })
    }
  }
  for (const m of menus) {
    usages.push({ kind: 'menu', label: 'MENU PRODUCT PHOTO', ref: m.name, id: m.id })
    if (m.wooImageId) {
      // Also synced to WordPress as the product's image — the explorer shows
      // this so a pushed image is traceable to its local file.
      usages.push({ kind: 'woo-image', label: 'WOO PRODUCT IMAGE (ON WORDPRESS)', ref: m.name, id: m.id })
    }
  }
  for (const b of breachNotices) {
    if (textListsContain(b.attachmentUrls, basename)) {
      usages.push({
        kind: 'breach-notice',
        label: 'BREACH NOTICE ATTACHMENT',
        ref: `${b.numberplate} ${b.breachDate.toISOString().slice(0, 10)}`,
        id: b.id,
      })
    }
  }
  for (const cert of supplierCertificates) {
    if (cert.filePath && cert.filePath.endsWith(basename)) {
      usages.push({
        kind: 'supplier-certificate',
        label: 'SUPPLIER CERTIFICATE',
        ref: `${cert.supplier?.name || 'SUPPLIER REMOVED'} — ${cert.title}`,
        id: cert.id,
      })
    }
  }
  return usages
}

/** Usage for every file name in a directory, in one round of DB queries. */
export async function fileUsagesForNames(names: string[]): Promise<Record<string, FileUsage[]>> {
  const clean = names.filter(Boolean)
  const grouped: Record<string, FileUsage[]> = {}
  if (clean.length === 0) return grouped

  const orContains = (field: 'imageUrl' | 'profilePhotoUrl' | 'photoUrl') => ({
    OR: clean.map((n) => ({ [field]: { contains: n } })),
  })

  const [templates, cards, staff, completions, trainingSteps, guideSteps, items, menus, breachNotices, supplierCertificates] = await Promise.all([
    prisma.giftCardTemplate.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, filePath: true },
    }),
    prisma.giftCard.findMany({
      where: { deletedAt: null },
      select: { id: true, number: true, pdfPath: true },
    }),
    prisma.staff.findMany({
      where: { deletedAt: null, ...orContains('profilePhotoUrl') },
      select: { id: true, firstName: true, lastName: true, profilePhotoUrl: true },
    }),
    prisma.taskCompletion.findMany({
      where: { ...orContains('photoUrl'), task: { deletedAt: null } },
      select: { id: true, photoUrl: true, task: { select: { title: true } } },
    }),
    prisma.trainingStep.findMany({
      where: { ...orContains('imageUrl'), module: { deletedAt: null } },
      select: { id: true, imageUrl: true, module: { select: { title: true } } },
    }),
    prisma.guideStep.findMany({
      where: { guide: { deletedAt: null } },
      select: { id: true, imageUrl: true, imageUrls: true, videoPath: true, guide: { select: { title: true } } },
    }),
    prisma.inventoryItem.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, imageUrls: true },
    }),
    prisma.menuItem.findMany({
      where: { deletedAt: null, ...orContains('imageUrl') },
      select: { id: true, name: true, imageUrl: true, wooImageId: true },
    }),
    prisma.breachNotice.findMany({
      where: { deletedAt: null },
      select: { id: true, numberplate: true, breachDate: true, attachmentUrls: true },
    }),
    // Live certificate rows only (same policy as fileUsages). Row counts are
    // small, so scan in memory like gift-card templates/cards.
    prisma.supplierCertificate.findMany({
      where: { deletedAt: null, filePath: { not: null } },
      select: { id: true, title: true, filePath: true, supplier: { select: { name: true } } },
    }),
  ])

  const matchName = (url: string | null | undefined): string | undefined =>
    clean.find((n) => url != null && url.includes(n))

  for (const t of templates) {
    const n = t.filePath ? clean.find((x) => t.filePath!.endsWith(x)) : undefined
    if (n) (grouped[n] ??= []).push({ kind: 'template', label: 'GIFT CARD TEMPLATE', ref: t.name, id: t.id })
  }
  for (const c of cards) {
    const n = c.pdfPath ? clean.find((x) => c.pdfPath!.endsWith(x)) : undefined
    if (n) (grouped[n] ??= []).push({ kind: 'gift-card', label: 'GIFT CARD', ref: `CARD ${c.number}`, id: c.id })
  }
  for (const s of staff) {
    const n = matchName(s.profilePhotoUrl)
    if (n) (grouped[n] ??= []).push({ kind: 'staff', label: 'STAFF PHOTO', ref: `${s.firstName} ${s.lastName}`.trim() || s.id, id: s.id })
  }
  for (const c of completions) {
    const n = matchName(c.photoUrl)
    if (n) (grouped[n] ??= []).push({ kind: 'completion', label: 'TASK PHOTO', ref: c.task?.title ?? '', id: c.id })
  }
  for (const s of trainingSteps) {
    const n = matchName(s.imageUrl)
    if (n) (grouped[n] ??= []).push({ kind: 'training-step', label: 'LEGACY TRAINING PHOTO', ref: s.module?.title ?? '', id: s.id })
  }
  for (const s of guideSteps) {
    const urls = [s.imageUrl, s.videoPath, ...(Array.isArray(s.imageUrls) ? s.imageUrls : [])].filter(
      (u): u is string => typeof u === 'string',
    )
    const n = clean.find((x) => urls.some((u) => u.includes(x)))
    if (n) (grouped[n] ??= []).push({ kind: 'guide-step', label: 'GUIDE PHOTO/VIDEO', ref: s.guide?.title ?? '', id: s.id })
  }
  for (const it of items) {
    const urls = Array.isArray(it.imageUrls) ? it.imageUrls : null
    const n = urls ? clean.find((x) => urls.some((u) => typeof u === 'string' && u.includes(x))) : undefined
    if (n) (grouped[n] ??= []).push({ kind: 'inventory', label: 'INVENTORY PHOTO', ref: it.name, id: it.id })
  }
  for (const m of menus) {
    const n = matchName(m.imageUrl)
    if (n) {
      (grouped[n] ??= []).push({ kind: 'menu', label: 'MENU PRODUCT PHOTO', ref: m.name, id: m.id })
      if (m.wooImageId) {
        (grouped[n] ??= []).push({ kind: 'woo-image', label: 'WOO PRODUCT IMAGE (ON WORDPRESS)', ref: m.name, id: m.id })
      }
    }
  }
  for (const b of breachNotices) {
    const urls = Array.isArray(b.attachmentUrls) ? b.attachmentUrls : null
    const n = urls
      ? clean.find((x) => urls.some((u) => typeof u === 'string' && u.includes(x)))
      : undefined
    if (n) {
      (grouped[n] ??= []).push({
        kind: 'breach-notice',
        label: 'BREACH NOTICE ATTACHMENT',
        ref: `${b.numberplate} ${b.breachDate.toISOString().slice(0, 10)}`,
        id: b.id,
      })
    }
  }
  for (const cert of supplierCertificates) {
    const n = cert.filePath ? clean.find((x) => cert.filePath!.endsWith(x)) : undefined
    if (n) {
      (grouped[n] ??= []).push({
        kind: 'supplier-certificate',
        label: 'SUPPLIER CERTIFICATE',
        ref: `${cert.supplier?.name || 'SUPPLIER REMOVED'} — ${cert.title}`,
        id: cert.id,
      })
    }
  }
  return grouped
}
