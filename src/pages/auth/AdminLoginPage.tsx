import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { usePortalRoleAuth } from '../../hooks/usePortalRoleAuth';
import { getRoleDisplayName } from '../../utils/portalAuth';

export function AdminLoginPage() {
  const {
    profile,
    loadingProfile,
    submitting,
    verifyingBackend,
    error,
    notice,
    roleMismatch,
    authorizedDashboardPath,
    setLocalError,
    handleGoogleLogin,
    handleEmailLogin,
    handlePasswordReset,
    logout,
    navigate,
  } = usePortalRoleAuth('admin');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setLocalError('Enter your administrator email and password.');
      return;
    }
    await handleEmailLogin(email, password);
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col overflow-x-clip">
      {/* Executive Navy Institutional Header */}
      <header className="bg-navy-950 text-white border-b border-navy-900">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link
            to="/"
            className="text-base font-bold tracking-tight text-white font-display whitespace-nowrap shrink-0"
          >
            RetailPulse AI
          </Link>
          <span className="text-xs font-medium text-navy-200 whitespace-nowrap shrink-0">
            Administration Console
          </span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 sm:px-6 py-10 sm:py-14">
        <div className="w-full max-w-md space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6">
            <div className="space-y-2">
              <div className="w-11 h-11 rounded-lg bg-navy-950 text-white flex items-center justify-center">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-950">Admin Sign In</h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                Authorized RetailPulse AI administrators only. All sessions are verified against
                server-side RBAC rules.
              </p>
            </div>

            {roleMismatch && profile && (
              <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 space-y-3">
                <p className="text-xs text-amber-950 leading-relaxed">
                  Signed in as <span className="font-semibold">{profile.email}</span> (
                  {getRoleDisplayName(profile.role)}). Administrator credentials are required for
                  this portal.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => navigate(authorizedDashboardPath)}
                    className="px-3.5 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 whitespace-nowrap"
                  >
                    Open {getRoleDisplayName(profile.role)} Dashboard
                  </button>
                  <button
                    type="button"
                    onClick={logout}
                    className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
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

            <form onSubmit={onSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="admin-email"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Admin Email
                </label>
                <input
                  id="admin-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@company.com"
                  required
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy-700"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="admin-password"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={() => handlePasswordReset(email)}
                    className="text-xs font-medium text-navy-700 hover:underline"
                  >
                    Forgot password?
                  </button>
                </div>
                <input
                  id="admin-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter administrator password"
                  required
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy-700"
                />
              </div>

              <button
                type="submit"
                disabled={submitting || loadingProfile}
                className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-navy-950 rounded-lg hover:bg-navy-900 transition-colors disabled:opacity-50 flex items-center justify-center gap-2 whitespace-nowrap"
              >
                <KeyRound className="w-4 h-4 shrink-0" />
                {verifyingBackend
                  ? 'Verifying Admin Role...'
                  : submitting || loadingProfile
                    ? 'Authenticating...'
                    : 'Sign In to Admin Console'}
              </button>
            </form>

            <div className="relative flex items-center">
              <div className="flex-1 border-t border-slate-200" />
              <span className="px-3 text-xs text-slate-400">or Verified Google Workspace</span>
              <div className="flex-1 border-t border-slate-200" />
            </div>

            <button
              type="button"
              disabled={submitting || loadingProfile}
              onClick={handleGoogleLogin}
              className="w-full py-2.5 px-4 text-sm font-semibold text-navy-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-50 flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <Lock className="w-4 h-4 shrink-0" />
              Sign In with Google
            </button>

            <p className="text-xs text-slate-500 pt-3 border-t border-slate-100 leading-relaxed">
              Protected by Firebase Authentication, verified email enforcement, server-side role
              verification, and Firestore audit logging.
            </p>
          </div>

          <div className="flex items-center justify-center">
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-navy-900 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Return to RetailPulse AI Homepage
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
