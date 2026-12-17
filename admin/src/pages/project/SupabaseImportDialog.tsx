import { useState } from 'react';
import { errorText } from '../../components/feedback';
import { Dialog, DialogActions, Field, Loading, Notice, Toggle } from '../../components/ui';
import { api } from '../../lib/api';
import { downloadCsv } from '../../lib/download';

interface Preview {
  totalCount: number;
  sampleUsers: Array<{ email: string; displayName: string | null; hasPassword: boolean; hasOAuth: boolean }>;
}

interface Result {
  imported: number;
  totalUsers: number;
  skipped: number;
  failed: number;
  errors?: Array<{ email: string; reason: string }>;
}

const OPTIONS = [
  ['skipExisting', 'Skip people who are here already', 'Matched by email'],
  ['preserveIds', 'Keep their user ids', undefined],
  ['importMetadata', 'Bring their metadata', undefined],
  ['preserveOAuth', 'Keep their linked sign-in providers', undefined],
] as const;

export function SupabaseImportDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [options, setOptions] = useState({ batchSize: 100, skipExisting: true, preserveIds: false, importMetadata: true, preserveOAuth: true });
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (action: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  const connect = () => run(async () => {
    const check = await api.validateSupabaseConnection(projectId, url, key);
    if (!check.success) throw new Error(check.error || 'Supabase refused the key');
    setPreview((await api.getSupabaseImportPreview(projectId, url, key, 5)).data!);
  }, 'Supabase did not answer');

  const start = () => run(async () => {
    setResult((await api.importFromSupabase(projectId, { supabaseUrl: url, supabaseServiceKey: key, options })).data!);
  }, 'The import failed');

  return (
    <Dialog title="Import users from Supabase" wide onClose={onClose}>
      {error && <Notice className="mb-4">{error}</Notice>}

      {result ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[['Imported', result.imported], ['Skipped', result.skipped], ['Failed', result.failed], ['In Supabase', result.totalUsers]].map(([label, value]) => (
              <div key={label} className="rounded border border-border p-4">
                <p className="text-xs text-muted">{label}</p>
                <p className="display mt-2 text-3xl leading-none">{value}</p>
              </div>
            ))}
          </div>
          {!!result.errors?.length && (
            <div className="rounded border border-border">
              <div className="max-h-48 overflow-y-auto">
                <table className="table">
                  <thead><tr><th>Email</th><th>Why it failed</th></tr></thead>
                  <tbody>
                    {result.errors.map((failure, i) => (
                      <tr key={i}><td>{failure.email}</td><td className="text-danger">{failure.reason}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <DialogActions>
            {!!result.errors?.length && (
              <button
                type="button"
                className="btn mr-auto"
                onClick={() => downloadCsv('import-errors', [['Email', 'Reason'], ...result.errors!.map((e) => [e.email, e.reason])])}
              >
                Download the errors
              </button>
            )}
            <button type="button" className="btn btn-primary" onClick={onClose}>Done</button>
          </DialogActions>
        </div>
      ) : busy && preview ? (
        <div role="status">
          <p className="text-muted">Importing {preview.totalCount} users. Keep this window open.</p>
          <Loading />
        </div>
      ) : preview ? (
        <div className="space-y-5">
          <Notice tone="ok">Connected. {preview.totalCount} users to import. The first {preview.sampleUsers.length}:</Notice>
          <div className="overflow-x-auto rounded border border-border">
            <table className="table">
              <thead><tr><th>Email</th><th>Name</th><th>Password</th><th>Linked provider</th></tr></thead>
              <tbody>
                {preview.sampleUsers.map((user) => (
                  <tr key={user.email}>
                    <td>{user.email}</td>
                    <td className="text-muted">{user.displayName || '-'}</td>
                    <td className="text-muted">{user.hasPassword ? 'Yes' : 'No'}</td>
                    <td className="text-muted">{user.hasOAuth ? 'Yes' : 'No'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="space-y-3">
            {OPTIONS.map(([name, label, hint]) => (
              <Toggle key={name} label={label} hint={hint} checked={options[name]} onChange={(on) => setOptions({ ...options, [name]: on })} />
            ))}
          </div>
          <DialogActions>
            <button type="button" className="btn" onClick={() => setPreview(null)}>Back</button>
            <button type="button" className="btn btn-primary" onClick={start}>Import {preview.totalCount} users</button>
          </DialogActions>
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            connect();
          }}
        >
          <Notice tone="warn">Supabase does not hand over passwords. Each person sets a new one by email after the import.</Notice>
          <Field label="Supabase project URL" required>
            <input className="input" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://xxxxx.supabase.co" required autoFocus />
          </Field>
          <Field label="Service role key" hint="In Supabase: Settings, API, service_role key" required>
            <input className="input" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} required />
          </Field>
          <DialogActions>
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}
