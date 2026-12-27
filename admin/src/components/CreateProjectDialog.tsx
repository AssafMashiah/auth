import { useState, type FormEvent } from 'react';
import { TenantField } from './TenantField';
import { api } from '../lib/api';
import { lines } from '../lib/ui-logic';
import { errorText } from './feedback';
import { Dialog, DialogActions, Field, Notice } from './ui';

export function CreateProjectDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [environment, setEnvironment] = useState('production');
  const [siteUrl, setSiteUrl] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [redirectUrls, setRedirectUrls] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setSaving(true);
    try {
      const urls = lines(redirectUrls);
      const response = await api.createProject({
        name,
        description,
        environment,
        siteUrl: siteUrl.trim() || undefined,
        tenantId: tenantId || undefined,
        redirectUrls: urls.length > 0 ? urls : undefined,
      });
      onCreated(response.data.id);
    } catch (err) {
      setError(errorText(err, 'The project was not created'));
      setSaving(false);
    }
  };

  return (
    <Dialog title="New project" description="Each project has its own users, keys and sign-in settings." onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice>{error}</Notice>}
        <Field label="Name" hint="Lowercase letters, numbers, hyphens and underscores" required>
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="my-app"
            pattern="[a-z0-9_\-]+"
            minLength={3}
            maxLength={50}
            title="Lowercase letters, numbers, hyphens and underscores"
            required
            autoFocus
          />
        </Field>
        <Field label="Description">
          <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="Environment" hint="It cannot be changed later">
          <select className="input" value={environment} onChange={(e) => setEnvironment(e.target.value)}>
            <option value="production">Production</option>
            <option value="staging">Staging</option>
            <option value="development">Development</option>
          </select>
        </Field>
        <TenantField value={tenantId} onChange={setTenantId} none="The service itself" hint="Whose project it is. It cannot be changed later" />
        <Field label="Site URL" hint="Used in the links of the emails the project sends">
          <input className="input" type="url" value={siteUrl} onChange={(e) => setSiteUrl(e.target.value)} placeholder="https://myapp.com" />
        </Field>
        <Field label="Redirect URLs" hint="Where a link in an email may lead. One per line">
          <textarea className="input" rows={3} value={redirectUrls} onChange={(e) => setRedirectUrls(e.target.value)} placeholder="https://myapp.com/verify-email" />
        </Field>
        <DialogActions>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Creating…' : 'Create project'}</button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
