import { describe, expect, it } from 'vitest'
import {
  EMPTY_EXPORT_ERROR,
  MAX_BACKUP_BYTES,
  MAX_BACKUP_ERROR_LENGTH,
  assertBackupNotEmpty,
  clampBackupBytes,
  isDumpableTable,
  isSafeSqlIdentifier,
  looksLikeSqlDump,
  safeUploadRelativePath,
  sanitiseBackupError,
} from './backup'

describe('assertBackupNotEmpty', () => {
  it('accepts an export with tables and rows', () => {
    expect(() => assertBackupNotEmpty({ tables: 3, rows: 10 })).not.toThrow()
  })

  it('rejects a database with no public tables', () => {
    expect(() => assertBackupNotEmpty({ tables: 0, rows: 0 })).toThrow(EMPTY_EXPORT_ERROR)
  })

  it('rejects an export with tables but zero rows', () => {
    expect(() => assertBackupNotEmpty({ tables: 12, rows: 0 })).toThrow(/EMPTY DATABASE EXPORT/)
  })
})

describe('isDumpableTable', () => {
  it('keeps application tables', () => {
    expect(isDumpableTable('Venue')).toBe(true)
    expect(isDumpableTable('BackupSettings')).toBe(true)
  })

  it('drops Prisma history and postgres internals', () => {
    expect(isDumpableTable('_prisma_migrations')).toBe(false)
    expect(isDumpableTable('pg_statistic')).toBe(false)
    expect(isDumpableTable('')).toBe(false)
  })
})

describe('safeUploadRelativePath', () => {
  it('normalises nested paths', () => {
    expect(safeUploadRelativePath('gift-cards/templates/card.pdf')).toBe('gift-cards/templates/card.pdf')
    expect(safeUploadRelativePath('gift-cards\\templates\\card.pdf')).toBe('gift-cards/templates/card.pdf')
    expect(safeUploadRelativePath('  photo.png  ')).toBe('photo.png')
  })

  it('rejects traversal, absolute and drive paths', () => {
    expect(safeUploadRelativePath('../escape.txt')).toBeNull()
    expect(safeUploadRelativePath('nested/../../escape.txt')).toBeNull()
    expect(safeUploadRelativePath('nested/..')).toBeNull()
    expect(safeUploadRelativePath('/leading/slash.png')).toBeNull()
    expect(safeUploadRelativePath('/etc/passwd')).toBeNull()
    expect(safeUploadRelativePath('C:\\Windows\\evil.txt')).toBeNull()
    expect(safeUploadRelativePath('C:/Windows/evil.txt')).toBeNull()
  })

  it('rejects the backups archive root and empty values', () => {
    expect(safeUploadRelativePath('backups/backup-2026.json')).toBeNull()
    expect(safeUploadRelativePath('backups')).toBeNull()
    expect(safeUploadRelativePath('')).toBeNull()
    expect(safeUploadRelativePath('   ')).toBeNull()
    expect(safeUploadRelativePath('a\0b.png')).toBeNull()
    expect(safeUploadRelativePath(42)).toBeNull()
  })

  it('rejects Windows reserved device names', () => {
    expect(safeUploadRelativePath('CON')).toBeNull()
    expect(safeUploadRelativePath('nul.txt')).toBeNull()
    expect(safeUploadRelativePath('CON.')).toBeNull()
    expect(safeUploadRelativePath('media/NUL')).toBeNull()
    expect(safeUploadRelativePath('media/nul. ')).toBeNull()
    expect(safeUploadRelativePath('media/COM1.png')).toBeNull()
    expect(safeUploadRelativePath('lpt9.log')).toBeNull()
    expect(safeUploadRelativePath('conin$/x.bin')).toBeNull()
    expect(safeUploadRelativePath('CONOUT$.log')).toBeNull()
    expect(safeUploadRelativePath('console.png')).toBe('console.png')
    expect(safeUploadRelativePath('auxiliary/notes.txt')).toBe('auxiliary/notes.txt')
    expect(safeUploadRelativePath('com10.png')).toBe('com10.png')
  })
})

describe('looksLikeSqlDump', () => {
  it('flags a .sql file regardless of content', () => {
    expect(looksLikeSqlDump('backup.SQL', '')).toBe(true)
    expect(looksLikeSqlDump('backup.sql', 'anything')).toBe(true)
  })

  it('flags a SQL body even without a .sql extension', () => {
    expect(looksLikeSqlDump('backup.txt', '-- pg_dump\nCREATE TABLE x (id text);')).toBe(true)
    expect(looksLikeSqlDump('backup.txt', 'SET statement_timeout = 0;')).toBe(true)
    expect(looksLikeSqlDump('backup.txt', 'CREATE TABLE "Venue" (id text);')).toBe(true)
  })

  it('never flags the JSON export, even when its data mentions SQL', () => {
    expect(looksLikeSqlDump('backup.json', '{"version":1,"data":{}}')).toBe(false)
    expect(looksLikeSqlDump('backup.json', '{ "data": { "Guide": [{ "body": "CREATE TABLE x" }] } }')).toBe(false)
    expect(looksLikeSqlDump('backup.json', '[{"body":"-- not a dump"}]')).toBe(false)
  })
})

describe('isSafeSqlIdentifier', () => {
  it('accepts plain table/column names', () => {
    expect(isSafeSqlIdentifier('Venue')).toBe(true)
    expect(isSafeSqlIdentifier('staff_availability')).toBe(true)
    expect(isSafeSqlIdentifier('_prisma_migrations')).toBe(true)
  })

  it('rejects anything that would break the quoted SQL', () => {
    expect(isSafeSqlIdentifier('Venue"; DROP TABLE "Staff')).toBe(false)
    expect(isSafeSqlIdentifier('has space')).toBe(false)
    expect(isSafeSqlIdentifier('9lives')).toBe(false)
    expect(isSafeSqlIdentifier('')).toBe(false)
  })
})

describe('clampBackupBytes', () => {
  it('keeps normal archive sizes', () => {
    expect(clampBackupBytes(0)).toBe(0)
    expect(clampBackupBytes(2048)).toBe(2048)
    expect(clampBackupBytes(1234.9)).toBe(1234)
  })

  it('clamps a >2 GB archive so the OK update cannot overflow INTEGER', () => {
    expect(clampBackupBytes(MAX_BACKUP_BYTES + 1)).toBe(MAX_BACKUP_BYTES)
    expect(clampBackupBytes(5_000_000_000)).toBe(2_147_483_647)
    expect(clampBackupBytes(Number.POSITIVE_INFINITY)).toBe(0)
    expect(clampBackupBytes(-5)).toBe(0)
  })
})

describe('sanitiseBackupError', () => {
  it('keeps a short readable error on one line', () => {
    expect(sanitiseBackupError(new Error('ENOSPC: no space left on device'))).toBe(
      'ENOSPC: no space left on device',
    )
    expect(sanitiseBackupError(new Error('line one\nline two'))).toBe('line one line two')
    expect(sanitiseBackupError('plain string')).toBe('plain string')
  })

  it('redacts database URLs and key=value secrets', () => {
    expect(
      sanitiseBackupError(
        new Error('connect failed postgresql://admin:supersecret@db:5432/hospo?sslmode=disable refused'),
      ),
    ).toBe('connect failed [REDACTED DATABASE URL] refused')
    expect(sanitiseBackupError('password=hunter2 token=abc123 api_key=zzz')).toBe(
      'password=[REDACTED] token=[REDACTED] api_key=[REDACTED]',
    )
  })

  it('truncates a long message and never returns an empty string', () => {
    const long = sanitiseBackupError(new Error('x'.repeat(MAX_BACKUP_ERROR_LENGTH * 2)))
    expect(long).toHaveLength(MAX_BACKUP_ERROR_LENGTH)
    expect(long.endsWith('…')).toBe(true)
    expect(sanitiseBackupError(new Error('   '))).toBe('UNKNOWN ERROR')
    expect(sanitiseBackupError({ weird: true })).toBe('UNKNOWN ERROR')
  })
})
