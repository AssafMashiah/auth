import { Building2, ChevronDown, Code2, Folder, KeyRound, LogOut, Plus, ScrollText, Settings, ShieldCheck, type LucideIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { may, mayOnService, type StoredAdmin } from '../lib/session';
import type { Project } from '../lib/shell';
import { humanize, initials, matchProjects, projectPath, type Role } from '../lib/ui-logic';
import { Brand, cn } from './ui';

const OPEN_KEY = 'auth-projects-open';
/** With more projects than this, the list gets a search box. */
const SEARCH_FROM = 8;

interface Place {
  to: string;
  label: string;
  short: string;
  icon: LucideIcon;
  needs?: Role;
  /** About the whole service, so not for an admin of a tenant. */
  service?: boolean;
}

export const maySee = ({ needs, service }: Place) => (service ? mayOnService : may)(needs);

export const PLACES: Place[] = [
  { to: '/dashboard/tenants', label: 'Tenants', short: 'Tenants', icon: Building2, needs: 'super_admin', service: true },
  { to: '/dashboard/admin-users', label: 'Admins', short: 'Admins', icon: ShieldCheck, needs: 'super_admin', service: true },
  { to: '/dashboard/audit-logs', label: 'Audit log', short: 'Log', icon: ScrollText, needs: 'admin' },
  { to: '/dashboard/api-tokens', label: 'API tokens', short: 'Tokens', icon: KeyRound },
  { to: '/dashboard/api-docs', label: 'API docs', short: 'API', icon: Code2 },
];

export const SETTINGS: Place = { to: '/dashboard/settings', label: 'Settings', short: 'Settings', icon: Settings, needs: 'admin', service: true };

const row = 'flex w-full items-center gap-3 rounded px-3 py-2 text-left text-sm transition-colors';
const quiet = 'text-muted hover:bg-fg-soft hover:text-fg';
const current = 'bg-accent-soft font-medium text-accent';

interface SidebarProps {
  projects: Project[];
  loading: boolean;
  admin: StoredAdmin;
  onCreateProject: () => void;
  onLogout: () => void;
}

export function Sidebar({ projects, loading, admin, onCreateProject, onLogout }: SidebarProps) {
  const { pathname } = useLocation();
  const listId = useId();
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== 'no');
  const [query, setQuery] = useState('');
  const inProjects = pathname.startsWith('/dashboard/projects');
  const name = admin.displayName || admin.email || 'Admin';

  const toggle = () => {
    localStorage.setItem(OPEN_KEY, open ? 'no' : 'yes');
    setOpen(!open);
  };

  return (
    <div className="flex h-full flex-col px-3 py-5">
      <Link to="/dashboard" className="mb-6 px-2" aria-label="Auth, to the first project">
        <Brand />
      </Link>

      <nav aria-label="Main" className="min-h-0 flex-1 space-y-1 overflow-y-auto">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-controls={listId}
          className={cn(row, inProjects && !open ? current : inProjects ? 'font-medium text-fg hover:bg-fg-soft' : quiet)}
        >
          <Folder className="h-[18px] w-[18px] shrink-0" aria-hidden />
          <span className="flex-1">Projects</span>
          {!loading && <span className="mono text-xs text-muted">{projects.length}</span>}
          <ChevronDown className={cn('h-4 w-4 shrink-0 transition-transform', !open && '-rotate-90')} aria-hidden />
        </button>

        <div id={listId} hidden={!open} className="ml-[21px] border-l border-border pl-3">
          {projects.length > SEARCH_FROM && (
            <input
              type="search"
              aria-label="Find a project"
              placeholder="Find a project"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="input mb-1 h-8"
            />
          )}
          <ul className="space-y-0.5">
            {matchProjects(projects, query).map((project) => (
              <li key={project.id}>
                <NavLink
                  to={projectPath(project.id)}
                  title={project.description || project.name}
                  className={({ isActive }) => cn('flex items-center gap-2 rounded px-2.5 py-1.5 text-sm transition-colors', isActive ? current : quiet)}
                >
                  <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  {!project.enabled && <span className="text-[11px] text-muted">Off</span>}
                </NavLink>
              </li>
            ))}
          </ul>
          {may('super_admin') && (
            <button type="button" onClick={onCreateProject} className="mt-1 flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-sm font-medium text-accent transition-colors hover:bg-accent-soft">
              <Plus className="h-4 w-4" aria-hidden />
              New project
            </button>
          )}
        </div>

        {PLACES.filter(maySee).map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} className={({ isActive }) => cn(row, isActive ? current : quiet)}>
            <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden />
            {label}
          </NavLink>
        ))}
      </nav>

      <div className="mt-3 space-y-3">
        {maySee(SETTINGS) && (
          <NavLink to={SETTINGS.to} className={({ isActive }) => cn(row, isActive ? current : quiet)}>
            <Settings className="h-[18px] w-[18px] shrink-0" aria-hidden />
            Settings
          </NavLink>
        )}
        <section aria-label="Account" className="flex items-center gap-2.5 rounded border border-border bg-bg p-3">
          <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent">
            {initials(name)}
          </span>
          <div className="min-w-0 flex-1" title={admin.email}>
            <p className="truncate text-sm font-medium">{name}</p>
            {admin.role && <p className="truncate text-[11px] text-muted">{admin.tenant ? `${admin.tenant.name}, ` : ''}{humanize(admin.role)}</p>}
          </div>
          <button type="button" onClick={onLogout} aria-label="Sign out" title="Sign out" className="btn btn-ghost btn-sm w-8 px-0">
            <LogOut className="h-4 w-4" aria-hidden />
          </button>
        </section>
      </div>
    </div>
  );
}
