import { useState, type FormEvent } from 'react';
import { ArrowRight, Lock, Mail, Play, ShieldCheck, User, UserCog, UserPlus } from 'lucide-react';
import { loginWithEmail, loginWithGoogle, registerWithEmail } from '../auth/firebase';
import { ReweDigitalLogo } from '../components/ReweDigitalLogo';
import type { AuthUser, UserRole } from '../types/parking';

interface LoginPageProps {
  firebaseEnabled: boolean;
  demoSwitchEnabled: boolean;
  onCredentialLogin: (email: string, password: string) => Promise<AuthUser>;
  onSwitchProfile: (role: UserRole) => Promise<AuthUser>;
}

export function LoginPage({
  firebaseEnabled,
  demoSwitchEnabled,
  onCredentialLogin,
  onSwitchProfile,
}: LoginPageProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [switchingAction, setSwitchingAction] = useState<'preview' | UserRole | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isBusy = loading || switchingAction !== null;

  const handleGoogleLogin = async () => {
    setError(null);
    setLoading(true);
    try {
      await loginWithGoogle();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Sign-In failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleEmailSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password) {
      setError('Please enter both email and password.');
      return;
    }

    setLoading(true);
    try {
      if (firebaseEnabled) {
        if (mode === 'login') {
          await loginWithEmail(email.trim(), password);
        } else {
          await registerWithEmail(email.trim(), password);
        }
      } else {
        await onCredentialLogin(email.trim(), password);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleQuickDemo = async (role: UserRole, action: 'preview' | UserRole = role) => {
    setError(null);
    setSwitchingAction(action);
    try {
      await onSwitchProfile(role);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to enter demo profile.');
    } finally {
      setSwitchingAction(null);
    }
  };

  return (
    <div className="flex min-h-screen flex-col justify-center bg-gradient-to-br from-rewe-navy via-rewe-navy to-rewe-midnight px-4 py-10">
      <div className="mx-auto w-full max-w-md space-y-6">
        {/* REWE digital Hero Header */}
        <div className="space-y-3 text-center">
          <div className="flex justify-center">
            <div className="rounded-2xl border border-white/15 bg-white/5 px-4 py-3 backdrop-blur">
              <ReweDigitalLogo variant="dark-bg" />
            </div>
          </div>
          <div>
            <h1 className="text-3xl font-extrabold tracking-tight text-white">
              Parking<span className="text-rewe-lime">TA</span>
            </h1>
            <p className="mt-1.5 inline-flex items-center gap-1.5 rounded-full border border-rewe-lime/30 bg-rewe-lime/15 px-3 py-0.5 text-xs font-semibold text-rewe-lime">
              <ShieldCheck className="h-3.5 w-3.5" />
              Málaga TechPark PTA · Employee Portal
            </p>
          </div>
        </div>

        {/* Auth Card */}
        <div className="rounded-3xl border border-white/10 bg-white p-6 shadow-2xl sm:p-8">
          {error && (
            <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
              {error}
            </div>
          )}

          {/* Google Sign-In (when Firebase Auth is configured) */}
          {firebaseEnabled && (
            <>
              <button
                type="button"
                onClick={handleGoogleLogin}
                disabled={isBusy}
                className="flex w-full items-center justify-center gap-2.5 rounded-full border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-rewe-midnight shadow-sm transition hover:bg-rewe-surface active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
                  />
                </svg>
                <span>Sign in with Google</span>
              </button>

              <div className="my-5 flex items-center gap-3">
                <div className="h-px flex-1 bg-slate-200" />
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  or with email
                </span>
                <div className="h-px flex-1 bg-slate-200" />
              </div>
            </>
          )}

          <form onSubmit={handleEmailSubmit} className="space-y-4">
            <div>
              <label htmlFor="email" className="block text-xs font-semibold text-rewe-midnight">
                Work Email
              </label>
              <div className="relative mt-1">
                <Mail className="pointer-events-none absolute left-3.5 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  id="email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="youssef.ayad@rewe-group.com"
                  disabled={isBusy}
                  className="w-full rounded-xl border border-slate-300 py-2 pl-10 pr-3 text-sm text-rewe-midnight placeholder:text-slate-400 focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20 disabled:bg-slate-50"
                />
              </div>
            </div>

            <div>
              <label htmlFor="password" className="block text-xs font-semibold text-rewe-midnight">
                Password
              </label>
              <div className="relative mt-1">
                <Lock className="pointer-events-none absolute left-3.5 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  id="password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  disabled={isBusy}
                  className="w-full rounded-xl border border-slate-300 py-2 pl-10 pr-3 text-sm text-rewe-midnight placeholder:text-slate-400 focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20 disabled:bg-slate-50"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isBusy}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-rewe-navy px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-rewe-navyLight active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {mode === 'login' ? (
                <>
                  <span>{loading ? 'Signing in…' : 'Sign In'}</span>
                  <ArrowRight className="h-4 w-4 text-rewe-lime" />
                </>
              ) : (
                <>
                  <UserPlus className="h-4 w-4 text-rewe-lime" />
                  <span>{loading ? 'Creating account…' : 'Create Account'}</span>
                </>
              )}
            </button>
          </form>

          {firebaseEnabled && (
            <div className="mt-4 text-center text-xs text-slate-500">
              {mode === 'login' ? (
                <button
                  type="button"
                  onClick={() => setMode('register')}
                  className="font-semibold text-rewe-navy hover:underline"
                >
                  First time? Create a Firebase account
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setMode('login')}
                  className="font-semibold text-rewe-navy hover:underline"
                >
                  Already have an account? Sign in
                </button>
              )}
            </div>
          )}

          {/* One-Click Local Preview & Demo Role Switcher (Admin vs Normal User) */}
          {demoSwitchEnabled && (
            <div className="mt-6 space-y-3 border-t border-slate-200 pt-5">
              <p className="text-center text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Local Preview &amp; RBAC Quick Access
              </p>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleQuickDemo('admin', 'preview')}
                className="flex w-full items-center justify-center gap-2 rounded-full bg-rewe-lime px-5 py-2.5 text-sm font-extrabold text-rewe-navy shadow-sm transition hover:bg-rewe-limeHover active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Play className="h-4 w-4 fill-current" />
                <span>
                  {switchingAction === 'preview'
                    ? 'Entering Local Preview…'
                    : 'Continue in Local Preview Mode'}
                </span>
              </button>

              <div className="grid gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleQuickDemo('admin', 'admin')}
                  className="flex items-center justify-center gap-2 rounded-full border border-rewe-navy bg-rewe-navy px-4 py-2 text-xs font-bold text-rewe-lime transition hover:bg-rewe-navyLight disabled:opacity-60"
                >
                  <UserCog className="h-4 w-4" />
                  <span>{switchingAction === 'admin' ? 'Entering…' : 'Demo Admin'}</span>
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleQuickDemo('user', 'user')}
                  className="flex items-center justify-center gap-2 rounded-full border border-rewe-iceBorder bg-rewe-ice px-4 py-2 text-xs font-bold text-rewe-navy transition hover:bg-rewe-ice/80 disabled:opacity-60"
                >
                  <User className="h-4 w-4" />
                  <span>{switchingAction === 'user' ? 'Entering…' : 'Demo User'}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        <p className="text-center text-xs text-rewe-muted">
          Your Home of IT · REWE digital Spain · Málaga
        </p>
      </div>
    </div>
  );
}
