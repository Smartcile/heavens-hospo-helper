// Server half of supplier ordering accounts (#679). Prisma + encryption only —
// never imported by a client component. Passwords are write-only: stored as an
// AES-256-GCM envelope (`encryptSecret`) and returned only by the audited
// reveal helper. List/write payloads expose `hasPassword` at most and never
// select/return the envelope or plaintext.

import { prisma } from '@hospo-ops/db'
import { decryptSecret, encryptSecret } from '@/lib/secret-encryption.server'
import {
  normaliseSupplierAccountCreateInput,
  normaliseSupplierAccountUpdateInput,
  type SupplierOrderingAccountPayload,
} from './supplier-accounts'

export type SupplierAccountFailure = { ok: false; status: number; error: string }

const ACCOUNT_SELECT = {
  id: true,
  supplierId: true,
  label: true,
  url: true,
  username: true,
  passwordEncrypted: true,
  notes: true,
  sortOrder: true,
} as const

interface AccountRow {
  id: string
  supplierId: string
  label: string
  url: string | null
  username: string | null
  passwordEncrypted: string | null
  notes: string | null
  sortOrder: number
}

/** Strip the encrypted envelope; expose credential fields only when permitted. */
export function toSupplierAccountPayload(
  row: AccountRow,
  canSeeCredentials: boolean,
): SupplierOrderingAccountPayload {
  const base = {
    id: row.id,
    supplierId: row.supplierId,
    label: row.label,
    sortOrder: row.sortOrder,
    hasUsername: Boolean(row.username && row.username.trim()),
    hasPassword: Boolean(row.passwordEncrypted),
  }
  if (!canSeeCredentials) return base
  return {
    ...base,
    url: row.url,
    username: row.username,
    notes: row.notes,
  }
}

async function liveSupplierAtVenue(
  supplierId: string,
  venueId: string,
): Promise<{ id: string } | null> {
  return prisma.supplier.findFirst({
    where: { id: supplierId, venueId, deletedAt: null },
    select: { id: true },
  })
}

export async function listSupplierAccounts(args: {
  venueId: string
  supplierId?: string
  canSeeCredentials: boolean
}): Promise<
  { ok: true; items: SupplierOrderingAccountPayload[] } | SupplierAccountFailure
> {
  if (args.supplierId) {
    if (!(await liveSupplierAtVenue(args.supplierId, args.venueId))) {
      return { ok: false, status: 404, error: 'SUPPLIER NOT FOUND' }
    }
  }
  const rows = await prisma.supplierOrderingAccount.findMany({
    where: {
      venueId: args.venueId,
      deletedAt: null,
      supplier: { deletedAt: null },
      ...(args.supplierId ? { supplierId: args.supplierId } : {}),
    },
    select: ACCOUNT_SELECT,
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    take: 500,
  })
  return {
    ok: true,
    items: rows.map((row) => toSupplierAccountPayload(row, args.canSeeCredentials)),
  }
}

export async function createSupplierAccount(args: {
  venueId: string
  input: unknown
  canSeeCredentials: boolean
}): Promise<{ ok: true; account: SupplierOrderingAccountPayload } | SupplierAccountFailure> {
  const parsed = normaliseSupplierAccountCreateInput(args.input)
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error }
  const v = parsed.value

  if (!(await liveSupplierAtVenue(v.supplierId, args.venueId))) {
    return { ok: false, status: 404, error: 'SUPPLIER NOT FOUND' }
  }

  let sortOrder = v.sortOrder
  if (sortOrder === null) {
    const last = await prisma.supplierOrderingAccount.findFirst({
      where: { venueId: args.venueId, supplierId: v.supplierId, deletedAt: null },
      orderBy: { sortOrder: 'desc' },
      select: { sortOrder: true },
    })
    sortOrder = last ? last.sortOrder + 1 : 0
  }

  const created = await prisma.supplierOrderingAccount.create({
    data: {
      venueId: args.venueId,
      supplierId: v.supplierId,
      label: v.label,
      url: v.url,
      username: v.username,
      passwordEncrypted: v.password ? encryptSecret(v.password) : null,
      notes: v.notes,
      sortOrder,
    },
    select: ACCOUNT_SELECT,
  })
  return { ok: true, account: toSupplierAccountPayload(created, args.canSeeCredentials) }
}

export async function updateSupplierAccount(args: {
  id: string
  venueId: string
  input: unknown
  canSeeCredentials: boolean
}): Promise<{ ok: true; account: SupplierOrderingAccountPayload } | SupplierAccountFailure> {
  const existing = await prisma.supplierOrderingAccount.findFirst({
    where: {
      id: args.id,
      venueId: args.venueId,
      deletedAt: null,
      supplier: { deletedAt: null },
    },
    select: { id: true },
  })
  if (!existing) return { ok: false, status: 404, error: 'ACCOUNT NOT FOUND' }

  const parsed = normaliseSupplierAccountUpdateInput(args.input)
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error }
  const v = parsed.value

  const data: {
    label?: string
    url?: string | null
    username?: string | null
    notes?: string | null
    passwordEncrypted?: string | null
    sortOrder?: number
  } = {}
  if (v.label !== undefined) data.label = v.label
  if (v.url !== undefined) data.url = v.url
  if (v.username !== undefined) data.username = v.username
  if (v.notes !== undefined) data.notes = v.notes
  if (v.sortOrder !== undefined) data.sortOrder = v.sortOrder

  if (v.clearPassword) {
    data.passwordEncrypted = null
  } else if (v.password) {
    data.passwordEncrypted = encryptSecret(v.password)
  }

  const updated = await prisma.supplierOrderingAccount.update({
    where: { id: existing.id },
    data,
    select: ACCOUNT_SELECT,
  })
  return { ok: true, account: toSupplierAccountPayload(updated, args.canSeeCredentials) }
}

export async function softDeleteSupplierAccount(args: {
  id: string
  venueId: string
}): Promise<{ ok: true } | SupplierAccountFailure> {
  const result = await prisma.supplierOrderingAccount.updateMany({
    where: {
      id: args.id,
      venueId: args.venueId,
      deletedAt: null,
      supplier: { deletedAt: null },
    },
    data: { deletedAt: new Date() },
  })
  if (result.count === 0) return { ok: false, status: 404, error: 'ACCOUNT NOT FOUND' }
  return { ok: true }
}

/**
 * Decrypt one live account's password and write the append-only reveal audit
 * row BEFORE returning. Fail-closed on audit failure; never logs the secret.
 */
export async function revealSupplierAccountPassword(args: {
  id: string
  venueId: string
  actorId: string
}): Promise<{ ok: true; password: string } | SupplierAccountFailure> {
  const row = await prisma.supplierOrderingAccount.findFirst({
    where: {
      id: args.id,
      venueId: args.venueId,
      deletedAt: null,
      supplier: { deletedAt: null },
    },
    select: { id: true, venueId: true, supplierId: true, passwordEncrypted: true },
  })
  if (!row) return { ok: false, status: 404, error: 'ACCOUNT NOT FOUND' }
  if (!row.passwordEncrypted) return { ok: false, status: 404, error: 'NO PASSWORD SET' }

  const password = decryptSecret(row.passwordEncrypted)
  if (password === null || password === '') {
    return { ok: false, status: 409, error: 'PASSWORD CANNOT BE REVEALED — RE-ENTER IT' }
  }

  try {
    await prisma.supplierCredentialReveal.create({
      data: {
        venueId: row.venueId,
        accountId: row.id,
        supplierId: row.supplierId,
        actorId: args.actorId,
      },
    })
  } catch {
    return { ok: false, status: 500, error: 'CREDENTIAL REVEAL COULD NOT BE AUDITED' }
  }
  return { ok: true, password }
}
