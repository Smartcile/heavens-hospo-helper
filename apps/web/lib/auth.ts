import { NextAuthOptions } from 'next-auth'
import CredentialsProvider from 'next-auth/providers/credentials'
import bcrypt from 'bcryptjs'
import { prisma } from '@hospo-ops/db'

export const authOptions: NextAuthOptions = {
  session: {
    strategy: 'jwt',
    maxAge: 8 * 60 * 60, // 8 hours
  },
  pages: {
    signIn: '/',
  },
  providers: [
    CredentialsProvider({
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) return null

        // #631: admin-panel login requires a live Access Role assignment at a
        // live venue — the legacy Staff.role is no longer consulted.
        const staff = await prisma.staff.findFirst({
          where: {
            email: credentials.email.toLowerCase().trim(),
            deletedAt: null,
            isActive: true,
            accessRoles: {
              some: {
                deletedAt: null,
                role: { deletedAt: null, isActive: true },
                venue: { deletedAt: null },
              },
            },
          },
          include: {
            venue: { select: { isDemo: true, isActive: true } },
            accessRoles: {
              where: { deletedAt: null, role: { deletedAt: null, isActive: true }, venue: { deletedAt: null } },
              select: {
                venueId: true,
                venue: { select: { isDemo: true, isActive: true } },
                role: {
                  select: {
                    permissions: { select: { permissionKey: true } },
                  },
                },
              },
            },
          },
        })

        if (!staff?.password) return null

        const isValid = await bcrypt.compare(credentials.password, staff.password)
        if (!isValid) return null

        // A disabled demo venue stays accessible only to roles that manage the
        // demo/system settings; every other venue must be active.
        const liveAssignments = (staff.accessRoles ?? []).filter((assignment) => {
          const venue = assignment.venue
          if (!venue) return false
          if (!venue.isActive) {
            return venue.isDemo
              ? (assignment.role.permissions ?? []).some(
                  (permission) => permission.permissionKey === 'settings.system.manage',
                )
              : false
          }
          return true
        })
        const roleVenueIds = [
          ...new Set(
            liveAssignments
              .map((assignment) => assignment.venueId)
              .filter((id): id is string => typeof id === 'string' && id.trim() !== ''),
          ),
        ]

        if (roleVenueIds.length === 0) return null

        // Home venue first when it is one of the role venues, so single-venue
        // consumers keep using the person's own venue.
        const availableVenueIds = roleVenueIds.includes(staff.venueId)
          ? [staff.venueId, ...roleVenueIds.filter((id) => id !== staff.venueId)]
          : roleVenueIds
        const systemAccess = liveAssignments.some((assignment) =>
          (assignment.role.permissions ?? []).some(
            (permission) => permission.permissionKey === 'settings.system.manage',
          ),
        )

        return {
          id: staff.id,
          name: `${staff.firstName} ${staff.lastName}`,
          email: staff.email ?? credentials.email,
          venueId: availableVenueIds[0],
          defaultVenueId:
            staff.defaultVenueId && availableVenueIds.includes(staff.defaultVenueId)
              ? staff.defaultVenueId
              : undefined,
          venueIsDemo: staff.venue.isDemo,
          availableVenueIds,
          hasAdminAccess: true,
          systemAccess,
        }
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id
        token.venueId = user.venueId
        token.defaultVenueId = user.defaultVenueId
        token.venueIsDemo = user.venueIsDemo
        token.availableVenueIds = user.availableVenueIds
        token.hasAdminAccess = user.hasAdminAccess
        token.systemAccess = user.systemAccess
      }
      return token
    },
    async session({ session, token }) {
      if (token) {
        session.user.id = token.id as string
        session.user.venueId = token.venueId as string
        session.user.defaultVenueId = (token.defaultVenueId as string) ?? undefined
        session.user.venueIsDemo = (token.venueIsDemo as boolean) ?? false
        session.user.availableVenueIds = (token.availableVenueIds as string[]) ?? []
        session.user.hasAdminAccess = (token.hasAdminAccess as boolean) ?? false
        session.user.systemAccess = (token.systemAccess as boolean) ?? false
      }
      return session
    },
  },
}
