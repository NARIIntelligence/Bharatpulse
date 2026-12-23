import type {
  DocumentStorageStatus,
  FieldAgent,
  FieldAgentRetailerAssignment,
  Invoice,
  InvoiceCollectionAssignment,
  InvoicePdfMeta,
  RetailerInvoiceDiagnostics,
  UserRole,
  WhatsAppStatus,
} from '../types/domain.ts';
import { getInvoiceBillableAmount, normalizeIsoTimestamp } from './accountsReceivable.ts';

export interface InvoicePdfAccessPolicyInput {
  actorRole: UserRole;
  actorStatus: string;
  actorEntityId?: string | null;
  invoice: Pick<
    Invoice,
    | 'invoice_id'
    | 'distributor_id'
    | 'retailer_id'
    | 'manufacturer_id'
    | 'distributor_visibility'
  >;
  fieldAgent?: Pick<FieldAgent, 'agent_id' | 'distributor_id' | 'status'> | null;
  retailerAssignments?: Array<
    Pick<FieldAgentRetailerAssignment, 'distributorId' | 'fieldAgentId' | 'retailerId' | 'status'>
  >;
  invoiceAssignments?: Array<
    Pick<InvoiceCollectionAssignment, 'distributorId' | 'fieldAgentId' | 'invoiceId' | 'retailerId' | 'status'>
  >;
  aliasRetailerIds?: string[];
}

export interface InvoicePdfAccessPolicyResult {
  allowed: boolean;
  code:
    | 'ALLOWED_ADMIN'
    | 'ALLOWED_DISTRIBUTOR'
    | 'ALLOWED_RETAILER'
    | 'ALLOWED_FIELD_AGENT_RETAILER_ASSIGNMENT'
    | 'ALLOWED_FIELD_AGENT_INVOICE_ASSIGNMENT'
    | 'ALLOWED_MANUFACTURER'
    | 'DENIED_ACCOUNT_INACTIVE'
    | 'DENIED_WRONG_DISTRIBUTOR'
    | 'DENIED_WRONG_RETAILER'
    | 'DENIED_AGENT_INACTIVE'
    | 'DENIED_AGENT_DISTRIBUTOR_MISMATCH'
    | 'DENIED_AGENT_NOT_ASSIGNED'
    | 'DENIED_MANUFACTURER_MISMATCH'
    | 'DENIED_UNSUPPORTED_ROLE';
  reason: string;
}

const ACTIVE_INVOICE_ASSIGNMENT_STATUSES = new Set([
  'ASSIGNED',
  'IN_PROGRESS',
  'PARTIALLY_COLLECTED',
  'COLLECTED',
]);

/**
 * Enforces Module 2 authorization rules for viewing/downloading an original invoice PDF.
 * Note: distributor_visibility=false hides the invoice from the distributor list only;
 * the original document remains permanently available to Admin, assigned Field Agent,
 * and mapped Retailer.
 */
export function evaluateInvoicePdfAccessPolicy(
  input: InvoicePdfAccessPolicyInput,
): InvoicePdfAccessPolicyResult {
  if (input.actorStatus !== 'active') {
    return {
      allowed: false,
      code: 'DENIED_ACCOUNT_INACTIVE',
      reason: 'Authenticated account is not active.',
    };
  }

  const { actorRole, actorEntityId, invoice } = input;
  const matchedRetailerIds = new Set<string>(
    [invoice.retailer_id || '', ...(input.aliasRetailerIds || [])].filter(Boolean),
  );

  if (actorRole === 'admin') {
    return {
      allowed: true,
      code: 'ALLOWED_ADMIN',
      reason: 'Admin has full audit and original document access.',
    };
  }

  if (actorRole === 'distributor') {
    if (!actorEntityId || invoice.distributor_id !== actorEntityId) {
      return {
        allowed: false,
        code: 'DENIED_WRONG_DISTRIBUTOR',
        reason: 'Distributor can only access original invoices belonging to their own account.',
      };
    }
    return {
      allowed: true,
      code: 'ALLOWED_DISTRIBUTOR',
      reason: 'Distributor owns this invoice.',
    };
  }

  if (actorRole === 'retailer') {
    if (!actorEntityId || !invoice.retailer_id || !matchedRetailerIds.has(actorEntityId)) {
      return {
        allowed: false,
        code: 'DENIED_WRONG_RETAILER',
        reason: 'Retailer can only access invoices mapped to their own shop.',
      };
    }
    return {
      allowed: true,
      code: 'ALLOWED_RETAILER',
      reason: 'Retailer matches the invoice buyer.',
    };
  }

  if (actorRole === 'manufacturer') {
    if (!actorEntityId || !invoice.manufacturer_id || invoice.manufacturer_id !== actorEntityId) {
      return {
        allowed: false,
        code: 'DENIED_MANUFACTURER_MISMATCH',
        reason: 'Manufacturer can only access invoices linked to their organization.',
      };
    }
    return {
      allowed: true,
      code: 'ALLOWED_MANUFACTURER',
      reason: 'Manufacturer matches the invoice.',
    };
  }

  if (actorRole === 'field_agent') {
    const agent = input.fieldAgent;
    if (!agent || agent.status !== 'active') {
      return {
        allowed: false,
        code: 'DENIED_AGENT_INACTIVE',
        reason: 'Field agent profile is missing or inactive.',
      };
    }

    if (!agent.distributor_id || agent.distributor_id !== invoice.distributor_id) {
      return {
        allowed: false,
        code: 'DENIED_AGENT_DISTRIBUTOR_MISMATCH',
        reason: 'Invoice belongs to a different distributor than this field agent.',
      };
    }

    const invoiceAssigns = input.invoiceAssignments || [];
    const hasActiveInvoiceAssign = invoiceAssigns.some(
      (a) =>
        a.distributorId === agent.distributor_id &&
        a.fieldAgentId === agent.agent_id &&
        a.invoiceId === invoice.invoice_id &&
        ACTIVE_INVOICE_ASSIGNMENT_STATUSES.has(a.status),
    );
    if (hasActiveInvoiceAssign) {
      return {
        allowed: true,
        code: 'ALLOWED_FIELD_AGENT_INVOICE_ASSIGNMENT',
        reason: 'Field agent has an active invoice collection assignment for this bill.',
      };
    }

    const retailerAssigns = input.retailerAssignments || [];
    const hasActiveRetailerAssign =
      Boolean(invoice.retailer_id) &&
      retailerAssigns.some(
        (a) =>
          a.distributorId === agent.distributor_id &&
          a.fieldAgentId === agent.agent_id &&
          a.status === 'ACTIVE' &&
          matchedRetailerIds.has(a.retailerId),
      );
    if (hasActiveRetailerAssign) {
      return {
        allowed: true,
        code: 'ALLOWED_FIELD_AGENT_RETAILER_ASSIGNMENT',
        reason: 'Field agent has an active assignment to this retailer for the same distributor.',
      };
    }

    return {
      allowed: false,
      code: 'DENIED_AGENT_NOT_ASSIGNED',
      reason: 'Field agent is not actively assigned to this retailer or invoice.',
    };
  }

  return {
    allowed: false,
    code: 'DENIED_UNSUPPORTED_ROLE',
    reason: 'Unsupported role for invoice document access.',
  };
}

export function deriveInvoicePdfAvailability(
  invoice: Partial<Invoice> & { invoice_id: string; distributor_id: string },
): InvoicePdfMeta {
  const originalPath = String(invoice.storage_path || invoice.original_file_path || '').trim();
  const statusRaw = invoice.document_storage_status;
  let storageStatus: DocumentStorageStatus = 'MISSING';
  if (statusRaw === 'VERIFIED' || statusRaw === 'PENDING' || statusRaw === 'MISSING' || statusRaw === 'CORRUPTED') {
    storageStatus = statusRaw;
  } else if (originalPath) {
    storageStatus = 'VERIFIED';
  }

  const pdfAvailable = Boolean(
    originalPath &&
      storageStatus !== 'MISSING' &&
      storageStatus !== 'CORRUPTED',
  );

  const inferredName =
    invoice.original_file_name ||
    (originalPath ? originalPath.split('/').pop() : '') ||
    `${invoice.invoice_number || invoice.invoice_id}.pdf`;

  return {
    invoice_id: invoice.invoice_id,
    distributor_id: invoice.distributor_id,
    retailer_id: invoice.retailer_id ?? null,
    original_file_path: originalPath,
    original_file_name: inferredName,
    content_type: invoice.content_type || invoice.original_file_mime || 'application/pdf',
    file_size: typeof invoice.file_size === 'number' && Number.isFinite(invoice.file_size) ? invoice.file_size : 0,
    sha256_hash: String(invoice.file_hash || ''),
    uploaded_at: normalizeIsoTimestamp(invoice.uploaded_at || invoice.created_at),
    storage_status: storageStatus,
    pdf_available: pdfAvailable,
    distributor_hidden: invoice.distributor_visibility === false,
  };
}

/**
 * Module 3 diagnostic engine: explains WHY a retailer has zero open unpaid invoices
 * instead of silently falling back to "No unpaid invoices found. Use General / On-Account."
 */
export function diagnoseRetailerInvoicesForAgent(params: {
  distributorId: string;
  retailerId: string;
  aliasRetailerIds?: string[];
  allDistributorInvoices: Invoice[];
  openInvoicesCount: number;
  paidInvoicesCount: number;
  queryError?: string | null;
}): RetailerInvoiceDiagnostics {
  const {
    distributorId,
    retailerId,
    aliasRetailerIds = [],
    allDistributorInvoices,
    openInvoicesCount,
    paidInvoicesCount,
    queryError,
  } = params;

  if (queryError) {
    return {
      code: 'INVOICE_QUERY_ERROR',
      total_distributor_invoices_for_retailer: 0,
      billable_invoices_count: 0,
      open_invoices_count: openInvoicesCount,
      paid_invoices_count: paidInvoicesCount,
      pending_extraction_count: 0,
      duplicate_or_test_count: 0,
      query_error: queryError,
      diagnostic_message: `Could not load invoices for this retailer right now (${queryError}). Please refresh or contact your distributor.`,
    };
  }

  const matchedIds = new Set<string>([retailerId, ...aliasRetailerIds.filter(Boolean)]);
  const retailerInvoices = allDistributorInvoices.filter(
    (inv) => inv.distributor_id === distributorId && Boolean(inv.retailer_id && matchedIds.has(inv.retailer_id)),
  );

  let duplicateOrTestCount = 0;
  let pendingExtractionCount = 0;
  let billableCount = 0;

  for (const inv of retailerInvoices) {
    if (inv.is_duplicate || inv.document_type === 'TEST_DOCUMENT') {
      duplicateOrTestCount += 1;
      continue;
    }
    const amt = getInvoiceBillableAmount(inv);
    if (amt <= 0) {
      pendingExtractionCount += 1;
      continue;
    }
    billableCount += 1;
  }

  if (openInvoicesCount > 0) {
    return {
      code: 'OPEN_INVOICES_AVAILABLE',
      total_distributor_invoices_for_retailer: retailerInvoices.length,
      billable_invoices_count: billableCount,
      open_invoices_count: openInvoicesCount,
      paid_invoices_count: paidInvoicesCount,
      pending_extraction_count: pendingExtractionCount,
      duplicate_or_test_count: duplicateOrTestCount,
      query_error: null,
      diagnostic_message: `${openInvoicesCount} unpaid invoice${openInvoicesCount === 1 ? '' : 's'} ready for bill-wise collection.`,
    };
  }

  if (billableCount > 0 && paidInvoicesCount >= billableCount) {
    return {
      code: 'ALL_INVOICES_PAID',
      total_distributor_invoices_for_retailer: retailerInvoices.length,
      billable_invoices_count: billableCount,
      open_invoices_count: 0,
      paid_invoices_count: paidInvoicesCount,
      pending_extraction_count: pendingExtractionCount,
      duplicate_or_test_count: duplicateOrTestCount,
      query_error: null,
      diagnostic_message: `All ${paidInvoicesCount} invoice${paidInvoicesCount === 1 ? '' : 's'} for this retailer are fully paid. Record an Advance / On-Account payment only if collecting ahead of future bills.`,
    };
  }

  if (pendingExtractionCount > 0) {
    return {
      code: 'INVOICES_PENDING_EXTRACTION',
      total_distributor_invoices_for_retailer: retailerInvoices.length,
      billable_invoices_count: billableCount,
      open_invoices_count: 0,
      paid_invoices_count: paidInvoicesCount,
      pending_extraction_count: pendingExtractionCount,
      duplicate_or_test_count: duplicateOrTestCount,
      query_error: null,
      diagnostic_message: `${pendingExtractionCount} uploaded invoice${pendingExtractionCount === 1 ? ' is' : 's are'} still pending amount extraction or distributor review.`,
    };
  }

  if (duplicateOrTestCount > 0 && billableCount === 0) {
    return {
      code: 'ONLY_DUPLICATE_OR_TEST_INVOICES',
      total_distributor_invoices_for_retailer: retailerInvoices.length,
      billable_invoices_count: 0,
      open_invoices_count: 0,
      paid_invoices_count: 0,
      pending_extraction_count: 0,
      duplicate_or_test_count: duplicateOrTestCount,
      query_error: null,
      diagnostic_message: `Only sample/test or duplicate invoices (${duplicateOrTestCount}) exist for this retailer; none are billable.`,
    };
  }

  return {
    code: 'NO_INVOICES_FOR_DISTRIBUTOR',
    total_distributor_invoices_for_retailer: 0,
    billable_invoices_count: 0,
    open_invoices_count: 0,
    paid_invoices_count: 0,
    pending_extraction_count: 0,
    duplicate_or_test_count: 0,
    query_error: null,
    diagnostic_message: 'No invoices have been uploaded for this retailer under your distributor yet. You may record an Advance / On-Account collection if authorized.',
  };
}

/**
 * Duplicate WhatsApp retry protection (Module 5 / Module 9 Test 16):
 * Prevents resending an invoice notification that is already SENT/DELIVERED/READ
 * unless explicitly forced by an Admin override.
 */
export function shouldBlockDuplicateWhatsAppDispatch(params: {
  currentStatus?: WhatsAppStatus | null;
  blockDuplicateSetting?: boolean;
  isRetry?: boolean;
  forceResend?: boolean;
}): { blocked: boolean; reason: string } {
  const status = params.currentStatus || 'NOT_SENT';
  const blockEnabled = params.blockDuplicateSetting !== false;

  if (!blockEnabled || params.forceResend) {
    return { blocked: false, reason: 'Dispatch permitted.' };
  }

  if (status === 'SENT' || status === 'DELIVERED' || status === 'READ') {
    return {
      blocked: true,
      reason: `WhatsApp invoice notification already ${status.toLowerCase()}; duplicate resend blocked.`,
    };
  }

  return { blocked: false, reason: 'Dispatch permitted.' };
}
