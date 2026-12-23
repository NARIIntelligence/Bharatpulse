import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_USER_ROLES,
  evaluatePortalAccess,
  getDashboardPathForRole,
  getLoginPathForRole,
  parseLoginIdentifier,
  resolveSafePostLoginPath,
} from './portalAuth';

test('Portal route mappings match required independent login and dashboard routes', () => {
  assert.equal(getLoginPathForRole('admin'), '/admin/login');
  assert.equal(getLoginPathForRole('distributor'), '/distributor/login');
  assert.equal(getLoginPathForRole('retailer'), '/retailer/login');
  assert.equal(getLoginPathForRole('manufacturer'), '/manufacturer/login');

  assert.equal(getDashboardPathForRole('admin'), '/admin');
  assert.equal(getDashboardPathForRole('distributor'), '/distributor');
  assert.equal(getDashboardPathForRole('retailer'), '/retailer');
  assert.equal(getDashboardPathForRole('manufacturer'), '/manufacturer');
});

test('16-cell cross-portal authorization matrix strictly enforces 1-to-1 role isolation', () => {
  for (const userRole of ALL_USER_ROLES) {
    for (const expectedRole of ALL_USER_ROLES) {
      const decision = evaluatePortalAccess({
        userRole,
        expectedRole,
        accountStatus: 'active',
        email: `${userRole}@example.com`,
      });
      if (userRole === expectedRole) {
        assert.equal(decision.allowed, true, `Expected ${userRole} to access ${expectedRole}`);
        assert.equal(decision.redirectPath, getDashboardPathForRole(expectedRole));
      } else {
        assert.equal(
          decision.allowed,
          false,
          `Cross-portal leak: ${userRole} must NOT access ${expectedRole}`
        );
        assert.ok(decision.reason && decision.reason.includes('Access denied'));
        assert.equal(decision.redirectPath, getDashboardPathForRole(userRole));
      }
    }
  }
});

test('Suspended or disabled accounts are blocked even on their own role portal', () => {
  for (const status of ['suspended', 'disabled'] as const) {
    const decision = evaluatePortalAccess({
      userRole: 'distributor',
      expectedRole: 'distributor',
      accountStatus: status,
      email: 'dist@example.com',
    });
    assert.equal(decision.allowed, false);
    assert.ok(decision.reason?.includes(status));
  }
});

test('parseLoginIdentifier accurately distinguishes email, Indian mobile, and login IDs', () => {
  const email = parseLoginIdentifier('  Owner@RetailShop.in ');
  assert.equal(email.kind, 'email');
  assert.equal(email.normalized, 'owner@retailshop.in');

  const mobile1 = parseLoginIdentifier('98765 43210');
  assert.equal(mobile1.kind, 'indian_mobile');
  assert.equal(mobile1.e164Phone, '+919876543210');

  const mobile2 = parseLoginIdentifier('+91-9811122334');
  assert.equal(mobile2.kind, 'indian_mobile');
  assert.equal(mobile2.e164Phone, '+919811122334');

  const loginId = parseLoginIdentifier('DIST-UP-004');
  assert.equal(loginId.kind, 'login_id');
  assert.equal(loginId.normalized, 'dist-up-004');

  assert.equal(parseLoginIdentifier('   ').kind, 'empty');
});

test('resolveSafePostLoginPath prevents open redirects and blocks manufacturer from raw invoice routes', () => {
  assert.equal(
    resolveSafePostLoginPath({ role: 'retailer', invoiceParam: 'inv_abc12345' }),
    '/invoice/inv_abc12345'
  );
  assert.equal(
    resolveSafePostLoginPath({ role: 'manufacturer', invoiceParam: 'inv_abc12345' }),
    '/manufacturer'
  );
  assert.equal(
    resolveSafePostLoginPath({ role: 'retailer', invoiceParam: '../../evil' }),
    '/retailer'
  );
  assert.equal(resolveSafePostLoginPath({ role: 'distributor' }), '/distributor');
});
