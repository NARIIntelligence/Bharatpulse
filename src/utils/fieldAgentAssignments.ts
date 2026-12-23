import type {
  CreditAdjustment,
  FieldAgent,
  FieldAgentRetailerAssignment,
  FieldCollection,
  Invoice,
  PaymentRecord,
  Retailer,
} from '../types/domain.ts';

export function buildActiveAssignmentId(distributorId: string, retailerId: string): string {
  const d = String(distributorId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 56);
  const r = String(retailerId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 56);
  return `${d}__${r}`.slice(0, 128);
}

export function buildHistoryAssignmentId(
  distributorId: string,
  retailerId: string,
  seed?: string,
): string {
  const d = String(distributorId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
  const r = String(retailerId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
  const ts = Date.now().toString(36);
  const suffix = (seed || Math.random().toString(36).slice(2, 8)).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 10);
  return `hist_${d}_${r}_${ts}_${suffix}`.slice(0, 120);
}

export interface AssignmentEligibilityResult {
  ok: boolean;
  error?: string;
  validRetailerIds: string[];
  rejectedRetailerIds: string[];
}

/**
 * Validates that a distributor can assign the requested retailers to the target field agent.
 * Enforces:
 * - Target agent exists, belongs to the SAME distributor, and is active.
 * - Every requested retailer is mapped to that distributor.
 * - No duplicates in requested list.
 */
export function validateAssignmentEligibility(params: {
  distributorId: string;
  agent: Pick<FieldAgent, 'agent_id' | 'distributor_id' | 'status'> | null;
  mappedRetailerIds: Set<string>;
  requestedRetailerIds: string[];
}): AssignmentEligibilityResult {
  const { distributorId, agent, mappedRetailerIds } = params;
  if (!distributorId) {
    return { ok: false, error: 'Distributor ID is required.', validRetailerIds: [], rejectedRetailerIds: [] };
  }
  if (!agent) {
    return { ok: false, error: 'Selected field agent does not exist.', validRetailerIds: [], rejectedRetailerIds: [] };
  }
  if (agent.distributor_id !== distributorId) {
    return {
      ok: false,
      error: 'Cannot assign retailers to a field agent belonging to another distributor.',
      validRetailerIds: [],
      rejectedRetailerIds: [],
    };
  }
  if (agent.status !== 'active') {
    return {
      ok: false,
      error: 'Cannot assign retailers to an inactive or suspended field agent.',
      validRetailerIds: [],
      rejectedRetailerIds: [],
    };
  }

  const uniqueIds = Array.from(
    new Set(params.requestedRetailerIds.map((id) => String(id || '').trim()).filter(Boolean)),
  );
  if (uniqueIds.length === 0) {
    return { ok: false, error: 'Select at least one retailer to assign.', validRetailerIds: [], rejectedRetailerIds: [] };
  }

  const validRetailerIds: string[] = [];
  const rejectedRetailerIds: string[] = [];
  for (const rid of uniqueIds) {
    if (mappedRetailerIds.has(rid)) {
      validRetailerIds.push(rid);
    } else {
      rejectedRetailerIds.push(rid);
    }
  }

  if (rejectedRetailerIds.length > 0) {
    return {
      ok: false,
      error: `Unauthorized or unmapped retailer IDs for this distributor: ${rejectedRetailerIds.join(', ')}`,
      validRetailerIds,
      rejectedRetailerIds,
    };
  }

  return { ok: true, validRetailerIds, rejectedRetailerIds: [] };
}

export interface PlannedAssignmentWrite {
  activeDocId: string;
  isUpdate: boolean;
  data: {
    assignmentId: string;
    distributorId: string;
    fieldAgentId: string;
    retailerId: string;
    assignedBy: string;
    status: 'ACTIVE';
    previousFieldAgentId: string | null;
    lastVisitAt: string | null;
    lastVisitStatus: FieldAgentRetailerAssignment['lastVisitStatus'];
    lastVisitRemarks: string | null;
    unassignedAt: null;
  };
  historySnapshot?: {
    assignmentId: string;
    distributorId: string;
    fieldAgentId: string;
    retailerId: string;
    assignedBy: string;
    status: 'REASSIGNED';
    previousFieldAgentId: string | null;
    lastVisitAt: string | null;
    lastVisitStatus: FieldAgentRetailerAssignment['lastVisitStatus'];
    lastVisitRemarks: string | null;
  };
  skippedAlreadyAssigned: boolean;
}

/**
 * Plans one-active-primary-agent-per-retailer-per-distributor writes while preserving
 * full history whenever a retailer is reassigned from a previous field agent.
 */
export function planBulkRetailerAssignment(params: {
  distributorId: string;
  actorUid: string;
  fieldAgentId: string;
  retailerIds: string[];
  existingByAssignmentId: Map<string, FieldAgentRetailerAssignment>;
}): PlannedAssignmentWrite[] {
  const writes: PlannedAssignmentWrite[] = [];

  for (const retailerId of params.retailerIds) {
    const activeDocId = buildActiveAssignmentId(params.distributorId, retailerId);
    const existing = params.existingByAssignmentId.get(activeDocId);

    if (
      existing &&
      existing.status === 'ACTIVE' &&
      existing.fieldAgentId === params.fieldAgentId
    ) {
      writes.push({
        activeDocId,
        isUpdate: true,
        skippedAlreadyAssigned: true,
        data: {
          assignmentId: activeDocId,
          distributorId: params.distributorId,
          fieldAgentId: params.fieldAgentId,
          retailerId,
          assignedBy: existing.assignedBy || params.actorUid,
          status: 'ACTIVE',
          previousFieldAgentId: existing.previousFieldAgentId ?? null,
          lastVisitAt: existing.lastVisitAt ?? null,
          lastVisitStatus: existing.lastVisitStatus ?? null,
          lastVisitRemarks: existing.lastVisitRemarks ?? null,
          unassignedAt: null,
        },
      });
      continue;
    }

    let historySnapshot: PlannedAssignmentWrite['historySnapshot'];
    let previousFieldAgentId: string | null = null;
    if (existing && existing.fieldAgentId && existing.fieldAgentId !== params.fieldAgentId) {
      previousFieldAgentId = existing.fieldAgentId;
      if (existing.status === 'ACTIVE') {
        historySnapshot = {
          assignmentId: buildHistoryAssignmentId(params.distributorId, retailerId, existing.fieldAgentId),
          distributorId: params.distributorId,
          fieldAgentId: existing.fieldAgentId,
          retailerId,
          assignedBy: existing.assignedBy || params.actorUid,
          status: 'REASSIGNED',
          previousFieldAgentId: existing.previousFieldAgentId ?? null,
          lastVisitAt: existing.lastVisitAt ?? null,
          lastVisitStatus: existing.lastVisitStatus ?? null,
          lastVisitRemarks: existing.lastVisitRemarks ?? null,
        };
      }
    }

    writes.push({
      activeDocId,
      isUpdate: Boolean(existing),
      skippedAlreadyAssigned: false,
      data: {
        assignmentId: activeDocId,
        distributorId: params.distributorId,
        fieldAgentId: params.fieldAgentId,
        retailerId,
        assignedBy: params.actorUid,
        status: 'ACTIVE',
        previousFieldAgentId,
        lastVisitAt: existing?.lastVisitAt ?? null,
        lastVisitStatus: existing?.lastVisitStatus ?? null,
        lastVisitRemarks: existing?.lastVisitRemarks ?? null,
        unassignedAt: null,
      },
      historySnapshot,
    });
  }

  return writes;
}

/**
 * Computes official outstanding balance strictly for ONE distributor-retailer ledger.
 * Only VERIFIED payments and APPROVED credit adjustments reduce the balance.
 * Pending field collections NEVER reduce the balance.
 */
export function computeDistributorRetailerOutstanding(params: {
  retailer: Partial<Retailer> | null;
  distributorId: string;
  retailerId: string;
  invoices: Invoice[];
  payments: PaymentRecord[];
  adjustments: CreditAdjustment[];
}): {
  invoiceCount: number;
  totalInvoiceValue: number;
  verifiedPayments: number;
  approvedAdjustments: number;
  outstandingBalance: number;
  firstInvoiceDate: string | null;
  lastInvoiceDate: string | null;
} {
  const { retailer, distributorId, retailerId, invoices, payments, adjustments } = params;

  const billableInvoices = invoices.filter(
    (inv) =>
      inv.distributor_id === distributorId &&
      inv.retailer_id === retailerId &&
      !inv.is_duplicate &&
      inv.document_type !== 'TEST_DOCUMENT' &&
      inv.invoice_amount !== null &&
      Number.isFinite(Number(inv.invoice_amount)),
  );

  const totalInvoiceValue = billableInvoices.reduce(
    (sum, inv) => sum + Math.max(0, Number(inv.invoice_amount) || 0),
    0,
  );

  const dates = billableInvoices
    .map((inv) => String(inv.invoice_date || '').trim())
    .filter(Boolean)
    .sort();

  const openingBalance =
    retailer &&
    retailer.assigned_distributor_id === distributorId &&
    retailer.opening_balance_verified &&
    Number.isFinite(Number(retailer.opening_balance))
      ? Math.max(0, Number(retailer.opening_balance))
      : 0;

  const verifiedPayments = payments
    .filter(
      (p) =>
        p.distributor_id === distributorId &&
        p.retailer_id === retailerId &&
        p.status === 'VERIFIED',
    )
    .reduce((sum, p) => sum + Math.max(0, Number(p.amount) || 0), 0);

  const approvedAdjustments = adjustments
    .filter(
      (a) =>
        a.retailer_id === retailerId &&
        a.status === 'APPROVED' &&
        (!a.distributor_id || a.distributor_id === distributorId),
    )
    .reduce((sum, a) => {
      if (a.type === 'CREDIT_NOTE' || a.type === 'ADJUSTMENT') {
        return sum + (Number(a.amount) || 0);
      }
      return sum;
    }, 0);

  const outstandingBalance = Math.max(
    0,
    Number((openingBalance + totalInvoiceValue - verifiedPayments - approvedAdjustments).toFixed(2)),
  );

  return {
    invoiceCount: billableInvoices.length,
    totalInvoiceValue: Number(totalInvoiceValue.toFixed(2)),
    verifiedPayments: Number(verifiedPayments.toFixed(2)),
    approvedAdjustments: Number(approvedAdjustments.toFixed(2)),
    outstandingBalance,
    firstInvoiceDate: dates[0] || null,
    lastInvoiceDate: dates.length > 0 ? dates[dates.length - 1] : null,
  };
}

export interface AgentPerformanceRow {
  agent: FieldAgent;
  activeRetailerCount: number;
  verifiedCollected: number;
  pendingCollected: number;
  collectionCount: number;
  lastVisitAt: string | null;
}

export function buildAgentPerformanceSummary(params: {
  agents: FieldAgent[];
  assignments: FieldAgentRetailerAssignment[];
  collections: FieldCollection[];
}): AgentPerformanceRow[] {
  return params.agents.map((agent) => {
    const activeAssignments = params.assignments.filter(
      (a) => a.fieldAgentId === agent.agent_id && a.status === 'ACTIVE',
    );
    const agentCols = params.collections.filter((c) => c.agent_id === agent.agent_id);
    const verifiedCollected = agentCols
      .filter((c) => c.status === 'VERIFIED')
      .reduce((sum, c) => sum + (Number(c.amount) || 0), 0);
    const pendingCollected = agentCols
      .filter((c) => c.status === 'PENDING_RECONCILIATION')
      .reduce((sum, c) => sum + (Number(c.amount) || 0), 0);
    const visitDates = activeAssignments
      .map((a) => String(a.lastVisitAt || '').trim())
      .filter(Boolean)
      .sort();

    return {
      agent,
      activeRetailerCount: activeAssignments.length,
      verifiedCollected: Number(verifiedCollected.toFixed(2)),
      pendingCollected: Number(pendingCollected.toFixed(2)),
      collectionCount: agentCols.length,
      lastVisitAt: visitDates.length > 0 ? visitDates[visitDates.length - 1] : null,
    };
  });
}

export function canFieldAgentCollectForRetailer(params: {
  agent: Pick<FieldAgent, 'agent_id' | 'distributor_id' | 'status'> | null;
  assignment: Pick<
    FieldAgentRetailerAssignment,
    'distributorId' | 'fieldAgentId' | 'retailerId' | 'status'
  > | null;
  retailerId: string;
}): { ok: boolean; error?: string } {
  const { agent, assignment, retailerId } = params;
  if (!agent || agent.status !== 'active') {
    return { ok: false, error: 'Field agent account is inactive or suspended.' };
  }
  if (!assignment || assignment.status !== 'ACTIVE') {
    return { ok: false, error: 'This retailer is not currently assigned to you.' };
  }
  if (assignment.distributorId !== agent.distributor_id) {
    return { ok: false, error: 'Cross-distributor retailer access is prohibited.' };
  }
  if (assignment.fieldAgentId !== agent.agent_id) {
    return { ok: false, error: 'This retailer is assigned to a different field agent.' };
  }
  if (assignment.retailerId !== retailerId) {
    return { ok: false, error: 'Assignment retailer mismatch.' };
  }
  return { ok: true };
}
