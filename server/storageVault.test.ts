import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildStorageMultipartBody,
  buildZohoWhatsAppPayloadWithPdf,
  cacheVerifiedVaultDocument,
  isLikelyValidPdfBuffer,
  retrieveOriginalInvoiceDocument,
  sanitizePdfAttachmentName,
  sha256Hex,
} from './storageVault';

const SAMPLE_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');

test('isLikelyValidPdfBuffer validates %PDF- signature strictly', () => {
  assert.equal(isLikelyValidPdfBuffer(SAMPLE_PDF), true);
  assert.equal(isLikelyValidPdfBuffer(Buffer.from('not a pdf')), false);
  assert.equal(isLikelyValidPdfBuffer(Buffer.alloc(0)), false);
});

test('buildZohoWhatsAppPayloadWithPdf attaches verified original PDF as Base64 inline attachment', () => {
  const res = buildZohoWhatsAppPayloadWithPdf({
    from: '919999000011',
    to: '919876543210',
    agentAlias: '52ca8721cdd52c64',
    templateKey: 'tmpl_invoice_pdf',
    mergeInfo: {
      retailer_name: 'Sharma Kirana',
      invoice_number: 'INV-101',
    },
    clientReference: 'inv_test_1234',
    invoiceNumber: 'INV-101',
    attachment: {
      buffer: SAMPLE_PDF,
      mimeType: 'application/pdf',
      fileName: 'Prabhu_HUL_Invoice_002_Sample.pdf',
    },
  });

  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.payload.attachments.length, 1);
  assert.equal(res.payload.attachments[0].mime_type, 'application/pdf');
  assert.equal(res.payload.attachments[0].name, 'Prabhu_HUL_Invoice_002_Sample.pdf');
  assert.deepEqual(Buffer.from(res.payload.attachments[0].content, 'base64'), SAMPLE_PDF);
  assert.equal(res.attachmentBytes, SAMPLE_PDF.length);
});

test('buildZohoWhatsAppPayloadWithPdf blocks dispatch when original PDF is missing, empty, non-PDF, or corrupted', () => {
  const missing = buildZohoWhatsAppPayloadWithPdf({
    from: '919999000011',
    to: '919876543210',
    agentAlias: 'alias',
    templateKey: 'tmpl',
    mergeInfo: {},
    clientReference: 'inv_missing',
    invoiceNumber: 'INV-001',
    attachment: null,
  });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.reason, 'MISSING_DOCUMENT');

  const empty = buildZohoWhatsAppPayloadWithPdf({
    from: '919999000011',
    to: '919876543210',
    agentAlias: 'alias',
    templateKey: 'tmpl',
    mergeInfo: {},
    clientReference: 'inv_empty',
    invoiceNumber: 'INV-002',
    attachment: { buffer: Buffer.alloc(0), mimeType: 'application/pdf' },
  });
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.equal(empty.reason, 'EMPTY_DOCUMENT');

  const wrongMime = buildZohoWhatsAppPayloadWithPdf({
    from: '919999000011',
    to: '919876543210',
    agentAlias: 'alias',
    templateKey: 'tmpl',
    mergeInfo: {},
    clientReference: 'inv_img',
    invoiceNumber: 'INV-003',
    attachment: { buffer: SAMPLE_PDF, mimeType: 'image/png' },
  });
  assert.equal(wrongMime.ok, false);
  if (!wrongMime.ok) assert.equal(wrongMime.reason, 'INVALID_MIME');

  const badHeader = buildZohoWhatsAppPayloadWithPdf({
    from: '919999000011',
    to: '919876543210',
    agentAlias: 'alias',
    templateKey: 'tmpl',
    mergeInfo: {},
    clientReference: 'inv_corrupt',
    invoiceNumber: 'INV-004',
    attachment: { buffer: Buffer.from('HTML error page'), mimeType: 'application/pdf' },
  });
  assert.equal(badHeader.ok, false);
  if (!badHeader.ok) assert.equal(badHeader.reason, 'INVALID_PDF_HEADER');
});

test('sanitizePdfAttachmentName enforces safe .pdf filename', () => {
  assert.equal(sanitizePdfAttachmentName('bad name/..?.exe', 'INV/42', 'inv_1'), 'INV_42.pdf');
  assert.equal(sanitizePdfAttachmentName('bill_002.pdf', 'INV-2', 'inv_2'), 'bill_002.pdf');
});

test('retrieveOriginalInvoiceDocument returns verified cached PDF, detects SHA-256 mismatch, and never fabricates missing files', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-vault-test-'));
  const resolveDir = (id: string) => path.join(tmpRoot, id);

  try {
    const validHash = sha256Hex(SAMPLE_PDF);
    cacheVerifiedVaultDocument(
      resolveDir,
      {
        invoice_id: 'inv_ok_1001',
        distributor_id: 'dist_alpha',
        uploaded_by: 'uid_1',
        file_name: 'original.pdf',
        mime_type: 'application/pdf',
        size_bytes: SAMPLE_PDF.length,
        file_hash: validHash,
        storage_path: 'permanent-invoices/dist_alpha/inv_ok_1001/original.pdf',
        storage_bucket: 'dawrfaege.firebasestorage.app',
        created_at: new Date().toISOString(),
      },
      SAMPLE_PDF
    );

    const okRes = await retrieveOriginalInvoiceDocument({
      resolveVaultDir: resolveDir,
      invoice: {
        invoice_id: 'inv_ok_1001',
        distributor_id: 'dist_alpha',
        original_file_path: 'permanent-invoices/dist_alpha/inv_ok_1001/original.pdf',
        file_hash: validHash,
      },
    });
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.source, 'LOCAL_VAULT');
      assert.equal(okRes.fileHash, validHash);
    }

    const mismatchRes = await retrieveOriginalInvoiceDocument({
      resolveVaultDir: resolveDir,
      invoice: {
        invoice_id: 'inv_ok_1001',
        distributor_id: 'dist_alpha',
        original_file_path: 'permanent-invoices/dist_alpha/inv_ok_1001/original.pdf',
        file_hash: '0'.repeat(64),
      },
    });
    assert.equal(mismatchRes.ok, false);
    if (!mismatchRes.ok) {
      assert.equal(mismatchRes.status, 'CORRUPTED');
      assert.match(mismatchRes.error, /SHA-256 mismatch/i);
    }

    const missingRes = await retrieveOriginalInvoiceDocument({
      resolveVaultDir: resolveDir,
      invoice: {
        invoice_id: 'inv_mxyy1w2c_pcp5l0fx',
        distributor_id: 'dist_hil_mxythlmp_c1frt3b3',
        original_file_path: 'invoices/dist_hil_mxythlmp_c1frt3b3/inv_mxyy1w2c_pcp5l0fx/original.pdf',
        file_hash: '',
      },
    });
    assert.equal(missingRes.ok, false);
    if (!missingRes.ok) {
      assert.equal(missingRes.status, 'MISSING');
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('buildStorageMultipartBody encodes required customMetadata alongside raw PDF bytes', () => {
  const result = buildStorageMultipartBody({
    objectPath: 'permanent-invoices/dist_hul_1234/inv_abc_9876/original.pdf',
    contentType: 'application/pdf',
    buffer: SAMPLE_PDF,
    customMetadata: {
      uploaded_by: 'uid_dist_1',
      distributor_id: 'dist_hul_1234',
      invoice_id: 'inv_abc_9876',
    },
    boundary: 'test_boundary_42',
  });

  assert.equal(result.contentTypeHeader, 'multipart/related; boundary=test_boundary_42');
  const raw = result.body.toString('utf8');
  assert.match(raw, /"uploaded_by":"uid_dist_1"/);
  assert.match(raw, /"distributor_id":"dist_hul_1234"/);
  assert.match(raw, /"invoice_id":"inv_abc_9876"/);
  assert.match(raw, /"contentType":"application\/pdf"/);
  assert.match(raw, /%PDF-1\.4/);
  assert.ok(raw.endsWith('\r\n--test_boundary_42--\r\n'));
});

