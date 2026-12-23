import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_UPLOAD_SIZE_BYTES,
  buildCandidateStoragePaths,
  buildInvoiceStoragePath,
  buildLegacyInvoiceStoragePath,
  isValidInvoiceStoragePath,
  loadPendingUploadRecoveries,
  mapFirebaseUploadError,
  removePendingUploadRecovery,
  savePendingUploadRecovery,
  validateUploadFile,
  type PendingUploadRecovery,
  type StorageLike,
} from './uploadHelpers';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

test('validateUploadFile accepts small PDF and exact 15 MB PDF', () => {
  const small = validateUploadFile({
    name: 'invoice_001.pdf',
    type: 'application/pdf',
    size: 29_901,
  });
  assert.equal(small.ok, true);
  assert.equal(small.normalizedMime, 'application/pdf');
  assert.equal(small.extension, 'pdf');

  const maxAllowed = validateUploadFile({
    name: 'large_bill.pdf',
    type: 'application/pdf',
    size: MAX_UPLOAD_SIZE_BYTES,
  });
  assert.equal(maxAllowed.ok, true);
  assert.equal(maxAllowed.extension, 'pdf');
});

test('validateUploadFile rejects oversized, empty, and unsupported files', () => {
  const tooLarge = validateUploadFile({
    name: 'huge.pdf',
    type: 'application/pdf',
    size: MAX_UPLOAD_SIZE_BYTES + 1,
  });
  assert.equal(tooLarge.ok, false);
  assert.match(tooLarge.error || '', /15 MB/i);

  const empty = validateUploadFile({
    name: 'empty.pdf',
    type: 'application/pdf',
    size: 0,
  });
  assert.equal(empty.ok, false);

  const exe = validateUploadFile({
    name: 'malware.exe',
    type: 'application/octet-stream',
    size: 1200,
  });
  assert.equal(exe.ok, false);
  assert.match(exe.error || '', /Invalid file type/i);
});

test('validateUploadFile accepts JPEG, PNG, WebP, XML and mobile blank MIME PDFs', () => {
  assert.equal(validateUploadFile({ name: 'bill.jpeg', type: 'image/jpeg', size: 1024 }).extension, 'jpg');
  assert.equal(validateUploadFile({ name: 'bill.png', type: 'image/png', size: 1024 }).extension, 'png');
  assert.equal(validateUploadFile({ name: 'bill.webp', type: 'image/webp', size: 1024 }).extension, 'webp');
  assert.equal(validateUploadFile({ name: 'tally.xml', type: 'application/xml', size: 1024 }).extension, 'xml');

  const mobilePdf = validateUploadFile({
    name: 'mobile_scan.PDF',
    type: 'application/octet-stream',
    size: 4096,
  });
  assert.equal(mobilePdf.ok, true);
  assert.equal(mobilePdf.normalizedMime, 'application/pdf');
  assert.equal(mobilePdf.extension, 'pdf');
});

test('buildInvoiceStoragePath uses canonical permanent-invoices/ vault path and legacy fallback stays separate', () => {
  assert.equal(
    buildInvoiceStoragePath('dist_hul_1234', 'inv_abc_9876', 'pdf'),
    'permanent-invoices/dist_hul_1234/inv_abc_9876/original.pdf'
  );
  assert.equal(
    buildInvoiceStoragePath('dist_hul_1234', 'inv_abc_9876', 'jpeg'),
    'permanent-invoices/dist_hul_1234/inv_abc_9876/original.jpg'
  );
  assert.equal(
    buildLegacyInvoiceStoragePath('dist_hul_1234', 'inv_abc_9876', 'pdf'),
    'invoices/dist_hul_1234/inv_abc_9876/original.pdf'
  );
  assert.throws(() => buildInvoiceStoragePath('../bad', 'inv_abc_9876', 'pdf'));
  assert.throws(() => buildInvoiceStoragePath('dist_hul_1234', 'inv_abc_9876', 'exe'));
});

test('isValidInvoiceStoragePath accepts canonical and legacy paths and rejects traversal or cross-tenant paths', () => {
  assert.equal(
    isValidInvoiceStoragePath(
      'permanent-invoices/dist_hul_1234/inv_abc_9876/original.pdf',
      'dist_hul_1234',
      'inv_abc_9876'
    ),
    true
  );
  assert.equal(
    isValidInvoiceStoragePath(
      'invoices/dist_hul_1234/inv_abc_9876/original.pdf',
      'dist_hul_1234',
      'inv_abc_9876'
    ),
    true
  );
  assert.equal(
    isValidInvoiceStoragePath(
      'permanent-invoices/dist_other/inv_abc_9876/original.pdf',
      'dist_hul_1234',
      'inv_abc_9876'
    ),
    false
  );
  assert.equal(
    isValidInvoiceStoragePath(
      'permanent-invoices/dist_hul_1234/inv_abc_9876/../original.pdf',
      'dist_hul_1234',
      'inv_abc_9876'
    ),
    false
  );
  assert.equal(
    isValidInvoiceStoragePath(
      'other/dist_hul_1234/inv_abc_9876/original.pdf',
      'dist_hul_1234',
      'inv_abc_9876'
    ),
    false
  );
});

test('buildCandidateStoragePaths deduplicates and prioritizes exact stored path, permanent-invoices, then legacy invoices', () => {
  const candidates = buildCandidateStoragePaths({
    invoice_id: 'inv_mxyy1w2c_pcp5l0fx',
    distributor_id: 'dist_hil_mxythlmp_c1frt3b3',
    original_file_path: 'invoices/dist_hil_mxythlmp_c1frt3b3/inv_mxyy1w2c_pcp5l0fx/original.pdf',
    original_file_name: 'Prabhu_HUL_Invoice_002_Sample.pdf',
    original_file_mime: 'application/pdf',
  });
  assert.deepEqual(candidates, [
    'invoices/dist_hil_mxythlmp_c1frt3b3/inv_mxyy1w2c_pcp5l0fx/original.pdf',
    'permanent-invoices/dist_hil_mxythlmp_c1frt3b3/inv_mxyy1w2c_pcp5l0fx/original.pdf',
  ]);
});

test('mapFirebaseUploadError maps storage, permission, auth, bucket, quota, timeout, and network errors', () => {
  assert.match(mapFirebaseUploadError({ code: 'storage/unauthorized' }).message, /permission denied/i);
  assert.match(mapFirebaseUploadError({ code: 'permission-denied' }).message, /permission denied/i);
  assert.match(mapFirebaseUploadError({ code: 'storage/unauthenticated' }).message, /expired|unauthorized/i);
  assert.match(mapFirebaseUploadError({ code: 'storage/bucket-not-found' }).message, /bucket was not found/i);
  assert.match(mapFirebaseUploadError({ code: 'storage/object-not-found' }).message, /not found/i);
  assert.match(mapFirebaseUploadError({ code: 'storage/quota-exceeded' }).message, /quota exceeded/i);
  assert.match(mapFirebaseUploadError({ code: 'upload-timeout' }).message, /timed out/i);
  assert.match(mapFirebaseUploadError(new Error('Failed to fetch')).message, /Network|CORS/i);
});

test('pending recovery queue saves idempotently, filters by distributor, and removes entries cleanly', () => {
  const mem = createMemoryStorage();
  const base: PendingUploadRecovery = {
    invoice_id: 'inv_0001_test',
    distributor_id: 'dist_alpha',
    distributor_name: 'Alpha Dist',
    original_file_path: 'permanent-invoices/dist_alpha/inv_0001_test/original.pdf',
    original_file_name: 'bill.pdf',
    original_file_mime: 'application/pdf',
    file_hash: 'a'.repeat(64),
    size_bytes: 29000,
    uploaded_by: 'uid_alpha',
    uploaded_at: '2026-12-22T14:00:00.000Z',
  };

  savePendingUploadRecovery(base, mem);
  savePendingUploadRecovery({ ...base, last_error: 'firestore timeout' }, mem);
  savePendingUploadRecovery(
    { ...base, invoice_id: 'inv_0002_test', distributor_id: 'dist_beta' },
    mem
  );

  const alphaEntries = loadPendingUploadRecoveries('dist_alpha', mem);
  assert.equal(alphaEntries.length, 1);
  assert.equal(alphaEntries[0].last_error, 'firestore timeout');

  removePendingUploadRecovery('inv_0001_test', mem);
  assert.equal(loadPendingUploadRecoveries('dist_alpha', mem).length, 0);
  assert.equal(loadPendingUploadRecoveries('dist_beta', mem).length, 1);
});
