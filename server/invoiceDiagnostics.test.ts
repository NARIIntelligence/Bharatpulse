import test from 'node:test';
import assert from 'node:assert/strict';
import type { FsDocument } from './firestoreRest';
import { diagnoseRawInvoiceRuleMismatch } from './invoiceDiagnostics';

function makeValidRawInvoice(overrides: FsDocument['fields'] = {}): FsDocument {
  return {
    updateTime: '2026-12-22T13:12:23.355Z',
    fields: {
      invoice_id: { stringValue: 'inv_mxyq47cr_nifjulmo' },
      distributor_id: { stringValue: 'dist_hul_mxyp1g91_zrr4qm4c' },
      invoice_number: { stringValue: 'PENDING-JULMO1' },
      invoice_date: { stringValue: '2026-12-22' },
      invoice_amount: { doubleValue: 1250 },
      original_file_path: {
        stringValue: 'invoices/dist_hul_mxyp1g91_zrr4qm4c/inv_mxyq47cr_nifjulmo/original.pdf',
      },
      file_hash: { stringValue: 'a'.repeat(64) },
      processing_status: { stringValue: 'PROCESSING' },
      pipeline_stage: { stringValue: 'PROCESSING' },
      whatsapp_status: { stringValue: 'NOT_SENT' },
      payment_status: { stringValue: 'UNPAID' },
      distributor_visibility: { booleanValue: true },
      created_by: { stringValue: 'dMKeImWzoth6TDRch3ScQAcCOml1' },
      created_at: { timestampValue: '2026-12-22T13:12:23.355Z' },
      updated_at: { timestampValue: '2026-12-22T13:15:00.000Z' },
      ...overrides,
    },
  };
}

test('diagnoseRawInvoiceRuleMismatch passes a clean valid raw Firestore invoice', () => {
  const diag = diagnoseRawInvoiceRuleMismatch({
    rawDoc: makeValidRawInvoice(),
    invoiceId: 'inv_mxyq47cr_nifjulmo',
    expectedDistributorId: 'dist_hul_mxyp1g91_zrr4qm4c',
    actorRole: 'admin',
    isBootstrapAdmin: true,
    emailVerified: true,
    updateFields: ['processing_status', 'pipeline_stage', 'last_error'],
    updateTransforms: ['updated_at'],
  });

  assert.equal(diag.existing_found, true);
  assert.deepEqual(diag.missing_required, []);
  assert.deepEqual(diag.extra_keys, []);
  assert.deepEqual(diag.rule_failures, []);
  assert.equal(diag.balance_status, '<absent>');
  assert.equal(diag.retailer_match_method, '<absent>');
  assert.equal((diag.wire_types as Record<string, string>).created_at, 'timestampValue');
  assert.equal((diag.wire_types as Record<string, string>).updated_at, 'timestampValue');
});

test('diagnoseRawInvoiceRuleMismatch flags stringValue timestamps that fromFsValue masks', () => {
  const diag = diagnoseRawInvoiceRuleMismatch({
    rawDoc: makeValidRawInvoice({
      created_at: { stringValue: '2026-12-22T13:12:23.355Z' },
      updated_at: { stringValue: '2026-12-22T13:15:00.000Z' },
      hidden_at: { stringValue: '' },
    }),
    invoiceId: 'inv_mxyq47cr_nifjulmo',
    expectedDistributorId: 'dist_hul_mxyp1g91_zrr4qm4c',
    actorRole: 'admin',
  });

  const failures = diag.rule_failures as string[];
  assert.ok(failures.includes('created_at:not_timestamp(stringValue)'));
  assert.ok(failures.includes('updated_at:not_timestamp(stringValue)'));
  assert.ok(failures.includes('hidden_at:not_optional_timestamp(stringValue)'));
});

test('diagnoseRawInvoiceRuleMismatch flags invalid required strings and enums', () => {
  const diag = diagnoseRawInvoiceRuleMismatch({
    rawDoc: makeValidRawInvoice({
      invoice_number: { stringValue: '' },
      file_hash: { stringValue: 'short' },
      pipeline_stage: { stringValue: 'UNKNOWN_STAGE' },
      duplicate_flags: { arrayValue: { values: [{ integerValue: '1' }] } },
    }),
    invoiceId: 'inv_mxyq47cr_nifjulmo',
    expectedDistributorId: 'dist_hul_mxyp1g91_zrr4qm4c',
    actorRole: 'admin',
  });

  const failures = diag.rule_failures as string[];
  assert.ok(failures.some((f) => f.startsWith('invoice_number:bad_req_str')));
  assert.ok(failures.some((f) => f.startsWith('file_hash:bad_req_str')));
  assert.ok(failures.some((f) => f.startsWith('pipeline_stage:stringValue')));
  assert.ok(failures.includes('duplicate_flags:bad_list_item0(integerValue)'));
});
