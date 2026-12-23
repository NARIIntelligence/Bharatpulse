import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  signInWithPopup,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  type User,
} from 'firebase/auth';
import { auth, googleProvider, testFirestoreConnection } from '../lib/firebase';
import { resolveOrProvisionUserProfile } from '../services/firestoreService';
import type { UserProfile } from '../types/domain';

interface AuthContextValue {
  firebaseUser: User | null;
  profile: UserProfile | null;
  authReady: boolean;
  loadingProfile: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<UserProfile | null>;
  signInWithEmail: (email: string, password: string) => Promise<UserProfile | null>;
  registerWithEmail: (email: string, password: string) => Promise<{ ok: boolean; message: string }>;
  sendPasswordReset: (email: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const inFlightProfileRef = React.useRef<Map<string, Promise<UserProfile | null>>>(new Map());

  const loadUserProfile = useCallback(async (user: User | null): Promise<UserProfile | null> => {
    if (!user) {
      setProfile(null);
      return null;
    }
    if (!user.emailVerified || !user.email) {
      setProfile(null);
      setAuthError('Your account email must be verified before accessing RetailPulse AI.');
      return null;
    }

    const existingFlight = inFlightProfileRef.current.get(user.uid);
    if (existingFlight) {
      return existingFlight;
    }

    const promise = (async () => {
      setLoadingProfile(true);
      try {
        // Ensure auth token is ready before Firestore evaluates rules
        await user.getIdToken(false);
        const resolved = await resolveOrProvisionUserProfile(
          user.uid,
          user.email!,
          user.displayName || user.email!,
          user.emailVerified
        );
        if (!resolved) {
          setProfile(null);
          setAuthError(
            `No active RetailPulse AI account is assigned to ${user.email}. Contact your platform administrator to provision your role.`
          );
          return null;
        }
        if (resolved.status !== 'active') {
          setProfile(null);
          setAuthError('Your account has been disabled by an administrator.');
          return null;
        }
        setProfile(resolved);
        setAuthError(null);
        return resolved;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to verify user profile.';
        setAuthError(msg);
        setProfile(null);
        return null;
      } finally {
        inFlightProfileRef.current.delete(user.uid);
        setLoadingProfile(false);
      }
    })();

    inFlightProfileRef.current.set(user.uid, promise);
    return promise;
  }, []);

  useEffect(() => {
    testFirestoreConnection();
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (user) {
        await loadUserProfile(user);
      } else {
        setProfile(null);
      }
      setAuthReady(true);
    });
    return unsub;
  }, [loadUserProfile]);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      return await loadUserProfile(cred.user);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      setAuthError(msg);
      return null;
    }
  }, [loadUserProfile]);

  const signInWithEmail = useCallback(
    async (email: string, password: string) => {
      setAuthError(null);
      try {
        const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
        return await loadUserProfile(cred.user);
      } catch (err) {
        const raw = err instanceof Error ? err.message : 'Email sign-in failed.';
        if (raw.includes('operation-not-allowed') || raw.includes('configuration-not-found')) {
          setAuthError(
            'Email/Password login is not yet enabled in Firebase Console. Use Google Sign-In or enable Email/Password under Firebase Console -> Authentication -> Sign-in method.'
          );
        } else {
          setAuthError(raw);
        }
        return null;
      }
    },
    [loadUserProfile]
  );

  const registerWithEmail = useCallback(async (email: string, password: string) => {
    setAuthError(null);
    try {
      const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
      await sendEmailVerification(cred.user);
      await signOut(auth);
      setProfile(null);
      setFirebaseUser(null);
      return {
        ok: true,
        message: `Verification email sent to ${email.trim()}. Verify your inbox, then wait for an Administrator to activate your Distributor GSTIN binding before signing in.`,
      };
    } catch (err) {
      const raw = err instanceof Error ? err.message : 'Registration failed.';
      const friendly =
        raw.includes('operation-not-allowed') || raw.includes('configuration-not-found')
          ? 'Email/Password sign-up is not enabled in Firebase Console yet. Contact your platform administrator to provision your Distributor account.'
          : raw;
      setAuthError(friendly);
      return { ok: false, message: friendly };
    }
  }, []);

  const sendPasswordReset = useCallback(async (email: string) => {
    setAuthError(null);
    await sendPasswordResetEmail(auth, email.trim());
  }, []);

  const logout = useCallback(async () => {
    setAuthError(null);
    await signOut(auth);
    setProfile(null);
    setFirebaseUser(null);
  }, []);

  const refreshProfile = useCallback(async () => {
    await loadUserProfile(auth.currentUser);
  }, [loadUserProfile]);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        authReady,
        loadingProfile,
        authError,
        signInWithGoogle,
        signInWithEmail,
        registerWithEmail,
        sendPasswordReset,
        logout,
        refreshProfile,
        clearAuthError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
