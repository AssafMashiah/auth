import { Copy, Eye, EyeOff } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { errorText, useFeedback } from '../../components/feedback';
import { Card, EditableBy, Field, Toggle } from '../../components/ui';
import { api } from '../../lib/api';
import { may } from '../../lib/session';
import { useShell, type Project } from '../../lib/shell';
import { changedFields, lines, storedTime } from '../../lib/ui-logic';

/** The fields of a project that this page edits, as the API takes them. */
const editable = (project: Project) => ({
  name: project.name,
  description: project.description ?? '',
  jwtExpirySeconds: project.jwtExpirySeconds,
  enabled: project.enabled,
  siteUrl: project.siteUrl || null,
  redirectUrls: project.redirectUrls?.length ? project.redirectUrls : null,
  webOrigins: project.webOrigins?.length ? project.webOrigins : null,
});

export function OverviewTab({ project }: { project: Project }) {
  const { reloadProjects } = useShell();
  const { toast, confirm } = useFeedback();
  const navigate = useNavigate();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description ?? '');
  const [minutes, setMinutes] = useState(String(project.jwtExpirySeconds / 60));
  const [enabled, setEnabled] = useState(project.enabled);
  const [siteUrl, setSiteUrl] = useState(project.siteUrl ?? '');
  const [redirectUrls, setRedirectUrls] = useState(project.redirectUrls?.join('\n') ?? '');
  const [webOrigins, setWebOrigins] = useState(project.webOrigins?.join('\n') ?? '');
  const [saving, setSaving] = useState(false);

  const urls = lines(redirectUrls);
  const origins = lines(webOrigins);
  const changes = changedFields(editable(project), {
    name,
    description,
    jwtExpirySeconds: Math.round(Number(minutes) * 60),
    enabled,
    siteUrl: siteUrl.trim() || null,
    redirectUrls: urls.length ? urls : null,
    webOrigins: origins.length ? origins : null,
  });
  const edited = Object.keys(changes).length > 0;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (changes.enabled === false) {
      const sure = await confirm({
        title: `Switch ${project.name} off?`,
        body: 'Nobody can register or sign in with a password until you switch it on again.',
        action: 'Switch off',
        danger: true,
      });
      if (!sure) return;
    }
    setSaving(true);
    try {
      await api.updateProject(project.id, changes);
      await reloadProjects();
      toast('ok', 'Project saved');
    } catch (err) {
      toast('error', errorText(err, 'The project was not saved'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    const sure = await confirm({
      title: `Delete ${project.name}?`,
      body: 'This deletes every user of the project, its keys and its settings. It cannot be undone.',
      action: 'Delete project',
      danger: true,
      typeToConfirm: project.name,
    });
    if (!sure) return;
    try {
      await api.deleteProject(project.id);
      await reloadProjects();
      navigate('/dashboard/projects', { replace: true });
      toast('ok', `${project.name} is deleted`);
    } catch (err) {
      toast('error', errorText(err, 'The project was not deleted'));
    }
  };

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast('ok', `${what} copied`);
    } catch {
      toast('error', `${what} was not copied`);
    }
  };

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <form onSubmit={save}>
        <Card title="Settings">
          <EditableBy role="admin" className="space-y-5">
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Name" required>
                <input className="input" value={name} onChange={(e) => setName(e.target.value)} minLength={3} maxLength={50} required />
              </Field>
              <Field label="Sign-in lasts (minutes)" hint="How long an access token works, 1 to 1440">
                <input className="input" type="number" min="1" max="1440" step="any" value={minutes} onChange={(e) => setMinutes(e.target.value)} required />
              </Field>
            </div>
            <Field label="Description">
              <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} />
            </Field>
            <Field label="Site URL" hint="Used in the links of the emails the project sends">
              <input className="input" type="url" value={siteUrl} onChange={(e) => setSiteUrl(e.target.value)} placeholder="https://myapp.com" />
            </Field>
            <Field label="Redirect URLs" hint="Where a link in an email may lead. One per line">
              <textarea className="input mono" rows={4} value={redirectUrls} onChange={(e) => setRedirectUrls(e.target.value)} placeholder="https://myapp.com/verify-email" />
            </Field>
            <Field label="Web addresses" hint="Web apps that may sign people in from the browser. No path, one per line">
              <textarea className="input mono" rows={3} value={webOrigins} onChange={(e) => setWebOrigins(e.target.value)} placeholder="https://myapp.com" />
            </Field>
            <div className="border-t border-border pt-5">
              <Toggle label="Project is on" hint="Off, nobody can register or sign in with a password" checked={enabled} onChange={setEnabled} />
            </div>
            {may('admin') && (
              <div className="flex justify-end">
                <button type="submit" className="btn btn-primary" disabled={saving || !edited}>{saving ? 'Saving…' : 'Save changes'}</button>
              </div>
            )}
          </EditableBy>
        </Card>
      </form>

      <div className="space-y-4">
        <Card title="Keys" hint="What an app needs to use this project">
          <div className="space-y-4">
            <div>
              <p className="mb-1.5 text-[13px] font-medium">Project id</p>
              <div className="flex gap-2">
                <code className="mono input flex items-center"><span className="truncate" title={project.id}>{project.id}</span></code>
                <IconButton label="Copy the project id" onClick={() => copy(project.id, 'Project id')}><Copy className="h-4 w-4" aria-hidden /></IconButton>
              </div>
            </div>
            <JwtSecret projectId={project.id} copy={copy} />
          </div>
        </Card>
        <Card title="Details">
          <dl className="space-y-3 text-sm">
            {[
              ['User table', <span key="table" className="mono break-all">{project.userTableName}</span>],
              ['Created', storedTime(project.createdAt).toLocaleString()],
              ['Last changed', storedTime(project.updatedAt).toLocaleString()],
            ].map(([label, value]) => (
              <div key={label as string}>
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="mt-0.5">{value}</dd>
              </div>
            ))}
          </dl>
        </Card>
        {may('super_admin') && (
          <Card title="Delete project" hint="For good, with all its users">
            <button type="button" className="btn w-full text-danger hover:bg-danger-soft" onClick={remove}>Delete {project.name}</button>
          </Card>
        )}
      </div>
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="btn w-9 px-0">{children}</button>
  );
}

/** The secret is fetched only when somebody asks to see or copy it, and each time is logged. */
function JwtSecret({ projectId, copy }: { projectId: string; copy: (text: string, what: string) => void }) {
  const { toast } = useFeedback();
  const [secret, setSecret] = useState('');
  const [shown, setShown] = useState(false);

  // The API decides. This only spares a viewer a button that answers with an error.
  if (!may('admin')) {
    return (
      <div>
        <p className="mb-1.5 text-[13px] font-medium">JWT secret</p>
        <p className="text-sm text-muted">Your role cannot view the JWT secret.</p>
      </div>
    );
  }

  const load = async () => {
    if (secret) return secret;
    const response = await api.revealJwtSecret(projectId);
    setSecret(response.data!.jwtSecret);
    return response.data!.jwtSecret;
  };

  const run = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (err) {
      toast('error', errorText(err, 'The JWT secret did not load'));
    }
  };

  return (
    <div>
      <p className="mb-1.5 text-[13px] font-medium">JWT secret</p>
      <div className="flex gap-2">
        <input className="input mono" aria-label="JWT secret" type={shown ? 'text' : 'password'} value={secret || '••••••••••••••••'} readOnly />
        <IconButton
          label={shown ? 'Hide the JWT secret' : 'Show the JWT secret'}
          onClick={() => run(async () => {
            if (!shown) await load();
            setShown(!shown);
          })}
        >
          {shown ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
        </IconButton>
        <IconButton label="Copy the JWT secret" onClick={() => run(async () => copy(await load(), 'JWT secret'))}>
          <Copy className="h-4 w-4" aria-hidden />
        </IconButton>
      </div>
      <p className="mt-1.5 text-xs text-muted">Each view is written to the audit log.</p>
    </div>
  );
}
