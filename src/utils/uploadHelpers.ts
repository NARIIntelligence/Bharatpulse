// Pure upload validation, canonical permanent storage path, error mapping, and recovery helpers.
// Safe to import in both browser React code, Express backend, and Node.js unit tests.

export const MAX_UPLOAD_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB

export const PERMANENT_INVOICE_PREFIX = 'permanent-invoices';
export const LEGACY_INVOICE_PREFIX = 'invoices';
export const DEFAULT_STORAGE_BUCKET = 'dawrfaege.firebasestorage.app';

export const CORE_ACCEPT_ATTRIBUTE =
  'application/pdf,image/jpeg,image/png,image/webp,application/xml,text/xml,.pdf,.jpg,.jpeg,.png,.webp,.xml';

export const ALLOWED_UPLOAD_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/xml',
  'text/xml',
]);

const MIME_TO_EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/xml': 'xml',
  'text/xml': 'xml',
};

const EXT_TO_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  xml: 'application/xml',
};

const SAFE_SEGMENT_RE = /^[a-zA-Z0-9_-]{4,128}$/;
const ALLOWED_EXTS = new Set(['pdf', 'jpg', 'jpeg', 'png', 'webp', 'xml']);

export interface UploadValidationResult {
  ok: boolean;
  normalizedMime: string;
  extension: string;
  error?: string;
}

export function extractFileExtension(fileName: string): string {
  const parts = String(fileName || '').trim().toLowerCase().split('.');
  if (parts.length < 2) return '';
  return parts[parts.length - 1] || '';
}

export function inferMimeFromPathOrName(filePathOrName: string, fallback = 'application/pdf'): string {
  const ext = extractFileExtension(filePathOrName);
  return EXT_TO_MIME[ext] || fallback;
}

export function validateUploadFile(file: {
  name: string;
  type: string;
  size: number;
}): UploadValidationResult {
  const name = String(file.name || '').trim();
  const rawMime = String(file.type || '').trim().toLowerCase();
  const ext = extractFileExtension(name);

  if (!file.size || file.size <= 0) {
    return {
      ok: false,
      normalizedMime: '',
      extension: '',
      error: 'The selected file is empty (0 bytes). Please choose a valid invoice PDF or image.',
    };
  }

  if (file.size > MAX_UPLOAD_SIZE_BYTES) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(2);
    return {
      ok: false,
      normalizedMime: '',
      extension: '',
      error: `File is too large (${sizeMb} MB). Maximum allowed size is 15 MB.`,
    };
  }

  let normalizedMime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  if (!ALLOWED_UPLOAD_MIME_TYPES.has(normalizedMime)) {
    // Some mobile browsers leave MIME blank or send application/octet-stream for PDFs.
    if ((normalizedMime === '' || normalizedMime === 'application/octet-stream') && EXT_TO_MIME[ext]) {
      normalizedMime = EXT_TO_MIME[ext];
    } else {
      return {
        ok: false,
        normalizedMime: '',
        extension: '',
        error: `Invalid file type (${rawMime || `.${ext || 'unknown'}`}). Allowed formats: PDF, JPG, PNG, WebP, or Tally XML.`,
      };
    }
  }

  const extension = MIME_TO_EXT[normalizedMime] || (EXT_TO_MIME[ext] ? ext : '');
  if (!extension) {
    return {
      ok: false,
      normalizedMime: '',
      extension: '',
      error: 'Could not determine a valid file extension. Allowed formats: PDF, JPG, PNG, WebP, or Tally XML.',
    };
  }

  // Always normalize .jpeg to .jpg so storage paths strictly satisfy rules
  const canonicalExt = extension === 'jpeg' ? 'jpg' : extension;
  return {
    ok: true,
    normalizedMime,
    extension: canonicalExt,
  };
}

function buildPrefixedStoragePath(
  prefix: string,
  distributorId: string,
  invoiceId: string,
  extension: string
): string {
  const safeDist = String(distributorId || '').trim();
  const safeInv = String(invoiceId || '').trim();
  const safeExt = String(extension || 'pdf').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!SAFE_SEGMENT_RE.test(safeDist)) {
    throw new Error('Invalid distributor ID for invoice storage path.');
  }
  if (!SAFE_SEGMENT_RE.test(safeInv)) {
    throw new Error('Invalid invoice ID for invoice storage path.');
  }
  if (!ALLOWED_EXTS.has(safeExt)) {
    throw new Error(`Unsupported storage file extension: ${safeExt}`);
  }
  const canonicalExt = safeExt === 'jpeg' ? 'jpg' : safeExt;
  return `${prefix}/${safeDist}/${safeInv}/original.${canonicalExt}`;
}

/**
 * Single source of truth for canonical permanent invoice storage path:
 * permanent-invoices/{distributorId}/{invoiceId}/original.{ext}
 */
export function buildInvoiceStoragePath(
  distributorId: string,
  invoiceId: string,
  extension = 'pdf'
): string {
  return buildPrefixedStoragePath(PERMANENT_INVOICE_PREFIX, distributorId, invoiceId, extension);
}

/**
 * Legacy read/repair path builder for historical uploads stored prior to permanent-invoices/ migration.
 * Do NOT use for new uploads.
 */
export function buildLegacyInvoiceStoragePath(
  distributorId: string,
  invoiceId: string,
  extension = 'pdf'
): string {
  return buildPrefixedStoragePath(LEGACY_INVOICE_PREFIX, distributorId, invoiceId, extension);
}

/**
 * Validates that a Storage object path belongs strictly to the expected distributor + invoice
 * under either the canonical permanent-invoices/ prefix or legacy invoices/ prefix.
 */
export function isValidInvoiceStoragePath(
  storagePath: string,
  distributorId: string,
  invoiceId: string
): boolean {
  const normalized = String(storagePath || '').trim().replace(/^\/+/, '');
  if (!normalized || normalized.includes('..') || normalized.includes('//')) return false;
  const parts = normalized.split('/');
  if (parts.length !== 4) return false;
  const [prefix, dist, inv, fileName] = parts;
  if (prefix !== PERMANENT_INVOICE_PREFIX && prefix !== LEGACY_INVOICE_PREFIX) return false;
  if (dist !== String(distributorId || '').trim()) return false;
  if (inv !== String(invoiceId || '').trim()) return false;
  return /^original\.(pdf|jpg|jpeg|png|webp|xml)$/i.test(fileName);
}

/**
 * Builds a deduplicated, prioritized list of Firebase Storage paths to check when retrieving
 * an invoice's original document (canonical stored path first, then legacy fallback).
 */
export function buildCandidateStoragePaths(inv: {
  invoice_id: string;
  distributor_id: string;
  storage_path?: string;
  original_file_path?: string;
  original_file_name?: string;
  original_file_mime?: string;
  content_type?: string;
}): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (p?: string) => {
    const clean = String(p || '').trim().replace(/^\/+/, '');
    if (!clean || clean.includes('..') || seen.has(clean)) return;
    if (!isValidInvoiceStoragePath(clean, inv.distributor_id, inv.invoice_id)) return;
    seen.add(clean);
    out.push(clean);
  };

  // 1. Exact persisted paths from Firestore
  add(inv.storage_path);
  add(inv.original_file_path);

  // 2. Determine expected extension from stored metadata
  const mime = String(inv.content_type || inv.original_file_mime || '').trim().toLowerCase();
  const extCandidates = new Set<string>();
  if (mime && MIME_TO_EXT[mime]) extCandidates.add(MIME_TO_EXT[mime]);
  const storedExt = extractFileExtension(inv.storage_path || inv.original_file_path || '');
  if (ALLOWED_EXTS.has(storedExt)) extCandidates.add(storedExt === 'jpeg' ? 'jpg' : storedExt);
  const nameExt = extractFileExtension(inv.original_file_name || '');
  if (ALLOWED_EXTS.has(nameExt)) extCandidates.add(nameExt === 'jpeg' ? 'jpg' : nameExt);
  if (extCandidates.size === 0) extCandidates.add('pdf');

  // 3. Canonical permanent-invoices/ and legacy invoices/ paths
  for (const ext of extCandidates) {
    try {
      add(buildInvoiceStoragePath(inv.distributor_id, inv.invoice_id, ext));
    } catch {
      // ignore invalid ids
    }
  }
  for (const ext of extCandidates) {
    try {
      add(buildLegacyInvoiceStoragePath(inv.distributor_id, inv.invoice_id, ext));
    } catch {
      // ignore invalid ids
    }
  }

  return out;
}

export interface MappedUploadError {
  code: string;
  message: string;
  retryable: boolean;
}

export function mapFirebaseUploadError(err: unknown): MappedUploadError {
  const rawObj = (err && typeof err === 'object' ? err : {}) as {
    code?: unknown;
    message?: unknown;
    name?: unknown;
  };
  const code = typeof rawObj.code === 'string' ? rawObj.code : '';
  const rawMsg =
    typeof rawObj.message === 'string'
      ? rawObj.message
      : err instanceof Error
      ? err.message
      : String(err || 'Unknown upload error');
  const lower = rawMsg.toLowerCase();

  if (code === 'storage/unauthorized') {
    return {
      code,
      message:
        'Firebase Storage permission denied. Verify you are signed in with a verified email and that storage.rules for permanent-invoices/{distributorId}/{invoiceId}/original.pdf are published in Firebase Console.',
      retryable: false,
    };
  }

  if (code === 'permission-denied' || lower.includes('permission-denied') || lower.includes('missing or insufficient permissions')) {
    return {
      code: code || 'permission-denied',
      message:
        'Firestore permission denied while saving the invoice record. Verify you are signed in with an active verified distributor account and that firestore.rules are deployed.',
      retryable: true,
    };
  }

  if (code === 'storage/unauthenticated' || code === 'unauthenticated' || lower.includes('expired') || lower.includes('authentication required')) {
    return {
      code: code || 'unauthenticated',
      message: 'Your login session expired or is unauthorized. Please sign out, sign back in, and retry the upload.',
      retryable: true,
    };
  }

  if (code === 'storage/bucket-not-found' || lower.includes('bucket-not-found') || lower.includes('no such bucket')) {
    return {
      code: code || 'storage/bucket-not-found',
      message:
        'Firebase Storage bucket was not found. Verify Firebase Storage is enabled for this project and storageBucket matches dawrfaege.firebasestorage.app.',
      retryable: false,
    };
  }

  if (code === 'storage/object-not-found' || lower.includes('object-not-found')) {
    return {
      code: code || 'storage/object-not-found',
      message:
        'Original invoice file was not found in Firebase Storage after upload verification. Please retry the upload.',
      retryable: true,
    };
  }

  if (code === 'storage/quota-exceeded' || lower.includes('quota-exceeded') || lower.includes('quota exceeded')) {
    return {
      code: code || 'storage/quota-exceeded',
      message: 'Firebase Storage quota exceeded. Contact the platform administrator to free space or upgrade the Storage plan.',
      retryable: false,
    };
  }

  if (code === 'storage/retry-limit-exceeded' || code === 'upload-timeout' || lower.includes('timed out') || lower.includes('timeout')) {
    return {
      code: code || 'upload-timeout',
      message: 'Upload timed out while transferring the file. Check your internet connection and click Retry Upload.',
      retryable: true,
    };
  }

  if (code === 'storage/canceled' || lower.includes('canceled') || lower.includes('cancelled')) {
    return {
      code: code || 'storage/canceled',
      message: 'Upload was canceled before completion. Click Retry Upload to try again.',
      retryable: true,
    };
  }

  if (code === 'storage/invalid-argument' || code === 'storage/invalid-checksum') {
    return {
      code,
      message: `Upload rejected by Firebase Storage (${code}). Ensure the file is a valid PDF, JPG, PNG, WebP, or XML under 15 MB.`,
      retryable: true,
    };
  }

  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('network error') || lower.includes('offline') || lower.includes('cors')) {
    return {
      code: code || 'network-error',
      message: 'Network or CORS error while uploading to Firebase Storage. Verify connectivity and Storage bucket CORS configuration, then retry.',
      retryable: true,
    };
  }

  if (code === 'resource-exhausted') {
    return {
      code,
      message: 'Database write quota temporarily exceeded while saving the invoice record. Your uploaded PDF is preserved for recovery — retry shortly.',
      retryable: true,
    };
  }

  return {
    code: code || 'upload-error',
    message: rawMsg || 'Upload failed unexpectedly. Please retry.',
    retryable: true,
  };
}

export async function computeFileSha256Hex(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

// --- Idempotent Pending Recovery Queue (Protects Uploaded PDFs When Firestore Write Fails) ---
export interface PendingUploadRecovery {
  invoice_id: string;
  distributor_id: string;
  distributor_name: string;
  original_file_path: string;
  storage_path?: string;
  storage_bucket?: string;
  original_file_name: string;
  original_file_mime: string;
  content_type?: string;
  file_hash: string;
  size_bytes: number;
  file_size?: number;
  upload_id?: string;
  uploaded_by: string;
  uploaded_at: string;
  last_error?: string;
}

const RECOVERY_STORAGE_KEY = 'retailpulse_pending_invoice_uploads_v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadPendingUploadRecoveries(
  distributorId?: string,
  storageImpl: StorageLike | null = getDefaultStorage()
): PendingUploadRecovery[] {
  if (!storageImpl) return [];
  try {
    const raw = storageImpl.getItem(RECOVERY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(
      (item): item is PendingUploadRecovery =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as PendingUploadRecovery).invoice_id === 'string' &&
        typeof (item as PendingUploadRecovery).original_file_path === 'string' &&
        typeof (item as PendingUploadRecovery).distributor_id === 'string'
    );
    return distributorId ? valid.filter((r) => r.distributor_id === distributorId) : valid;
  } catch {
    return [];
  }
}

export function savePendingUploadRecovery(
  entry: PendingUploadRecovery,
  storageImpl: StorageLike | null = getDefaultStorage()
): void {
  if (!storageImpl) return;
  try {
    const existing = loadPendingUploadRecoveries(undefined, storageImpl);
    const deduped = existing.filter((r) => r.invoice_id !== entry.invoice_id);
    deduped.unshift(entry);
    storageImpl.setItem(RECOVERY_STORAGE_KEY, JSON.stringify(deduped.slice(0, 50)));
  } catch {
    // Ignore localStorage quota/privacy errors
  }
}

export function removePendingUploadRecovery(
  invoiceId: string,
  storageImpl: StorageLike | null = getDefaultStorage()
): void {
  if (!storageImpl) return;
  try {
    const existing = loadPendingUploadRecoveries(undefined, storageImpl);
    const next = existing.filter((r) => r.invoice_id !== invoiceId);
    storageImpl.setItem(RECOVERY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore localStorage errors
  }
}
