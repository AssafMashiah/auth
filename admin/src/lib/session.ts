import { allowed, roleOnProjects, type Role } from './ui-logic';

export interface StoredAdmin {
  id?: string;
  email?: string;
  displayName?: string;
  role?: string;
  /** The customer they belong to. Nothing for an admin of the service itself. */
  tenant?: { id: string; name: string; maxProjects: number } | null;
}

/** Who signed in, as this browser remembers it. The API decides what they may do. */
export function storedAdmin(): StoredAdmin {
  try {
    return JSON.parse(localStorage.getItem('admin_user') ?? '{}') ?? {};
  } catch {
    return {};
  }
}

/** Whether the admin who is signed in may do what needs at least this role, on the projects they see. */
export const may = (needs?: Role) => allowed(roleOnProjects(storedAdmin()), needs);

/** The same for what is about the whole service, which an admin of a tenant never sees. */
export const mayOnService = (needs?: Role) => !storedAdmin().tenant && allowed(storedAdmin().role, needs);
