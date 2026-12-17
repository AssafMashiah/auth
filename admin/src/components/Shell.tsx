import { Folder } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { may, storedAdmin } from '../lib/session';
import type { Project, Shell as ShellContext, Theme } from '../lib/shell';
import { projectPath } from '../lib/ui-logic';
import { CreateProjectDialog } from './CreateProjectDialog';
import { errorText } from './feedback';
import { PLACES, SETTINGS, Sidebar } from './Sidebar';
import { Loading, Notice, cn } from './ui';

export default function Shell({ onLogout, onThemeChange }: { onLogout: () => void; onThemeChange: (theme: Theme) => void }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [admin, setAdmin] = useState(storedAdmin);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const main = useRef<HTMLElement>(null);

  const reloadProjects = useCallback(async () => {
    try {
      const response = await api.getProjects();
      setProjects(response.data ?? []);
      setError('');
    } catch (err) {
      setProjects((known) => known ?? []);
      setError(errorText(err, 'The projects did not load'));
    }
  }, []);

  useEffect(() => {
    reloadProjects();
  }, [reloadProjects]);

  // An admin who edits their own account sees the new name here at once.
  useEffect(() => {
    const refresh = () => setAdmin(storedAdmin());
    window.addEventListener('admin-user-updated', refresh);
    return () => window.removeEventListener('admin-user-updated', refresh);
  }, []);

  useEffect(() => {
    setMenuOpen(false);
    main.current?.scrollTo(0, 0);
  }, [pathname]);

  const signOut = async () => {
    await api.logout();
    onLogout();
    navigate('/login');
  };

  const openCreateProject = () => {
    setMenuOpen(false);
    setCreating(true);
  };

  const menu = (
    <Sidebar projects={projects ?? []} loading={!projects} admin={admin} onCreateProject={openCreateProject} onLogout={signOut} />
  );

  return (
    <div className="flex h-dvh bg-bg text-fg">
      <aside className="hidden w-64 shrink-0 border-r border-border bg-surface md:block">{menu}</aside>

      <main ref={main} className="min-w-0 flex-1 overflow-y-auto px-4 pb-24 pt-6 md:px-8 md:pb-12 md:pt-8">
        <div className="mx-auto max-w-6xl">
          {error && <Notice className="mb-6">{error}</Notice>}
          {projects ? (
            <Outlet context={{ projects, reloadProjects, openCreateProject, onThemeChange } satisfies ShellContext} />
          ) : (
            <Loading />
          )}
        </div>
      </main>

      <nav aria-label="Main, bottom" className="fixed inset-x-0 bottom-0 z-30 flex border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
        <button type="button" onClick={() => setMenuOpen(true)} className={bottomItem(pathname.startsWith('/dashboard/projects'))}>
          <Folder className="h-5 w-5" aria-hidden />
          Projects
        </button>
        {[...PLACES, SETTINGS].filter((place) => may(place.needs)).map(({ to, short, icon: Icon }) => (
          <NavLink key={to} to={to} className={({ isActive }) => bottomItem(isActive)}>
            <Icon className="h-5 w-5" aria-hidden />
            {short}
          </NavLink>
        ))}
      </nav>
      {menuOpen && <Drawer onClose={() => setMenuOpen(false)}>{menu}</Drawer>}

      {creating && (
        <CreateProjectDialog
          onClose={() => setCreating(false)}
          onCreated={async (id) => {
            setCreating(false);
            await reloadProjects();
            navigate(projectPath(id));
          }}
        />
      )}
    </div>
  );
}

const bottomItem = (active: boolean) =>
  cn('flex min-w-0 flex-1 flex-col items-center gap-1 px-1 py-2 text-[11px]', active ? 'text-accent' : 'text-muted');

/** The whole menu on a phone. A click beside it closes it. */
function Drawer({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label="Menu"
      className="drawer"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      {children}
    </dialog>
  );
}
