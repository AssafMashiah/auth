import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../lib/api';
import {
  EXPIRY_CHOICES, mcpConfig, TOKEN_VARIABLE, tokenState,
  type ApiToken, type NewApiToken, type TokenState,
} from '../lib/api-tokens';

interface Named {
  id: string;
  name: string;
}

/** What to say about a token that needs attention or no longer works. An active one needs no words. */
const STATES: Partial<Record<TokenState, { label: string; badge: string }>> = {
  expiring: { label: 'Expires soon', badge: 'badge-warning' },
  expired: { label: 'Expired', badge: 'badge-neutral' },
  revoked: { label: 'Revoked', badge: 'badge-neutral' },
};

const date = (iso: string) => new Date(iso).toLocaleDateString();
const messageOf = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

export default function ApiTokens() {
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [projects, setProjects] = useState<Named[]>([]);
  /** The address of each admin. Only a super admin sees the tokens of others, and may read this. */
  const [owners, setOwners] = useState<Record<string, string> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showEnded, setShowEnded] = useState(false);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<ApiToken | null>(null);

  const loadTokens = async () => setTokens((await api.getApiTokens()).data ?? []);

  useEffect(() => {
    const load = async () => {
      try {
        const [, projectList, me] = await Promise.all([loadTokens(), api.getProjects(), api.whoami()]);
        setProjects(projectList.data ?? []);
        if (me.data?.admin.role === 'super_admin') {
          const admins = (await api.getAdminUsers()).data ?? [];
          setOwners(Object.fromEntries(admins.map((admin) => [admin.id, admin.email])));
        }
      } catch (err) {
        setError(messageOf(err, 'The tokens could not be loaded'));
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  const hasEnded = (token: ApiToken) => ['expired', 'revoked'].includes(tokenState(token));
  const endedCount = tokens.filter(hasEnded).length;
  const shown = showEnded ? tokens : tokens.filter((token) => !hasEnded(token));
  const projectName = (id: string) => projects.find((project) => project.id === id)?.name ?? id;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-text-primary">API tokens</h1>
          <p className="text-sm text-text-secondary mt-1">
            Let an agent, a script or the MCP server use this service. A token never does more than the admin who made it.
          </p>
        </div>
        <button onClick={() => setCreating(true)} className="btn btn-primary">Create token</button>
      </div>

      {error && <Problem text={error} />}

      <div className="card overflow-x-auto">
        {loading ? (
          <p className="p-6 text-text-secondary">Loading tokens...</p>
        ) : shown.length === 0 ? (
          <div className="p-12 text-center">
            <h2 className="text-lg font-medium text-text-primary mb-2">No active tokens</h2>
            <p className="text-text-secondary">Create one for each app or agent, so that you can revoke it alone.</p>
          </div>
        ) : (
          <table className="table [&_th]:px-4 [&_td]:px-4">
            <thead>
              <tr>
                <th>Name</th>
                <th>Access</th>
                <th>Project</th>
                <th>Last used</th>
                <th>Expires</th>
                <th className="sticky right-0"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((token) => {
                const state = STATES[tokenState(token)];
                return (
                  <tr key={token.id}>
                    <td className="font-medium text-text-primary">
                      {token.name}
                      {owners && (
                        <div className="text-xs font-normal text-text-subtle mt-1">
                          {owners[token.adminUserId] ?? 'Unknown admin'}
                        </div>
                      )}
                    </td>
                    <td>{token.scope === 'read' ? 'Read only' : 'Read and write'}</td>
                    <td>{token.projectId ? projectName(token.projectId) : 'All projects'}</td>
                    <td>{token.lastUsedAt ? date(token.lastUsedAt) : 'Never'}</td>
                    <td>
                      {date(token.expiresAt)}
                      {state && <div className="mt-1"><span className={`badge ${state.badge}`}>{state.label}</span></div>}
                    </td>
                    <td className="sticky right-0 bg-surface text-right">
                      {!hasEnded(token) && (
                        <button
                          onClick={() => setRevoking(token)}
                          aria-label={`Revoke ${token.name}`}
                          className="text-danger hover:underline text-sm font-medium"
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
      </div>

      {endedCount > 0 && (
        <button onClick={() => setShowEnded(!showEnded)} className="btn btn-ghost btn-sm">
          {showEnded ? 'Hide' : 'Show'} expired and revoked ({endedCount})
        </button>
      )}

      {creating && (
        <CreateTokenDialog
          projects={projects}
          onCreated={() => loadTokens().catch((err) => setError(messageOf(err, 'The tokens could not be loaded')))}
          onClose={() => setCreating(false)}
        />
      )}
      {revoking && (
        <RevokeTokenDialog
          token={revoking}
          onRevoked={async () => {
            setRevoking(null);
            await loadTokens().catch((err) => setError(messageOf(err, 'The tokens could not be loaded')));
          }}
          onClose={() => setRevoking(null)}
        />
      )}
    </div>
  );
}

function CreateTokenDialog({ projects, onCreated, onClose }: {
  projects: Named[];
  onCreated: () => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState<NewApiToken>({ name: '', scope: 'read', projectId: undefined, expiresInDays: 90 });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  /** Only here, in the memory of this dialog. Closing it is the end of it. */
  const [value, setValue] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setSaving(true);
    try {
      const { data } = await api.createApiToken(form);
      setValue(data!.token);
      onCreated();
    } catch (err) {
      setError(messageOf(err, 'The token could not be created'));
    } finally {
      setSaving(false);
    }
  };

  if (value) {
    return (
      <Dialog key="token" title="Copy your token now" onClose={onClose} keepOpen>
        <div className="space-y-5">
          <p className="text-sm text-text-secondary">
            This is the only time it is shown. If you lose it, revoke it and create another.
          </p>
          <Copyable label="Token" text={value} />
          <div className="space-y-2">
            <p className="text-sm text-text-secondary">
              To connect an agent in another project, keep the token in the <code>{TOKEN_VARIABLE}</code> environment
              variable and save this as <code>.mcp.json</code>:
            </p>
            <Copyable label="Configuration" text={mcpConfig(window.location.origin)} />
          </div>
          <div className="flex justify-end">
            <button onClick={onClose} className="btn btn-primary">I have saved it</button>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title="Create API token" onClose={onClose}>
      <form onSubmit={submit} className="space-y-5">
        {error && <Problem text={error} />}
        <div>
          <label htmlFor="token-name" className="block text-sm font-medium text-text-secondary mb-2">Name</label>
          <input
            id="token-name"
            className="input"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="Which app or agent uses it"
            maxLength={100}
            required
            autoFocus
          />
        </div>
        <div>
          <label htmlFor="token-scope" className="block text-sm font-medium text-text-secondary mb-2">Access</label>
          <select
            id="token-scope"
            className="input"
            value={form.scope}
            onChange={(e) => setForm({ ...form, scope: e.target.value as NewApiToken['scope'] })}
          >
            <option value="read">Read only</option>
            <option value="write">Read and write</option>
          </select>
        </div>
        <div>
          <label htmlFor="token-project" className="block text-sm font-medium text-text-secondary mb-2">Project</label>
          <select
            id="token-project"
            className="input"
            value={form.projectId ?? ''}
            onChange={(e) => setForm({ ...form, projectId: e.target.value || undefined })}
          >
            <option value="">All projects</option>
            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
          <p className="text-xs text-text-subtle mt-2">
            Choose one project for an agent that works on one app. Such a token cannot reach the others.
          </p>
        </div>
        <div>
          <label htmlFor="token-expiry" className="block text-sm font-medium text-text-secondary mb-2">Expires after</label>
          <select
            id="token-expiry"
            className="input"
            value={form.expiresInDays}
            onChange={(e) => setForm({ ...form, expiresInDays: Number(e.target.value) })}
          >
            {EXPIRY_CHOICES.map(({ days, label }) => <option key={days} value={days}>{label}</option>)}
          </select>
        </div>
        <div className="flex justify-end gap-3">
          <button type="button" onClick={onClose} className="btn btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="btn btn-primary">
            {saving ? 'Creating...' : 'Create token'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function RevokeTokenDialog({ token, onRevoked, onClose }: {
  token: ApiToken;
  onRevoked: () => void;
  onClose: () => void;
}) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');

  const revoke = async () => {
    setError('');
    setWorking(true);
    try {
      await api.revokeApiToken(token.id);
      onRevoked();
    } catch (err) {
      setError(messageOf(err, 'The token could not be revoked'));
      setWorking(false);
    }
  };

  return (
    <Dialog title={`Revoke ${token.name}?`} onClose={onClose}>
      <div className="space-y-5">
        {error && <Problem text={error} />}
        <p className="text-sm text-text-secondary">
          Everything that uses this token stops working at once. This cannot be undone.
        </p>
        <div className="flex justify-end gap-3">
          <button onClick={onClose} className="btn btn-secondary">Cancel</button>
          <button onClick={revoke} disabled={working} className="btn btn-danger">
            {working ? 'Revoking...' : 'Revoke token'}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** The browser's own dialog: it keeps the focus inside, and closes with Escape unless it has to be kept open. */
function Dialog({ title, onClose, keepOpen = false, children }: {
  title: string;
  onClose: () => void;
  keepOpen?: boolean;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  // On the document, because after a click on plain text the focus is outside the dialog.
  useEffect(() => {
    if (!keepOpen) return;
    const ignoreEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') event.preventDefault(); };
    document.addEventListener('keydown', ignoreEscape);
    return () => document.removeEventListener('keydown', ignoreEscape);
  }, [keepOpen]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      // If the browser closes it all the same, it has to come back.
      onClose={() => { if (keepOpen) ref.current?.showModal(); else onClose(); }}
      className="card m-auto w-full max-w-lg p-6 text-text-primary backdrop:bg-black/50"
    >
      <h2 id={titleId} className="text-xl font-semibold mb-5">{title}</h2>
      {children}
    </dialog>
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
    <div className="flex items-start gap-3 rounded-md border border-border bg-page p-3">
      <pre aria-label={label} className="flex-1 min-w-0 whitespace-pre-wrap break-all font-mono text-xs select-all">{text}</pre>
      <button type="button" onClick={copy} aria-label={`Copy ${label.toLowerCase()}`} className="btn btn-secondary btn-sm">
        <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
      </button>
    </div>
  );
}

function Problem({ text }: { text: string }) {
  return (
    <div role="alert" className="bg-danger-bg border border-danger/20 text-danger-text px-4 py-3 rounded-md text-sm">
      {text}
    </div>
  );
}
