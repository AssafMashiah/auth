import { KeyRound, Plus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { errorText, useFeedback } from '../components/feedback';
import { Badge, Card, Dialog, DialogActions, EmptyState, Field, Loading, Notice, PageHeader } from '../components/ui';
import { api } from '../lib/api';
import {
  EXPIRY_CHOICES, mcpConfig, TOKEN_VARIABLE, tokenState,
  type ApiToken, type NewApiToken, type TokenState,
} from '../lib/api-tokens';
import { mayOnService } from '../lib/session';
import { useShell } from '../lib/shell';
import { storedTime } from '../lib/ui-logic';

/** What to say about a token that needs attention or no longer works. An active one needs no words. */
const STATES: Partial<Record<TokenState, { label: string; tone: 'warn' | 'neutral' }>> = {
  expiring: { label: 'Expires soon', tone: 'warn' },
  expired: { label: 'Expired', tone: 'neutral' },
  revoked: { label: 'Revoked', tone: 'neutral' },
};

const hasEnded = (token: ApiToken) => ['expired', 'revoked'].includes(tokenState(token));
const date = (value: string) => storedTime(value).toLocaleDateString();

export default function ApiTokens() {
  const { toast, confirm } = useFeedback();
  const { projects } = useShell();
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  /** The address of each admin. Only a super admin sees the tokens of others, and may read this. */
  const [owners, setOwners] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState('');
  const [showEnded, setShowEnded] = useState(false);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      setTokens((await api.getApiTokens()).data ?? []);
      setError('');
    } catch (err) {
      setError(errorText(err, 'The tokens did not load'));
    }
  }, []);

  useEffect(() => {
    load();
    if (!mayOnService('super_admin')) return;
    api.getAdminUsers()
      .then(({ data }) => setOwners(Object.fromEntries((data ?? []).map((admin) => [admin.id, admin.email]))))
      .catch(() => {});
  }, [load]);

  const revoke = async (token: ApiToken) => {
    const sure = await confirm({
      title: `Revoke ${token.name}?`,
      body: 'Everything that uses this token stops working at once. This cannot be undone.',
      action: 'Revoke token',
      danger: true,
    });
    if (!sure) return;
    try {
      await api.revokeApiToken(token.id);
      toast('ok', `${token.name} is revoked`);
      load();
    } catch (err) {
      toast('error', errorText(err, 'The token was not revoked'));
    }
  };

  const projectName = (id: string) => projects.find((project) => project.id === id)?.name ?? id;
  const endedCount = tokens?.filter(hasEnded).length ?? 0;
  const shown = tokens?.filter((token) => showEnded || !hasEnded(token));

  return (
    <>
      <PageHeader
        title="API tokens"
        description="Let an agent, a script or the MCP server use this service. A token never does more than the admin who made it."
        actions={
          <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" aria-hidden />
            New token
          </button>
        }
      />
      {error && <Notice>{error}</Notice>}
      {!error && (
        <Card flush>
          {!shown ? (
            <Loading />
          ) : shown.length === 0 ? (
            <EmptyState
              icon={KeyRound}
              title="No active tokens"
              body="Create one for each app or agent, so that you can revoke it alone."
            />
          ) : (
            <table className="table">
              <thead>
                <tr><th>Token</th><th>Access</th><th>Project</th><th>Last used</th><th>Expires</th><th><span className="sr-only">Actions</span></th></tr>
              </thead>
              <tbody>
                {shown.map((token) => {
                  const state = STATES[tokenState(token)];
                  return (
                    <tr key={token.id}>
                      <td>
                        <p className="font-medium">{token.name}</p>
                        {owners && <p className="text-xs text-muted">{owners[token.adminUserId] ?? 'Unknown admin'}</p>}
                      </td>
                      <td className="whitespace-nowrap">{token.scope === 'read' ? 'Read only' : 'Read and write'}</td>
                      <td>{token.projectId ? projectName(token.projectId) : 'All projects'}</td>
                      <td className="whitespace-nowrap text-muted">{token.lastUsedAt ? date(token.lastUsedAt) : 'Never'}</td>
                      <td className="whitespace-nowrap text-muted">
                        <p>{date(token.expiresAt)}</p>
                        {state && <Badge tone={state.tone}>{state.label}</Badge>}
                      </td>
                      <td className="text-right">
                        {!hasEnded(token) && (
                          <button
                            type="button"
                            aria-label={`Revoke ${token.name}`}
                            className="btn btn-ghost btn-sm hover:text-danger"
                            onClick={() => revoke(token)}
                          >
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Card>
      )}
      {endedCount > 0 && (
        <button type="button" className="btn btn-ghost btn-sm mt-3" onClick={() => setShowEnded(!showEnded)}>
          {showEnded ? 'Hide' : 'Show'} expired and revoked ({endedCount})
        </button>
      )}

      {creating && <NewTokenDialog onCreated={load} onClose={() => setCreating(false)} />}
    </>
  );
}

function NewTokenDialog({ onCreated, onClose }: { onCreated: () => void; onClose: () => void }) {
  const { projects } = useShell();
  const [form, setForm] = useState<NewApiToken>({ name: '', scope: 'read', projectId: undefined, expiresInDays: 90 });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  /** Only here, in the memory of this dialog. Closing it is the end of it. */
  const [value, setValue] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const { data } = await api.createApiToken(form);
      setValue(data!.token);
      onCreated();
    } catch (err) {
      setError(errorText(err, 'The token was not created'));
      setSaving(false);
    }
  };

  if (value) {
    return (
      // Its own key, so it opens anew and takes the focus.
      <Dialog
        key="value"
        title="Copy your token now"
        description="This is the only time it is shown. If you lose it, revoke it and create another."
        keepOpen
        onClose={onClose}
      >
        <div className="space-y-4">
          <Copyable label="Token" text={value} />
          <p className="text-sm text-muted">
            To connect an agent in another project, keep the token in the <code className="mono">{TOKEN_VARIABLE}</code>{' '}
            environment variable and save this as <code className="mono">.mcp.json</code>:
          </p>
          <Copyable label="Configuration" text={mcpConfig(window.location.origin)} />
          <DialogActions>
            <button type="button" className="btn btn-primary" onClick={onClose}>I have saved it</button>
          </DialogActions>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title="New token" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice>{error}</Notice>}
        <Field label="Name" hint="Which app or agent uses it" required>
          <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={100} required autoFocus />
        </Field>
        <Field label="Access">
          <select className="input" value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value as NewApiToken['scope'] })}>
            <option value="read">Read only</option>
            <option value="write">Read and write</option>
          </select>
        </Field>
        <Field label="Project" hint="Choose one project for an agent that works on one app. Such a token cannot reach the others.">
          <select className="input" value={form.projectId ?? ''} onChange={(e) => setForm({ ...form, projectId: e.target.value || undefined })}>
            <option value="">All projects</option>
            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </Field>
        <Field label="Expires after">
          <select className="input" value={form.expiresInDays} onChange={(e) => setForm({ ...form, expiresInDays: Number(e.target.value) })}>
            {EXPIRY_CHOICES.map(({ days, label }) => <option key={days} value={days}>{label}</option>)}
          </select>
        </Field>
        <DialogActions>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Creating…' : 'Create token'}</button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function Copyable({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Without the clipboard the text is still there to select.
    }
  };

  return (
    <div className="flex items-start gap-3 rounded border border-border bg-bg p-3">
      <pre aria-label={label} className="mono min-w-0 flex-1 select-all whitespace-pre-wrap break-all text-xs">{text}</pre>
      <button type="button" onClick={copy} aria-label={`Copy ${label.toLowerCase()}`} className="btn btn-sm">
        <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
      </button>
    </div>
  );
}
