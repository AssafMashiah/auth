import { useState } from 'react';
import { AuditLogList } from '../components/AuditLogList';
import { PageHeader } from '../components/ui';
import { useShell } from '../lib/shell';

export default function AuditLogs() {
  const { projects } = useShell();
  const [projectId, setProjectId] = useState('');

  return (
    <>
      <PageHeader title="Audit log" description="Sign-ins and changes across every project, newest first." />
      <AuditLogList
        projectId={projectId || undefined}
        filter={
          <select aria-label="Project" className="input sm:w-56" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">All projects</option>
            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        }
      />
    </>
  );
}
