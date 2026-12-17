import { useEffect, useState, FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';

const GOOGLE_ERRORS: Record<string, string> = {
  google_unavailable: 'Google sign-in is not set up on this service.',
  google_cancelled: 'Google sign-in was cancelled.',
  google_expired: 'That sign-in took too long or was started in another browser. Try again.',
  google_failed: 'Google could not confirm the sign-in. Try again.',
  google_no_admin: 'That Google account is not an admin here. Ask a super admin to add its address.',
};

interface LoginProps {
  onLogin: () => void;
}

export default function Login({ onLogin }: LoginProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [options, setOptions] = useState<{ google: boolean; password: boolean } | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();

  useEffect(() => {
    api.getLoginOptions()
      .then((response) => setOptions(response.data!))
      // An unreachable service fails the same way on submit, where the reason is shown.
      .catch(() => setOptions({ google: false, password: true }));
  }, []);

  // Back from Google: the session is in a cookie already, so ask who signed in.
  useEffect(() => {
    const failure = searchParams.get('error');
    const signedIn = searchParams.get('signed_in');
    if (!failure && !signedIn) return;
    setSearchParams({}, { replace: true });

    if (failure) {
      setError(GOOGLE_ERRORS[failure] ?? 'Google sign-in failed. Try again.');
      return;
    }
    api.whoami()
      .then((response) => {
        localStorage.setItem('admin_user', JSON.stringify(response.data!.admin));
        onLogin();
      })
      .catch(() => setError('Google sign-in worked, but this browser did not keep the session. Try again.'));
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const response = await api.login(email, password);
      // Store current user info
      if (response.data) {
        if (response.data.admin) {
          localStorage.setItem(
            "admin_user",
            JSON.stringify(response.data.admin),
          );
        }

      }
      onLogin();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-page">
      <div className="card max-w-md w-full p-8">
        <div className="text-center mb-8 flex flex-col items-center">
          <img src="/admin/logo.svg" alt="Auth Service" className="h-24 w-auto mb-6 dark:hidden" />
          <img src="/admin/logo_dark.svg" alt="Auth Service" className="h-24 w-auto mb-6 hidden dark:block" />
          <h1 className="text-3xl font-bold text-text-primary mb-2">Auth Service Admin</h1>
          <p className="text-text-secondary">Sign in to manage your authentication service</p>
        </div>

        {error && (
          <div className="bg-danger-bg border border-danger/20 text-danger-text px-4 py-3 rounded-md text-sm mb-6">
            {error}
          </div>
        )}

        {options?.google && (
          <a href="/api/admin/google/start" data-testid="google-login" className="btn btn-secondary w-full flex items-center justify-center">
            <svg className="w-5 h-5 mr-3" viewBox="0 0 48 48" aria-hidden="true">
              <path fill="#EA4335" d="M24 9.5c3.5 0 6.7 1.2 9.2 3.6l6.9-6.9C35.9 2.4 30.5 0 24 0 14.6 0 6.5 5.4 2.6 13.2l8 6.2C12.4 13.7 17.7 9.5 24 9.5z" />
              <path fill="#4285F4" d="M47 24.6c0-1.6-.2-3.1-.4-4.6H24v9h12.9c-.6 3-2.2 5.5-4.8 7.2l7.7 6C44.4 38 47 31.8 47 24.6z" />
              <path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-8-6.2C1 16.5 0 20.1 0 24s1 7.5 2.6 10.8l7.9-6.2z" />
              <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.2 1.4-4.9 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-9.9l-8 6.2C6.5 42.6 14.6 48 24 48z" />
            </svg>
            Sign in with Google
          </a>
        )}

        {options?.google && options.password && (
          <p className="text-center text-sm text-text-secondary my-6">or use your password</p>
        )}

        {options && !options.google && !options.password && (
          <p className="text-center text-sm text-text-secondary">
            No way to sign in is set up. Check the admin login settings of the Worker.
          </p>
        )}

        {options?.password && (
          <form onSubmit={handleSubmit} className="space-y-6">
            <div>
              <label htmlFor="email" className="block text-sm font-medium text-text-secondary mb-2">
                Email
              </label>
              <input
                id="email"
                data-testid="email-input"
                name="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="input w-full"
                placeholder="you@example.com"
                required
                autoFocus
              />
            </div>

            <div>
              <label htmlFor="password" className="block text-sm font-medium text-text-secondary mb-2">
                Password
              </label>
              <input
                id="password"
                data-testid="password-input"
                name="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="input w-full"
                placeholder="••••••••"
                required
              />
            </div>

            <button
              id="login-submit"
              data-testid="login-submit"
              type="submit"
              disabled={loading}
              className="btn btn-primary w-full disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? 'Signing in...' : 'Sign In'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
