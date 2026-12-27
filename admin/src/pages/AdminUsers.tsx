import { Plus, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { TenantField } from '../components/TenantField';
import { errorText, useFeedback } from '../components/feedback';
import { Badge, Card, Dialog, DialogActions, EmptyState, Field, Loading, Notice, PageHeader, Toggle } from '../components/ui';
import { api } from '../lib/api';
import { storedAdmin } from '../lib/session';
import { changedFields, humanize, storedTime } from '../lib/ui-logic';

interface AdminUser {
  id: string;
  email: string;
  displayName: string;
  role: string;
  enabled: boolean;
  googleLinked?: boolean;
  tenantId?: string | null;
  createdAt: string;
}

interface LoginOptions {
  google: boolean;
  password: boolean;
}

const ROLES = [
  { value: 'super_admin', label: 'Super admin', can: 'Can do everything, and manages the other admins' },
  { value: 'admin', label: 'Admin', can: 'Manages projects and their users' },
  { value: 'viewer', label: 'Viewer', can: 'Sees projects and users, changes nothing' },
];

/** The API's own rule for an admin password. */
const MIN_PASSWORD = 12;

export default function AdminUsers() {
  const { toast, confirm } = useFeedback();
  const [admins, setAdmins] = useState<AdminUser[] | null>(null);
  const [error, setError] = useState('');
  const [options, setOptions] = useState<LoginOptions>({ google: false, password: true });
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<AdminUser | null>(null);
  const [changingPassword, setChangingPassword] = useState<AdminUser | null>(null);

  const load = useCallback(async () => {
    try {
      setAdmins((await api.getAdminUsers()).data ?? []);
      setError('');
    } catch (err) {
      setError(errorText(err, 'The admins did not load'));
    }
  }, []);

  useEffect(() => {
    load();
    api.getLoginOptions().then((response) => setOptions(response.data!)).catch(() => {});
  }, [load]);

  const remove = async (admin: AdminUser) => {
    const sure = await confirm({ title: 'Delete this admin?', body: `${admin.email} can no longer sign in here.`, action: 'Delete admin', danger: true });
    if (!sure) return;
    try {
      await api.deleteAdminUser(admin.id);
      toast('ok', `${admin.email} is deleted`);
      load();
    } catch (err) {
      toast('error', errorText(err, 'The admin was not deleted'));
    }
  };

  const finish = (message: string) => {
    setCreating(false);
    setEditing(null);
    setChangingPassword(null);
    toast('ok', message);
    load();
  };

  return (
    <>
      <PageHeader
        title="Admins"
        description="The people who can sign in here."
        actions={
          <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" aria-hidden />
            New admin
          </button>
        }
      />
      {error && <Notice>{error}</Notice>}
      {!error && (
        <Card flush>
          {!admins ? (
            <Loading />
          ) : admins.length === 0 ? (
            <EmptyState icon={ShieldCheck} title="No admins yet" />
          ) : (
            <table className="table">
              <thead>
                <tr><th>Admin</th><th>Role</th><th>Status</th>{options.google && <th>Google</th>}<th>Added</th><th><span className="sr-only">Actions</span></th></tr>
              </thead>
              <tbody>
                {admins.map((admin) => (
                  <tr key={admin.id}>
                    <td>
                      <p className="font-medium">{admin.displayName}</p>
                      <p className="text-xs text-muted">{admin.email}{admin.tenantId && ` · ${admin.tenantId}`}</p>
                    </td>
                    <td><Badge tone={admin.role === 'super_admin' ? 'accent' : 'neutral'}>{humanize(admin.role)}</Badge></td>
                    <td><Badge tone={admin.enabled ? 'ok' : 'neutral'}>{admin.enabled ? 'Active' : 'Off'}</Badge></td>
                    {options.google && <td className="text-muted">{admin.googleLinked ? 'Linked' : 'Not yet'}</td>}
                    <td className="whitespace-nowrap text-muted">{storedTime(admin.createdAt).toLocaleDateString()}</td>
                    <td className="whitespace-nowrap text-right">
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(admin)}>Edit</button>
                      <button type="button" className="btn btn-ghost btn-sm hover:text-danger" onClick={() => remove(admin)}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {creating && <CreateAdminDialog options={options} onClose={() => setCreating(false)} onDone={() => finish('Admin added')} />}
      {editing && (
        <EditAdminDialog
          admin={editing}
          onClose={() => setEditing(null)}
          onDone={() => finish('Admin saved')}
          onChangePassword={options.password ? () => {
            setChangingPassword(editing);
            setEditing(null);
          } : undefined}
        />
      )}
      {changingPassword && <PasswordDialog admin={changingPassword} onClose={() => setChangingPassword(null)} onDone={() => finish('Password changed')} />}
    </>
  );
}

function RoleField({ role, tenant, onChange }: { role: string; tenant?: boolean; onChange: (role: string) => void }) {
  return (
    <Field label="Role" hint={ROLES.find((r) => r.value === role)?.can}>
      <select className="input" value={role} onChange={(e) => onChange(e.target.value)}>
        {ROLES.filter(({ value }) => !tenant || value !== 'super_admin').map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select>
    </Field>
  );
}

function CreateAdminDialog({ options, onClose, onDone }: { options: LoginOptions; onClose: () => void; onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState('admin');
  const [tenantId, setTenantId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await api.createAdminUser({ email, password: password || undefined, displayName, role, tenantId: tenantId || undefined });
      onDone();
    } catch (err) {
      setError(errorText(err, 'The admin was not added'));
      setSaving(false);
    }
  };

  return (
    <Dialog
      title="New admin"
      description={options.password ? undefined : 'They sign in with the Google account of this address.'}
      onClose={onClose}
    >
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice>{error}</Notice>}
        <Field label="Email" required>
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </Field>
        <Field label="Name" required>
          <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
        </Field>
        {options.password && (
          <Field
            label="Password"
            hint={options.google ? 'Leave it empty for Google sign-in only' : `At least ${MIN_PASSWORD} characters`}
            required={!options.google}
          >
            <input className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={MIN_PASSWORD} required={!options.google} />
          </Field>
        )}
        <TenantField
          value={tenantId}
          onChange={(id) => {
            setTenantId(id);
            if (id && role === 'super_admin') setRole('admin');
          }}
          none="None, they run this service"
          hint="An admin of a tenant sees only its projects. It cannot be changed later"
        />
        <RoleField role={role} tenant={Boolean(tenantId)} onChange={setRole} />
        <DialogActions>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Adding…' : 'Add admin'}</button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

const editable = ({ email, displayName, role, enabled }: AdminUser) => ({ email, displayName, role, enabled });

function EditAdminDialog({ admin, onClose, onDone, onChangePassword }: {
  admin: AdminUser;
  onClose: () => void;
  onDone: () => void;
  /** Left out where password login is off. */
  onChangePassword?: () => void;
}) {
  const [form, setForm] = useState(editable(admin));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const changes = changedFields(editable(admin), form);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await api.updateAdminUser(admin.id, changes);
      // The menu shows who is signed in, so it needs to hear about a change to that admin.
      const me = storedAdmin();
      if (me.id === admin.id || me.email === admin.email) {
        localStorage.setItem('admin_user', JSON.stringify({ ...me, ...changes }));
        window.dispatchEvent(new Event('admin-user-updated'));
      }
      onDone();
    } catch (err) {
      setError(errorText(err, 'The admin was not saved'));
      setSaving(false);
    }
  };

  return (
    <Dialog title="Edit admin" description={admin.email} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice>{error}</Notice>}
        <Field label="Email" required>
          <input className="input" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
        </Field>
        <Field label="Name" required>
          <input className="input" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} required />
        </Field>
        <RoleField role={form.role} tenant={Boolean(admin.tenantId)} onChange={(role) => setForm({ ...form, role })} />
        <Toggle label="Can sign in" checked={form.enabled} onChange={(enabled) => setForm({ ...form, enabled })} />
        <DialogActions>
          {onChangePassword && <button type="button" className="btn mr-auto" onClick={onChangePassword}>Change password</button>}
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving || Object.keys(changes).length === 0}>{saving ? 'Saving…' : 'Save changes'}</button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function PasswordDialog({ admin, onClose, onDone }: { admin: AdminUser; onClose: () => void; onDone: () => void }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [again, setAgain] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (newPassword !== again) {
      setError('The two new passwords differ');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await api.changeAdminPassword(admin.id, { currentPassword, newPassword });
      onDone();
    } catch (err) {
      setError(errorText(err, 'The password was not changed'));
      setSaving(false);
    }
  };

  return (
    <Dialog title="Change password" description={admin.email} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice>{error}</Notice>}
        <Field label="Current password" required>
          <input className="input" type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required autoFocus />
        </Field>
        <Field label="New password" hint="At least 8 characters" required>
          <input className="input" type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} minLength={8} required />
        </Field>
        <Field label="New password again" required>
          <input className="input" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} minLength={8} required />
        </Field>
        <DialogActions>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Changing…' : 'Change password'}</button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
