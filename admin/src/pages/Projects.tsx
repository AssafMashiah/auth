import { Folder, Plus } from 'lucide-react';
import { Navigate } from 'react-router-dom';
import { Card, EmptyState, PageHeader } from '../components/ui';
import { useShell } from '../lib/shell';
import { landingPath } from '../lib/ui-logic';

/** Opens the first project. With none, this is where the first one is made. */
export default function Projects() {
  const { projects, openCreateProject } = useShell();
  const first = landingPath(projects);
  if (first) return <Navigate to={first} replace />;

  return (
    <>
      <PageHeader title="Projects" />
      <Card flush>
        <EmptyState
          icon={Folder}
          title="No projects yet"
          body="A project holds the users, keys and sign-in settings of one app."
          action={
            <button type="button" className="btn btn-primary" onClick={openCreateProject}>
              <Plus className="h-4 w-4" aria-hidden />
              New project
            </button>
          }
        />
      </Card>
    </>
  );
}
