import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_USER_ROLES,
  evaluatePortalAccess,
  formatAuthErrorMessage,
  getDashboardPathForRole,
  getLoginPathForRole,
  parseLoginIdentifier,
  resolveSafePostLoginPath,
  validateFieldAgentLoginInput,
} from './portalAuth';

test('Portal route mappings match required independent login and dashboard routes', () => {
  assert.equal(getLoginPathForRole('admin'), '/admin/login');
  assert.equal(getLoginPathForRole('distributor'), '/distributor/login');
  assert.equal(getLoginPathForRole('field_agent'), '/field-agent/login');
  assert.equal(getLoginPathForRole('retailer'), '/retailer/login');
  assert.equal(getLoginPathForRole('manufacturer'), '/manufacturer/login');

  assert.equal(getDashboardPathForRole('admin'), '/admin');
  assert.equal(getDashboardPathForRole('distributor'), '/distributor');
  assert.equal(getDashboardPathForRole('field_agent'), '/field-agent/dashboard');
  assert.equal(getDashboardPathForRole('retailer'), '/retailer');
  assert.equal(getDashboardPathForRole('manufacturer'), '/manufacturer');
});

test('25-cell cross-portal authorization matrix strictly enforces 1-to-1 role isolation including field_agent', () => {
  assert.equal(ALL_USER_ROLES.length, 5);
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

test('Non-field-agent roles are explicitly blocked from field_agent portal and field_agent is blocked from others', () => {
  for (const blockedRole of ['admin', 'distributor', 'retailer', 'manufacturer'] as const) {
    const intoFieldAgent = evaluatePortalAccess({
      userRole: blockedRole,
      expectedRole: 'field_agent',
      accountStatus: 'active',
      email: `${blockedRole}@retailpulseai.in`,
    });
    assert.equal(intoFieldAgent.allowed, false);
    assert.match(intoFieldAgent.reason || '', /Access denied/i);

    const outOfFieldAgent = evaluatePortalAccess({
      userRole: 'field_agent',
      expectedRole: blockedRole,
      accountStatus: 'active',
      email: 'agent@retailpulseai.in',
    });
    assert.equal(outOfFieldAgent.allowed, false);
    assert.equal(outOfFieldAgent.redirectPath, '/field-agent/dashboard');
  }
});

test('Suspended or disabled accounts are blocked even on their own role portal', () => {
  for (const role of ['distributor', 'field_agent'] as const) {
    for (const status of ['suspended', 'disabled'] as const) {
      const decision = evaluatePortalAccess({
        userRole: role,
        expectedRole: role,
        accountStatus: status,
        email: `${role}@example.com`,
      });
      assert.equal(decision.allowed, false);
      assert.ok(decision.reason?.includes(status));
    }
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

test('validateFieldAgentLoginInput validates empty, mobile, malformed, and valid email+password inputs', () => {
  const emptyId = validateFieldAgentLoginInput('', 'secret123');
  assert.equal(emptyId.ok, false);
  if (!emptyId.ok) assert.equal(emptyId.field, 'identifier');

  const mobile = validateFieldAgentLoginInput('9876543210', 'secret123');
  assert.equal(mobile.ok, false);
  if (!mobile.ok) {
    assert.equal(mobile.field, 'identifier');
    assert.match(mobile.error, /\+919876543210/);
  }

  const invalid = validateFieldAgentLoginInput('not-an-email', 'secret123');
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.equal(invalid.field, 'identifier');

  const missingPwd = validateFieldAgentLoginInput('agent@company.com', '');
  assert.equal(missingPwd.ok, false);
  if (!missingPwd.ok) assert.equal(missingPwd.field, 'password');

  const valid = validateFieldAgentLoginInput('  Agent@Company.com ', 'Pass@123');
  assert.equal(valid.ok, true);
  if (valid.ok) assert.equal(valid.email, 'agent@company.com');
});

test('formatAuthErrorMessage translates Firebase error codes cleanly', () => {
  assert.equal(formatAuthErrorMessage(null), null);
  assert.match(
    formatAuthErrorMessage('Firebase: Error (auth/invalid-credential).') || '',
    /Incorrect email or password/i
  );
  assert.match(
    formatAuthErrorMessage('Firebase: Error (auth/too-many-requests).') || '',
    /Too many unsuccessful/i
  );
  assert.match(
    formatAuthErrorMessage('Firebase: Error (auth/user-disabled).') || '',
    /disabled/i
  );
  assert.equal(
    formatAuthErrorMessage('Access denied: custom message'),
    'Access denied: custom message'
  );
});

test('resolveSafePostLoginPath prevents open redirects and sends field_agent to /field-agent/dashboard', () => {
  assert.equal(
    resolveSafePostLoginPath({ role: 'field_agent' }),
    '/field-agent/dashboard'
  );
  assert.equal(
    resolveSafePostLoginPath({ role: 'field_agent', invoiceParam: 'inv_abc12345' }),
    '/field-agent/dashboard'
  );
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
