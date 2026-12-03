import type { Access } from 'payload'

/**
 * Drafts are for admins only; everyone else (signed in or not) sees published documents.
 * Sign-up is public, so "signed in" must not be treated as "may see drafts".
 */
export const adminOrPublished: Access = ({ req: { user } }) => {
  if (user?.roles?.includes('admin')) return true

  return {
    _status: {
      equals: 'published',
    },
  }
}
