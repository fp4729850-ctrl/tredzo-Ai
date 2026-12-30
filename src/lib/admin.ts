export const ADMIN_EMAILS = ['hemingpatel355@gmail.com'];

export function isAdminAccount(
  profile: { role?: string | null; email?: string | null } | null | undefined,
): boolean {
  if (!profile) return false;
  if (profile.role === 'admin') return true;
  const email = (profile.email ?? '').trim().toLowerCase();
  return email !== '' && ADMIN_EMAILS.includes(email);
}
