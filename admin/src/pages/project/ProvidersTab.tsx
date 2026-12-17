import { KeyRound, Plus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { errorText, useFeedback } from '../../components/feedback';
import { Badge, Card, Dialog, DialogActions, EmptyState, Field, Loading, Notice, Toggle } from '../../components/ui';
import { api } from '../../lib/api';
import { may } from '../../lib/session';
import { storedTime } from '../../lib/ui-logic';

interface Provider {
  id: string;
  providerName: string;
  clientId: string;
  enabled: boolean;
  createdAt: string;
}

const NAMES: Record<string, string> = { google: 'Google', github: 'GitHub', microsoft: 'Microsoft', apple: 'Apple', custom: 'Custom' };

const maskId = (id: string) => (id.length <= 8 ? '••••' : `${id.slice(0, 4)}…${id.slice(-4)}`);

export function ProvidersTab({ projectId }: { projectId: string }) {
  const { toast, confirm } = useFeedback();
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      setProviders((await api.getOAuthProviders(projectId)).data ?? []);
      setError('');
    } catch (err) {
      setError(errorText(err, 'The providers did not load'));
    }
  }, [projectId]);

  useEffect(() => {
    load();
  }, [load]);

  const remove = async (provider: Provider) => {
    const name = NAMES[provider.providerName] ?? provider.providerName;
    const sure = await confirm({ title: `Remove ${name}?`, body: `People can no longer sign in to this project with ${name}.`, action: 'Remove', danger: true });
    if (!sure) return;
    try {
      await api.deleteOAuthProvider(projectId, provider.id);
      toast('ok', `${name} is removed`);
      load();
    } catch (err) {
      toast('error', errorText(err, `${name} was not removed`));
    }
  };

  const canEdit = may('super_admin');
  const add = canEdit && (
    <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
      <Plus className="h-4 w-4" aria-hidden />
      Add provider
    </button>
  );

  return (
    <>
      {error && <Notice className="mb-4">{error}</Notice>}
      {!error && (
        <>
          {!!providers?.length && <div className="mb-4 flex justify-end">{add}</div>}
          <Card flush>
            {!providers ? (
              <Loading rows={2} />
            ) : providers.length === 0 ? (
              <EmptyState icon={KeyRound} title="No sign-in providers yet" body="Add Google, GitHub or Microsoft so people can sign in without a password." action={add} />
            ) : (
              <table className="table">
                <thead><tr><th>Provider</th><th>Client id</th><th>Status</th><th>Added</th>{canEdit && <th><span className="sr-only">Actions</span></th>}</tr></thead>
                <tbody>
                  {providers.map((provider) => (
                    <tr key={provider.id}>
                      <td className="font-medium">{NAMES[provider.providerName] ?? provider.providerName}</td>
                      <td className="mono text-muted">{maskId(provider.clientId)}</td>
                      <td><Badge tone={provider.enabled ? 'ok' : 'neutral'}>{provider.enabled ? 'On' : 'Off'}</Badge></td>
                      <td className="text-muted">{storedTime(provider.createdAt).toLocaleDateString()}</td>
                      {canEdit && (
                        <td className="text-right">
                          <button type="button" className="btn btn-ghost btn-sm hover:text-danger" onClick={() => remove(provider)}>Remove</button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </>
      )}
      {adding && (
        <AddProviderDialog
          projectId={projectId}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            toast('ok', 'Provider added');
            load();
          }}
        />
      )}
    </>
  );
}

function AddProviderDialog({ projectId, onClose, onDone }: { projectId: string; onClose: () => void; onDone: () => void }) {
  const [providerName, setProviderName] = useState('google');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await api.configureOAuth(projectId, { providerName, clientId, clientSecret, enabled });
      onDone();
    } catch (err) {
      setError(errorText(err, 'The provider was not added'));
      setSaving(false);
    }
  };

  return (
    <Dialog title="Add a sign-in provider" description="Create a client with the provider first, then paste its id and secret here." onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice>{error}</Notice>}
        <Field label="Provider">
          <select className="input" value={providerName} onChange={(e) => setProviderName(e.target.value)}>
            <option value="google">Google</option>
            <option value="github">GitHub</option>
            <option value="microsoft">Microsoft</option>
          </select>
        </Field>
        <Field label="Client id" required>
          <input className="input mono" value={clientId} onChange={(e) => setClientId(e.target.value)} required autoComplete="off" />
        </Field>
        <Field label="Client secret" required>
          <input className="input mono" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} required autoComplete="off" />
        </Field>
        <Toggle label="Provider is on" checked={enabled} onChange={setEnabled} />
        <DialogActions>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Adding…' : 'Add provider'}</button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
