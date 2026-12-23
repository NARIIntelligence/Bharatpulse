import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildActiveAssignmentId,
  buildAgentPerformanceSummary,
  canFieldAgentCollectForRetailer,
  computeDistributorRetailerOutstanding,
  planBulkRetailerAssignment,
  validateAssignmentEligibility,
} from './fieldAgentAssignments';
import type {
  CreditAdjustment,
  FieldAgent,
  FieldAgentRetailerAssignment,
  FieldCollection,
  Invoice,
  PaymentRecord,
  Retailer,
} from '../types/domain';

const distA = 'DIST_A';
const distB = 'DIST_B';

const agent1: FieldAgent = {
  agent_id: 'AG_1',
  distributor_id: distA,
  distributor_name: 'Dist A Traders',
  name: 'Ramesh Kumar',
  mobile: '9876500001',
  email: 'ramesh@example.com',
  assigned_areas: ['Lucknow'],
  status: 'active',
  created_by: 'uid_dist_a',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const agent2: FieldAgent = {
  ...agent1,
  agent_id: 'AG_2',
  name: 'Suresh Verma',
  mobile: '9876500002',
  email: 'suresh@example.com',
};

const agentOtherDist: FieldAgent = {
  ...agent1,
  agent_id: 'AG_B1',
  distributor_id: distB,
  distributor_name: 'Dist B Wholesale',
  email: 'b1@example.com',
};

const agentInactive: FieldAgent = {
  ...agent1,
  agent_id: 'AG_OLD',
  status: 'disabled',
};

test('active assignment ID is deterministic per distributor and retailer', () => {
  assert.equal(buildActiveAssignmentId(distA, 'RPT-000001'), 'DIST_A__RPT-000001');
  assert.notEqual(
    buildActiveAssignmentId(distA, 'RPT-000001'),
    buildActiveAssignmentId(distB, 'RPT-000001'),
  );
});

test('validateAssignmentEligibility enforces same-distributor active agent and mapped retailers', () => {
  const mapped = new Set(['RPT-000001', 'RPT-000002', 'RPT-000003']);

  // Valid assignment
  const ok = validateAssignmentEligibility({
    distributorId: distA,
    agent: agent1,
    mappedRetailerIds: mapped,
    requestedRetailerIds: ['RPT-000001', 'RPT-000002', 'RPT-000001'],
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.validRetailerIds, ['RPT-000001', 'RPT-000002']);

  // Cross-distributor agent blocked
  const crossDist = validateAssignmentEligibility({
    distributorId: distA,
    agent: agentOtherDist,
    mappedRetailerIds: mapped,
    requestedRetailerIds: ['RPT-000001'],
  });
  assert.equal(crossDist.ok, false);
  assert.match(crossDist.error || '', /another distributor/i);

  // Inactive agent blocked
  const inactive = validateAssignmentEligibility({
    distributorId: distA,
    agent: agentInactive,
    mappedRetailerIds: mapped,
    requestedRetailerIds: ['RPT-000001'],
  });
  assert.equal(inactive.ok, false);
  assert.match(inactive.error || '', /inactive/i);

  // Unmapped retailer blocked
  const unmapped = validateAssignmentEligibility({
    distributorId: distA,
    agent: agent1,
    mappedRetailerIds: mapped,
    requestedRetailerIds: ['RPT-000001', 'RPT-999999'],
  });
  assert.equal(unmapped.ok, false);
  assert.deepEqual(unmapped.rejectedRetailerIds, ['RPT-999999']);
});

test('planBulkRetailerAssignment preserves REASSIGNED history and keeps one active agent per retailer per distributor', () => {
  const existingMap = new Map<string, FieldAgentRetailerAssignment>([
    [
      buildActiveAssignmentId(distA, 'RPT-000001'),
      {
        assignmentId: buildActiveAssignmentId(distA, 'RPT-000001'),
        distributorId: distA,
        fieldAgentId: agent1.agent_id,
        retailerId: 'RPT-000001',
        assignedBy: 'uid_dist_a',
        assignedAt: '2026-01-01T00:00:00.000Z',
        status: 'ACTIVE',
        lastVisitAt: '2026-01-10T10:00:00.000Z',
        lastVisitStatus: 'VISITED',
        lastVisitRemarks: 'Initial visit by Agent 1',
        updatedAt: '2026-01-10T10:00:00.000Z',
      },
    ],
    [
      buildActiveAssignmentId(distA, 'RPT-000002'),
      {
        assignmentId: buildActiveAssignmentId(distA, 'RPT-000002'),
        distributorId: distA,
        fieldAgentId: agent2.agent_id,
        retailerId: 'RPT-000002',
        assignedBy: 'uid_dist_a',
        assignedAt: '2026-01-01T00:00:00.000Z',
        status: 'ACTIVE',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  ]);

  const plan = planBulkRetailerAssignment({
    distributorId: distA,
    actorUid: 'uid_dist_a',
    fieldAgentId: agent2.agent_id,
    retailerIds: ['RPT-000001', 'RPT-000002', 'RPT-000003'],
    existingByAssignmentId: existingMap,
  });

  assert.equal(plan.length, 3);

  // RPT-000001 reassigned from AG_1 -> AG_2 with history snapshot preserved
  const r1 = plan[0];
  assert.equal(r1.skippedAlreadyAssigned, false);
  assert.equal(r1.isUpdate, true);
  assert.equal(r1.data.fieldAgentId, agent2.agent_id);
  assert.equal(r1.data.previousFieldAgentId, agent1.agent_id);
  assert.ok(r1.historySnapshot, 'History snapshot must be created on reassignment');
  assert.equal(r1.historySnapshot?.status, 'REASSIGNED');
  assert.equal(r1.historySnapshot?.fieldAgentId, agent1.agent_id);
  assert.equal(r1.historySnapshot?.lastVisitRemarks, 'Initial visit by Agent 1');

  // RPT-000002 already assigned to AG_2 -> skipped cleanly
  const r2 = plan[1];
  assert.equal(r2.skippedAlreadyAssigned, true);

  // RPT-000003 brand new assignment -> create without history snapshot
  const r3 = plan[2];
  assert.equal(r3.skippedAlreadyAssigned, false);
  assert.equal(r3.isUpdate, false);
  assert.equal(r3.historySnapshot, undefined);
  assert.equal(r3.data.status, 'ACTIVE');
});

test('canFieldAgentCollectForRetailer strictly isolates Agent 1, Agent 2, unassigned, inactive, and cross-distributor', () => {
  const assignForAgent1: FieldAgentRetailerAssignment = {
    assignmentId: buildActiveAssignmentId(distA, 'RPT-000001'),
    distributorId: distA,
    fieldAgentId: agent1.agent_id,
    retailerId: 'RPT-000001',
    assignedBy: 'uid_dist_a',
    assignedAt: '2026-01-01T00:00:00.000Z',
    status: 'ACTIVE',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  assert.equal(
    canFieldAgentCollectForRetailer({ agent: agent1, assignment: assignForAgent1, retailerId: 'RPT-000001' }).ok,
    true,
  );
  // Agent 2 cannot collect from Agent 1's retailer
  assert.equal(
    canFieldAgentCollectForRetailer({ agent: agent2, assignment: assignForAgent1, retailerId: 'RPT-000001' }).ok,
    false,
  );
  // Cross-distributor agent blocked
  assert.equal(
    canFieldAgentCollectForRetailer({ agent: agentOtherDist, assignment: assignForAgent1, retailerId: 'RPT-000001' }).ok,
    false,
  );
  // Inactive agent blocked
  assert.equal(
    canFieldAgentCollectForRetailer({ agent: agentInactive, assignment: assignForAgent1, retailerId: 'RPT-000001' }).ok,
    false,
  );
  // Unassigned / inactive assignment blocked
  assert.equal(
    canFieldAgentCollectForRetailer({
      agent: agent1,
      assignment: { ...assignForAgent1, status: 'INACTIVE' },
      retailerId: 'RPT-000001',
    }).ok,
    false,
  );
  assert.equal(
    canFieldAgentCollectForRetailer({ agent: agent1, assignment: null, retailerId: 'RPT-000001' }).ok,
    false,
  );
});

test('computeDistributorRetailerOutstanding isolates distributor ledger and excludes duplicates, test docs & unverified payments', () => {
  const retailer: Partial<Retailer> = {
    retailer_id: 'RPT-000001',
    assigned_distributor_id: distA,
    opening_balance: 1000,
    opening_balance_verified: true,
  };

  const invoices = [
    {
      invoice_id: 'INV_1',
      distributor_id: distA,
      retailer_id: 'RPT-000001',
      invoice_amount: 5000,
      invoice_date: '2026-02-01',
      is_duplicate: false,
      document_type: 'TAX_INVOICE',
    },
    {
      invoice_id: 'INV_DUP',
      distributor_id: distA,
      retailer_id: 'RPT-000001',
      invoice_amount: 5000,
      invoice_date: '2026-02-01',
      is_duplicate: true,
      document_type: 'TAX_INVOICE',
    },
    {
      invoice_id: 'INV_TEST',
      distributor_id: distA,
      retailer_id: 'RPT-000001',
      invoice_amount: 9999,
      invoice_date: '2026-02-02',
      is_duplicate: false,
      document_type: 'TEST_DOCUMENT',
    },
    {
      invoice_id: 'INV_OTHER_DIST',
      distributor_id: distB,
      retailer_id: 'RPT-000001',
      invoice_amount: 20000,
      invoice_date: '2026-02-03',
      is_duplicate: false,
      document_type: 'TAX_INVOICE',
    },
  ] as unknown as Invoice[];

  const payments = [
    {
      payment_id: 'PAY_1',
      distributor_id: distA,
      retailer_id: 'RPT-000001',
      amount: 2000,
      status: 'VERIFIED',
    },
    {
      payment_id: 'PAY_PENDING',
      distributor_id: distA,
      retailer_id: 'RPT-000001',
      amount: 1500,
      status: 'SUBMITTED',
    },
    {
      payment_id: 'PAY_DIST_B',
      distributor_id: distB,
      retailer_id: 'RPT-000001',
      amount: 10000,
      status: 'VERIFIED',
    },
  ] as unknown as PaymentRecord[];

  const adjustments = [
    {
      adjustment_id: 'ADJ_1',
      distributor_id: distA,
      retailer_id: 'RPT-000001',
      type: 'CREDIT_NOTE',
      amount: 500,
      status: 'APPROVED',
    },
  ] as unknown as CreditAdjustment[];

  const ledgerA = computeDistributorRetailerOutstanding({
    retailer,
    distributorId: distA,
    retailerId: 'RPT-000001',
    invoices,
    payments,
    adjustments,
  });

  // 1000 opening + 5000 invoice - 2000 verified payment - 500 credit note = 3500
  assert.equal(ledgerA.invoiceCount, 1);
  assert.equal(ledgerA.totalInvoiceValue, 5000);
  assert.equal(ledgerA.verifiedPayments, 2000);
  assert.equal(ledgerA.approvedAdjustments, 500);
  assert.equal(ledgerA.outstandingBalance, 3500);

  // For Dist B (multi-distributor retailer): opening balance belongs to Dist A, so Dist B starts at 0
  const ledgerB = computeDistributorRetailerOutstanding({
    retailer,
    distributorId: distB,
    retailerId: 'RPT-000001',
    invoices,
    payments,
    adjustments,
  });
  assert.equal(ledgerB.invoiceCount, 1);
  assert.equal(ledgerB.totalInvoiceValue, 20000);
  assert.equal(ledgerB.verifiedPayments, 10000);
  assert.equal(ledgerB.outstandingBalance, 10000);
});

test('buildAgentPerformanceSummary accurately counts active retailers, verified vs pending collections, and latest visit', () => {
  const assignments: FieldAgentRetailerAssignment[] = [
    {
      assignmentId: 'DIST_A__R1',
      distributorId: distA,
      fieldAgentId: agent1.agent_id,
      retailerId: 'R1',
      assignedBy: 'u',
      assignedAt: '2026-01-01',
      status: 'ACTIVE',
      lastVisitAt: '2026-03-01T10:00:00Z',
      updatedAt: '2026-03-01',
    },
    {
      assignmentId: 'hist_1',
      distributorId: distA,
      fieldAgentId: agent1.agent_id,
      retailerId: 'R2',
      assignedBy: 'u',
      assignedAt: '2026-01-01',
      status: 'REASSIGNED',
      updatedAt: '2026-02-01',
    },
    {
      assignmentId: 'DIST_A__R2',
      distributorId: distA,
      fieldAgentId: agent2.agent_id,
      retailerId: 'R2',
      assignedBy: 'u',
      assignedAt: '2026-02-01',
      status: 'ACTIVE',
      lastVisitAt: '2026-03-05T14:00:00Z',
      updatedAt: '2026-03-05',
    },
  ];

  const collections = [
    { collection_id: 'C1', agent_id: agent1.agent_id, amount: 1200, status: 'VERIFIED' },
    { collection_id: 'C2', agent_id: agent1.agent_id, amount: 800, status: 'PENDING_RECONCILIATION' },
    { collection_id: 'C3', agent_id: agent2.agent_id, amount: 3000, status: 'VERIFIED' },
    { collection_id: 'C4', agent_id: agent2.agent_id, amount: 500, status: 'REJECTED' },
  ] as unknown as FieldCollection[];

  const rows = buildAgentPerformanceSummary({
    agents: [agent1, agent2],
    assignments,
    collections,
  });

  assert.equal(rows[0].activeRetailerCount, 1);
  assert.equal(rows[0].verifiedCollected, 1200);
  assert.equal(rows[0].pendingCollected, 800);
  assert.equal(rows[0].lastVisitAt, '2026-03-01T10:00:00Z');

  assert.equal(rows[1].activeRetailerCount, 1);
  assert.equal(rows[1].verifiedCollected, 3000);
  assert.equal(rows[1].pendingCollected, 0);
  assert.equal(rows[1].lastVisitAt, '2026-03-05T14:00:00Z');
});
