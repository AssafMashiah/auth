import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { mayOnService } from '../lib/session';
import type { Tenant } from '../lib/ui-logic';
import { Field } from './ui';

/** Choose a tenant, or none. It shows only where the service has tenants, to an admin who runs them. */
export function TenantField({ value, onChange, none, hint }: {
  value: string;
  onChange: (id: string) => void;
  /** What no tenant means here. */
  none: string;
  hint: string;
}) {
  const [tenants, setTenants] = useState<Tenant[]>([]);
  useEffect(() => {
    if (!mayOnService('super_admin')) return;
    api.getTenants().then(({ data }) => setTenants(data ?? [])).catch(() => {});
  }, []);

  if (tenants.length === 0) return null;
  return (
    <Field label="Tenant" hint={hint}>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{none}</option>
        {tenants.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
    </Field>
  );
}
