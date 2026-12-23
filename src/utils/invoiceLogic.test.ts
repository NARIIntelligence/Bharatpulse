import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateGstin,
  normalizeIndianPhone,
  matchRetailer,
  buildProvisionalRetailerDraft,
  buildDeterministicRetailerId,
  buildIdempotencyKey,
  detectDocumentType,
  validateSellerDistributorMatch,
  parseRetryAfterMs,
  classifyExtractionError,
  buildUpdatedMappingRecord,
  computeRetryBackoffMs,
  extractPincode,
  detectDuplicatesAndFraud,
  validateInvoiceExtraction,
  filterDistributorVisibleInvoices,
  filterRetailerInvoices,
  canConfirmPaymentAsPaid,
  canPermanentlyDeleteInvoice,
  formatINR,
} from './invoiceLogic';
import {
  clearCircuitStateForTest,
  getCircuitState,
  recordCircuitFailure,
} from '../../server/extractionEngine';
import { parseTallyXml } from './tallyXmlParser';
import type { ExtractedInvoiceData, Invoice, Retailer } from '../types/domain';

const sampleRetailers: Retailer[] = [
  {
    retailer_id: 'ret_sharma_mart',
    shop_name: 'Sharma Super Mart',
    gstin: '27AABCS1429B1Z5',
    owner_email: 'sharma@example.com',
    mobile: '+919876543210',
    address: 'MG Road, Pune',
    assigned_distributor_id: 'dist_alpha',
    status: 'active',
    created_at: '2026-12-01',
    updated_at: '2026-12-01',
  },
];

const validExtracted: ExtractedInvoiceData = {
  invoice_number: 'INV-2026-1001',
  invoice_date: '2026-12-22',
  distributor_name: 'Alpha Trade Distributors',
  distributor_gstin: '27AAECA1234F1Z2',
  manufacturer_name: 'Hindustan Foods',
  manufacturer_gstin: '27AAACH1111A1Z1',
  retailer_name: 'Sharma Super Mart',
  retailer_gstin: '27AABCS1429B1Z5',
  retailer_mobile: '9876543210',
  retailer_address: 'MG Road, Pune',
  taxable_value: 10000,
  cgst: 900,
  sgst: 900,
  igst: 0,
  total_invoice_amount: 11800,
  payment_terms: 'Net 15 Days',
  due_date: '2027-01-06',
  confidence_score: 0.96,
  source_format: 'PDF',
  line_items: [
    {
      product_name: 'Refined Sunflower Oil 1L',
      sku_or_hsn: '15121910',
      quantity: 100,
      unit_price: 100,
      discount: 0,
      taxable_value: 10000,
      cgst: 900,
      sgst: 900,
      igst: 0,
    },
  ],
};

test('validateGstin accepts valid Indian GSTIN and rejects invalid state codes or formats', () => {
  assert.equal(validateGstin('27AABCS1429B1Z5'), true);
  assert.equal(validateGstin('07AAECA1234F1Z2'), true);
  assert.equal(validateGstin('99AAECA1234F1Z2'), true);
  assert.equal(validateGstin('00AABCS1429B1Z5'), false);
  assert.equal(validateGstin('INVALID-GSTIN'), false);
});

test('normalizeIndianPhone formats 10-digit Indian mobile numbers to E.164', () => {
  assert.equal(normalizeIndianPhone('9876543210'), '+919876543210');
  assert.equal(normalizeIndianPhone('09876543210'), '+919876543210');
  assert.equal(normalizeIndianPhone('+91 98765-43210'), '+919876543210');
});

test('matchRetailer prioritizes GSTIN, then mobile, then shop name', () => {
  const byGstin = matchRetailer({ retailer_gstin: '27AABCS1429B1Z5' }, sampleRetailers);
  assert.equal(byGstin.matchedBy, 'GSTIN');
  assert.equal(byGstin.retailer?.retailer_id, 'ret_sharma_mart');

  const byPhone = matchRetailer({ retailer_mobile: '9876543210' }, sampleRetailers);
  assert.equal(byPhone.matchedBy, 'MOBILE');

  const unmatched = matchRetailer({ retailer_name: 'Unknown Shop' }, sampleRetailers);
  assert.equal(unmatched.retailer, null);
  assert.equal(unmatched.matchedBy, 'NONE');
});

test('validateInvoiceExtraction returns VERIFIED for clean GST invoice and NEEDS_REVIEW on math error', () => {
  const clean = validateInvoiceExtraction(validExtracted, sampleRetailers[0], {
    duplicateFlags: [],
    fraudAlerts: [],
  });
  assert.equal(clean.isValid, true);
  assert.equal(clean.processingStatus, 'VERIFIED');

  const badMath = validateInvoiceExtraction(
    { ...validExtracted, total_invoice_amount: 15000 },
    sampleRetailers[0],
    { duplicateFlags: [], fraudAlerts: [] }
  );
  assert.equal(badMath.isValid, false);
  assert.equal(badMath.processingStatus, 'NEEDS_REVIEW');
  assert.ok(badMath.validationErrors.some((e) => e.includes('Tax calculation mismatch')));
});

test('detectDuplicatesAndFraud flags identical SHA-256 hash and cross-distributor invoice numbers', () => {
  const existing: Invoice[] = [
    {
      invoice_id: 'inv_existing_1',
      distributor_id: 'dist_beta',
      distributor_name: 'Beta Supply',
      retailer_id: 'ret_sharma_mart',
      invoice_number: 'INV-2026-1001',
      invoice_date: '2026-12-21',
      invoice_amount: 11800,
      original_file_path: 'invoices/dist_beta/inv_existing_1/bill.pdf',
      file_hash: 'abc1234567890abcdef1234567890abcdef',
      processing_status: 'VERIFIED',
      whatsapp_status: 'QUEUED',
      payment_status: 'UNPAID',
      distributor_visibility: true,
      created_at: '2026-12-21',
      updated_at: '2026-12-21',
      created_by: 'uid_beta',
    },
  ];

  const dup = detectDuplicatesAndFraud(
    {
      invoiceId: 'inv_new_2',
      invoiceNumber: 'INV-2026-1001',
      distributorId: 'dist_alpha',
      fileHash: 'abc1234567890abcdef1234567890abcdef',
    },
    existing
  );
  assert.ok(dup.duplicateFlags.some((f) => f.startsWith('EXACT_FILE_DUPLICATE')));
  assert.ok(dup.duplicateFlags.some((f) => f.startsWith('CROSS_DISTRIBUTOR_DUPLICATE')));
});

test('hidden invoice disappears from distributor view while remaining visible to retailer and admin', () => {
  const hiddenInv: Invoice = {
    invoice_id: 'inv_hidden_1',
    distributor_id: 'dist_alpha',
    retailer_id: 'ret_sharma_mart',
    invoice_number: 'INV-HIDE-01',
    invoice_date: '2026-12-22',
    invoice_amount: 5000,
    original_file_path: 'invoices/dist_alpha/inv_hidden_1/bill.pdf',
    file_hash: '0123456789abcdef0123456789abcdef',
    processing_status: 'VERIFIED',
    whatsapp_status: 'QUEUED',
    payment_status: 'UNPAID',
    distributor_visibility: false,
    created_at: '2026-12-22',
    updated_at: '2026-12-22',
    created_by: 'uid_alpha',
  };

  assert.equal(filterDistributorVisibleInvoices([hiddenInv], 'dist_alpha').length, 0);
  assert.equal(filterRetailerInvoices([hiddenInv], 'ret_sharma_mart').length, 1);
  assert.equal(canPermanentlyDeleteInvoice('distributor'), false);
  assert.equal(canPermanentlyDeleteInvoice('admin'), true);
  assert.equal(canConfirmPaymentAsPaid('retailer'), false);
  assert.equal(canConfirmPaymentAsPaid('admin'), true);
});

test('parseTallyXml extracts real voucher fields and rejects incomplete XML without fabricating data', () => {
  const sampleXml = `
    <ENVELOPE>
      <BODY>
        <IMPORTDATA>
          <REQUESTDESC><STATICVARIABLES><SVCURRENTCOMPANY>Alpha Trade Distributors</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC>
          <REQUESTDATA>
            <TALLYMESSAGE>
              <VOUCHER VCHTYPE="Sales">
                <DATE>20261222</DATE>
                <VOUCHERNUMBER>TALLY-9001</VOUCHERNUMBER>
                <PARTYLEDGERNAME>Sharma Super Mart</PARTYLEDGERNAME>
                <PARTYGSTIN>27AABCS1429B1Z5</PARTYGSTIN>
                <CMPGSTIN>27AAECA1234F1Z2</CMPGSTIN>
                <ALLINVENTORYENTRIES.LIST>
                  <STOCKITEMNAME>Basmati Rice 25kg</STOCKITEMNAME>
                  <HSNCODE>10063020</HSNCODE>
                  <ACTUALQTY>10 Bags</ACTUALQTY>
                  <RATE>1500/Bag</RATE>
                  <AMOUNT>15000.00</AMOUNT>
                </ALLINVENTORYENTRIES.LIST>
                <LEDGERENTRIES.LIST>
                  <LEDGERNAME>Output CGST 2.5%</LEDGERNAME>
                  <AMOUNT>375.00</AMOUNT>
                </LEDGERENTRIES.LIST>
                <LEDGERENTRIES.LIST>
                  <LEDGERNAME>Output SGST 2.5%</LEDGERNAME>
                  <AMOUNT>375.00</AMOUNT>
                </LEDGERENTRIES.LIST>
                <LEDGERENTRIES.LIST>
                  <LEDGERNAME>Sharma Super Mart</LEDGERNAME>
                  <AMOUNT>-15750.00</AMOUNT>
                </LEDGERENTRIES.LIST>
              </VOUCHER>
            </TALLYMESSAGE>
          </REQUESTDATA>
        </IMPORTDATA>
      </BODY>
    </ENVELOPE>
  `;

  const parsed = parseTallyXml(sampleXml);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.extracted?.invoice_number, 'TALLY-9001');
  assert.equal(parsed.extracted?.invoice_date, '2026-12-22');
  assert.equal(parsed.extracted?.cgst, 375);
  assert.equal(parsed.extracted?.sgst, 375);
  assert.equal(parsed.extracted?.total_invoice_amount, 15750);
  assert.equal(parsed.extracted?.line_items.length, 1);

  const broken = parseTallyXml('<ENVELOPE><VOUCHER><DATE>20261222</DATE></VOUCHER></ENVELOPE>');
  assert.equal(broken.ok, false);
  assert.ok(broken.missingRequiredFields.includes('VOUCHERNUMBER'));
});

import {
  calculatePendingBalance,
  buildWhatsAppNotificationPayload,
  computePaymentAgeingBuckets,
  computeRetailerIntelligence,
  computeDistributorIntelligence,
} from './invoiceLogic';
import type { CreditAdjustment, Distributor, PaymentRecord } from '../types/domain';

test('Section 3: Pending balance formula computes exact example (10,000 + 15,000 - 5,000 = 20,000)', () => {
  const verifiedPay: PaymentRecord = {
    payment_id: 'pay_1',
    invoice_id: 'inv_old',
    distributor_id: 'dist_alpha',
    retailer_id: 'ret_sharma_mart',
    amount: 5000,
    method: 'UPI',
    reference_number: 'UTR123456',
    status: 'VERIFIED',
    submitted_by: 'uid_ret',
    verified_by: 'uid_admin',
    created_at: '2026-12-20',
    updated_at: '2026-12-20',
  };
  const unverifiedPay: PaymentRecord = {
    ...verifiedPay,
    payment_id: 'pay_2',
    amount: 3000,
    status: 'SUBMITTED',
  };

  const result = calculatePendingBalance({
    currentInvoiceId: 'inv_new_1001',
    currentInvoiceAmount: 15000,
    isCurrentDuplicate: false,
    extractedPreviousOutstanding: 10000,
    retailer: sampleRetailers[0],
    priorRetailerInvoices: [],
    verifiedPayments: [verifiedPay, unverifiedPay],
    approvedAdjustments: [],
  });

  assert.equal(result.previousOutstanding, 10000);
  assert.equal(result.currentInvoiceAmount, 15000);
  assert.equal(result.verifiedPayments, 5000);
  assert.equal(result.totalPendingAmount, 20000);
  assert.equal(result.reconciliationRequired, false);
});

test('Section 3: Credit notes reduce balance, duplicates never double-count, unknown previous balance requires reconciliation', () => {
  const creditNote: CreditAdjustment = {
    adjustment_id: 'adj_1',
    retailer_id: 'ret_sharma_mart',
    type: 'CREDIT_NOTE',
    amount: 2000,
    reference_number: 'CN-2026-01',
    reason: 'Damaged cartons credit note',
    status: 'APPROVED',
    approved_by: 'uid_admin',
    created_at: '2026-12-21',
    updated_at: '2026-12-21',
  };

  const dupBalance = calculatePendingBalance({
    currentInvoiceId: 'inv_dup_1',
    currentInvoiceAmount: 15000,
    isCurrentDuplicate: true,
    extractedPreviousOutstanding: 10000,
    retailer: sampleRetailers[0],
    priorRetailerInvoices: [],
    verifiedPayments: [],
    approvedAdjustments: [creditNote],
  });
  assert.equal(dupBalance.currentInvoiceAmount, 0);
  assert.equal(dupBalance.totalPendingAmount, 8000);

  const unknownBalance = calculatePendingBalance({
    currentInvoiceId: 'inv_unknown_prev',
    currentInvoiceAmount: 15000,
    isCurrentDuplicate: false,
    extractedPreviousOutstanding: null,
    retailer: sampleRetailers[0],
    priorRetailerInvoices: [],
    verifiedPayments: [],
    approvedAdjustments: [],
  });
  assert.equal(unknownBalance.previousOutstanding, null);
  assert.equal(unknownBalance.totalPendingAmount, null);
  assert.equal(unknownBalance.reconciliationRequired, true);
  assert.equal(unknownBalance.basis, 'UNKNOWN_PREVIOUS_BALANCE');
});

test('Section 4 / Module 6: WhatsApp message includes full pending breakdown when reconciled, or invoice amount only when unreconciled', () => {
  const known = buildWhatsAppNotificationPayload({
    retailerName: 'Sharma Super Mart',
    distributorName: 'ABC Distributors',
    invoiceNumber: 'INV-1001',
    invoiceDate: '2026-12-22',
    invoiceAmount: 15000,
    dueDate: '2027-01-06',
    balance: {
      previousOutstanding: 10000,
      currentInvoiceAmount: 15000,
      verifiedPayments: 5000,
      approvedAdjustments: 0,
      totalPendingAmount: 20000,
      balanceStatus: 'RECONCILED',
      reconciliationRequired: false,
      basis: 'EXTRACTED_FROM_BILL',
    },
    secureBillLink: 'https://app.example.com/invoice/inv_1?token=abc',
    paymentLink: 'https://app.example.com/retailer/login?invoice=inv_1',
  });
  assert.equal(known.mode, 'FULL_PENDING_BALANCE');
  assert.ok(known.messageText.includes('Namaste Sharma Super Mart,'));
  assert.ok(known.messageText.includes('Your invoice from ABC Distributors is ready.'));
  assert.ok(known.messageText.includes('Invoice Amount: ₹15,000'));
  assert.ok(known.messageText.includes('Previous Outstanding: ₹10,000'));
  assert.ok(known.messageText.includes('Total Amount Due: ₹20,000'));
  assert.ok(known.messageText.includes('Due Date: 2027-01-06'));
  assert.ok(known.messageText.includes('View Invoice: https://app.example.com/invoice/inv_1?token=abc'));
  assert.ok(known.messageText.includes('Powered by RetailPulse AI.'));

  const unknown = buildWhatsAppNotificationPayload({
    retailerName: 'Sharma Super Mart',
    distributorName: 'ABC Distributors',
    invoiceNumber: 'INV-1002',
    invoiceDate: '2026-12-22',
    invoiceAmount: 15000,
    balance: {
      previousOutstanding: null,
      currentInvoiceAmount: 15000,
      verifiedPayments: 0,
      approvedAdjustments: 0,
      totalPendingAmount: null,
      balanceStatus: 'NOT_RECONCILED',
      reconciliationRequired: true,
      basis: 'UNKNOWN_PREVIOUS_BALANCE',
    },
    secureBillLink: 'https://app.example.com/invoice/inv_2?token=xyz',
    paymentLink: 'https://app.example.com/retailer/login?invoice=inv_2',
  });
  assert.equal(unknown.mode, 'INVOICE_ONLY_UNKNOWN_BALANCE');
  assert.ok(unknown.messageText.includes('Invoice Amount: ₹15,000'));
  assert.ok(!unknown.messageText.includes('Previous Outstanding:'));
  assert.ok(!unknown.messageText.includes('Total Amount Due:'));
  assert.ok(unknown.messageText.includes('View Invoice: https://app.example.com/invoice/inv_2?token=xyz'));
});

test('Section 5B/5C/5D: Ageing buckets (0-30, 31-60, 61-90, 90+) and intelligence aggregations work accurately', () => {
  const nowMs = Date.parse('2026-12-22T00:00:00Z');
  const mkInv = (id: string, date: string, amount: number, dup = false): Invoice => ({
    invoice_id: id,
    distributor_id: 'dist_alpha',
    distributor_name: 'Alpha Trade',
    retailer_id: 'ret_sharma_mart',
    retailer_name: 'Sharma Super Mart',
    manufacturer_name: 'Hindustan Foods',
    invoice_number: id.toUpperCase(),
    invoice_date: date,
    invoice_amount: amount,
    original_file_path: `invoices/dist_alpha/${id}/bill.pdf`,
    file_hash: `hash_${id}_0123456789abcdef`,
    processing_status: 'VERIFIED',
    whatsapp_status: 'QUEUED',
    payment_status: 'UNPAID',
    distributor_visibility: true,
    is_duplicate: dup,
    created_at: date,
    updated_at: date,
    created_by: 'uid_alpha',
  });

  const invs = [
    mkInv('inv_15d', '2026-12-07', 10000),
    mkInv('inv_45d', '2026-11-07', 20000),
    mkInv('inv_75d', '2026-10-08', 30000),
    mkInv('inv_120d', '2026-08-24', 40000),
    mkInv('inv_dup', '2026-12-10', 99999, true),
  ];

  const ageing = computePaymentAgeingBuckets(invs, [], nowMs);
  assert.equal(ageing.bucket0to30.amount, 10000);
  assert.equal(ageing.bucket31to60.amount, 20000);
  assert.equal(ageing.bucket61to90.amount, 30000);
  assert.equal(ageing.bucket90Plus.amount, 40000);
  assert.equal(ageing.totalOutstandingAmount, 100000);

  const dists: Distributor[] = [
    {
      distributor_id: 'dist_alpha',
      name: 'Alpha Trade',
      gstin: '27AAECA1234F1Z2',
      owner_email: 'alpha@example.com',
      status: 'active',
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
    },
  ];
  const distIntel = computeDistributorIntelligence({ distributors: dists, invoices: invs });
  assert.equal(distIntel[0].totalInvoicesUploaded, 5);
  assert.equal(distIntel[0].totalInvoiceValue, 100000);
  assert.equal(distIntel[0].duplicateAlertCount, 1);

  const retIntel = computeRetailerIntelligence({
    retailers: [{ ...sampleRetailers[0], opening_balance: 5000, opening_balance_verified: true }],
    invoices: invs,
    invoiceItems: [],
    payments: [],
    adjustments: [],
  });
  assert.equal(retIntel[0].totalBilled, 100000);
  assert.equal(retIntel[0].totalOutstanding, 105000);
  assert.equal(retIntel[0].reconciliationRequired, false);
});

test('Auto-mapping: 4-tier matching prioritizes GSTIN > mobile > shop+address+pincode > existing account', () => {
  const retailersWithPin: Retailer[] = [
    ...sampleRetailers,
    {
      retailer_id: 'ret_jhansi_store',
      shop_name: 'Sample Retail Store',
      gstin: '',
      owner_email: '',
      mobile: '',
      address: 'Main Market, Jhansi, UP 284003',
      pincode: '284003',
      is_provisional: true,
      status: 'active',
      created_at: '2026-12-01',
      updated_at: '2026-12-01',
    },
  ];

  const byComposite = matchRetailer(
    {
      retailer_name: 'Sample Retail Store',
      retailer_address: 'Jhansi, Uttar Pradesh - 284003',
      retailer_pincode: '284003',
    },
    retailersWithPin
  );
  assert.equal(byComposite.matchedBy, 'SHOP_NAME_ADDRESS_PINCODE');
  assert.equal(byComposite.retailer?.retailer_id, 'ret_jhansi_store');
  assert.equal(extractPincode('Jhansi, Uttar Pradesh - 284003'), '284003');

  const byExisting = matchRetailer(
    { retailer_name: 'Sample Retail Store' },
    retailersWithPin
  );
  assert.equal(byExisting.matchedBy, 'EXISTING_ACCOUNT');
  assert.equal(byExisting.retailer?.retailer_id, 'ret_jhansi_store');
});

test('Provisional retailer creation never invents missing mobile numbers or emails', () => {
  const draft = buildProvisionalRetailerDraft({
    extracted: {
      retailer_name: 'Sample Retail Store',
      retailer_gstin: '09BBBBB0000B1Z6',
      retailer_address: 'Jhansi, Uttar Pradesh - 284003',
      retailer_mobile: '',
    },
    distributorId: 'dist_hul',
  });
  assert.ok(draft);
  assert.equal(draft.is_provisional, true);
  assert.equal(draft.mobile, '');
  assert.equal(draft.mobile_verified, false);
  assert.equal(draft.owner_email, '');
  assert.equal(draft.pincode, '284003');
  assert.equal(draft.retailer_id, 'ret_gstin_09bbbbb0000b1z6');
  assert.equal(draft.registration_source, 'AUTO_INVOICE_REGISTRATION');
  assert.equal(draft.registration_status, 'AUTO_REGISTERED');
});

test('Many-to-many distributor_retailer_mapping isolates distributors and avoids double-counting duplicates', () => {
  const mapA = buildUpdatedMappingRecord({
    distributorId: 'dist_hul',
    distributorName: 'HUL',
    retailer: sampleRetailers[0],
    mappingSource: 'GSTIN',
    mappingConfidence: 1.0,
    invoiceDate: '2026-12-22',
    invoiceAmount: 14685.4,
    isDuplicate: false,
  });
  const mapB = buildUpdatedMappingRecord({
    distributorId: 'dist_itc',
    distributorName: 'ITC',
    retailer: sampleRetailers[0],
    mappingSource: 'MOBILE',
    mappingConfidence: 0.96,
    invoiceDate: '2026-12-22',
    invoiceAmount: 5000,
    isDuplicate: false,
  });
  assert.notEqual(mapA.mapping_id, mapB.mapping_id);
  assert.equal(mapA.total_invoice_count, 1);
  assert.equal(mapA.total_invoice_value, 14685.4);
  assert.equal(mapB.total_invoice_value, 5000);

  const dupUpdate = buildUpdatedMappingRecord({
    existing: { ...mapA, created_at: '2026-12-22', updated_at: '2026-12-22' },
    distributorId: 'dist_hul',
    distributorName: 'HUL',
    retailer: sampleRetailers[0],
    mappingSource: 'GSTIN',
    mappingConfidence: 1.0,
    invoiceDate: '2026-12-22',
    invoiceAmount: 14685.4,
    isDuplicate: true,
  });
  assert.equal(dupUpdate.total_invoice_count, 1);
  assert.equal(dupUpdate.total_invoice_value, 14685.4);
});

test('Nullable invoice_amount formats as em-dash and exponential retry backoff scales cleanly', () => {
  assert.equal(formatINR(null), '—');
  assert.equal(formatINR(undefined), '—');
  assert.equal(computeRetryBackoffMs(0, 30_000), 30_000);
  assert.equal(computeRetryBackoffMs(1, 30_000), 60_000);
  assert.equal(computeRetryBackoffMs(2, 30_000), 120_000);
  assert.equal(computeRetryBackoffMs(10, 30_000, 300_000), 300_000);
});

test('Deterministic retailer ID prioritizes GSTIN, falls back to verified mobile, and returns null otherwise', () => {
  const byGstin = buildDeterministicRetailerId({
    gstin: '09DGBPB1786E1ZL',
    mobile: '+91 9696688355',
  });
  assert.deepEqual(byGstin, {
    retailerId: 'ret_gstin_09dgbpb1786e1zl',
    keyType: 'GSTIN',
  });

  // Same GSTIN always yields identical ID (prevents duplicate retailer documents)
  const byGstinAgain = buildDeterministicRetailerId({
    gstin: '09dgbpb1786e1zl',
    mobile: '',
  });
  assert.equal(byGstinAgain?.retailerId, 'ret_gstin_09dgbpb1786e1zl');

  // Missing GSTIN falls back to verified Indian mobile
  const byMobile = buildDeterministicRetailerId({
    gstin: '',
    mobile: '+91 9696688355',
  });
  assert.equal(byMobile?.keyType, 'MOBILE');
  assert.ok(byMobile?.retailerId.startsWith('ret_mob_'));

  // Missing both GSTIN and valid mobile returns null (triggers UNMATCHED_EXCEPTION, never invents identity)
  const none = buildDeterministicRetailerId({
    gstin: 'INVALID',
    mobile: '12345',
  });
  assert.equal(none, null);
  const noDraft = buildProvisionalRetailerDraft({
    extracted: { retailer_name: 'Unknown Shop', retailer_gstin: '', retailer_mobile: '' },
    distributorId: 'dist_hul',
  });
  assert.equal(noDraft, null);
});

test('Seller-distributor GSTIN verification flags mismatches BEFORE mapping', () => {
  const dist: Distributor = {
    distributor_id: 'dist_hul',
    name: 'HUL',
    gstin: '08BKWPB4340M1ZQ',
    owner_email: 'hul@example.com',
    status: 'active',
    created_at: '2026-12-01',
    updated_at: '2026-12-01',
  };

  assert.equal(validateSellerDistributorMatch('08BKWPB4340M1ZQ', dist).status, 'MATCH');
  assert.equal(validateSellerDistributorMatch('08bkwpb4340m1zq', dist).status, 'MATCH');
  assert.equal(
    validateSellerDistributorMatch('27AABCU9603R1ZM', dist).status,
    'SELLER_DISTRIBUTOR_MISMATCH'
  );
  assert.equal(validateSellerDistributorMatch('', dist).status, 'SELLER_GSTIN_MISSING');
  assert.equal(
    validateSellerDistributorMatch('08BKWPB4340M1ZQ', { ...dist, gstin: '' }).status,
    'DISTRIBUTOR_GSTIN_MISSING'
  );
});

test('TEST_DOCUMENT detection catches sample/draft markers and blocks real payment demands', () => {
  const sampleCheck = detectDocumentType({
    extracted: {
      ...validExtracted,
      invoice_number: 'RP-DEMO-002',
      payment_terms: 'Sample / Not Payable',
      is_sample_or_draft: true,
      document_markers: ['SAMPLE / DRAFT – NOT VALID FOR GST FILING OR PAYMENT'],
    },
    fileName: 'Prabhu_HUL_Invoice_002_Sample.pdf',
  });
  assert.equal(sampleCheck.documentType, 'TEST_DOCUMENT');
  assert.ok(sampleCheck.markersFound.length > 0);

  const liveCheck = detectDocumentType({
    extracted: validExtracted,
    fileName: 'INV_2026_1001.pdf',
  });
  assert.equal(liveCheck.documentType, 'PRODUCTION_INVOICE');
});

test('Extraction error classifier distinguishes 429 RPD daily quota from RPM and auth errors', () => {
  const rpd = classifyExtractionError(
    new Error('429 Rate limit exceeded for model gemini-helium, limit 20 requests per day')
  );
  assert.equal(rpd.kind, 'QUOTA_DAILY_EXHAUSTED');
  assert.equal(rpd.shouldRetryImmediately, false);
  assert.equal(rpd.shouldAutoScheduleRetry, false);
  assert.ok(rpd.cooldownMs > 0);

  const rpm = classifyExtractionError(
    new Error('429 Too Many Requests: requests per minute exceeded. Please retry in 15s.')
  );
  assert.equal(rpm.kind, 'RATE_LIMITED_RPM');
  assert.ok((parseRetryAfterMs('Please retry in 15s.') ?? 0) >= 15_000);

  const auth = classifyExtractionError(new Error('401 Unauthorized: invalid API key'));
  assert.equal(auth.kind, 'AUTH_OR_CONFIG');

  const transient = classifyExtractionError(new Error('503 Service Unavailable: upstream timeout'));
  assert.equal(transient.kind, 'TRANSIENT');
});

test('Per-model circuit breaker records daily quota exhaustion and clears cleanly', () => {
  clearCircuitStateForTest();
  const baseNow = Date.parse('2026-12-22T12:00:00.000Z');
  recordCircuitFailure(
    'gemini',
    'gemini-helium',
    'QUOTA_DAILY_EXHAUSTED',
    3_600_000,
    'limit 20 requests per day',
    baseNow
  );
  const state = getCircuitState('gemini', 'gemini-helium');
  assert.equal(state.errorKind, 'QUOTA_DAILY_EXHAUSTED');
  assert.equal(state.rpdHits, 1);
  assert.equal(state.exhaustedUntilMs, baseNow + 3_600_000);

  // Other model remains unaffected
  const other = getCircuitState('gemini', 'gemini-3.5-flash-lite');
  assert.equal(other.rpdHits, 0);
  assert.equal(other.exhaustedUntilMs, 0);
  clearCircuitStateForTest();
});

test('Line-item arithmetic check reports VALID vs VALIDATION_WARNING and idempotency key is deterministic', () => {
  const key1 = buildIdempotencyKey('abc123def456', 'v2');
  const key2 = buildIdempotencyKey('ABC123DEF456', 'v2');
  assert.equal(key1, key2);
  assert.equal(key1, 'abc123def456:v2');

  const mismatchItems: ExtractedInvoiceData = {
    ...validExtracted,
    taxable_value: 1000,
    cgst: 90,
    sgst: 90,
    igst: 0,
    total_invoice_amount: 1180,
    line_items: [
      {
        product_name: 'Sample SKU',
        sku_or_hsn: '1234',
        quantity: 2,
        unit_price: 200,
        discount: 0,
        taxable_value: 400,
        cgst: 36,
        sgst: 36,
        igst: 0,
      },
    ],
  };
  const res = validateInvoiceExtraction(mismatchItems, sampleRetailers[0], {
    duplicateFlags: [],
    fraudAlerts: [],
  });
  assert.equal(res.validationStatus, 'VALIDATION_WARNING');
  assert.ok(res.validationErrors.some((e) => e.toLowerCase().includes('line')));
});

