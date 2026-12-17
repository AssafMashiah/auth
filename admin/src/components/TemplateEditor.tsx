import { useState } from 'react';
import { may } from '../lib/session';
import { humanize } from '../lib/ui-logic';
import { errorText, useFeedback } from './feedback';
import { Badge, Card, Dialog, EditableBy, Field, cn } from './ui';

export interface EmailTemplate {
  id: string;
  type: string;
  subject: string;
  bodyHtml: string;
  bodyText: string | null;
}

const VARIABLES: Record<string, string[]> = {
  welcome: ['app_name', 'project_name', 'extra_data'],
  confirmation: ['app_name', 'project_name', 'confirmation_url', 'action_url'],
  password_reset: ['app_name', 'project_name', 'reset_url', 'action_url'],
  magic_link: ['app_name', 'project_name', 'action_url'],
  email_change: ['app_name', 'project_name', 'action_url'],
  otp: ['app_name', 'project_name', 'otp'],
};

interface Props {
  /** The service's own templates. */
  defaults: EmailTemplate[];
  /** A project's own versions. Left out where the service's own are edited. */
  overrides?: EmailTemplate[];
  onSave: (type: string, template: { subject: string; bodyHtml: string; bodyText: string }) => Promise<void>;
  onReset?: (template: EmailTemplate) => Promise<void>;
}

/** The emails on the left, the one picked on the right. */
export function TemplateEditor({ defaults, overrides, onSave, onReset }: Props) {
  const [type, setType] = useState('welcome');
  const own = overrides?.find((t) => t.type === type);
  const stored = own ?? defaults.find((t) => t.type === type);

  return (
    <div className="grid items-start gap-4 md:grid-cols-[200px_minmax(0,1fr)]">
      <nav aria-label="Emails" className="flex gap-1 overflow-x-auto md:flex-col">
        {Object.keys(VARIABLES).map((name) => (
          <button
            key={name}
            type="button"
            aria-current={name === type}
            onClick={() => setType(name)}
            className={cn(
              'flex shrink-0 items-center justify-between gap-2 rounded px-3 py-2 text-left text-sm transition-colors',
              name === type ? 'bg-accent-soft font-medium text-accent' : 'text-muted hover:bg-fg-soft hover:text-fg',
            )}
          >
            {humanize(name)}
            {overrides?.some((t) => t.type === name) && <span className="h-1.5 w-1.5 rounded-full bg-current" title="This project has its own version" />}
          </button>
        ))}
      </nav>
      {/* Keyed by what is stored, so another email or a save starts from the stored text. */}
      <Editor
        key={`${type}-${own?.id ?? 'default'}`}
        type={type}
        stored={stored}
        isOwn={!!own}
        isOverride={!!overrides}
        onSave={(template) => onSave(type, template)}
        onReset={own && onReset ? () => onReset(own) : undefined}
      />
    </div>
  );
}

function Editor({ type, stored, isOwn, isOverride, onSave, onReset }: {
  type: string;
  stored?: EmailTemplate;
  isOwn: boolean;
  isOverride: boolean;
  onSave: (template: { subject: string; bodyHtml: string; bodyText: string }) => Promise<void>;
  onReset?: () => Promise<void>;
}) {
  const { toast, confirm } = useFeedback();
  const [subject, setSubject] = useState(stored?.subject ?? '');
  const [bodyHtml, setBodyHtml] = useState(stored?.bodyHtml ?? '');
  const [bodyText, setBodyText] = useState(stored?.bodyText ?? '');
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const canEdit = may('super_admin');
  const edited = subject !== (stored?.subject ?? '') || bodyHtml !== (stored?.bodyHtml ?? '') || bodyText !== (stored?.bodyText ?? '');

  const save = async () => {
    setBusy(true);
    try {
      await onSave({ subject, bodyHtml, bodyText });
      toast('ok', `${humanize(type)} email saved`);
    } catch (err) {
      toast('error', errorText(err, 'The email was not saved'));
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    const sure = await confirm({ title: 'Go back to the default?', body: "This project's own version of the email is deleted.", action: 'Use the default', danger: true });
    if (!sure) return;
    try {
      await onReset!();
      toast('ok', 'This project uses the default again');
    } catch (err) {
      toast('error', errorText(err, 'The email was not reset'));
    }
  };

  return (
    <Card
      title={`${humanize(type)} email`}
      hint={isOverride && !isOwn ? 'This project uses the default. Edit and save to give it its own version.' : undefined}
      action={isOverride ? <Badge tone={isOwn ? 'accent' : 'neutral'}>{isOwn ? "Project's own" : 'Default'}</Badge> : undefined}
    >
      <div className="space-y-4">
        <EditableBy role="super_admin" className="space-y-4">
          <Field label="Subject">
            <input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} />
          </Field>
          <Field label="HTML">
            <textarea className="input mono" rows={16} spellCheck={false} value={bodyHtml} onChange={(e) => setBodyHtml(e.target.value)} />
          </Field>
          <Field label="Plain text" hint="For mail apps that show no HTML">
            <textarea className="input mono" rows={4} value={bodyText} onChange={(e) => setBodyText(e.target.value)} />
          </Field>
        </EditableBy>
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
          You can use
          {VARIABLES[type].map((name) => <code key={name} className="mono rounded bg-fg-soft px-1.5 py-0.5">{`{{${name}}}`}</code>)}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          {canEdit && onReset && <button type="button" className="btn btn-ghost mr-auto" onClick={reset}>Use the default</button>}
          <button type="button" className="btn" onClick={() => setPreview(true)} disabled={!bodyHtml}>Preview</button>
          {canEdit && (
            <button type="button" className="btn btn-primary" onClick={save} disabled={busy || !edited || !subject.trim() || !bodyHtml.trim()}>
              {busy ? 'Saving…' : 'Save email'}
            </button>
          )}
        </div>
      </div>
      {preview && (
        <Dialog title={subject || 'Preview'} wide onClose={() => setPreview(false)}>
          <iframe
            title="Email preview"
            sandbox=""
            className="block h-[60vh] w-full rounded bg-white"
            srcDoc={`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https: http: data:;">${bodyHtml}`}
          />
        </Dialog>
      )}
    </Card>
  );
}
