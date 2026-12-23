import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  DistributorAgentTerritory,
  DistributorRetailerMapping,
  FieldAgent,
  FieldAgentRetailerAssignment,
  FieldCollection,
  Invoice,
  InvoiceCollectionAssignment,
  PaymentAllocation,
  PaymentRecord,
  Retailer,
} from '../types/domain.ts';
import {
  buildCollectionControlCentreReport,
  detectTerritoryOverlap,
  evaluateInvoiceCollectionEligibility,
  matchRetailerToTerritory,
  planInvoiceCollectionAssignment,
  validateInvoiceWiseCollectionSubmission,
} from './territoryCollectionEngine.ts';
import {
  buildRetailerCompleteStatement,
  computeUpdatedInvoicePaymentFields,
  planPaymentAllocations,
} from './accountsReceivable.ts';
import {
  canFieldAgentCollectForRetailer,
  planBulkRetailerAssignment,
} from './fieldAgentAssignments.ts';

function makeInvoice(overrides: Partial<Invoice>): Invoice {
  return {
    invoice_id: 'inv_1',
    distributor_id: 'dist_a',
    retailer_id: 'RPT-001',
    invoice_number: 'INV-1001',
    invoice_date: '2026-01-10',
    due_date: '2026-01-25',
    invoice_amount: 10000,
    original_file_path: 'invoices/dist_a/inv_1/original.pdf',
    file_hash: 'hash_1',
    processing_status: 'COMPLETED',
    validation_status: 'VALID',
    document_type: 'PRODUCTION_INVOICE',
    whatsapp_status: 'SENT',
    payment_status: 'UNPAID',
    distributor_visibility: true,
    created_at: '2026-01-10T10:00:00.000Z',
    updated_at: '2026-01-10T10:00:00.000Z',
    created_by: 'uid_dist_a',
    ...overrides,
  };
}

function makeRetailer(overrides: Partial<Retailer>): Retailer {
  return {
    retailer_id: 'RPT-001',
    shop_name: 'Sharma General Store',
    gstin: '09ABCDE1234F1Z5',
    owner_email: 'sharma@store.in',
    mobile: '9876543210',
    address: '12 Main Market, Sipri Bazar, Jhansi 284003',
    city: 'Jhansi',
    district: 'Jhansi',
    state: 'Uttar Pradesh',
    pincode: '284003',
    assigned_distributor_id: 'dist_a',
    status: 'active',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeTerritory(overrides: Partial<DistributorAgentTerritory>): DistributorAgentTerritory {
  return {
    territoryId: 'ter_1',
    distributorId: 'dist_a',
    fieldAgentId: 'agent_ravi',
    district: 'Jhansi',
    city: 'Jhansi',
    area: 'Sipri Bazar',
    pinCodes: ['284003'],
    status: 'ACTIVE',
    createdBy: 'uid_dist_a',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('Module 2: detectTerritoryOverlap blocks overlapping PINs/areas unless shared coverage is authorized', () => {
  const existing = [
    makeTerritory({ territoryId: 'ter_1', fieldAgentId: 'agent_ravi', pinCodes: ['284003', '284001'] }),
  ];

  const blocked = detectTerritoryOverlap({
    distributorId: 'dist_a',
    candidate: {
      fieldAgentId: 'agent_amit',
      district: 'Jhansi',
      city: 'Jhansi',
      area: 'Civil Lines',
      pinCodes: ['284003'],
      allowSharedCoverage: false,
    },
    existingTerritories: existing,
  });
  assert.equal(blocked.length, 1);
  assert.deepEqual(blocked[0].overlappingPinCodes, ['284003']);

  const allowedShared = detectTerritoryOverlap({
    distributorId: 'dist_a',
    candidate: {
      fieldAgentId: 'agent_amit',
      district: 'Jhansi',
      city: 'Jhansi',
      area: 'Civil Lines',
      pinCodes: ['284003'],
      allowSharedCoverage: true,
    },
    existingTerritories: existing,
  });
  assert.equal(allowedShared.length, 0);
});

test('Acceptance Tests 1-6 & 19: Territory matching auto-assigns unique agent, isolates Distributor A vs B, and queues ambiguous/missing locations', () => {
  const retailer = makeRetailer({});
  const territories = [
    makeTerritory({ territoryId: 'ter_a', distributorId: 'dist_a', fieldAgentId: 'agent_ravi', pinCodes: ['284003'] }),
    makeTerritory({ territoryId: 'ter_b', distributorId: 'dist_b', fieldAgentId: 'agent_amit', pinCodes: ['284003'] }),
  ];

  // Distributor A -> Agent Ravi
  const matchA = matchRetailerToTerritory({
    distributorId: 'dist_a',
    retailer,
    territories,
    activeAgentIds: new Set(['agent_ravi']),
  });
  assert.equal(matchA.status, 'MATCHED');
  assert.equal(matchA.matchedAgentId, 'agent_ravi');
  assert.equal(matchA.tier, 'EXACT_PINCODE');

  // Distributor B -> Agent Amit (strictly isolated even for same RPT-001!)
  const matchB = matchRetailerToTerritory({
    distributorId: 'dist_b',
    retailer,
    territories,
    activeAgentIds: new Set(['agent_amit']),
  });
  assert.equal(matchB.status, 'MATCHED');
  assert.equal(matchB.matchedAgentId, 'agent_amit');

  // Ambiguous shared coverage under same distributor -> Unassigned queue
  const sharedTerritories = [
    makeTerritory({ territoryId: 'ter_1', distributorId: 'dist_a', fieldAgentId: 'agent_ravi', pinCodes: ['284003'], allowSharedCoverage: true }),
    makeTerritory({ territoryId: 'ter_2', distributorId: 'dist_a', fieldAgentId: 'agent_suresh', pinCodes: ['284003'], allowSharedCoverage: true }),
  ];
  const ambiguous = matchRetailerToTerritory({
    distributorId: 'dist_a',
    retailer,
    territories: sharedTerritories,
    activeAgentIds: new Set(['agent_ravi', 'agent_suresh']),
  });
  assert.equal(ambiguous.status, 'AMBIGUOUS_MULTI_AGENT');
  assert.equal(ambiguous.matchedAgentId, null);

  // Missing location -> Unassigned queue
  const noLoc = matchRetailerToTerritory({
    distributorId: 'dist_a',
    retailer: makeRetailer({ address: '', city: null, district: null, pincode: '' }),
    territories,
    activeAgentIds: new Set(['agent_ravi']),
  });
  assert.equal(noLoc.status, 'INSUFFICIENT_LOCATION');
  assert.equal(noLoc.matchedAgentId, null);
});

test('Module 4: Invoice collection eligibility blocks duplicates, test docs, invalid/pending, and zero balance', () => {
  assert.equal(
    evaluateInvoiceCollectionEligibility({ invoice: makeInvoice({}), remainingBalance: 10000 }).eligible,
    true,
  );
  assert.equal(
    evaluateInvoiceCollectionEligibility({ invoice: makeInvoice({ is_duplicate: true }), remainingBalance: 10000 }).eligible,
    false,
  );
  assert.equal(
    evaluateInvoiceCollectionEligibility({ invoice: makeInvoice({ document_type: 'TEST_DOCUMENT' }), remainingBalance: 10000 }).eligible,
    false,
  );
  assert.equal(
    evaluateInvoiceCollectionEligibility({ invoice: makeInvoice({ processing_status: 'NEEDS_REVIEW' }), remainingBalance: 10000 }).eligible,
    false,
  );
  assert.equal(
    evaluateInvoiceCollectionEligibility({ invoice: makeInvoice({ validation_status: 'INVALID' }), remainingBalance: 10000 }).eligible,
    false,
  );
  assert.equal(
    evaluateInvoiceCollectionEligibility({ invoice: makeInvoice({}), remainingBalance: 0 }).eligible,
    false,
  );
});

test('Acceptance Tests 7-18 & 20: End-to-end partial collection, overpayment guard, approval, rejection, isolation, and reassignment history', () => {
  const inv1 = makeInvoice({ invoice_id: 'inv_1', invoice_amount: 10000, invoice_date: '2026-01-10', due_date: '2026-01-20' });
  const invOtherDist = makeInvoice({ invoice_id: 'inv_b1', distributor_id: 'dist_b', invoice_amount: 25000 });

  const retailer = makeRetailer({});
  const agents: FieldAgent[] = [
    {
      agent_id: 'agent_ravi',
      distributor_id: 'dist_a',
      name: 'Ravi Kumar',
      mobile: '9800000001',
      email: 'ravi@dista.in',
      assigned_areas: ['Jhansi'],
      status: 'active',
      created_by: 'uid_dist_a',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    },
    {
      agent_id: 'agent_amit',
      distributor_id: 'dist_b',
      name: 'Amit Singh',
      mobile: '9800000002',
      email: 'amit@distb.in',
      assigned_areas: ['Jhansi'],
      status: 'active',
      created_by: 'uid_dist_b',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    },
  ];

  // Test 16: Agent cannot collect for another distributor's retailer
  const crossDistCheck = canFieldAgentCollectForRetailer({
    agent: agents[1],
    assignment: {
      distributorId: 'dist_a',
      fieldAgentId: 'agent_ravi',
      retailerId: 'RPT-001',
      status: 'ACTIVE',
    },
    retailerId: 'RPT-001',
  });
  assert.equal(crossDistCheck.ok, false);

  // Test 6 & 8: Overpayment guard rejects > balance unless advance authorized
  const openMap = new Map<string, number>([['inv_1', 10000]]);
  const overpayBlocked = validateInvoiceWiseCollectionSubmission({
    amount: 12000,
    allocationMode: 'SINGLE_INVOICE',
    proposedAllocations: [{ invoice_id: 'inv_1', amount: 12000 }],
    openInvoiceBalanceById: openMap,
    isAdvancePayment: false,
  });
  assert.equal(overpayBlocked.ok, false);

  const partialOk = validateInvoiceWiseCollectionSubmission({
    amount: 4000,
    allocationMode: 'SINGLE_INVOICE',
    proposedAllocations: [{ invoice_id: 'inv_1', amount: 4000 }],
    openInvoiceBalanceById: openMap,
    isAdvancePayment: false,
  });
  assert.equal(partialOk.ok, true);

  // Test 9 & 18: Pending and Rejected collections NEVER reduce outstanding or count as approved
  const pendingCol: FieldCollection = {
    collection_id: 'col_1',
    distributor_id: 'dist_a',
    agent_id: 'agent_ravi',
    agent_name: 'Ravi Kumar',
    retailer_id: 'RPT-001',
    retailer_name: 'Sharma General Store',
    amount: 4000,
    payment_mode: 'CASH',
    allocation_mode: 'SINGLE_INVOICE',
    proposed_invoice_ids: ['inv_1'],
    proposed_allocations: [{ invoice_id: 'inv_1', invoice_number: 'INV-1001', amount: 4000 }],
    collection_date: '2026-02-01',
    submitted_by: 'uid_ravi',
    submitted_at: '2026-02-01T10:00:00.000Z',
    status: 'PENDING_RECONCILIATION',
    updated_at: '2026-02-01T10:00:00.000Z',
  };
  const rejectedCol: FieldCollection = {
    ...pendingCol,
    collection_id: 'col_rej',
    amount: 3000,
    status: 'REJECTED',
    rejection_reason: 'Cash not received in office.',
  };

  const retAssignA: FieldAgentRetailerAssignment = {
    assignmentId: 'dist_a__RPT-001',
    distributorId: 'dist_a',
    fieldAgentId: 'agent_ravi',
    retailerId: 'RPT-001',
    assignedBy: 'uid_dist_a',
    assignmentSource: 'AUTO_TERRITORY',
    territoryId: 'ter_1',
    assignedAt: '2026-01-10T10:00:00.000Z',
    status: 'ACTIVE',
    lastVisitAt: '2026-02-01T09:30:00.000Z',
    lastVisitStatus: 'COLLECTION_DONE',
    updatedAt: '2026-02-01T09:30:00.000Z',
  };

  const mappings: DistributorRetailerMapping[] = [
    {
      mapping_id: 'dist_a__RPT-001',
      distributor_id: 'dist_a',
      retailer_id: 'RPT-001',
      retailer_name: 'Sharma General Store',
      mapping_source: 'GSTIN',
      mapping_confidence: 1,
      first_invoice_date: '2026-01-10',
      last_invoice_date: '2026-01-10',
      total_invoice_count: 1,
      total_invoice_value: 10000,
      relationship_status: 'ACTIVE',
      created_at: '2026-01-10T10:00:00.000Z',
      updated_at: '2026-01-10T10:00:00.000Z',
    },
  ];

  const beforeApproval = buildCollectionControlCentreReport({
    distributorId: 'dist_a',
    retailers: [retailer],
    mappings,
    agents,
    territories: [makeTerritory({})],
    retailerAssignments: [retAssignA],
    invoiceAssignments: [],
    invoices: [inv1, invOtherDist],
    payments: [],
    allocations: [],
    adjustments: [],
    collections: [pendingCol, rejectedCol],
    referenceDateIso: '2026-02-01',
  });

  // Ledger isolated to dist_a (₹10,000, NOT ₹35,000), pending & rejected did NOT reduce outstanding
  assert.equal(beforeApproval.kpis.total_retailer_outstanding, 10000);
  assert.equal(beforeApproval.kpis.amount_pending_approval, 4000);
  assert.equal(beforeApproval.agent_wise[0].amount_approved, 0);
  assert.equal(beforeApproval.agent_wise[0].amount_rejected, 3000);
  assert.equal(beforeApproval.agent_wise[0].retailers_visited, 1);

  // Tests 10-14: Distributor approves collection -> creates verified payment + bill-wise allocation -> reduces balance to ₹6,000
  const stmtBefore = buildRetailerCompleteStatement({
    distributorId: 'dist_a',
    retailerId: 'RPT-001',
    retailer,
    invoices: [inv1],
    payments: [],
    allocations: [],
    adjustments: [],
    asOfDate: '2026-02-01',
  });
  const allocPlan = planPaymentAllocations({
    amount: 4000,
    policy: 'MANUAL',
    openInvoices: stmtBefore.summary.open_invoices,
    manualAllocations: [{ invoice_id: 'inv_1', amount: 4000 }],
  });
  assert.equal(allocPlan.ok, true);
  assert.equal(allocPlan.allocated_amount, 4000);

  const verifiedPayment: PaymentRecord = {
    payment_id: 'pay_col_1',
    invoice_id: 'inv_1',
    distributor_id: 'dist_a',
    retailer_id: 'RPT-001',
    collection_id: 'col_1',
    agent_id: 'agent_ravi',
    amount: 4000,
    method: 'CASH',
    reference_number: 'CASH-1',
    status: 'VERIFIED',
    submitted_by: 'uid_ravi',
    verified_by: 'uid_dist_a',
    payment_date: '2026-02-01',
    created_at: '2026-02-01T11:00:00.000Z',
    updated_at: '2026-02-01T11:00:00.000Z',
  };
  const verifiedAlloc: PaymentAllocation = {
    allocation_id: 'alloc_pay_col_1_inv_1',
    payment_id: 'pay_col_1',
    collection_id: 'col_1',
    distributor_id: 'dist_a',
    retailer_id: 'RPT-001',
    invoice_id: 'inv_1',
    invoice_number: 'INV-1001',
    allocated_amount: 4000,
    allocation_policy: 'MANUAL',
    status: 'ACTIVE',
    created_by: 'uid_dist_a',
    created_at: '2026-02-01T11:00:00.000Z',
    updated_at: '2026-02-01T11:00:00.000Z',
  };
  const updatedInvFields = computeUpdatedInvoicePaymentFields({
    invoice: inv1,
    totalPaidAgainstInvoice: 4000,
    approvedAdjustmentsAmount: 0,
  });
  assert.equal(updatedInvFields.payment_status, 'PARTIAL');
  assert.equal(updatedInvFields.total_pending_amount, 6000);

  const afterApproval = buildCollectionControlCentreReport({
    distributorId: 'dist_a',
    retailers: [retailer],
    mappings,
    agents,
    territories: [makeTerritory({})],
    retailerAssignments: [retAssignA],
    invoiceAssignments: [],
    invoices: [inv1, invOtherDist],
    payments: [verifiedPayment],
    allocations: [verifiedAlloc],
    adjustments: [],
    collections: [{ ...pendingCol, status: 'VERIFIED', ledger_payment_id: 'pay_col_1' }, rejectedCol],
    referenceDateIso: '2026-02-01',
  });
  assert.equal(afterApproval.kpis.total_retailer_outstanding, 6000);
  assert.equal(afterApproval.kpis.approved_collections_today, 4000);
  assert.equal(afterApproval.agent_wise[0].amount_approved, 4000);
  assert.equal(afterApproval.agent_wise[0].collection_efficiency_pct, 40);

  // Test 20: Reassignment preserves history for BOTH retailer assignments & invoice assignments
  const invAssignPlan = planInvoiceCollectionAssignment({
    distributorId: 'dist_a',
    invoiceId: 'inv_1',
    retailerId: 'RPT-001',
    fieldAgentId: 'agent_ravi_2',
    assignmentSource: 'MANUAL',
    assignedBy: 'uid_dist_a',
    outstandingAtAssignment: 6000,
    existing: {
      assignmentId: 'ica_dist_a__inv_1',
      distributorId: 'dist_a',
      invoiceId: 'inv_1',
      retailerId: 'RPT-001',
      fieldAgentId: 'agent_ravi',
      assignedBy: 'uid_dist_a',
      assignedAt: '2026-01-10T10:00:00.000Z',
      status: 'ASSIGNED',
      outstandingAtAssignment: 10000,
      updatedAt: '2026-01-10T10:00:00.000Z',
    } as InvoiceCollectionAssignment,
  });
  assert.equal(invAssignPlan.activeRecord.fieldAgentId, 'agent_ravi_2');
  assert.equal(invAssignPlan.activeRecord.previousFieldAgentId, 'agent_ravi');
  assert.ok(invAssignPlan.historySnapshot);
  assert.equal(invAssignPlan.historySnapshot?.status, 'REASSIGNED');
  assert.equal(invAssignPlan.historySnapshot?.fieldAgentId, 'agent_ravi');

  const retReassignPlan = planBulkRetailerAssignment({
    distributorId: 'dist_a',
    actorUid: 'uid_dist_a',
    fieldAgentId: 'agent_ravi_2',
    retailerIds: ['RPT-001'],
    existingByAssignmentId: new Map([[retAssignA.assignmentId, retAssignA]]),
  });
  assert.equal(retReassignPlan[0].data.previousFieldAgentId, 'agent_ravi');
  assert.equal(retReassignPlan[0].historySnapshot?.status, 'REASSIGNED');
});
