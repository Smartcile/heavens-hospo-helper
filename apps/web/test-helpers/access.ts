// Shared test helpers for the #631 access-role model. Tests used to stub
// `Staff.role` / `restricted` / `permissions`; the resolver now reads the live
// Access Role assignments, so these helpers build that shape.

import { allPermissionKeys } from '@/lib/permissions/registry'

export const ALL_ADMIN_PERMISSION_KEYS = allPermissionKeys()

export function mockStaffWithAccess(
  permissionKeys: readonly string[] = ALL_ADMIN_PERMISSION_KEYS,
): {
  isActive: boolean
  deletedAt: null
  accessRoles: Array<{
    deletedAt: null
    role: {
      deletedAt: null
      isActive: boolean
      permissions: Array<{ permissionKey: string }>
    }
  }>
} {
  return {
    isActive: true,
    deletedAt: null,
    accessRoles:
      permissionKeys.length > 0
        ? [
            {
              deletedAt: null,
              role: {
                deletedAt: null,
                isActive: true,
                permissions: permissionKeys.map((permissionKey) => ({ permissionKey })),
              },
            },
          ]
        : [],
  }
}

export function mockStaffWithPermissionRows(
  rows: readonly { permissionKey: string }[],
) {
  return mockStaffWithAccess(rows.map((row) => row.permissionKey))
}

export function mockFullStaffAccess() {
  return mockStaffWithAccess(ALL_ADMIN_PERMISSION_KEYS)
}

export function mockNoStaffAccess() {
  return mockStaffWithAccess([])
}
