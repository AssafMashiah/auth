export interface ProjectSummary {
  id: string;
  name: string;
  description?: string | null;
}

/** A customer of the service, as GET /api/admin/tenants lists it. */
export interface Tenant {
  id: string;
  name: string;
  enabled: boolean;
  maxProjects: number;
  projects: number;
  admins: number;
}

export type Role = 'viewer' | 'admin' | 'super_admin';

const RANK: Record<string, number> = { viewer: 0, admin: 1, super_admin: 2 };

/** Whether a role may do what needs at least `needs`. The API decides. This only hides what it would refuse. */
export function allowed(role: string | undefined, needs: Role = 'viewer'): boolean {
  return !role || (RANK[role] ?? 0) >= RANK[needs];
}

/** The role that counts on a project. An admin of a tenant is in charge of every project they see. */
export function roleOnProjects({ role, tenant }: { role?: string; tenant?: object | null }): string | undefined {
  return tenant && role === 'admin' ? 'super_admin' : role;
}

export const PROJECT_TABS: ReadonlyArray<{ id: string; label: string; needs?: Role }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'users', label: 'Users' },
  { id: 'templates', label: 'Email templates', needs: 'admin' },
  { id: 'providers', label: 'Sign-in providers', needs: 'admin' },
  { id: 'audit', label: 'Audit log', needs: 'admin' },
];

/** What the database stores as `audit_logs.event_type`. */
export const EVENT_TYPES = [
  'user_created', 'user_login', 'user_logout', 'user_deleted',
  'password_changed', 'password_reset_requested', 'password_reset_completed',
  'email_verified', 'email_confirmation_requested', 'email_confirmed', 'email_confirmation_failed',
  'email_change_requested', 'email_changed', 'account_event_email',
  'oauth_linked', 'oauth_unlinked', 'apple_grant_ended', 'apple_grant_not_ended',
  'oauth_provider_added', 'oauth_provider_updated', 'oauth_provider_removed',
  'admin_action', 'project_created', 'project_updated', 'project_deleted',
  'suspicious_activity', 'rate_limit_triggered', 'account_locked',
  'supabase_import_started', 'supabase_import_completed', 'supabase_import_failed', 'supabase_import_batch_failed',
] as const;

export function projectPath(id: string, tab = 'overview'): string {
  return `/dashboard/projects/${id}${tab === 'overview' ? '' : `/${tab}`}`;
}

/** Where the admin opens: the first project, or null when there is none yet. */
export function landingPath(projects: ProjectSummary[]): string | null {
  return projects[0] ? projectPath(projects[0].id) : null;
}

export function matchProjects<T extends ProjectSummary>(projects: T[], query: string): T[] {
  const wanted = query.trim().toLowerCase();
  return projects.filter((p) => `${p.name}\n${p.description ?? ''}`.toLowerCase().includes(wanted));
}

/** The fields of `after` that differ from `before`. */
export function changedFields<T extends object>(before: T, after: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(after).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key as keyof T])),
  ) as Partial<T>;
}

/** `password_reset` to `Password reset`. */
export function humanize(name: string): string {
  if (name === 'otp') return 'One-time code';
  const words = name.replace(/_/g, ' ').replace(/\boauth\b/, 'OAuth');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A time from the API. The database writes UTC without saying so, which a browser reads as local time. */
export function storedTime(value: string): Date {
  return new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value) ? `${value.replace(' ', 'T')}Z` : value);
}

export function initials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0] ?? '').join('').toUpperCase() || '?';
}

/** The values of a textarea that takes one per line. */
export function lines(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean);
}
