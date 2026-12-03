import type { Access } from 'payload'

/**
 * A user may only touch their own user record; admins may touch any.
 * Returns a where clause so list queries are filtered at the DB level.
 */
export const selfOrAdmin: Access = ({ req: { user } }) => {
  if (!user) return false
  if (user.roles?.includes('admin')) return true
  return { id: { equals: user.id } }
}
