import { Mail, Plus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { errorText, useFeedback } from '../../components/feedback';
import { Badge, Card, Dialog, DialogActions, EditableBy, EmptyState, Field, Loading, Notice, Toggle } from '../../components/ui';
import { api } from '../../lib/api';
import { may } from '../../lib/session';

interface Config {
  apiKey?: string;
  secretKey?: string;
  domain?: string;
  region?: string;
  accountId?: string;
  apiToken?: string;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  secure?: boolean;
}

interface EmailProvider {
  id: string;
  name: string;
  provider: string;
  type: 'api' | 'smtp';
  isDefault: boolean;
  isFallback: boolean;
  config: Config;
  fromEmail: string;
  fromName: string;
  enabled: boolean;
}

const SERVICES: Record<string, string> = {
  sendgrid: 'SendGrid',
  postmark: 'Postmark',
  mailgun: 'Mailgun',
  brevo: 'Brevo',
  mailersend: 'MailerSend',
  mailchimp: 'Mailchimp',
  mailjet: 'Mailjet',
  smtp2go: 'SMTP2Go',
  mailtrap: 'Mailtrap',
  resend: 'Resend',
  cloudflare: 'Cloudflare',
  smtp: 'SMTP',
};

export function EmailProvidersTab() {
  const { toast, confirm } = useFeedback();
  const [providers, setProviders] = useState<EmailProvider[] | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<EmailProvider | 'new' | null>(null);

  const load = useCallback(async () => {
    try {
      setProviders((await api.getEmailProviders()).data as EmailProvider[]);
      setError('');
    } catch (err) {
      setError(errorText(err, 'The email providers did not load'));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const run = async (action: () => Promise<unknown>, done: string, fallback: string) => {
    try {
      await action();
      toast('ok', done);
      await load();
    } catch (err) {
      toast('error', errorText(err, fallback));
    }
  };

  const remove = async (provider: EmailProvider) => {
    const sure = await confirm({
      title: `Delete ${provider.name}?`,
      body: provider.isDefault ? 'Emails go out through this provider now. Pick another default first, or emails may stop.' : 'Its key is deleted from this service.',
      action: 'Delete provider',
      danger: true,
    });
    if (sure) run(() => api.deleteEmailProvider(provider.id), `${provider.name} is deleted`, 'The provider was not deleted');
  };

  const canEdit = may('super_admin');
  const add = canEdit && (
    <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
      <Plus className="h-4 w-4" aria-hidden />
      Add provider
    </button>
  );

  if (error) return <Notice>{error}</Notice>;
  if (!providers) return <Loading />;

  return (
    <div className="space-y-4">
      {providers.length > 0 && (
        <Card title="Who sends the emails" hint="The fallback takes over when the default fails">
          <EditableBy role="super_admin" className="grid gap-4 sm:grid-cols-2">
            {([['Default', 'isDefault'], ['Fallback', 'isFallback']] as const).map(([label, flag]) => (
              <Field key={flag} label={label}>
                <select
                  className="input"
                  value={providers.find((p) => p[flag])?.id ?? ''}
                  onChange={(e) => run(() => api.updateEmailProvider(e.target.value, { [flag]: true }), `${label} provider changed`, `The ${label.toLowerCase()} provider was not changed`)}
                >
                  <option value="" disabled>None</option>
                  {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Field>
            ))}
          </EditableBy>
        </Card>
      )}

      <Card flush title={providers.length ? 'Providers' : undefined} action={add}>
        {providers.length === 0 ? (
          <EmptyState icon={Mail} title="No email provider yet" body="Add one so the service can send sign-in and password emails." action={add} />
        ) : (
          <table className="table">
            <thead><tr><th>Name</th><th>Service</th><th>Sends as</th><th>Status</th>{canEdit && <th><span className="sr-only">Actions</span></th>}</tr></thead>
            <tbody>
              {providers.map((provider) => (
                <tr key={provider.id}>
                  <td className="font-medium">{provider.name}</td>
                  <td className="text-muted">{SERVICES[provider.provider] ?? provider.provider}</td>
                  <td className="text-muted">{provider.fromEmail}</td>
                  <td>
                    <span className="flex gap-1.5">
                      <Badge tone={provider.enabled ? 'ok' : 'neutral'}>{provider.enabled ? 'On' : 'Off'}</Badge>
                      {provider.isDefault && <Badge tone="accent">Default</Badge>}
                      {provider.isFallback && <Badge tone="target">Fallback</Badge>}
                    </span>
                  </td>
                  {canEdit && (
                    <td className="whitespace-nowrap text-right">
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(provider)}>Edit</button>
                      <button type="button" className="btn btn-ghost btn-sm hover:text-danger" onClick={() => remove(provider)}>Delete</button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {editing && (
        <ProviderDialog
          stored={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            toast('ok', 'Provider saved');
            load();
          }}
        />
      )}
    </div>
  );
}

function ProviderDialog({ stored, onClose, onDone }: { stored: EmailProvider | null; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState<Omit<EmailProvider, 'id'> & { id?: string }>(
    stored ?? { name: '', provider: 'sendgrid', type: 'api', isDefault: false, isFallback: false, enabled: true, fromEmail: '', fromName: '', config: {} },
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (change: Partial<EmailProvider>) => setForm((f) => ({ ...f, ...change }));
  const setConfig = (change: Config) => setForm((f) => ({ ...f, config: { ...f.config, ...change } }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      if (stored) await api.updateEmailProvider(stored.id, form);
      else await api.createEmailProvider(form);
      onDone();
    } catch (err) {
      setError(errorText(err, 'The provider was not saved'));
      setSaving(false);
    }
  };

  const text = (key: 'apiKey' | 'secretKey' | 'domain' | 'accountId' | 'apiToken' | 'host' | 'username' | 'password', label: string, extra: { secret?: boolean; required?: boolean; placeholder?: string; hint?: string } = {}) => (
    <Field label={label} required={extra.required} hint={extra.hint}>
      <input
        className="input"
        type={extra.secret ? 'password' : 'text'}
        autoComplete="off"
        value={form.config[key] ?? ''}
        onChange={(e) => setConfig({ [key]: e.target.value })}
        required={extra.required}
        placeholder={extra.placeholder}
      />
    </Field>
  );

  return (
    <Dialog title={stored ? `Edit ${stored.name}` : 'Add an email provider'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice>{error}</Notice>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Service">
            <select className="input" value={form.provider} onChange={(e) => set({ provider: e.target.value })}>
              {Object.entries(SERVICES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </Field>
          <Field label="Connects by">
            <select className="input" value={form.type} onChange={(e) => set({ type: e.target.value as EmailProvider['type'] })}>
              <option value="api">API</option>
              <option value="smtp">SMTP</option>
            </select>
          </Field>
        </div>
        <Field label="Name" hint="How you recognise it in the list" required>
          <input className="input" value={form.name} onChange={(e) => set({ name: e.target.value })} required />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Sender address" required>
            <input className="input" type="email" value={form.fromEmail} onChange={(e) => set({ fromEmail: e.target.value })} required />
          </Field>
          <Field label="Sender name">
            <input className="input" value={form.fromName ?? ''} onChange={(e) => set({ fromName: e.target.value })} />
          </Field>
        </div>

        <fieldset className="space-y-4 border-t border-border pt-4">
          <legend className="sr-only">Connection</legend>
          {form.type === 'smtp' ? (
            <>
              <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_120px]">
                {text('host', 'Host', { required: true, placeholder: 'smtp.example.com' })}
                <Field label="Port" required>
                  <input className="input" type="number" value={form.config.port ?? ''} onChange={(e) => setConfig({ port: parseInt(e.target.value) })} placeholder="587" required />
                </Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                {text('username', 'Username')}
                {text('password', 'Password', { secret: true })}
              </div>
              <Toggle label="Secure connection (TLS)" checked={form.config.secure ?? false} onChange={(secure) => setConfig({ secure })} />
            </>
          ) : form.provider === 'cloudflare' ? (
            <>
              <p className="text-xs text-muted">
                The Worker sends with its own Cloudflare account. Fill these in only to send from another account.
              </p>
              {text('accountId', 'Account id')}
              {text('apiToken', 'API token', { secret: true })}
            </>
          ) : (
            <>
              {text('apiKey', form.provider === 'postmark' ? 'Server token' : 'API key', { secret: true, required: true })}
              {form.provider === 'mailjet' && text('secretKey', 'Secret key', { secret: true, required: true })}
              {form.provider === 'mailgun' && (
                <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_120px]">
                  {text('domain', 'Domain', { required: true, placeholder: 'mg.example.com' })}
                  <Field label="Region">
                    <select className="input" value={form.config.region ?? 'us'} onChange={(e) => setConfig({ region: e.target.value })}>
                      <option value="us">US</option>
                      <option value="eu">EU</option>
                    </select>
                  </Field>
                </div>
              )}
            </>
          )}
        </fieldset>

        <Toggle label="Provider is on" checked={form.enabled} onChange={(enabled) => set({ enabled })} />
        <DialogActions>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save provider'}</button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
