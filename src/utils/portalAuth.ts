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
      return '/field-agent';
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
 * - Admin cannot log into Distributor, Retailer, or Manufacturer portals.
 * - Distributor cannot access Retailer, Manufacturer, or Admin portals.
 * - Retailer cannot access Distributor, Admin, or Manufacturer portals.
 * - Manufacturer cannot access Distributor, Retailer, or Admin portals.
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
 * Classifies user login identifier for Retailer (mobile or email)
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
