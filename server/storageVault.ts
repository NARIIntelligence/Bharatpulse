import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DocumentStorageStatus, Invoice } from '../src/types/domain.ts';
import {
  DEFAULT_STORAGE_BUCKET,
  MAX_UPLOAD_SIZE_BYTES,
  buildCandidateStoragePaths,
  inferMimeFromPathOrName,
  isValidInvoiceStoragePath,
} from '../src/utils/uploadHelpers.ts';

export interface VaultDocumentMetadata {
  invoice_id: string;
  distributor_id: string;
  uploaded_by: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  file_hash: string;
  storage_path: string;
  storage_bucket?: string;
  upload_id?: string;
  created_at: string;
  invoice_number?: string;
  invoice_date?: string;
  due_date?: string;
  distributor_name?: string;
  retailer_name?: string;
  invoice_amount?: number;
  original_file_name?: string;
}

export interface StorageObjectMetadata {
  name: string;
  bucket: string;
  contentType: string;
  size: number;
  updated?: string;
  metadata?: Record<string, string>;
}

export interface VerifiedOriginalDocument {
  ok: true;
  buffer: Buffer;
  filePath: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  fileHash: string;
  storagePath: string;
  storageBucket: string;
  source: 'LOCAL_VAULT' | 'FIREBASE_STORAGE' | 'FIREBASE_STORAGE_LEGACY';
  restoredFromLegacy: boolean;
  metadata: VaultDocumentMetadata;
  checkedPaths: string[];
}

export interface MissingOriginalDocument {
  ok: false;
  status: Extract<DocumentStorageStatus, 'MISSING' | 'CORRUPTED'>;
  error: string;
  permissionDenied: boolean;
  checkedPaths: string[];
}

export type OriginalDocumentRetrievalResult = VerifiedOriginalDocument | MissingOriginalDocument;

export function isLikelyValidPdfBuffer(buffer: Buffer): boolean {
  if (!buffer || buffer.length < 5) return false;
  return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
}

export function sha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function sanitizePdfAttachmentName(rawName: string | undefined, invoiceNumber: string, invoiceId: string): string {
  const candidate = String(rawName || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 96);
  if (candidate && candidate.toLowerCase().endsWith('.pdf') && candidate.length >= 5) {
    return candidate;
  }
  const safeInvNo = String(invoiceNumber || invoiceId || 'invoice')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 48);
  return `${safeInvNo || invoiceId}.pdf`;
}

export interface ZohoAttachmentPayloadResult {
  ok: true;
  payload: {
    from: string;
    to: string;
    agent_alias: string;
    template_key: string;
    merge_info: Record<string, string>;
    client_reference: string;
    attachments: Array<{
      mime_type: 'application/pdf';
      name: string;
      content: string;
    }>;
  };
  attachmentName: string;
  attachmentBytes: number;
}

export interface ZohoAttachmentPayloadError {
  ok: false;
  blocked: true;
  reason: 'MISSING_DOCUMENT' | 'INVALID_MIME' | 'INVALID_PDF_HEADER' | 'EMPTY_DOCUMENT' | 'FILE_TOO_LARGE';
  error: string;
}

/**
 * Builds a Zoho CPaaS v1.1 WhatsApp template payload with the ORIGINAL invoice PDF
 * attached inline as Base64 (no public Firebase URL required).
 * Refuses to build a text-only payload if the original PDF is missing, non-PDF, empty, or corrupted.
 */
export function buildZohoWhatsAppPayloadWithPdf(params: {
  from: string;
  to: string;
  agentAlias: string;
  templateKey: string;
  mergeInfo: Record<string, string>;
  clientReference: string;
  invoiceNumber: string;
  attachment?: {
    buffer: Buffer;
    mimeType: string;
    fileName?: string;
    expectedHash?: string;
  } | null;
}): ZohoAttachmentPayloadResult | ZohoAttachmentPayloadError {
  const att = params.attachment;
  if (!att || !att.buffer) {
    return {
      ok: false,
      blocked: true,
      reason: 'MISSING_DOCUMENT',
      error: `Original invoice PDF missing for ${params.clientReference}. WhatsApp dispatch blocked (never sends a summary without the original PDF).`,
    };
  }
  if (att.buffer.length <= 0) {
    return {
      ok: false,
      blocked: true,
      reason: 'EMPTY_DOCUMENT',
      error: `Original invoice PDF is empty (0 bytes) for ${params.clientReference}. WhatsApp dispatch blocked.`,
    };
  }
  if (att.buffer.length > MAX_UPLOAD_SIZE_BYTES) {
    return {
      ok: false,
      blocked: true,
      reason: 'FILE_TOO_LARGE',
      error: `Original invoice PDF exceeds 15 MB limit (${att.buffer.length} bytes). WhatsApp dispatch blocked.`,
    };
  }
  const normalizedMime = String(att.mimeType || '').trim().toLowerCase();
  if (normalizedMime !== 'application/pdf') {
    return {
      ok: false,
      blocked: true,
      reason: 'INVALID_MIME',
      error: `Original invoice file MIME type is "${normalizedMime || 'unknown'}" instead of application/pdf. Convert/re-upload the original PDF before WhatsApp delivery.`,
    };
  }
  if (!isLikelyValidPdfBuffer(att.buffer)) {
    return {
      ok: false,
      blocked: true,
      reason: 'INVALID_PDF_HEADER',
      error: `Original invoice file failed %PDF- signature verification for ${params.clientReference}. WhatsApp dispatch blocked.`,
    };
  }

  const attachmentName = sanitizePdfAttachmentName(
    att.fileName,
    params.invoiceNumber,
    params.clientReference
  );

  return {
    ok: true,
    attachmentName,
    attachmentBytes: att.buffer.length,
    payload: {
      from: params.from,
      to: params.to,
      agent_alias: params.agentAlias,
      template_key: params.templateKey,
      merge_info: params.mergeInfo,
      client_reference: params.clientReference,
      attachments: [
        {
          mime_type: 'application/pdf',
          name: attachmentName,
          content: att.buffer.toString('base64'),
        },
      ],
    },
  };
}

function storageObjectUrl(bucket: string, objectPath: string): string {
  return `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectPath)}`;
}

let cachedAdcToken: { token: string; expiresAtMs: number } | null = null;

/**
 * Fetches an Application Default Credentials (ADC) OAuth access token from the
 * Cloud Run / GCE Metadata Server when running in GCP. Fails gracefully (returns null)
 * in local/dev environments where the metadata server is unavailable.
 * Used ONLY after backend RBAC or HMAC verification has already authorized the request.
 */
export async function fetchGcpMetadataAccessToken(): Promise<string | null> {
  const now = Date.now();
  if (cachedAdcToken && cachedAdcToken.expiresAtMs - 60_000 > now) {
    return cachedAdcToken.token;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1800);
  try {
    const resp = await fetch(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      {
        method: 'GET',
        headers: { 'Metadata-Flavor': 'Google' },
        signal: controller.signal,
      }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) return null;
    cachedAdcToken = {
      token: data.access_token,
      expiresAtMs: now + Math.max(120, Number(data.expires_in) || 1800) * 1000,
    };
    return cachedAdcToken.token;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function fsStorageGetMetadata(
  bucket: string,
  objectPath: string,
  idToken: string
): Promise<{ ok: true; metadata: StorageObjectMetadata } | { ok: false; status: number; error: string }> {
  const cleanBucket = String(bucket || DEFAULT_STORAGE_BUCKET).trim();
  const cleanPath = String(objectPath || '').trim().replace(/^\/+/, '');
  const resp = await fetch(storageObjectUrl(cleanBucket, cleanPath), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    return {
      ok: false,
      status: resp.status,
      error: `Storage metadata HTTP ${resp.status}: ${text.slice(0, 220)}`,
    };
  }
  const data = (await resp.json()) as {
    name?: string;
    bucket?: string;
    contentType?: string;
    size?: string | number;
    updated?: string;
    metadata?: Record<string, string>;
  };
  return {
    ok: true,
    metadata: {
      name: data.name || cleanPath,
      bucket: data.bucket || cleanBucket,
      contentType: data.contentType || inferMimeFromPathOrName(cleanPath),
      size: Number(data.size) || 0,
      updated: data.updated,
      metadata: data.metadata,
    },
  };
}

export async function fsStorageDownloadBuffer(
  bucket: string,
  objectPath: string,
  idToken: string
): Promise<
  | { ok: true; buffer: Buffer; contentType: string; sizeBytes: number }
  | { ok: false; status: number; error: string }
> {
  const cleanBucket = String(bucket || DEFAULT_STORAGE_BUCKET).trim();
  const cleanPath = String(objectPath || '').trim().replace(/^\/+/, '');
  const resp = await fetch(`${storageObjectUrl(cleanBucket, cleanPath)}?alt=media`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    return {
      ok: false,
      status: resp.status,
      error: `Storage download HTTP ${resp.status}: ${text.slice(0, 220)}`,
    };
  }
  const ab = await resp.arrayBuffer();
  const buffer = Buffer.from(ab);
  return {
    ok: true,
    buffer,
    contentType:
      resp.headers.get('content-type')?.split(';')[0]?.trim() ||
      inferMimeFromPathOrName(cleanPath),
    sizeBytes: buffer.length,
  };
}

export function buildStorageMultipartBody(params: {
  objectPath: string;
  contentType: string;
  buffer: Buffer;
  customMetadata?: Record<string, string>;
  boundary?: string;
}): { boundary: string; contentTypeHeader: string; body: Buffer } {
  const boundary =
    params.boundary || `rp_boundary_${crypto.randomBytes(12).toString('hex')}`;
  const metadataPayload: {
    name: string;
    contentType: string;
    metadata?: Record<string, string>;
  } = {
    name: params.objectPath,
    contentType: params.contentType || 'application/pdf',
  };
  if (params.customMetadata && Object.keys(params.customMetadata).length > 0) {
    metadataPayload.metadata = params.customMetadata;
  }

  const preamble = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadataPayload)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${metadataPayload.contentType}\r\n\r\n`,
    'utf8'
  );
  const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return {
    boundary,
    contentTypeHeader: `multipart/related; boundary=${boundary}`,
    body: Buffer.concat([preamble, params.buffer, epilogue]),
  };
}

export async function fsStorageUploadBuffer(params: {
  bucket: string;
  objectPath: string;
  buffer: Buffer;
  contentType: string;
  customMetadata?: Record<string, string>;
  idToken: string;
}): Promise<{ ok: true; metadata: StorageObjectMetadata } | { ok: false; status: number; error: string }> {
  const cleanBucket = String(params.bucket || DEFAULT_STORAGE_BUCKET).trim();
  const cleanPath = String(params.objectPath || '').trim().replace(/^\/+/, '');
  const contentType = params.contentType || 'application/pdf';
  const hasMetadata = Boolean(
    params.customMetadata && Object.keys(params.customMetadata).length > 0
  );

  const url = hasMetadata
    ? `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(cleanBucket)}/o?uploadType=multipart&name=${encodeURIComponent(cleanPath)}`
    : `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(cleanBucket)}/o?uploadType=media&name=${encodeURIComponent(cleanPath)}`;

  const multipart = hasMetadata
    ? buildStorageMultipartBody({
        objectPath: cleanPath,
        contentType,
        buffer: params.buffer,
        customMetadata: params.customMetadata,
      })
    : null;

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.idToken}`,
      'Content-Type': multipart ? multipart.contentTypeHeader : contentType,
    },
    body: new Uint8Array(multipart ? multipart.body : params.buffer),
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    return {
      ok: false,
      status: resp.status,
      error: `Storage upload HTTP ${resp.status}: ${text.slice(0, 240)}`,
    };
  }
  const data = (await resp.json()) as {
    name?: string;
    bucket?: string;
    contentType?: string;
    size?: string | number;
    updated?: string;
    metadata?: Record<string, string>;
  };
  return {
    ok: true,
    metadata: {
      name: data.name || cleanPath,
      bucket: data.bucket || cleanBucket,
      contentType: data.contentType || params.contentType,
      size: Number(data.size) || params.buffer.length,
      updated: data.updated,
      metadata: data.metadata || params.customMetadata,
    },
  };
}

export function cacheVerifiedVaultDocument(
  resolveVaultDir: (invoiceId: string) => string,
  metadata: VaultDocumentMetadata,
  buffer: Buffer
): { filePath: string; metaPath: string } {
  const dir = resolveVaultDir(metadata.invoice_id);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.resolve(dir, metadata.file_name);
  if (!filePath.startsWith(dir + path.sep)) {
    throw new Error('Invalid vault filename.');
  }
  fs.writeFileSync(filePath, buffer);
  const metaPath = path.join(dir, 'metadata.json');
  fs.writeFileSync(metaPath, JSON.stringify(metadata, null, 2), 'utf8');
  return { filePath, metaPath };
}

/**
 * Retrieves and verifies the original distributor invoice file from:
 * 1. Local verified `.vault/invoices/{invoiceId}/` cache (only if non-empty & SHA-256 matches when known).
 * 2. Firebase Storage exact stored path (`storage_path`, `original_file_path`).
 * 3. Canonical `permanent-invoices/{distributorId}/{invoiceId}/original.{ext}`.
 * 4. Legacy `invoices/{distributorId}/{invoiceId}/original.{ext}` fallback for historical repair.
 *
 * NEVER fabricates or substitutes a missing file.
 */
export async function retrieveOriginalInvoiceDocument(params: {
  resolveVaultDir: (invoiceId: string) => string;
  invoice: Pick<
    Invoice,
    | 'invoice_id'
    | 'distributor_id'
    | 'original_file_path'
    | 'storage_path'
    | 'storage_bucket'
    | 'original_file_name'
    | 'original_file_mime'
    | 'content_type'
    | 'file_hash'
    | 'upload_id'
  > & { created_by?: string };
  idToken?: string;
  defaultBucket?: string;
  skipLocalCache?: boolean;
  /**
   * When true, if caller idToken is absent (e.g., HMAC-verified retailer secure link)
   * or hits Storage 401/403 (e.g., authorized field agent whose ID token lacks Storage rules access),
   * attempts read via Cloud Run ADC service account token AFTER backend RBAC has already verified access.
   */
  allowAdcFallback?: boolean;
}): Promise<OriginalDocumentRetrievalResult> {
  const { invoice, resolveVaultDir, idToken, allowAdcFallback } = params;
  const bucket = String(invoice.storage_bucket || params.defaultBucket || DEFAULT_STORAGE_BUCKET).trim();
  const expectedHash = String(invoice.file_hash || '').trim().toLowerCase();
  const checkedPaths: string[] = [];
  let sawPermissionDenied = false;
  let corruptError = '';

  const validateBytes = (
    buffer: Buffer,
    mimeType: string
  ): { ok: true; hash: string } | { ok: false; error: string } => {
    if (!buffer || buffer.length <= 0) {
      return { ok: false, error: 'Retrieved document is empty (0 bytes).' };
    }
    if (mimeType.toLowerCase() === 'application/pdf' && !isLikelyValidPdfBuffer(buffer)) {
      return { ok: false, error: 'Retrieved PDF failed %PDF- signature check.' };
    }
    const actualHash = sha256Hex(buffer);
    if (expectedHash && expectedHash.length === 64 && actualHash !== expectedHash) {
      return {
        ok: false,
        error: `SHA-256 mismatch (expected ${expectedHash.slice(0, 12)}…, got ${actualHash.slice(0, 12)}…).`,
      };
    }
    return { ok: true, hash: actualHash };
  };

  // 1. Check local cache first (fast path; validates size, PDF header, and SHA-256)
  if (!params.skipLocalCache) {
    try {
      const dir = resolveVaultDir(invoice.invoice_id);
      const metaPath = path.join(dir, 'metadata.json');
      checkedPaths.push(`vault:${invoice.invoice_id}/metadata.json`);
      if (fs.existsSync(metaPath)) {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as VaultDocumentMetadata;
        const localFilePath = path.resolve(dir, meta.file_name);
        if (localFilePath.startsWith(dir + path.sep) && fs.existsSync(localFilePath)) {
          const buf = fs.readFileSync(localFilePath);
          const mime = meta.mime_type || inferMimeFromPathOrName(meta.file_name);
          const check = validateBytes(buf, mime);
          if (check.ok) {
            return {
              ok: true,
              buffer: buf,
              filePath: localFilePath,
              fileName: meta.file_name,
              mimeType: mime,
              sizeBytes: buf.length,
              fileHash: check.hash,
              storagePath: meta.storage_path || invoice.storage_path || invoice.original_file_path,
              storageBucket: meta.storage_bucket || bucket,
              source: 'LOCAL_VAULT',
              restoredFromLegacy: false,
              metadata: {
                ...meta,
                size_bytes: buf.length,
                file_hash: check.hash,
                storage_bucket: meta.storage_bucket || bucket,
              },
              checkedPaths,
            };
          } else {
            corruptError = check.error;
          }
        }
      }
    } catch (localErr) {
      corruptError =
        localErr instanceof Error ? localErr.message.slice(0, 160) : 'Local vault read error.';
    }
  }

  // 2. Check Firebase Storage using caller's verified Firebase ID token (Starter Tier compatible),
  //    or Cloud Run ADC token ONLY when allowAdcFallback is explicitly enabled by an already-authorized route.
  const candidates = buildCandidateStoragePaths(invoice);
  let adcToken: string | null | undefined;
  const tryStorageWithToken = async (
    bearerToken: string,
    tokenLabel: 'id_token' | 'adc'
  ): Promise<VerifiedOriginalDocument | null> => {
    for (const candidatePath of candidates) {
      if (!isValidInvoiceStoragePath(candidatePath, invoice.distributor_id, invoice.invoice_id)) {
        continue;
      }
      checkedPaths.push(
        tokenLabel === 'adc'
          ? `gs://${bucket}/${candidatePath} (adc)`
          : `gs://${bucket}/${candidatePath}`
      );

      const dl = await fsStorageDownloadBuffer(bucket, candidatePath, bearerToken);
      if (!dl.ok) {
        if (dl.status === 401 || dl.status === 403) {
          sawPermissionDenied = true;
        }
        continue;
      }

      const mime =
        dl.contentType ||
        invoice.content_type ||
        invoice.original_file_mime ||
        inferMimeFromPathOrName(candidatePath);
      const check = validateBytes(dl.buffer, mime);
      if (!check.ok) {
        corruptError = `${candidatePath}: ${check.error}`;
        continue;
      }

      const ext = path.extname(candidatePath) || '.pdf';
      const canonicalFileName = `original${ext.toLowerCase()}`;
      const metadata: VaultDocumentMetadata = {
        invoice_id: invoice.invoice_id,
        distributor_id: invoice.distributor_id,
        uploaded_by: invoice.created_by || 'storage_sync',
        file_name: canonicalFileName,
        mime_type: mime,
        size_bytes: dl.buffer.length,
        file_hash: check.hash,
        storage_path: candidatePath,
        storage_bucket: bucket,
        upload_id: invoice.upload_id,
        created_at: new Date().toISOString(),
      };

      const { filePath } = cacheVerifiedVaultDocument(resolveVaultDir, metadata, dl.buffer);
      const isLegacy = candidatePath.startsWith('invoices/');
      return {
        ok: true,
        buffer: dl.buffer,
        filePath,
        fileName: canonicalFileName,
        mimeType: mime,
        sizeBytes: dl.buffer.length,
        fileHash: check.hash,
        storagePath: candidatePath,
        storageBucket: bucket,
        source: isLegacy ? 'FIREBASE_STORAGE_LEGACY' : 'FIREBASE_STORAGE',
        restoredFromLegacy: isLegacy,
        metadata,
        checkedPaths,
      };
    }
    return null;
  };

  if (idToken) {
    const found = await tryStorageWithToken(idToken, 'id_token');
    if (found) return found;
  } else {
    checkedPaths.push('firebase_storage:skipped_no_id_token');
  }

  if (allowAdcFallback && (sawPermissionDenied || !idToken)) {
    adcToken = await fetchGcpMetadataAccessToken();
    if (adcToken) {
      const priorDenied = sawPermissionDenied;
      sawPermissionDenied = false;
      const foundViaAdc = await tryStorageWithToken(adcToken, 'adc');
      if (foundViaAdc) return foundViaAdc;
      if (!sawPermissionDenied) sawPermissionDenied = priorDenied;
    } else {
      checkedPaths.push('firebase_storage:adc_unavailable');
    }
  }

  if (corruptError && !sawPermissionDenied) {
    return {
      ok: false,
      status: 'CORRUPTED',
      error: `Original invoice document integrity check failed (${invoice.invoice_id}): ${corruptError}`,
      permissionDenied: false,
      checkedPaths,
    };
  }

  if (sawPermissionDenied) {
    return {
      ok: false,
      status: 'MISSING',
      error: `Firebase Storage denied read access for ${invoice.invoice_id} (bucket: ${bucket}). Publish the updated storage.rules in Firebase Console so authenticated Admins/uploaders can read permanent-invoices/ and legacy invoices/ objects.`,
      permissionDenied: true,
      checkedPaths,
    };
  }

  return {
    ok: false,
    status: 'MISSING',
    error: `Original invoice document not found in permanent vault or Firebase Storage (${invoice.invoice_id}). Checked ${checkedPaths.length} location(s). Ask the distributor to re-upload the original PDF.`,
    permissionDenied: false,
    checkedPaths,
  };
}
