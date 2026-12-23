import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import multer from 'multer';
import { registerAccountsReceivableRoutes } from './server/arRoutes.ts';
import {
  autoAssignRetailerAndInvoiceAfterProcessing,
  registerTerritoryCollectionRoutes,
} from './server/territoryCollectionRoutes.ts';
import { parseTallyXml } from './src/utils/tallyXmlParser.ts';
import {
  buildDeterministicJobId,
  buildDeterministicRetailerId,
  buildIdempotencyKey,
  buildMappingId,
  buildProvisionalRetailerDraft,
  buildUpdatedMappingRecord,
  buildWhatsAppNotificationPayload,
  calculatePendingBalance,
  computeRetryBackoffMs,
  detectDuplicatesAndFraud,
  detectDocumentType,
  isValidVerifiedIndianMobile,
  matchRetailer,
  normalizeIndianPhone,
  sanitizeId,
  validateInvoiceExtraction,
  validateSellerDistributorMatch,
} from './src/utils/invoiceLogic.ts';
import type {
  CreditAdjustment,
  Distributor,
  DistributorRetailerMapping,
  DocumentAccessAuditRecord,
  DocumentStorageStatus,
  DocumentType,
  ExtractedInvoiceData,
  FieldAgent,
  FieldAgentRetailerAssignment,
  Invoice,
  InvoiceCollectionAssignment,
  InvoiceProcessingJob,
  Manufacturer,
  MappingOutcome,
  MappingStatus,
  PaymentRecord,
  PendingBalanceBreakdown,
  PipelineStage,
  Retailer,
  SystemSetting,
  UserProfile,
  UserRole,
  WhatsAppDocumentStatus,
  WhatsAppLog,
  WhatsAppStatus,
} from './src/types/domain.ts';
import {
  ALL_USER_ROLES,
  evaluatePortalAccess,
  getDashboardPathForRole,
} from './src/utils/portalAuth.ts';
import {
  fsCommitSetDoc,
  fsCommitUpdateDoc,
  fsGetDoc,
  fsGetRawDoc,
  fsRunQuery,
  toFsValue,
  type FsConfig,
  type FsDocument,
  type FsValue,
} from './server/firestoreRest.ts';
import { diagnoseRawInvoiceRuleMismatch } from './server/invoiceDiagnostics.ts';
import {
  extractInvoiceWithFallback,
  getConfiguredProviders,
  getProcessingVersion,
  type ExtractionAttemptRecord,
} from './server/extractionEngine.ts';

import {
  buildZohoWhatsAppPayloadWithPdf,
  cacheVerifiedVaultDocument,
  fsStorageUploadBuffer,
  isLikelyValidPdfBuffer,
  retrieveOriginalInvoiceDocument,
  sha256Hex,
  type VaultDocumentMetadata,
} from './server/storageVault.ts';
import {
  applyDocumentCorsHeaders,
  deriveStableSigningSecret,
  streamVerifiedDocumentResponse,
} from './server/pdfDelivery.ts';
import {
  DEFAULT_STORAGE_BUCKET,
  buildInvoiceStoragePath,
  isValidInvoiceStoragePath,
} from './src/utils/uploadHelpers.ts';
import {
  rebuildAnalyticalWarehouseOnBackend,
  registerManufacturerIntelligenceRoutes,
} from './server/manufacturerRoutes.ts';
import { registerPlatformUpgradeRoutes } from './server/upgradeRoutes.ts';
import {
  createFirestoreRetailerStore,
  registerRetailerRoutes,
  resolveCreateAndMapRetailer,
} from './server/retailerRoutes.ts';
import {
  normalizeZohoWebhookStatus,
  shouldApplyWhatsAppStatusUpdate,
} from './src/utils/platformUpgrade.ts';
import {
  deriveInvoicePdfAvailability,
  evaluateInvoicePdfAccessPolicy,
  shouldBlockDuplicateWhatsAppDispatch,
} from './src/utils/invoicePdfWorkflow.ts';

function readCliArg(flag: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === flag && args[i + 1]) return args[i + 1];
    if (args[i]?.startsWith(`${flag}=`)) return args[i].slice(flag.length + 1);
  }
  return undefined;
}

const resolvedPortRaw = readCliArg('--port') ?? process.env.PORT ?? '3000';
const parsedPort = Number.parseInt(resolvedPortRaw, 10);
const PORT = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3000;
const HOST = readCliArg('--host') || '0.0.0.0';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = fs.existsSync(path.resolve(MODULE_DIR, 'firebase-applet-config.json'))
  ? MODULE_DIR
  : process.cwd();

function resolveWritableVaultRoot(): string {
  const preferred = path.resolve(ROOT_DIR, '.vault', 'invoices');
  try {
    fs.mkdirSync(preferred, { recursive: true });
    return preferred;
  } catch (err) {
    const fallback = path.join(os.tmpdir(), 'retailpulse-vault', 'invoices');
    fs.mkdirSync(fallback, { recursive: true });
    console.warn(
      `[RetailPulse Server] Falling back to tmp vault directory (${fallback}):`,
      err instanceof Error ? err.message : String(err)
    );
    return fallback;
  }
}

const VAULT_ROOT = resolveWritableVaultRoot();

const firebaseConfigPath = path.resolve(ROOT_DIR, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8')) as {
  projectId: string;
  appId?: string;
  firestoreDatabaseId: string;
  storageBucket?: string;
};
const STORAGE_BUCKET = firebaseConfig.storageBucket || DEFAULT_STORAGE_BUCKET;

const fsCfg: FsConfig = {
  projectId: firebaseConfig.projectId,
  databaseId: firebaseConfig.firestoreDatabaseId,
};

const SIGNING_SECRET = deriveStableSigningSecret({
  envSecret: process.env.INVOICE_SIGNING_SECRET,
  projectId: firebaseConfig.projectId,
  firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
  appId: firebaseConfig.appId,
});

const ZOHO_CPAA_ENDPOINT = 'https://cpaas.zoho.in/v1.1/whatsapp';
const DEFAULT_ZOHO_AGENT_ALIAS = '52ca8721cdd52c64';

// --- Firebase ID Token Verification (RS256 via Google Public X.509 Certs) ---
interface VerifiedAuthUser {
  uid: string;
  email: string;
  email_verified: boolean;
  name?: string;
}

interface AuthedRequest extends Request {
  authUser?: VerifiedAuthUser;
  rawIdToken?: string;
}

let cachedCerts: Record<string, string> = {};
let certsExpireAt = 0;

async function getGooglePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (now < certsExpireAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!resp.ok) {
    throw new Error(`Failed to fetch Firebase public signing keys (${resp.status}).`);
  }
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Number.parseInt(maxAgeMatch[1], 10) : 3600;
  cachedCerts = (await resp.json()) as Record<string, string>;
  certsExpireAt = now + maxAgeSec * 1000;
  return cachedCerts;
}

function decodeBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

async function verifyFirebaseIdToken(token: string): Promise<VerifiedAuthUser> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(decodeBase64Url(headerB64).toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token algorithm or missing key ID.');
  }

  const certs = await getGooglePublicCerts();
  const cert = certs[header.kid];
  if (!cert) {
    throw new Error('Signing certificate not found for Firebase ID token.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const validSig = verifier.verify(cert, decodeBase64Url(sigB64));
  if (!validSig) {
    throw new Error('Invalid Firebase ID token signature.');
  }

  const payload = JSON.parse(decodeBase64Url(payloadB64).toString('utf8')) as {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${firebaseConfig.projectId}`;
  if (payload.aud !== firebaseConfig.projectId) {
    throw new Error('Firebase ID token audience mismatch.');
  }
  if (payload.iss !== expectedIssuer) {
    throw new Error('Firebase ID token issuer mismatch.');
  }
  if (!payload.sub || payload.sub.length > 128) {
    throw new Error('Firebase ID token subject missing.');
  }
  if (!payload.exp || payload.exp <= nowSec) {
    throw new Error('Firebase ID token has expired.');
  }
  if (!payload.email_verified || !payload.email) {
    throw new Error('Verified email address is required.');
  }

  return {
    uid: payload.sub,
    email: payload.email.toLowerCase(),
    email_verified: true,
    name: payload.name,
  };
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Authorization Bearer token.' });
    return;
  }
  try {
    const token = header.slice('Bearer '.length).trim();
    req.authUser = await verifyFirebaseIdToken(token);
    req.rawIdToken = token;
    next();
  } catch (err) {
    res.status(401).json({
      error: err instanceof Error ? err.message : 'Invalid authentication token.',
    });
  }
}

// --- Sliding-Window Rate Limiter ---
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function rateLimit(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = `${req.ip || 'unknown'}:${req.path}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    bucket.count += 1;
    if (bucket.count > maxRequests) {
      res.status(429).json({ error: 'Rate limit exceeded. Please retry shortly.' });
      return;
    }
    next();
  };
}

// --- Safe Vault File Path Helpers (Path Traversal Protected) ---
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{4,128}$/;

function resolveVaultDir(invoiceId: string): string {
  if (!SAFE_ID_REGEX.test(invoiceId)) {
    throw new Error('Invalid invoice ID format.');
  }
  const target = path.resolve(VAULT_ROOT, invoiceId);
  if (!target.startsWith(VAULT_ROOT + path.sep)) {
    throw new Error('Path traversal attempt blocked.');
  }
  return target;
}

function sanitizeFileName(rawName: string): string {
  const base = path.basename(rawName || 'invoice.pdf');
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  return cleaned || 'invoice.pdf';
}

interface VaultMetadata {
  invoice_id: string;
  distributor_id: string;
  uploaded_by: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  file_hash: string;
  storage_path: string;
  created_at: string;
}

function signDownloadParams(invoiceId: string, expiresAtSec: number): string {
  return crypto
    .createHmac('sha256', SIGNING_SECRET)
    .update(`${invoiceId}:${expiresAtSec}`)
    .digest('hex');
}

function verifyDownloadSignature(invoiceId: string, expiresAtSec: number, sig: string): boolean {
  if (!Number.isFinite(expiresAtSec) || expiresAtSec < Math.floor(Date.now() / 1000)) {
    return false;
  }
  const expected = signDownloadParams(invoiceId, expiresAtSec);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

// --- Expiring HMAC-Signed Secure Retailer Invoice Link (No Firebase Creds / Storage Paths Exposed) ---
interface RetailerInvoiceTokenPayload {
  v: 1;
  invoiceId: string;
  retailerId: string;
  distributorId: string;
  exp: number;
  invoiceNumber?: string;
  invoiceDate?: string;
  dueDate?: string;
  distributorName?: string;
  retailerName?: string;
  invoiceAmount?: number;
}

function signRetailerInvoiceToken(params: {
  invoiceId: string;
  retailerId: string;
  distributorId: string;
  ttlHours?: number;
  invoiceNumber?: string;
  invoiceDate?: string;
  dueDate?: string;
  distributorName?: string;
  retailerName?: string;
  invoiceAmount?: number;
}): { token: string; expiresAtIso: string } {
  const ttlSec = Math.max(3600, Math.min(30 * 24 * 3600, Math.round((params.ttlHours || 168) * 3600)));
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const payload: RetailerInvoiceTokenPayload = {
    v: 1,
    invoiceId: params.invoiceId,
    retailerId: params.retailerId,
    distributorId: params.distributorId,
    exp,
    invoiceNumber: params.invoiceNumber ? params.invoiceNumber.slice(0, 64) : undefined,
    invoiceDate: params.invoiceDate ? params.invoiceDate.slice(0, 32) : undefined,
    dueDate: params.dueDate ? params.dueDate.slice(0, 32) : undefined,
    distributorName: params.distributorName ? params.distributorName.slice(0, 100) : undefined,
    retailerName: params.retailerName ? params.retailerName.slice(0, 100) : undefined,
    invoiceAmount:
      typeof params.invoiceAmount === 'number' && Number.isFinite(params.invoiceAmount)
        ? Math.round(params.invoiceAmount * 100) / 100
        : undefined,
  };
  const bodyB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const macB64 = crypto
    .createHmac('sha256', SIGNING_SECRET)
    .update(`retailer-invoice:${bodyB64}`)
    .digest('base64url');
  return {
    token: `${bodyB64}.${macB64}`,
    expiresAtIso: new Date(exp * 1000).toISOString(),
  };
}

function verifyRetailerInvoiceToken(
  rawToken: string,
  expectedInvoiceId?: string
): { ok: true; payload: RetailerInvoiceTokenPayload } | { ok: false; reason: string } {
  const clean = String(rawToken || '').trim();
  const dot = clean.indexOf('.');
  if (dot <= 0 || dot >= clean.length - 1) {
    return { ok: false, reason: 'Malformed secure invoice token.' };
  }
  const bodyB64 = clean.slice(0, dot);
  const sigB64 = clean.slice(dot + 1);
  const expectedMac = crypto
    .createHmac('sha256', SIGNING_SECRET)
    .update(`retailer-invoice:${bodyB64}`)
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expBuf = Buffer.from(expectedMac, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, reason: 'Invalid secure invoice signature.' };
  }

  try {
    const parsed = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8')) as RetailerInvoiceTokenPayload;
    if (!parsed || parsed.v !== 1 || !SAFE_ID_REGEX.test(String(parsed.invoiceId || ''))) {
      return { ok: false, reason: 'Invalid secure invoice payload.' };
    }
    if (!Number.isFinite(parsed.exp) || parsed.exp < Math.floor(Date.now() / 1000)) {
      return { ok: false, reason: 'This secure invoice link has expired.' };
    }
    if (expectedInvoiceId && parsed.invoiceId !== expectedInvoiceId) {
      return { ok: false, reason: 'Secure invoice token does not match the requested invoice.' };
    }
    return { ok: true, payload: parsed };
  } catch {
    return { ok: false, reason: 'Corrupted secure invoice payload.' };
  }
}

// --- Document Access Audit Buffer (Granted + Denied + Missing Events for Admin Monitoring) ---
const documentAccessAuditBuffer: DocumentAccessAuditRecord[] = [];

async function recordInvoiceDocumentAccess(params: {
  invoiceId: string;
  distributorId?: string;
  retailerId?: string;
  actorUid: string;
  actorRole: string;
  actorEmail?: string;
  action: DocumentAccessAuditRecord['action'];
  outcome: DocumentAccessAuditRecord['outcome'];
  reason: string;
  idToken?: string;
}): Promise<void> {
  const entry: DocumentAccessAuditRecord = {
    access_id: sanitizeId('docacc'),
    invoice_id: params.invoiceId,
    distributor_id: params.distributorId || '',
    retailer_id: params.retailerId || '',
    actor_uid: params.actorUid,
    actor_role: params.actorRole,
    actor_email: params.actorEmail,
    action: params.action,
    outcome: params.outcome,
    reason: params.reason.slice(0, 400),
    created_at: new Date().toISOString(),
  };
  documentAccessAuditBuffer.push(entry);
  if (documentAccessAuditBuffer.length > 500) {
    documentAccessAuditBuffer.shift();
  }

  // Persist to Firestore invoice_events whenever caller holds an authenticated token allowed to write events
  if (
    params.idToken &&
    params.distributorId &&
    ['admin', 'distributor', 'field_agent'].includes(params.actorRole)
  ) {
    const eventType =
      params.outcome === 'DENIED'
        ? 'PDF_ACCESS_DENIED'
        : params.outcome === 'MISSING_DOCUMENT'
          ? 'PDF_DOCUMENT_MISSING'
          : params.action === 'DOWNLOAD'
            ? 'PDF_DOWNLOADED'
            : 'PDF_VIEWED';
    await logBackendInvoiceEvent(params.idToken, {
      invoiceId: params.invoiceId,
      distributorId: params.distributorId,
      retailerId: params.retailerId || '',
      eventType,
      description: `[${params.outcome}] ${params.action} by ${params.actorRole} (${params.actorEmail || params.actorUid}): ${params.reason}`.slice(
        0,
        480
      ),
      actorUid: params.actorUid,
      actorRole: params.actorRole,
    }).catch(() => {});
  }
}

function updateVaultSummaryMetadata(
  invoiceId: string,
  summary: Partial<
    Pick<
      VaultDocumentMetadata,
      | 'invoice_number'
      | 'invoice_date'
      | 'due_date'
      | 'distributor_name'
      | 'retailer_name'
      | 'invoice_amount'
      | 'original_file_name'
    >
  >
): void {
  try {
    const dir = resolveVaultDir(invoiceId);
    const metaPath = path.join(dir, 'metadata.json');
    if (!fs.existsSync(metaPath)) return;
    const existing = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as VaultDocumentMetadata;
    const merged: VaultDocumentMetadata = {
      ...existing,
      invoice_number: summary.invoice_number || existing.invoice_number,
      invoice_date: summary.invoice_date || existing.invoice_date,
      due_date: summary.due_date ?? existing.due_date,
      distributor_name: summary.distributor_name || existing.distributor_name,
      retailer_name: summary.retailer_name || existing.retailer_name,
      invoice_amount:
        typeof summary.invoice_amount === 'number' && Number.isFinite(summary.invoice_amount)
          ? summary.invoice_amount
          : existing.invoice_amount,
    };
    fs.writeFileSync(metaPath, JSON.stringify(merged, null, 2), 'utf8');
  } catch {
    // Non-fatal metadata enrichment
  }
}

// --- Multer Upload Config ---
const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'application/xml',
  'text/xml',
]);

const EXT_TO_CANONICAL_EXT = new Map<string, string>([
  ['.pdf', 'pdf'],
  ['.jpg', 'jpg'],
  ['.jpeg', 'jpg'],
  ['.png', 'png'],
  ['.webp', 'webp'],
  ['.xml', 'xml'],
]);

const MIME_TO_CANONICAL_EXT = new Map<string, string>([
  ['application/pdf', 'pdf'],
  ['image/jpeg', 'jpg'],
  ['image/jpg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
  ['application/xml', 'xml'],
  ['text/xml', 'xml'],
]);

function resolveCanonicalExt(mimeType: string, originalName: string): string {
  const mime = String(mimeType || '').trim().toLowerCase();
  const byMime = MIME_TO_CANONICAL_EXT.get(mime);
  if (byMime) return byMime;
  const ext = path.extname(originalName || '').toLowerCase();
  return EXT_TO_CANONICAL_EXT.get(ext) || 'pdf';
}

function isLikelyValidPdf(buffer: Buffer): boolean {
  return isLikelyValidPdfBuffer(buffer);
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = String(file.mimetype || '').trim().toLowerCase();
    if (ALLOWED_MIME_TYPES.has(mime) || EXT_TO_CANONICAL_EXT.has(ext)) {
      cb(null, true);
    } else {
      const err = new Error(
        `Unsupported file format (${mime || ext || 'unknown'}). Upload PDF, JPG, PNG, WebP, or Tally XML.`
      ) as Error & { statusCode?: number };
      err.statusCode = 400;
      cb(err);
    }
  },
});

// Extraction providers, structured schema, and quota circuit breaker live in ./server/extractionEngine.ts

// --- Shared Zoho CPaaS WhatsApp Dispatch Helper (Original PDF Required via Base64 Attachment) ---
async function sendZohoWhatsApp(params: {
  invoiceId: string;
  distributorId?: string;
  retailerId?: string;
  processingStatus: string;
  retailerName: string;
  retailerMobile: string;
  distributorName: string;
  invoiceNumber: string;
  invoiceAmount: number;
  invoiceDate: string;
  dueDate?: string;
  storagePath?: string;
  balance: PendingBalanceBreakdown;
  baseUrl: string;
  templateKeyOverride?: string;
  fromNumberOverride?: string;
  attachment?: {
    buffer: Buffer;
    mimeType: string;
    fileName?: string;
    expectedHash?: string;
  } | null;
}): Promise<{
  ok: boolean;
  status:
    | 'QUEUED'
    | 'DOCUMENT_PREPARED'
    | 'SENT'
    | 'FAILED'
    | 'PROCESS_FAILED'
    | 'BLOCKED_UNVERIFIED_RECIPIENT'
    | 'DOCUMENT_MISSING';
  whatsapp_document_status: WhatsAppDocumentStatus;
  client_reference: string;
  recipient_phone: string;
  template_key: string;
  zoho_message_id: string;
  zoho_request_id: string;
  document_name: string;
  document_storage_path: string;
  message_type: string;
  secure_invoice_link: string;
  sent_at: string;
  failed_at: string;
  failure_reason: string;
  message_preview: string;
  api_response: string;
  error: string;
}> {
  const signedLink =
    params.distributorId && params.retailerId
      ? signRetailerInvoiceToken({
          invoiceId: params.invoiceId,
          retailerId: params.retailerId,
          distributorId: params.distributorId,
          ttlHours: 168,
          invoiceNumber: params.invoiceNumber,
          invoiceDate: params.invoiceDate,
          dueDate: params.dueDate,
          distributorName: params.distributorName,
          retailerName: params.retailerName,
          invoiceAmount: params.invoiceAmount,
        })
      : null;

  const securePortalInvoiceUrl = signedLink
    ? `${params.baseUrl}/invoice/${encodeURIComponent(params.invoiceId)}?token=${encodeURIComponent(signedLink.token)}`
    : `${params.baseUrl}/invoice/${encodeURIComponent(params.invoiceId)}`;
  const securePaymentUrl = `${params.baseUrl}/retailer/login?invoice=${encodeURIComponent(params.invoiceId)}`;

  updateVaultSummaryMetadata(params.invoiceId, {
    invoice_number: params.invoiceNumber,
    invoice_date: params.invoiceDate,
    due_date: params.dueDate,
    distributor_name: params.distributorName,
    retailer_name: params.retailerName,
    invoice_amount: params.invoiceAmount,
  });

  const built = buildWhatsAppNotificationPayload({
    retailerName: params.retailerName,
    distributorName: params.distributorName,
    invoiceNumber: params.invoiceNumber,
    invoiceDate: params.invoiceDate,
    dueDate: params.dueDate,
    invoiceAmount: params.invoiceAmount,
    balance: params.balance,
    secureBillLink: securePortalInvoiceUrl,
    paymentLink: securePaymentUrl,
  });

  const docNameFallback = params.attachment?.fileName || `${params.invoiceNumber || params.invoiceId}.pdf`;
  const docStoragePath = params.storagePath || '';
  const nowIso = new Date().toISOString();

  const allowedStatuses = new Set(['COMPLETED', 'VERIFIED']);
  if (!allowedStatuses.has(params.processingStatus.toUpperCase())) {
    const err = `WhatsApp blocked: invoice processing_status is ${params.processingStatus || 'UNKNOWN'}.`;
    return {
      ok: false,
      status: 'FAILED',
      whatsapp_document_status: 'DELIVERY_BLOCKED',
      client_reference: params.invoiceId,
      recipient_phone: params.retailerMobile,
      template_key: '',
      zoho_message_id: '',
      zoho_request_id: '',
      document_name: docNameFallback,
      document_storage_path: docStoragePath,
      message_type: 'INVOICE_ORIGINAL_PDF',
      secure_invoice_link: securePortalInvoiceUrl,
      sent_at: '',
      failed_at: nowIso,
      failure_reason: err,
      message_preview: built.messageText,
      api_response: '',
      error: err,
    };
  }

  const toNumber = normalizeIndianPhone(params.retailerMobile);
  if (!toNumber || !isValidVerifiedIndianMobile(toNumber)) {
    const err =
      'Retailer mobile number is missing or unverified. WhatsApp dispatch blocked to prevent messaging an uncertain recipient.';
    return {
      ok: false,
      status: 'BLOCKED_UNVERIFIED_RECIPIENT',
      whatsapp_document_status: 'DELIVERY_BLOCKED',
      client_reference: params.invoiceId,
      recipient_phone: '',
      template_key: '',
      zoho_message_id: '',
      zoho_request_id: '',
      document_name: docNameFallback,
      document_storage_path: docStoragePath,
      message_type: 'INVOICE_ORIGINAL_PDF',
      secure_invoice_link: securePortalInvoiceUrl,
      sent_at: '',
      failed_at: nowIso,
      failure_reason: err,
      message_preview: built.messageText,
      api_response: JSON.stringify({ blocked: true, reason: 'MISSING_OR_UNVERIFIED_MOBILE' }),
      error: err,
    };
  }

  const zohoApiKey = process.env.ZOHO_API_KEY?.trim();
  const fromNumber =
    process.env.WHATSAPP_FROM_NUMBER?.trim() || String(params.fromNumberOverride || '').trim();
  const templateKey =
    process.env.WHATSAPP_TEMPLATE_KEY?.trim() || String(params.templateKeyOverride || '').trim();
  const agentAlias = process.env.ZOHO_AGENT_ALIAS?.trim() || DEFAULT_ZOHO_AGENT_ALIAS;

  // Hard guard: verify original PDF attachment BEFORE hitting Zoho CPaaS (never send fake doc or text-only!)
  const payloadCheck = buildZohoWhatsAppPayloadWithPdf({
    from: fromNumber || 'UNCONFIGURED',
    to: toNumber,
    agentAlias,
    templateKey: templateKey || 'UNCONFIGURED',
    mergeInfo: built.mergeInfo,
    clientReference: params.invoiceId,
    invoiceNumber: params.invoiceNumber,
    attachment: params.attachment,
  });
  if (!payloadCheck.ok) {
    return {
      ok: false,
      status: 'DOCUMENT_MISSING',
      whatsapp_document_status: 'DELIVERY_BLOCKED',
      client_reference: params.invoiceId,
      recipient_phone: toNumber,
      template_key: templateKey || '',
      zoho_message_id: '',
      zoho_request_id: '',
      document_name: docNameFallback,
      document_storage_path: docStoragePath,
      message_type: 'INVOICE_ORIGINAL_PDF',
      secure_invoice_link: '',
      sent_at: '',
      failed_at: nowIso,
      failure_reason: payloadCheck.error,
      message_preview: built.messageText,
      api_response: JSON.stringify({ blocked: true, reason: payloadCheck.reason }),
      error: payloadCheck.error,
    };
  }

  if (!zohoApiKey || !fromNumber || !templateKey) {
    const missing: string[] = [];
    if (!zohoApiKey) missing.push('ZOHO_API_KEY');
    if (!fromNumber) missing.push('WHATSAPP_FROM_NUMBER');
    if (!templateKey) missing.push('WHATSAPP_TEMPLATE_KEY');
    const errMsg = `Missing server environment configuration: ${missing.join(', ')}. Original PDF verified (${payloadCheck.attachmentName}); configure secrets to enable live Zoho CPaaS WhatsApp PDF delivery.`;
    return {
      ok: false,
      status: 'FAILED',
      whatsapp_document_status: 'FAILED',
      client_reference: params.invoiceId,
      recipient_phone: toNumber,
      template_key: templateKey || 'UNCONFIGURED',
      zoho_message_id: '',
      zoho_request_id: '',
      document_name: payloadCheck.attachmentName,
      document_storage_path: docStoragePath,
      message_type: 'INVOICE_ORIGINAL_PDF',
      secure_invoice_link: securePortalInvoiceUrl,
      sent_at: '',
      failed_at: nowIso,
      failure_reason: errMsg,
      message_preview: built.messageText,
      api_response: JSON.stringify({
        configured: false,
        missing,
        attachment_verified: true,
        attachment_name: payloadCheck.attachmentName,
        attachment_bytes: payloadCheck.attachmentBytes,
      }),
      error: errMsg,
    };
  }

  try {
    const zohoResp = await fetch(ZOHO_CPAA_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Zoho-enczapikey ${zohoApiKey}`,
      },
      body: JSON.stringify(payloadCheck.payload),
    });

    const rawBody = await zohoResp.text();
    let parsedBody: Record<string, unknown> = {};
    try {
      parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      parsedBody = { raw: rawBody.slice(0, 500) };
    }

    const zohoMessageId = String(
      parsedBody.message_id ||
        (parsedBody.data as Record<string, unknown> | undefined)?.message_id ||
        ''
    );
    const zohoRequestId = String(parsedBody.request_id || '');
    const apiResponseSummary = JSON.stringify({
      http_status: zohoResp.status,
      attachment_name: payloadCheck.attachmentName,
      attachment_bytes: payloadCheck.attachmentBytes,
      body: parsedBody,
    }).slice(0, 980);

    if (!zohoResp.ok) {
      const errMsg = `Zoho CPaaS HTTP ${zohoResp.status}: ${String(parsedBody.message || rawBody).slice(0, 300)}`;
      return {
        ok: false,
        status: 'FAILED',
        whatsapp_document_status: 'FAILED',
        client_reference: params.invoiceId,
        recipient_phone: toNumber,
        template_key: templateKey,
        zoho_message_id: zohoMessageId,
        zoho_request_id: zohoRequestId,
        document_name: payloadCheck.attachmentName,
        document_storage_path: docStoragePath,
        message_type: 'INVOICE_ORIGINAL_PDF',
        secure_invoice_link: securePortalInvoiceUrl,
        sent_at: '',
        failed_at: new Date().toISOString(),
        failure_reason: errMsg,
        message_preview: built.messageText,
        api_response: apiResponseSummary,
        error: errMsg,
      };
    }

    const sentTs = new Date().toISOString();
    return {
      ok: true,
      status: zohoMessageId ? 'SENT' : 'QUEUED',
      whatsapp_document_status: zohoMessageId ? 'ATTACHED_SENT' : 'ATTACHED_QUEUED',
      client_reference: params.invoiceId,
      recipient_phone: toNumber,
      template_key: templateKey,
      zoho_message_id: zohoMessageId,
      zoho_request_id: zohoRequestId,
      document_name: payloadCheck.attachmentName,
      document_storage_path: docStoragePath,
      message_type: 'INVOICE_ORIGINAL_PDF',
      secure_invoice_link: securePortalInvoiceUrl,
      sent_at: zohoMessageId ? sentTs : '',
      failed_at: '',
      failure_reason: '',
      message_preview: built.messageText,
      api_response: apiResponseSummary,
      error: '',
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Unexpected WhatsApp dispatch error.';
    return {
      ok: false,
      status: 'PROCESS_FAILED',
      whatsapp_document_status: 'FAILED',
      client_reference: params.invoiceId,
      recipient_phone: toNumber,
      template_key: templateKey,
      zoho_message_id: '',
      zoho_request_id: '',
      document_name: payloadCheck.attachmentName,
      document_storage_path: docStoragePath,
      message_type: 'INVOICE_ORIGINAL_PDF',
      secure_invoice_link: securePortalInvoiceUrl,
      sent_at: '',
      failed_at: new Date().toISOString(),
      failure_reason: errMsg,
      message_preview: built.messageText,
      api_response: JSON.stringify({ error: errMsg }).slice(0, 980),
      error: errMsg,
    };
  }
}

// --- Section 2: Automatic Backend AI Processing Pipeline (Invisible to Distributor) ---
async function logBackendInvoiceEvent(
  idToken: string,
  params: {
    invoiceId: string;
    distributorId: string;
    retailerId?: string;
    eventType: PipelineStage | string;
    description: string;
    actorUid: string;
    actorRole: string;
  }
): Promise<void> {
  const eventId = sanitizeId('evt');
  await fsCommitSetDoc(
    fsCfg,
    idToken,
    'invoice_events',
    eventId,
    {
      event_id: eventId,
      invoice_id: params.invoiceId,
      distributor_id: params.distributorId,
      retailer_id: params.retailerId || '',
      event_type: params.eventType.slice(0, 80),
      description: params.description.slice(0, 500),
      actor_uid: params.actorUid,
      actor_role: params.actorRole.slice(0, 32),
    },
    ['created_at']
  );
}

const MAX_AUTO_RETRIES = 3;
const processingInFlight = new Set<string>();

const BOOTSTRAP_ADMIN_EMAIL = 'houseofnari797@gmail.com';

async function persistExtractionLog(
  idToken: string,
  params: {
    invoiceId: string;
    jobId: string;
    distributorId: string;
    attempt: ExtractionAttemptRecord;
  }
): Promise<void> {
  const logId = sanitizeId('extlog');
  await fsCommitSetDoc(
    fsCfg,
    idToken,
    'invoice_extraction_logs',
    logId,
    {
      log_id: logId,
      invoice_id: params.invoiceId,
      job_id: params.jobId,
      distributor_id: params.distributorId,
      provider: params.attempt.provider.slice(0, 64),
      model: params.attempt.model.slice(0, 128),
      status: params.attempt.status,
      duration_ms: Math.max(0, Math.round(params.attempt.duration_ms || 0)),
      confidence: params.attempt.confidence ?? null,
      error_code: (params.attempt.error_code || '').slice(0, 80),
      error_message: (params.attempt.error_message || '').slice(0, 500),
      retry_after_ms: Math.max(0, Math.round(params.attempt.retry_after_ms || 0)),
      quota_exhausted: Boolean(params.attempt.quota_exhausted),
    },
    ['created_at']
  );
}

async function upsertProcessingJob(
  idToken: string,
  existingJob: InvoiceProcessingJob | null,
  params: {
    jobId: string;
    invoiceId: string;
    distributorId: string;
    fileHash: string;
    processingVersion: string;
    idempotencyKey: string;
    status: InvoiceProcessingJob['status'];
    provider?: string;
    model?: string;
    attemptCount: number;
    quotaExhausted?: boolean;
    nextRetryAt?: string;
    lastError?: string;
    errorCode?: string;
  }
): Promise<void> {
  const payload: Record<string, unknown> = {
    job_id: params.jobId,
    invoice_id: params.invoiceId,
    distributor_id: params.distributorId,
    file_hash: params.fileHash,
    processing_version: params.processingVersion,
    idempotency_key: params.idempotencyKey,
    status: params.status,
    provider: (params.provider || '').slice(0, 64),
    model: (params.model || '').slice(0, 128),
    attempt_count: Math.max(1, Math.min(50, Math.round(params.attemptCount))),
    quota_exhausted: Boolean(params.quotaExhausted),
    next_retry_at: (params.nextRetryAt || '').slice(0, 64),
    last_error: (params.lastError || '').slice(0, 500),
    error_code: (params.errorCode || '').slice(0, 80),
  };

  if (existingJob) {
    await fsCommitUpdateDoc(fsCfg, idToken, 'invoice_processing_jobs', params.jobId, payload, ['updated_at']);
  } else {
    await fsCommitSetDoc(
      fsCfg,
      idToken,
      'invoice_processing_jobs',
      params.jobId,
      payload,
      ['created_at', 'updated_at']
    );
  }
}

async function runBackendAutomaticProcessing(params: {
  invoiceId: string;
  distributorId: string;
  idToken: string;
  actorUid: string;
  actorRole: 'admin' | 'distributor';
  actorEmail?: string;
  actorEmailVerified?: boolean;
  baseUrl: string;
  retryAttempt?: number;
  forceReprocess?: boolean;
}): Promise<{
  ok: boolean;
  skipped?: boolean;
  invoiceId: string;
  processingStatus: string;
  pipelineStage: PipelineStage;
  invoiceNumber?: string;
  invoiceAmount?: number | null;
  retailerId?: string;
  retailerName?: string;
  retailerMatchMethod?: string;
  mappingId?: string;
  mappingStatus?: MappingStatus;
  mappingOutcome?: MappingOutcome;
  mappingOutcomeLabel?: string;
  validationStatus?: string;
  documentType?: DocumentType;
  extractionProvider?: string;
  extractionModel?: string;
  sellerGstin?: string;
  buyerGstin?: string;
  whatsappStatus?: string;
  quotaExhausted?: boolean;
  nextRetryAt?: string;
  error?: string;
}> {
  const {
    invoiceId,
    distributorId,
    idToken,
    actorUid,
    actorRole,
    actorEmail,
    actorEmailVerified,
    baseUrl,
    retryAttempt = 0,
    forceReprocess = false,
  } = params;
  const isBootstrapAdmin =
    Boolean(actorEmailVerified) &&
    typeof actorEmail === 'string' &&
    actorEmail.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL;

  if (processingInFlight.has(invoiceId)) {
    return {
      ok: false,
      skipped: true,
      invoiceId,
      processingStatus: 'PROCESSING',
      pipelineStage: 'PROCESSING',
      error: 'Invoice is already being processed.',
    };
  }
  processingInFlight.add(invoiceId);

  const processingVersion = getProcessingVersion();
  const jobId = buildDeterministicJobId(invoiceId, processingVersion);

  try {
    let existingInvoice: Invoice | null = null;
    let existingInvoiceLookupError = '';
    try {
      existingInvoice = await fsGetDoc<Invoice>(fsCfg, idToken, 'invoices', invoiceId);
    } catch (lookupErr) {
      existingInvoiceLookupError =
        lookupErr instanceof Error ? lookupErr.message.slice(0, 240) : String(lookupErr);
    }

    const retrieved = await retrieveOriginalInvoiceDocument({
      resolveVaultDir,
      invoice: existingInvoice || {
        invoice_id: invoiceId,
        distributor_id: distributorId,
        original_file_path: buildInvoiceStoragePath(distributorId, invoiceId, 'pdf'),
        file_hash: '',
      },
      idToken,
      defaultBucket: STORAGE_BUCKET,
    });

    if (!retrieved.ok) {
      if (existingInvoice) {
        await fsCommitUpdateDoc(
          fsCfg,
          idToken,
          'invoices',
          invoiceId,
          {
            document_storage_status: retrieved.status,
            whatsapp_document_status: 'BLOCKED',
            processing_status: 'FAILED',
            pipeline_stage: 'TERMINAL_EXCEPTION',
            last_error: retrieved.error.slice(0, 480),
          },
          ['updated_at']
        ).catch(() => {});
        await logBackendInvoiceEvent(idToken, {
          invoiceId,
          distributorId,
          retailerId: existingInvoice.retailer_id || '',
          eventType: 'STORAGE_DOCUMENT_MISSING',
          description: `${retrieved.error.slice(0, 420)} Admin alert: request distributor re-upload of original PDF.`,
          actorUid,
          actorRole,
        }).catch(() => {});
      }
      throw new Error(retrieved.error);
    }

    const metadata = retrieved.metadata;
    const filePath = retrieved.filePath;
    const idempotencyKey = buildIdempotencyKey(metadata.file_hash, processingVersion);
    const priorRetries = Number(existingInvoice?.retry_count) || 0;

    // Persistent processing job lookup for idempotency & daily-quota cooldown enforcement
    let existingJob: InvoiceProcessingJob | null = null;
    try {
      existingJob = await fsGetDoc<InvoiceProcessingJob>(
        fsCfg,
        idToken,
        'invoice_processing_jobs',
        jobId
      );
    } catch {
      existingJob = null;
    }

    // Idempotency Guard 1: already completed at this exact file_hash + processing_version
    if (
      !forceReprocess &&
      existingInvoice &&
      (existingInvoice.processing_status === 'COMPLETED' || existingInvoice.processing_status === 'VERIFIED') &&
      existingInvoice.idempotency_key === idempotencyKey &&
      existingInvoice.invoice_amount !== null &&
      existingInvoice.invoice_amount > 0
    ) {
      return {
        ok: true,
        skipped: true,
        invoiceId,
        processingStatus: existingInvoice.processing_status,
        pipelineStage: (existingInvoice.pipeline_stage || 'VALIDATION_COMPLETED') as PipelineStage,
        invoiceNumber: existingInvoice.invoice_number,
        invoiceAmount: existingInvoice.invoice_amount,
        retailerId: existingInvoice.retailer_id,
        retailerName: existingInvoice.retailer_name,
        retailerMatchMethod: existingInvoice.retailer_match_method,
        mappingId: existingInvoice.mapping_id,
        mappingStatus: existingInvoice.mapping_status,
        documentType: existingInvoice.document_type,
        whatsappStatus: existingInvoice.whatsapp_status,
      };
    }

    // Idempotency Guard 2: respect active cooldown / daily-quota exhaustion window (unless Admin explicitly forces)
    if (!forceReprocess) {
      const retryWindowStr = existingJob?.next_retry_at || existingInvoice?.next_retry_at || '';
      const retryWindowMs = retryWindowStr ? Date.parse(retryWindowStr) : NaN;
      if (!Number.isNaN(retryWindowMs) && retryWindowMs > Date.now()) {
        return {
          ok: false,
          skipped: true,
          invoiceId,
          processingStatus: existingInvoice?.processing_status || 'NEEDS_RETRY',
          pipelineStage: (existingInvoice?.pipeline_stage || 'NEEDS_RETRY') as PipelineStage,
          invoiceAmount: null,
          quotaExhausted: Boolean(existingJob?.quota_exhausted),
          nextRetryAt: retryWindowStr,
          error: `Processing deferred until ${retryWindowStr} (quota cooldown active).`,
        };
      }
    }

    // Distributors may only transition pending/retry statuses during automatic background runs
    const distributorUpdatableStatuses = new Set([
      'UPLOADED',
      'PROCESSING',
      'NEEDS_RETRY',
      'EXTRACTION_FAILED',
      'FAILED',
    ]);
    if (
      actorRole === 'distributor' &&
      existingInvoice &&
      !distributorUpdatableStatuses.has(existingInvoice.processing_status)
    ) {
      return {
        ok: true,
        skipped: true,
        invoiceId,
        processingStatus: existingInvoice.processing_status,
        pipelineStage: (existingInvoice.pipeline_stage || 'VALIDATION_COMPLETED') as PipelineStage,
        invoiceNumber: existingInvoice.invoice_number,
        invoiceAmount: existingInvoice.invoice_amount,
        retailerName: existingInvoice.retailer_name,
        whatsappStatus: existingInvoice.whatsapp_status,
      };
    }

    const jobAttemptCount = (Number(existingJob?.attempt_count) || 0) + 1;
    await upsertProcessingJob(idToken, existingJob, {
      jobId,
      invoiceId,
      distributorId,
      fileHash: metadata.file_hash,
      processingVersion,
      idempotencyKey,
      status: 'RUNNING',
      attemptCount: jobAttemptCount,
    }).catch((jErr) => console.error(`[RetailPulse Backend] Job RUNNING upsert failed (${jobId}):`, jErr));

    // Stage 2: PROCESSING
    try {
      await fsCommitUpdateDoc(
        fsCfg,
        idToken,
        'invoices',
        invoiceId,
        {
          processing_status: 'PROCESSING',
          pipeline_stage: 'PROCESSING',
          extraction_status: 'PENDING',
          document_storage_status: 'VERIFIED',
          storage_path: retrieved.storagePath,
          storage_bucket: retrieved.storageBucket,
          content_type: retrieved.mimeType,
          file_size: retrieved.sizeBytes,
          processing_version: processingVersion,
          idempotency_key: idempotencyKey,
          last_error: '',
        },
        ['updated_at']
      );
    } catch (stageErr) {
      let rawDoc: FsDocument | null = null;
      let rawLookupError = existingInvoiceLookupError;
      try {
        rawDoc = await fsGetRawDoc(fsCfg, idToken, 'invoices', invoiceId);
      } catch (rErr) {
        rawLookupError = rErr instanceof Error ? rErr.message.slice(0, 240) : String(rErr);
      }
      const diag = diagnoseRawInvoiceRuleMismatch({
        rawDoc,
        invoiceId,
        expectedDistributorId: distributorId,
        actorRole,
        lookupError: rawLookupError,
        isBootstrapAdmin,
        emailVerified: actorEmailVerified,
        updateFields: ['processing_status', 'pipeline_stage', 'extraction_status', 'processing_version', 'idempotency_key', 'last_error'],
        updateTransforms: ['updated_at'],
      });
      console.error(
        `[RetailPulse Backend] Stage 2 PROCESSING update failed for ${invoiceId}: diag=${JSON.stringify(diag)}`,
        stageErr
      );
    }

    await logBackendInvoiceEvent(idToken, {
      invoiceId,
      distributorId,
      eventType: 'PROCESSING',
      description: `Automatic backend extraction started for "${metadata.file_name}" (job ${jobId}, version ${processingVersion}, attempt ${jobAttemptCount}, SHA-256: ${metadata.file_hash.slice(0, 14)}…).`,
      actorUid,
      actorRole,
    }).catch((e) => console.error(`[RetailPulse Backend] Event log error (${invoiceId}):`, e));

    // Stage 3: Extract via Tally XML parser or configurable Extraction Engine (Gemini / Document AI / Vision)
    let extracted: ExtractedInvoiceData;
    let extractionProvider = 'tally_xml';
    let extractionModel = 'xml-parser-v1';
    try {
      const buffer = fs.readFileSync(filePath);
      const isXml =
        metadata.mime_type.includes('xml') || metadata.file_name.toLowerCase().endsWith('.xml');

      if (isXml) {
        const started = Date.now();
        const parsed = parseTallyXml(buffer.toString('utf8'));
        if (!parsed.ok || !parsed.extracted) {
          await persistExtractionLog(idToken, {
            invoiceId,
            jobId,
            distributorId,
            attempt: {
              provider: 'tally_xml',
              model: 'xml-parser-v1',
              status: 'FAILED',
              duration_ms: Date.now() - started,
              error_code: 'XML_PARSE_ERROR',
              error_message: parsed.error || 'Tally XML parsing failed.',
            },
          }).catch(() => {});
          throw new Error(parsed.error || 'Tally XML parsing failed.');
        }
        extracted = {
          ...parsed.extracted,
          extraction_provider: 'tally_xml',
          extraction_model: 'xml-parser-v1',
        };
        await persistExtractionLog(idToken, {
          invoiceId,
          jobId,
          distributorId,
          attempt: {
            provider: 'tally_xml',
            model: 'xml-parser-v1',
            status: 'SUCCESS',
            duration_ms: Date.now() - started,
            confidence: extracted.confidence_score,
          },
        }).catch(() => {});
      } else {
        const outcome = await extractInvoiceWithFallback({
          buffer,
          mimeType: metadata.mime_type,
          fileName: metadata.file_name,
          bypassCircuitBreaker: forceReprocess,
        });

        for (const attempt of outcome.attempts) {
          await persistExtractionLog(idToken, {
            invoiceId,
            jobId,
            distributorId,
            attempt,
          }).catch((lErr) =>
            console.error(`[RetailPulse Backend] extraction_log write error (${invoiceId}):`, lErr)
          );
        }

        if (!outcome.ok || !outcome.extracted) {
          const nextRetryCount = priorRetries + 1;
          const status = outcome.needsRetry ? 'NEEDS_RETRY' : 'EXTRACTION_FAILED';
          const cooldownMs = outcome.retryAfterMs ?? computeRetryBackoffMs(nextRetryCount - 1, 60_000, 15 * 60_000);
          const nextRetryAt = outcome.needsRetry
            ? new Date(Date.now() + cooldownMs).toISOString()
            : '';

          await upsertProcessingJob(idToken, existingJob, {
            jobId,
            invoiceId,
            distributorId,
            fileHash: metadata.file_hash,
            processingVersion,
            idempotencyKey,
            status: outcome.needsRetry ? 'NEEDS_RETRY' : 'FAILED',
            provider: outcome.attempts[outcome.attempts.length - 1]?.provider || 'gemini',
            model: outcome.attempts[outcome.attempts.length - 1]?.model || '',
            attemptCount: jobAttemptCount,
            quotaExhausted: outcome.quotaExhausted,
            nextRetryAt,
            lastError: outcome.error,
            errorCode: outcome.errorCode,
          }).catch(() => {});

          await fsCommitUpdateDoc(
            fsCfg,
            idToken,
            'invoices',
            invoiceId,
            {
              processing_status: status,
              pipeline_stage: outcome.needsRetry ? 'NEEDS_RETRY' : 'EXTRACTION_FAILED',
              extraction_status: outcome.needsRetry ? 'NEEDS_RETRY' : 'EXTRACTION_FAILED',
              extraction_provider: outcome.attempts[outcome.attempts.length - 1]?.provider || 'gemini',
              extraction_model: outcome.attempts[outcome.attempts.length - 1]?.model || '',
              validation_status: 'INCOMPLETE',
              invoice_amount: null,
              total_pending_amount: null,
              balance_status: 'NOT_RECONCILED',
              reconciliation_required: true,
              validation_errors: [outcome.error.slice(0, 300)],
              retry_count: nextRetryCount,
              next_retry_at: nextRetryAt,
              last_error: outcome.error.slice(0, 480),
            },
            ['updated_at']
          ).catch((uErr) =>
            console.error(`[RetailPulse Backend] ${status} commit error (${invoiceId}):`, uErr)
          );

          await logBackendInvoiceEvent(idToken, {
            invoiceId,
            distributorId,
            eventType: outcome.needsRetry ? 'NEEDS_RETRY' : 'EXTRACTION_FAILED',
            description: `${outcome.error.slice(0, 360)} ${outcome.quotaExhausted ? `(Quota exhausted — paused until ${nextRetryAt})` : nextRetryAt ? `(Next retry eligible at ${nextRetryAt})` : ''}`,
            actorUid,
            actorRole,
          }).catch(() => {});

          // CRITICAL: Do NOT schedule setTimeout auto-retry on 429 daily quota, RPM rate limits, or auth errors!
          return {
            ok: false,
            invoiceId,
            processingStatus: status,
            pipelineStage: outcome.needsRetry ? 'NEEDS_RETRY' : 'EXTRACTION_FAILED',
            invoiceAmount: null,
            quotaExhausted: outcome.quotaExhausted,
            nextRetryAt,
            error: outcome.error,
          };
        }

        extracted = outcome.extracted;
        extractionProvider = outcome.provider || extracted.extraction_provider || 'gemini';
        extractionModel = outcome.model || extracted.extraction_model || '';
      }

      if (
        extracted.total_invoice_amount === null ||
        extracted.total_invoice_amount === undefined ||
        !Number.isFinite(extracted.total_invoice_amount) ||
        extracted.total_invoice_amount <= 0
      ) {
        throw new Error('Invoice total amount could not be reliably extracted from the document.');
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'AI extraction failed.';
      const nextRetryCount = priorRetries + 1;
      const exhausted = nextRetryCount >= MAX_AUTO_RETRIES;
      const backoffMs = computeRetryBackoffMs(nextRetryCount - 1, 60_000, 15 * 60_000);
      const nextRetryAt = exhausted ? '' : new Date(Date.now() + backoffMs).toISOString();

      await upsertProcessingJob(idToken, existingJob, {
        jobId,
        invoiceId,
        distributorId,
        fileHash: metadata.file_hash,
        processingVersion,
        idempotencyKey,
        status: exhausted ? 'FAILED' : 'NEEDS_RETRY',
        provider: extractionProvider,
        model: extractionModel,
        attemptCount: jobAttemptCount,
        nextRetryAt,
        lastError: errMsg,
        errorCode: 'EXTRACTION_INCOMPLETE',
      }).catch(() => {});

      await fsCommitUpdateDoc(
        fsCfg,
        idToken,
        'invoices',
        invoiceId,
        {
          processing_status: exhausted ? 'FAILED' : 'EXTRACTION_FAILED',
          pipeline_stage: exhausted ? 'TERMINAL_EXCEPTION' : 'EXTRACTION_FAILED',
          extraction_status: 'EXTRACTION_FAILED',
          validation_status: 'INCOMPLETE',
          invoice_amount: null,
          total_pending_amount: null,
          balance_status: 'NOT_RECONCILED',
          reconciliation_required: true,
          validation_errors: [errMsg.slice(0, 300)],
          retry_count: nextRetryCount,
          next_retry_at: nextRetryAt,
          last_error: errMsg.slice(0, 480),
        },
        ['updated_at']
      ).catch((uErr) =>
        console.error(`[RetailPulse Backend] EXTRACTION_FAILED commit error (${invoiceId}):`, uErr)
      );

      await logBackendInvoiceEvent(idToken, {
        invoiceId,
        distributorId,
        eventType: exhausted ? 'TERMINAL_EXCEPTION' : 'EXTRACTION_FAILED',
        description: `${errMsg.slice(0, 380)} ${exhausted ? '(Max retries exhausted — admin review alert)' : `(Retry #${nextRetryCount} eligible at ${nextRetryAt})`}`,
        actorUid,
        actorRole,
      }).catch(() => {});

      const isPermanentOrQuotaErr =
        /\b(401|403|429|PERMISSION_DENIED|UNAUTHENTICATED|RESOURCE_EXHAUSTED|quota|rate limit)\b/i.test(errMsg);
      if (!exhausted && !isPermanentOrQuotaErr && retryAttempt < 1) {
        setTimeout(() => {
          void runBackendAutomaticProcessing({
            ...params,
            retryAttempt: retryAttempt + 1,
          }).catch((rErr) => console.error(`[RetailPulse Backend] Auto-retry error (${invoiceId}):`, rErr));
        }, Math.min(backoffMs, 60_000));
      }

      return {
        ok: false,
        invoiceId,
        processingStatus: exhausted ? 'FAILED' : 'EXTRACTION_FAILED',
        pipelineStage: exhausted ? 'TERMINAL_EXCEPTION' : 'EXTRACTION_FAILED',
        invoiceAmount: null,
        error: errMsg,
      };
    }

    // Detect SAMPLE / DRAFT / TEST documents immediately after extraction
    const docTypeResult = detectDocumentType({
      extracted,
      fileName: metadata.file_name,
    });
    const documentType: DocumentType = docTypeResult.documentType;

    await logBackendInvoiceEvent(idToken, {
      invoiceId,
      distributorId,
      eventType: 'AI_EXTRACTION_COMPLETED',
      description: `[${extractionProvider}:${extractionModel}] Extracted invoice ${extracted.invoice_number || 'N/A'} | Seller GSTIN: ${extracted.distributor_gstin || '—'} | Buyer: ${extracted.retailer_name || 'Unknown'} (${extracted.retailer_gstin || 'no GSTIN'}) | Total: ₹${extracted.total_invoice_amount.toFixed(2)} | Type: ${documentType}.`,
      actorUid,
      actorRole,
    }).catch(() => {});

    // Stage 4: Load master directory, existing invoices, payments, adjustments, mappings
    const [
      distributorDoc,
      retailers,
      manufacturers,
      existingInvoices,
      payments,
      adjustments,
      existingMappings,
      existingWaLogs,
      platformSettings,
    ] = await Promise.all([
      fsGetDoc<Distributor>(fsCfg, idToken, 'distributors', distributorId).catch(() => null),
      fsRunQuery<Retailer>(
        fsCfg,
        idToken,
        'retailers',
        actorRole === 'admin' ? [] : [{ field: 'assigned_distributor_id', value: distributorId }],
        300
      ).catch(() => [] as Retailer[]),
      fsRunQuery<Manufacturer>(
        fsCfg,
        idToken,
        'manufacturers',
        actorRole === 'admin' ? [] : [{ field: 'status', value: 'active' }],
        200
      ).catch(() => [] as Manufacturer[]),
      fsRunQuery<Invoice>(
        fsCfg,
        idToken,
        'invoices',
        actorRole === 'admin' ? [] : [{ field: 'distributor_id', value: distributorId }],
        300
      ).catch(() => [] as Invoice[]),
      fsRunQuery<PaymentRecord>(
        fsCfg,
        idToken,
        'payments',
        actorRole === 'admin' ? [] : [{ field: 'distributor_id', value: distributorId }],
        250
      ).catch(() => [] as PaymentRecord[]),
      fsRunQuery<CreditAdjustment>(
        fsCfg,
        idToken,
        'credit_adjustments',
        actorRole === 'admin'
          ? []
          : [
              { field: 'distributor_id', value: distributorId },
              { field: 'status', value: 'APPROVED' },
            ],
        250
      ).catch(() => [] as CreditAdjustment[]),
      fsRunQuery<DistributorRetailerMapping>(
        fsCfg,
        idToken,
        'distributor_retailer_mapping',
        actorRole === 'admin' ? [] : [{ field: 'distributor_id', value: distributorId }],
        300
      ).catch(() => [] as DistributorRetailerMapping[]),
      actorRole === 'admin'
        ? fsRunQuery<WhatsAppLog>(
            fsCfg,
            idToken,
            'whatsapp_logs',
            [{ field: 'invoice_id', value: invoiceId }],
            20
          ).catch(() => [] as WhatsAppLog[])
        : Promise.resolve([] as WhatsAppLog[]),
      fsGetDoc<SystemSetting>(fsCfg, idToken, 'system_settings', 'platform_config').catch(() => null),
    ]);

    // Stage 5A: Automatic Distributor Verification — check Seller GSTIN BEFORE mapping!
    const sellerCheck = validateSellerDistributorMatch(extracted.distributor_gstin, distributorDoc);
    const isSellerMismatch = sellerCheck.status === 'SELLER_DISTRIBUTOR_MISMATCH';

    // Stage 6A (runs before mapping count update so duplicate/test bills are NEVER double-counted)
    const hiddenCount = existingInvoices.filter(
      (inv) => inv.distributor_id === distributorId && !inv.distributor_visibility
    ).length;

    const dupResult = detectDuplicatesAndFraud(
      {
        invoiceId,
        invoiceNumber: extracted.invoice_number,
        distributorId,
        fileHash: metadata.file_hash,
        distributorGstinExtracted: extracted.distributor_gstin,
        registeredDistributor: distributorDoc,
        distributorHiddenCount: hiddenCount,
      },
      existingInvoices
    );
    const isDuplicate = dupResult.duplicateFlags.length > 0;

    let matchedRetailer: Retailer | null = null;
    let matchMethod: Invoice['retailer_match_method'] = 'NONE';
    let matchConfidence = 0;
    let mappingStatus: MappingStatus = 'UNMATCHED_EXCEPTION';
    let mappingOutcome: MappingOutcome = 'IDENTITY_VERIFICATION_REQUIRED';
    let mappingOutcomeLabel = 'Identity verification required';
    let mappingId = '';
    const extraValidationNotes: string[] = [];
    const extraFraudAlerts: string[] = [];

    if (isSellerMismatch) {
      mappingStatus = 'SELLER_DISTRIBUTOR_MISMATCH';
      mappingOutcome = 'IDENTITY_VERIFICATION_REQUIRED';
      mappingOutcomeLabel = 'Identity verification required';
      extraFraudAlerts.push(`SELLER_DISTRIBUTOR_MISMATCH: ${sellerCheck.reason}`);
      extraValidationNotes.push(`SELLER_DISTRIBUTOR_MISMATCH: ${sellerCheck.reason}`);

      await logBackendInvoiceEvent(idToken, {
        invoiceId,
        distributorId,
        eventType: 'SELLER_DISTRIBUTOR_MISMATCH',
        description: sellerCheck.reason.slice(0, 480),
        actorUid,
        actorRole,
      }).catch(() => {});
    } else {
      // Stage 5B & 5C: Trusted atomic cross-distributor matching, creation & many-to-many mapping
      const retailerStore = createFirestoreRetailerStore({
        fsCfg,
        idToken,
        actorRole,
        distributorId,
      });

      const resolved = await resolveCreateAndMapRetailer({
        store: retailerStore,
        extracted,
        distributorId,
        distributorName: distributorDoc?.name || extracted.distributor_name || distributorId,
        invoiceId,
        invoiceDate: extracted.invoice_date,
        invoiceAmount: extracted.total_invoice_amount,
        isDuplicate,
        isTestDocument: documentType === 'TEST_DOCUMENT',
      });

      matchedRetailer = resolved.retailer;
      matchMethod = resolved.matchMethod;
      matchConfidence = resolved.matchConfidence;
      mappingStatus = resolved.mappingStatus;
      mappingOutcome = resolved.mappingOutcome;
      mappingOutcomeLabel = resolved.mappingOutcomeLabel;
      mappingId = resolved.mappingId;
      extraValidationNotes.push(...resolved.validationNotes);

      if (matchedRetailer) {
        await logBackendInvoiceEvent(idToken, {
          invoiceId,
          distributorId,
          retailerId: matchedRetailer.retailer_id,
          eventType: 'RETAILER_IDENTIFIED',
          description: resolved.eventDescription.slice(0, 480),
          actorUid,
          actorRole,
        }).catch(() => {});
      } else {
        await logBackendInvoiceEvent(idToken, {
          invoiceId,
          distributorId,
          eventType: 'UNMATCHED_EXCEPTION',
          description: resolved.eventDescription.slice(0, 480),
          actorUid,
          actorRole,
        }).catch(() => {});
      }
    }

    // Stage 6B: Strict GST & Arithmetic Validation
    const validation = validateInvoiceExtraction(extracted, matchedRetailer, dupResult);
    const mergedValidationErrors = Array.from(
      new Set([...validation.validationErrors, ...extraValidationNotes])
    ).slice(0, 30);
    const mergedFraudAlerts = Array.from(
      new Set([...validation.fraudAlerts, ...extraFraudAlerts])
    ).slice(0, 20);

    let matchedManufacturer: Manufacturer | null = null;
    if (extracted.manufacturer_name) {
      const target = extracted.manufacturer_name.toLowerCase();
      matchedManufacturer =
        manufacturers.find(
          (m) => m.name.toLowerCase().includes(target) || target.includes(m.name.toLowerCase())
        ) || null;
    }

    if (documentType === 'TEST_DOCUMENT') {
      extraValidationNotes.push(
        `TEST_DOCUMENT detected (${docTypeResult.markersFound.join(', ').slice(0, 140)}). Live WhatsApp payment demand blocked.`
      );
    }

    await logBackendInvoiceEvent(idToken, {
      invoiceId,
      distributorId,
      retailerId: matchedRetailer?.retailer_id || '',
      eventType: 'INVOICE_VALIDATED',
      description:
        mergedValidationErrors.length === 0
          ? `Invoice GST & arithmetic validation PASSED (${validation.validationStatus}).`
          : `Validation status ${validation.validationStatus}: ${mergedValidationErrors.join(' | ').slice(0, 360)}`,
      actorUid,
      actorRole,
    }).catch(() => {});

    await logBackendInvoiceEvent(idToken, {
      invoiceId,
      distributorId,
      retailerId: matchedRetailer?.retailer_id || '',
      eventType: 'DUPLICATE_CHECK_COMPLETED',
      description: isDuplicate
        ? `Duplicate detected: ${dupResult.duplicateFlags.join(', ')}`
        : 'No duplicate SHA-256 hash or invoice number found.',
      actorUid,
      actorRole,
    }).catch(() => {});

    // Stage 7: Pending Payment Ledger Calculation (Zero Double-Counting, exclude test documents from live balance)
    const retailerPriorInvoices = matchedRetailer
      ? existingInvoices.filter((i) => i.retailer_id === matchedRetailer!.retailer_id)
      : [];
    const retailerPayments = matchedRetailer
      ? payments.filter((p) => p.retailer_id === matchedRetailer!.retailer_id)
      : [];
    const retailerAdjustments = matchedRetailer
      ? adjustments.filter((a) => a.retailer_id === matchedRetailer!.retailer_id)
      : [];

    const balance = calculatePendingBalance({
      currentInvoiceId: invoiceId,
      currentInvoiceAmount: extracted.total_invoice_amount,
      isCurrentDuplicate: isDuplicate || documentType === 'TEST_DOCUMENT',
      extractedPreviousOutstanding: extracted.previous_outstanding,
      retailer: matchedRetailer,
      priorRetailerInvoices: retailerPriorInvoices,
      verifiedPayments: retailerPayments,
      approvedAdjustments: retailerAdjustments,
    });

    await logBackendInvoiceEvent(idToken, {
      invoiceId,
      distributorId,
      retailerId: matchedRetailer?.retailer_id || '',
      eventType: 'PENDING_AMOUNT_CALCULATED',
      description:
        documentType === 'TEST_DOCUMENT'
          ? 'TEST_DOCUMENT excluded from live retailer pending balance.'
          : balance.balanceStatus === 'RECONCILED'
          ? `Ledger reconciled. Total pending: ₹${balance.totalPendingAmount} (Prev: ₹${balance.previousOutstanding} + Bill: ₹${balance.currentInvoiceAmount} - Paid: ₹${balance.verifiedPayments} - Credits: ₹${balance.approvedAdjustments}).`
          : 'Previous outstanding balance is unavailable — marked NOT_RECONCILED (never invented).',
      actorUid,
      actorRole,
    }).catch(() => {});

    // Persist normalized product line items
    for (const li of extracted.line_items.slice(0, 30)) {
      const itemId = sanitizeId('itm');
      await fsCommitSetDoc(
        fsCfg,
        idToken,
        'invoice_items',
        itemId,
        {
          item_id: itemId,
          invoice_id: invoiceId,
          distributor_id: distributorId,
          retailer_id: matchedRetailer?.retailer_id || '',
          product_name: (li.product_name || 'Line Item').slice(0, 240),
          sku_or_hsn: (li.sku_or_hsn || '').slice(0, 64),
          quantity: Number(li.quantity) || 0,
          unit_price: Number(li.unit_price) || 0,
          discount: Number(li.discount) || 0,
          taxable_value: Number(li.taxable_value) || 0,
          cgst: Number(li.cgst) || 0,
          sgst: Number(li.sgst) || 0,
          igst: Number(li.igst) || 0,
        },
        ['created_at']
      ).catch(() => {});
    }

    // Stage 8: Automatic Zoho CPaaS WhatsApp Dispatch (blocked for TEST_DOCUMENT, mismatches, unmatched, duplicates!)
    let pipelineStage: PipelineStage = 'PENDING_AMOUNT_CALCULATED';
    let whatsappStatus: Invoice['whatsapp_status'] = existingInvoice?.whatsapp_status || 'NOT_SENT';
    let whatsappDocumentStatus: WhatsAppDocumentStatus =
      existingInvoice?.whatsapp_document_status || 'NOT_SENT';
    let whatsappPreview = existingInvoice?.whatsapp_message_preview || '';
    let whatsappApiResponse = existingInvoice?.whatsapp_api_response || '';
    let lastError = '';
    let retryCount = priorRetries;
    let nextRetryAt = '';

    const duplicateDispatchCheck = shouldBlockDuplicateWhatsAppDispatch({
      currentStatus: existingInvoice?.whatsapp_status,
      blockDuplicateSetting: platformSettings?.block_duplicate_whatsapp,
    });
    const alreadyDispatched =
      duplicateDispatchCheck.blocked ||
      existingWaLogs.some((l) => ['QUEUED', 'SENT', 'DELIVERED', 'READ'].includes(l.status));
    const autoSendEnabled = platformSettings?.auto_send_on_verify !== false;

    if (documentType === 'TEST_DOCUMENT') {
      whatsappStatus = 'SKIPPED_TEST_DOCUMENT';
      whatsappDocumentStatus = 'SKIPPED_TEST_DOCUMENT';
      pipelineStage = 'TEST_DOCUMENT_BLOCKED';
      await logBackendInvoiceEvent(idToken, {
        invoiceId,
        distributorId,
        retailerId: matchedRetailer?.retailer_id || '',
        eventType: 'TEST_DOCUMENT_BLOCKED',
        description: `Real WhatsApp payment demand skipped because document is marked TEST_DOCUMENT (${docTypeResult.markersFound.join(', ').slice(0, 240)}).`,
        actorUid,
        actorRole,
      }).catch(() => {});
    } else if (isSellerMismatch) {
      whatsappDocumentStatus = 'DELIVERY_BLOCKED';
      pipelineStage = 'SELLER_DISTRIBUTOR_MISMATCH';
      lastError = sellerCheck.reason;
    } else if (!matchedRetailer) {
      whatsappDocumentStatus = 'DELIVERY_BLOCKED';
      pipelineStage = 'UNMATCHED_EXCEPTION';
      lastError = 'Retailer unmatched (missing valid GSTIN and verified mobile); WhatsApp dispatch skipped.';
    } else if (!isDuplicate && !alreadyDispatched && autoSendEnabled) {
      const candidatePhone =
        normalizeIndianPhone(matchedRetailer.mobile) ||
        normalizeIndianPhone(extracted.retailer_mobile);

      const waResp = await sendZohoWhatsApp({
        invoiceId,
        distributorId,
        retailerId: matchedRetailer.retailer_id,
        processingStatus: 'COMPLETED',
        retailerName: matchedRetailer.shop_name,
        retailerMobile: candidatePhone,
        distributorName: distributorDoc?.name || extracted.distributor_name || distributorId,
        invoiceNumber: extracted.invoice_number,
        invoiceAmount: extracted.total_invoice_amount,
        invoiceDate: extracted.invoice_date,
        dueDate: extracted.due_date || existingInvoice?.due_date || '',
        storagePath: retrieved.storagePath,
        balance,
        baseUrl,
        templateKeyOverride: platformSettings?.whatsapp_template_key,
        fromNumberOverride: platformSettings?.whatsapp_from_number,
        attachment: {
          buffer: retrieved.buffer,
          mimeType: retrieved.mimeType,
          fileName: existingInvoice?.original_file_name || retrieved.fileName,
          expectedHash: retrieved.fileHash,
        },
      });

      whatsappStatus = waResp.status;
      whatsappDocumentStatus = waResp.whatsapp_document_status;
      whatsappPreview = waResp.message_preview;
      whatsappApiResponse = waResp.api_response;

      if (waResp.ok) {
        pipelineStage = waResp.status === 'SENT' ? 'WHATSAPP_SENT' : 'WHATSAPP_QUEUED';
      } else if (waResp.status === 'BLOCKED_UNVERIFIED_RECIPIENT' || waResp.status === 'DOCUMENT_MISSING') {
        pipelineStage = 'TERMINAL_EXCEPTION';
        lastError = waResp.error;
      } else {
        pipelineStage = 'FAILED';
        lastError = waResp.error;
        retryCount = priorRetries + 1;
        if (retryCount < MAX_AUTO_RETRIES) {
          nextRetryAt = new Date(Date.now() + computeRetryBackoffMs(retryCount - 1)).toISOString();
        }
      }

      const logId = sanitizeId('wa');
      await fsCommitSetDoc(
        fsCfg,
        idToken,
        'whatsapp_logs',
        logId,
        {
          log_id: logId,
          invoice_id: invoiceId,
          distributor_id: distributorId,
          retailer_id: matchedRetailer.retailer_id,
          recipient_phone: waResp.recipient_phone || '',
          template_key: (waResp.template_key || '').slice(0, 128),
          client_reference: invoiceId,
          provider_message_id: (waResp.zoho_message_id || '').slice(0, 160),
          zoho_message_id: (waResp.zoho_message_id || '').slice(0, 160),
          zoho_request_id: (waResp.zoho_request_id || '').slice(0, 160),
          document_name: (waResp.document_name || '').slice(0, 180),
          document_storage_path: (waResp.document_storage_path || '').slice(0, 300),
          message_type: waResp.message_type || 'INVOICE_ORIGINAL_PDF',
          secure_invoice_link: (waResp.secure_invoice_link || '').slice(0, 600),
          status: waResp.status,
          sent_at: waResp.sent_at || '',
          failed_at: waResp.failed_at || '',
          failure_reason: (waResp.failure_reason || waResp.error || '').slice(0, 500),
          error_message: (waResp.error || '').slice(0, 500),
          api_response: (waResp.api_response || '').slice(0, 980),
          attempt_count: Math.max(1, existingWaLogs.length + 1),
        },
        ['created_at', 'updated_at']
      ).catch((wErr) => console.error(`[RetailPulse Backend] whatsapp_logs create failed (${invoiceId}):`, wErr));

      await logBackendInvoiceEvent(idToken, {
        invoiceId,
        distributorId,
        retailerId: matchedRetailer.retailer_id,
        eventType: waResp.ok
          ? waResp.status === 'SENT'
            ? 'WHATSAPP_SENT'
            : 'WHATSAPP_QUEUED'
          : waResp.status === 'DOCUMENT_MISSING'
            ? 'STORAGE_DOCUMENT_MISSING'
            : waResp.status === 'BLOCKED_UNVERIFIED_RECIPIENT'
              ? 'TERMINAL_EXCEPTION'
              : 'WHATSAPP_FAILED',
        description: waResp.ok
          ? `WhatsApp ${waResp.status} to ${waResp.recipient_phone} via Zoho CPaaS with original PDF ${waResp.document_name} (message_id: ${waResp.zoho_message_id || 'pending'}).`
          : waResp.error.slice(0, 480),
        actorUid,
        actorRole,
      }).catch(() => {});
    }

    // Stage 9: Commit final invoice record with all required metadata
    const finalProcessingStatus: Invoice['processing_status'] =
      isSellerMismatch || !matchedRetailer ? 'NEEDS_REVIEW' : 'COMPLETED';
    const nextPaymentStatus: Invoice['payment_status'] =
      !existingInvoice?.payment_status || existingInvoice.payment_status === 'PENDING_EXTRACTION'
        ? 'UNPAID'
        : existingInvoice.payment_status;

    try {
      await fsCommitUpdateDoc(
        fsCfg,
        idToken,
        'invoices',
        invoiceId,
        {
          extracted_data: extracted,
          seller_gstin: (extracted.distributor_gstin || '').slice(0, 15),
          buyer_gstin: (extracted.retailer_gstin || '').slice(0, 15),
          invoice_number: (extracted.invoice_number || `INV-${invoiceId.slice(-6).toUpperCase()}`).slice(0, 80),
          invoice_date: (extracted.invoice_date || new Date().toISOString().slice(0, 10)).slice(0, 40),
          due_date: (extracted.due_date || '').slice(0, 40),
          payment_terms: (extracted.payment_terms || '').slice(0, 120),
          invoice_amount: extracted.total_invoice_amount,
          previous_outstanding: balance.previousOutstanding,
          verified_payments_applied: balance.verifiedPayments,
          approved_adjustments_applied: balance.approvedAdjustments,
          total_pending_amount: balance.totalPendingAmount,
          balance_status: balance.balanceStatus,
          reconciliation_required: balance.reconciliationRequired,
          is_duplicate: isDuplicate,
          pipeline_stage: pipelineStage,
          extraction_provider: extractionProvider.slice(0, 64),
          extraction_model: extractionModel.slice(0, 128),
          extraction_confidence: extracted.confidence_score,
          extraction_status: 'COMPLETED',
          mapping_status: mappingStatus,
          mapping_outcome: mappingOutcome,
          validation_status: validation.validationStatus,
          document_type: documentType,
          processing_version: processingVersion,
          idempotency_key: idempotencyKey,
          whatsapp_message_preview: whatsappPreview.slice(0, 1980),
          whatsapp_api_response: whatsappApiResponse.slice(0, 980),
          retailer_id: matchedRetailer?.retailer_id || '',
          retailer_name: (matchedRetailer?.shop_name || extracted.retailer_name || 'Unmatched Retailer').slice(0, 200),
          retailer_match_method: matchMethod,
          retailer_match_confidence: matchConfidence,
          mapping_id: mappingId,
          manufacturer_id: matchedManufacturer?.manufacturer_id || '',
          manufacturer_name: (matchedManufacturer?.name || extracted.manufacturer_name || '').slice(0, 200),
          processing_status: finalProcessingStatus,
          whatsapp_status: whatsappStatus,
          whatsapp_document_status: whatsappDocumentStatus,
          document_storage_status: 'VERIFIED',
          storage_path: retrieved.storagePath,
          storage_bucket: retrieved.storageBucket,
          content_type: retrieved.mimeType,
          file_size: retrieved.sizeBytes,
          payment_status: nextPaymentStatus,
          duplicate_flags: validation.duplicateFlags.slice(0, 20),
          validation_errors: Array.from(new Set([...mergedValidationErrors, ...extraValidationNotes])).slice(0, 30),
          fraud_alerts: mergedFraudAlerts,
          retry_count: retryCount,
          next_retry_at: nextRetryAt,
          last_error: lastError.slice(0, 480),
        },
        ['updated_at']
      );
    } catch (finalErr) {
      let rawDoc: FsDocument | null = null;
      let rawLookupError = existingInvoiceLookupError;
      try {
        rawDoc = await fsGetRawDoc(fsCfg, idToken, 'invoices', invoiceId);
      } catch (rErr) {
        rawLookupError = rErr instanceof Error ? rErr.message.slice(0, 240) : String(rErr);
      }
      const diag = diagnoseRawInvoiceRuleMismatch({
        rawDoc,
        invoiceId,
        expectedDistributorId: distributorId,
        actorRole,
        lookupError: rawLookupError,
        isBootstrapAdmin,
        emailVerified: actorEmailVerified,
        updateFields: ['stage9_commit'],
        updateTransforms: ['updated_at'],
      });
      const msg = finalErr instanceof Error ? finalErr.message : String(finalErr);
      throw new Error(`${msg} | diag=${JSON.stringify(diag)}`);
    }

    await upsertProcessingJob(idToken, existingJob, {
      jobId,
      invoiceId,
      distributorId,
      fileHash: metadata.file_hash,
      processingVersion,
      idempotencyKey,
      status: 'COMPLETED',
      provider: extractionProvider,
      model: extractionModel,
      attemptCount: jobAttemptCount,
      quotaExhausted: false,
      nextRetryAt: '',
      lastError: '',
      errorCode: '',
    }).catch(() => {});

    // Stage 10: Automatic Area-Wise Field Agent & Invoice Collection Task Assignment
    if (matchedRetailer) {
      await autoAssignRetailerAndInvoiceAfterProcessing({
        fsCfg,
        idToken,
        actorUid,
        actorRole,
        distributorId,
        retailer: matchedRetailer,
        invoice: {
          ...(existingInvoice || ({} as Invoice)),
          invoice_id: invoiceId,
          distributor_id: distributorId,
          retailer_id: matchedRetailer.retailer_id,
          retailer_name: matchedRetailer.shop_name,
          invoice_number: (extracted.invoice_number || `INV-${invoiceId.slice(-6).toUpperCase()}`).slice(0, 80),
          invoice_date: (extracted.invoice_date || new Date().toISOString().slice(0, 10)).slice(0, 40),
          due_date: (extracted.due_date || '').slice(0, 40),
          invoice_amount: extracted.total_invoice_amount,
          total_pending_amount: balance.totalPendingAmount,
          is_duplicate: isDuplicate,
          document_type: documentType,
          processing_status: finalProcessingStatus,
          validation_status: validation.validationStatus,
          payment_status: nextPaymentStatus,
        },
      }).catch((assignErr) => {
        console.warn(
          `[Pipeline Stage 10] Territory/collection auto-assignment skipped for ${invoiceId}:`,
          assignErr instanceof Error ? assignErr.message : assignErr,
        );
      });
    }

    return {
      ok: true,
      invoiceId,
      processingStatus: finalProcessingStatus,
      pipelineStage,
      invoiceNumber: extracted.invoice_number,
      invoiceAmount: extracted.total_invoice_amount,
      retailerId: matchedRetailer?.retailer_id || '',
      retailerName: matchedRetailer?.shop_name || extracted.retailer_name || '',
      retailerMatchMethod: matchMethod,
      mappingId,
      mappingStatus,
      mappingOutcome,
      mappingOutcomeLabel,
      validationStatus: validation.validationStatus,
      documentType,
      extractionProvider,
      extractionModel,
      sellerGstin: extracted.distributor_gstin,
      buyerGstin: extracted.retailer_gstin,
      whatsappStatus,
    };
  } finally {
    processingInFlight.delete(invoiceId);
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  const healthHandler = (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: 'RetailPulse AI Backend',
      projectId: firebaseConfig.projectId,
      databaseId: firebaseConfig.firestoreDatabaseId,
      port: PORT,
    });
  };
  app.get('/api/health', healthHandler);
  app.get('/healthz', healthHandler);

  // --- 0. Backend Portal Role Verification (Strict 1-to-1 Role Isolation) ---
  app.post(
    '/api/auth/verify-role',
    rateLimit(60, 60_000),
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      try {
        const idToken = req.rawIdToken!;
        const authUser = req.authUser!;
        const expectedRoleRaw = String(req.body?.expected_role || '').trim().toLowerCase();

        if (!ALL_USER_ROLES.includes(expectedRoleRaw as UserRole)) {
          res.status(400).json({
            ok: false,
            error:
              'Invalid or missing expected_role. Must be admin, distributor, field_agent, retailer, or manufacturer.',
          });
          return;
        }
        const expectedRole = expectedRoleRaw as UserRole;

        const userProfile = await fsGetDoc<UserProfile>(fsCfg, idToken, 'users', authUser.uid);
        if (!userProfile) {
          res.status(403).json({
            ok: false,
            error: `No active RetailPulse AI role profile exists for ${authUser.email}. Contact your administrator.`,
          });
          return;
        }

        const decision = evaluatePortalAccess({
          userRole: userProfile.role,
          expectedRole,
          accountStatus: userProfile.status,
          email: authUser.email,
        });

        if (!decision.allowed) {
          res.status(403).json({
            ok: false,
            error: decision.reason || 'Role mismatch for this portal.',
            actual_role: userProfile.role,
            expected_role: expectedRole,
            authorized_dashboard: getDashboardPathForRole(userProfile.role),
          });
          return;
        }

        // Enforce active field agent status when linked to a field_agents record
        if (expectedRole === 'field_agent' && userProfile.entity_id) {
          const agentDoc = await fsGetDoc<FieldAgent>(
            fsCfg,
            idToken,
            'field_agents',
            userProfile.entity_id
          ).catch(() => null);
          if (agentDoc && agentDoc.status && agentDoc.status !== 'active') {
            res.status(403).json({
              ok: false,
              error: `Field agent profile (${agentDoc.name || authUser.email}) is currently ${agentDoc.status}. Contact your distributor.`,
            });
            return;
          }
        }

        // Enforce entity isolation checks for manufacturer accounts
        if (expectedRole === 'manufacturer') {
          if (!userProfile.entity_id) {
            res.status(403).json({
              ok: false,
              error: 'Manufacturer account is missing an assigned manufacturer_id.',
            });
            return;
          }
          const mfg = await fsGetDoc<Manufacturer>(
            fsCfg,
            idToken,
            'manufacturers',
            userProfile.entity_id
          ).catch(() => null);
          if (mfg && mfg.status !== 'active') {
            res.status(403).json({
              ok: false,
              error: `Manufacturer workspace (${mfg.name}) is currently ${mfg.status}.`,
            });
            return;
          }
        }

        res.json({
          ok: true,
          uid: authUser.uid,
          email: authUser.email,
          role: userProfile.role,
          entity_id: userProfile.entity_id || null,
          status: userProfile.status,
          redirect_path: decision.redirectPath,
        });
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to verify portal role.',
        });
      }
    }
  );

  // --- 1. Trigger Automatic Backend AI Processing After Direct Firebase Storage Upload ---
  app.post(
    '/api/distributor/queue-invoice',
    rateLimit(60, 60_000),
    requireAuth,
    upload.single('file'),
    async (req: AuthedRequest, res: Response) => {
      try {
        const idToken = req.rawIdToken!;
        const authUser = req.authUser!;

        const userProfile = await fsGetDoc<UserProfile>(fsCfg, idToken, 'users', authUser.uid);
        if (!userProfile || userProfile.status !== 'active') {
          res.status(403).json({ error: 'Active distributor or admin profile required.' });
          return;
        }
        if (userProfile.role !== 'distributor' && userProfile.role !== 'admin') {
          res.status(403).json({ error: 'Only authorized distributors can queue invoices.' });
          return;
        }

        const invoiceId = String(req.body.invoice_id || '').trim();
        const requestedDistId = String(req.body.distributor_id || '').trim();
        const distributorId =
          userProfile.role === 'admin'
            ? requestedDistId
            : String(userProfile.entity_id || '').trim();

        if (!SAFE_ID_REGEX.test(invoiceId) || !SAFE_ID_REGEX.test(distributorId)) {
          res.status(400).json({ error: 'Valid invoice_id and distributor_id are required.' });
          return;
        }
        if (userProfile.role === 'distributor' && requestedDistId && requestedDistId !== distributorId) {
          res.status(403).json({ error: 'Distributor folder mismatch.' });
          return;
        }

        // Do NOT start AI extraction until Firestore invoice record + storage path are confirmed
        const invoiceDoc = await fsGetDoc<Invoice>(fsCfg, idToken, 'invoices', invoiceId);
        if (!invoiceDoc) {
          res.status(404).json({
            error: 'Invoice record not found in Firestore. Save the invoice record before queuing AI processing.',
          });
          return;
        }
        if (invoiceDoc.distributor_id !== distributorId) {
          res.status(403).json({ error: 'Invoice does not belong to this distributor account.' });
          return;
        }
        if (!invoiceDoc.original_file_path) {
          res.status(400).json({ error: 'Invoice is missing its Firebase Storage path.' });
          return;
        }

        const dir = resolveVaultDir(invoiceId);
        const metaPath = path.join(dir, 'metadata.json');

        if (req.file) {
          const file = req.file;
          const ext = resolveCanonicalExt(file.mimetype, file.originalname);
          if (ext === 'pdf' && !isLikelyValidPdf(file.buffer)) {
            res.status(400).json({ error: 'The uploaded file is not a valid PDF document.' });
            return;
          }
          if (!fs.existsSync(metaPath)) {
            const canonicalFileName = `original.${ext}`;
            const fileHash = sha256Hex(file.buffer);
            const metadata: VaultDocumentMetadata = {
              invoice_id: invoiceId,
              distributor_id: distributorId,
              uploaded_by: authUser.uid,
              file_name: canonicalFileName,
              original_file_name: invoiceDoc.original_file_name || file.originalname || canonicalFileName,
              mime_type: file.mimetype || (ext === 'pdf' ? 'application/pdf' : 'application/octet-stream'),
              size_bytes: file.size,
              file_hash: fileHash,
              storage_path: invoiceDoc.storage_path || invoiceDoc.original_file_path,
              storage_bucket: invoiceDoc.storage_bucket || STORAGE_BUCKET,
              upload_id: invoiceDoc.upload_id,
              created_at: new Date().toISOString(),
            };
            cacheVerifiedVaultDocument(resolveVaultDir, metadata, file.buffer);
          }
        } else if (!fs.existsSync(metaPath)) {
          const check = await retrieveOriginalInvoiceDocument({
            resolveVaultDir,
            invoice: invoiceDoc,
            idToken,
            defaultBucket: STORAGE_BUCKET,
          });
          if (!check.ok) {
            res.status(404).json({ error: check.error, checked_paths: check.checkedPaths });
            return;
          }
        }

        const baseUrl = (
          process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`
        ).replace(/\/$/, '');

        setImmediate(() => {
          void runBackendAutomaticProcessing({
            invoiceId,
            distributorId,
            idToken,
            actorUid: authUser.uid,
            actorRole: userProfile.role === 'admin' ? 'admin' : 'distributor',
            actorEmail: authUser.email,
            actorEmailVerified: authUser.email_verified,
            baseUrl,
          }).catch((bgErr) => {
            console.error(`[RetailPulse Backend] Background processing error for ${invoiceId}:`, bgErr);
          });
        });

        res.status(202).json({
          ok: true,
          invoice_id: invoiceId,
          storage_path: invoiceDoc.original_file_path,
          message: 'Invoice queued for automatic backend processing.',
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to queue invoice processing.',
        });
      }
    }
  );

  // --- 1B. Reconcile Uploaded Firebase Storage PDF With Missing Firestore Record (Idempotent) ---
  app.post(
    '/api/distributor/reconcile-upload',
    rateLimit(60, 60_000),
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      try {
        const idToken = req.rawIdToken!;
        const authUser = req.authUser!;
        const userProfile = await fsGetDoc<UserProfile>(fsCfg, idToken, 'users', authUser.uid);
        if (!userProfile || userProfile.status !== 'active') {
          res.status(403).json({ error: 'Active distributor or admin profile required.' });
          return;
        }
        if (userProfile.role !== 'distributor' && userProfile.role !== 'admin') {
          res.status(403).json({ error: 'Only authorized distributors can reconcile uploads.' });
          return;
        }

        const body = (req.body || {}) as Record<string, unknown>;
        const invoiceId = String(body.invoice_id || '').trim();
        const requestedDistId = String(body.distributor_id || '').trim();
        const rawUserEntityId = typeof userProfile.entity_id === 'string' ? userProfile.entity_id : '';
        if (userProfile.role === 'distributor' && rawUserEntityId !== rawUserEntityId.trim()) {
          res.status(400).json({
            error: `Your user profile entity_id has leading or trailing whitespace ("${rawUserEntityId}"). Ask the Admin to trim users/${authUser.uid}.entity_id in Firestore or re-link your distributor account.`,
          });
          return;
        }
        const distributorId =
          userProfile.role === 'admin' ? requestedDistId : rawUserEntityId.trim();
        const storagePath = String(body.storage_path || body.original_file_path || '').trim();
        const storageBucket = String(body.storage_bucket || STORAGE_BUCKET).trim().slice(0, 160);
        const originalFileName = sanitizeFileName(String(body.original_file_name || 'original.pdf'));
        const originalFileMime = String(body.content_type || body.original_file_mime || 'application/pdf').slice(0, 120);
        const fileSize = Math.max(0, Math.round(Number(body.file_size || body.size_bytes) || 0));
        const uploadId = String(body.upload_id || sanitizeId('upl')).trim().slice(0, 128);
        const fileHash = String(body.file_hash || '').trim();

        if (!SAFE_ID_REGEX.test(invoiceId) || !SAFE_ID_REGEX.test(distributorId)) {
          res.status(400).json({ error: 'Valid invoice_id and distributor_id are required.' });
          return;
        }
        if (
          storagePath.length > 500 ||
          !isValidInvoiceStoragePath(storagePath, distributorId, invoiceId)
        ) {
          res.status(400).json({ error: 'Storage path does not match distributor/invoice folder.' });
          return;
        }
        if (fileHash.length < 16 || fileHash.length > 128) {
          res.status(400).json({ error: 'Valid SHA-256 file_hash (16-128 chars) is required.' });
          return;
        }

        const existing = await fsGetDoc<Invoice>(fsCfg, idToken, 'invoices', invoiceId);
        if (existing) {
          res.json({ ok: true, status: 'existing', invoice_id: invoiceId });
          return;
        }

        let distributorDoc: Distributor | null = null;
        let distributorLookupError = '';
        try {
          distributorDoc = await fsGetDoc<Distributor>(
            fsCfg,
            idToken,
            'distributors',
            distributorId
          );
        } catch (dErr) {
          distributorLookupError = dErr instanceof Error ? dErr.message.slice(0, 200) : String(dErr);
        }

        if (!distributorDoc && userProfile.role !== 'admin') {
          res.status(400).json({
            error: distributorLookupError
              ? `Unable to verify distributor profile distributors/${distributorId}: ${distributorLookupError}`
              : `Distributor record distributors/${distributorId} does not exist in Firestore. Ask the Admin to re-save this distributor in the Admin Portal before retrying.`,
          });
          return;
        }

        const createPayload: Record<string, unknown> = {
          invoice_id: invoiceId,
          distributor_id: distributorId,
          distributor_name: (distributorDoc?.name || userProfile.display_name || '').slice(0, 200),
          retailer_id: '',
          retailer_name: '',
          manufacturer_id: '',
          manufacturer_name: '',
          invoice_number: `PENDING-${invoiceId.slice(-6).toUpperCase()}`,
          invoice_date: new Date().toISOString().slice(0, 10),
          invoice_amount: null,
          total_pending_amount: null,
          balance_status: 'NOT_RECONCILED',
          original_file_path: storagePath,
          storage_path: storagePath,
          storage_bucket: storageBucket,
          original_file_name: originalFileName,
          original_file_mime: originalFileMime,
          content_type: originalFileMime,
          file_size: fileSize,
          upload_id: uploadId,
          document_storage_status: 'VERIFIED',
          upload_status: 'COMPLETED',
          whatsapp_document_status: 'PENDING',
          file_hash: fileHash,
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
          created_by: authUser.uid,
        };

        try {
          await fsCommitSetDoc(
            fsCfg,
            idToken,
            'invoices',
            invoiceId,
            createPayload,
            ['created_at', 'updated_at']
          );
        } catch (commitErr) {
          const msg = commitErr instanceof Error ? commitErr.message : String(commitErr);
          const syntheticFields: Record<string, FsValue> = {};
          for (const [k, v] of Object.entries(createPayload)) {
            if (v !== undefined) syntheticFields[k] = toFsValue(v);
          }
          const nowIso = new Date().toISOString();
          syntheticFields.created_at = { timestampValue: nowIso };
          syntheticFields.updated_at = { timestampValue: nowIso };
          const payloadCheck = diagnoseRawInvoiceRuleMismatch({
            rawDoc: { fields: syntheticFields },
            invoiceId,
            expectedDistributorId: distributorId,
            actorRole: userProfile.role === 'admin' ? 'admin' : 'distributor',
            isBootstrapAdmin:
              Boolean(authUser.email_verified) &&
              authUser.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL,
            emailVerified: authUser.email_verified,
            updateFields: Object.keys(createPayload),
            updateTransforms: ['created_at', 'updated_at'],
          });
          const diag = {
            role: userProfile.role,
            status: userProfile.status,
            entity_id_exact_match: rawUserEntityId === distributorId,
            entity_id_has_whitespace: rawUserEntityId !== rawUserEntityId.trim(),
            entity_id: rawUserEntityId,
            distributor_id: distributorId,
            distributor_exists: Boolean(distributorDoc),
            distributor_status: distributorDoc?.status || '<absent>',
            distributor_lookup_error: distributorLookupError || null,
            email_verified: authUser.email_verified,
            is_bootstrap_admin:
              Boolean(authUser.email_verified) &&
              authUser.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL,
            uid_matches_created_by: createPayload.created_by === authUser.uid,
            invoice_id: invoiceId,
            file_hash_len: fileHash.length,
            original_file_name_len: originalFileName.length,
            original_file_path_len: storagePath.length,
            storage_path_prefix_ok: isValidInvoiceStoragePath(
              storagePath,
              distributorId,
              invoiceId
            ),
            missing_required: payloadCheck.missing_required,
            extra_keys: payloadCheck.extra_keys,
            rule_failures: payloadCheck.rule_failures,
          };
          console.error(
            `[RetailPulse Reconcile] CREATE failed for ${invoiceId}: diag=${JSON.stringify(diag)} ${msg}`
          );
          res.status(403).json({
            error: `${msg} | diag=${JSON.stringify(diag)}`,
          });
          return;
        }

        await logBackendInvoiceEvent(idToken, {
          invoiceId,
          distributorId,
          eventType: 'UPLOADED',
          description: `Recovered pending Firebase Storage upload "${originalFileName}" (${storagePath}) into permanent Firestore ledger.`,
          actorUid: authUser.uid,
          actorRole: userProfile.role,
        }).catch(() => {});

        res.status(201).json({ ok: true, status: 'created', invoice_id: invoiceId });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to reconcile pending upload.',
        });
      }
    }
  );

  // --- 1C. Legacy Server-Assisted Distributor Upload Endpoint (Preserved for compatibility) ---
  app.post(
    '/api/distributor/upload-and-queue',
    rateLimit(60, 60_000),
    requireAuth,
    upload.single('file'),
    async (req: AuthedRequest, res: Response) => {
      try {
        const file = req.file;
        if (!file) {
          res.status(400).json({ error: 'Invoice PDF, image, or Tally XML file is required.' });
          return;
        }

        const ext = resolveCanonicalExt(file.mimetype, file.originalname);
        if (ext === 'pdf' && !isLikelyValidPdf(file.buffer)) {
          res.status(400).json({ error: 'Invalid PDF file. Ensure the file is not corrupted.' });
          return;
        }

        const idToken = req.rawIdToken!;
        const authUser = req.authUser!;

        // Server-side role verification from Firestore users/{uid}
        const userProfile = await fsGetDoc<UserProfile>(fsCfg, idToken, 'users', authUser.uid);
        if (!userProfile || userProfile.status !== 'active') {
          res.status(403).json({ error: 'Active distributor or admin profile required.' });
          return;
        }
        if (userProfile.role !== 'distributor' && userProfile.role !== 'admin') {
          res.status(403).json({ error: 'Only authorized distributors can upload invoices.' });
          return;
        }

        const distributorId =
          userProfile.role === 'admin'
            ? String(req.body.distributor_id || '').trim()
            : String(userProfile.entity_id || '').trim();

        if (!SAFE_ID_REGEX.test(distributorId)) {
          res.status(400).json({ error: 'Valid distributor organization ID is required.' });
          return;
        }

        const distributorDoc = await fsGetDoc<Distributor>(
          fsCfg,
          idToken,
          'distributors',
          distributorId
        ).catch(() => null);

        const requestedInvId = String(req.body.invoice_id || '').trim();
        const invoiceId = SAFE_ID_REGEX.test(requestedInvId) ? requestedInvId : sanitizeId('inv');
        const dir = resolveVaultDir(invoiceId);
        fs.mkdirSync(dir, { recursive: true });

        const originalDisplayName = sanitizeFileName(file.originalname);
        const canonicalFileName = `original.${ext}`;
        const destPath = path.resolve(dir, canonicalFileName);
        if (!destPath.startsWith(dir + path.sep)) {
          res.status(400).json({ error: 'Invalid filename.' });
          return;
        }

        // A. Save exact original unmodified document permanently
        fs.writeFileSync(destPath, file.buffer);
        // B. Generate SHA-256 document hash & canonical permanent-invoices path
        const fileHash = sha256Hex(file.buffer);
        const uploadId = sanitizeId('upl');
        const storagePath = buildInvoiceStoragePath(distributorId, invoiceId, ext);
        const mimeType = file.mimetype || (ext === 'pdf' ? 'application/pdf' : 'application/octet-stream');

        // Also upload to Firebase Storage permanent vault using verified caller token
        let docStorageStatus: DocumentStorageStatus = 'VERIFIED';
        const stUpload = await fsStorageUploadBuffer({
          bucket: STORAGE_BUCKET,
          objectPath: storagePath,
          buffer: file.buffer,
          contentType: mimeType,
          customMetadata: {
            uploaded_by: authUser.uid,
            distributor_id: distributorId,
            invoice_id: invoiceId,
            upload_id: uploadId,
            file_hash: fileHash,
          },
          idToken,
        });
        if (!stUpload.ok) {
          console.warn(
            `[RetailPulse Upload] Firebase Storage REST upload warning for ${storagePath}: ${stUpload.error}`
          );
          docStorageStatus = 'PENDING';
        }

        const metadata: VaultDocumentMetadata = {
          invoice_id: invoiceId,
          distributor_id: distributorId,
          uploaded_by: authUser.uid,
          file_name: canonicalFileName,
          mime_type: mimeType,
          size_bytes: file.size,
          file_hash: fileHash,
          storage_path: storagePath,
          storage_bucket: STORAGE_BUCKET,
          upload_id: uploadId,
          created_at: new Date().toISOString(),
        };
        cacheVerifiedVaultDocument(resolveVaultDir, metadata, file.buffer);

        // Create permanent Firestore invoice record immediately (idempotent on invoice_id)
        try {
          const existing = await fsGetDoc<Invoice>(fsCfg, idToken, 'invoices', invoiceId).catch(() => null);
          if (!existing) {
            await fsCommitSetDoc(
              fsCfg,
              idToken,
              'invoices',
              invoiceId,
              {
                invoice_id: invoiceId,
                distributor_id: distributorId,
                distributor_name: (distributorDoc?.name || userProfile.display_name || '').slice(0, 200),
                retailer_id: '',
                retailer_name: '',
                manufacturer_id: '',
                manufacturer_name: '',
                invoice_number: `PENDING-${invoiceId.slice(-6).toUpperCase()}`,
                invoice_date: new Date().toISOString().slice(0, 10),
                invoice_amount: null,
                total_pending_amount: null,
                balance_status: 'NOT_RECONCILED',
                original_file_path: storagePath,
                storage_path: storagePath,
                storage_bucket: STORAGE_BUCKET,
                original_file_name: originalDisplayName,
                original_file_mime: mimeType,
                content_type: mimeType,
                file_size: file.size,
                upload_id: uploadId,
                document_storage_status: docStorageStatus,
                upload_status: 'COMPLETED',
                whatsapp_document_status: 'PENDING',
                file_hash: fileHash,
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
                created_by: authUser.uid,
              },
              ['created_at', 'updated_at', 'uploaded_at']
            );
          }
        } catch (fsErr) {
          res.status(500).json({
            error:
              fsErr instanceof Error
                ? `File stored, but Firestore record creation failed: ${fsErr.message}`
                : 'File stored, but Firestore record creation failed.',
            recovery: {
              invoice_id: invoiceId,
              distributor_id: distributorId,
              original_file_path: storagePath,
              original_file_name: originalDisplayName,
              original_file_mime: metadata.mime_type,
              file_hash: fileHash,
            },
          });
          return;
        }

        await logBackendInvoiceEvent(idToken, {
          invoiceId,
          distributorId,
          eventType: 'UPLOADED',
          description: `Original file "${originalDisplayName}" permanently archived (SHA-256: ${fileHash.slice(0, 16)}…). Queued for automatic backend AI processing.`,
          actorUid: authUser.uid,
          actorRole: userProfile.role,
        }).catch(() => {});

        const baseUrl = (
          process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`
        ).replace(/\/$/, '');

        // Trigger automatic background AI processing INVISIBLY to the distributor
        setImmediate(() => {
          void runBackendAutomaticProcessing({
            invoiceId,
            distributorId,
            idToken,
            actorUid: authUser.uid,
            actorRole: userProfile.role === 'admin' ? 'admin' : 'distributor',
            actorEmail: authUser.email,
            actorEmailVerified: authUser.email_verified,
            baseUrl,
          }).catch((bgErr) => {
            console.error(`[RetailPulse Backend] Background processing error for ${invoiceId}:`, bgErr);
          });
        });

        // Distributor immediately receives confirmation — their work is complete!
        res.status(201).json({
          ok: true,
          invoice_id: invoiceId,
          original_file_path: storagePath,
          original_file_name: originalDisplayName,
          file_hash: fileHash,
          message: 'Invoice uploaded successfully',
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to upload invoice.',
        });
      }
    }
  );

  // --- 2. Admin Re-Run Backend AI Processing (Admin-Only) ---
  app.post(
    '/api/admin/reprocess-invoice',
    rateLimit(30, 60_000),
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      try {
        const idToken = req.rawIdToken!;
        const authUser = req.authUser!;
        const userProfile = await fsGetDoc<UserProfile>(fsCfg, idToken, 'users', authUser.uid);
        if (!userProfile || userProfile.role !== 'admin' || userProfile.status !== 'active') {
          res.status(403).json({ error: 'Only active administrators can re-run AI processing.' });
          return;
        }

        const invoiceId = String(req.body.invoice_id || '').trim();
        const invoice = await fsGetDoc<Invoice>(fsCfg, idToken, 'invoices', invoiceId);
        if (!invoice) {
          res.status(404).json({ error: 'Invoice record not found.' });
          return;
        }

        const baseUrl = (
          process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`
        ).replace(/\/$/, '');

        const forceReprocess = Boolean(req.body?.force_reprocess);
        const result = await runBackendAutomaticProcessing({
          invoiceId,
          distributorId: invoice.distributor_id,
          idToken,
          actorUid: authUser.uid,
          actorRole: 'admin',
          actorEmail: authUser.email,
          actorEmailVerified: authUser.email_verified,
          baseUrl,
          forceReprocess,
        });
        if (result.ok) {
          await rebuildAnalyticalWarehouseOnBackend(fsCfg, idToken).catch(() => {});
        }
        res.json(result);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Reprocessing failed.',
        });
      }
    }
  );

  // --- 2A. Admin Extraction Provider & Quota Circuit Breaker Status (Never Exposes Secrets) ---
  app.get('/api/admin/extraction-status', requireAuth, async (req: AuthedRequest, res: Response) => {
    const userProfile = await fsGetDoc<UserProfile>(
      fsCfg,
      req.rawIdToken!,
      'users',
      req.authUser!.uid
    ).catch(() => null);
    if (!userProfile || userProfile.role !== 'admin' || userProfile.status !== 'active') {
      res.status(403).json({ error: 'Active administrator access required.' });
      return;
    }
    res.json(getConfiguredProviders());
  });

  // --- 2B. Admin Automatic Sweep for Pending / Zero / Failed Invoices (Respects Quota Cooldowns!) ---
  app.post(
    '/api/admin/process-pending-invoices',
    rateLimit(20, 60_000),
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      try {
        const idToken = req.rawIdToken!;
        const authUser = req.authUser!;
        const userProfile = await fsGetDoc<UserProfile>(fsCfg, idToken, 'users', authUser.uid);
        if (!userProfile || userProfile.role !== 'admin' || userProfile.status !== 'active') {
          res.status(403).json({ error: 'Only active administrators can run the pending invoice processor.' });
          return;
        }

        const forceReprocess = Boolean(req.body?.force);
        const nowMs = Date.now();
        const invoices = await fsRunQuery<Invoice>(fsCfg, idToken, 'invoices', [], 200);
        const candidates = invoices.filter((inv) => {
          const isUnprocessed =
            inv.processing_status === 'UPLOADED' ||
            inv.processing_status === 'EXTRACTION_FAILED' ||
            inv.processing_status === 'NEEDS_RETRY' ||
            inv.processing_status === 'PROCESSING' ||
            inv.invoice_amount === null ||
            inv.invoice_amount === 0 ||
            inv.invoice_number.startsWith('PENDING-');
          if (!isUnprocessed) return false;
          if (!forceReprocess && inv.next_retry_at) {
            const retryMs = Date.parse(inv.next_retry_at);
            if (!Number.isNaN(retryMs) && retryMs > nowMs) return false;
          }
          return true;
        });

        const baseUrl = (
          process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`
        ).replace(/\/$/, '');

        const results: Array<Record<string, unknown>> = [];
        let quotaHitInSweep = false;
        for (const inv of candidates) {
          if (quotaHitInSweep && !forceReprocess) {
            results.push({
              invoiceId: inv.invoice_id,
              ok: false,
              skipped: true,
              error: 'Skipped remaining candidates in sweep because upstream daily quota is exhausted.',
            });
            continue;
          }
          try {
            const r = await runBackendAutomaticProcessing({
              invoiceId: inv.invoice_id,
              distributorId: inv.distributor_id,
              idToken,
              actorUid: authUser.uid,
              actorRole: 'admin',
              actorEmail: authUser.email,
              actorEmailVerified: authUser.email_verified,
              baseUrl,
              forceReprocess,
            });
            if (r.quotaExhausted) quotaHitInSweep = true;
            results.push(r);
          } catch (itemErr) {
            results.push({
              invoiceId: inv.invoice_id,
              ok: false,
              error: itemErr instanceof Error ? itemErr.message : 'Processing failed.',
            });
          }
        }

        if (candidates.length > 0) {
          await rebuildAnalyticalWarehouseOnBackend(fsCfg, idToken).catch(() => {});
        }

        res.json({
          ok: true,
          scanned: invoices.length,
          candidates: candidates.length,
          quotaExhausted: quotaHitInSweep,
          results,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to process pending invoices.',
        });
      }
    }
  );

  // --- 3. Legacy/Direct Upload Endpoint (Preserved for compatibility) ---
  app.post(
    '/api/invoices/upload',
    rateLimit(60, 60_000),
    requireAuth,
    upload.single('file'),
    (req: AuthedRequest, res: Response) => {
      try {
        const file = req.file;
        const invoiceId = String(req.body.invoice_id || '').trim();
        const distributorId = String(req.body.distributor_id || '').trim();

        if (!file) {
          res.status(400).json({ error: 'Invoice file is required.' });
          return;
        }
        if (!SAFE_ID_REGEX.test(invoiceId) || !SAFE_ID_REGEX.test(distributorId)) {
          res.status(400).json({ error: 'Valid invoice_id and distributor_id are required.' });
          return;
        }

        const dir = resolveVaultDir(invoiceId);
        const metaPath = path.join(dir, 'metadata.json');
        if (fs.existsSync(metaPath)) {
          res.status(409).json({ error: 'An original document already exists for this invoice ID.' });
          return;
        }

        const ext = resolveCanonicalExt(file.mimetype, file.originalname);
        const safeName = sanitizeFileName(file.originalname);
        const fileHash = sha256Hex(file.buffer);
        const storagePath = buildInvoiceStoragePath(distributorId, invoiceId, ext);
        const metadata: VaultDocumentMetadata = {
          invoice_id: invoiceId,
          distributor_id: distributorId,
          uploaded_by: req.authUser!.uid,
          file_name: `original.${ext}`,
          mime_type: file.mimetype || 'application/octet-stream',
          size_bytes: file.size,
          file_hash: fileHash,
          storage_path: storagePath,
          storage_bucket: STORAGE_BUCKET,
          created_at: new Date().toISOString(),
        };
        cacheVerifiedVaultDocument(resolveVaultDir, metadata, file.buffer);

        res.status(201).json({
          ok: true,
          invoice_id: invoiceId,
          original_file_path: storagePath,
          storage_path: storagePath,
          storage_bucket: STORAGE_BUCKET,
          original_file_name: safeName,
          original_file_mime: metadata.mime_type,
          content_type: metadata.mime_type,
          file_size: file.size,
          file_hash: fileHash,
          size_bytes: file.size,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to store original invoice.',
        });
      }
    }
  );

  // Shared helper enforcing strict RBAC + active Field Agent assignment + document integrity before granting PDF access
  async function authorizeAndRetrieveInvoicePdf(
    req: AuthedRequest,
    invoiceId: string,
    action: 'VIEW' | 'DOWNLOAD'
  ): Promise<
    | {
        ok: true;
        inv: Invoice;
        retrieved: Extract<Awaited<ReturnType<typeof retrieveOriginalInvoiceDocument>>, { ok: true }>;
        displayFileName: string;
      }
    | {
        ok: false;
        status: number;
        body: Record<string, unknown>;
      }
  > {
    if (!SAFE_ID_REGEX.test(invoiceId)) {
      return { ok: false, status: 400, body: { error: 'Valid invoice_id is required.' } };
    }

    const authUser = req.authUser!;
    const idToken = req.rawIdToken!;
    const isBootstrapAdmin =
      authUser.email?.toLowerCase() === 'houseofnari797@gmail.com' &&
      authUser.email_verified === true;

    const callerProfile = await fsGetDoc<UserProfile>(
      fsCfg,
      idToken,
      'users',
      authUser.uid
    ).catch(() => null);

    const effectiveRole: UserRole | null = callerProfile?.role || (isBootstrapAdmin ? 'admin' : null);
    const effectiveStatus: string = callerProfile?.status || (isBootstrapAdmin ? 'active' : 'inactive');
    const effectiveEntityId: string = callerProfile?.entity_id || '';

    if (!effectiveRole) {
      await recordInvoiceDocumentAccess({
        invoiceId,
        actorUid: authUser.uid,
        actorRole: 'unknown',
        actorEmail: authUser.email,
        action,
        outcome: 'DENIED',
        reason: 'Authenticated user profile not found.',
      });
      return {
        ok: false,
        status: 403,
        body: { error: 'Account profile not found or unauthorized.' },
      };
    }

    const inv = await fsGetDoc<Invoice>(fsCfg, idToken, 'invoices', invoiceId).catch(() => null);
    if (!inv) {
      await recordInvoiceDocumentAccess({
        invoiceId,
        actorUid: authUser.uid,
        actorRole: effectiveRole,
        actorEmail: authUser.email,
        action,
        outcome: 'DENIED',
        reason: 'Invoice not found or caller lacks Firestore read permission.',
      });
      return {
        ok: false,
        status: 403,
        body: { error: 'Not authorized to access this original invoice.' },
      };
    }

    let agentRecord: FieldAgent | null = null;
    let agentRetailerAssignments: FieldAgentRetailerAssignment[] = [];
    let agentInvoiceAssignments: InvoiceCollectionAssignment[] = [];

    if (effectiveRole === 'field_agent') {
      const agentId = String(effectiveEntityId || '').trim();
      if (agentId) {
        const [agentDoc, retailerAsg, invoiceAsg] = await Promise.all([
          fsGetDoc<FieldAgent>(fsCfg, idToken, 'field_agents', agentId).catch(() => null),
          fsRunQuery<FieldAgentRetailerAssignment>(
            fsCfg,
            idToken,
            'field_agent_retailer_assignments',
            [{ field: 'fieldAgentId', value: agentId }],
            500
          ).catch(() => [] as FieldAgentRetailerAssignment[]),
          fsRunQuery<InvoiceCollectionAssignment>(
            fsCfg,
            idToken,
            'invoice_collection_assignments',
            [{ field: 'fieldAgentId', value: agentId }],
            500
          ).catch(() => [] as InvoiceCollectionAssignment[]),
        ]);
        agentRecord = agentDoc;
        agentRetailerAssignments = retailerAsg;
        agentInvoiceAssignments = invoiceAsg;
      }
    }

    const policy = evaluateInvoicePdfAccessPolicy({
      actorRole: effectiveRole,
      actorStatus: effectiveStatus,
      actorEntityId: effectiveEntityId,
      invoice: inv,
      fieldAgent: agentRecord,
      retailerAssignments: agentRetailerAssignments,
      invoiceAssignments: agentInvoiceAssignments,
    });

    if (!policy.allowed) {
      await recordInvoiceDocumentAccess({
        invoiceId: inv.invoice_id,
        distributorId: inv.distributor_id,
        retailerId: inv.retailer_id,
        actorUid: authUser.uid,
        actorRole: effectiveRole,
        actorEmail: authUser.email,
        action,
        outcome: 'DENIED',
        reason: policy.reason,
        idToken,
      });
      return {
        ok: false,
        status: 403,
        body: { error: policy.reason, code: policy.code },
      };
    }

    const retrieved = await retrieveOriginalInvoiceDocument({
      resolveVaultDir,
      invoice: inv,
      idToken,
      defaultBucket: STORAGE_BUCKET,
      allowAdcFallback: true,
    });
    if (!retrieved.ok) {
      await recordInvoiceDocumentAccess({
        invoiceId: inv.invoice_id,
        distributorId: inv.distributor_id,
        retailerId: inv.retailer_id,
        actorUid: authUser.uid,
        actorRole: effectiveRole,
        actorEmail: authUser.email,
        action,
        outcome: 'MISSING_DOCUMENT',
        reason: retrieved.error,
        idToken,
      });
      return {
        ok: false,
        status: retrieved.permissionDenied ? 403 : 404,
        body: {
          error: retrieved.error,
          document_storage_status: retrieved.status,
          permission_denied: retrieved.permissionDenied,
          checked_paths: retrieved.checkedPaths,
        },
      };
    }

    const displayFileName = inv.original_file_name || retrieved.fileName;
    updateVaultSummaryMetadata(inv.invoice_id, {
      invoice_number: inv.invoice_number,
      invoice_date: inv.invoice_date,
      due_date: inv.due_date,
      distributor_name: inv.distributor_name,
      retailer_name: inv.retailer_name,
      invoice_amount: inv.invoice_amount ?? undefined,
      original_file_name: displayFileName,
    });

    await recordInvoiceDocumentAccess({
      invoiceId: inv.invoice_id,
      distributorId: inv.distributor_id,
      retailerId: inv.retailer_id,
      actorUid: authUser.uid,
      actorRole: effectiveRole,
      actorEmail: authUser.email,
      action,
      outcome: 'GRANTED',
      reason: `${policy.reason} (source: ${retrieved.source})`,
      idToken,
    });

    return { ok: true, inv, retrieved, displayFileName };
  }

  // --- 4. Generate Expiring Signed Download Link (Strict Role + Field Agent Assignment Policy + Audit) ---
  app.post(
    '/api/files/signed-url',
    rateLimit(120, 60_000),
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      try {
        const invoiceId = String(req.body.invoice_id || '').trim();
        const ttlMinutes = Math.min(60, Math.max(5, Number(req.body.ttl_minutes) || 15));
        const action: 'VIEW' | 'DOWNLOAD' =
          String(req.body.action || 'VIEW').toUpperCase() === 'DOWNLOAD' ? 'DOWNLOAD' : 'VIEW';

        const authResult = await authorizeAndRetrieveInvoicePdf(req, invoiceId, action);
        if (!authResult.ok) {
          res.status(authResult.status).json(authResult.body);
          return;
        }

        const { inv, retrieved, displayFileName } = authResult;
        const expiresAtSec = Math.floor(Date.now() / 1000) + ttlMinutes * 60;
        const sig = signDownloadParams(invoiceId, expiresAtSec);
        const baseUrl = (
          process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`
        ).replace(/\/$/, '');

        const relativeUrl = `/api/files/download/${encodeURIComponent(invoiceId)}?expires=${expiresAtSec}&sig=${sig}`;
        const downloadUrl = `${relativeUrl}&download=1`;
        const streamUrl = `/api/files/stream/${encodeURIComponent(invoiceId)}`;
        res.json({
          ok: true,
          url: relativeUrl,
          download_url: downloadUrl,
          stream_url: streamUrl,
          absolute_url: `${baseUrl}${relativeUrl}`,
          expires_at: new Date(expiresAtSec * 1000).toISOString(),
          file_name: displayFileName,
          content_type: retrieved.mimeType,
          file_size: retrieved.sizeBytes,
          sha256_hash: retrieved.fileHash,
          storage_status: 'VERIFIED' as DocumentStorageStatus,
          distributor_hidden: inv.distributor_visibility === false,
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to sign download URL.',
        });
      }
    }
  );

  // --- 4B. Authenticated Direct Original PDF Stream (Bearer ID Token -> RBAC -> Vault/Storage -> HTTP 200/206) ---
  app.options('/api/files/stream/:invoiceId', (req: Request, res: Response) => {
    applyDocumentCorsHeaders(req, res);
    res.status(204).end();
  });

  const handleAuthenticatedDocumentStream = async (req: AuthedRequest, res: Response) => {
    applyDocumentCorsHeaders(req, res);
    try {
      const invoiceId = String(req.params.invoiceId || '').trim();
      const downloadMode = req.query.download === '1';
      const action: 'VIEW' | 'DOWNLOAD' = downloadMode ? 'DOWNLOAD' : 'VIEW';

      const authResult = await authorizeAndRetrieveInvoicePdf(req, invoiceId, action);
      if (!authResult.ok) {
        res.status(authResult.status).json(authResult.body);
        return;
      }

      const { retrieved, displayFileName } = authResult;
      streamVerifiedDocumentResponse(req, res, {
        filePath: retrieved.filePath,
        mimeType: retrieved.mimeType || 'application/pdf',
        displayFileName,
        downloadMode,
        expectedSha256: retrieved.fileHash,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to stream original invoice document.',
      });
    }
  };

  app.get('/api/files/stream/:invoiceId', rateLimit(180, 60_000), requireAuth, handleAuthenticatedDocumentStream);
  app.head('/api/files/stream/:invoiceId', rateLimit(180, 60_000), requireAuth, handleAuthenticatedDocumentStream);

  // --- 5. Serve Original Tally Bill / PDF / Image via Signed Expiring URL OR Verified Retailer Link (HTTP 200/206) ---
  app.options('/api/files/download/:invoiceId', (req: Request, res: Response) => {
    applyDocumentCorsHeaders(req, res);
    res.status(204).end();
  });

  const handleSignedDocumentDownload = async (req: Request, res: Response) => {
    applyDocumentCorsHeaders(req, res);
    try {
      const invoiceId = String(req.params.invoiceId || '').trim();
      const expires = Number.parseInt(String(req.query.expires || ''), 10);
      const sig = String(req.query.sig || '');
      const retailerToken = String(req.query.token || '').trim();
      const downloadMode = req.query.download === '1';

      if (!SAFE_ID_REGEX.test(invoiceId)) {
        res.status(400).json({ error: 'Invalid invoice identifier.' });
        return;
      }

      let tokenPayload: RetailerInvoiceTokenPayload | null = null;
      if (retailerToken) {
        const verified = verifyRetailerInvoiceToken(retailerToken, invoiceId);
        if (!verified.ok) {
          await recordInvoiceDocumentAccess({
            invoiceId,
            actorUid: 'public_link',
            actorRole: 'retailer_link',
            action: downloadMode ? 'PUBLIC_LINK_DOWNLOAD' : 'PUBLIC_LINK_VIEW',
            outcome: 'DENIED',
            reason: verified.reason,
          });
          res.status(403).json({ error: verified.reason });
          return;
        }
        tokenPayload = verified.payload;
      } else if (!verifyDownloadSignature(invoiceId, expires, sig)) {
        await recordInvoiceDocumentAccess({
          invoiceId,
          actorUid: 'signed_url',
          actorRole: 'unknown',
          action: downloadMode ? 'DOWNLOAD' : 'VIEW',
          outcome: 'DENIED',
          reason: 'Invalid or expired signed invoice download URL.',
        });
        res.status(403).json({ error: 'Invalid or expired secure invoice link.' });
        return;
      }

      const dir = resolveVaultDir(invoiceId);
      const metaPath = path.join(dir, 'metadata.json');
      let metadata: VaultDocumentMetadata | null = null;
      let filePath = '';

      if (fs.existsSync(metaPath)) {
        metadata = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as VaultDocumentMetadata;
        const candidatePath = path.resolve(dir, metadata.file_name);
        if (candidatePath.startsWith(dir + path.sep) && fs.existsSync(candidatePath)) {
          filePath = candidatePath;
        }
      }

      // If local vault is cold (e.g. Cloud Run cold start) and retailer token is valid, fetch via ADC
      if (!filePath && tokenPayload) {
        const retrieved = await retrieveOriginalInvoiceDocument({
          resolveVaultDir,
          invoice: {
            invoice_id: tokenPayload.invoiceId,
            distributor_id: tokenPayload.distributorId,
            original_file_path: buildInvoiceStoragePath(
              tokenPayload.distributorId,
              tokenPayload.invoiceId,
              'pdf'
            ),
            storage_path: buildInvoiceStoragePath(
              tokenPayload.distributorId,
              tokenPayload.invoiceId,
              'pdf'
            ),
            storage_bucket: STORAGE_BUCKET,
            original_file_name: `${tokenPayload.invoiceNumber || tokenPayload.invoiceId}.pdf`,
            original_file_mime: 'application/pdf',
            content_type: 'application/pdf',
            file_hash: '',
          },
          defaultBucket: STORAGE_BUCKET,
          allowAdcFallback: true,
        });
        if (retrieved.ok) {
          metadata = retrieved.metadata;
          filePath = retrieved.filePath;
        }
      }

      if (!metadata || !filePath || !fs.existsSync(filePath)) {
        if (tokenPayload) {
          await recordInvoiceDocumentAccess({
            invoiceId,
            distributorId: tokenPayload.distributorId,
            retailerId: tokenPayload.retailerId,
            actorUid: `retailer:${tokenPayload.retailerId}`,
            actorRole: 'retailer_link',
            action: downloadMode ? 'PUBLIC_LINK_DOWNLOAD' : 'PUBLIC_LINK_VIEW',
            outcome: 'MISSING_DOCUMENT',
            reason: 'Original invoice document missing from storage.',
          });
        }
        res.status(404).json({ error: 'Original invoice file not found.' });
        return;
      }

      if (tokenPayload && req.method === 'GET' && !req.headers.range) {
        await recordInvoiceDocumentAccess({
          invoiceId,
          distributorId: tokenPayload.distributorId,
          retailerId: tokenPayload.retailerId,
          actorUid: `retailer:${tokenPayload.retailerId}`,
          actorRole: 'retailer_link',
          action: downloadMode ? 'PUBLIC_LINK_DOWNLOAD' : 'PUBLIC_LINK_VIEW',
          outcome: 'GRANTED',
          reason: 'Original invoice streamed via verified WhatsApp secure link.',
        });
      }

      const displayFileName =
        metadata.original_file_name ||
        (tokenPayload?.invoiceNumber
          ? `${tokenPayload.invoiceNumber}${path.extname(metadata.file_name) || '.pdf'}`
          : metadata.file_name);

      streamVerifiedDocumentResponse(req, res, {
        filePath,
        mimeType: metadata.mime_type || 'application/pdf',
        displayFileName,
        downloadMode,
        expectedSha256: metadata.file_hash,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to stream invoice file.',
      });
    }
  };

  app.get('/api/files/download/:invoiceId', rateLimit(180, 60_000), handleSignedDocumentDownload);
  app.head('/api/files/download/:invoiceId', rateLimit(180, 60_000), handleSignedDocumentDownload);

  // --- 5B. Secure Retailer Invoice Metadata Endpoint (WhatsApp Expiring Link, No Firebase Secrets Exposed) ---
  app.get('/api/public/invoice-meta/:invoiceId', rateLimit(90, 60_000), async (req: Request, res: Response) => {
    try {
      const invoiceId = String(req.params.invoiceId || '').trim();
      const rawToken = String(req.query.token || '').trim();
      if (!SAFE_ID_REGEX.test(invoiceId) || !rawToken) {
        res.status(403).json({ error: 'Valid secure invoice token is required.' });
        return;
      }

      const verified = verifyRetailerInvoiceToken(rawToken, invoiceId);
      if (!verified.ok) {
        await recordInvoiceDocumentAccess({
          invoiceId,
          actorUid: 'public_link',
          actorRole: 'retailer_link',
          action: 'PUBLIC_LINK_VIEW',
          outcome: 'DENIED',
          reason: verified.reason,
        });
        res.status(403).json({ error: verified.reason });
        return;
      }

      const payload = verified.payload;
      let metadata: VaultDocumentMetadata | null = null;
      let pdfAvailable = false;

      const dir = resolveVaultDir(invoiceId);
      const metaPath = path.join(dir, 'metadata.json');
      if (fs.existsSync(metaPath)) {
        metadata = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as VaultDocumentMetadata;
        const candidatePath = path.resolve(dir, metadata.file_name);
        pdfAvailable = candidatePath.startsWith(dir + path.sep) && fs.existsSync(candidatePath);
      }

      if (!pdfAvailable) {
        const retrieved = await retrieveOriginalInvoiceDocument({
          resolveVaultDir,
          invoice: {
            invoice_id: payload.invoiceId,
            distributor_id: payload.distributorId,
            original_file_path: buildInvoiceStoragePath(
              payload.distributorId,
              payload.invoiceId,
              'pdf'
            ),
            storage_path: buildInvoiceStoragePath(
              payload.distributorId,
              payload.invoiceId,
              'pdf'
            ),
            storage_bucket: STORAGE_BUCKET,
            original_file_name: `${payload.invoiceNumber || payload.invoiceId}.pdf`,
            original_file_mime: 'application/pdf',
            content_type: 'application/pdf',
            file_hash: '',
          },
          defaultBucket: STORAGE_BUCKET,
          allowAdcFallback: true,
        });
        if (retrieved.ok) {
          metadata = retrieved.metadata;
          pdfAvailable = true;
        }
      }

      if (!pdfAvailable) {
        await recordInvoiceDocumentAccess({
          invoiceId,
          distributorId: payload.distributorId,
          retailerId: payload.retailerId,
          actorUid: `retailer:${payload.retailerId}`,
          actorRole: 'retailer_link',
          action: 'PUBLIC_LINK_VIEW',
          outcome: 'MISSING_DOCUMENT',
          reason: 'Original invoice PDF is unavailable for this secure link.',
        });
        res.status(404).json({
          error: 'Original invoice PDF is currently unavailable. Please contact your distributor.',
          document_storage_status: 'MISSING',
        });
        return;
      }

      const encodedId = encodeURIComponent(invoiceId);
      const encodedToken = encodeURIComponent(rawToken);
      res.json({
        ok: true,
        invoice_id: invoiceId,
        invoice_number: payload.invoiceNumber || metadata?.invoice_number || invoiceId,
        invoice_date: payload.invoiceDate || metadata?.invoice_date || '',
        due_date: payload.dueDate || metadata?.due_date || '',
        distributor_name: payload.distributorName || metadata?.distributor_name || 'Distributor',
        retailer_name: payload.retailerName || metadata?.retailer_name || 'Retailer',
        invoice_amount: payload.invoiceAmount ?? metadata?.invoice_amount ?? null,
        file_name:
          metadata?.original_file_name ||
          metadata?.file_name ||
          `${payload.invoiceNumber || invoiceId}.pdf`,
        content_type: metadata?.mime_type || 'application/pdf',
        file_size: metadata?.size_bytes || 0,
        sha256_hash: metadata?.file_hash || '',
        expires_at: new Date(payload.exp * 1000).toISOString(),
        view_url: `/api/files/download/${encodedId}?token=${encodedToken}`,
        download_url: `/api/files/download/${encodedId}?token=${encodedToken}&download=1`,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to load secure invoice.',
      });
    }
  });

  // --- 6. Zoho CPaaS WhatsApp Config Health (Admin Only, Never Exposes Secrets) ---
  app.get('/api/whatsapp/config-status', requireAuth, async (req: AuthedRequest, res: Response) => {
    const userProfile = await fsGetDoc<UserProfile>(
      fsCfg,
      req.rawIdToken!,
      'users',
      req.authUser!.uid
    ).catch(() => null);
    if (!userProfile || userProfile.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required.' });
      return;
    }
    res.json({
      endpoint: ZOHO_CPAA_ENDPOINT,
      agent_alias: process.env.ZOHO_AGENT_ALIAS?.trim() || DEFAULT_ZOHO_AGENT_ALIAS,
      has_api_key: Boolean(process.env.ZOHO_API_KEY?.trim()),
      has_from_number: Boolean(process.env.WHATSAPP_FROM_NUMBER?.trim()),
      has_template_key: Boolean(process.env.WHATSAPP_TEMPLATE_KEY?.trim()),
      from_number_masked: process.env.WHATSAPP_FROM_NUMBER?.trim()
        ? `****${process.env.WHATSAPP_FROM_NUMBER.trim().slice(-4)}`
        : '',
    });
  });

  // --- 7. Zoho CPaaS WhatsApp Send & Retry (Admin-Only Manual Retry with Pending Balance Breakdown) ---
  async function handleAdminWhatsAppDispatch(req: AuthedRequest, res: Response): Promise<void> {
    try {
      const userProfile = await fsGetDoc<UserProfile>(
        fsCfg,
        req.rawIdToken!,
        'users',
        req.authUser!.uid
      ).catch(() => null);
      if (!userProfile || userProfile.role !== 'admin' || userProfile.status !== 'active') {
        res.status(403).json({ error: 'Only active administrators can dispatch or retry WhatsApp messages.' });
        return;
      }

      const body = req.body as Record<string, unknown>;
      const invoiceId = String(body.invoice_id || '').trim();
      if (!SAFE_ID_REGEX.test(invoiceId)) {
        res.status(400).json({ error: 'Valid invoice_id is required.' });
        return;
      }

      // Guard: NEVER dispatch live WhatsApp payment demand for TEST_DOCUMENT / SAMPLE / DRAFT invoices
      const existingInv = await fsGetDoc<Invoice>(fsCfg, req.rawIdToken!, 'invoices', invoiceId).catch(
        () => null
      );
      if (existingInv?.document_type === 'TEST_DOCUMENT') {
        res.status(200).json({
          ok: false,
          status: 'SKIPPED_TEST_DOCUMENT',
          client_reference: invoiceId,
          recipient_phone: '',
          template_key: '',
          zoho_message_id: '',
          zoho_request_id: '',
          message_preview: '',
          error: 'WhatsApp dispatch blocked: this invoice is flagged as a TEST_DOCUMENT / SAMPLE / DRAFT and is not payable.',
        });
        return;
      }

      const prevRaw = body.previous_outstanding;
      const totalPendRaw = body.total_pending_amount;
      const reconciliationRequired = Boolean(body.reconciliation_required);

      const balance: PendingBalanceBreakdown = {
        previousOutstanding:
          prevRaw === null || prevRaw === undefined || !Number.isFinite(Number(prevRaw))
            ? null
            : Number(prevRaw),
        currentInvoiceAmount: Number(body.invoice_amount) || 0,
        verifiedPayments: Number(body.verified_payments_applied) || 0,
        approvedAdjustments: Number(body.approved_adjustments_applied) || 0,
        totalPendingAmount:
          totalPendRaw === null || totalPendRaw === undefined || !Number.isFinite(Number(totalPendRaw))
            ? null
            : Number(totalPendRaw),
        balanceStatus: reconciliationRequired ? 'NOT_RECONCILED' : 'RECONCILED',
        reconciliationRequired,
        basis: reconciliationRequired ? 'UNKNOWN_PREVIOUS_BALANCE' : 'RETAILER_LEDGER',
      };

      const baseUrl = (
        process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`
      ).replace(/\/$/, '');

      // Retrieve and integrity-verify the actual original invoice PDF BEFORE WhatsApp dispatch
      if (!existingInv) {
        res.status(200).json({
          ok: false,
          status: 'FAILED',
          whatsapp_document_status: 'BLOCKED',
          document_storage_status: 'MISSING',
          client_reference: invoiceId,
          recipient_phone: '',
          template_key: '',
          zoho_message_id: '',
          zoho_request_id: '',
          message_preview: '',
          error: `Invoice record ${invoiceId} not found in Firestore. WhatsApp PDF dispatch blocked.`,
        });
        return;
      }

      const retrieved = await retrieveOriginalInvoiceDocument({
        resolveVaultDir,
        invoice: existingInv,
        idToken: req.rawIdToken!,
        defaultBucket: STORAGE_BUCKET,
      });

      if (!retrieved.ok) {
        const missingNow = new Date().toISOString();
        await fsCommitUpdateDoc(
          fsCfg,
          req.rawIdToken!,
          'invoices',
          invoiceId,
          {
            document_storage_status: retrieved.status,
            whatsapp_status: 'DOCUMENT_MISSING',
            whatsapp_document_status: 'DELIVERY_BLOCKED',
            last_error: retrieved.error.slice(0, 480),
          },
          ['updated_at']
        ).catch(() => {});

        const missingLogId = sanitizeId('wa');
        await fsCommitSetDoc(
          fsCfg,
          req.rawIdToken!,
          'whatsapp_logs',
          missingLogId,
          {
            log_id: missingLogId,
            invoice_id: invoiceId,
            distributor_id: existingInv.distributor_id,
            retailer_id: existingInv.retailer_id || '',
            recipient_phone: String(body.retailer_mobile || ''),
            template_key: '',
            client_reference: invoiceId,
            provider_message_id: '',
            zoho_message_id: '',
            zoho_request_id: '',
            document_name: existingInv.original_file_name || `${existingInv.invoice_number || invoiceId}.pdf`,
            document_storage_path: existingInv.storage_path || existingInv.original_file_path || '',
            message_type: 'INVOICE_ORIGINAL_PDF',
            secure_invoice_link: '',
            status: 'DOCUMENT_MISSING',
            failed_at: missingNow,
            failure_reason: retrieved.error.slice(0, 500),
            error_message: retrieved.error.slice(0, 500),
            api_response: JSON.stringify({ blocked: true, reason: 'DOCUMENT_MISSING' }),
            attempt_count: 1,
          },
          ['created_at', 'updated_at']
        ).catch(() => {});

        await logBackendInvoiceEvent(req.rawIdToken!, {
          invoiceId,
          distributorId: existingInv.distributor_id,
          retailerId: existingInv.retailer_id || '',
          eventType: 'STORAGE_DOCUMENT_MISSING',
          description: `WhatsApp dispatch blocked (DOCUMENT_MISSING): ${retrieved.error.slice(0, 400)}`,
          actorUid: req.authUser!.uid,
          actorRole: 'admin',
        }).catch(() => {});

        res.status(200).json({
          ok: false,
          status: 'DOCUMENT_MISSING',
          whatsapp_document_status: 'DELIVERY_BLOCKED',
          document_storage_status: retrieved.status,
          client_reference: invoiceId,
          recipient_phone: String(body.retailer_mobile || ''),
          template_key: '',
          zoho_message_id: '',
          zoho_request_id: '',
          message_preview: '',
          error: retrieved.error,
        });
        return;
      }

      const result = await sendZohoWhatsApp({
        invoiceId,
        distributorId: existingInv.distributor_id,
        retailerId: existingInv.retailer_id || String(body.retailer_id || ''),
        processingStatus: String(body.processing_status || existingInv.processing_status || ''),
        retailerName: String(body.retailer_name || existingInv.retailer_name || 'Retailer'),
        retailerMobile: String(body.retailer_mobile || ''),
        distributorName: String(body.distributor_name || existingInv.distributor_name || 'Distributor'),
        invoiceNumber: String(body.invoice_number || existingInv.invoice_number || invoiceId),
        invoiceAmount: Number(body.invoice_amount ?? existingInv.invoice_amount) || 0,
        invoiceDate: String(body.invoice_date || existingInv.invoice_date || ''),
        dueDate: String(body.due_date || existingInv.due_date || ''),
        storagePath: retrieved.storagePath,
        balance,
        baseUrl,
        templateKeyOverride: body.template_key_override ? String(body.template_key_override) : undefined,
        fromNumberOverride: body.from_number_override ? String(body.from_number_override) : undefined,
        attachment: {
          buffer: retrieved.buffer,
          mimeType: retrieved.mimeType,
          fileName: existingInv.original_file_name || retrieved.fileName,
          expectedHash: retrieved.fileHash,
        },
      });

      const logId = sanitizeId('wa');
      await fsCommitSetDoc(
        fsCfg,
        req.rawIdToken!,
        'whatsapp_logs',
        logId,
        {
          log_id: logId,
          invoice_id: invoiceId,
          distributor_id: existingInv.distributor_id,
          retailer_id: existingInv.retailer_id || '',
          recipient_phone: result.recipient_phone || '',
          template_key: (result.template_key || '').slice(0, 128),
          client_reference: invoiceId,
          provider_message_id: (result.zoho_message_id || '').slice(0, 160),
          zoho_message_id: (result.zoho_message_id || '').slice(0, 160),
          zoho_request_id: (result.zoho_request_id || '').slice(0, 160),
          document_name: (result.document_name || '').slice(0, 180),
          document_storage_path: (result.document_storage_path || '').slice(0, 300),
          message_type: result.message_type || 'INVOICE_ORIGINAL_PDF',
          secure_invoice_link: (result.secure_invoice_link || '').slice(0, 600),
          status: result.status,
          sent_at: result.sent_at || '',
          failed_at: result.failed_at || '',
          failure_reason: (result.failure_reason || result.error || '').slice(0, 500),
          error_message: (result.error || '').slice(0, 500),
          api_response: (result.api_response || '').slice(0, 980),
          attempt_count: 1,
        },
        ['created_at', 'updated_at']
      ).catch(() => {});

      await fsCommitUpdateDoc(
        fsCfg,
        req.rawIdToken!,
        'invoices',
        invoiceId,
        {
          document_storage_status: 'VERIFIED',
          storage_path: retrieved.storagePath,
          storage_bucket: retrieved.storageBucket,
          content_type: retrieved.mimeType,
          file_size: retrieved.sizeBytes,
          whatsapp_status: result.status,
          whatsapp_document_status: result.whatsapp_document_status,
          whatsapp_message_preview: result.message_preview.slice(0, 1980),
          whatsapp_api_response: result.api_response.slice(0, 980),
        },
        ['updated_at']
      ).catch(() => {});

      res.status(200).json({ ...result, document_storage_status: 'VERIFIED' });
    } catch (err) {
      res.status(200).json({
        ok: false,
        status: 'PROCESS_FAILED',
        whatsapp_document_status: 'FAILED',
        client_reference: String(req.body?.invoice_id || ''),
        recipient_phone: String(req.body?.retailer_mobile || ''),
        template_key: '',
        zoho_message_id: '',
        zoho_request_id: '',
        message_preview: '',
        error: err instanceof Error ? err.message : 'Unexpected WhatsApp dispatch error.',
      });
    }
  }

  app.post('/api/whatsapp/send', rateLimit(40, 60_000), requireAuth, handleAdminWhatsAppDispatch);
  app.post('/api/whatsapp/retry', rateLimit(30, 60_000), requireAuth, handleAdminWhatsAppDispatch);

  // --- 7B. Admin Verify & Repair Permanent Original Invoice Storage ---
  app.post(
    '/api/admin/repair-invoice-storage',
    rateLimit(20, 60_000),
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      try {
        const idToken = req.rawIdToken!;
        const authUser = req.authUser!;
        const userProfile = await fsGetDoc<UserProfile>(fsCfg, idToken, 'users', authUser.uid);
        if (!userProfile || userProfile.role !== 'admin' || userProfile.status !== 'active') {
          res.status(403).json({ error: 'Only active administrators can verify or repair invoice storage.' });
          return;
        }

        const requestedId = String(req.body?.invoice_id || '').trim();
        let targets: Invoice[] = [];
        if (requestedId) {
          if (!SAFE_ID_REGEX.test(requestedId)) {
            res.status(400).json({ error: 'Invalid invoice_id.' });
            return;
          }
          const single = await fsGetDoc<Invoice>(fsCfg, idToken, 'invoices', requestedId);
          if (!single) {
            res.status(404).json({ error: `Invoice ${requestedId} not found in Firestore.` });
            return;
          }
          targets = [single];
        } else {
          targets = await fsRunQuery<Invoice>(fsCfg, idToken, 'invoices', [], 200);
        }

        let verified = 0;
        let restored = 0;
        let missing = 0;
        let corrupted = 0;
        const results: Array<Record<string, unknown>> = [];

        for (const inv of targets) {
          const check = await retrieveOriginalInvoiceDocument({
            resolveVaultDir,
            invoice: inv,
            idToken,
            defaultBucket: STORAGE_BUCKET,
          });

          if (check.ok) {
            verified += 1;
            let didCopyToPermanent = false;
            let finalPath = check.storagePath;

            // If recovered from local cache or legacy `invoices/` path, attempt to preserve copy in canonical permanent-invoices/
            if (check.source === 'LOCAL_VAULT' || check.source === 'FIREBASE_STORAGE_LEGACY') {
              const ext = path.extname(check.fileName).replace('.', '') || 'pdf';
              const canonicalPath = buildInvoiceStoragePath(inv.distributor_id, inv.invoice_id, ext);
              if (canonicalPath !== inv.storage_path) {
                const up = await fsStorageUploadBuffer({
                  bucket: STORAGE_BUCKET,
                  objectPath: canonicalPath,
                  buffer: check.buffer,
                  contentType: check.mimeType,
                  customMetadata: {
                    uploaded_by: authUser.uid,
                    distributor_id: inv.distributor_id,
                    invoice_id: inv.invoice_id,
                    repaired_from: check.storagePath,
                    file_hash: check.fileHash,
                  },
                  idToken,
                });
                if (up.ok) {
                  finalPath = canonicalPath;
                  didCopyToPermanent = true;
                  restored += 1;
                }
              }
            }

            await fsCommitUpdateDoc(
              fsCfg,
              idToken,
              'invoices',
              inv.invoice_id,
              {
                document_storage_status: 'VERIFIED',
                upload_status: 'COMPLETED',
                storage_path: finalPath,
                storage_bucket: check.storageBucket,
                content_type: check.mimeType,
                file_size: check.sizeBytes,
                original_file_mime: check.mimeType,
              },
              ['updated_at']
            ).catch(() => {});

            if (didCopyToPermanent || inv.document_storage_status !== 'VERIFIED') {
              await logBackendInvoiceEvent(idToken, {
                invoiceId: inv.invoice_id,
                distributorId: inv.distributor_id,
                retailerId: inv.retailer_id || '',
                eventType: 'STORAGE_VERIFIED',
                description: didCopyToPermanent
                  ? `Original invoice recovered from ${check.source} (${check.storagePath}) and copied to permanent vault (${finalPath}, ${check.sizeBytes} bytes).`
                  : `Original invoice verified in ${check.source} (${finalPath}, ${check.sizeBytes} bytes, SHA-256 confirmed).`,
                actorUid: authUser.uid,
                actorRole: 'admin',
              }).catch(() => {});
            }

            results.push({
              invoice_id: inv.invoice_id,
              distributor_id: inv.distributor_id,
              ok: true,
              document_storage_status: 'VERIFIED',
              storage_path: finalPath,
              storage_bucket: check.storageBucket,
              file_size: check.sizeBytes,
              content_type: check.mimeType,
              source: check.source,
              restored: didCopyToPermanent,
              checked_paths: check.checkedPaths,
            });
          } else {
            if (check.status === 'CORRUPTED') corrupted += 1;
            else missing += 1;

            await fsCommitUpdateDoc(
              fsCfg,
              idToken,
              'invoices',
              inv.invoice_id,
              {
                document_storage_status: check.status,
                whatsapp_document_status: 'BLOCKED',
                last_error: check.error.slice(0, 480),
              },
              ['updated_at']
            ).catch(() => {});

            await logBackendInvoiceEvent(idToken, {
              invoiceId: inv.invoice_id,
              distributorId: inv.distributor_id,
              retailerId: inv.retailer_id || '',
              eventType: 'STORAGE_DOCUMENT_MISSING',
              description: `${check.error.slice(0, 400)} Action required: distributor must re-upload original PDF.`,
              actorUid: authUser.uid,
              actorRole: 'admin',
            }).catch(() => {});

            results.push({
              invoice_id: inv.invoice_id,
              distributor_id: inv.distributor_id,
              ok: false,
              document_storage_status: check.status,
              whatsapp_document_status: 'BLOCKED',
              checked_paths: check.checkedPaths,
              error: check.error,
            });
          }
        }

        res.json({
          ok: true,
          scanned: targets.length,
          verified,
          restored,
          missing,
          corrupted,
          results,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Storage repair sweep failed.',
        });
      }
    }
  );

  // --- 7C. Re-Upload Missing Original Invoice PDF Onto Existing invoice_id (No Duplicate Invoice!) ---
  app.post(
    '/api/distributor/reupload-original',
    rateLimit(30, 60_000),
    requireAuth,
    upload.single('file'),
    async (req: AuthedRequest, res: Response) => {
      try {
        const idToken = req.rawIdToken!;
        const authUser = req.authUser!;
        const file = req.file;
        if (!file) {
          res.status(400).json({ error: 'Original invoice file is required.' });
          return;
        }

        const userProfile = await fsGetDoc<UserProfile>(fsCfg, idToken, 'users', authUser.uid);
        if (!userProfile || userProfile.status !== 'active') {
          res.status(403).json({ error: 'Active distributor or admin profile required.' });
          return;
        }
        if (userProfile.role !== 'admin' && userProfile.role !== 'distributor') {
          res.status(403).json({ error: 'Only admins or owning distributors can re-upload original invoices.' });
          return;
        }

        const invoiceId = String(req.body.invoice_id || '').trim();
        if (!SAFE_ID_REGEX.test(invoiceId)) {
          res.status(400).json({ error: 'Valid invoice_id is required.' });
          return;
        }

        const existingInv = await fsGetDoc<Invoice>(fsCfg, idToken, 'invoices', invoiceId);
        if (!existingInv) {
          res.status(404).json({ error: `Invoice ${invoiceId} not found.` });
          return;
        }
        if (userProfile.role === 'distributor' && existingInv.distributor_id !== userProfile.entity_id) {
          res.status(403).json({ error: 'You can only re-upload originals for your own distributor invoices.' });
          return;
        }

        const ext = resolveCanonicalExt(file.mimetype, file.originalname);
        const mimeType = file.mimetype || (ext === 'pdf' ? 'application/pdf' : 'application/octet-stream');
        if (ext === 'pdf' && !isLikelyValidPdf(file.buffer)) {
          res.status(400).json({ error: 'The uploaded file is not a valid PDF (%PDF- signature missing).' });
          return;
        }

        const fileHash = sha256Hex(file.buffer);
        const uploadId = String(req.body.upload_id || sanitizeId('upl')).trim().slice(0, 128);
        const storagePath = buildInvoiceStoragePath(existingInv.distributor_id, invoiceId, ext);
        const storageBucket = String(req.body.storage_bucket || STORAGE_BUCKET).trim().slice(0, 160);
        const alreadyInStorage = req.body.already_in_storage === '1';

        if (!alreadyInStorage) {
          const stUpload = await fsStorageUploadBuffer({
            bucket: storageBucket,
            objectPath: storagePath,
            buffer: file.buffer,
            contentType: mimeType,
            customMetadata: {
              uploaded_by: authUser.uid,
              distributor_id: existingInv.distributor_id,
              invoice_id: invoiceId,
              upload_id: uploadId,
              file_hash: fileHash,
              reupload: 'true',
            },
            idToken,
          });
          if (!stUpload.ok && stUpload.status !== 409 && stUpload.status !== 412) {
            console.warn(
              `[RetailPulse Reupload] Storage REST upload warning for ${storagePath}: ${stUpload.error}`
            );
          }
        }

        const canonicalFileName = `original.${ext}`;
        const metadata: VaultDocumentMetadata = {
          invoice_id: invoiceId,
          distributor_id: existingInv.distributor_id,
          uploaded_by: authUser.uid,
          file_name: canonicalFileName,
          mime_type: mimeType,
          size_bytes: file.size,
          file_hash: fileHash,
          storage_path: storagePath,
          storage_bucket: storageBucket,
          upload_id: uploadId,
          created_at: new Date().toISOString(),
        };
        cacheVerifiedVaultDocument(resolveVaultDir, metadata, file.buffer);

        const updatePayload: Record<string, unknown> = {
          storage_path: storagePath,
          storage_bucket: storageBucket,
          content_type: mimeType,
          file_size: file.size,
          upload_id: uploadId,
          document_storage_status: 'VERIFIED',
          upload_status: 'COMPLETED',
          whatsapp_document_status: 'PENDING',
          last_error: '',
        };
        // Admin may also update immutable original_file_path/file_hash if repairing a corrupt/legacy entry
        if (userProfile.role === 'admin') {
          updatePayload.original_file_path = storagePath;
          updatePayload.original_file_name = sanitizeFileName(file.originalname);
          updatePayload.original_file_mime = mimeType;
          updatePayload.file_hash = fileHash;
        }

        await fsCommitUpdateDoc(
          fsCfg,
          idToken,
          'invoices',
          invoiceId,
          updatePayload,
          ['updated_at', 'uploaded_at']
        );

        await logBackendInvoiceEvent(idToken, {
          invoiceId,
          distributorId: existingInv.distributor_id,
          retailerId: existingInv.retailer_id || '',
          eventType: 'ORIGINAL_REUPLOADED',
          description: `Original invoice "${sanitizeFileName(file.originalname)}" re-uploaded and verified (${storagePath}, ${file.size} bytes, SHA-256: ${fileHash.slice(0, 14)}…).`,
          actorUid: authUser.uid,
          actorRole: userProfile.role,
        }).catch(() => {});

        res.json({
          ok: true,
          invoice_id: invoiceId,
          storage_path: storagePath,
          storage_bucket: storageBucket,
          content_type: mimeType,
          file_size: file.size,
          file_hash: fileHash,
          document_storage_status: 'VERIFIED',
          message: 'Original invoice PDF restored and verified in permanent vault.',
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Original invoice re-upload failed.',
        });
      }
    }
  );

  // --- 8. Zoho CPaaS Delivery Confirmation Webhook (Only marks DELIVERED/READ on real provider confirmation) ---
  const seenWebhookEventKeys = new Map<string, number>();
  const pendingWebhookEvents: Array<{
    event_key: string;
    client_reference: string;
    message_id: string;
    status: string;
    error_message: string;
    event_timestamp: string;
  }> = [];

  app.post('/api/webhooks/zoho-whatsapp', rateLimit(120, 60_000), async (req: Request, res: Response) => {
    const webhookSecret = process.env.ZOHO_WEBHOOK_SECRET?.trim();
    if (webhookSecret) {
      const provided = String(req.headers['x-zoho-webhook-secret'] || '').trim();
      if (!provided || provided !== webhookSecret) {
        res.status(401).json({ error: 'Invalid webhook secret.' });
        return;
      }
    }
    const payload = (req.body || {}) as Record<string, unknown>;
    const rawStatus = String(payload.status || payload.event || '').trim();
    const normalizedStatus = normalizeZohoWebhookStatus(rawStatus);
    const clientReference = String(payload.client_reference || payload.clientReference || '').trim();
    const messageId = String(payload.message_id || payload.messageId || '').trim();
    const eventTs = String(payload.timestamp || new Date().toISOString()).trim();
    const errorMessage = String(payload.error_message || payload.error || payload.reason || '').trim().slice(0, 450);

    const eventKey = `${messageId || clientReference}:${normalizedStatus || rawStatus.toUpperCase()}:${eventTs}`;
    const isDuplicate = seenWebhookEventKeys.has(eventKey);
    if (!isDuplicate && eventKey.length > 4) {
      seenWebhookEventKeys.set(eventKey, Date.now());
      if (seenWebhookEventKeys.size > 2000) {
        const oldestKey = seenWebhookEventKeys.keys().next().value;
        if (oldestKey) seenWebhookEventKeys.delete(oldestKey);
      }
      pendingWebhookEvents.push({
        event_key: eventKey,
        client_reference: clientReference,
        message_id: messageId,
        status: normalizedStatus || rawStatus.toUpperCase() || 'UNKNOWN',
        error_message: errorMessage,
        event_timestamp: eventTs,
      });
      if (pendingWebhookEvents.length > 500) {
        pendingWebhookEvents.shift();
      }
    }

    const isDelivered = normalizedStatus === 'DELIVERED' || normalizedStatus === 'READ';
    console.info('[RetailPulse Webhook] Zoho WhatsApp event received:', {
      client_reference: clientReference,
      message_id: messageId,
      status: normalizedStatus || rawStatus || 'UNKNOWN',
      duplicate: isDuplicate,
      delivered_confirmed: isDelivered,
    });
    res.json({
      ok: true,
      received: true,
      duplicate: isDuplicate,
      normalized_status: normalizedStatus,
      delivered_confirmed: isDelivered,
      note: isDuplicate
        ? 'Duplicate callback ignored safely.'
        : isDelivered
          ? 'Real provider delivery confirmation queued for authenticated Firestore sync.'
          : 'Webhook event recorded.',
    });
  });

  app.get('/api/webhooks/zoho-whatsapp/pending-events', requireAuth, rateLimit(60, 60_000), async (req: Request, res: Response) => {
    const authUser = (req as Request & { authUser?: { uid: string; email?: string; email_verified?: boolean }; rawIdToken?: string }).authUser;
    const rawIdToken = (req as Request & { rawIdToken?: string }).rawIdToken;
    if (!authUser || !rawIdToken) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const profile = await fsGetDoc<UserProfile>(fsCfg, rawIdToken, 'users', authUser.uid).catch(() => null);
    const isAdmin =
      (authUser.email?.toLowerCase() === 'houseofnari797@gmail.com' && authUser.email_verified) ||
      (profile?.role === 'admin' && profile.status === 'active');
    if (!isAdmin) {
      res.status(403).json({ error: 'Admin access required.' });
      return;
    }
    res.json({ ok: true, events: pendingWebhookEvents.slice(-100) });
  });

  // --- 8B. Apply Real Zoho CPaaS Webhook Callbacks to Firestore whatsapp_logs & invoices ---
  app.post('/api/webhooks/zoho-whatsapp/sync', requireAuth, rateLimit(30, 60_000), async (req: AuthedRequest, res: Response) => {
    try {
      const authUser = req.authUser!;
      const idToken = req.rawIdToken!;
      const profile = await fsGetDoc<UserProfile>(fsCfg, idToken, 'users', authUser.uid).catch(() => null);
      const isBootstrapAdmin =
        authUser.email?.toLowerCase() === 'houseofnari797@gmail.com' && authUser.email_verified === true;
      const isAdmin = isBootstrapAdmin || (profile?.role === 'admin' && profile.status === 'active');
      const isDistributor = profile?.role === 'distributor' && profile.status === 'active' && Boolean(profile.entity_id);
      if (!isAdmin && !isDistributor) {
        res.status(403).json({ error: 'Admin or Distributor access required to sync Zoho callbacks.' });
        return;
      }

      if (pendingWebhookEvents.length === 0) {
        res.json({ ok: true, applied: 0, remaining: 0, message: 'No pending Zoho callback events.' });
        return;
      }

      const logFilters = isAdmin
        ? []
        : [{ field: 'distributor_id', value: String(profile!.entity_id || '') }];
      const logs = await fsRunQuery<WhatsAppLog>(fsCfg, idToken, 'whatsapp_logs', logFilters, 1000).catch(
        () => [] as WhatsAppLog[]
      );

      let applied = 0;
      const remaining: typeof pendingWebhookEvents = [];

      for (const evt of pendingWebhookEvents) {
        const matchedLog = logs.find(
          (l) =>
            (evt.message_id &&
              (l.provider_message_id === evt.message_id || l.zoho_message_id === evt.message_id)) ||
            (evt.client_reference && (l.invoice_id === evt.client_reference || l.client_reference === evt.client_reference))
        );
        if (!matchedLog) {
          remaining.push(evt);
          continue;
        }
        const normalized = normalizeZohoWebhookStatus(evt.status);
        if (!normalized) {
          continue;
        }
        if (
          !shouldApplyWhatsAppStatusUpdate({
            currentStatus: matchedLog.status,
            incomingStatus: normalized,
            currentEventKey: matchedLog.last_event_key,
            incomingEventKey: evt.event_key,
          })
        ) {
          continue;
        }

        const logPatch: Record<string, unknown> = {
          status: normalized,
          last_event_key: evt.event_key.slice(0, 180),
        };
        if (evt.message_id && !matchedLog.provider_message_id) {
          logPatch.provider_message_id = evt.message_id.slice(0, 160);
          logPatch.zoho_message_id = evt.message_id.slice(0, 160);
        }
        if (normalized === 'SENT') logPatch.sent_at = evt.event_timestamp;
        if (normalized === 'DELIVERED') logPatch.delivered_at = evt.event_timestamp;
        if (normalized === 'READ') logPatch.read_at = evt.event_timestamp;
        if (normalized === 'FAILED') {
          logPatch.failed_at = evt.event_timestamp;
          logPatch.failure_reason = evt.error_message || 'Provider delivery failed';
          logPatch.error_message = evt.error_message || 'Provider delivery failed';
        }

        await fsCommitUpdateDoc(fsCfg, idToken, 'whatsapp_logs', matchedLog.log_id, logPatch, ['updated_at']).catch(
          () => {}
        );

        const invPatch: Record<string, unknown> = {
          whatsapp_status: normalized,
        };
        if (normalized === 'DELIVERED' || normalized === 'READ') {
          invPatch.whatsapp_document_status = 'DELIVERED';
        } else if (normalized === 'SENT') {
          invPatch.whatsapp_document_status = 'ATTACHED_SENT';
        } else if (normalized === 'FAILED') {
          invPatch.whatsapp_document_status = 'FAILED';
        }
        await fsCommitUpdateDoc(fsCfg, idToken, 'invoices', matchedLog.invoice_id, invPatch, ['updated_at']).catch(
          () => {}
        );
        applied += 1;
      }

      pendingWebhookEvents.length = 0;
      pendingWebhookEvents.push(...remaining);

      res.json({
        ok: true,
        applied,
        remaining: pendingWebhookEvents.length,
        message: `Synced ${applied} real Zoho WhatsApp callback(s) to Firestore.`,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to sync Zoho WhatsApp callbacks.',
      });
    }
  });

  // --- 8C. Admin Original Invoice PDF, Access Audit & WhatsApp Document Monitoring ---
  app.get('/api/admin/document-monitoring', requireAuth, rateLimit(60, 60_000), async (req: AuthedRequest, res: Response) => {
    try {
      const authUser = req.authUser!;
      const idToken = req.rawIdToken!;
      const profile = await fsGetDoc<UserProfile>(fsCfg, idToken, 'users', authUser.uid).catch(() => null);
      const isBootstrapAdmin =
        authUser.email?.toLowerCase() === 'houseofnari797@gmail.com' && authUser.email_verified === true;
      const isAdmin = isBootstrapAdmin || (profile?.role === 'admin' && profile.status === 'active');
      if (!isAdmin) {
        res.status(403).json({ error: 'Admin access required.' });
        return;
      }

      const [invoices, waLogs, events, distributors, retailers] = await Promise.all([
        fsRunQuery<Invoice>(fsCfg, idToken, 'invoices', [], 1000).catch(() => [] as Invoice[]),
        fsRunQuery<WhatsAppLog>(fsCfg, idToken, 'whatsapp_logs', [], 1000).catch(() => [] as WhatsAppLog[]),
        fsRunQuery<{
          event_id: string;
          invoice_id: string;
          distributor_id: string;
          retailer_id?: string;
          event_type: string;
          description: string;
          actor_uid: string;
          actor_role: string;
          created_at?: string;
        }>(fsCfg, idToken, 'invoice_events', [], 1000).catch(() => []),
        fsRunQuery<Distributor>(fsCfg, idToken, 'distributors', [], 500).catch(() => [] as Distributor[]),
        fsRunQuery<Retailer>(fsCfg, idToken, 'retailers', [], 1000).catch(() => [] as Retailer[]),
      ]);

      const distMap = new Map(distributors.map((d) => [d.distributor_id, d.name]));
      const retMap = new Map(retailers.map((r) => [r.retailer_id, r]));

      const invoicesPdfStatus = invoices
        .map((inv) => {
          const avail = deriveInvoicePdfAvailability(inv);
          const ret = inv.retailer_id ? retMap.get(inv.retailer_id) : undefined;
          return {
            invoice_id: inv.invoice_id,
            invoice_number: inv.invoice_number || inv.invoice_id,
            invoice_date: inv.invoice_date || '',
            due_date: inv.due_date || '',
            invoice_amount: Number(inv.invoice_amount) || 0,
            distributor_id: inv.distributor_id,
            distributor_name: inv.distributor_name || distMap.get(inv.distributor_id) || inv.distributor_id,
            retailer_id: inv.retailer_id || '',
            retailer_name: ret?.shop_name || inv.retailer_name || 'Unmatched',
            retailer_mobile: ret?.mobile || '',
            mapping_status: inv.mapping_status || '',
            distributor_hidden: inv.distributor_visibility === false,
            original_file_name: inv.original_file_name || '',
            original_file_path: inv.storage_path || inv.original_file_path || '',
            content_type: inv.content_type || inv.original_file_mime || '',
            file_size: Number(inv.file_size) || 0,
            sha256_hash: inv.file_hash || '',
            storage_status: avail.storage_status,
            pdf_available: avail.pdf_available,
            availability_label: avail.pdf_available
              ? 'Original PDF Ready'
              : avail.storage_status === 'CORRUPTED'
                ? 'Corrupted PDF'
                : 'Original PDF Missing',
            whatsapp_status: inv.whatsapp_status || 'NOT_SENT',
            whatsapp_document_status: inv.whatsapp_document_status || 'NOT_SENT',
            created_at: String(inv.created_at || ''),
          };
        })
        .sort((a, b) => b.created_at.localeCompare(a.created_at));

      const missingPdfInvoices = invoicesPdfStatus.filter(
        (row) => !row.pdf_available || row.storage_status === 'MISSING' || row.storage_status === 'CORRUPTED'
      );

      const persistedAccessEvents: DocumentAccessAuditRecord[] = events
        .filter((e) =>
          ['PDF_VIEWED', 'PDF_DOWNLOADED', 'PDF_ACCESS_DENIED', 'PDF_DOCUMENT_MISSING'].includes(
            String(e.event_type || '')
          )
        )
        .map((e) => ({
          access_id: e.event_id,
          invoice_id: e.invoice_id,
          distributor_id: e.distributor_id,
          retailer_id: e.retailer_id || '',
          actor_uid: e.actor_uid,
          actor_role: e.actor_role,
          action:
            e.event_type === 'PDF_DOWNLOADED'
              ? 'DOWNLOAD'
              : e.event_type === 'PDF_VIEWED'
                ? 'VIEW'
                : 'VIEW',
          outcome:
            e.event_type === 'PDF_ACCESS_DENIED'
              ? 'DENIED'
              : e.event_type === 'PDF_DOCUMENT_MISSING'
                ? 'MISSING_DOCUMENT'
                : 'GRANTED',
          reason: e.description,
          created_at: e.created_at || '',
        }));

      const seenAccessIds = new Set<string>();
      const combinedAccessHistory: DocumentAccessAuditRecord[] = [
        ...documentAccessAuditBuffer,
        ...persistedAccessEvents,
      ]
        .filter((item) => {
          const key = `${item.invoice_id}:${item.actor_uid}:${item.outcome}:${item.created_at.slice(0, 19)}`;
          if (seenAccessIds.has(key)) return false;
          seenAccessIds.add(key);
          return true;
        })
        .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
        .slice(0, 300);

      const failedPdfAccessAttempts = combinedAccessHistory.filter(
        (e) => e.outcome === 'DENIED' || e.outcome === 'MISSING_DOCUMENT'
      );

      const whatsappDeliveries = [...waLogs]
        .sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')))
        .slice(0, 300);

      const failedWhatsappDeliveries = whatsappDeliveries.filter((l) =>
        ['FAILED', 'PROCESS_FAILED', 'DOCUMENT_MISSING', 'DELIVERY_BLOCKED', 'BLOCKED_UNVERIFIED_RECIPIENT'].includes(
          l.status
        )
      );

      res.json({
        ok: true,
        summary: {
          total_invoices: invoicesPdfStatus.length,
          verified_pdfs: invoicesPdfStatus.filter((i) => i.pdf_available).length,
          missing_or_corrupt_pdfs: missingPdfInvoices.length,
          hidden_by_distributor_preserved: invoicesPdfStatus.filter((i) => i.distributor_hidden && i.pdf_available).length,
          total_access_events: combinedAccessHistory.length,
          denied_access_attempts: failedPdfAccessAttempts.length,
          whatsapp_sent_or_delivered: whatsappDeliveries.filter((l) =>
            ['SENT', 'DELIVERED', 'READ', 'QUEUED', 'DOCUMENT_PREPARED'].includes(l.status)
          ).length,
          whatsapp_failed_or_missing: failedWhatsappDeliveries.length,
          pending_webhook_callbacks: pendingWebhookEvents.length,
        },
        invoices_pdf_status: invoicesPdfStatus.slice(0, 300),
        missing_pdf_invoices: missingPdfInvoices,
        document_access_history: combinedAccessHistory,
        failed_pdf_access_attempts: failedPdfAccessAttempts,
        whatsapp_document_deliveries: whatsappDeliveries,
        failed_whatsapp_deliveries: failedWhatsappDeliveries,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load document monitoring report.',
      });
    }
  });

  // --- 9. Manufacturer Market Intelligence, 1,000-Metric Catalog, AI Analyst & Consulting Exports ---
  registerManufacturerIntelligenceRoutes(app, {
    fsCfg,
    requireAuth,
    rateLimit,
  });

  // --- 10. Platform Upgrade: WhatsApp Tracking, Subscriptions, UPI QR, Field Agents & Collections ---
  registerPlatformUpgradeRoutes(app, {
    fsCfg,
    requireAuth,
    rateLimit,
    storageBucket: STORAGE_BUCKET,
  });

  // --- 11. Automatic Retailer Creation, Multi-Distributor Mapping & Audited Merge ---
  registerRetailerRoutes({
    app,
    fsCfg,
    requireAuth,
    rateLimit,
  });

  // --- 12. Retailer Outstanding, Bill-Wise Payments & Account Statements ---
  registerAccountsReceivableRoutes({
    app,
    fsCfg,
    requireAuth,
    rateLimit,
  });

  // --- 13. Area-Wise Agent Territories, Invoice Collection Tasks & Control Centre ---
  registerTerritoryCollectionRoutes({
    app,
    fsCfg,
    requireAuth,
    rateLimit,
  });

  // --- API JSON Error Handler (Multer file size/type errors never return HTML) ---
  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: 'File is too large. Maximum allowed invoice file size is 15 MB.',
          code: err.code,
        });
        return;
      }
      res.status(400).json({
        error: err.message || 'Invalid file upload request.',
        code: err.code,
      });
      return;
    }
    const statusCode =
      err && typeof err === 'object' && 'statusCode' in err && Number.isFinite(Number((err as { statusCode?: unknown }).statusCode))
        ? Number((err as { statusCode?: unknown }).statusCode)
        : 500;
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    res.status(statusCode).json({ error: message });
  });

  // --- Mount Vite Dev Middleware or Serve Built SPA ---
  const distDir = path.resolve(ROOT_DIR, 'dist');
  const distIndexPath = path.join(distDir, 'index.html');
  const hasBuiltDist = fs.existsSync(distIndexPath);
  const isProd =
    process.env.NODE_ENV === 'production' ||
    (process.env.NODE_ENV !== 'development' && hasBuiltDist);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(
      express.static(distDir, {
        index: false,
        maxAge: '1h',
      })
    );
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found.' });
        return;
      }
      if (!fs.existsSync(distIndexPath)) {
        res.status(503).send('RetailPulse AI frontend build not found. Run npm run build.');
        return;
      }
      res.sendFile(distIndexPath);
    });
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(
      `RetailPulse AI server running in ${isProd ? 'production' : 'development'} mode on http://${HOST}:${PORT}`
    );
  });

  const gracefulShutdown = (signal: string) => {
    console.log(`[RetailPulse Server] Received ${signal}, shutting down gracefully...`);
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start RetailPulse AI server:', err);
  process.exit(1);
});
