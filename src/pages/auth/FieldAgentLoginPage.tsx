import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  MapPin,
  ShieldCheck,
} from 'lucide-react';
import { usePortalRoleAuth } from '../../hooks/usePortalRoleAuth';
import {
  formatAuthErrorMessage,
  getRoleDisplayName,
  parseLoginIdentifier,
  validateFieldAgentLoginInput,
} from '../../utils/portalAuth';

export function FieldAgentLoginPage() {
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
    logout,
    navigate,
  } = usePortalRoleAuth('field_agent');

  const [mode, setMode] = useState<'login' | 'reset'>('login');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [sendingReset, setSendingReset] = useState(false);
  const [fieldError, setFieldError] = useState<'identifier' | 'password' | 'resetEmail' | null>(null);

  const displayError = formatAuthErrorMessage(error);
  const parsedIdentifier = parseLoginIdentifier(identifier);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setNotice(null);
    setFieldError(null);

    const validation = validateFieldAgentLoginInput(identifier, password);
    if (!validation.ok) {
      setFieldError(validation.field);
      setLocalError(validation.error);
      return;
    }

    await handleEmailLogin(validation.email, password);
  };

  const openResetMode = () => {
    setLocalError(null);
    setNotice(null);
    setFieldError(null);
    if (parsedIdentifier.kind === 'email') {
      setResetEmail(parsedIdentifier.normalized);
    }
    setMode('reset');
  };

  const backToLogin = () => {
    setLocalError(null);
    setNotice(null);
    setFieldError(null);
    setMode('login');
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setNotice(null);
    setFieldError(null);

    const parsed = parseLoginIdentifier(resetEmail);
    if (parsed.kind === 'empty') {
      setFieldError('resetEmail');
      setLocalError('Enter your registered field agent email address to receive a password reset link.');
      return;
    }
    if (parsed.kind === 'indian_mobile') {
      setFieldError('resetEmail');
      setLocalError(
        `Password reset links are sent by email. Enter the email address registered for ${parsed.e164Phone} or contact your distributor.`
      );
      return;
    }
    if (parsed.kind !== 'email') {
      setFieldError('resetEmail');
      setLocalError('Enter a valid email address (for example, agent@company.com).');
      return;
    }

    setSendingReset(true);
    try {
      await handlePasswordReset(parsed.normalized);
    } finally {
      setSendingReset(false);
    }
  };

  const handleSignOutMismatch = async () => {
    setLocalError(null);
    setNotice(null);
    await logout();
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col overflow-x-clip">
      {/* Dedicated Field Agent Brand Header (No Homepage / Other-Role Clutter) */}
      <header className="border-b border-slate-200 bg-white">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div
              aria-hidden="true"
              className="w-9 h-9 rounded-lg bg-navy-900 text-white flex items-center justify-center font-bold text-sm tracking-tight shrink-0"
            >
              RP
            </div>
            <div className="min-w-0">
              <span className="font-bold text-navy-900 tracking-tight text-base font-display block leading-none truncate">
                RetailPulse AI
              </span>
              <span className="text-[11px] text-emerald-700 font-semibold tracking-wide mt-1 block leading-none truncate">
                Field Agent Portal
              </span>
            </div>
          </div>

          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap shrink-0">
            <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
            <span className="hidden sm:inline">Authorized Field Access</span>
            <span className="sm:hidden">Field Access</span>
          </span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-8 sm:px-6 sm:py-12">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-sm p-6 sm:p-8 space-y-6">
          {/* Header & Title */}
          <div className="space-y-2">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md px-2.5 py-1">
              <MapPin className="w-3.5 h-3.5 shrink-0" />
              {mode === 'login' ? 'Field Collection Agent Sign In' : 'Field Agent Password Reset'}
            </div>
            <h1 className="text-2xl font-bold text-slate-950 tracking-tight">
              {mode === 'login' ? 'Field Agent Login' : 'Reset Your Password'}
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              {mode === 'login'
                ? 'Sign in with your authorized RetailPulse AI Field Agent credentials to view assigned retailers, original invoices, and collections.'
                : 'Enter the email address registered for your Field Agent account and we will send a secure password reset link.'}
            </p>
          </div>

          {/* Cross-Role Access Blocked Banner */}
          {roleMismatch && profile && (
            <div
              role="alert"
              className="p-4 rounded-xl bg-amber-50 border border-amber-200 space-y-3"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <p className="text-xs text-amber-950 leading-relaxed">
                  Access blocked: you are signed in as{' '}
                  <span className="font-semibold">{profile.email}</span> (
                  {getRoleDisplayName(profile.role)}). Only authorized{' '}
                  <span className="font-semibold">Field Agent</span> accounts can access the Field
                  Agent Dashboard.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => navigate(authorizedDashboardPath)}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors"
                >
                  Go to {getRoleDisplayName(profile.role)} Portal
                </button>
                <button
                  type="button"
                  onClick={() => void handleSignOutMismatch()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign Out &amp; Switch Account
                </button>
              </div>
            </div>
          )}

          {/* Error & Status Alerts */}
          {displayError && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-red-50 border border-red-200 flex items-start gap-2.5 text-xs text-red-900 leading-relaxed"
            >
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{displayError}</span>
            </div>
          )}

          {notice && (
            <div
              role="status"
              className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start gap-2.5 text-xs text-emerald-900 leading-relaxed"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              <span>{notice}</span>
            </div>
          )}

          {mode === 'login' ? (
            <>
              <form onSubmit={handleSubmit} noValidate className="space-y-4">
                <div>
                  <label
                    htmlFor="field-agent-identifier"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Mobile Number or Email
                  </label>
                  <div className="relative">
                    <Mail
                      aria-hidden="true"
                      className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    />
                    <input
                      id="field-agent-identifier"
                      name="identifier"
                      type="text"
                      inputMode="email"
                      autoComplete="username"
                      value={identifier}
                      onChange={(e) => {
                        setIdentifier(e.target.value);
                        if (fieldError === 'identifier') setFieldError(null);
                      }}
                      placeholder="agent@company.com or 10-digit mobile"
                      aria-invalid={fieldError === 'identifier'}
                      className={`w-full pl-10 pr-3.5 py-2.5 text-sm bg-white border rounded-lg focus:outline-none focus:ring-2 transition-colors ${
                        fieldError === 'identifier'
                          ? 'border-red-400 focus:ring-red-500'
                          : 'border-slate-300 focus:ring-emerald-700 focus:border-emerald-700'
                      }`}
                    />
                  </div>
                  {parsedIdentifier.kind === 'indian_mobile' && (
                    <p className="mt-1.5 text-[11px] text-amber-800 leading-snug">
                      Detected {parsedIdentifier.e164Phone}. Existing Field Agent password accounts
                      use the registered email address created by your distributor.
                    </p>
                  )}
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5 gap-2">
                    <label
                      htmlFor="field-agent-password"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={openResetMode}
                      className="text-xs font-medium text-emerald-700 hover:text-emerald-800 hover:underline focus:outline-none focus:underline"
                    >
                      Forgot Password?
                    </button>
                  </div>
                  <div className="relative">
                    <Lock
                      aria-hidden="true"
                      className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    />
                    <input
                      id="field-agent-password"
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (fieldError === 'password') setFieldError(null);
                      }}
                      placeholder="Enter your password"
                      aria-invalid={fieldError === 'password'}
                      className={`w-full pl-10 pr-11 py-2.5 text-sm bg-white border rounded-lg focus:outline-none focus:ring-2 transition-colors ${
                        fieldError === 'password'
                          ? 'border-red-400 focus:ring-red-500'
                          : 'border-slate-300 focus:ring-emerald-700 focus:border-emerald-700'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 hover:text-slate-800 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-700"
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting || loadingProfile}
                  className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 transition-colors disabled:opacity-50 flex items-center justify-center gap-2 min-h-[44px]"
                >
                  {verifyingBackend
                    ? 'Verifying Field Agent Role...'
                    : submitting
                      ? 'Signing In...'
                      : 'Login'}
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </button>
              </form>

              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-slate-200" />
                </div>
                <div className="relative flex justify-center text-xs">
                  <span className="px-2.5 bg-white text-slate-500">or continue with</span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleGoogleLogin()}
                disabled={submitting || loadingProfile}
                className="w-full py-2.5 px-4 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-50 min-h-[44px]"
              >
                Sign in with Google
              </button>
            </>
          ) : (
            <form onSubmit={handleResetSubmit} noValidate className="space-y-4">
              <div>
                <label
                  htmlFor="field-agent-reset-email"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Registered Email Address
                </label>
                <div className="relative">
                  <KeyRound
                    aria-hidden="true"
                    className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  />
                  <input
                    id="field-agent-reset-email"
                    name="resetEmail"
                    type="email"
                    autoComplete="email"
                    value={resetEmail}
                    onChange={(e) => {
                      setResetEmail(e.target.value);
                      if (fieldError === 'resetEmail') setFieldError(null);
                    }}
                    placeholder="agent@company.com"
                    aria-invalid={fieldError === 'resetEmail'}
                    className={`w-full pl-10 pr-3.5 py-2.5 text-sm bg-white border rounded-lg focus:outline-none focus:ring-2 transition-colors ${
                      fieldError === 'resetEmail'
                        ? 'border-red-400 focus:ring-red-500'
                        : 'border-slate-300 focus:ring-emerald-700 focus:border-emerald-700'
                    }`}
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={sendingReset}
                className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 transition-colors disabled:opacity-50 flex items-center justify-center gap-2 min-h-[44px]"
              >
                {sendingReset ? 'Sending Reset Link...' : 'Send Password Reset Link'}
                <ArrowRight className="w-4 h-4 shrink-0" />
              </button>

              <button
                type="button"
                onClick={backToLogin}
                className="w-full py-2.5 px-4 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors inline-flex items-center justify-center gap-1.5 min-h-[42px]"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to Field Agent Login
              </button>
            </form>
          )}

          <div className="flex items-start gap-2 text-xs text-slate-500 pt-3 border-t border-slate-100 leading-relaxed">
            <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
            <span>
              Restricted to authorized Field Agent accounts. Collections recorded remain pending
              until verified by your distributor.
            </span>
          </div>
        </div>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
          <span>RetailPulse AI · Field Agent Collection Portal</span>
          <span>Role-verified Firebase Authentication</span>
        </div>
      </footer>
    </div>
  );
}
