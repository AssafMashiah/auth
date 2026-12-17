import { useCallback, useEffect, useState } from 'react';
import { errorText } from '../../components/feedback';
import { TemplateEditor, type EmailTemplate } from '../../components/TemplateEditor';
import { Loading, Notice } from '../../components/ui';
import { api } from '../../lib/api';

export function EmailTemplatesTab() {
  const [templates, setTemplates] = useState<EmailTemplate[] | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setTemplates((await api.getEmailTemplates()).data as EmailTemplate[]);
    } catch (err) {
      setError(errorText(err, 'The emails did not load'));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (error) return <Notice>{error}</Notice>;
  if (!templates) return <Loading />;
  return (
    <TemplateEditor
      defaults={templates}
      onSave={async (type, template) => {
        await api.updateEmailTemplate(type, template);
        await load();
      }}
    />
  );
}
