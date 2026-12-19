import { useCallback, useEffect, useState } from 'react';
import { errorText } from '../../components/feedback';
import { TemplateEditor, type EmailTemplate } from '../../components/TemplateEditor';
import { Loading, Notice } from '../../components/ui';
import { api } from '../../lib/api';

export function TemplatesTab({ projectId }: { projectId: string }) {
  const [templates, setTemplates] = useState<{ defaults: EmailTemplate[]; overrides: EmailTemplate[] } | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [defaults, overrides] = await Promise.all([api.getEmailTemplates(), api.getProjectEmailTemplates(projectId)]);
      setTemplates({ defaults: defaults.data as EmailTemplate[], overrides: overrides.data as EmailTemplate[] });
    } catch (err) {
      setError(errorText(err, 'The emails did not load'));
    }
  }, [projectId]);

  useEffect(() => {
    load();
  }, [load]);

  if (error) return <Notice>{error}</Notice>;
  if (!templates) return <Loading />;
  return (
    <TemplateEditor
      {...templates}
      onSave={async (type, template) => {
        await api.updateProjectEmailTemplate(projectId, type, template);
        await load();
      }}
      onReset={async (template) => {
        await api.deleteProjectEmailTemplate(projectId, template.id);
        await load();
      }}
    />
  );
}
