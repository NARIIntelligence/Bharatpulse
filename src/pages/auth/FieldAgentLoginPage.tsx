import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, MapPin, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { verifyPortalRoleOnBackend } from '../../services/apiClient';
import {
  evaluatePortalAccess,
  getDashboardPathForRole,
  getRoleDisplayName,
} from '../../utils/portalAuth';

export function FieldAgentLoginPage() {
  const {
    profile,
    authReady,
    loadingProfile,
    signInWithEmail,
    signInWithGoogle,
    sendPasswordReset,
    logout,
  } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const authorizedDashboardPath = profile ? getDashboardPathForRole(profile.role) : '/';
  const roleMismatch =
    Boolean(profile) &&
    !evaluatePortalAccess({
      userRole: profile!.role,
      expectedRole: 'field_agent',
      accountStatus: profile!.status,
      email: profile!.email,
    }).allowed;

  useEffect(() => {
    if (!authReady || loadingProfile || !profile) return;
    if (profile.role === 'field_agent' && profile.status === 'active') {
      let cancelled = false;
      verifyPortalRoleOnBackend('field_agent').then((res) => {
        if (cancelled) return;
        if (res.ok) {
          navigate('/field-agent', { replace: true });
        } else {
          setError(res.error || 'Field Agent portal authorization failed.');
        }
      });
      return () => {
        cancelled = true;
      };
    }
  }, [authReady, loadingProfile, profile, navigate]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !password) {
      setError('Enter your authorized field agent email and password.');
      return;
    }
    setSubmitting(true);
    try {
      await signInWithEmail(cleanEmail, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in. Check your credentials.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogle = async () => {
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = async () => {
    setError(null);
    setNotice(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setError('Enter your registered email address first, then click Forgot password.');
      return;
    }
    try {
      await sendPasswordReset(cleanEmail);
      setNotice(`Password reset link sent to ${cleanEmail}. Check your inbox.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send reset email.');
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-700 text-white flex items-center justify-center font-bold text-sm">
              RP
            </div>
            <div>
              <span className="font-bold text-slate-900 tracking-tight text-sm block leading-none">
                RetailPulse AI
              </span>
              <span className="text-[11px] text-emerald-700 font-medium leading-none mt-1 block">
                Field Operations Portal
              </span>
            </div>
          </Link>
          <Link
            to="/distributor/login"
            className="text-xs font-medium text-slate-600 hover:text-slate-900"
          >
            Distributor Login
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-sm p-6 sm:p-8 space-y-6">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md px-2.5 py-1">
              <MapPin className="w-3.5 h-3.5" />
              Field Collection Agent Access
            </div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Field Agent Sign In</h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              Sign in with the email registered by your distributor to record retailer collections
              and track verification status.
            </p>
          </div>

          {roleMismatch && profile && (
            <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 space-y-3">
              <p className="text-xs text-amber-950 leading-relaxed">
                Signed in as <span className="font-semibold">{profile.email}</span> (
                {getRoleDisplayName(profile.role)}). This portal is restricted to authorized Field
                Agent accounts.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => navigate(authorizedDashboardPath)}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
                >
                  Go to {getRoleDisplayName(profile.role)} Portal
                </button>
                <button
                  type="button"
                  onClick={logout}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  Sign Out
                </button>
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900 leading-relaxed"
            >
              {error}
            </div>
          )}
          {notice && (
            <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 leading-relaxed">
              {notice}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="agent-email"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Registered Agent Email
              </label>
              <input
                id="agent-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="agent@company.com"
                required
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor="agent-password"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Password
                </label>
                <button
                  type="button"
                  onClick={handleReset}
                  className="text-xs font-medium text-emerald-700 hover:underline"
                >
                  Forgot password?
                </button>
              </div>
              <input
                id="agent-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                required
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
            </div>

            <button
              type="submit"
              disabled={submitting || loadingProfile}
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {submitting ? 'Signing In...' : 'Sign In as Field Agent'}
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          <div className="relative">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-slate-200" />
            </div>
            <div className="relative flex justify-center text-xs">
              <span className="px-2 bg-white text-slate-500">or continue with</span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleGoogle}
            disabled={submitting || loadingProfile}
            className="w-full py-2.5 px-4 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-50"
          >
            Sign in with Google
          </button>

          <div className="flex items-start gap-2 text-xs text-slate-500 pt-2 border-t border-slate-100 leading-relaxed">
            <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
            <span>
              Collections recorded here remain pending reconciliation until verified by your
              distributor.
            </span>
          </div>
        </div>
      </main>
    </div>
  );
}
