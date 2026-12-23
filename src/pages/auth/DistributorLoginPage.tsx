import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Lock,
  Truck,
  UserPlus,
} from 'lucide-react';
import { usePortalRoleAuth } from '../../hooks/usePortalRoleAuth';
import { getPublicPortalConfig } from '../../services/firestoreService';
import { getRoleDisplayName, parseLoginIdentifier } from '../../utils/portalAuth';

export function DistributorLoginPage() {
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
    setNotice,
    handleGoogleLogin,
    handleEmailLogin,
    handlePasswordReset,
    registerWithEmail,
    logout,
    navigate,
  } = usePortalRoleAuth('distributor');

  const [searchParams] = useSearchParams();
  const [registrationEnabled, setRegistrationEnabled] = useState(false);
  const [mode, setMode] = useState<'login' | 'register'>('login');

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [registering, setRegistering] = useState(false);

  useEffect(() => {
    let mounted = true;
    getPublicPortalConfig()
      .then((cfg) => {
        if (!mounted) return;
        const enabled = Boolean(cfg.distributor_registration_enabled);
        setRegistrationEnabled(enabled);
        if (enabled && searchParams.get('mode') === 'register') {
          setMode('register');
        } else {
          setMode('login');
        }
      })
      .catch(() => {
        if (mounted) {
          setRegistrationEnabled(false);
          setMode('login');
        }
      });
    return () => {
      mounted = false;
    };
  }, [searchParams]);

  const onLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseLoginIdentifier(identifier);
    if (parsed.kind === 'empty' || !password) {
      setLocalError('Enter your registered distributor email or authorized login ID and password.');
      return;
    }
    if (parsed.kind !== 'email') {
      setLocalError(
        'Enter the full authorized email address linked to your Distributor ID (for example, billing@yourfirm.com), or use Google Sign-In.'
      );
      return;
    }
    await handleEmailLogin(parsed.normalized, password);
  };

  const onRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!registrationEnabled) {
      setLocalError('Distributor self-registration is currently disabled by the administrator.');
      return;
    }
    const parsed = parseLoginIdentifier(identifier);
    if (parsed.kind !== 'email') {
      setLocalError('Enter a valid corporate email address to register your distributor account.');
      return;
    }
    if (password.length < 8) {
      setLocalError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setLocalError('Passwords do not match.');
      return;
    }
    setRegistering(true);
    setLocalError(null);
    setNotice(null);
    try {
      const result = await registerWithEmail(parsed.normalized, password);
      if (result.ok) {
        setNotice(result.message);
        setPassword('');
        setConfirmPassword('');
        setMode('login');
      } else {
        setLocalError(result.message);
      }
    } finally {
      setRegistering(false);
    }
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
            Distributor Overview
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 sm:px-6 py-10 lg:py-14">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 bg-white border border-slate-200 rounded-xl overflow-hidden">
          {/* Left Navy Distributor Operations Panel */}
          <div className="lg:col-span-5 bg-navy-900 text-white p-7 sm:p-9 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <div className="w-11 h-11 rounded-lg bg-navy-800 border border-navy-700 text-white flex items-center justify-center">
                <Truck className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs font-medium text-navy-200">Distributor Workspace</p>
                <h1 className="mt-1 text-2xl font-bold tracking-tight text-white">
                  Distributor Invoice Portal
                </h1>
              </div>
              <p className="text-sm text-slate-300 leading-relaxed">
                Upload Tally GST invoice PDFs, photos, or XML vouchers. RetailPulse AI extracts tax
                details, registers retailers automatically, and delivers original bills over
                WhatsApp.
              </p>
            </div>

            <ul className="space-y-3 text-xs text-slate-200">
              <li className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-navy-200 mt-0.5 shrink-0" />
                <span>SHA-256 verified permanent original PDF preservation</span>
              </li>
              <li className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-navy-200 mt-0.5 shrink-0" />
                <span>Automatic GSTIN retailer identification &amp; distributor mapping</span>
              </li>
              <li className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-navy-200 mt-0.5 shrink-0" />
                <span>Strict distributor-ID isolation with upload history tracking</span>
              </li>
            </ul>
          </div>

          {/* Right Sign-In Card */}
          <div className="lg:col-span-7 p-6 sm:p-9 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-xl font-bold text-slate-950">
                  {mode === 'register' ? 'Register as Distributor' : 'Distributor Login'}
                </h2>
                <p className="mt-1 text-xs text-slate-600">
                  {mode === 'register'
                    ? 'Create your verified email credentials for Admin distributor activation.'
                    : 'Sign in with your authorized distributor email or Google account.'}
                </p>
              </div>

              {registrationEnabled && (
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setLocalError(null);
                    }}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      mode === 'login'
                        ? 'bg-white text-navy-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('register');
                      setLocalError(null);
                    }}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      mode === 'register'
                        ? 'bg-white text-navy-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Register
                  </button>
                </div>
              )}
            </div>

            {roleMismatch && profile && (
              <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 space-y-3">
                <p className="text-xs text-amber-950 leading-relaxed">
                  Signed in as <span className="font-semibold">{profile.email}</span> (
                  {getRoleDisplayName(profile.role)}). This portal is restricted to authorized
                  Distributor accounts.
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

            {mode === 'login' ? (
              <>
                <form onSubmit={onLoginSubmit} className="space-y-4">
                  <div>
                    <label
                      htmlFor="distributor-identifier"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      Distributor Email or Authorized Login ID
                    </label>
                    <input
                      id="distributor-identifier"
                      type="text"
                      autoComplete="username"
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder="billing@distributor.com"
                      required
                      className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy-700"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label
                        htmlFor="distributor-password"
                        className="block text-xs font-semibold text-slate-700"
                      >
                        Password
                      </label>
                      <button
                        type="button"
                        onClick={() => handlePasswordReset(identifier)}
                        className="text-xs font-medium text-navy-700 hover:underline"
                      >
                        Forgot password?
                      </button>
                    </div>
                    <input
                      id="distributor-password"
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
                      ? 'Verifying Distributor Role...'
                      : submitting || loadingProfile
                        ? 'Signing In...'
                        : 'Sign In to Distributor Portal'}
                  </button>
                </form>

                <div className="relative flex items-center">
                  <div className="flex-1 border-t border-slate-200" />
                  <span className="px-3 text-xs text-slate-400">or Google Sign-In</span>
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
              </>
            ) : (
              <form onSubmit={onRegisterSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="distributor-reg-email"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Distributor Business Email
                  </label>
                  <input
                    id="distributor-reg-email"
                    type="email"
                    autoComplete="email"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="owner@distributor.com"
                    required
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy-700"
                  />
                </div>

                <div>
                  <label
                    htmlFor="distributor-reg-password"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Create Password
                  </label>
                  <input
                    id="distributor-reg-password"
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 8 characters"
                    required
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy-700"
                  />
                </div>

                <div>
                  <label
                    htmlFor="distributor-reg-confirm"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Confirm Password
                  </label>
                  <input
                    id="distributor-reg-confirm"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    required
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy-700"
                  />
                </div>

                <button
                  type="submit"
                  disabled={registering}
                  className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors disabled:opacity-50 flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <UserPlus className="w-4 h-4 shrink-0" />
                  {registering ? 'Creating Account...' : 'Create Distributor Account'}
                </button>
              </form>
            )}

            <p className="text-xs text-slate-500 pt-3 border-t border-slate-100 leading-relaxed">
              Distributor accounts are authorized by RetailPulse AI administration and strictly
              isolated by distributor ID.
            </p>
          </div>
        </div>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <span>RetailPulse AI · Distributor Invoice Portal</span>
          <div className="flex items-center gap-5">
            <Link to="/" className="hover:text-navy-900">
              Homepage
            </Link>
            <Link to="/field-agent/login" className="hover:text-navy-900">
              Field Agent Login
            </Link>
            <Link to="/retailer/login" className="hover:text-navy-900">
              Retailer Login
            </Link>
            <Link to="/manufacturer/login" className="hover:text-navy-900">
              Manufacturer Login
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
