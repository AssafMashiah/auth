import { Folder } from 'lucide-react';
import { Navigate, useParams } from 'react-router-dom';
import { Badge, Card, EmptyState, PageHeader, Tabs } from '../components/ui';
import { may } from '../lib/session';
import { useShell } from '../lib/shell';
import { PROJECT_TABS, humanize, projectPath } from '../lib/ui-logic';
import { AuditTab } from './project/AuditTab';
import { OverviewTab } from './project/OverviewTab';
import { ProvidersTab } from './project/ProvidersTab';
import { TemplatesTab } from './project/TemplatesTab';
import { UsersTab } from './project/UsersTab';

export default function ProjectDetail() {
  const { id, tab = 'overview' } = useParams();
  const { projects } = useShell();
  const project = projects.find((p) => p.id === id);

  if (!project) {
    return (
      <>
        <PageHeader title="Project not found" />
        <Card flush>
          <EmptyState icon={Folder} title="This project does not exist" body="It may have been deleted. Pick another one in the menu." />
        </Card>
      </>
    );
  }
  const tabs = PROJECT_TABS.filter((t) => may(t.needs));
  if (!tabs.some((t) => t.id === tab)) return <Navigate to={projectPath(project.id)} replace />;

  return (
    // A new project starts every tab afresh: no field or filter of the last one stays behind.
    <div key={project.id}>
      <PageHeader
        title={project.name}
        description={project.description}
        badges={
          <>
            <Badge tone={project.enabled ? 'ok' : 'neutral'}>{project.enabled ? 'On' : 'Off'}</Badge>
            <Badge>{humanize(project.environment)}</Badge>
          </>
        }
      />
      <Tabs label={project.name} tabs={tabs.map((t) => ({ to: projectPath(project.id, t.id), label: t.label }))} />
      {tab === 'overview' && <OverviewTab project={project} />}
      {tab === 'users' && <UsersTab projectId={project.id} />}
      {tab === 'templates' && <TemplatesTab projectId={project.id} />}
      {tab === 'providers' && <ProvidersTab projectId={project.id} />}
      {tab === 'audit' && <AuditTab projectId={project.id} />}
    </div>
  );
}
