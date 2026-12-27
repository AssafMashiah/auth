import { Building2, Plus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { errorText, useFeedback } from '../components/feedback';
import { Badge, Card, Dialog, DialogActions, EmptyState, Field, Loading, Notice, PageHeader, Toggle } from '../components/ui';
import { api } from '../lib/api';
import { changedFields, type Tenant } from '../lib/ui-logic';

export default function Tenants() {
  const { toast } = useFeedback();
  const [tenants, setTenants] = useState<Tenant[] | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<Tenant | 'new' | null>(null);

  const load = useCallback(async () => {
    try {
      setTenants((await api.getTenants()).data ?? []);
      setError('');
    } catch (err) {
      setError(errorText(err, 'The tenants did not load'));
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const finish = (message: string) => {
    setOpen(null);
    toast('ok', message);
    load();
  };

  return (
    <>
      <PageHeader
        title="Tenants"
        description="Your customers. The admins of a tenant see and manage its projects, and nothing else here."
        actions={
          <button type="button" className="btn btn-primary" onClick={() => setOpen('new')}>
            <Plus className="h-4 w-4" aria-hidden />
            New tenant
          </button>
        }
      />
      {error && <Notice>{error}</Notice>}
      {!error && (
        <Card flush>
          {!tenants ? (
            <Loading />
          ) : tenants.length === 0 ? (
            <EmptyState icon={Building2} title="No tenants yet" />
          ) : (
            <table className="table">
              <thead>
                <tr><th>Tenant</th><th>Projects</th><th>Admins</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr>
              </thead>
              <tbody>
                {tenants.map((tenant) => (
                  <tr key={tenant.id}>
                    <td className="font-medium">{tenant.name}</td>
                    <td className="text-muted">{tenant.projects} of {tenant.maxProjects}</td>
                    <td className="text-muted">{tenant.admins}</td>
                    <td><Badge tone={tenant.enabled ? 'ok' : 'neutral'}>{tenant.enabled ? 'Active' : 'Off'}</Badge></td>
                    <td className="text-right">
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(tenant)}>Edit</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
      {open && (
        <TenantDialog
          tenant={open === 'new' ? null : open}
          onClose={() => setOpen(null)}
          onDone={() => finish(open === 'new' ? 'Tenant added. Add its first admin under Admins' : 'Tenant saved')}
        />
      )}
    </>
  );
}

function TenantDialog({ tenant, onClose, onDone }: { tenant: Tenant | null; onClose: () => void; onDone: () => void }) {
  const stored = { name: tenant?.name ?? '', maxProjects: tenant?.maxProjects ?? 3, enabled: tenant?.enabled ?? true };
  const [form, setForm] = useState(stored);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const changes = changedFields(stored, form);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      if (tenant) await api.updateTenant(tenant.id, changes);
      else await api.createTenant({ name: form.name, maxProjects: form.maxProjects });
      onDone();
    } catch (err) {
      setError(errorText(err, 'The tenant was not saved'));
      setSaving(false);
    }
  };

  return (
    <Dialog title={tenant ? 'Edit tenant' : 'New tenant'} description={tenant?.id} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice>{error}</Notice>}
        <Field label="Name" required>
          <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} minLength={2} maxLength={50} required autoFocus />
        </Field>
        <Field label="Project limit" hint="How many projects its admins can make" required>
          <input className="input" type="number" min={0} max={1000} value={form.maxProjects} onChange={(e) => setForm({ ...form, maxProjects: Number(e.target.value) })} required />
        </Field>
        {tenant && (
          <Toggle label="Its admins can sign in" checked={form.enabled} onChange={(enabled) => setForm({ ...form, enabled })} />
        )}
        <DialogActions>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving || (tenant !== null && Object.keys(changes).length === 0)}>
            {saving ? 'Saving…' : tenant ? 'Save changes' : 'Add tenant'}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
