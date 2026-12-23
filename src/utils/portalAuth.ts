import type { AccountStatus, UserRole } from '../types/domain.ts';

export const ALL_USER_ROLES: readonly UserRole[] = [
  'admin',
  'distributor',
  'field_agent',
  'retailer',
  'manufacturer',
] as const;

export function getDashboardPathForRole(role: UserRole): string {
  switch (role) {
    case 'admin':
      return '/admin';
    case 'distributor':
      return '/distributor';
    case 'field_agent':
      return '/field-agent/dashboard';
    case 'retailer':
      return '/retailer';
    case 'manufacturer':
      return '/manufacturer';
  }
}

export function getLoginPathForRole(role: UserRole): string {
  switch (role) {
    case 'admin':
      return '/admin/login';
    case 'distributor':
      return '/distributor/login';
    case 'field_agent':
      return '/field-agent/login';
    case 'retailer':
      return '/retailer/login';
    case 'manufacturer':
      return '/manufacturer/login';
  }
}

export function getRoleDisplayName(role: UserRole): string {
  switch (role) {
    case 'admin':
      return 'Admin';
    case 'distributor':
      return 'Distributor';
    case 'field_agent':
      return 'Field Agent';
    case 'retailer':
      return 'Retailer';
    case 'manufacturer':
      return 'Manufacturer';
  }
}

export interface PortalAccessDecision {
  allowed: boolean;
  reason?: string;
  redirectPath: string;
}

/**
 * Pure role-isolation evaluator used by both backend /api/auth/verify-role
 * and frontend login/route guards.
 * Strictly enforces 1-to-1 role-to-portal isolation:
 * - Admin cannot log into Distributor, Field Agent, Retailer, or Manufacturer portals.
 * - Distributor cannot access Field Agent, Retailer, Manufacturer, or Admin portals.
 * - Field Agent cannot access Distributor, Retailer, Manufacturer, or Admin portals.
 * - Retailer cannot access Distributor, Field Agent, Admin, or Manufacturer portals.
 * - Manufacturer cannot access Distributor, Field Agent, Retailer, or Admin portals.
 */
export function evaluatePortalAccess(params: {
  userRole: UserRole | null | undefined;
  expectedRole: UserRole;
  accountStatus?: AccountStatus | string | null;
  email?: string;
}): PortalAccessDecision {
  const { userRole, expectedRole, accountStatus, email } = params;

  if (!userRole || !ALL_USER_ROLES.includes(userRole)) {
    return {
      allowed: false,
      reason: 'No active RetailPulse AI role is assigned to this account.',
      redirectPath: getLoginPathForRole(expectedRole),
    };
  }

  if (accountStatus && accountStatus !== 'active') {
    return {
      allowed: false,
      reason: `This ${getRoleDisplayName(userRole)} account is currently ${accountStatus}. Contact your platform administrator.`,
      redirectPath: getLoginPathForRole(expectedRole),
    };
  }

  if (userRole !== expectedRole) {
    const accountLabel = email ? ` (${email})` : '';
    return {
      allowed: false,
      reason: `Access denied: your account${accountLabel} is assigned the ${getRoleDisplayName(userRole)} role and cannot sign in to the ${getRoleDisplayName(expectedRole)} portal.`,
      redirectPath: getDashboardPathForRole(userRole),
    };
  }

  return {
    allowed: true,
    redirectPath: getDashboardPathForRole(expectedRole),
  };
}

export interface ParsedLoginIdentifier {
  kind: 'email' | 'indian_mobile' | 'login_id' | 'empty';
  normalized: string;
  e164Phone?: string;
}

/**
 * Classifies user login identifier for Field Agent, Retailer (mobile or email),
 * and Distributor (email or authorized login ID) login pages.
 */
export function parseLoginIdentifier(raw: string): ParsedLoginIdentifier {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { kind: 'empty', normalized: '' };
  }

  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    return { kind: 'email', normalized: trimmed.toLowerCase() };
  }

  const digits = trimmed.replace(/[\s\-()]/g, '');
  const indianTenDigit = digits.replace(/^\+?91/, '').replace(/^0/, '');
  if (/^[6-9]\d{9}$/.test(indianTenDigit)) {
    return {
      kind: 'indian_mobile',
      normalized: indianTenDigit,
      e164Phone: `+91${indianTenDigit}`,
    };
  }

  return { kind: 'login_id', normalized: trimmed.toLowerCase() };
}

export type FieldAgentLoginValidationResult =
  | { ok: true; email: string }
  | { ok: false; field: 'identifier' | 'password'; error: string };

/**
 * Validates Field Agent login form input cleanly before invoking Firebase Auth.
 * Existing Field Agent accounts authenticate with Firebase Email/Password or Google.
 */
export function validateFieldAgentLoginInput(
  rawIdentifier: string,
  password: string
): FieldAgentLoginValidationResult {
  const parsed = parseLoginIdentifier(rawIdentifier);

  if (parsed.kind === 'empty') {
    return {
      ok: false,
      field: 'identifier',
      error: 'Enter your registered email address or 10-digit mobile number.',
    };
  }

  if (parsed.kind === 'indian_mobile') {
    return {
      ok: false,
      field: 'identifier',
      error: `Mobile number detected (${parsed.e164Phone}). Field Agent password sign-in requires the email address registered by your distributor.`,
    };
  }

  if (parsed.kind !== 'email') {
    return {
      ok: false,
      field: 'identifier',
      error: 'Enter a valid registered email address (for example, agent@company.com).',
    };
  }

  if (!password) {
    return {
      ok: false,
      field: 'password',
      error: 'Enter your password to sign in.',
    };
  }

  return { ok: true, email: parsed.normalized };
}

/**
 * Translates raw Firebase Auth error codes/messages into concise, user-friendly copy.
 */
export function formatAuthErrorMessage(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = raw.trim();
  if (!text) return null;
  const lower = text.toLowerCase();

  if (
    lower.includes('auth/invalid-credential') ||
    lower.includes('auth/wrong-password') ||
    lower.includes('auth/user-not-found') ||
    lower.includes('invalid_login_credentials')
  ) {
    return 'Incorrect email or password. Check your credentials or use Forgot Password to reset access.';
  }
  if (lower.includes('auth/invalid-email')) {
    return 'The email address format is invalid. Enter your registered field agent email.';
  }
  if (lower.includes('auth/too-many-requests')) {
    return 'Too many unsuccessful sign-in attempts. Wait a few minutes or reset your password.';
  }
  if (lower.includes('auth/user-disabled')) {
    return 'This account has been disabled. Contact your distributor or platform administrator.';
  }
  if (lower.includes('auth/network-request-failed')) {
    return 'Network error while contacting authentication servers. Check your connection and try again.';
  }
  if (lower.includes('auth/popup-closed-by-user') || lower.includes('auth/cancelled-popup-request')) {
    return 'Google sign-in popup was closed before completion. Try again or sign in with email and password.';
  }
  return text;
}

export function resolveSafePostLoginPath(params: {
  role: UserRole;
  invoiceParam?: string | null;
}): string {
  const { role, invoiceParam } = params;
  const cleanedInvoice = (invoiceParam || '').trim();
  if (
    cleanedInvoice &&
    /^[a-zA-Z0-9_-]{4,128}$/.test(cleanedInvoice) &&
    (role === 'retailer' || role === 'admin')
  ) {
    return `/invoice/${encodeURIComponent(cleanedInvoice)}`;
  }
  return getDashboardPathForRole(role);
}
