import 'next-auth'
import 'next-auth/jwt'

declare module 'next-auth' {
  interface User {
    venueId: string
    defaultVenueId: string | undefined
    venueIsDemo: boolean
    availableVenueIds: string[]
    hasAdminAccess: boolean
    systemAccess: boolean
  }

  interface Session {
    user: {
      id: string
      name: string
      email: string
      venueId: string
      defaultVenueId: string | undefined
      venueIsDemo: boolean
      availableVenueIds: string[]
      hasAdminAccess: boolean
      systemAccess: boolean
    }
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    id: string
    venueId: string
    defaultVenueId: string | undefined
    venueIsDemo: boolean
    availableVenueIds: string[]
    hasAdminAccess: boolean
    systemAccess: boolean
  }
}
