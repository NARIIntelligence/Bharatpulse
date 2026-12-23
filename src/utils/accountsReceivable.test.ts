import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRetailerCompleteStatement,
  computeDistributorARKpis,
  computeUpdatedInvoicePaymentFields,
  planPaymentAllocations,
  resolveInvoiceDueDate,
} from './accountsReceivable.ts';
import type {
  CreditAdjustment,
  FieldCollection,
  Invoice,
  PaymentAllocation,
  PaymentRecord,
} from '../types/domain.ts';

function makeInvoice(overrides: Partial<Invoice> & { invoice_id: string }): Invoice {
  return {
    distributor_id: 'dist_1',
    retailer_id: 'ret_1',
    invoice_number: overrides.invoice_number || `INV-${overrides.invoice_id}`,
    invoice_date: '2026-01-10',
    due_date: '2026-01-25',
    invoice_amount: 1000,
    processing_status: 'COMPLETED',
    payment_status: 'UNPAID',
    whatsapp_status: 'SENT',
    distributor_visibility: true,
    original_file_path: 'vault/test.pdf',
    file_hash: 'hash_1',
    created_by: 'uid_dist',
    created_at: '2026-01-10T10:00:00.000Z',
    updated_at: '2026-01-10T10:00:00.000Z',
    ...overrides,
  };
}

function makePayment(overrides: Partial<PaymentRecord> & { payment_id: string }): PaymentRecord {
  return {
    invoice_id: 'MULTI_INVOICE',
    distributor_id: 'dist_1',
    retailer_id: 'ret_1',
    amount: 500,
    method: 'UPI',
    reference_number: 'UTR123456',
    status: 'VERIFIED',
    submitted_by: 'uid_dist',
    verified_by: 'uid_dist',
    payment_date: '2026-01-20',
    created_at: '2026-01-20T10:00:00.000Z',
    updated_at: '2026-01-20T10:00:00.000Z',
    ...overrides,
  };
}

test('resolveInvoiceDueDate uses explicit due_date or parses payment_terms fallback', () => {
  const explicit = makeInvoice({ invoice_id: 'i1', invoice_date: '2026-01-01', due_date: '2026-01-31' });
  assert.equal(resolveInvoiceDueDate(explicit), '2026-01-31');

  const fromTerms = makeInvoice({
    invoice_id: 'i2',
    invoice_date: '2026-01-01',
    due_date: undefined,
    extracted_data: { payment_terms: 'Net 15 days' } as Invoice['extracted_data'],
  });
  assert.equal(resolveInvoiceDueDate(fromTerms), '2026-01-16');

  const noDue = makeInvoice({
    invoice_id: 'i3',
    invoice_date: '2026-01-01',
    due_date: undefined,
    extracted_data: {} as Invoice['extracted_data'],
  });
  assert.equal(resolveInvoiceDueDate(noDue), null);
});

test('bill-wise statement excludes duplicates, test docs, pending payments, and pending collections', () => {
  const invoices: Invoice[] = [
    makeInvoice({ invoice_id: 'inv_1', invoice_number: 'INV-001', invoice_date: '2026-01-05', due_date: '2026-01-15', invoice_amount: 1000 }),
    makeInvoice({ invoice_id: 'inv_2', invoice_number: 'INV-002', invoice_date: '2026-01-20', due_date: '2026-02-20', invoice_amount: 2500 }),
    makeInvoice({ invoice_id: 'inv_dup', invoice_number: 'INV-001', invoice_amount: 1000, is_duplicate: true }),
    makeInvoice({ invoice_id: 'inv_test', invoice_number: 'TEST-1', invoice_amount: 9999, document_type: 'TEST_DOCUMENT' }),
    makeInvoice({ invoice_id: 'inv_other_dist', distributor_id: 'dist_2', retailer_id: 'ret_1', invoice_amount: 5000 }),
  ];

  const payments: PaymentRecord[] = [
    makePayment({ payment_id: 'pay_1', invoice_id: 'inv_1', amount: 400, status: 'VERIFIED' }),
    makePayment({ payment_id: 'pay_pending', invoice_id: 'inv_2', amount: 2500, status: 'SUBMITTED' }),
    makePayment({ payment_id: 'pay_rejected', invoice_id: 'inv_2', amount: 1000, status: 'REJECTED' }),
  ];

  const pendingCols: FieldCollection[] = [
    {
      collection_id: 'col_1',
      distributor_id: 'dist_1',
      agent_id: 'agent_1',
      retailer_id: 'ret_1',
      amount: 1500,
      payment_mode: 'CASH',
      collection_date: '2026-01-28',
      submitted_by: 'uid_agent',
      submitted_at: '2026-01-28T10:00:00.000Z',
      status: 'PENDING_RECONCILIATION',
      updated_at: '2026-01-28T10:00:00.000Z',
    },
  ];

  const stmt = buildRetailerCompleteStatement({
    distributorId: 'dist_1',
    retailerId: 'ret_1',
    invoices,
    payments,
    allocations: [],
    adjustments: [],
    fieldCollections: pendingCols,
    asOfDate: '2026-02-01',
  });

  assert.equal(stmt.summary.total_invoices, 2);
  assert.equal(stmt.summary.total_billed, 3500);
  assert.equal(stmt.summary.total_paid, 400);
  assert.equal(stmt.summary.total_outstanding, 3100);
  assert.equal(stmt.summary.overdue_amount, 600);
  assert.equal(stmt.summary.payment_status, 'Overdue');
  assert.equal(stmt.summary.pending_collections_count, 1);
  assert.equal(stmt.summary.pending_collections_amount, 1500);

  const row1 = stmt.invoices.find((i) => i.invoice_id === 'inv_1')!;
  const row2 = stmt.invoices.find((i) => i.invoice_id === 'inv_2')!;
  assert.equal(row1.ar_status, 'OVERDUE');
  assert.equal(row1.remaining_balance, 600);
  assert.equal(row1.payment_history.length, 1);
  assert.equal(row2.ar_status, 'UNPAID');
  assert.equal(row2.remaining_balance, 2500);
});

test('explicit PaymentAllocation records prevent double-counting even when payment.invoice_id is set', () => {
  const invoices: Invoice[] = [
    makeInvoice({ invoice_id: 'inv_1', invoice_number: 'INV-1', invoice_amount: 1000, due_date: '2026-03-01' }),
    makeInvoice({ invoice_id: 'inv_2', invoice_number: 'INV-2', invoice_amount: 1000, due_date: '2026-03-10' }),
  ];
  const payments: PaymentRecord[] = [
    makePayment({ payment_id: 'pay_1', invoice_id: 'inv_1', amount: 1500, status: 'VERIFIED' }),
  ];
  const allocations: PaymentAllocation[] = [
    {
      allocation_id: 'alloc_1',
      payment_id: 'pay_1',
      distributor_id: 'dist_1',
      retailer_id: 'ret_1',
      invoice_id: 'inv_1',
      invoice_number: 'INV-1',
      allocated_amount: 1000,
      allocation_policy: 'OLDEST_FIRST',
      status: 'ACTIVE',
      created_by: 'uid_dist',
      created_at: '2026-02-01T10:00:00.000Z',
      updated_at: '2026-02-01T10:00:00.000Z',
    },
    {
      allocation_id: 'alloc_2',
      payment_id: 'pay_1',
      distributor_id: 'dist_1',
      retailer_id: 'ret_1',
      invoice_id: 'inv_2',
      invoice_number: 'INV-2',
      allocated_amount: 500,
      allocation_policy: 'OLDEST_FIRST',
      status: 'ACTIVE',
      created_by: 'uid_dist',
      created_at: '2026-02-01T10:00:00.000Z',
      updated_at: '2026-02-01T10:00:00.000Z',
    },
  ];

  const stmt = buildRetailerCompleteStatement({
    distributorId: 'dist_1',
    retailerId: 'ret_1',
    invoices,
    payments,
    allocations,
    adjustments: [],
    asOfDate: '2026-02-15',
  });

  assert.equal(stmt.summary.total_paid, 1500);
  assert.equal(stmt.summary.total_allocated_paid, 1500);
  assert.equal(stmt.summary.unallocated_credit, 0);
  assert.equal(stmt.summary.total_outstanding, 500);
  assert.equal(stmt.summary.payment_status, 'Partially Paid');
  assert.equal(stmt.invoices.find((i) => i.invoice_id === 'inv_1')?.ar_status, 'PAID');
  assert.equal(stmt.invoices.find((i) => i.invoice_id === 'inv_2')?.ar_status, 'PARTIALLY_PAID');
});

test('approved credit notes reduce invoice net bill amount and unallocated advance is tracked cleanly', () => {
  const invoices: Invoice[] = [
    makeInvoice({ invoice_id: 'inv_1', invoice_amount: 1000, due_date: '2026-03-01' }),
  ];
  const adjustments: CreditAdjustment[] = [
    {
      adjustment_id: 'adj_1',
      distributor_id: 'dist_1',
      retailer_id: 'ret_1',
      invoice_id: 'inv_1',
      type: 'CREDIT_NOTE',
      amount: 200,
      reference_number: 'CN-001',
      reason: 'Damaged stock return',
      status: 'APPROVED',
      approved_by: 'uid_admin',
      created_at: '2026-02-01T10:00:00.000Z',
      updated_at: '2026-02-01T10:00:00.000Z',
    },
  ];
  const payments: PaymentRecord[] = [
    makePayment({ payment_id: 'pay_1', invoice_id: 'inv_1', amount: 1000, status: 'VERIFIED' }),
  ];

  const stmt = buildRetailerCompleteStatement({
    distributorId: 'dist_1',
    retailerId: 'ret_1',
    invoices,
    payments,
    allocations: [],
    adjustments,
    asOfDate: '2026-02-15',
  });

  assert.equal(stmt.invoices[0].net_bill_amount, 800);
  assert.equal(stmt.invoices[0].paid_amount, 800);
  assert.equal(stmt.invoices[0].remaining_balance, 0);
  assert.equal(stmt.invoices[0].ar_status, 'PAID');
  assert.equal(stmt.summary.unallocated_credit, 200);
  assert.equal(stmt.summary.advance_credit_balance, 200);
  assert.equal(stmt.summary.total_outstanding, 0);
  assert.equal(stmt.summary.payment_status, 'Fully Paid');
});

test('planPaymentAllocations handles OLDEST_FIRST FIFO, MANUAL validation, DIRECT_INVOICE, and UNALLOCATED', () => {
  const openInvoices = [
    {
      invoice_id: 'inv_old',
      invoice_number: 'INV-01',
      invoice_date: '2026-01-01',
      due_date: '2026-01-15',
      original_amount: 600,
      paid_amount: 0,
      remaining_balance: 600,
      ar_status: 'OVERDUE' as const,
      is_overdue: true,
    },
    {
      invoice_id: 'inv_mid',
      invoice_number: 'INV-02',
      invoice_date: '2026-01-10',
      due_date: '2026-01-25',
      original_amount: 500,
      paid_amount: 100,
      remaining_balance: 400,
      ar_status: 'PARTIALLY_PAID' as const,
      is_overdue: false,
    },
  ];

  // FIFO across two bills + advance excess
  const fifo = planPaymentAllocations({
    amount: 1200,
    policy: 'OLDEST_FIRST',
    openInvoices,
  });
  assert.equal(fifo.ok, true);
  assert.equal(fifo.allocations.length, 2);
  assert.equal(fifo.allocations[0].invoice_id, 'inv_old');
  assert.equal(fifo.allocations[0].allocated_amount, 600);
  assert.equal(fifo.allocations[1].invoice_id, 'inv_mid');
  assert.equal(fifo.allocations[1].allocated_amount, 400);
  assert.equal(fifo.allocated_amount, 1000);
  assert.equal(fifo.unallocated_amount, 200);
  assert.equal(fifo.allocation_status, 'PARTIALLY_ALLOCATED');
  assert.equal(fifo.is_advance, true);

  // Manual over-allocation rejected
  const overManual = planPaymentAllocations({
    amount: 500,
    policy: 'MANUAL',
    openInvoices,
    manualAllocations: [{ invoice_id: 'inv_mid', amount: 450 }],
  });
  assert.equal(overManual.ok, false);
  assert.match(overManual.error || '', /exceeds remaining balance/i);

  // Manual valid split
  const manual = planPaymentAllocations({
    amount: 500,
    policy: 'MANUAL',
    openInvoices,
    manualAllocations: [
      { invoice_id: 'inv_old', amount: 300 },
      { invoice_id: 'inv_mid', amount: 200 },
    ],
  });
  assert.equal(manual.ok, true);
  assert.equal(manual.allocated_amount, 500);
  assert.equal(manual.unallocated_amount, 0);
  assert.equal(manual.allocation_status, 'ALLOCATED');

  // Unallocated advance
  const unalloc = planPaymentAllocations({
    amount: 750,
    policy: 'UNALLOCATED',
    openInvoices,
  });
  assert.equal(unalloc.ok, true);
  assert.equal(unalloc.allocations.length, 0);
  assert.equal(unalloc.unallocated_amount, 750);
  assert.equal(unalloc.allocation_status, 'UNALLOCATED');
});

test('computeDistributorARKpis calculates today and monthly received totals accurately', () => {
  const s1 = buildRetailerCompleteStatement({
    distributorId: 'dist_1',
    retailerId: 'ret_1',
    invoices: [makeInvoice({ invoice_id: 'i1', invoice_amount: 1000, due_date: '2026-01-15' })],
    payments: [makePayment({ payment_id: 'p1', invoice_id: 'i1', amount: 400, payment_date: '2026-02-10' })],
    allocations: [],
    adjustments: [],
    asOfDate: '2026-02-10',
  }).summary;

  const s2 = buildRetailerCompleteStatement({
    distributorId: 'dist_1',
    retailerId: 'ret_2',
    invoices: [makeInvoice({ invoice_id: 'i2', retailer_id: 'ret_2', invoice_amount: 2000, due_date: '2026-02-28' })],
    payments: [makePayment({ payment_id: 'p2', retailer_id: 'ret_2', invoice_id: 'i2', amount: 500, payment_date: '2026-02-03' })],
    allocations: [],
    adjustments: [],
    asOfDate: '2026-02-10',
  }).summary;

  const kpis = computeDistributorARKpis({
    distributorId: 'dist_1',
    retailerSummaries: [s1, s2],
    payments: [
      makePayment({ payment_id: 'p1', invoice_id: 'i1', amount: 400, payment_date: '2026-02-10' }),
      makePayment({ payment_id: 'p2', retailer_id: 'ret_2', invoice_id: 'i2', amount: 500, payment_date: '2026-02-03' }),
      makePayment({ payment_id: 'p_old', retailer_id: 'ret_2', invoice_id: 'i2', amount: 300, payment_date: '2026-01-12' }),
    ],
    asOfDate: '2026-02-10',
  });

  assert.equal(kpis.total_billed, 3000);
  assert.equal(kpis.total_received, 1200);
  assert.equal(kpis.total_outstanding, 2100);
  assert.equal(kpis.total_overdue, 600);
  assert.equal(kpis.received_today, 400);
  assert.equal(kpis.received_this_month, 900);
});

test('computeUpdatedInvoicePaymentFields marks PAID, PARTIAL, and UNPAID accurately', () => {
  const inv = makeInvoice({ invoice_id: 'i1', invoice_amount: 1000 });
  assert.equal(
    computeUpdatedInvoicePaymentFields({ invoice: inv, totalPaidAgainstInvoice: 0, approvedAdjustmentsAmount: 0 }).payment_status,
    'UNPAID',
  );
  assert.equal(
    computeUpdatedInvoicePaymentFields({ invoice: inv, totalPaidAgainstInvoice: 400, approvedAdjustmentsAmount: 0 }).payment_status,
    'PARTIAL',
  );
  const paidRes = computeUpdatedInvoicePaymentFields({
    invoice: inv,
    totalPaidAgainstInvoice: 800,
    approvedAdjustmentsAmount: 200,
  });
  assert.equal(paidRes.payment_status, 'PAID');
  assert.equal(paidRes.total_pending_amount, 0);
});
