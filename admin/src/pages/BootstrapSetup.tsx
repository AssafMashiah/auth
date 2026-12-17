import { FormEvent, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { SignedOutPage } from '../components/SignedOutPage';
import { Field, Notice } from '../components/ui';
import { api } from '../lib/api';

export default function BootstrapSetup() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [bootstrapSecret, setBootstrapSecret] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [needsPassword, setNeedsPassword] = useState(true);
  const token = searchParams.get('token');

  useEffect(() => {
    api.getLoginOptions().then((response) => setNeedsPassword(response.data!.password)).catch(() => {});
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!token) {
      setError('This setup URL is missing its token. Request a new setup URL.');
      return;
    }

    try {
      setSubmitting(true);
      setError('');
      const response = await fetch('/api/admin/bootstrap/complete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Auth-Bootstrap-Secret': bootstrapSecret,
        },
        body: JSON.stringify({ token, email, displayName, ...(needsPassword && { password }) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Initial setup failed');
      navigate('/login', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Initial setup failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SignedOutPage>
      <h1 className="display text-center text-2xl">Create the first super admin</h1>
      <p className="mt-1 text-center text-muted">This setup address works once.</p>
      <form onSubmit={submit} className="mt-8 space-y-4">
        {error && <Notice>{error}</Notice>}
        <Field label="Email" hint={needsPassword ? undefined : 'The address of your Google account. You will sign in with Google.'}>
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </Field>
        <Field label="Name">
          <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
        </Field>
        {needsPassword && (
          <Field label="Password" hint="At least 12 characters">
            <input className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={12} required />
          </Field>
        )}
        <Field label="Bootstrap secret" hint="The one set when the service was deployed">
          <input className="input" type="password" autoComplete="off" value={bootstrapSecret} onChange={(e) => setBootstrapSecret(e.target.value)} required />
        </Field>
        <button type="submit" className="btn btn-primary w-full" disabled={submitting}>{submitting ? 'Creating…' : 'Create super admin'}</button>
      </form>
    </SignedOutPage>
  );
}
