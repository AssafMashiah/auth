import { Plus, Users } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { errorText, useFeedback } from '../../components/feedback';
import { Badge, Card, Dialog, DialogActions, EmptyState, Field, Loading, Notice, Toggle } from '../../components/ui';
import { api } from '../../lib/api';
import { may } from '../../lib/session';
import { changedFields, humanize, storedTime } from '../../lib/ui-logic';
import { SupabaseImportDialog } from './SupabaseImportDialog';

interface UserRow {
  id: string;
  email: string;
  displayName: string | null;
  status: string;
  lastLoginAt: string | null;
  providers: string[];
}

interface UserDetail extends Omit<UserRow, 'providers'> {
  emailVerified: boolean;
}

const PAGE = 25;

export function UsersTab({ projectId }: { projectId: string }) {
  const { toast, confirm } = useFeedback();
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [dialog, setDialog] = useState<'create' | 'import' | null>(null);
  const [editing, setEditing] = useState<UserRow | null>(null);
  const [version, setVersion] = useState(0);
  const canEdit = may('admin');
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    let current = true;
    // A short wait while somebody types, so each letter is not a request.
    const timer = setTimeout(async () => {
      try {
        const response = await api.getProjectUsers(projectId, { limit: PAGE, offset: page * PAGE, search });
        if (!current) return;
        setUsers(response.data ?? []);
        setTotal(response.total ?? response.data?.length ?? 0);
        setError('');
      } catch (err) {
        if (current) setError(errorText(err, 'The users did not load'));
      }
    }, search ? 250 : 0);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [projectId, search, page, version]);

  const remove = async (user: UserRow) => {
    const sure = await confirm({ title: 'Delete this user?', body: `${user.email} loses access to this project.`, action: 'Delete user', danger: true });
    if (!sure) return;
    try {
      await api.deleteProjectUser(projectId, user.id);
      toast('ok', `${user.email} is deleted`);
      reload();
    } catch (err) {
      toast('error', errorText(err, 'The user was not deleted'));
    }
  };

  const finish = (message: string) => {
    setDialog(null);
    setEditing(null);
    toast('ok', message);
    reload();
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label="Find a user by email"
          placeholder="Find a user by email"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(0);
          }}
          className="input sm:max-w-xs"
        />
        <div className="ml-auto flex gap-2">
          {may('super_admin') && <button type="button" className="btn" onClick={() => setDialog('import')}>Import from Supabase</button>}
          {canEdit && (
            <button type="button" className="btn btn-primary" onClick={() => setDialog('create')}>
              <Plus className="h-4 w-4" aria-hidden />
              New user
            </button>
          )}
        </div>
      </div>

      {error && <Notice className="mb-4">{error}</Notice>}
      {!error && (
        <Card flush>
          {!users ? (
            <Loading />
          ) : users.length === 0 ? (
            <EmptyState icon={Users} title={search ? 'No user matches' : 'No users yet'} body={search ? 'Try another part of the address.' : 'People appear here once they sign up to this project.'} />
          ) : (
            <table className="table">
              <thead>
                <tr><th>User</th><th>Status</th><th>Signs in with</th><th>Last sign-in</th>{canEdit && <th><span className="sr-only">Actions</span></th>}</tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr key={user.id}>
                    <td>
                      <p className="font-medium">{user.displayName || user.email}</p>
                      {user.displayName && <p className="text-xs text-muted">{user.email}</p>}
                    </td>
                    <td><Badge tone={user.status === 'active' ? 'ok' : user.status === 'suspended' ? 'warn' : 'neutral'}>{humanize(user.status)}</Badge></td>
                    <td className="text-muted">{user.providers.map(humanize).join(', ') || '-'}</td>
                    <td className="whitespace-nowrap text-muted">{user.lastLoginAt ? storedTime(user.lastLoginAt).toLocaleString() : 'Never'}</td>
                    {canEdit && (
                      <td className="whitespace-nowrap text-right">
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(user)}>Edit</button>
                        <button type="button" className="btn btn-ghost btn-sm hover:text-danger" onClick={() => remove(user)}>Delete</button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {users && total > PAGE && (
        <div className="mt-4 flex items-center justify-between gap-3 text-sm text-muted">
          <span>{page * PAGE + 1} to {page * PAGE + users.length} of {total}</span>
          <div className="flex gap-2">
            <button type="button" className="btn btn-sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
            <button type="button" className="btn btn-sm" disabled={(page + 1) * PAGE >= total} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        </div>
      )}

      {dialog === 'create' && <CreateUserDialog projectId={projectId} onClose={() => setDialog(null)} onDone={() => finish('User created')} />}
      {dialog === 'import' && <SupabaseImportDialog projectId={projectId} onClose={() => { setDialog(null); reload(); }} />}
      {editing && <EditUserDialog projectId={projectId} userId={editing.id} email={editing.email} onClose={() => setEditing(null)} onDone={() => finish('User saved')} />}
    </>
  );
}

function CreateUserDialog({ projectId, onClose, onDone }: { projectId: string; onClose: () => void; onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await api.createProjectUser(projectId, { email, password, firstName: firstName || undefined, lastName: lastName || undefined });
      onDone();
    } catch (err) {
      setError(errorText(err, 'The user was not created'));
      setSaving(false);
    }
  };

  return (
    <Dialog title="New user" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice>{error}</Notice>}
        <Field label="Email" required>
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </Field>
        <Field label="Password" required>
          <input className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First name"><input className="input" value={firstName} onChange={(e) => setFirstName(e.target.value)} /></Field>
          <Field label="Last name"><input className="input" value={lastName} onChange={(e) => setLastName(e.target.value)} /></Field>
        </div>
        <DialogActions>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Creating…' : 'Create user'}</button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

const editable = (user: UserDetail) => ({
  email: user.email,
  displayName: user.displayName ?? '',
  status: user.status,
  emailVerified: user.emailVerified,
});

/** Loads the whole user first: a row of the list does not say whether the address is verified. */
function EditUserDialog({ projectId, userId, email, onClose, onDone }: {
  projectId: string;
  userId: string;
  email: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { toast } = useFeedback();
  const [stored, setStored] = useState<ReturnType<typeof editable> | null>(null);
  const [form, setForm] = useState<ReturnType<typeof editable> | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api.getProjectUser(projectId, userId)
      .then((response) => {
        setStored(editable(response.data));
        setForm(editable(response.data));
      })
      .catch((err) => setError(errorText(err, 'The user did not load')));
  }, [projectId, userId]);

  const changes = stored && form ? { ...changedFields(stored, form), ...(password.trim() && { password }) } : {};

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.updateProjectUser(projectId, userId, changes);
      onDone();
    } catch (err) {
      setError(errorText(err, 'The user was not saved'));
      setBusy(false);
    }
  };

  const resend = async () => {
    setBusy(true);
    try {
      await api.resendVerificationEmail(projectId, userId);
      setError('');
      toast('ok', `Verification email sent to ${email}`);
      onClose();
    } catch (err) {
      setError(errorText(err, 'The verification email was not sent'));
      setBusy(false);
    }
  };

  return (
    <Dialog title="Edit user" description={email} onClose={onClose}>
      {error && <Notice className="mb-4">{error}</Notice>}
      {!form ? (
        !error && <Loading />
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <Field label="Email" required>
            <input className="input" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
          </Field>
          <Field label="Name">
            <input className="input" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} />
          </Field>
          <Field label="Status">
            <select className="input" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
              <option value="deleted">Deleted</option>
            </select>
          </Field>
          <Field label="New password" hint="Leave it empty to keep the current one">
            <input className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Toggle label="Email is verified" checked={form.emailVerified} onChange={(emailVerified) => setForm({ ...form, emailVerified })} />
          <DialogActions>
            {!stored!.emailVerified && (
              <button type="button" className="btn mr-auto" onClick={resend} disabled={busy}>Send verification email</button>
            )}
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy || Object.keys(changes).length === 0}>Save changes</button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}
