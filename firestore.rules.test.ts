import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const blueprintPath = path.resolve(process.cwd(), 'firebase-blueprint.json');

test('Phase 6: firestore.rules exists, uses rules_version 2, and has global default-deny gate', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  assert.match(rules, /rules_version\s*=\s*'2';/);
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
});

test('Phase 1/6: every collection in firebase-blueprint.json has an explicit match block', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf8'));
  const collections = Object.keys(blueprint.firestore);
  assert.ok(collections.length >= 12, 'Expected at least 12 collections in blueprint');
  for (const colPath of collections) {
    assert.ok(
      rules.includes(`match ${colPath}`),
      `Missing match block in firestore.rules for blueprint path: ${colPath}`
    );
  }
});

test('Dirty Dozen #1 & #2: blocks self-promotion to admin and role tampering on update', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  assert.ok(rules.includes("incoming().role == existing().role"));
  assert.ok(rules.includes("affectedKeys().hasOnly(['display_name', 'phone', 'updated_at'])"));
  assert.ok(rules.includes('email_role_bindings'));
});

test('Dirty Dozen #3 & #4: distributors cannot delete invoices and hide action restricts affectedKeys', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  assert.ok(rules.includes('allow delete: if isAdmin() && isValidId(invoiceId);'));
  assert.ok(
    rules.includes("affectedKeys().hasOnly(['distributor_visibility', 'hidden_by', 'hidden_at', 'updated_at'])")
  );
  assert.match(rules, /(incoming\(\)|next)\.distributor_visibility == false/);
});

test('Dirty Dozen #5 & #6: strict tenant isolation on invoice list & get rules', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  assert.ok(rules.includes('isActiveDistributor() && resource.data.distributor_id == userEntityId()'));
  assert.ok(rules.includes('isActiveRetailer() && resource.data.retailer_id == userEntityId()'));
});

test('Dirty Dozen #7 & #8 (Test 18): retailers cannot mark invoices PAID or create VERIFIED payments', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  assert.match(rules, /(incoming\(\)|next)\.payment_status == 'PENDING_VERIFICATION'/);
  assert.ok(rules.includes("incoming().status == 'SUBMITTED'"));
  assert.ok(rules.includes("!('verified_by' in incoming())"));
});

test('Dirty Dozen #9, #10, #11, #12: strict key allowlists, email_verified, immutable audit logs, ID validation', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  assert.ok(rules.includes('request.auth.token.email_verified == true'));
  assert.ok(rules.includes('isValidId('));
  assert.ok(rules.includes('data.keys().hasOnly('));
  assert.match(rules, /match \/audit_logs\/\{logId\}[\s\S]*allow update, delete: if false;/);
});

test('Firestore query-planner compatibility: no method calls on resource.data.<field> in allow list rules', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  const listRuleBlocks = rules.match(/allow list:[^;]+;/g) || [];
  assert.ok(listRuleBlocks.length >= 10, 'Expected allow list rules across collections');
  for (const block of listRuleBlocks) {
    assert.doesNotMatch(
      block,
      /resource\.data\.[a-zA-Z0-9_]+\.[a-zA-Z0-9_]+\(/,
      `Static query planner cannot prove method calls on resource.data fields in: ${block}`
    );
  }
  assert.ok(
    rules.includes('resource.data.email == request.auth.token.email.lower()'),
    'email_role_bindings list rule must compare resource.data.email directly to request.auth.token.email.lower()'
  );
});

test('Section 8 RBAC: distributors cannot read invoice_events or invoice_items; whatsapp_logs scoped strictly to own distributor; credit_adjustments Admin-only', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  assert.match(rules, /match \/invoice_events\/\{eventId\}\s*\{\s*allow get, list: if isAdmin\(\);/);
  const waMatch = rules.match(/match \/whatsapp_logs\/\{logId\} \{([\s\S]*?)\n    \}/);
  assert.ok(waMatch, 'Expected whatsapp_logs block');
  assert.ok(waMatch[1].includes('isActiveDistributor() && resource.data.distributor_id == userEntityId()'));
  assert.ok(!waMatch[1].includes('isActiveRetailer()'));
  assert.ok(!waMatch[1].includes('isActiveManufacturer()'));
  assert.ok(!waMatch[1].includes('isActiveFieldAgent()'));
  assert.match(rules, /match \/credit_adjustments\/\{adjustmentId\}[\s\S]*allow create: if isAdmin\(\)/);
  assert.match(rules, /match \/credit_adjustments\/\{adjustmentId\}[\s\S]*allow delete: if false;/);
});

test('Auto-Processing Engine rules: distributor_retailer_mapping, provisional retailers, nullable invoice_amount, and new statuses', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  assert.ok(rules.includes('match /distributor_retailer_mapping/{mappingId}'));
  assert.ok(rules.includes('is_provisional'));
  assert.ok(rules.includes('data.invoice_amount == null'));
  assert.ok(rules.includes('EXTRACTION_FAILED'));
  assert.ok(rules.includes('BLOCKED_UNVERIFIED_RECIPIENT'));
  assert.ok(rules.includes('PENDING_EXTRACTION'));
});

test('Quota queue & auto-registration rules: processing jobs, immutable extraction logs, NEEDS_RETRY, and TEST_DOCUMENT block', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  assert.ok(rules.includes('match /invoice_processing_jobs/{jobId}'));
  assert.match(rules, /match \/invoice_extraction_logs\/\{logId\}[\s\S]*allow get, list: if isAdmin\(\);/);
  assert.match(rules, /match \/invoice_extraction_logs\/\{logId\}[\s\S]*allow update, delete: if false;/);
  assert.ok(rules.includes('NEEDS_RETRY'));
  assert.ok(rules.includes('SKIPPED_TEST_DOCUMENT'));
  assert.ok(rules.includes('AUTO_INVOICE_REGISTRATION'));
  assert.ok(rules.includes('SELLER_DISTRIBUTOR_MISMATCH'));
  assert.ok(rules.includes('UNMATCHED_EXCEPTION'));
  assert.ok(rules.includes('TEST_DOCUMENT_BLOCKED'));
});

test('Permanent invoice PDF vault & WhatsApp document fields enforced in firestore.rules and storage.rules', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  for (const field of [
    'storage_path',
    'storage_bucket',
    'content_type',
    'file_size',
    'upload_id',
    'document_storage_status',
    'upload_status',
    'whatsapp_document_status',
    'uploaded_at',
  ]) {
    assert.ok(rules.includes(`'${field}'`), `firestore.rules missing Invoice field ${field}`);
  }
  assert.ok(rules.includes('ATTACHED_SENT'));
  assert.ok(rules.includes('CORRUPTED'));

  const storageRulesPath = path.resolve(process.cwd(), 'storage.rules');
  const storageRules = fs.readFileSync(storageRulesPath, 'utf8');
  assert.ok(storageRules.includes('match /permanent-invoices/{distributorId}/{invoiceId}/{fileName}'));
  assert.ok(storageRules.includes('match /invoices/{distributorId}/{invoiceId}/{fileName}'));
  assert.ok(storageRules.includes('isAuthorizedReader(distributorId)'));
  assert.ok(storageRules.includes('allow list, update, delete: if false;'));
  assert.ok(storageRules.includes('houseofnari797@gmail.com'));
});

test('CEL expression budget guard: no allow rule expands past 950 tokens (prevents Firestore 1,000-expression PERMISSION_DENIED)', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  const countTokens = (code: string) =>
    (code.match(/'[^']*'|[a-zA-Z_][a-zA-Z0-9_]*|\d+|&&|\|\||==|!=|<=|>=|<|>|\.|\[|\(/g) || []).length;
  const fns: Record<string, string> = {};
  for (const m of rules.matchAll(/function ([a-zA-Z0-9_]+)\([^)]*\)\s*\{([\s\S]*?)\n    \}/g)) {
    fns[m[1]] = m[2];
  }
  const expandCount = (body: string, depth = 0): number => {
    if (depth > 8) return 0;
    let total = countTokens(body);
    for (const [name, fbody] of Object.entries(fns)) {
      const calls = (body.match(new RegExp(`\\b${name}\\(`, 'g')) || []).length;
      if (calls > 0) total += calls * expandCount(fbody, depth + 1);
    }
    return total;
  };
  for (const m of rules.matchAll(/match (\/[a-zA-Z0-9_{}/]+) \{([\s\S]*?)\n    \}/g)) {
    const col = m[1];
    for (const a of m[2].matchAll(/allow ([a-z, ]+): if([\s\S]*?);/g)) {
      const expanded = expandCount(a[2]);
      assert.ok(
        expanded <= 950,
        `${col} allow ${a[1]} expanded to ${expanded} tokens (> 950 budget — risks Firestore 1,000-expression limit)`
      );
    }
  }
});

test('Manufacturer Zero-PII & Cross-Brand Isolation: manufacturers blocked from raw operational collections and scoped on analytics_*', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  for (const rawCol of ['invoices', 'invoice_items', 'retailers', 'distributors', 'payments', 'product_aliases']) {
    const blockMatch = rules.match(new RegExp(`match \\/${rawCol}\\/\\{[^}]+\\} \\{([\\s\\S]*?)\\n    \\}`));
    assert.ok(blockMatch, `Expected match block for ${rawCol}`);
    assert.ok(
      !blockMatch[1].includes('isActiveManufacturer()'),
      `CRITICAL PII LEAK: ${rawCol} must never grant access to isActiveManufacturer()`
    );
  }
  for (const aggCol of [
    'analytics_daily_product',
    'analytics_monthly_product',
    'analytics_geographic',
    'analytics_distribution',
    'analytics_demand',
    'analytics_forecasts',
    'manufacturer_reports',
    'manufacturer_chat_history',
  ]) {
    const blockMatch = rules.match(new RegExp(`match \\/${aggCol}\\/\\{[^}]+\\} \\{([\\s\\S]*?)\\n    \\}`));
    assert.ok(blockMatch, `Expected match block for ${aggCol}`);
    assert.ok(
      blockMatch[1].includes('resource.data.manufacturer_id == userEntityId()'),
      `${aggCol} list rule must enforce resource.data.manufacturer_id == userEntityId()`
    );
  }
});

test('Public portal config single-doc get does not expose platform_config or list queries', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  const blockMatch = rules.match(/match \/system_settings\/\{settingId\} \{([\s\S]*?)\n    \}/);
  assert.ok(blockMatch, 'Expected match block for system_settings');
  assert.ok(blockMatch[1].includes("settingId == 'public_portal_config'"));
  assert.ok(blockMatch[1].includes('allow list: if isAdmin();'));
  assert.ok(rules.includes("'distributor_registration_enabled'"));
});

test('Platform Upgrade rules: subscriptions, UPI payment verification, field agents, and pending->verified collection accounting', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  assert.ok(rules.includes("data.role in ['admin', 'distributor', 'retailer', 'manufacturer', 'field_agent']"));
  // Distributors cannot self-activate paid subscriptions
  const subBlock = rules.match(/match \/distributor_subscriptions\/\{distributorId\} \{([\s\S]*?)\n    \}/);
  assert.ok(subBlock);
  assert.ok(subBlock[1].includes("incoming().plan_id == 'ONBOARDING_FREE_3M'"));
  assert.ok(subBlock[1].includes('allow update: if isAdmin()'));
  assert.ok(subBlock[1].includes('allow delete: if false;'));
  // Distributors can only submit PENDING_VERIFICATION subscription payments
  const spBlock = rules.match(/match \/subscription_payments\/\{paymentId\} \{([\s\S]*?)\n    \}/);
  assert.ok(spBlock);
  assert.ok(spBlock[1].includes("incoming().status == 'PENDING_VERIFICATION'"));
  assert.ok(spBlock[1].includes('allow update: if isAdmin()'));
  // Field collections start strictly at PENDING_RECONCILIATION and never delete
  const fcBlock = rules.match(/match \/field_collections\/\{collectionId\} \{([\s\S]*?)\n    \}/);
  assert.ok(fcBlock);
  assert.ok(fcBlock[1].includes("incoming().status == 'PENDING_RECONCILIATION'"));
  assert.ok(fcBlock[1].includes("existing().status == 'PENDING_RECONCILIATION'"));
  assert.ok(fcBlock[1].includes('allow delete: if false;'));

  const storageRules = fs.readFileSync(path.resolve(process.cwd(), 'storage.rules'), 'utf8');
  assert.ok(storageRules.includes('match /platform-assets/upi-qr/{fileName}'));
  assert.ok(storageRules.includes('match /subscription-proofs/{distributorId}/{paymentId}/{fileName}'));
  assert.ok(storageRules.includes('match /collection-proofs/{distributorId}/{collectionId}/{fileName}'));
});

test('Auto-retailer identity index & multi-distributor mapping rules: no list enumeration on retailer_identity_keys and mapped distributor read access', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  const keyBlock = rules.match(/match \/retailer_identity_keys\/\{keyId\} \{([\s\S]*?)\n    \}/);
  assert.ok(keyBlock, 'Expected match block for retailer_identity_keys');
  assert.ok(keyBlock[1].includes('allow list: if isAdmin();'), 'Distributors must NOT enumerate retailer_identity_keys');
  assert.ok(keyBlock[1].includes('isActiveDistributor()'), 'Active distributors need exact-get/create for atomic lock');

  const counterBlock = rules.match(/match \/system_counters\/\{counterId\} \{([\s\S]*?)\n    \}/);
  assert.ok(counterBlock, 'Expected match block for system_counters');
  assert.ok(counterBlock[1].includes("counterId == 'retailer_seq'"));

  const retailerBlock = rules.match(/match \/retailers\/\{retailerId\} \{([\s\S]*?)\n    \}/);
  assert.ok(retailerBlock, 'Expected match block for retailers');
  assert.ok(
    retailerBlock[1].includes('distributor_retailer_mapping'),
    'Mapped distributors must be able to read mapped retailer profiles without exposing unmapped retailers',
  );
  assert.ok(rules.includes("'city'"));
  assert.ok(rules.includes("'district'"));
  assert.ok(rules.includes("'mapping_outcome'"));
  assert.ok(rules.includes("'merged_into_retailer_id'"));
});

test('Field Agent retailer assignment rules: strict per-agent isolation, no delete, visit-only agent updates, and collection guard', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  assert.ok(rules.includes('function isRetailerAssignedToAgent(retailerId)'));

  const assignBlock = rules.match(
    /match \/field_agent_retailer_assignments\/\{assignmentId\} \{([\s\S]*?)\n    \}/,
  );
  assert.ok(assignBlock, 'Expected match block for field_agent_retailer_assignments');
  assert.ok(assignBlock[1].includes('allow delete: if false;'), 'Assignments must preserve history');
  assert.ok(
    rules.includes(
      "affectedKeys().hasOnly(['lastVisitAt', 'lastVisitStatus', 'lastVisitRemarks', 'updatedAt'])",
    ),
    'Field agents may only update visit fields on their own active assignment',
  );
  assert.ok(
    rules.includes('get(/databases/$(database)/documents/field_agents/$(next.fieldAgentId)).data.distributor_id == u.entity_id'),
    'Distributors may only assign retailers to their own field agents',
  );

  // Retailers block: Field agents must NOT list all distributor retailers and can only get assigned ones
  const retailerBlock = rules.match(/match \/retailers\/\{retailerId\} \{([\s\S]*?)\n    \}/);
  assert.ok(retailerBlock, 'Expected match block for retailers');
  assert.ok(
    retailerBlock[1].includes('isRetailerAssignedToAgent(retailerId)'),
    'Field agent get on retailers must require active assignment',
  );
  const retailerListMatch = retailerBlock[1].match(/allow list:[^;]+;/);
  assert.ok(retailerListMatch);
  assert.ok(
    !retailerListMatch[0].includes('isActiveFieldAgent()'),
    'Field agents must NOT broadly list retailers by assigned_distributor_id',
  );

  // Field collections create: requires active assignment to submitting agent
  const fcBlock = rules.match(/match \/field_collections\/\{collectionId\} \{([\s\S]*?)\n    \}/);
  assert.ok(fcBlock);
  assert.ok(
    fcBlock[1].includes('isRetailerAssignedToAgent(incoming().retailer_id)'),
    'Field collection create must require active assignment to the submitting agent',
  );
});

