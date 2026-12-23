import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateInvoicePdfAccessPolicy,
  deriveInvoicePdfAvailability,
  diagnoseRetailerInvoicesForAgent,
  shouldBlockDuplicateWhatsAppDispatch,
} from './invoicePdfWorkflow.ts';
import { buildRetailerCompleteStatement, getInvoiceBillableAmount } from './accountsReceivable.ts';
import { buildWhatsAppNotificationPayload } from './invoiceLogic.ts';
import { computeWhatsAppTrackingSummary, shouldApplyWhatsAppStatusUpdate } from './platformUpgrade.ts';
import type { Invoice, PaymentRecord } from '../types/domain.ts';

function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    invoice_id: 'inv_1001',
    distributor_id: 'dist_alpha',
    distributor_name: 'Alpha Distributors',
    retailer_id: 'ret_sharma',
    retailer_name: 'Sharma Traders',
    invoice_number: 'INV-2026-1001',
    invoice_date: '2026-12-10',
    due_date: '2026-12-25',
    invoice_amount: 12500,
    original_file_path: 'permanent-invoices/dist_alpha/inv_1001/original.pdf',
    storage_path: 'permanent-invoices/dist_alpha/inv_1001/original.pdf',
    original_file_name: 'INV-2026-1001.pdf',
    content_type: 'application/pdf',
    file_size: 84210,
    document_storage_status: 'VERIFIED',
    file_hash: 'a'.repeat(64),
    processing_status: 'VERIFIED',
    whatsapp_status: 'SENT',
    payment_status: 'UNPAID',
    distributor_visibility: true,
    created_at: '2026-12-10T08:00:00Z',
    updated_at: '2026-12-10T08:00:00Z',
    created_by: 'uid_dist_alpha',
    ...overrides,
  };
}

test('Module 2 / Test 4 & 5: Assigned field agent can view/download PDF; unassigned or cross-distributor agent is denied', () => {
  const invoice = makeInvoice();

  const allowedByRetailer = evaluateInvoicePdfAccessPolicy({
    actorRole: 'field_agent',
    actorStatus: 'active',
    actorEntityId: 'agent_1',
    invoice,
    fieldAgent: { agent_id: 'agent_1', distributor_id: 'dist_alpha', status: 'active' },
    retailerAssignments: [
      { distributorId: 'dist_alpha', fieldAgentId: 'agent_1', retailerId: 'ret_sharma', status: 'ACTIVE' },
    ],
    invoiceAssignments: [],
  });
  assert.equal(allowedByRetailer.allowed, true);
  assert.equal(allowedByRetailer.code, 'ALLOWED_FIELD_AGENT_RETAILER_ASSIGNMENT');

  const allowedByInvoice = evaluateInvoicePdfAccessPolicy({
    actorRole: 'field_agent',
    actorStatus: 'active',
    actorEntityId: 'agent_1',
    invoice,
    fieldAgent: { agent_id: 'agent_1', distributor_id: 'dist_alpha', status: 'active' },
    retailerAssignments: [],
    invoiceAssignments: [
      {
        distributorId: 'dist_alpha',
        fieldAgentId: 'agent_1',
        invoiceId: 'inv_1001',
        retailerId: 'ret_sharma',
        status: 'ASSIGNED',
      },
    ],
  });
  assert.equal(allowedByInvoice.allowed, true);
  assert.equal(allowedByInvoice.code, 'ALLOWED_FIELD_AGENT_INVOICE_ASSIGNMENT');

  const deniedUnassigned = evaluateInvoicePdfAccessPolicy({
    actorRole: 'field_agent',
    actorStatus: 'active',
    actorEntityId: 'agent_2',
    invoice,
    fieldAgent: { agent_id: 'agent_2', distributor_id: 'dist_alpha', status: 'active' },
    retailerAssignments: [
      { distributorId: 'dist_alpha', fieldAgentId: 'agent_2', retailerId: 'ret_other', status: 'ACTIVE' },
    ],
    invoiceAssignments: [],
  });
  assert.equal(deniedUnassigned.allowed, false);
  assert.equal(deniedUnassigned.code, 'DENIED_AGENT_NOT_ASSIGNED');

  const deniedWrongDist = evaluateInvoicePdfAccessPolicy({
    actorRole: 'field_agent',
    actorStatus: 'active',
    actorEntityId: 'agent_beta',
    invoice,
    fieldAgent: { agent_id: 'agent_beta', distributor_id: 'dist_beta', status: 'active' },
    retailerAssignments: [
      { distributorId: 'dist_beta', fieldAgentId: 'agent_beta', retailerId: 'ret_sharma', status: 'ACTIVE' },
    ],
    invoiceAssignments: [],
  });
  assert.equal(deniedWrongDist.allowed, false);
  assert.equal(deniedWrongDist.code, 'DENIED_AGENT_DISTRIBUTOR_MISMATCH');

  const deniedInactiveAgent = evaluateInvoicePdfAccessPolicy({
    actorRole: 'field_agent',
    actorStatus: 'active',
    actorEntityId: 'agent_1',
    invoice,
    fieldAgent: { agent_id: 'agent_1', distributor_id: 'dist_alpha', status: 'suspended' },
    retailerAssignments: [
      { distributorId: 'dist_alpha', fieldAgentId: 'agent_1', retailerId: 'ret_sharma', status: 'ACTIVE' },
    ],
  });
  assert.equal(deniedInactiveAgent.allowed, false);
  assert.equal(deniedInactiveAgent.code, 'DENIED_AGENT_INACTIVE');
});

test('Module 2 / Test 6: Hidden invoice retains original PDF access for Admin, Retailer, and assigned Field Agent', () => {
  const hiddenInvoice = makeInvoice({ distributor_visibility: false });
  const meta = deriveInvoicePdfAvailability(hiddenInvoice);
  assert.equal(meta.pdf_available, true);
  assert.equal(meta.distributor_hidden, true);
  assert.equal(meta.storage_status, 'VERIFIED');

  for (const role of ['admin', 'retailer', 'field_agent'] as const) {
    const res = evaluateInvoicePdfAccessPolicy({
      actorRole: role,
      actorStatus: 'active',
      actorEntityId: role === 'retailer' ? 'ret_sharma' : role === 'field_agent' ? 'agent_1' : 'admin',
      invoice: hiddenInvoice,
      fieldAgent: { agent_id: 'agent_1', distributor_id: 'dist_alpha', status: 'active' },
      retailerAssignments: [
        { distributorId: 'dist_alpha', fieldAgentId: 'agent_1', retailerId: 'ret_sharma', status: 'ACTIVE' },
      ],
    });
    assert.equal(res.allowed, true, `Expected ${role} to retain access to hidden invoice original PDF`);
  }
});

test('Module 3 / Test 7: Flexible currency parsing, merged retailer aliases, and invoice diagnostics', () => {
  const formattedAmtInv = makeInvoice({
    invoice_id: 'inv_fmt',
    retailer_id: 'ret_sharma_old_alias',
    invoice_amount: '₹14,250.50' as unknown as number,
  });
  assert.equal(getInvoiceBillableAmount(formattedAmtInv), 14250.5);

  const statement = buildRetailerCompleteStatement({
    distributorId: 'dist_alpha',
    retailerId: 'ret_sharma',
    aliasRetailerIds: ['ret_sharma_old_alias'],
    invoices: [formattedAmtInv],
    payments: [],
    allocations: [],
    adjustments: [],
    asOfDate: '2026-12-20',
  });
  assert.equal(statement.summary.open_invoices.length, 1);
  assert.equal(statement.summary.open_invoices[0].invoice_id, 'inv_fmt');
  assert.equal(statement.summary.open_invoices[0].pdf_available, true);

  const diagOpen = diagnoseRetailerInvoicesForAgent({
    distributorId: 'dist_alpha',
    retailerId: 'ret_sharma',
    aliasRetailerIds: ['ret_sharma_old_alias'],
    allDistributorInvoices: [formattedAmtInv],
    openInvoicesCount: 1,
    paidInvoicesCount: 0,
  });
  assert.equal(diagOpen.code, 'OPEN_INVOICES_AVAILABLE');

  const paidInv = makeInvoice({ invoice_id: 'inv_paid', invoice_amount: 5000 });
  const diagAllPaid = diagnoseRetailerInvoicesForAgent({
    distributorId: 'dist_alpha',
    retailerId: 'ret_sharma',
    allDistributorInvoices: [paidInv],
    openInvoicesCount: 0,
    paidInvoicesCount: 1,
  });
  assert.equal(diagAllPaid.code, 'ALL_INVOICES_PAID');
  assert.ok(diagAllPaid.diagnostic_message.includes('fully paid'));

  const pendingInv = makeInvoice({ invoice_id: 'inv_pending', invoice_amount: null, extracted_data: undefined });
  const diagPending = diagnoseRetailerInvoicesForAgent({
    distributorId: 'dist_alpha',
    retailerId: 'ret_sharma',
    allDistributorInvoices: [pendingInv],
    openInvoicesCount: 0,
    paidInvoicesCount: 0,
  });
  assert.equal(diagPending.code, 'INVOICES_PENDING_EXTRACTION');

  const diagError = diagnoseRetailerInvoicesForAgent({
    distributorId: 'dist_alpha',
    retailerId: 'ret_sharma',
    allDistributorInvoices: [],
    openInvoicesCount: 0,
    paidInvoicesCount: 0,
    queryError: 'PERMISSION_DENIED',
  });
  assert.equal(diagError.code, 'INVOICE_QUERY_ERROR');
  assert.ok(diagError.diagnostic_message.includes('PERMISSION_DENIED'));
});

test('Module 4 / Test 8, 9, 10: Partial payment reduces invoice remaining balance; paid invoice excluded from open_invoices', () => {
  const inv1 = makeInvoice({ invoice_id: 'inv_1', invoice_amount: 10000 });
  const inv2 = makeInvoice({ invoice_id: 'inv_2', invoice_amount: 5000, invoice_number: 'INV-2026-1002' });
  const payments: PaymentRecord[] = [
    {
      payment_id: 'pay_1',
      invoice_id: 'inv_1',
      distributor_id: 'dist_alpha',
      retailer_id: 'ret_sharma',
      amount: 4000,
      method: 'CASH',
      reference_number: 'CASH-1',
      status: 'VERIFIED',
      submitted_by: 'uid_agent',
      created_at: '2026-12-12',
      updated_at: '2026-12-12',
    },
    {
      payment_id: 'pay_2',
      invoice_id: 'inv_2',
      distributor_id: 'dist_alpha',
      retailer_id: 'ret_sharma',
      amount: 5000,
      method: 'UPI',
      reference_number: 'UTR-2',
      status: 'VERIFIED',
      submitted_by: 'uid_agent',
      created_at: '2026-12-13',
      updated_at: '2026-12-13',
    },
  ];
  const statement = buildRetailerCompleteStatement({
    distributorId: 'dist_alpha',
    retailerId: 'ret_sharma',
    invoices: [inv1, inv2],
    payments,
    allocations: [],
    adjustments: [],
    asOfDate: '2026-12-20',
  });
  assert.equal(statement.summary.open_invoices.length, 1);
  assert.equal(statement.summary.open_invoices[0].invoice_id, 'inv_1');
  assert.equal(statement.summary.open_invoices[0].paid_amount, 4000);
  assert.equal(statement.summary.open_invoices[0].remaining_balance, 6000);
  assert.equal(statement.summary.paid_invoices_count, 1);
});

test('Module 5, 6, 7 / Test 11-16: Missing PDF blocks delivery, WhatsApp template exact fields, status progression & duplicate guard', () => {
  const missingMeta = deriveInvoicePdfAvailability(
    makeInvoice({ original_file_path: '', storage_path: '', document_storage_status: 'MISSING' }),
  );
  assert.equal(missingMeta.pdf_available, false);
  assert.equal(missingMeta.storage_status, 'MISSING');

  const payload = buildWhatsAppNotificationPayload({
    retailerName: 'Sharma Traders',
    distributorName: 'Alpha Distributors',
    invoiceNumber: 'INV-2026-1001',
    invoiceDate: '2026-12-10',
    invoiceAmount: 12500,
    dueDate: '2026-12-25',
    balance: {
      previousOutstanding: 3000,
      currentInvoiceAmount: 12500,
      verifiedPayments: 0,
      approvedAdjustments: 0,
      totalPendingAmount: 15500,
      balanceStatus: 'RECONCILED',
      reconciliationRequired: false,
      basis: 'RETAILER_LEDGER',
    },
    secureBillLink: 'https://retailpulse.app/invoice/inv_1001?token=signed',
    paymentLink: 'https://retailpulse.app/retailer',
  });
  assert.ok(payload.messageText.includes('Namaste Sharma Traders,'));
  assert.ok(payload.messageText.includes('Invoice Amount: ₹12,500'));
  assert.ok(payload.messageText.includes('Previous Outstanding: ₹3,000'));
  assert.ok(payload.messageText.includes('Total Amount Due: ₹15,500'));
  assert.ok(payload.messageText.includes('Due Date: 2026-12-25'));
  assert.ok(payload.messageText.includes('View Invoice: https://retailpulse.app/invoice/inv_1001?token=signed'));

  const summary = computeWhatsAppTrackingSummary([
    { status: 'QUEUED' },
    { status: 'DOCUMENT_PREPARED' },
    { status: 'SENT' },
    { status: 'DELIVERED' },
    { status: 'READ' },
    { status: 'DOCUMENT_MISSING' },
  ]);
  assert.equal(summary.documentPrepared, 1);
  assert.equal(summary.documentMissing, 1);
  assert.equal(summary.delivered, 1);
  assert.equal(summary.read, 1);
  assert.equal(summary.failed, 1);

  // Webhook progression never downgrades DELIVERED -> SENT
  assert.equal(
    shouldApplyWhatsAppStatusUpdate({ currentStatus: 'DELIVERED', incomingStatus: 'SENT' }),
    false,
  );
  assert.equal(
    shouldApplyWhatsAppStatusUpdate({ currentStatus: 'DELIVERED', incomingStatus: 'READ' }),
    true,
  );

  // Duplicate retry guard blocks resending already delivered message unless forced
  assert.equal(
    shouldBlockDuplicateWhatsAppDispatch({ currentStatus: 'DELIVERED', blockDuplicateSetting: true }).blocked,
    true,
  );
  assert.equal(
    shouldBlockDuplicateWhatsAppDispatch({ currentStatus: 'FAILED', blockDuplicateSetting: true }).blocked,
    false,
  );
  assert.equal(
    shouldBlockDuplicateWhatsAppDispatch({ currentStatus: 'DOCUMENT_MISSING', blockDuplicateSetting: true }).blocked,
    false,
  );
});
