import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  RecaptchaVerifier,
  signInWithPhoneNumber,
  type ConfirmationResult,
} from 'firebase/auth';
import {
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Lock,
  Smartphone,
  Store,
} from 'lucide-react';
import { auth } from '../../lib/firebase';
import { usePortalRoleAuth } from '../../hooks/usePortalRoleAuth';
import { getRoleDisplayName, parseLoginIdentifier } from '../../utils/portalAuth';

export function RetailerLoginPage() {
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
  } = usePortalRoleAuth('retailer');

  const [authMethod, setAuthMethod] = useState<'password' | 'otp'>('password');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');

  // Firebase Phone OTP state (when Phone Auth is enabled in Firebase Console)
  const [mobileInput, setMobileInput] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [otpBusy, setOtpBusy] = useState(false);
  const confirmationRef = useRef<ConfirmationResult | null>(null);
  const recaptchaRef = useRef<RecaptchaVerifier | null>(null);

  const onPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseLoginIdentifier(identifier);
    if (parsed.kind === 'empty' || !password) {
      setLocalError('Enter your registered retailer email and password.');
      return;
    }
    if (parsed.kind === 'indian_mobile') {
      setLocalError(
        `Detected mobile number (${parsed.e164Phone}). Switch to the "Mobile OTP" tab above or enter your registered shop email address for password sign-in.`
      );
      return;
    }
    if (parsed.kind !== 'email') {
      setLocalError('Enter a valid registered shop email address or switch to Mobile OTP.');
      return;
    }
    await handleEmailLogin(parsed.normalized, password);
  };

  const onSendOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseLoginIdentifier(mobileInput);
    if (parsed.kind !== 'indian_mobile' || !parsed.e164Phone) {
      setLocalError('Enter a valid 10-digit Indian mobile number (e.g. 9876543210).');
      return;
    }
    setOtpBusy(true);
    setLocalError(null);
    setNotice(null);
    try {
      if (!recaptchaRef.current) {
        recaptchaRef.current = new RecaptchaVerifier(auth, 'retailer-recaptcha-container', {
          size: 'invisible',
        });
      }
      const confirmation = await signInWithPhoneNumber(auth, parsed.e164Phone, recaptchaRef.current);
      confirmationRef.current = confirmation;
      setOtpSent(true);
      setNotice(`One-time verification code sent to ${parsed.e164Phone}.`);
    } catch (err) {
      const raw = err instanceof Error ? err.message : 'Unable to send OTP.';
      if (
        raw.includes('operation-not-allowed') ||
        raw.includes('billing-not-enabled') ||
        raw.includes('configuration-not-found')
      ) {
        setLocalError(
          'SMS OTP sign-in is not yet enabled in Firebase Authentication for this project. Use your registered Email & Password or Google Sign-In instead.'
        );
      } else {
        setLocalError(raw);
      }
    } finally {
      setOtpBusy(false);
    }
  };

  const onVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmationRef.current || otpCode.trim().length < 6) {
      setLocalError('Enter the 6-digit OTP code sent to your mobile number.');
      return;
    }
    setOtpBusy(true);
    setLocalError(null);
    try {
      await confirmationRef.current.confirm(otpCode.trim());
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Invalid or expired OTP code.');
    } finally {
      setOtpBusy(false);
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
            Homepage
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 sm:px-6 py-10 lg:py-14">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 bg-white border border-slate-200 rounded-xl overflow-hidden">
          {/* Left Light-Grey Structured Shopkeeper Panel */}
          <div className="lg:col-span-5 bg-slate-100 border-b lg:border-b-0 lg:border-r border-slate-200 p-7 sm:p-9 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <div className="w-11 h-11 rounded-lg bg-navy-900 text-white flex items-center justify-center">
                <Store className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs font-semibold text-navy-700">Retailer Shop Account</p>
                <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950">
                  Retailer Invoice Portal
                </h1>
              </div>
              <p className="text-sm text-slate-600 leading-relaxed">
                Access original Tally bills issued to your store, review verified pending balances
                across distributors, and submit UTR payment confirmations.
              </p>
            </div>

            <ul className="space-y-3 text-xs text-slate-700">
              <li className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-navy-800 mt-0.5 shrink-0" />
                <span>Download original unmodified distributor GST PDF bills anytime</span>
              </li>
              <li className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-navy-800 mt-0.5 shrink-0" />
                <span>Reconciled opening balance, bill ledger, and verified payment history</span>
              </li>
              <li className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-navy-800 mt-0.5 shrink-0" />
                <span>Shop-scoped access restricted strictly to your mapped retailer profile</span>
              </li>
            </ul>
          </div>

          {/* Right Retailer Auth Card */}
          <div className="lg:col-span-7 p-6 sm:p-9 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-xl font-bold text-slate-950">Retailer Login</h2>
                <p className="mt-1 text-xs text-slate-600">
                  Sign in with your registered shop email, mobile OTP, or Google account.
                </p>
              </div>

              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => {
                    setAuthMethod('password');
                    setLocalError(null);
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    authMethod === 'password'
                      ? 'bg-white text-navy-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Email &amp; Password
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMethod('otp');
                    setLocalError(null);
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    authMethod === 'otp'
                      ? 'bg-white text-navy-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Mobile OTP
                </button>
              </div>
            </div>

            {roleMismatch && profile && (
              <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 space-y-3">
                <p className="text-xs text-amber-950 leading-relaxed">
                  Signed in as <span className="font-semibold">{profile.email}</span> (
                  {getRoleDisplayName(profile.role)}). This login is reserved for registered
                  Retailer accounts.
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

            {authMethod === 'password' ? (
              <form onSubmit={onPasswordSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="retailer-identifier"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Registered Mobile or Email
                  </label>
                  <input
                    id="retailer-identifier"
                    type="text"
                    autoComplete="username"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="shop@email.com or 10-digit mobile"
                    required
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy-700"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label
                      htmlFor="retailer-password"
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
                    id="retailer-password"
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
                    ? 'Verifying Retailer Role...'
                    : submitting || loadingProfile
                      ? 'Signing In...'
                      : 'Sign In to Retailer Portal'}
                </button>
              </form>
            ) : (
              <div className="space-y-4">
                {!otpSent ? (
                  <form onSubmit={onSendOtp} className="space-y-4">
                    <div>
                      <label
                        htmlFor="retailer-mobile"
                        className="block text-xs font-semibold text-slate-700 mb-1.5"
                      >
                        Registered Indian Mobile Number
                      </label>
                      <input
                        id="retailer-mobile"
                        type="tel"
                        autoComplete="tel"
                        value={mobileInput}
                        onChange={(e) => setMobileInput(e.target.value)}
                        placeholder="+91 98765 43210"
                        required
                        className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy-700 font-mono"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={otpBusy}
                      className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors disabled:opacity-50 flex items-center justify-center gap-2 whitespace-nowrap"
                    >
                      <Smartphone className="w-4 h-4 shrink-0" />
                      {otpBusy ? 'Sending OTP...' : 'Send Verification OTP'}
                    </button>
                  </form>
                ) : (
                  <form onSubmit={onVerifyOtp} className="space-y-4">
                    <div>
                      <label
                        htmlFor="retailer-otp"
                        className="block text-xs font-semibold text-slate-700 mb-1.5"
                      >
                        6-Digit Verification Code
                      </label>
                      <input
                        id="retailer-otp"
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                        placeholder="000000"
                        required
                        className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy-700 font-mono tracking-widest"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="submit"
                        disabled={otpBusy}
                        className="flex-1 py-2.5 px-4 text-sm font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors disabled:opacity-50 whitespace-nowrap"
                      >
                        {otpBusy ? 'Verifying...' : 'Verify OTP & Sign In'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setOtpSent(false);
                          setOtpCode('');
                        }}
                        className="px-4 py-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                      >
                        Change Number
                      </button>
                    </div>
                  </form>
                )}
                <div id="retailer-recaptcha-container" />
              </div>
            )}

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

            <p className="text-xs text-slate-500 pt-3 border-t border-slate-100 leading-relaxed">
              Retailer accounts can view only verified invoices and payment records mapped to their
              registered shop profile.
            </p>
          </div>
        </div>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <span>RetailPulse AI · Retailer Invoice Portal</span>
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
