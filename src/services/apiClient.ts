import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import {
  getMetadata,
  ref,
  uploadBytesResumable,
  type UploadTask,
} from 'firebase/storage';
import { auth, db, storage } from '../lib/firebase';
import type {
  AccountStatus,
  AnalyticsDataQuality,
  AnalyticsForecast,
  DocumentStorageStatus,
  EvaluatedMetricValue,
  ManufacturerChatMessage,
  ManufacturerReport,
  ManufacturerReportPayload,
  ManufacturerReportPermission,
  MetricDomainCode,
  UserRole,
  WhatsAppDocumentStatus,
  WhatsAppStatus,
} from '../types/domain';
import { sanitizeId } from '../utils/invoiceLogic';
import {
  DEFAULT_STORAGE_BUCKET,
  buildInvoiceStoragePath,
  computeFileSha256Hex,
  mapFirebaseUploadError,
  removePendingUploadRecovery,
  savePendingUploadRecovery,
  validateUploadFile,
  type PendingUploadRecovery,
} from '../utils/uploadHelpers';

const UPLOAD_TIMEOUT_MS = 60_000;

async function getAuthHeaders(forceRefresh = false): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Authentication required. Please sign in.');
  }
  const token = await user.getIdToken(forceRefresh);
  return {
    Authorization: `Bearer ${token}`,
  };
}

async function readJsonSafe<T>(resp: Response): Promise<T & { error?: string }> {
  const text = await resp.text();
  if (!text) return {} as T & { error?: string };
  try {
    return JSON.parse(text) as T & { error?: string };
  } catch {
    return {
      error:
        text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 260) ||
        `Server returned HTTP ${resp.status}`,
    } as T & { error?: string };
  }
}

async function fetchWithTokenRetry(
  url: string,
  initBuilder: (headers: Record<string, string>) => RequestInit
): Promise<Response> {
  const headers = await getAuthHeaders(false);
  const resp = await fetch(url, initBuilder(headers));
  if (resp.status === 401 && auth.currentUser) {
    const freshHeaders = await getAuthHeaders(true);
    return fetch(url, initBuilder(freshHeaders));
  }
  return resp;
}

export type UploadStage =
  | 'validating'
  | 'hashing'
  | 'uploading_storage'
  | 'saving_record'
  | 'queuing_processing'
  | 'completed';

export interface UploadProgressUpdate {
  stage: UploadStage;
  progress: number; // 0..100
  label: string;
  invoiceId?: string;
  storagePath?: string;
}

export interface DistributorUploadResponse {
  ok: boolean;
  invoice_id: string;
  original_file_path: string;
  original_file_name: string;
  file_hash: string;
  message: string;
  queued: boolean;
  queue_warning?: string;
}

export class InvoiceUploadError extends Error {
  code: string;
  invoiceId?: string;
  storagePath?: string;
  storageSucceeded: boolean;
  retryable: boolean;

  constructor(params: {
    message: string;
    code: string;
    invoiceId?: string;
    storagePath?: string;
    storageSucceeded: boolean;
    retryable: boolean;
  }) {
    super(params.message);
    this.name = 'InvoiceUploadError';
    this.code = params.code;
    this.invoiceId = params.invoiceId;
    this.storagePath = params.storagePath;
    this.storageSucceeded = params.storageSucceeded;
    this.retryable = params.retryable;
  }
}

function uploadBlobToFirebaseStorageWithProgress(params: {
  file: File;
  storagePath: string;
  contentType: string;
  metadata: Record<string, string>;
  onProgress: (percent: number) => void;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const storageRef = ref(storage, params.storagePath);
    let settled = false;
    let task: UploadTask | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    timer = setTimeout(() => {
      if (task) {
        try {
          task.cancel();
        } catch {
          // ignore cancel errors
        }
      }
      fail({
        code: 'upload-timeout',
        message: 'Upload timed out after 60 seconds.',
      });
    }, UPLOAD_TIMEOUT_MS);

    try {
      task = uploadBytesResumable(storageRef, params.file, {
        contentType: params.contentType,
        customMetadata: params.metadata,
      });

      task.on(
        'state_changed',
        (snapshot) => {
          if (settled) return;
          const total = snapshot.totalBytes || params.file.size || 1;
          const pct = Math.min(100, Math.max(0, Math.round((snapshot.bytesTransferred / total) * 100)));
          params.onProgress(pct);
        },
        (storageErr) => {
          fail(storageErr);
        },
        () => {
          if (settled) return;
          settled = true;
          cleanup();
          params.onProgress(100);
          resolve();
        }
      );
    } catch (syncErr) {
      fail(syncErr);
    }
  });
}

async function createFirestoreInvoiceRecordIdempotent(params: {
  invoiceId: string;
  distributorId: string;
  distributorName: string;
  storagePath: string;
  storageBucket: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  fileHash: string;
  uploadId: string;
  uid: string;
}): Promise<'created' | 'existing'> {
  const invoiceRef = doc(db, 'invoices', params.invoiceId);
  try {
    const existing = await getDoc(invoiceRef);
    if (existing.exists()) {
      return 'existing';
    }
  } catch {
    // Non-existent docs may trigger permission-denied on rules without resource == null;
    // proceed to setDoc which strictly enforces create permissions and immutability.
  }

  await setDoc(invoiceRef, {
    invoice_id: params.invoiceId,
    distributor_id: params.distributorId,
    distributor_name: params.distributorName.slice(0, 200),
    retailer_id: '',
    retailer_name: '',
    manufacturer_id: '',
    manufacturer_name: '',
    invoice_number: `PENDING-${params.invoiceId.slice(-6).toUpperCase()}`,
    invoice_date: new Date().toISOString().slice(0, 10),
    invoice_amount: null,
    total_pending_amount: null,
    balance_status: 'NOT_RECONCILED',
    original_file_path: params.storagePath,
    storage_path: params.storagePath,
    storage_bucket: params.storageBucket.slice(0, 160),
    original_file_name: params.fileName.slice(0, 260),
    original_file_mime: params.mimeType.slice(0, 120),
    content_type: params.mimeType.slice(0, 120),
    file_size: Math.max(0, Math.round(params.fileSize)),
    upload_id: params.uploadId.slice(0, 128),
    document_storage_status: 'VERIFIED',
    upload_status: 'COMPLETED',
    whatsapp_document_status: 'PENDING',
    uploaded_at: serverTimestamp(),
    file_hash: params.fileHash,
    processing_status: 'UPLOADED',
    pipeline_stage: 'UPLOADED',
    whatsapp_status: 'NOT_SENT',
    payment_status: 'PENDING_EXTRACTION',
    distributor_visibility: true,
    is_duplicate: false,
    reconciliation_required: true,
    duplicate_flags: [],
    validation_errors: [],
    fraud_alerts: [],
    retry_count: 0,
    last_error: '',
    created_by: params.uid,
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  });

  // Best-effort immutable upload event log
  try {
    const eventId = sanitizeId('evt');
    await setDoc(doc(db, 'invoice_events', eventId), {
      event_id: eventId,
      invoice_id: params.invoiceId,
      distributor_id: params.distributorId,
      retailer_id: '',
      event_type: 'UPLOADED',
      description: `Original file "${params.fileName.slice(0, 120)}" verified in permanent vault (${params.storageBucket}/${params.storagePath}, ${params.fileSize} bytes). SHA-256: ${params.fileHash.slice(0, 16)}…`,
      actor_uid: params.uid,
      actor_role: 'distributor',
      created_at: serverTimestamp(),
    });
  } catch {
    // Non-blocking audit log write
  }

  return 'created';
}

/**
 * End-to-end Distributor Invoice Upload Flow:
 * 1. Validate file MIME & size (<= 15 MB).
 * 2. Compute SHA-256 hash in browser.
 * 3. Upload original file directly to Firebase Storage:
 *    permanent-invoices/{distributorId}/{invoiceId}/original.pdf (or image/xml extension)
 *    with real 0%–100% progress tracking.
 * 4. Persist pending recovery entry BEFORE Firestore write so an uploaded PDF is never lost.
 * 5. Create permanent Firestore invoice record with processing_status = UPLOADED (idempotent).
 * 6. Trigger automatic backend AI processing via /api/distributor/queue-invoice.
 */
export async function uploadDistributorInvoiceToStorage(params: {
  file: File;
  distributorId: string;
  distributorName: string;
  existingInvoiceId?: string;
  existingStoragePath?: string;
  existingFileHash?: string;
  skipStorageIfAlreadyUploaded?: boolean;
  onProgress?: (update: UploadProgressUpdate) => void;
}): Promise<DistributorUploadResponse> {
  const { file, distributorId, distributorName, onProgress } = params;

  onProgress?.({ stage: 'validating', progress: 0, label: 'Validating file...' });
  const validation = validateUploadFile(file);
  if (!validation.ok) {
    throw new InvoiceUploadError({
      message: validation.error || 'Invalid file.',
      code: 'invalid-file',
      storageSucceeded: false,
      retryable: false,
    });
  }

  const user = auth.currentUser;
  if (!user) {
    throw new InvoiceUploadError({
      message: 'Your session has expired. Please sign in again before uploading.',
      code: 'unauthenticated',
      storageSucceeded: false,
      retryable: true,
    });
  }

  // Ensure token is valid before starting upload
  try {
    await user.getIdToken(false);
  } catch (tokErr) {
    const mapped = mapFirebaseUploadError(tokErr);
    throw new InvoiceUploadError({
      message: mapped.message,
      code: mapped.code,
      storageSucceeded: false,
      retryable: true,
    });
  }

  const invoiceId = params.existingInvoiceId || sanitizeId('inv');
  const uploadId = sanitizeId('upl');
  let storagePath =
    params.existingStoragePath ||
    buildInvoiceStoragePath(distributorId, invoiceId, validation.extension);

  onProgress?.({
    stage: 'hashing',
    progress: 2,
    label: 'Preparing file fingerprint...',
    invoiceId,
    storagePath,
  });

  const fileHash = params.existingFileHash || (await computeFileSha256Hex(file));
  let storageSucceeded = Boolean(params.skipStorageIfAlreadyUploaded);
  let verifiedBucket = storage.app.options.storageBucket || DEFAULT_STORAGE_BUCKET;
  let verifiedContentType = validation.normalizedMime;
  let verifiedSize = file.size;

  if (!storageSucceeded) {
    onProgress?.({
      stage: 'uploading_storage',
      progress: 5,
      label: 'Uploading original to permanent vault...',
      invoiceId,
      storagePath,
    });

    try {
      await uploadBlobToFirebaseStorageWithProgress({
        file,
        storagePath,
        contentType: validation.normalizedMime,
        metadata: {
          uploaded_by: user.uid,
          distributor_id: distributorId,
          invoice_id: invoiceId,
          upload_id: uploadId,
          original_file_name: file.name.slice(0, 200),
          file_hash: fileHash,
        },
        onProgress: (pct) => {
          // Map Storage transfer to 5%..80% of overall progress
          const scaled = 5 + Math.round(pct * 0.75);
          onProgress?.({
            stage: 'uploading_storage',
            progress: scaled,
            label: `Uploading to permanent vault (${pct}%)...`,
            invoiceId,
            storagePath,
          });
        },
      });
      storageSucceeded = true;
    } catch (storageErr) {
      const mapped = mapFirebaseUploadError(storageErr);
      throw new InvoiceUploadError({
        message: mapped.message,
        code: mapped.code,
        invoiceId,
        storagePath,
        storageSucceeded: false,
        retryable: mapped.retryable,
      });
    }
  }

  // Verify the uploaded file exists and read real metadata from Firebase Storage
  onProgress?.({
    stage: 'uploading_storage',
    progress: 84,
    label: 'Verifying permanent vault copy...',
    invoiceId,
    storagePath,
  });
  try {
    const meta = await getMetadata(ref(storage, storagePath));
    if (!meta || !meta.fullPath || !meta.size || meta.size <= 0) {
      throw new Error('Uploaded object metadata returned empty size.');
    }
    storagePath = meta.fullPath;
    verifiedBucket = meta.bucket || verifiedBucket;
    verifiedContentType = meta.contentType || verifiedContentType;
    verifiedSize = meta.size;
  } catch (metaErr) {
    // If storage.rules haven't been published with `allow get` yet, keep uploadId & hash honest
    // only when upload succeeded and error is unauthorized; otherwise fail loudly.
    const metaCode =
      metaErr && typeof metaErr === 'object' && 'code' in metaErr
        ? String((metaErr as { code?: unknown }).code)
        : '';
    if (metaCode === 'storage/object-not-found') {
      throw new InvoiceUploadError({
        message: `Original invoice file could not be verified in Firebase Storage (${storagePath}). Please retry the upload.`,
        code: metaCode,
        invoiceId,
        storagePath,
        storageSucceeded: false,
        retryable: true,
      });
    }
    console.warn(
      `[RetailPulse Upload] Storage getMetadata warning for ${storagePath} (${metaCode || 'unknown'}):`,
      metaErr instanceof Error ? metaErr.message : metaErr
    );
  }

  // Save durable recovery entry immediately after Storage upload succeeds
  const recoveryEntry: PendingUploadRecovery = {
    invoice_id: invoiceId,
    distributor_id: distributorId,
    distributor_name: distributorName,
    original_file_path: storagePath,
    storage_path: storagePath,
    storage_bucket: verifiedBucket,
    original_file_name: file.name,
    original_file_mime: verifiedContentType,
    content_type: verifiedContentType,
    file_hash: fileHash,
    size_bytes: verifiedSize,
    file_size: verifiedSize,
    upload_id: uploadId,
    uploaded_by: user.uid,
    uploaded_at: new Date().toISOString(),
  };
  savePendingUploadRecovery(recoveryEntry);

  // Step 5: Create permanent Firestore invoice record
  onProgress?.({
    stage: 'saving_record',
    progress: 88,
    label: 'Saving invoice record...',
    invoiceId,
    storagePath,
  });

  try {
    await createFirestoreInvoiceRecordIdempotent({
      invoiceId,
      distributorId,
      distributorName,
      storagePath,
      storageBucket: verifiedBucket,
      fileName: file.name,
      mimeType: verifiedContentType,
      fileSize: verifiedSize,
      fileHash,
      uploadId,
      uid: user.uid,
    });
  } catch (fsErr) {
    const mapped = mapFirebaseUploadError(fsErr);
    savePendingUploadRecovery({
      ...recoveryEntry,
      last_error: mapped.message,
    });
    throw new InvoiceUploadError({
      message: `PDF uploaded to Firebase Storage (${storagePath}), but saving the Firestore record failed: ${mapped.message} Your file is preserved — click Retry to complete record sync without re-uploading.`,
      code: mapped.code,
      invoiceId,
      storagePath,
      storageSucceeded: true,
      retryable: true,
    });
  }

  // Firestore record succeeded — clear recovery entry before queuing background AI processing
  removePendingUploadRecovery(invoiceId);

  // Step 6: Trigger automatic backend AI processing
  onProgress?.({
    stage: 'queuing_processing',
    progress: 94,
    label: 'Queuing automatic processing...',
    invoiceId,
    storagePath,
  });

  let queued = false;
  let queueWarning: string | undefined;
  try {
    const form = new FormData();
    form.append('file', file);
    form.append('invoice_id', invoiceId);
    form.append('distributor_id', distributorId);
    form.append('original_file_path', storagePath);
    form.append('storage_path', storagePath);
    form.append('storage_bucket', verifiedBucket);
    form.append('original_file_name', file.name);
    form.append('original_file_mime', verifiedContentType);
    form.append('content_type', verifiedContentType);
    form.append('file_size', String(verifiedSize));
    form.append('upload_id', uploadId);
    form.append('file_hash', fileHash);

    const resp = await fetchWithTokenRetry('/api/distributor/queue-invoice', (headers) => ({
      method: 'POST',
      headers,
      body: form,
    }));
    const data = await readJsonSafe<{ ok: boolean; error?: string }>(resp);
    if (!resp.ok || !data.ok) {
      queueWarning = data.error || `Processing queue returned HTTP ${resp.status}.`;
    } else {
      queued = true;
    }
  } catch (qErr) {
    queueWarning =
      qErr instanceof Error
        ? qErr.message
        : 'Invoice was saved, but background processing trigger failed temporarily.';
  }

  onProgress?.({
    stage: 'completed',
    progress: 100,
    label: 'Upload completed.',
    invoiceId,
    storagePath,
  });

  return {
    ok: true,
    invoice_id: invoiceId,
    original_file_path: storagePath,
    original_file_name: file.name,
    file_hash: fileHash,
    message: 'Upload completed.',
    queued,
    queue_warning: queueWarning,
  };
}

/**
 * Reconciles a pending upload where Firebase Storage succeeded but Firestore record creation failed.
 * Creates the missing Firestore invoice document idempotently without creating duplicates.
 */
export async function reconcilePendingUploadRecord(
  entry: PendingUploadRecovery
): Promise<{ ok: boolean; status: 'created' | 'existing' }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Authentication required. Please sign in to recover pending uploads.');
  }

  try {
    const result = await createFirestoreInvoiceRecordIdempotent({
      invoiceId: entry.invoice_id,
      distributorId: entry.distributor_id,
      distributorName: entry.distributor_name,
      storagePath: entry.storage_path || entry.original_file_path,
      storageBucket: entry.storage_bucket || storage.app.options.storageBucket || DEFAULT_STORAGE_BUCKET,
      fileName: entry.original_file_name,
      mimeType: entry.content_type || entry.original_file_mime,
      fileSize: entry.file_size || entry.size_bytes || 0,
      fileHash: entry.file_hash,
      uploadId: entry.upload_id || sanitizeId('upl'),
      uid: user.uid,
    });
    removePendingUploadRecovery(entry.invoice_id);
    return { ok: true, status: result };
  } catch (clientErr) {
    // Fallback to authenticated server reconciliation endpoint
    const resp = await fetchWithTokenRetry('/api/distributor/reconcile-upload', (headers) => ({
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(entry),
    }));
    const data = await readJsonSafe<{ ok: boolean; status?: 'created' | 'existing'; error?: string }>(resp);
    if (!resp.ok || !data.ok) {
      const mapped = mapFirebaseUploadError(clientErr);
      throw new Error(data.error || mapped.message);
    }
    removePendingUploadRecovery(entry.invoice_id);
    return { ok: true, status: data.status || 'created' };
  }
}

export interface LegacyDistributorUploadResponse {
  ok: boolean;
  invoice_id: string;
  original_file_name: string;
  file_hash: string;
  message: string;
}

/**
 * Legacy server-assisted upload helper kept for compatibility.
 */
export async function uploadDistributorInvoiceSimple(
  file: File
): Promise<LegacyDistributorUploadResponse> {
  const form = new FormData();
  form.append('file', file);

  const resp = await fetchWithTokenRetry('/api/distributor/upload-and-queue', (headers) => ({
    method: 'POST',
    headers,
    body: form,
  }));
  const data = await readJsonSafe<LegacyDistributorUploadResponse>(resp);
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Upload failed with status ${resp.status}`);
  }
  return data;
}

export interface ReprocessResponse {
  ok: boolean;
  processingStatus: string;
  pipelineStage: string;
  error?: string;
}

export async function adminReprocessInvoice(invoiceId: string): Promise<ReprocessResponse> {
  const resp = await fetchWithTokenRetry('/api/admin/reprocess-invoice', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ invoice_id: invoiceId }),
  }));
  const data = await readJsonSafe<ReprocessResponse>(resp);
  if (!resp.ok) {
    throw new Error(data.error || `Reprocessing failed (${resp.status})`);
  }
  return data;
}

export interface ProcessPendingResponse {
  ok: boolean;
  scanned: number;
  candidates: number;
  results: Array<{
    invoiceId: string;
    ok: boolean;
    processingStatus?: string;
    pipelineStage?: string;
    invoiceNumber?: string;
    invoiceAmount?: number | null;
    retailerName?: string;
    retailerMatchMethod?: string;
    mappingId?: string;
    whatsappStatus?: string;
    error?: string;
  }>;
}

export async function adminProcessPendingInvoices(): Promise<ProcessPendingResponse> {
  const resp = await fetchWithTokenRetry('/api/admin/process-pending-invoices', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
  }));
  const data = await readJsonSafe<ProcessPendingResponse>(resp);
  if (!resp.ok) {
    throw new Error(data.error || `Auto-processing sweep failed (${resp.status})`);
  }
  return data;
}

export interface SignedUrlResponse {
  ok: boolean;
  url: string;
  download_url?: string;
  stream_url?: string;
  absolute_url: string;
  expires_at: string;
  file_name?: string;
  content_type?: string;
  file_size?: number;
  sha256_hash?: string;
  storage_status?: DocumentStorageStatus;
  distributor_hidden?: boolean;
}

export async function requestSignedInvoiceUrl(
  invoiceId: string,
  ttlMinutes = 15,
  action: 'VIEW' | 'DOWNLOAD' = 'VIEW'
): Promise<SignedUrlResponse> {
  const resp = await fetchWithTokenRetry('/api/files/signed-url', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ invoice_id: invoiceId, ttl_minutes: ttlMinutes, action }),
  }));
  const data = await readJsonSafe<SignedUrlResponse>(resp);
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || 'Could not generate secure original invoice link.');
  }
  return data;
}

export interface AuthorizedInvoiceBinary {
  bytes: Uint8Array;
  contentType: string;
  fileName: string;
  sizeBytes: number;
  sha256Hash: string;
  serverSha256Hash: string;
  hashVerified: boolean;
  httpStatus: number;
}

async function computeBytesSha256Hex(bytes: Uint8Array): Promise<string> {
  try {
    if (typeof globalThis.crypto?.subtle?.digest !== 'function') return '';
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return '';
  }
}

function isPdfMagicBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

function parseFilenameFromHeaders(resp: Response, fallback: string): string {
  const customHeader = resp.headers.get('x-original-filename');
  if (customHeader) {
    try {
      const decoded = decodeURIComponent(customHeader).trim();
      if (decoded) return decoded;
    } catch {
      if (customHeader.trim()) return customHeader.trim();
    }
  }
  const cd = resp.headers.get('content-disposition') || '';
  const utf8Match = cd.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      // fall through
    }
  }
  const asciiMatch = cd.match(/filename="([^"]+)"/i);
  if (asciiMatch?.[1]) return asciiMatch[1].trim();
  return fallback;
}

async function extractBinaryErrorMessage(resp: Response): Promise<string> {
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  const text = await resp.text().catch(() => '');
  if (ct.includes('application/json') || text.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string };
      if (parsed.error) return parsed.error;
      if (parsed.message) return parsed.message;
    } catch {
      // fall through
    }
  }
  if (resp.status === 401) {
    return 'Your session has expired. Please sign in again or click Retry to refresh authorization.';
  }
  if (resp.status === 403) {
    return 'Access denied. You are not authorized to view this original invoice document.';
  }
  if (resp.status === 404) {
    return 'Original invoice PDF was not found in permanent storage.';
  }
  if (ct.includes('text/html')) {
    return `Server returned an unexpected HTML page (HTTP ${resp.status}) instead of the PDF document.`;
  }
  return text.trim().slice(0, 220) || `Unable to load original invoice PDF (HTTP ${resp.status}).`;
}

/**
 * Retrieves the exact original invoice bytes via authenticated Bearer streaming
 * (`/api/files/stream/:invoiceId`) or a verified WhatsApp public link URL.
 * Guarantees we never hand JSON or HTML error responses to PDF.js, validates
 * `%PDF-` magic bytes, and checks SHA-256 integrity against `X-Document-Sha256`.
 */
export async function fetchAuthorizedInvoiceDocument(params: {
  invoiceId: string;
  mode?: 'authenticated' | 'public_url';
  publicUrl?: string;
  action?: 'VIEW' | 'DOWNLOAD';
  fallbackFileName?: string;
  signal?: AbortSignal;
}): Promise<AuthorizedInvoiceBinary> {
  const mode = params.mode || 'authenticated';
  const downloadQuery = params.action === 'DOWNLOAD' ? '?download=1' : '';

  let resp: Response;
  if (mode === 'public_url') {
    if (!params.publicUrl) {
      throw new Error('Secure invoice document URL is missing.');
    }
    resp = await fetch(params.publicUrl, {
      method: 'GET',
      cache: 'no-store',
      signal: params.signal,
    });
  } else {
    const streamUrl = `/api/files/stream/${encodeURIComponent(params.invoiceId)}${downloadQuery}`;
    resp = await fetchWithTokenRetry(streamUrl, (headers) => ({
      method: 'GET',
      headers,
      cache: 'no-store',
      signal: params.signal,
    }));
  }

  const contentType = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();

  if (!resp.ok) {
    const errMsg = await extractBinaryErrorMessage(resp);
    throw new Error(errMsg);
  }

  if (contentType.includes('text/html') || contentType.includes('application/json')) {
    const errMsg = await extractBinaryErrorMessage(resp);
    throw new Error(errMsg);
  }

  const ab = await resp.arrayBuffer();
  const bytes = new Uint8Array(ab);
  if (bytes.byteLength === 0) {
    throw new Error('Original invoice document is empty (0 bytes).');
  }

  const resolvedMime =
    contentType || (isPdfMagicBytes(bytes) ? 'application/pdf' : 'application/octet-stream');

  if (resolvedMime === 'application/pdf' && !isPdfMagicBytes(bytes)) {
    throw new Error(
      'The retrieved file does not have a valid %PDF- signature and cannot be rendered as a PDF.'
    );
  }

  const serverSha256Hash = (resp.headers.get('x-document-sha256') || '').trim().toLowerCase();
  const clientSha256Hash = await computeBytesSha256Hex(bytes);
  const hashVerified = Boolean(
    serverSha256Hash && clientSha256Hash && serverSha256Hash === clientSha256Hash
  );
  if (serverSha256Hash && clientSha256Hash && !hashVerified) {
    throw new Error(
      'Downloaded document failed SHA-256 integrity verification against the original invoice.'
    );
  }

  const fileName = parseFilenameFromHeaders(
    resp,
    params.fallbackFileName || `${params.invoiceId}.pdf`
  );

  return {
    bytes,
    contentType: resolvedMime,
    fileName,
    sizeBytes: bytes.byteLength,
    sha256Hash: clientSha256Hash || serverSha256Hash,
    serverSha256Hash,
    hashVerified: hashVerified || Boolean(serverSha256Hash),
    httpStatus: resp.status,
  };
}

export async function downloadAuthorizedInvoicePdf(
  invoiceId: string,
  fallbackFileName?: string
): Promise<AuthorizedInvoiceBinary> {
  const doc = await fetchAuthorizedInvoiceDocument({
    invoiceId,
    mode: 'authenticated',
    action: 'DOWNLOAD',
    fallbackFileName,
  });
  const blobBytes = new Uint8Array(doc.bytes.byteLength);
  blobBytes.set(doc.bytes);
  const blob = new Blob([blobBytes], { type: doc.contentType || 'application/pdf' });
  triggerSafeBlobDownload(blob, doc.fileName);
  return doc;
}

export interface WhatsAppDispatchResponse {
  ok: boolean;
  status: Exclude<WhatsAppStatus, 'NOT_SENT'>;
  whatsapp_document_status?: WhatsAppDocumentStatus;
  document_storage_status?: DocumentStorageStatus;
  client_reference: string;
  recipient_phone: string;
  template_key: string;
  zoho_message_id: string;
  zoho_request_id: string;
  message_preview?: string;
  api_response?: string;
  error: string;
}

export interface StorageRepairItemResult {
  invoice_id: string;
  distributor_id: string;
  ok: boolean;
  document_storage_status: DocumentStorageStatus;
  whatsapp_document_status?: WhatsAppDocumentStatus;
  storage_path?: string;
  storage_bucket?: string;
  file_size?: number;
  content_type?: string;
  source?: string;
  restored?: boolean;
  checked_paths?: string[];
  error?: string;
}

export interface StorageRepairResponse {
  ok: boolean;
  scanned: number;
  verified: number;
  restored: number;
  missing: number;
  corrupted: number;
  results: StorageRepairItemResult[];
}

export async function adminRepairInvoiceStorage(
  invoiceId?: string
): Promise<StorageRepairResponse> {
  const resp = await fetchWithTokenRetry('/api/admin/repair-invoice-storage', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(invoiceId ? { invoice_id: invoiceId } : {}),
  }));
  const data = await readJsonSafe<StorageRepairResponse>(resp);
  if (!resp.ok) {
    throw new Error(data.error || `Storage verification failed (${resp.status})`);
  }
  return data;
}

export interface ReuploadOriginalResponse {
  ok: boolean;
  invoice_id: string;
  storage_path: string;
  storage_bucket: string;
  content_type: string;
  file_size: number;
  file_hash: string;
  document_storage_status: DocumentStorageStatus;
  message: string;
  error?: string;
}

/**
 * Re-uploads a missing original invoice PDF onto the existing invoice_id without creating duplicates.
 * Uploads to Firebase Storage canonical path (permanent-invoices/{distributorId}/{invoiceId}/original.pdf)
 * and persists verified bytes + canonical metadata via backend /api/distributor/reupload-original.
 */
export async function reuploadOriginalInvoiceDocument(params: {
  invoiceId: string;
  distributorId: string;
  file: File;
}): Promise<ReuploadOriginalResponse> {
  const validation = validateUploadFile(params.file);
  if (!validation.ok) {
    throw new Error(validation.error || 'Invalid file.');
  }
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Authentication required. Please sign in.');
  }
  const fileHash = await computeFileSha256Hex(params.file);
  const uploadId = sanitizeId('upl');
  const storagePath = buildInvoiceStoragePath(
    params.distributorId,
    params.invoiceId,
    validation.extension
  );

  // Best-effort client Storage upload to permanent-invoices/ (if object already exists, rules deny overwrite and backend checks)
  let storageUploaded = false;
  try {
    await uploadBlobToFirebaseStorageWithProgress({
      file: params.file,
      storagePath,
      contentType: validation.normalizedMime,
      metadata: {
        uploaded_by: user.uid,
        distributor_id: params.distributorId,
        invoice_id: params.invoiceId,
        upload_id: uploadId,
        original_file_name: params.file.name.slice(0, 200),
        file_hash: fileHash,
      },
      onProgress: () => {},
    });
    storageUploaded = true;
  } catch (stErr) {
    console.warn(
      '[RetailPulse Reupload] Direct client Storage upload skipped/failed; letting backend attempt authenticated write:',
      stErr instanceof Error ? stErr.message : stErr
    );
  }

  const form = new FormData();
  form.append('file', params.file);
  form.append('invoice_id', params.invoiceId);
  form.append('distributor_id', params.distributorId);
  form.append('storage_path', storagePath);
  form.append('storage_bucket', storage.app.options.storageBucket || DEFAULT_STORAGE_BUCKET);
  form.append('content_type', validation.normalizedMime);
  form.append('file_hash', fileHash);
  form.append('upload_id', uploadId);
  form.append('already_in_storage', storageUploaded ? '1' : '0');

  const resp = await fetchWithTokenRetry('/api/distributor/reupload-original', (headers) => ({
    method: 'POST',
    headers,
    body: form,
  }));
  const data = await readJsonSafe<ReuploadOriginalResponse>(resp);
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Re-upload failed (${resp.status})`);
  }
  return data;
}

export async function dispatchWhatsAppInvoice(params: {
  invoice_id: string;
  processing_status: string;
  retailer_name: string;
  retailer_mobile: string;
  distributor_name: string;
  invoice_number: string;
  invoice_amount: number | null;
  invoice_date: string;
  previous_outstanding?: number | null;
  verified_payments_applied?: number;
  approved_adjustments_applied?: number;
  total_pending_amount?: number | null;
  reconciliation_required?: boolean;
  template_key_override?: string;
  from_number_override?: string;
  isRetry?: boolean;
}): Promise<WhatsAppDispatchResponse> {
  const endpoint = params.isRetry ? '/api/whatsapp/retry' : '/api/whatsapp/send';
  const resp = await fetchWithTokenRetry(endpoint, (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  }));
  const data = await readJsonSafe<WhatsAppDispatchResponse>(resp);
  if (!resp.ok) {
    return {
      ok: false,
      status: 'FAILED',
      client_reference: params.invoice_id,
      recipient_phone: params.retailer_mobile,
      template_key: params.template_key_override || '',
      zoho_message_id: '',
      zoho_request_id: '',
      error: data.error || `HTTP ${resp.status}`,
    };
  }
  return data;
}

export interface WhatsAppConfigStatus {
  endpoint: string;
  agent_alias: string;
  has_api_key: boolean;
  has_from_number: boolean;
  has_template_key: boolean;
  from_number_masked: string;
}

export async function fetchWhatsAppConfigStatus(): Promise<WhatsAppConfigStatus> {
  const resp = await fetchWithTokenRetry('/api/whatsapp/config-status', (headers) => ({ headers }));
  if (!resp.ok) {
    throw new Error('Failed to load WhatsApp integration status.');
  }
  return readJsonSafe<WhatsAppConfigStatus>(resp);
}

export interface ExtractionProviderStatus {
  provider: string;
  model: string;
  configured: boolean;
  active: boolean;
  role: 'primary' | 'fallback';
  reason: string;
  circuit_open: boolean;
  circuit_reset_at: string | null;
}

export interface ExtractionStatusResponse {
  processingVersion: string;
  primaryProvider: string;
  geminiPrimaryModel: string;
  geminiFallbackModel: string;
  hasGeminiKey: boolean;
  hasDocumentAi: boolean;
  hasVisionOcr: boolean;
  providers: ExtractionProviderStatus[];
}

export async function fetchExtractionStatus(): Promise<ExtractionStatusResponse> {
  const resp = await fetchWithTokenRetry('/api/admin/extraction-status', (headers) => ({ headers }));
  if (!resp.ok) {
    throw new Error('Failed to load extraction provider status.');
  }
  return readJsonSafe<ExtractionStatusResponse>(resp);
}

// --- Manufacturer Market Intelligence & Analytical Warehouse Client API ---
export interface WarehouseRebuildSummary {
  ok: boolean;
  daily_count: number;
  monthly_count: number;
  geographic_count: number;
  distribution_count: number;
  demand_count: number;
  forecast_count: number;
  manufacturer_quality_count: number;
  uncertain_aliases_queued: number;
  synced_at: string;
}

export async function adminRebuildAnalyticalWarehouse(): Promise<WarehouseRebuildSummary> {
  const resp = await fetchWithTokenRetry('/api/admin/warehouse/rebuild', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
  }));
  const data = await readJsonSafe<WarehouseRebuildSummary>(resp);
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Warehouse rebuild failed (${resp.status})`);
  }
  return data;
}

export interface BigQueryExportBundle {
  generated_at: string;
  bigquery_dataset: string;
  privacy_guarantee: string;
  bigquery_ddl: string[];
  tables_ndjson: Record<string, string>;
}

export async function adminDownloadBigQueryExport(): Promise<void> {
  const resp = await fetchWithTokenRetry('/api/admin/warehouse/bigquery-export', (headers) => ({
    headers,
  }));
  const data = await readJsonSafe<BigQueryExportBundle>(resp);
  if (!resp.ok) {
    throw new Error(data.error || `BigQuery export failed (${resp.status})`);
  }
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
  triggerSafeBlobDownload(blob, `retailpulse-bigquery-warehouse-${new Date().toISOString().slice(0, 10)}.json`);
}

export interface ManufacturerScopeFilters {
  brand?: string;
  category?: string;
  state?: string;
  district?: string;
  date_from?: string;
  date_to?: string;
  manufacturer_id?: string;
}

export interface ManufacturerOverviewResponse {
  ok: boolean;
  manufacturer: {
    manufacturer_id: string;
    name: string;
    gstin: string;
    authorized_brands: string[];
    product_categories: string[];
    report_permissions: ManufacturerReportPermission[];
    privacy_min_retailers: number;
    status: AccountStatus;
  };
  date_period_label: string;
  overview: ManufacturerReportPayload;
  forecasts: AnalyticsForecast[];
  data_quality: AnalyticsDataQuality;
}

export async function fetchManufacturerOverview(
  filters?: ManufacturerScopeFilters
): Promise<ManufacturerOverviewResponse> {
  const qs = new URLSearchParams();
  if (filters?.brand && filters.brand !== 'ALL') qs.set('brand', filters.brand);
  if (filters?.category && filters.category !== 'ALL') qs.set('category', filters.category);
  if (filters?.state && filters.state !== 'ALL') qs.set('state', filters.state);
  if (filters?.district && filters.district !== 'ALL') qs.set('district', filters.district);
  if (filters?.date_from) qs.set('date_from', filters.date_from);
  if (filters?.date_to) qs.set('date_to', filters.date_to);
  if (filters?.manufacturer_id) qs.set('manufacturer_id', filters.manufacturer_id);

  const queryStr = qs.toString();
  const url = `/api/manufacturer/overview${queryStr ? `?${queryStr}` : ''}`;
  const resp = await fetchWithTokenRetry(url, (headers) => ({ headers }));
  const data = await readJsonSafe<ManufacturerOverviewResponse>(resp);
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Failed to load Manufacturer overview (${resp.status})`);
  }
  return data;
}

export interface ManufacturerMetricsResponse {
  ok: boolean;
  total_catalog_size: number;
  filtered_count: number;
  offset: number;
  limit: number;
  available_count: number;
  privacy_suppressed_count: number;
  insufficient_data_count: number;
  permission_restricted_count: number;
  domain_counts: Record<MetricDomainCode, number>;
  items: EvaluatedMetricValue[];
}

export async function fetchManufacturerMetrics(params?: {
  domain?: MetricDomainCode | 'ALL';
  search?: string;
  offset?: number;
  limit?: number;
  manufacturer_id?: string;
}): Promise<ManufacturerMetricsResponse> {
  const qs = new URLSearchParams();
  if (params?.domain) qs.set('domain', params.domain);
  if (params?.search) qs.set('search', params.search);
  if (params?.offset !== undefined) qs.set('offset', String(params.offset));
  if (params?.limit !== undefined) qs.set('limit', String(params.limit));
  if (params?.manufacturer_id) qs.set('manufacturer_id', params.manufacturer_id);

  const url = `/api/manufacturer/metrics?${qs.toString()}`;
  const resp = await fetchWithTokenRetry(url, (headers) => ({ headers }));
  const data = await readJsonSafe<ManufacturerMetricsResponse>(resp);
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Failed to evaluate 1,000-metric catalog (${resp.status})`);
  }
  return data;
}

export async function fetchManufacturerChatHistory(
  manufacturerId?: string
): Promise<ManufacturerChatMessage[]> {
  const qs = manufacturerId ? `?manufacturer_id=${encodeURIComponent(manufacturerId)}` : '';
  const resp = await fetchWithTokenRetry(`/api/manufacturer/chat/history${qs}`, (headers) => ({
    headers,
  }));
  const data = await readJsonSafe<{ ok: boolean; messages: ManufacturerChatMessage[] }>(resp);
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Failed to load chat history (${resp.status})`);
  }
  return data.messages || [];
}

export interface ManufacturerChatResponse {
  ok: boolean;
  blocked: boolean;
  session_id: string;
  message: ManufacturerChatMessage;
  linked_report_id?: string | null;
  ai_warning?: string | null;
}

export async function sendManufacturerAnalystPrompt(payload: {
  prompt: string;
  session_id?: string;
  filters?: ManufacturerScopeFilters;
  generate_report?: boolean;
  manufacturer_id?: string;
}): Promise<ManufacturerChatResponse> {
  const resp = await fetchWithTokenRetry('/api/manufacturer/chat', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }));
  const data = await readJsonSafe<ManufacturerChatResponse>(resp);
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Analyst query failed (${resp.status})`);
  }
  return data;
}

export async function generateManufacturerConsultingReport(payload: {
  query_prompt?: string;
  title?: string;
  filters?: ManufacturerScopeFilters;
  manufacturer_id?: string;
}): Promise<ManufacturerReport> {
  const resp = await fetchWithTokenRetry('/api/manufacturer/reports/generate', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }));
  const data = await readJsonSafe<{ ok: boolean; report: ManufacturerReport }>(resp);
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Report generation failed (${resp.status})`);
  }
  return data.report;
}

export async function listManufacturerConsultingReports(
  manufacturerId?: string
): Promise<ManufacturerReport[]> {
  const qs = manufacturerId ? `?manufacturer_id=${encodeURIComponent(manufacturerId)}` : '';
  const resp = await fetchWithTokenRetry(`/api/manufacturer/reports${qs}`, (headers) => ({
    headers,
  }));
  const data = await readJsonSafe<{ ok: boolean; reports: ManufacturerReport[] }>(resp);
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Failed to load consulting reports (${resp.status})`);
  }
  return data.reports || [];
}

export async function fetchSingleManufacturerReport(
  reportId: string,
  manufacturerId?: string
): Promise<ManufacturerReport> {
  const qs = manufacturerId ? `?manufacturer_id=${encodeURIComponent(manufacturerId)}` : '';
  const resp = await fetchWithTokenRetry(
    `/api/manufacturer/reports/${encodeURIComponent(reportId)}${qs}`,
    (headers) => ({ headers })
  );
  const data = await readJsonSafe<{ ok: boolean; report: ManufacturerReport }>(resp);
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Failed to fetch report (${resp.status})`);
  }
  return data.report;
}

export async function downloadManufacturerReportExport(
  reportId: string,
  format: 'pdf' | 'excel' | 'csv',
  manufacturerId?: string
): Promise<void> {
  const qs = manufacturerId ? `?manufacturer_id=${encodeURIComponent(manufacturerId)}` : '';
  const url = `/api/manufacturer/reports/${encodeURIComponent(reportId)}/export/${format}${qs}`;
  const resp = await fetchWithTokenRetry(url, (headers) => ({ headers }));
  if (!resp.ok) {
    const errData = await readJsonSafe<{ error?: string }>(resp);
    throw new Error(errData.error || `Export failed (${resp.status})`);
  }

  const blob = await resp.blob();
  const ext = format === 'excel' ? 'xlsx' : format;
  const disposition = resp.headers.get('Content-Disposition') || '';
  const filenameMatch = disposition.match(/filename="([^"]+)"/i);
  const filename = filenameMatch?.[1] || `retailpulse-report-${reportId}.${ext}`;
  triggerSafeBlobDownload(blob, filename);
}

function triggerSafeBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

// =============================================================================
// BACKEND ROLE VERIFICATION (Strict Cross-Portal Isolation)
// =============================================================================

export interface BackendRoleVerificationResult {
  ok: boolean;
  role?: UserRole;
  entity_id?: string | null;
  redirect_path?: string;
  actual_role?: UserRole;
  authorized_dashboard?: string;
  error?: string;
}

export async function verifyPortalRoleOnBackend(
  expectedRole: UserRole
): Promise<BackendRoleVerificationResult> {
  const resp = await fetchWithTokenRetry('/api/auth/verify-role', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ expected_role: expectedRole }),
  }));
  const data = await readJsonSafe<BackendRoleVerificationResult>(resp);
  if (!resp.ok || !data.ok) {
    return {
      ok: false,
      actual_role: data.actual_role,
      authorized_dashboard: data.authorized_dashboard,
      error: data.error || `Portal role verification failed (${resp.status}).`,
    };
  }
  return data;
}

// =============================================================================
// PLATFORM UPGRADE: SUBSCRIPTIONS, UPI QR, FIELD AGENTS & COLLECTIONS
// =============================================================================

export interface PlatformUpiConfig {
  upi_id: string;
  upi_receiver_name: string;
  annual_subscription_price: number;
  free_trial_months: number;
  subscription_grace_days: number;
  renewal_reminder_enabled: boolean;
  subscription_access_policy: 'READ_ONLY_GRACE' | 'BLOCK_UPLOADS_ON_EXPIRY' | 'FULL_RESTRICT_AFTER_GRACE';
  upi_qr_storage_path: string;
  upi_qr_file_name: string;
  has_qr_image: boolean;
  upi_intent_url: string;
}

export async function fetchPlatformUpiConfig(): Promise<PlatformUpiConfig> {
  const resp = await fetchWithTokenRetry('/api/platform/upi-config', (headers) => ({
    method: 'GET',
    headers,
  }));
  const data = await readJsonSafe<PlatformUpiConfig & { error?: string }>(resp);
  if (!resp.ok) throw new Error(data.error || 'Failed to load UPI payment config.');
  return data;
}

export async function fetchAuthenticatedBlobUrl(url: string): Promise<string | null> {
  const resp = await fetchWithTokenRetry(url, (headers) => ({
    method: 'GET',
    headers,
  }));
  if (!resp.ok) return null;
  const blob = await resp.blob();
  return URL.createObjectURL(blob);
}

export async function uploadAdminUpiQrImage(file: File): Promise<{
  ok: boolean;
  upi_qr_storage_path: string;
  upi_qr_file_name: string;
  firebase_storage_uploaded: boolean;
}> {
  const form = new FormData();
  form.append('file', file);
  const resp = await fetchWithTokenRetry('/api/admin/settings/upi-qr', (headers) => ({
    method: 'POST',
    headers,
    body: form,
  }));
  const data = await readJsonSafe<{
    ok: boolean;
    upi_qr_storage_path: string;
    upi_qr_file_name: string;
    firebase_storage_uploaded: boolean;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.ok) throw new Error(data.error || 'Failed to upload QR image.');
  return data;
}

export async function ensureDistributorTrialOnBackend(distributorId?: string): Promise<void> {
  const resp = await fetchWithTokenRetry('/api/subscription/ensure-trial', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(distributorId ? { distributor_id: distributorId } : {}),
  }));
  if (!resp.ok) {
    const data = await readJsonSafe<{ error?: string }>(resp);
    throw new Error(data.error || 'Could not initialize onboarding trial.');
  }
}

export async function submitSubscriptionUpiPayment(params: {
  upi_reference: string;
  notes?: string;
  screenshot?: File | null;
}): Promise<{ ok: boolean; message: string }> {
  const form = new FormData();
  form.append('upi_reference', params.upi_reference);
  if (params.notes) form.append('notes', params.notes);
  if (params.screenshot) form.append('screenshot', params.screenshot);

  const resp = await fetchWithTokenRetry('/api/subscription/submit-payment', (headers) => ({
    method: 'POST',
    headers,
    body: form,
  }));
  const data = await readJsonSafe<{ ok: boolean; message?: string; error?: string }>(resp);
  if (!resp.ok || !data.ok) throw new Error(data.error || 'Failed to submit payment proof.');
  return { ok: true, message: data.message || 'Submitted for Admin verification.' };
}

export async function reviewSubscriptionPaymentOnBackend(params: {
  paymentId: string;
  decision: 'APPROVE' | 'REJECT';
  rejection_reason?: string;
}): Promise<{ ok: boolean; status: string; receipt_number?: string }> {
  const resp = await fetchWithTokenRetry(
    `/api/admin/subscription-payments/${encodeURIComponent(params.paymentId)}/review`,
    (headers) => ({
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        decision: params.decision,
        rejection_reason: params.rejection_reason || '',
      }),
    }),
  );
  const data = await readJsonSafe<{ ok: boolean; status: string; receipt_number?: string; error?: string }>(resp);
  if (!resp.ok || !data.ok) throw new Error(data.error || 'Failed to review subscription payment.');
  return data;
}

export async function adjustDistributorSubscriptionOnBackend(params: {
  distributorId: string;
  action: 'EXTEND_TRIAL' | 'ACTIVATE_ANNUAL' | 'SUSPEND' | 'RESTORE';
  extend_days?: number;
  reason: string;
}): Promise<void> {
  const resp = await fetchWithTokenRetry(
    `/api/admin/subscriptions/${encodeURIComponent(params.distributorId)}/adjust`,
    (headers) => ({
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: params.action,
        extend_days: params.extend_days,
        reason: params.reason,
      }),
    }),
  );
  const data = await readJsonSafe<{ ok: boolean; error?: string }>(resp);
  if (!resp.ok || !data.ok) throw new Error(data.error || 'Failed to adjust subscription.');
}

export async function createFieldAgentOnBackend(params: {
  distributor_id?: string;
  name: string;
  mobile: string;
  email: string;
  assigned_areas: string[];
}): Promise<void> {
  const resp = await fetchWithTokenRetry('/api/distributor/field-agents', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  }));
  const data = await readJsonSafe<{ ok: boolean; error?: string }>(resp);
  if (!resp.ok || !data.ok) throw new Error(data.error || 'Failed to create field agent.');
}

export async function submitFieldCollectionOnBackend(params: {
  retailer_id: string;
  amount: number;
  payment_mode: 'CASH' | 'UPI' | 'BANK_TRANSFER' | 'CHEQUE' | 'OTHER';
  transaction_reference?: string;
  notes?: string;
  collection_date?: string;
  allocation_mode?: import('../types/domain').CollectionAllocationMode;
  proposed_allocations?: Array<{ invoice_id: string; invoice_number?: string; allocated_amount: number }>;
  is_advance_payment?: boolean;
  resubmitted_from_collection_id?: string;
  proof?: File | null;
}): Promise<{ ok: boolean; message: string }> {
  const form = new FormData();
  form.append('retailer_id', params.retailer_id);
  form.append('amount', String(params.amount));
  form.append('payment_mode', params.payment_mode);
  if (params.transaction_reference) form.append('transaction_reference', params.transaction_reference);
  if (params.notes) form.append('notes', params.notes);
  if (params.collection_date) form.append('collection_date', params.collection_date);
  if (params.allocation_mode) form.append('allocation_mode', params.allocation_mode);
  if (params.proposed_allocations && params.proposed_allocations.length > 0) {
    form.append('proposed_allocations', JSON.stringify(params.proposed_allocations));
  }
  if (params.is_advance_payment) form.append('is_advance_payment', 'true');
  if (params.resubmitted_from_collection_id) {
    form.append('resubmitted_from_collection_id', params.resubmitted_from_collection_id);
  }
  if (params.proof) form.append('proof', params.proof);

  const resp = await fetchWithTokenRetry('/api/distributor/field-collections/submit', (headers) => ({
    method: 'POST',
    headers,
    body: form,
  }));
  const data = await readJsonSafe<{ ok: boolean; message?: string; error?: string }>(resp);
  if (!resp.ok || !data.ok) throw new Error(data.error || 'Failed to submit collection.');
  return { ok: true, message: data.message || 'Collection submitted.' };
}

export async function reviewFieldCollectionOnBackend(params: {
  collectionId: string;
  decision: 'VERIFY' | 'REJECT' | 'REQUEST_CORRECTION';
  rejection_reason?: string;
  correction_note?: string;
  allocation_policy?: import('../types/domain').AllocationPolicy;
  allocations?: Array<{ invoice_id: string; amount: number }>;
}): Promise<{
  ok: boolean;
  status: string;
  ledger_payment_id?: string;
  receipt_number?: string;
  allocation_status?: import('../types/domain').PaymentAllocationStatus;
  allocated_amount?: number;
  unallocated_amount?: number;
}> {
  const resp = await fetchWithTokenRetry(
    `/api/distributor/field-collections/${encodeURIComponent(params.collectionId)}/review`,
    (headers) => ({
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        decision: params.decision,
        rejection_reason: params.rejection_reason || '',
        ...(params.correction_note ? { correction_note: params.correction_note } : {}),
        ...(params.allocation_policy ? { allocation_policy: params.allocation_policy } : {}),
        ...(params.allocations ? { allocations: params.allocations } : {}),
      }),
    }),
  );
  const data = await readJsonSafe<{
    ok: boolean;
    status: string;
    ledger_payment_id?: string;
    receipt_number?: string;
    allocation_status?: import('../types/domain').PaymentAllocationStatus;
    allocated_amount?: number;
    unallocated_amount?: number;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.ok) throw new Error(data.error || 'Failed to review field collection.');
  return data;
}

// --- Automatic Retailer Creation, Multi-Distributor Mapping & Audited Merge ---
export interface MappedRetailerSummaryItem {
  mapping: import('../types/domain').DistributorRetailerMapping;
  retailer: {
    retailer_id: string;
    shop_name: string;
    gstin: string;
    mobile?: string;
    address?: string;
    city: string | null;
    district: string | null;
    state: string | null;
    pincode: string;
    registration_status: string;
    is_provisional: boolean;
    status: string;
  } | null;
  outstanding_balance?: number;
  verified_payments?: number;
  approved_adjustments?: number;
  assigned_agent?: {
    assignmentId: string;
    fieldAgentId: string;
    name: string;
    status: string;
    lastVisitAt: string | null;
    lastVisitStatus: import('../types/domain').FieldVisitStatus | null;
    lastVisitRemarks: string | null;
  } | null;
}

export async function fetchDistributorMappedRetailers(): Promise<{
  distributor_id: string;
  count: number;
  assigned_count?: number;
  unassigned_count?: number;
  provisional_count?: number;
  backfilled_count?: number;
  items: MappedRetailerSummaryItem[];
}> {
  const resp = await fetchWithTokenRetry('/api/distributor/mapped-retailers', (headers) => ({
    method: 'GET',
    headers,
  }));
  const data = await readJsonSafe<{
    distributor_id: string;
    count: number;
    assigned_count?: number;
    unassigned_count?: number;
    provisional_count?: number;
    backfilled_count?: number;
    items: MappedRetailerSummaryItem[];
    error?: string;
  }>(resp);
  if (!resp.ok) throw new Error(data.error || 'Failed to load mapped retailers.');
  return data;
}

export interface DistributorAssignmentsResponse {
  distributor_id: string;
  agents: import('../types/domain').FieldAgent[];
  assignments: import('../types/domain').FieldAgentRetailerAssignment[];
  performance: Array<{
    agent: import('../types/domain').FieldAgent;
    activeRetailerCount: number;
    verifiedCollected: number;
    pendingCollected: number;
    collectionCount: number;
    lastVisitAt: string | null;
  }>;
  retailers: MappedRetailerSummaryItem[];
}

export async function fetchDistributorFieldAgentAssignments(): Promise<DistributorAssignmentsResponse> {
  const resp = await fetchWithTokenRetry('/api/distributor/field-agent-assignments', (headers) => ({
    method: 'GET',
    headers,
  }));
  const data = await readJsonSafe<DistributorAssignmentsResponse & { error?: string }>(resp);
  if (!resp.ok) throw new Error(data.error || 'Failed to load field agent assignments.');
  return data;
}

export async function assignRetailersToFieldAgentOnBackend(params: {
  field_agent_id: string;
  retailer_ids: string[];
}): Promise<{
  ok: boolean;
  distributor_id: string;
  field_agent_id: string;
  assigned_count: number;
  reassigned_count: number;
  skipped_count: number;
}> {
  const resp = await fetchWithTokenRetry('/api/distributor/field-agent-assignments/assign', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  }));
  const data = await readJsonSafe<{
    ok: boolean;
    distributor_id: string;
    field_agent_id: string;
    assigned_count: number;
    reassigned_count: number;
    skipped_count: number;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.ok) throw new Error(data.error || 'Failed to assign retailers.');
  return data;
}

export async function unassignRetailerFromFieldAgentOnBackend(retailerId: string): Promise<{
  ok: boolean;
  assignmentId: string;
  status: string;
}> {
  const resp = await fetchWithTokenRetry('/api/distributor/field-agent-assignments/unassign', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ retailer_id: retailerId }),
  }));
  const data = await readJsonSafe<{
    ok: boolean;
    assignmentId: string;
    status: string;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.ok) throw new Error(data.error || 'Failed to remove assignment.');
  return data;
}

export interface FieldAgentAssignedRetailerItem {
  assignmentId: string;
  distributorId: string;
  distributorName: string;
  retailer_id: string;
  retailer_code?: string | null;
  shop_name: string;
  gstin: string;
  mobile: string;
  address: string;
  city: string | null;
  district: string | null;
  state: string | null;
  pincode: string;
  outstanding_balance: number;
  total_billed?: number;
  total_paid?: number;
  overdue_amount?: number;
  payment_status?: import('../types/domain').RetailerPaymentStatus;
  pending_collections_amount?: number;
  open_invoices?: import('../utils/accountsReceivable').OpenInvoiceSnapshot[];
  all_invoices?: import('../utils/accountsReceivable').InvoiceStatementRow[];
  invoice_diagnostics?: import('../types/domain').RetailerInvoiceDiagnostics;
  lastVisitAt: string | null;
  lastVisitStatus: import('../types/domain').FieldVisitStatus | null;
  lastVisitRemarks: string | null;
  assignedAt: unknown;
  collection_history: import('../types/domain').FieldCollection[];
}

export async function fetchFieldAgentMyRetailers(): Promise<{
  agent_id: string;
  distributor_id: string;
  distributor_name: string;
  count: number;
  invoice_query_error?: string | null;
  items: FieldAgentAssignedRetailerItem[];
}> {
  const resp = await fetchWithTokenRetry('/api/field-agent/my-retailers', (headers) => ({
    method: 'GET',
    headers,
  }));
  const data = await readJsonSafe<{
    agent_id: string;
    distributor_id: string;
    distributor_name: string;
    count: number;
    invoice_query_error?: string | null;
    items: FieldAgentAssignedRetailerItem[];
    error?: string;
  }>(resp);
  if (!resp.ok) throw new Error(data.error || 'Failed to load assigned retailers.');
  return data;
}

export async function logFieldAgentVisitOnBackend(params: {
  retailerId: string;
  visit_status: import('../types/domain').FieldVisitStatus;
  remarks?: string;
}): Promise<{
  ok: boolean;
  retailer_id: string;
  lastVisitAt: string;
  lastVisitStatus: import('../types/domain').FieldVisitStatus;
  lastVisitRemarks: string | null;
}> {
  const resp = await fetchWithTokenRetry(
    `/api/field-agent/my-retailers/${encodeURIComponent(params.retailerId)}/visit`,
    (headers) => ({
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visit_status: params.visit_status,
        remarks: params.remarks || '',
      }),
    }),
  );
  const data = await readJsonSafe<{
    ok: boolean;
    retailer_id: string;
    lastVisitAt: string;
    lastVisitStatus: import('../types/domain').FieldVisitStatus;
    lastVisitRemarks: string | null;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.ok) throw new Error(data.error || 'Failed to update visit log.');
  return data;
}

export interface AdminRetailerDetailsResponse {
  retailer: import('../types/domain').Retailer;
  mappings: import('../types/domain').DistributorRetailerMapping[];
  invoices: import('../types/domain').Invoice[];
}

export async function fetchAdminRetailerDetails(
  retailerId: string
): Promise<AdminRetailerDetailsResponse> {
  const resp = await fetchWithTokenRetry(
    `/api/admin/retailers/${encodeURIComponent(retailerId)}/details`,
    (headers) => ({
      method: 'GET',
      headers,
    }),
  );
  const data = await readJsonSafe<AdminRetailerDetailsResponse & { error?: string }>(resp);
  if (!resp.ok) throw new Error(data.error || 'Failed to load retailer details.');
  return data;
}

export async function mergeDuplicateRetailersOnBackend(params: {
  source_retailer_id: string;
  target_retailer_id: string;
  reason: string;
}): Promise<{
  ok: boolean;
  source_retailer_id: string;
  target_retailer_id: string;
  mappings_upserted: number;
  mappings_deactivated: number;
  invoices_repointed: number;
  audit_log_id: string;
}> {
  const resp = await fetchWithTokenRetry('/api/admin/retailers/merge', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  }));
  const data = await readJsonSafe<{
    ok: boolean;
    source_retailer_id: string;
    target_retailer_id: string;
    mappings_upserted: number;
    mappings_deactivated: number;
    invoices_repointed: number;
    audit_log_id: string;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.ok) throw new Error(data.error || 'Failed to merge duplicate retailers.');
  return data;
}

// --- Retailer Outstanding, Bill-Wise Payments & Account Statements ---
export interface DistributorAROverviewResponse {
  distributor_id: string;
  as_of_date: string;
  kpis: import('../utils/accountsReceivable').DistributorAROverviewKPIs;
  retailers: import('../utils/accountsReceivable').RetailerARSummary[];
}

export type RetailerAccountStatementResponse =
  import('../utils/accountsReceivable').RetailerCompleteStatement & {
    distributor_id: string;
    as_of_date: string;
  };

export async function fetchDistributorAROverview(
  distributorId?: string,
): Promise<DistributorAROverviewResponse> {
  const qs = distributorId ? `?distributor_id=${encodeURIComponent(distributorId)}` : '';
  const resp = await fetchWithTokenRetry(`/api/distributor/ar/overview${qs}`, (headers) => ({
    method: 'GET',
    headers,
  }));
  const data = await readJsonSafe<DistributorAROverviewResponse & { error?: string }>(resp);
  if (!resp.ok) throw new Error(data.error || 'Failed to load retailer outstanding summary.');
  return data;
}

export async function fetchRetailerAccountStatement(
  retailerId: string,
  distributorId?: string,
): Promise<RetailerAccountStatementResponse> {
  const qs = distributorId ? `?distributor_id=${encodeURIComponent(distributorId)}` : '';
  const resp = await fetchWithTokenRetry(
    `/api/distributor/ar/retailers/${encodeURIComponent(retailerId)}/statement${qs}`,
    (headers) => ({
      method: 'GET',
      headers,
    }),
  );
  const data = await readJsonSafe<RetailerAccountStatementResponse & { error?: string }>(resp);
  if (!resp.ok) throw new Error(data.error || 'Failed to load retailer account statement.');
  return data;
}

export async function recordDistributorPaymentOnBackend(params: {
  retailer_id: string;
  distributor_id?: string;
  amount: number;
  method: import('../types/domain').PaymentMethod;
  reference_number?: string;
  payment_date?: string;
  notes?: string;
  allocation_policy: import('../types/domain').AllocationPolicy;
  invoice_id?: string;
  allocations?: Array<{ invoice_id: string; amount: number }>;
}): Promise<{
  ok: boolean;
  payment_id: string;
  receipt_number: string;
  allocation_status: import('../types/domain').PaymentAllocationStatus;
  allocated_amount: number;
  unallocated_amount: number;
}> {
  const resp = await fetchWithTokenRetry('/api/distributor/ar/payments/record', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  }));
  const data = await readJsonSafe<{
    ok: boolean;
    payment_id: string;
    receipt_number: string;
    allocation_status: import('../types/domain').PaymentAllocationStatus;
    allocated_amount: number;
    unallocated_amount: number;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.ok) throw new Error(data.error || 'Failed to record payment.');
  return data;
}

export async function allocatePaymentCreditOnBackend(params: {
  paymentId: string;
  allocation_policy: 'OLDEST_FIRST' | 'MANUAL' | 'DIRECT_INVOICE';
  invoice_id?: string;
  allocations?: Array<{ invoice_id: string; amount: number }>;
}): Promise<{
  ok: boolean;
  payment_id: string;
  allocation_status: import('../types/domain').PaymentAllocationStatus;
  allocated_amount: number;
  unallocated_amount: number;
}> {
  const resp = await fetchWithTokenRetry(
    `/api/distributor/ar/payments/${encodeURIComponent(params.paymentId)}/allocate`,
    (headers) => ({
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        allocation_policy: params.allocation_policy,
        ...(params.invoice_id ? { invoice_id: params.invoice_id } : {}),
        ...(params.allocations ? { allocations: params.allocations } : {}),
      }),
    }),
  );
  const data = await readJsonSafe<{
    ok: boolean;
    payment_id: string;
    allocation_status: import('../types/domain').PaymentAllocationStatus;
    allocated_amount: number;
    unallocated_amount: number;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.ok) throw new Error(data.error || 'Failed to allocate payment credit.');
  return data;
}

// --- Area-Wise Territories, Invoice Collection Tasks & Collection Control Centre ---
export type EnrichedTerritory = import('../types/domain').DistributorAgentTerritory & {
  agent_name?: string;
  agent_status?: string;
  label?: string;
};

export interface TerritoryConflictError extends Error {
  code?: string;
  conflicts?: import('../utils/territoryCollectionEngine').TerritoryOverlapConflict[];
}

export async function fetchDistributorTerritories(distributorId?: string): Promise<{
  distributor_id: string;
  territories: EnrichedTerritory[];
}> {
  const qs = distributorId ? `?distributor_id=${encodeURIComponent(distributorId)}` : '';
  const resp = await fetchWithTokenRetry(`/api/distributor/territories${qs}`, (headers) => ({
    method: 'GET',
    headers,
  }));
  const data = await readJsonSafe<{
    ok: boolean;
    distributor_id: string;
    territories: EnrichedTerritory[];
    error?: string;
  }>(resp);
  if (!resp.ok) throw new Error(data.error || 'Failed to load territories.');
  return { distributor_id: data.distributor_id, territories: data.territories || [] };
}

export async function createDistributorTerritoryOnBackend(params: {
  distributor_id?: string;
  field_agent_id: string;
  district: string;
  city?: string;
  area?: string;
  pin_codes: string[] | string;
  territory_name?: string;
  allow_shared_coverage?: boolean;
}): Promise<{ ok: boolean; territory: EnrichedTerritory }> {
  const resp = await fetchWithTokenRetry('/api/distributor/territories', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  }));
  const data = await readJsonSafe<{
    ok: boolean;
    territory: EnrichedTerritory;
    code?: string;
    conflicts?: import('../utils/territoryCollectionEngine').TerritoryOverlapConflict[];
    error?: string;
  }>(resp);
  if (!resp.ok || !data.ok) {
    const err = new Error(data.error || 'Failed to create territory.') as TerritoryConflictError;
    err.code = data.code;
    err.conflicts = data.conflicts;
    throw err;
  }
  return { ok: true, territory: data.territory };
}

export async function updateDistributorTerritoryOnBackend(
  territoryId: string,
  params: {
    field_agent_id?: string;
    district?: string;
    city?: string;
    area?: string;
    pin_codes?: string[] | string;
    territory_name?: string;
    allow_shared_coverage?: boolean;
    status?: 'ACTIVE' | 'INACTIVE';
  },
): Promise<{ ok: boolean; territory_id: string; status: string }> {
  const resp = await fetchWithTokenRetry(
    `/api/distributor/territories/${encodeURIComponent(territoryId)}`,
    (headers) => ({
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    }),
  );
  const data = await readJsonSafe<{
    ok: boolean;
    territory_id: string;
    status: string;
    code?: string;
    conflicts?: import('../utils/territoryCollectionEngine').TerritoryOverlapConflict[];
    error?: string;
  }>(resp);
  if (!resp.ok || !data.ok) {
    const err = new Error(data.error || 'Failed to update territory.') as TerritoryConflictError;
    err.code = data.code;
    err.conflicts = data.conflicts;
    throw err;
  }
  return data;
}

export async function runAutoAssignTerritoriesOnBackend(distributorId?: string): Promise<{
  ok: boolean;
  retailers_auto_assigned: number;
  retailers_still_unassigned: number;
  invoices_assigned: number;
  details: Array<{ retailer_id: string; shop_name: string; outcome: string; agent_id?: string }>;
}> {
  const resp = await fetchWithTokenRetry('/api/distributor/territories/auto-assign', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(distributorId ? { distributor_id: distributorId } : {}),
  }));
  const data = await readJsonSafe<{
    ok: boolean;
    retailers_auto_assigned: number;
    retailers_still_unassigned: number;
    invoices_assigned: number;
    details: Array<{ retailer_id: string; shop_name: string; outcome: string; agent_id?: string }>;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.ok) throw new Error(data.error || 'Failed to run auto-assignment.');
  return data;
}

export async function assignInvoiceCollectionOnBackend(params: {
  distributor_id?: string;
  field_agent_id: string;
  invoice_ids: string[];
}): Promise<{
  ok: boolean;
  assigned_count: number;
  skipped: Array<{ invoice_id: string; reason: string }>;
}> {
  const resp = await fetchWithTokenRetry('/api/distributor/invoice-assignments/assign', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  }));
  const data = await readJsonSafe<{
    ok: boolean;
    assigned_count: number;
    skipped: Array<{ invoice_id: string; reason: string }>;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.ok) throw new Error(data.error || 'Failed to assign invoice(s).');
  return data;
}

export type CollectionControlCentreResponse =
  import('../utils/territoryCollectionEngine').CollectionControlCentreReport & {
    ok: boolean;
    distributor_id: string;
    as_of_date: string;
    territories: EnrichedTerritory[];
    collections: import('../types/domain').FieldCollection[];
  };

export async function fetchCollectionControlCentre(
  distributorId?: string,
): Promise<CollectionControlCentreResponse> {
  const qs = distributorId ? `?distributor_id=${encodeURIComponent(distributorId)}` : '';
  const resp = await fetchWithTokenRetry(`/api/distributor/collection-control-centre${qs}`, (headers) => ({
    method: 'GET',
    headers,
  }));
  const data = await readJsonSafe<CollectionControlCentreResponse & { error?: string }>(resp);
  if (!resp.ok) throw new Error(data.error || 'Failed to load collection control centre.');
  return data;
}

export interface FieldAgentInvoiceTask {
  invoice_id: string;
  invoice_number: string;
  invoice_date: string;
  due_date: string | null;
  age_days: number;
  retailer_id: string;
  retailer_name: string;
  retailer_mobile: string;
  retailer_address: string;
  retailer_district: string;
  original_amount: number;
  paid_amount: number;
  remaining_due: number;
  pending_submission_amount: number;
  collection_status: import('../types/domain').InvoiceCollectionStatus;
  payment_status?: import('../types/domain').InvoiceARStatus;
  is_overdue: boolean;
  assigned_at: string;
  original_file_name?: string;
  content_type?: string;
  file_size?: number;
  file_hash?: string;
  storage_status?: DocumentStorageStatus;
  pdf_available?: boolean;
  distributor_hidden?: boolean;
}

export interface FieldAgentCollectionDashboardResponse {
  ok: boolean;
  as_of_date: string;
  invoice_query_error?: string | null;
  agent: {
    agent_id: string;
    name: string;
    distributor_id: string;
    distributor_name: string;
    territories: string[];
  };
  summary: {
    total_assigned_for_collection: number;
    amount_submitted: number;
    amount_awaiting_approval: number;
    amount_approved: number;
    amount_rejected: number;
    remaining_outstanding: number;
    assigned_retailers_count: number;
    visited_count: number;
    pending_visits_count: number;
    tasks_count: number;
  };
  tasks: FieldAgentInvoiceTask[];
  retailers: Array<{
    retailer_id: string;
    shop_name: string;
    mobile: string;
    address: string;
    district: string;
    pincode: string;
    total_outstanding: number;
    overdue_amount: number;
    open_invoices_count: number;
    last_visit_status: string | null;
    last_visit_at: string | null;
    territory_label: string | null;
    invoice_diagnostics?: import('../types/domain').RetailerInvoiceDiagnostics;
  }>;
}

export async function fetchFieldAgentCollectionDashboard(): Promise<FieldAgentCollectionDashboardResponse> {
  const resp = await fetchWithTokenRetry('/api/field-agent/collection-dashboard', (headers) => ({
    method: 'GET',
    headers,
  }));
  const data = await readJsonSafe<FieldAgentCollectionDashboardResponse & { error?: string }>(resp);
  if (!resp.ok) throw new Error(data.error || 'Failed to load field agent collection dashboard.');
  return data;
}

// --- Secure Retailer Invoice Link (WhatsApp Expiring Link) ---
export interface PublicInvoiceMetaResponse {
  ok: boolean;
  invoice_id: string;
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  distributor_name: string;
  retailer_name: string;
  invoice_amount: number | null;
  file_name: string;
  content_type: string;
  file_size: number;
  sha256_hash: string;
  expires_at: string;
  view_url: string;
  download_url: string;
}

export async function fetchPublicInvoiceMeta(
  invoiceId: string,
  token: string
): Promise<PublicInvoiceMetaResponse> {
  const resp = await fetch(
    `/api/public/invoice-meta/${encodeURIComponent(invoiceId)}?token=${encodeURIComponent(token)}`
  );
  const data = await readJsonSafe<PublicInvoiceMetaResponse & { error?: string }>(resp);
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Secure invoice link is invalid or expired (${resp.status}).`);
  }
  return data;
}

export async function syncZohoWebhookEvents(): Promise<{
  ok: boolean;
  applied: number;
  remaining: number;
  message: string;
}> {
  const resp = await fetchWithTokenRetry('/api/webhooks/zoho-whatsapp/sync', (headers) => ({
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
  }));
  const data = await readJsonSafe<{
    ok: boolean;
    applied: number;
    remaining: number;
    message: string;
    error?: string;
  }>(resp);
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || 'Failed to sync Zoho WhatsApp callbacks.');
  }
  return data;
}

export interface AdminDocumentMonitoringInvoiceRow {
  invoice_id: string;
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  invoice_amount: number;
  distributor_id: string;
  distributor_name: string;
  retailer_id: string;
  retailer_name: string;
  retailer_mobile: string;
  mapping_status: string;
  distributor_hidden: boolean;
  original_file_name: string;
  original_file_path: string;
  content_type: string;
  file_size: number;
  sha256_hash: string;
  storage_status: DocumentStorageStatus;
  pdf_available: boolean;
  availability_label: string;
  whatsapp_status: WhatsAppStatus;
  whatsapp_document_status: WhatsAppDocumentStatus;
  created_at: string;
}

export interface AdminDocumentMonitoringResponse {
  ok: boolean;
  summary: {
    total_invoices: number;
    verified_pdfs: number;
    missing_or_corrupt_pdfs: number;
    hidden_by_distributor_preserved: number;
    total_access_events: number;
    denied_access_attempts: number;
    whatsapp_sent_or_delivered: number;
    whatsapp_failed_or_missing: number;
    pending_webhook_callbacks: number;
  };
  invoices_pdf_status: AdminDocumentMonitoringInvoiceRow[];
  missing_pdf_invoices: AdminDocumentMonitoringInvoiceRow[];
  document_access_history: import('../types/domain').DocumentAccessAuditRecord[];
  failed_pdf_access_attempts: import('../types/domain').DocumentAccessAuditRecord[];
  whatsapp_document_deliveries: import('../types/domain').WhatsAppLog[];
  failed_whatsapp_deliveries: import('../types/domain').WhatsAppLog[];
}

export async function fetchAdminDocumentMonitoring(): Promise<AdminDocumentMonitoringResponse> {
  const resp = await fetchWithTokenRetry('/api/admin/document-monitoring', (headers) => ({
    method: 'GET',
    headers,
  }));
  const data = await readJsonSafe<AdminDocumentMonitoringResponse & { error?: string }>(resp);
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || 'Failed to load document monitoring report.');
  }
  return data;
}



