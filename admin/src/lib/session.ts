import { allowed, type Role } from './ui-logic';

export interface StoredAdmin {
  id?: string;
  email?: string;
  displayName?: string;
  role?: string;
}

/** Who signed in, as this browser remembers it. The API decides what they may do. */
export function storedAdmin(): StoredAdmin {
  try {
    return JSON.parse(localStorage.getItem('admin_user') ?? '{}') ?? {};
  } catch {
    return {};
  }
}

/** Whether the admin who is signed in may do what needs at least this role. */
export const may = (needs?: Role) => allowed(storedAdmin().role, needs);
