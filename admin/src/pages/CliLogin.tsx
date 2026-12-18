import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SignedOutPage } from '../components/SignedOutPage';
import { errorText } from '../components/feedback';
import { Notice } from '../components/ui';
import { api } from '../lib/api';
import { answerUrl, forgetCliLogin, readCliRequest, rememberCliLogin } from '../lib/cli-login';

/** Where `authctl login` sends an admin: say who asks for what, and wait for a yes. */
export default function CliLogin() {
  const { search } = useLocation();
  const navigate = useNavigate();
  const request = readCliRequest(search);
  const [email, setEmail] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Ask the service who is signed in. When nobody is, the app goes to the login page and later comes back here.
  useEffect(() => {
    if (!request) return;
    rememberCliLogin(search);
    api.whoami()
      .then((response) => setEmail(response.data!.admin.email))
      .catch((err) => setError(errorText(err, 'Could not load your account')));
  }, [search]);

  if (!request) {
    return (
      <SignedOutPage>
        <h1 className="display text-center text-2xl">This link is not complete</h1>
        <p className="mt-2 text-center text-muted">Run the command again and use the link it opens.</p>
      </SignedOutPage>
    );
  }

  const answer = (url: string | null) => {
    forgetCliLogin();
    if (url) window.location.replace(url);
  };

  const approve = async () => {
    setError('');
    setBusy(true);
    try {
      const { state: _state, port, ...body } = request;
      const given = (await api.approveCli(body)).data!.code;
      answer(answerUrl(request, { code: given }));
      if (!port) setCode(given);
    } catch (err) {
      setError(errorText(err, 'Could not approve'));
      setBusy(false);
    }
  };

  const decline = () => {
    const url = answerUrl(request, { error: 'denied' });
    answer(url);
    if (!url) navigate('/dashboard', { replace: true });
  };

  if (code) {
    return (
      <SignedOutPage>
        <h1 className="display text-center text-2xl">Copy this code</h1>
        <p className="mt-1 text-center text-muted">Paste it where the command is waiting. It works once, for five minutes.</p>
        <div className="mt-8 space-y-4">
          <code data-testid="cli-code" className="card block break-all p-4 text-center font-mono text-sm">{code}</code>
          <button
            type="button"
            className="btn btn-primary w-full"
            onClick={() => navigator.clipboard.writeText(code).then(() => setCopied(true))}
          >
            {copied ? 'Copied' : 'Copy code'}
          </button>
        </div>
      </SignedOutPage>
    );
  }

  const facts: Array<[string, string]> = [
    ['Name', request.name],
    ['Can', request.scope === 'read' ? 'Read only' : 'Read and change'],
    ['Where', request.projectId ? `Project ${request.projectId}` : 'Everything your role allows'],
    ['Until', new Date(Date.now() + request.expiresInDays * 86400_000).toLocaleDateString(undefined, { dateStyle: 'long' })],
  ];

  return (
    <SignedOutPage>
      <h1 className="display text-center text-2xl">Let the command line in?</h1>
      <p className="mt-1 text-center text-muted">{email ? `It will act as ${email}.` : 'Checking your account…'}</p>

      <div className="mt-8 space-y-4">
        {error && <Notice>{error}</Notice>}
        <dl className="card divide-y divide-border px-5">
          {facts.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-4 py-3 text-sm">
              <dt className="text-muted">{label}</dt>
              <dd className="min-w-0 break-words text-right font-medium">{value}</dd>
            </div>
          ))}
        </dl>
        <Notice tone="warn">Approve only if you ran authctl yourself a moment ago.</Notice>
        <button type="button" data-testid="cli-approve" className="btn btn-primary h-11 w-full" disabled={busy || !email} onClick={approve}>
          {busy ? 'Approving…' : 'Approve'}
        </button>
        <button type="button" className="btn h-11 w-full" disabled={busy} onClick={decline}>Cancel</button>
      </div>
    </SignedOutPage>
  );
}
