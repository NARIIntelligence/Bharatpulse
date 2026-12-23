import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  BarChart3,
  CheckCircle2,
  KeyRound,
  Lock,
} from 'lucide-react';
import { usePortalRoleAuth } from '../../hooks/usePortalRoleAuth';
import { getRoleDisplayName } from '../../utils/portalAuth';

export function ManufacturerLoginPage() {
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
  } = usePortalRoleAuth('manufacturer');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setLocalError('Enter your corporate manufacturer email and password.');
      return;
    }
    await handleEmailLogin(email, password);
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col overflow-x-clip">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link
            to="/"
            className="text-base font-bold tracking-tight text-navy-900 font-display whitespace-nowrap shrink-0"
          >
            RetailPulse AI
          </Link>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-navy-900 whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Homepage
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 sm:px-6 py-10 lg:py-14">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 bg-white border border-slate-200 rounded-xl overflow-hidden">
          {/* Left Executive Analytics Panel */}
          <div className="lg:col-span-5 bg-navy-950 text-white p-7 sm:p-9 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <div className="w-11 h-11 rounded-lg bg-navy-900 border border-navy-800 text-white flex items-center justify-center">
                <BarChart3 className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs font-medium text-navy-200">Market Intelligence Suite</p>
                <h1 className="mt-1 text-2xl font-bold tracking-tight text-white">
                  Manufacturer Intelligence Portal
                </h1>
              </div>
              <p className="text-sm text-slate-300 leading-relaxed">
                Analyze brand-scoped offline secondary sales across Indian states and districts,
                query the AI Market Analyst, and export 11-section consulting reports.
              </p>
            </div>

            <ul className="space-y-3 text-xs text-slate-200">
              <li className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-navy-200 mt-0.5 shrink-0" />
                <span>Strict cross-manufacturer brand and category isolation</span>
              </li>
              <li className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-navy-200 mt-0.5 shrink-0" />
                <span>k-Anonymous aggregations with zero access to raw bills or retailer PII</span>
              </li>
              <li className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-navy-200 mt-0.5 shrink-0" />
                <span>1,000-metric catalog, district heatmaps, PDF and 9-sheet Excel exports</span>
              </li>
            </ul>
          </div>

          {/* Right Manufacturer Login Form */}
          <div className="lg:col-span-7 p-6 sm:p-9 space-y-6">
            <div>
              <h2 className="text-xl font-bold text-slate-950">Manufacturer Login</h2>
              <p className="mt-1 text-xs text-slate-600">
                Sign in with your Admin-provisioned manufacturer corporate email.
              </p>
            </div>

            {roleMismatch && profile && (
              <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 space-y-3">
                <p className="text-xs text-amber-950 leading-relaxed">
                  Signed in as <span className="font-semibold">{profile.email}</span> (
                  {getRoleDisplayName(profile.role)}). This portal is strictly isolated to
                  authorized Manufacturer accounts.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => navigate(authorizedDashboardPath)}
                    className="px-3.5 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 whitespace-nowrap"
                  >
                    Go to {getRoleDisplayName(profile.role)} Portal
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
                  htmlFor="manufacturer-email"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Manufacturer Email
                </label>
                <input
                  id="manufacturer-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="analytics@brandcompany.com"
                  required
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy-700"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="manufacturer-password"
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
                  id="manufacturer-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  required
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy-700"
                />
              </div>

              <button
                type="submit"
                disabled={submitting || loadingProfile}
                className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors disabled:opacity-50 flex items-center justify-center gap-2 whitespace-nowrap"
              >
                <KeyRound className="w-4 h-4 shrink-0" />
                {verifyingBackend
                  ? 'Verifying Manufacturer Role...'
                  : submitting || loadingProfile
                    ? 'Signing In...'
                    : 'Sign In to Manufacturer Portal'}
              </button>
            </form>

            <div className="relative flex items-center">
              <div className="flex-1 border-t border-slate-200" />
              <span className="px-3 text-xs text-slate-400">or Corporate Google SSO</span>
              <div className="flex-1 border-t border-slate-200" />
            </div>

            <button
              type="button"
              disabled={submitting || loadingProfile}
              onClick={handleGoogleLogin}
              className="w-full py-2.5 px-4 text-sm font-semibold text-navy-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-50 flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <Lock className="w-4 h-4 shrink-0" />
              Continue with Google
            </button>

            <p className="text-xs text-slate-500 pt-3 border-t border-slate-100 leading-relaxed">
              Manufacturer workspaces are provisioned by platform administration and can access only
              aggregated, privacy-protected intelligence for authorized brands.
            </p>
          </div>
        </div>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <span>RetailPulse AI · Manufacturer Market Intelligence</span>
          <div className="flex items-center gap-5">
            <Link to="/" className="hover:text-navy-900">
              Homepage
            </Link>
            <Link to="/distributor/login" className="hover:text-navy-900">
              Distributor Login
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
