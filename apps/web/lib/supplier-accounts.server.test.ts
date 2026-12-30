import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    supplier: { findFirst: vi.fn() },
    supplierOrderingAccount: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    supplierCredentialReveal: { create: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { encryptSecret, decryptSecret } from './secret-encryption.server'
import {
  createSupplierAccount,
  listSupplierAccounts,
  revealSupplierAccountPassword,
  softDeleteSupplierAccount,
  updateSupplierAccount,
} from './supplier-accounts.server'

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'a1',
    supplierId: 's1',
    label: 'BIDFOOD PORTAL',
    url: 'https://portal.example.com',
    username: 'jane',
    passwordEncrypted: encryptSecret('s3cret'),
    notes: 'ACCOUNT 123',
    sortOrder: 0,
    ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.supplier.findFirst.mockResolvedValue({ id: 's1' })
  prisma.supplierOrderingAccount.findFirst.mockResolvedValue(null)
  prisma.supplierCredentialReveal.create.mockResolvedValue({ id: 'r1' })
})

describe('supplier ordering accounts server (#679)', () => {
  it('encrypts a password at rest on create and never returns the envelope/plaintext', async () => {
    prisma.supplierOrderingAccount.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'a1',
      supplierId: data.supplierId,
      label: data.label,
      url: data.url,
      username: data.username,
      passwordEncrypted: data.passwordEncrypted,
      notes: data.notes,
      sortOrder: data.sortOrder,
    }))

    const result = await createSupplierAccount({
      venueId: 'v1',
      canSeeCredentials: true,
      input: {
        supplierId: 's1',
        label: ' bidfood portal ',
        url: 'https://portal.example.com',
        username: ' jane ',
        password: '  p@ss  ',
        notes: ' account 123 ',
      },
    })

    expect(result.ok).toBe(true)
    const data = prisma.supplierOrderingAccount.create.mock.calls[0][0].data
    expect(data.passwordEncrypted).toMatch(/^v1:/)
    expect(data.passwordEncrypted).not.toContain('p@ss')
    expect(decryptSecret(data.passwordEncrypted)).toBe('  p@ss  ')
    expect(data).toMatchObject({
      venueId: 'v1',
      supplierId: 's1',
      label: 'BIDFOOD PORTAL',
      username: 'jane',
      notes: 'account 123',
      sortOrder: 0,
    })
    if (!result.ok) throw new Error('expected ok')
    expect(result.account).toMatchObject({
      id: 'a1',
      supplierId: 's1',
      label: 'BIDFOOD PORTAL',
      url: 'https://portal.example.com',
      username: 'jane',
      notes: 'account 123',
      hasUsername: true,
      hasPassword: true,
    })
    expect(JSON.stringify(result.account)).not.toContain('passwordEncrypted')
    expect(JSON.stringify(result.account)).not.toContain('v1:')
    expect(JSON.stringify(result.account)).not.toContain('p@ss')
  })

  it('auto-appends sortOrder (max + 1) when omitted and stores null password when blank', async () => {
    prisma.supplierOrderingAccount.findFirst.mockResolvedValue({ sortOrder: 2 })
    prisma.supplierOrderingAccount.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'a2',
      supplierId: data.supplierId,
      label: data.label,
      url: data.url,
      username: data.username,
      passwordEncrypted: data.passwordEncrypted,
      notes: data.notes,
      sortOrder: data.sortOrder,
    }))

    const result = await createSupplierAccount({
      venueId: 'v1',
      canSeeCredentials: false,
      input: { supplierId: 's1', label: 'KONVOY', password: '' },
    })
    expect(result.ok).toBe(true)
    const data = prisma.supplierOrderingAccount.create.mock.calls[0][0].data
    expect(data.sortOrder).toBe(3)
    expect(data.passwordEncrypted).toBeNull()
    if (!result.ok) throw new Error('expected ok')
    expect(result.account).toEqual({
      id: 'a2',
      supplierId: 's1',
      label: 'KONVOY',
      sortOrder: 3,
      hasUsername: false,
      hasPassword: false,
    })
  })

  it('rejects invalid create input or a supplier outside the venue before writing', async () => {
    expect(
      (
        await createSupplierAccount({
          venueId: 'v1',
          canSeeCredentials: true,
          input: { supplierId: 's1', label: '', url: 'https://x.test' },
        })
      ).ok,
    ).toBe(false)
    expect(prisma.supplierOrderingAccount.create).not.toHaveBeenCalled()

    prisma.supplier.findFirst.mockResolvedValue(null)
    const missing = await createSupplierAccount({
      venueId: 'v1',
      canSeeCredentials: true,
      input: { supplierId: 's-other', label: 'X' },
    })
    expect(missing).toEqual({ ok: false, status: 404, error: 'SUPPLIER NOT FOUND' })
    expect(prisma.supplier.findFirst).toHaveBeenCalledWith({
      where: { id: 's-other', venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
  })

  it('lists metadata only without credentials permission and strips the envelope/url/username/notes', async () => {
    prisma.supplierOrderingAccount.findMany.mockResolvedValue([row()])

    const limited = await listSupplierAccounts({
      venueId: 'v1',
      supplierId: 's1',
      canSeeCredentials: false,
    })
    expect(limited.ok).toBe(true)
    if (!limited.ok) throw new Error('expected ok')
    expect(limited.items).toEqual([
      {
        id: 'a1',
        supplierId: 's1',
        label: 'BIDFOOD PORTAL',
        sortOrder: 0,
        hasUsername: true,
        hasPassword: true,
      },
    ])
    const limitedJson = JSON.stringify(limited.items)
    expect(limitedJson).not.toContain('passwordEncrypted')
    expect(limitedJson).not.toContain('v1:')
    expect(limitedJson).not.toContain('portal.example.com')
    expect(limitedJson).not.toContain('jane')
    expect(limitedJson).not.toContain('ACCOUNT 123')
    expect(prisma.supplierOrderingAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null, supplier: { deletedAt: null }, supplierId: 's1' },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      }),
    )

    const full = await listSupplierAccounts({
      venueId: 'v1',
      supplierId: 's1',
      canSeeCredentials: true,
    })
    expect(full.ok).toBe(true)
    if (!full.ok) throw new Error('expected ok')
    expect(full.items[0]).toMatchObject({
      url: 'https://portal.example.com',
      username: 'jane',
      notes: 'ACCOUNT 123',
      hasPassword: true,
    })
    const fullJson = JSON.stringify(full.items)
    expect(fullJson).not.toContain('passwordEncrypted')
    expect(fullJson).not.toContain('v1:')
    expect(fullJson).not.toContain('s3cret')
  })

  it('404s when listing accounts for a missing or soft-deleted supplier', async () => {
    prisma.supplier.findFirst.mockResolvedValue(null)
    const result = await listSupplierAccounts({
      venueId: 'v1',
      supplierId: 's-gone',
      canSeeCredentials: true,
    })
    expect(result).toEqual({ ok: false, status: 404, error: 'SUPPLIER NOT FOUND' })
    expect(prisma.supplierOrderingAccount.findMany).not.toHaveBeenCalled()
  })

  it('keeps the existing envelope when PUT omits or blanks the password', async () => {
    const existing = row()
    prisma.supplierOrderingAccount.findFirst.mockResolvedValue({ id: 'a1' })
    prisma.supplierOrderingAccount.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...existing, ...data }),
    )

    const omitted = await updateSupplierAccount({
      id: 'a1',
      venueId: 'v1',
      input: { label: 'new label' },
      canSeeCredentials: true,
    })
    expect(omitted.ok).toBe(true)
    expect(prisma.supplierOrderingAccount.update.mock.calls[0][0].data).toEqual({
      label: 'NEW LABEL',
    })

    const blank = await updateSupplierAccount({
      id: 'a1',
      venueId: 'v1',
      input: { password: '' },
      canSeeCredentials: true,
    })
    expect(blank.ok).toBe(true)
    expect(prisma.supplierOrderingAccount.update.mock.calls[1][0].data).toEqual({})

    const nulled = await updateSupplierAccount({
      id: 'a1',
      venueId: 'v1',
      input: { password: null },
      canSeeCredentials: true,
    })
    expect(nulled.ok).toBe(true)
    expect(prisma.supplierOrderingAccount.update.mock.calls[2][0].data).toEqual({})
  })

  it('re-encrypts a new non-empty password on PUT and honours explicit clearPassword', async () => {
    const existing = row()
    prisma.supplierOrderingAccount.findFirst.mockResolvedValue({ id: 'a1' })
    prisma.supplierOrderingAccount.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...existing, ...data }),
    )

    const changed = await updateSupplierAccount({
      id: 'a1',
      venueId: 'v1',
      input: { password: 'new-secret', clearPassword: false },
      canSeeCredentials: false,
    })
    expect(changed.ok).toBe(true)
    const changedData = prisma.supplierOrderingAccount.update.mock.calls[0][0].data
    expect(changedData.passwordEncrypted).toMatch(/^v1:/)
    expect(changedData.passwordEncrypted).not.toContain('new-secret')
    expect(decryptSecret(changedData.passwordEncrypted)).toBe('new-secret')

    const cleared = await updateSupplierAccount({
      id: 'a1',
      venueId: 'v1',
      input: { clearPassword: true },
      canSeeCredentials: true,
    })
    expect(cleared.ok).toBe(true)
    expect(prisma.supplierOrderingAccount.update.mock.calls[1][0].data).toEqual({
      passwordEncrypted: null,
    })
  })

  it('rejects PUT with both a new password and clearPassword, and 404s unknown accounts', async () => {
    prisma.supplierOrderingAccount.findFirst.mockResolvedValue({ id: 'a1' })
    const both = await updateSupplierAccount({
      id: 'a1',
      venueId: 'v1',
      input: { password: 'new-secret', clearPassword: true },
      canSeeCredentials: true,
    })
    expect(both).toEqual({
      ok: false,
      status: 400,
      error: 'CANNOT SET AND CLEAR THE PASSWORD AT THE SAME TIME',
    })
    expect(prisma.supplierOrderingAccount.update).not.toHaveBeenCalled()

    prisma.supplierOrderingAccount.findFirst.mockResolvedValue(null)
    const missing = await updateSupplierAccount({
      id: 'gone',
      venueId: 'v1',
      input: { label: 'X' },
      canSeeCredentials: true,
    })
    expect(missing).toEqual({ ok: false, status: 404, error: 'ACCOUNT NOT FOUND' })
  })

  it('reveals a password only after writing an audit row with no secret in it', async () => {
    const envelope = encryptSecret('s3cret')
    prisma.supplierOrderingAccount.findFirst.mockResolvedValue({
      id: 'a1',
      venueId: 'v1',
      supplierId: 's1',
      passwordEncrypted: envelope,
    })

    const result = await revealSupplierAccountPassword({
      id: 'a1',
      venueId: 'v1',
      actorId: 'u1',
    })
    expect(result).toEqual({ ok: true, password: 's3cret' })
    expect(prisma.supplierCredentialReveal.create).toHaveBeenCalledWith({
      data: { venueId: 'v1', accountId: 'a1', supplierId: 's1', actorId: 'u1' },
    })
    const auditJson = JSON.stringify(prisma.supplierCredentialReveal.create.mock.calls[0][0])
    expect(auditJson).not.toContain('s3cret')
    expect(auditJson).not.toContain(envelope)
    expect(prisma.supplierOrderingAccount.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'a1',
        venueId: 'v1',
        deletedAt: null,
        supplier: { deletedAt: null },
      },
      select: { id: true, venueId: true, supplierId: true, passwordEncrypted: true },
    })
  })

  it('reveal returns 404 when unset and 409 when the envelope cannot be decrypted', async () => {
    prisma.supplierOrderingAccount.findFirst.mockResolvedValue({
      id: 'a1',
      venueId: 'v1',
      supplierId: null,
      passwordEncrypted: null,
    })
    const unset = await revealSupplierAccountPassword({ id: 'a1', venueId: 'v1', actorId: 'u1' })
    expect(unset).toEqual({ ok: false, status: 404, error: 'NO PASSWORD SET' })
    expect(prisma.supplierCredentialReveal.create).not.toHaveBeenCalled()

    const valid = encryptSecret('s3cret')
    const tampered = `${valid.slice(0, -2)}xx`
    prisma.supplierOrderingAccount.findFirst.mockResolvedValue({
      id: 'a1',
      venueId: 'v1',
      supplierId: 's1',
      passwordEncrypted: tampered,
    })
    const bad = await revealSupplierAccountPassword({ id: 'a1', venueId: 'v1', actorId: 'u1' })
    expect(bad).toEqual({
      ok: false,
      status: 409,
      error: 'PASSWORD CANNOT BE REVEALED — RE-ENTER IT',
    })
    expect(prisma.supplierCredentialReveal.create).not.toHaveBeenCalled()
  })

  it('fails closed when the reveal audit insert fails', async () => {
    prisma.supplierOrderingAccount.findFirst.mockResolvedValue({
      id: 'a1',
      venueId: 'v1',
      supplierId: 's1',
      passwordEncrypted: encryptSecret('s3cret'),
    })
    prisma.supplierCredentialReveal.create.mockRejectedValue(new Error('db down'))
    const result = await revealSupplierAccountPassword({ id: 'a1', venueId: 'v1', actorId: 'u1' })
    expect(result).toEqual({
      ok: false,
      status: 500,
      error: 'CREDENTIAL REVEAL COULD NOT BE AUDITED',
    })
  })

  it('soft-deletes an account and 404s when already deleted/missing', async () => {
    prisma.supplierOrderingAccount.updateMany.mockResolvedValue({ count: 1 })
    expect(await softDeleteSupplierAccount({ id: 'a1', venueId: 'v1' })).toEqual({ ok: true })
    expect(prisma.supplierOrderingAccount.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'a1',
        venueId: 'v1',
        deletedAt: null,
        supplier: { deletedAt: null },
      },
      data: { deletedAt: expect.any(Date) },
    })

    prisma.supplierOrderingAccount.updateMany.mockResolvedValue({ count: 0 })
    expect(await softDeleteSupplierAccount({ id: 'gone', venueId: 'v1' })).toEqual({
      ok: false,
      status: 404,
      error: 'ACCOUNT NOT FOUND',
    })
  })
})
