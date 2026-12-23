import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { verifyPortalRoleOnBackend } from '../services/apiClient';
import type { UserProfile, UserRole } from '../types/domain';
import {
  evaluatePortalAccess,
  getDashboardPathForRole,
  getRoleDisplayName,
  resolveSafePostLoginPath,
} from '../utils/portalAuth';

export function usePortalRoleAuth(portalRole: UserRole) {
  const {
    profile,
    authReady,
    loadingProfile,
    authError,
    signInWithGoogle,
    signInWithEmail,
    registerWithEmail,
    sendPasswordReset,
    logout,
    clearAuthError,
  } = useAuth();

  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const invoiceRedirect = searchParams.get('invoice');

  const [submitting, setSubmitting] = useState(false);
  const [verifyingBackend, setVerifyingBackend] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    clearAuthError();
    setLocalError(null);
    setNotice(null);
  }, [portalRole, clearAuthError]);

  const verifyAndRedirect = useCallback(
    async (resolved: UserProfile | null): Promise<boolean> => {
      if (!resolved) return false;

      const localCheck = evaluatePortalAccess({
        userRole: resolved.role,
        expectedRole: portalRole,
        accountStatus: resolved.status,
        email: resolved.email,
      });

      if (!localCheck.allowed) {
        setLocalError(
          localCheck.reason ||
            `This account is assigned the ${getRoleDisplayName(resolved.role)} role and cannot sign in to the ${getRoleDisplayName(portalRole)} portal.`
        );
        return false;
      }

      setVerifyingBackend(true);
      try {
        const backendCheck = await verifyPortalRoleOnBackend(portalRole);
        if (!backendCheck.ok) {
          setLocalError(
            backendCheck.error ||
              `Backend role verification blocked access to the ${getRoleDisplayName(portalRole)} portal.`
          );
          return false;
        }
        const target = resolveSafePostLoginPath({
          role: resolved.role,
          invoiceParam: invoiceRedirect,
        });
        navigate(target, { replace: true });
        return true;
      } catch (err) {
        setLocalError(
          err instanceof Error
            ? err.message
            : 'Unable to complete backend role verification. Please retry.'
        );
        return false;
      } finally {
        setVerifyingBackend(false);
      }
    },
    [portalRole, invoiceRedirect, navigate]
  );

  // Automatically verify & redirect if an authenticated user already holds the matching role
  useEffect(() => {
    if (!authReady || loadingProfile || !profile) return;
    if (profile.role === portalRole && profile.status === 'active') {
      void verifyAndRedirect(profile);
    }
  }, [authReady, loadingProfile, profile, portalRole, verifyAndRedirect]);

  const handleGoogleLogin = useCallback(async () => {
    setSubmitting(true);
    setLocalError(null);
    setNotice(null);
    try {
      const resolved = await signInWithGoogle();
      if (resolved) {
        await verifyAndRedirect(resolved);
      }
    } finally {
      setSubmitting(false);
    }
  }, [signInWithGoogle, verifyAndRedirect]);

  const handleEmailLogin = useCallback(
    async (email: string, password: string) => {
      setSubmitting(true);
      setLocalError(null);
      setNotice(null);
      try {
        const resolved = await signInWithEmail(email, password);
        if (resolved) {
          await verifyAndRedirect(resolved);
        }
      } finally {
        setSubmitting(false);
      }
    },
    [signInWithEmail, verifyAndRedirect]
  );

  const handlePasswordReset = useCallback(
    async (email: string) => {
      const cleaned = email.trim();
      if (!cleaned || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
        setLocalError('Enter your registered email address above before requesting a password reset.');
        return;
      }
      setLocalError(null);
      setNotice(null);
      try {
        await sendPasswordReset(cleaned);
        setNotice(`Password reset instructions have been sent to ${cleaned}.`);
      } catch (err) {
        setLocalError(err instanceof Error ? err.message : 'Unable to send password reset email.');
      }
    },
    [sendPasswordReset]
  );

  const roleMismatch = Boolean(profile && profile.role !== portalRole);
  const authorizedDashboardPath = profile ? getDashboardPathForRole(profile.role) : '/';

  return {
    profile,
    authReady,
    loadingProfile,
    submitting: submitting || verifyingBackend,
    verifyingBackend,
    error: localError || authError,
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
  };
}
