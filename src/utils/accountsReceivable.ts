import type {
  AllocationPolicy,
  CreditAdjustment,
  DistributorRetailerMapping,
  FieldAgent,
  FieldCollection,
  Invoice,
  InvoiceARStatus,
  PaymentAllocation,
  PaymentAllocationStatus,
  PaymentRecord,
  Retailer,
  RetailerPaymentStatus,
} from '../types/domain.ts';

export const NON_INVOICE_PLACEHOLDER_IDS = new Set([
  'UNALLOCATED',
  'MULTI_INVOICE',
  'GENERAL_LEDGER',
  'FIELD_COLLECTION',
  'ADVANCE',
]);

export function roundCurrency(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 0;
  const rounded = Math.round((num + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function normalizeIsoDate(raw: unknown): string | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    // ISO date or datetime: YYYY-MM-DD...
    const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
    if (isoMatch) {
      return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
    }
    // Indian DD/MM/YYYY or DD-MM-YYYY
    const dmyMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(trimmed);
    if (dmyMatch) {
      const dd = dmyMatch[1].padStart(2, '0');
      const mm = dmyMatch[2].padStart(2, '0');
      const yyyy = dmyMatch[3];
      return `${yyyy}-${mm}-${dd}`;
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString().slice(0, 10);
    }
    return null;
  }
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  if (typeof raw === 'object') {
    const obj = raw as { seconds?: number; _seconds?: number; toDate?: () => Date };
    if (typeof obj.toDate === 'function') {
      const d = obj.toDate();
      if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
    }
    const secs = typeof obj.seconds === 'number' ? obj.seconds : obj._seconds;
    if (typeof secs === 'number' && Number.isFinite(secs)) {
      return new Date(secs * 1000).toISOString().slice(0, 10);
    }
  }
  return null;
}

export function normalizeIsoTimestamp(raw: unknown): string | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const d = new Date(trimmed);
    return Number.isNaN(d.getTime()) ? normalizeIsoDate(trimmed) : d.toISOString();
  }
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString();
  }
  if (typeof raw === 'object') {
    const obj = raw as { seconds?: number; _seconds?: number; toDate?: () => Date };
    if (typeof obj.toDate === 'function') {
      const d = obj.toDate();
      if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    const secs = typeof obj.seconds === 'number' ? obj.seconds : obj._seconds;
    if (typeof secs === 'number' && Number.isFinite(secs)) {
      return new Date(secs * 1000).toISOString();
    }
  }
  return null;
}

function addDaysToIsoDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function parsePaymentTermsDays(terms: unknown): number | null {
  if (!terms || typeof terms !== 'string') return null;
  const cleaned = terms.trim().toLowerCase();
  if (!cleaned) return null;
  if (cleaned.includes('immediate') || cleaned.includes('due on receipt') || cleaned.includes('cash on delivery')) {
    return 0;
  }
  const match = /(?:net|credit|within|due\s*in)?\s*(\d{1,3})\s*(?:days?|d\b)?/i.exec(cleaned);
  if (!match) return null;
  const days = Number(match[1]);
  if (!Number.isFinite(days) || days < 0 || days > 365) return null;
  return days;
}

function parseFlexibleCurrencyAmount(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : NaN;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[₹,\s]/g, '').replace(/^(?:rs\.?|inr)/i, '').trim();
    if (!cleaned) return NaN;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  const coerced = Number(raw);
  return Number.isFinite(coerced) ? coerced : NaN;
}

export function getInvoiceBillableAmount(inv: Invoice): number {
  const primary = parseFlexibleCurrencyAmount(inv.invoice_amount);
  if (Number.isFinite(primary) && primary > 0) return roundCurrency(primary);
  const extracted = inv.extracted_data?.total_invoice_amount;
  const fallback = parseFlexibleCurrencyAmount(extracted);
  if (Number.isFinite(fallback) && fallback > 0) return roundCurrency(fallback);
  const extraGrand = (inv.extracted_data as unknown as Record<string, unknown> | undefined)?.grand_total;
  const grandFallback = parseFlexibleCurrencyAmount(extraGrand);
  if (Number.isFinite(grandFallback) && grandFallback > 0) return roundCurrency(grandFallback);
  return 0;
}

export function isInvoiceBillable(inv: Invoice): boolean {
  if (!inv || inv.is_duplicate) return false;
  if (inv.document_type === 'TEST_DOCUMENT') return false;
  return getInvoiceBillableAmount(inv) > 0;
}

export function resolveInvoiceDate(inv: Invoice): string | null {
  return (
    normalizeIsoDate(inv.invoice_date) ||
    normalizeIsoDate(inv.extracted_data?.invoice_date) ||
    normalizeIsoDate(inv.created_at)
  );
}

export function resolveInvoiceDueDate(inv: Invoice): string | null {
  const explicit =
    normalizeIsoDate(inv.due_date) ||
    normalizeIsoDate(inv.extracted_data?.due_date);
  if (explicit) return explicit;

  const invDate = resolveInvoiceDate(inv);
  const termDays = parsePaymentTermsDays(inv.payment_terms || inv.extracted_data?.payment_terms);
  if (invDate && termDays !== null) {
    return addDaysToIsoDate(invDate, termDays);
  }
  return null;
}

export interface InvoicePaymentHistoryEntry {
  allocation_id: string;
  payment_id: string;
  allocated_amount: number;
  payment_amount: number;
  payment_date: string | null;
  payment_mode: string;
  reference_number: string;
  source: 'ALLOCATION_RECORD' | 'LEGACY_DIRECT_PAYMENT';
  collection_id?: string | null;
  agent_id?: string | null;
  agent_name?: string | null;
  receipt_number?: string | null;
  notes?: string | null;
}

export interface InvoiceStatementRow {
  invoice_id: string;
  invoice_number: string;
  invoice_date: string | null;
  due_date: string | null;
  original_amount: number;
  credit_adjustments_amount: number;
  net_bill_amount: number;
  paid_amount: number;
  remaining_balance: number;
  ar_status: InvoiceARStatus;
  is_overdue: boolean;
  days_overdue: number;
  payment_history: InvoicePaymentHistoryEntry[];
  raw_payment_status: string;
  created_at: string | null;
  original_file_name?: string | null;
  content_type?: string | null;
  file_size?: number | null;
  file_hash?: string | null;
  storage_status?: string | null;
  pdf_available?: boolean;
  uploaded_at?: string | null;
  distributor_hidden?: boolean;
  whatsapp_status?: string | null;
  whatsapp_document_status?: string | null;
  processing_status?: string | null;
}

export interface PaymentAllocationBreakdownItem {
  payment_id: string;
  payment_date: string | null;
  amount: number;
  method: string;
  reference_number: string;
  status: string;
  allocated_amount: number;
  unallocated_amount: number;
  allocation_status: PaymentAllocationStatus;
  allocation_policy?: AllocationPolicy | null;
  is_advance: boolean;
  collection_id?: string | null;
  agent_id?: string | null;
  agent_name?: string | null;
  receipt_number?: string | null;
  notes?: string | null;
  allocations: Array<{
    allocation_id: string;
    invoice_id: string;
    invoice_number?: string;
    allocated_amount: number;
    source: 'ALLOCATION_RECORD' | 'LEGACY_DIRECT_PAYMENT';
  }>;
}

export interface OpenInvoiceSnapshot {
  invoice_id: string;
  invoice_number: string;
  invoice_date: string | null;
  due_date: string | null;
  original_amount: number;
  paid_amount: number;
  remaining_balance: number;
  ar_status: InvoiceARStatus;
  is_overdue: boolean;
  original_file_name?: string | null;
  content_type?: string | null;
  file_size?: number | null;
  file_hash?: string | null;
  storage_status?: string | null;
  pdf_available?: boolean;
  distributor_hidden?: boolean;
}

export interface RetailerARSummary {
  retailer_id: string;
  retailer_code: string | null;
  shop_name: string;
  gstin: string | null;
  mobile: string | null;
  address: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  pincode: string | null;
  total_invoices: number;
  paid_invoices_count: number;
  partially_paid_invoices_count: number;
  unpaid_invoices_count: number;
  overdue_invoices_count: number;
  total_billed: number;
  total_adjustments: number;
  total_paid: number;
  total_allocated_paid: number;
  unallocated_credit: number;
  advance_credit_balance: number;
  total_outstanding: number;
  overdue_amount: number;
  pending_collections_count: number;
  pending_collections_amount: number;
  last_payment_date: string | null;
  last_invoice_date: string | null;
  assigned_agent_id: string | null;
  assigned_agent_name: string | null;
  payment_status: RetailerPaymentStatus;
  open_invoices: OpenInvoiceSnapshot[];
}

export interface RetailerCompleteStatement {
  summary: RetailerARSummary;
  invoices: InvoiceStatementRow[];
  payments: PaymentAllocationBreakdownItem[];
  adjustments: CreditAdjustment[];
  pending_collections: FieldCollection[];
}

export interface DistributorAROverviewKPIs {
  total_billed: number;
  total_received: number;
  total_outstanding: number;
  total_overdue: number;
  received_today: number;
  received_this_month: number;
  unallocated_credit_total: number;
  pending_collections_count: number;
  pending_collections_amount: number;
  retailers_count: number;
  retailers_with_outstanding: number;
  retailers_overdue: number;
}

function diffDaysIso(earlierIso: string, laterIso: string): number {
  const [y1, m1, d1] = earlierIso.split('-').map(Number);
  const [y2, m2, d2] = laterIso.split('-').map(Number);
  const t1 = Date.UTC(y1, (m1 || 1) - 1, d1 || 1);
  const t2 = Date.UTC(y2, (m2 || 1) - 1, d2 || 1);
  return Math.max(0, Math.floor((t2 - t1) / 86_400_000));
}

function resolvePaymentEffectiveDate(p: PaymentRecord): string | null {
  return (
    normalizeIsoDate(p.payment_date) ||
    normalizeIsoDate(p.verified_at) ||
    normalizeIsoDate(p.created_at)
  );
}

export function buildRetailerCompleteStatement(params: {
  distributorId: string;
  retailerId: string;
  aliasRetailerIds?: string[];
  retailer?: Partial<Retailer> | null;
  mapping?: Partial<DistributorRetailerMapping> | null;
  assignedAgent?: Pick<FieldAgent, 'agent_id' | 'name'> | null;
  invoices: Invoice[];
  payments: PaymentRecord[];
  allocations: PaymentAllocation[];
  adjustments: CreditAdjustment[];
  fieldCollections?: FieldCollection[];
  asOfDate?: string;
}): RetailerCompleteStatement {
  const {
    distributorId,
    retailerId,
    aliasRetailerIds = [],
    retailer,
    mapping,
    assignedAgent,
    invoices,
    payments,
    allocations,
    adjustments,
    fieldCollections = [],
  } = params;
  const asOfDate = normalizeIsoDate(params.asOfDate) || new Date().toISOString().slice(0, 10);
  const matchedRetailerIds = new Set<string>([retailerId, ...aliasRetailerIds.filter(Boolean)]);

  // 1. Scope & filter billable invoices strictly to (distributorId, matchedRetailerIds)
  const scopedInvoices = invoices
    .filter(
      (inv) =>
        inv.distributor_id === distributorId &&
        Boolean(inv.retailer_id && matchedRetailerIds.has(inv.retailer_id)) &&
        isInvoiceBillable(inv),
    )
    .sort((a, b) => {
      const da = resolveInvoiceDate(a) || '';
      const db = resolveInvoiceDate(b) || '';
      if (da !== db) return db.localeCompare(da);
      return (b.invoice_id || '').localeCompare(a.invoice_id || '');
    });

  const invoiceMap = new Map<string, Invoice>();
  for (const inv of scopedInvoices) {
    invoiceMap.set(inv.invoice_id, inv);
  }

  // 2. Scope approved adjustments
  const scopedAdjustments = adjustments.filter(
    (adj) =>
      matchedRetailerIds.has(adj.retailer_id) &&
      adj.status === 'APPROVED' &&
      (!adj.distributor_id || adj.distributor_id === distributorId),
  );

  const invoiceAdjustmentMap = new Map<string, number>();
  let retailerLevelCreditAdjustments = 0;
  let retailerOpeningBalance = 0;

  for (const adj of scopedAdjustments) {
    const amt = roundCurrency(adj.amount);
    if (amt <= 0) continue;
    if (adj.type === 'OPENING_BALANCE') {
      retailerOpeningBalance = roundCurrency(retailerOpeningBalance + amt);
    } else if (adj.invoice_id && invoiceMap.has(adj.invoice_id)) {
      invoiceAdjustmentMap.set(
        adj.invoice_id,
        roundCurrency((invoiceAdjustmentMap.get(adj.invoice_id) || 0) + amt),
      );
    } else {
      retailerLevelCreditAdjustments = roundCurrency(retailerLevelCreditAdjustments + amt);
    }
  }

  // 3. Scope verified payments & active allocations strictly to (distributorId, matchedRetailerIds)
  const verifiedPayments = payments
    .filter(
      (p) =>
        p.distributor_id === distributorId &&
        matchedRetailerIds.has(p.retailer_id) &&
        p.status === 'VERIFIED' &&
        roundCurrency(p.amount) > 0,
    )
    .sort((a, b) => {
      const da = resolvePaymentEffectiveDate(a) || '';
      const db = resolvePaymentEffectiveDate(b) || '';
      if (da !== db) return db.localeCompare(da);
      return (b.payment_id || '').localeCompare(a.payment_id || '');
    });

  const activeAllocationsByPayment = new Map<string, PaymentAllocation[]>();
  for (const alloc of allocations) {
    if (
      alloc.status !== 'ACTIVE' ||
      alloc.distributor_id !== distributorId ||
      !matchedRetailerIds.has(alloc.retailer_id) ||
      roundCurrency(alloc.allocated_amount) <= 0
    ) {
      continue;
    }
    const list = activeAllocationsByPayment.get(alloc.payment_id) || [];
    list.push(alloc);
    activeAllocationsByPayment.set(alloc.payment_id, list);
  }

  const invoicePaidMap = new Map<string, number>();
  const invoiceHistoryMap = new Map<string, InvoicePaymentHistoryEntry[]>();
  const paymentBreakdowns: PaymentAllocationBreakdownItem[] = [];

  let totalPaid = 0;
  let totalAllocatedPaid = 0;
  let unallocatedFromPayments = 0;

  for (const p of verifiedPayments) {
    const payAmt = roundCurrency(p.amount);
    totalPaid = roundCurrency(totalPaid + payAmt);
    const payDate = resolvePaymentEffectiveDate(p);

    const explicitAllocs = activeAllocationsByPayment.get(p.payment_id) || [];
    const breakdownAllocs: PaymentAllocationBreakdownItem['allocations'] = [];
    let allocatedForPayment = 0;

    if (explicitAllocs.length > 0) {
      // Case A: Explicit PaymentAllocation records exist — use them exclusively (zero double-counting)
      for (const alloc of explicitAllocs) {
        const allocAmt = roundCurrency(alloc.allocated_amount);
        if (allocAmt <= 0) continue;
        allocatedForPayment = roundCurrency(allocatedForPayment + allocAmt);
        const inv = invoiceMap.get(alloc.invoice_id);
        breakdownAllocs.push({
          allocation_id: alloc.allocation_id,
          invoice_id: alloc.invoice_id,
          invoice_number: alloc.invoice_number || inv?.invoice_number || alloc.invoice_id,
          allocated_amount: allocAmt,
          source: 'ALLOCATION_RECORD',
        });
        if (inv) {
          invoicePaidMap.set(
            inv.invoice_id,
            roundCurrency((invoicePaidMap.get(inv.invoice_id) || 0) + allocAmt),
          );
          const hist = invoiceHistoryMap.get(inv.invoice_id) || [];
          hist.push({
            allocation_id: alloc.allocation_id,
            payment_id: p.payment_id,
            allocated_amount: allocAmt,
            payment_amount: payAmt,
            payment_date: payDate,
            payment_mode: p.method,
            reference_number: p.reference_number,
            source: 'ALLOCATION_RECORD',
            collection_id: p.collection_id ?? null,
            agent_id: p.agent_id ?? null,
            agent_name: p.agent_name ?? null,
            receipt_number: p.receipt_number ?? null,
            notes: p.notes ?? null,
          });
          invoiceHistoryMap.set(inv.invoice_id, hist);
        }
      }
    } else if (
      p.invoice_id &&
      !NON_INVOICE_PLACEHOLDER_IDS.has(p.invoice_id) &&
      invoiceMap.has(p.invoice_id)
    ) {
      // Case B: Legacy verified payment linked directly via payment.invoice_id
      const inv = invoiceMap.get(p.invoice_id)!;
      const originalAmt = getInvoiceBillableAmount(inv);
      const adjAmt = invoiceAdjustmentMap.get(inv.invoice_id) || 0;
      const netBill = Math.max(0, roundCurrency(originalAmt - adjAmt));
      const alreadyPaid = invoicePaidMap.get(inv.invoice_id) || 0;
      const invRemaining = Math.max(0, roundCurrency(netBill - alreadyPaid));
      const applied = roundCurrency(Math.min(payAmt, invRemaining > 0 ? invRemaining : payAmt));

      if (applied > 0) {
        allocatedForPayment = applied;
        const syntheticId = `legacy_${p.payment_id}_${inv.invoice_id}`;
        breakdownAllocs.push({
          allocation_id: syntheticId,
          invoice_id: inv.invoice_id,
          invoice_number: inv.invoice_number || inv.invoice_id,
          allocated_amount: applied,
          source: 'LEGACY_DIRECT_PAYMENT',
        });
        invoicePaidMap.set(inv.invoice_id, roundCurrency(alreadyPaid + applied));
        const hist = invoiceHistoryMap.get(inv.invoice_id) || [];
        hist.push({
          allocation_id: syntheticId,
          payment_id: p.payment_id,
          allocated_amount: applied,
          payment_amount: payAmt,
          payment_date: payDate,
          payment_mode: p.method,
          reference_number: p.reference_number,
          source: 'LEGACY_DIRECT_PAYMENT',
          collection_id: p.collection_id ?? null,
          agent_id: p.agent_id ?? null,
          agent_name: p.agent_name ?? null,
          receipt_number: p.receipt_number ?? null,
          notes: p.notes ?? null,
        });
        invoiceHistoryMap.set(inv.invoice_id, hist);
      }
    }

    const clampedAllocated = roundCurrency(Math.min(payAmt, allocatedForPayment));
    const unallocatedForPayment = Math.max(0, roundCurrency(payAmt - clampedAllocated));
    totalAllocatedPaid = roundCurrency(totalAllocatedPaid + clampedAllocated);
    unallocatedFromPayments = roundCurrency(unallocatedFromPayments + unallocatedForPayment);

    const derivedAllocStatus: PaymentAllocationStatus =
      unallocatedForPayment <= 0.01
        ? 'ALLOCATED'
        : clampedAllocated > 0.01
          ? 'PARTIALLY_ALLOCATED'
          : 'UNALLOCATED';

    paymentBreakdowns.push({
      payment_id: p.payment_id,
      payment_date: payDate,
      amount: payAmt,
      method: p.method,
      reference_number: p.reference_number,
      status: p.status,
      allocated_amount: clampedAllocated,
      unallocated_amount: unallocatedForPayment,
      allocation_status: derivedAllocStatus,
      allocation_policy: p.allocation_policy ?? null,
      is_advance: Boolean(p.is_advance || unallocatedForPayment > 0.01),
      collection_id: p.collection_id ?? null,
      agent_id: p.agent_id ?? null,
      agent_name: p.agent_name ?? null,
      receipt_number: p.receipt_number ?? null,
      notes: p.notes ?? null,
      allocations: breakdownAllocs,
    });
  }

  // 4. Build invoice-wise statement rows
  let totalBilled = 0;
  let totalInvoiceAdjustments = 0;
  let invoiceLevelOutstanding = 0;
  let rawOverdueAmount = 0;
  let paidInvoicesCount = 0;
  let partiallyPaidInvoicesCount = 0;
  let unpaidInvoicesCount = 0;
  let overdueInvoicesCount = 0;

  const invoiceRows: InvoiceStatementRow[] = [];
  const openInvoices: OpenInvoiceSnapshot[] = [];

  for (const inv of scopedInvoices) {
    const originalAmt = getInvoiceBillableAmount(inv);
    const adjAmt = roundCurrency(invoiceAdjustmentMap.get(inv.invoice_id) || 0);
    const netBill = Math.max(0, roundCurrency(originalAmt - adjAmt));
    const paidAmt = roundCurrency(invoicePaidMap.get(inv.invoice_id) || 0);
    const rawRem = roundCurrency(netBill - paidAmt);
    const remaining = rawRem <= 0.01 ? 0 : rawRem;

    const invDate = resolveInvoiceDate(inv);
    const dueDate = resolveInvoiceDueDate(inv);
    const isOverdue = remaining > 0.01 && Boolean(dueDate && dueDate < asOfDate);
    const daysOverdue = isOverdue && dueDate ? diffDaysIso(dueDate, asOfDate) : 0;

    let arStatus: InvoiceARStatus;
    if (remaining <= 0.01) {
      arStatus = 'PAID';
      paidInvoicesCount += 1;
    } else if (isOverdue) {
      arStatus = 'OVERDUE';
      overdueInvoicesCount += 1;
      rawOverdueAmount = roundCurrency(rawOverdueAmount + remaining);
    } else if (paidAmt > 0.01) {
      arStatus = 'PARTIALLY_PAID';
      partiallyPaidInvoicesCount += 1;
    } else {
      arStatus = 'UNPAID';
      unpaidInvoicesCount += 1;
    }

    totalBilled = roundCurrency(totalBilled + originalAmt);
    totalInvoiceAdjustments = roundCurrency(totalInvoiceAdjustments + adjAmt);
    invoiceLevelOutstanding = roundCurrency(invoiceLevelOutstanding + remaining);

    const history = (invoiceHistoryMap.get(inv.invoice_id) || []).sort((a, b) =>
      (b.payment_date || '').localeCompare(a.payment_date || ''),
    );

    const storagePath = String(inv.storage_path || inv.original_file_path || '').trim();
    const storageStatus = inv.document_storage_status || (storagePath ? 'VERIFIED' : 'MISSING');
    const pdfAvailable = Boolean(storagePath && storageStatus !== 'MISSING' && storageStatus !== 'CORRUPTED');
    const fileName =
      inv.original_file_name ||
      (storagePath ? storagePath.split('/').pop() : null) ||
      `${inv.invoice_number || inv.invoice_id}.pdf`;

    const row: InvoiceStatementRow = {
      invoice_id: inv.invoice_id,
      invoice_number: inv.invoice_number || inv.extracted_data?.invoice_number || inv.invoice_id,
      invoice_date: invDate,
      due_date: dueDate,
      original_amount: originalAmt,
      credit_adjustments_amount: adjAmt,
      net_bill_amount: netBill,
      paid_amount: paidAmt,
      remaining_balance: remaining,
      ar_status: arStatus,
      is_overdue: isOverdue,
      days_overdue: daysOverdue,
      payment_history: history,
      raw_payment_status: inv.payment_status,
      created_at: normalizeIsoTimestamp(inv.created_at),
      original_file_name: fileName,
      content_type: inv.content_type || inv.original_file_mime || 'application/pdf',
      file_size: typeof inv.file_size === 'number' ? inv.file_size : null,
      file_hash: inv.file_hash || null,
      storage_status: storageStatus,
      pdf_available: pdfAvailable,
      uploaded_at: normalizeIsoTimestamp(inv.uploaded_at || inv.created_at),
      distributor_hidden: inv.distributor_visibility === false,
      whatsapp_status: inv.whatsapp_status || null,
      whatsapp_document_status: inv.whatsapp_document_status || null,
      processing_status: inv.processing_status || null,
    };
    invoiceRows.push(row);

    if (remaining > 0.01) {
      openInvoices.push({
        invoice_id: row.invoice_id,
        invoice_number: row.invoice_number,
        invoice_date: row.invoice_date,
        due_date: row.due_date,
        original_amount: row.original_amount,
        paid_amount: row.paid_amount,
        remaining_balance: row.remaining_balance,
        ar_status: row.ar_status,
        is_overdue: row.is_overdue,
        original_file_name: row.original_file_name,
        content_type: row.content_type,
        file_size: row.file_size,
        file_hash: row.file_hash,
        storage_status: row.storage_status,
        pdf_available: row.pdf_available,
        distributor_hidden: row.distributor_hidden,
      });
    }
  }

  // Sort open invoices oldest-first for FIFO clarity in UI & collection selection
  openInvoices.sort((a, b) => {
    const da = a.invoice_date || '9999-12-31';
    const db = b.invoice_date || '9999-12-31';
    if (da !== db) return da.localeCompare(db);
    return a.invoice_id.localeCompare(b.invoice_id);
  });

  // 5. Pending field collections (NEVER reduce official outstanding until verified)
  const pendingCollections = fieldCollections
    .filter(
      (c) =>
        c.distributor_id === distributorId &&
        matchedRetailerIds.has(c.retailer_id) &&
        c.status === 'PENDING_RECONCILIATION',
    )
    .sort((a, b) => (b.collection_date || '').localeCompare(a.collection_date || ''));

  const pendingCollectionsAmount = roundCurrency(
    pendingCollections.reduce((acc, c) => acc + roundCurrency(c.amount), 0),
  );

  // 6. Retailer-level totals & payment status
  const totalAdjustments = roundCurrency(totalInvoiceAdjustments + retailerLevelCreditAdjustments);
  const totalUnallocatedCredit = roundCurrency(
    unallocatedFromPayments + retailerLevelCreditAdjustments,
  );
  const grossRemaining = roundCurrency(invoiceLevelOutstanding + retailerOpeningBalance);
  const totalOutstanding = Math.max(0, roundCurrency(grossRemaining - totalUnallocatedCredit));
  const advanceCreditBalance = Math.max(0, roundCurrency(totalUnallocatedCredit - grossRemaining));
  const overdueAmount = roundCurrency(Math.min(rawOverdueAmount, totalOutstanding));

  let paymentStatus: RetailerPaymentStatus;
  if (scopedInvoices.length === 0 && grossRemaining <= 0.01) {
    paymentStatus = 'No Outstanding';
  } else if (totalOutstanding <= 0.01) {
    paymentStatus = 'Fully Paid';
  } else if (overdueAmount > 0.01) {
    paymentStatus = 'Overdue';
  } else if (totalPaid > 0.01) {
    paymentStatus = 'Partially Paid';
  } else {
    paymentStatus = 'Unpaid';
  }

  const lastInvoiceDate =
    invoiceRows.map((r) => r.invoice_date).filter(Boolean).sort().reverse()[0] ||
    normalizeIsoDate(mapping?.last_invoice_date) ||
    null;

  const lastPaymentDate =
    paymentBreakdowns.map((p) => p.payment_date).filter(Boolean).sort().reverse()[0] || null;

  const summary: RetailerARSummary = {
    retailer_id: retailerId,
    retailer_code: retailer?.retailer_id ?? retailerId,
    shop_name: retailer?.shop_name || mapping?.retailer_name || retailerId,
    gstin: retailer?.gstin ?? mapping?.retailer_gstin ?? null,
    mobile: retailer?.mobile ?? null,
    address: retailer?.address ?? null,
    city: retailer?.city ?? null,
    district: retailer?.district ?? null,
    state: retailer?.state ?? null,
    pincode: retailer?.pincode ?? null,
    total_invoices: scopedInvoices.length,
    paid_invoices_count: paidInvoicesCount,
    partially_paid_invoices_count: partiallyPaidInvoicesCount,
    unpaid_invoices_count: unpaidInvoicesCount,
    overdue_invoices_count: overdueInvoicesCount,
    total_billed: totalBilled,
    total_adjustments: totalAdjustments,
    total_paid: totalPaid,
    total_allocated_paid: totalAllocatedPaid,
    unallocated_credit: unallocatedFromPayments,
    advance_credit_balance: advanceCreditBalance,
    total_outstanding: totalOutstanding,
    overdue_amount: overdueAmount,
    pending_collections_count: pendingCollections.length,
    pending_collections_amount: pendingCollectionsAmount,
    last_payment_date: lastPaymentDate,
    last_invoice_date: lastInvoiceDate,
    assigned_agent_id: assignedAgent?.agent_id ?? null,
    assigned_agent_name: assignedAgent?.name ?? null,
    payment_status: paymentStatus,
    open_invoices: openInvoices,
  };

  return {
    summary,
    invoices: invoiceRows,
    payments: paymentBreakdowns,
    adjustments: scopedAdjustments,
    pending_collections: pendingCollections,
  };
}

export function computeDistributorARKpis(params: {
  distributorId: string;
  retailerSummaries: RetailerARSummary[];
  payments: PaymentRecord[];
  fieldCollections?: FieldCollection[];
  asOfDate?: string;
}): DistributorAROverviewKPIs {
  const { distributorId, retailerSummaries, payments, fieldCollections = [] } = params;
  const asOfDate = normalizeIsoDate(params.asOfDate) || new Date().toISOString().slice(0, 10);
  const currentMonthPrefix = asOfDate.slice(0, 7); // YYYY-MM

  let totalBilled = 0;
  let totalOutstanding = 0;
  let totalOverdue = 0;
  let unallocatedCreditTotal = 0;
  let retailersWithOutstanding = 0;
  let retailersOverdue = 0;

  for (const r of retailerSummaries) {
    totalBilled = roundCurrency(totalBilled + r.total_billed);
    totalOutstanding = roundCurrency(totalOutstanding + r.total_outstanding);
    totalOverdue = roundCurrency(totalOverdue + r.overdue_amount);
    unallocatedCreditTotal = roundCurrency(unallocatedCreditTotal + r.unallocated_credit);
    if (r.total_outstanding > 0.01) retailersWithOutstanding += 1;
    if (r.overdue_amount > 0.01) retailersOverdue += 1;
  }

  let totalReceived = 0;
  let receivedToday = 0;
  let receivedThisMonth = 0;

  for (const p of payments) {
    if (p.distributor_id !== distributorId || p.status !== 'VERIFIED') continue;
    const amt = roundCurrency(p.amount);
    if (amt <= 0) continue;
    totalReceived = roundCurrency(totalReceived + amt);
    const pDate = resolvePaymentEffectiveDate(p);
    if (pDate === asOfDate) {
      receivedToday = roundCurrency(receivedToday + amt);
    }
    if (pDate && pDate.startsWith(currentMonthPrefix)) {
      receivedThisMonth = roundCurrency(receivedThisMonth + amt);
    }
  }

  const pendingCols = fieldCollections.filter(
    (c) => c.distributor_id === distributorId && c.status === 'PENDING_RECONCILIATION',
  );
  const pendingCollectionsAmount = roundCurrency(
    pendingCols.reduce((acc, c) => acc + roundCurrency(c.amount), 0),
  );

  return {
    total_billed: totalBilled,
    total_received: totalReceived,
    total_outstanding: totalOutstanding,
    total_overdue: totalOverdue,
    received_today: receivedToday,
    received_this_month: receivedThisMonth,
    unallocated_credit_total: unallocatedCreditTotal,
    pending_collections_count: pendingCols.length,
    pending_collections_amount: pendingCollectionsAmount,
    retailers_count: retailerSummaries.length,
    retailers_with_outstanding: retailersWithOutstanding,
    retailers_overdue: retailersOverdue,
  };
}

export interface PlannedAllocationLine {
  invoice_id: string;
  invoice_number: string;
  allocated_amount: number;
  previous_remaining: number;
  new_remaining: number;
}

export interface PlannedAllocationResult {
  ok: boolean;
  error?: string;
  policy: AllocationPolicy;
  allocations: PlannedAllocationLine[];
  allocated_amount: number;
  unallocated_amount: number;
  allocation_status: PaymentAllocationStatus;
  is_advance: boolean;
  invoice_allocations_summary: string;
}

export function planPaymentAllocations(params: {
  amount: number;
  policy: AllocationPolicy;
  openInvoices: OpenInvoiceSnapshot[];
  targetInvoiceId?: string;
  manualAllocations?: Array<{ invoice_id: string; amount: number }>;
}): PlannedAllocationResult {
  const amount = roundCurrency(params.amount);
  const policy = params.policy;

  if (amount <= 0) {
    return {
      ok: false,
      error: 'Payment amount must be greater than zero.',
      policy,
      allocations: [],
      allocated_amount: 0,
      unallocated_amount: 0,
      allocation_status: 'UNALLOCATED',
      is_advance: false,
      invoice_allocations_summary: '',
    };
  }

  const openById = new Map<string, OpenInvoiceSnapshot>();
  for (const inv of params.openInvoices) {
    if (inv.remaining_balance > 0.01) {
      openById.set(inv.invoice_id, inv);
    }
  }

  const lines: PlannedAllocationLine[] = [];

  if (policy === 'UNALLOCATED') {
    return {
      ok: true,
      policy,
      allocations: [],
      allocated_amount: 0,
      unallocated_amount: amount,
      allocation_status: 'UNALLOCATED',
      is_advance: true,
      invoice_allocations_summary: 'Unallocated / Advance',
    };
  }

  if (policy === 'DIRECT_INVOICE') {
    const targetId = params.targetInvoiceId || params.manualAllocations?.[0]?.invoice_id;
    if (!targetId) {
      return {
        ok: false,
        error: 'Please select an invoice for direct bill-wise payment.',
        policy,
        allocations: [],
        allocated_amount: 0,
        unallocated_amount: amount,
        allocation_status: 'UNALLOCATED',
        is_advance: false,
        invoice_allocations_summary: '',
      };
    }
    const target = openById.get(targetId);
    if (!target) {
      return {
        ok: false,
        error: 'Selected invoice is already fully paid or not open for this retailer.',
        policy,
        allocations: [],
        allocated_amount: 0,
        unallocated_amount: amount,
        allocation_status: 'UNALLOCATED',
        is_advance: false,
        invoice_allocations_summary: '',
      };
    }
    const applied = roundCurrency(Math.min(amount, target.remaining_balance));
    lines.push({
      invoice_id: target.invoice_id,
      invoice_number: target.invoice_number,
      allocated_amount: applied,
      previous_remaining: target.remaining_balance,
      new_remaining: Math.max(0, roundCurrency(target.remaining_balance - applied)),
    });
  } else if (policy === 'MANUAL' || policy === 'ADJUSTMENT_REALLOCATION') {
    const requested = (params.manualAllocations || []).filter((item) => roundCurrency(item.amount) > 0);
    if (requested.length === 0) {
      return {
        ok: false,
        error: 'Specify at least one invoice allocation with an amount greater than zero.',
        policy,
        allocations: [],
        allocated_amount: 0,
        unallocated_amount: amount,
        allocation_status: 'UNALLOCATED',
        is_advance: false,
        invoice_allocations_summary: '',
      };
    }
    // Merge duplicate invoice IDs cleanly before validating
    const merged = new Map<string, number>();
    for (const item of requested) {
      const itemAmt = roundCurrency(item.amount);
      if (itemAmt <= 0) continue;
      merged.set(item.invoice_id, roundCurrency((merged.get(item.invoice_id) || 0) + itemAmt));
    }

    let sumAllocated = 0;
    for (const [invId, reqAmt] of merged.entries()) {
      const target = openById.get(invId);
      if (!target) {
        return {
          ok: false,
          error: `Invoice ${invId} is not an open unpaid bill for this retailer.`,
          policy,
          allocations: [],
          allocated_amount: 0,
          unallocated_amount: amount,
          allocation_status: 'UNALLOCATED',
          is_advance: false,
          invoice_allocations_summary: '',
        };
      }
      if (reqAmt > roundCurrency(target.remaining_balance + 0.01)) {
        return {
          ok: false,
          error: `Allocation ₹${reqAmt.toFixed(2)} exceeds remaining balance ₹${target.remaining_balance.toFixed(2)} on invoice ${target.invoice_number}.`,
          policy,
          allocations: [],
          allocated_amount: 0,
          unallocated_amount: amount,
          allocation_status: 'UNALLOCATED',
          is_advance: false,
          invoice_allocations_summary: '',
        };
      }
      const clamped = roundCurrency(Math.min(reqAmt, target.remaining_balance));
      sumAllocated = roundCurrency(sumAllocated + clamped);
      lines.push({
        invoice_id: target.invoice_id,
        invoice_number: target.invoice_number,
        allocated_amount: clamped,
        previous_remaining: target.remaining_balance,
        new_remaining: Math.max(0, roundCurrency(target.remaining_balance - clamped)),
      });
    }

    if (sumAllocated > roundCurrency(amount + 0.01)) {
      return {
        ok: false,
        error: `Total invoice allocations (₹${sumAllocated.toFixed(2)}) exceed payment amount (₹${amount.toFixed(2)}).`,
        policy,
        allocations: [],
        allocated_amount: 0,
        unallocated_amount: amount,
        allocation_status: 'UNALLOCATED',
        is_advance: false,
        invoice_allocations_summary: '',
      };
    }
  } else if (policy === 'OLDEST_FIRST') {
    const sortedOpen = Array.from(openById.values()).sort((a, b) => {
      const da = a.invoice_date || '9999-12-31';
      const db = b.invoice_date || '9999-12-31';
      if (da !== db) return da.localeCompare(db);
      const dueA = a.due_date || '9999-12-31';
      const dueB = b.due_date || '9999-12-31';
      if (dueA !== dueB) return dueA.localeCompare(dueB);
      return a.invoice_id.localeCompare(b.invoice_id);
    });

    let remainingPayment = amount;
    for (const inv of sortedOpen) {
      if (remainingPayment <= 0.01) break;
      const applied = roundCurrency(Math.min(remainingPayment, inv.remaining_balance));
      if (applied <= 0) continue;
      lines.push({
        invoice_id: inv.invoice_id,
        invoice_number: inv.invoice_number,
        allocated_amount: applied,
        previous_remaining: inv.remaining_balance,
        new_remaining: Math.max(0, roundCurrency(inv.remaining_balance - applied)),
      });
      remainingPayment = Math.max(0, roundCurrency(remainingPayment - applied));
    }
  }

  const allocatedAmount = roundCurrency(lines.reduce((acc, l) => acc + l.allocated_amount, 0));
  const unallocatedAmount = Math.max(0, roundCurrency(amount - allocatedAmount));
  const allocationStatus: PaymentAllocationStatus =
    unallocatedAmount <= 0.01
      ? 'ALLOCATED'
      : allocatedAmount > 0.01
        ? 'PARTIALLY_ALLOCATED'
        : 'UNALLOCATED';

  const summaryParts = lines
    .slice(0, 6)
    .map((l) => `${l.invoice_number}: ₹${l.allocated_amount.toFixed(2)}`);
  if (lines.length > 6) {
    summaryParts.push(`+${lines.length - 6} more`);
  }
  if (unallocatedAmount > 0.01) {
    summaryParts.push(`Advance: ₹${unallocatedAmount.toFixed(2)}`);
  }

  return {
    ok: true,
    policy,
    allocations: lines,
    allocated_amount: allocatedAmount,
    unallocated_amount: unallocatedAmount,
    allocation_status: allocationStatus,
    is_advance: unallocatedAmount > 0.01,
    invoice_allocations_summary: (summaryParts.join(', ') || 'Unallocated / Advance').slice(0, 400),
  };
}

export function computeUpdatedInvoicePaymentFields(params: {
  invoice: Invoice;
  totalPaidAgainstInvoice: number;
  approvedAdjustmentsAmount: number;
}): {
  payment_status: 'PAID' | 'PARTIAL' | 'UNPAID';
  verified_payments_applied: number;
  approved_adjustments_applied: number;
  total_pending_amount: number;
  balance_status: 'VERIFIED' | 'PARTIAL_DATA' | 'RECONCILIATION_REQUIRED';
} {
  const original = getInvoiceBillableAmount(params.invoice);
  const adj = roundCurrency(params.approvedAdjustmentsAmount);
  const paid = roundCurrency(params.totalPaidAgainstInvoice);
  const net = Math.max(0, roundCurrency(original - adj));
  const pending = Math.max(0, roundCurrency(net - paid));

  let paymentStatus: 'PAID' | 'PARTIAL' | 'UNPAID';
  if (pending <= 0.01 && net > 0) {
    paymentStatus = 'PAID';
  } else if (paid > 0.01) {
    paymentStatus = 'PARTIAL';
  } else {
    paymentStatus = 'UNPAID';
  }

  return {
    payment_status: paymentStatus,
    verified_payments_applied: paid,
    approved_adjustments_applied: adj,
    total_pending_amount: pending <= 0.01 ? 0 : pending,
    balance_status: 'VERIFIED',
  };
}
