import type {
  CreditAdjustment,
  Distributor,
  DistributorRetailerMapping,
  DocumentType,
  ExtractedInvoiceData,
  Invoice,
  InvoiceItem,
  InvoiceValidationResult,
  MappingSource,
  PaymentRecord,
  PendingBalanceBreakdown,
  RegistrationSource,
  RegistrationStatus,
  Retailer,
  RetailerMatchResult,
  UserRole,
  ValidationStatus,
} from '../types/domain.ts';

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const PINCODE_REGEX = /\b([1-9][0-9]{5})\b/;
const VALID_GST_STATE_CODES = new Set([
  '01','02','03','04','05','06','07','08','09','10','11','12','13','14','15','16','17','18','19','20',
  '21','22','23','24','25','26','27','28','29','30','31','32','33','34','35','36','37','38','97','99',
]);

export function validateGstin(gstin: string | undefined | null): boolean {
  if (!gstin) return false;
  const normalized = gstin.trim().toUpperCase();
  if (!GSTIN_REGEX.test(normalized)) return false;
  const stateCode = normalized.slice(0, 2);
  return VALID_GST_STATE_CODES.has(stateCode);
}

export function extractPincode(text: string | undefined | null): string {
  if (!text) return '';
  const match = text.match(PINCODE_REGEX);
  return match ? match[1] : '';
}

export function normalizeIndianPhone(phone: string | undefined | null): string {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `+91${digits}`;
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `+91${digits.slice(1)}`;
  return '';
}

export function isValidVerifiedIndianMobile(phone: string | undefined | null): boolean {
  const normalized = normalizeIndianPhone(phone);
  return /^\+91[6-9][0-9]{9}$/.test(normalized);
}

export function normalizeTextKey(val: string | undefined | null): string {
  return (val || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function sanitizeId(prefix: string, raw?: string): string {
  const base = (raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  const combined = base ? `${prefix}_${base}_${ts}_${rand}` : `${prefix}_${ts}_${rand}`;
  return combined.slice(0, 120);
}

export function buildMappingId(distributorId: string, retailerId: string): string {
  const d = distributorId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 56);
  const r = retailerId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 56);
  return `${d}__${r}`.slice(0, 128);
}

export function buildIdempotencyKey(fileHash: string, processingVersion: string): string {
  const h = (fileHash || '').trim().toLowerCase().slice(0, 64);
  const v = (processingVersion || 'v2').trim().replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 24);
  return `${h}:${v}`;
}

export function buildDeterministicJobId(invoiceId: string, processingVersion: string): string {
  const inv = (invoiceId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 96);
  const v = (processingVersion || 'v2').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20);
  return `job_${inv}_${v}`.slice(0, 128);
}

/**
 * Generates a deterministic retailer_id using GSTIN as the primary key,
 * or verified Indian mobile number as the secondary key.
 * Returns null if neither reliable identifier exists (never invent an identity from name alone).
 */
export function buildDeterministicRetailerId(params: {
  gstin?: string | null;
  mobile?: string | null;
}): { retailerId: string; keyType: 'GSTIN' | 'MOBILE' } | null {
  const normalizedGstin = String(params.gstin || '').trim().toUpperCase();
  if (validateGstin(normalizedGstin)) {
    return {
      retailerId: `ret_gstin_${normalizedGstin.toLowerCase()}`.slice(0, 120),
      keyType: 'GSTIN',
    };
  }
  const normalizedMobile = normalizeIndianPhone(params.mobile);
  if (normalizedMobile && isValidVerifiedIndianMobile(normalizedMobile)) {
    const digits = normalizedMobile.replace(/\D/g, '');
    return {
      retailerId: `ret_mob_${digits}`.slice(0, 120),
      keyType: 'MOBILE',
    };
  }
  return null;
}

const TEST_DOCUMENT_PATTERNS: RegExp[] = [
  /\bsample\s*\/\s*draft\b/i,
  /\bnot\s+valid\s+for\s+gst\s+filing\b/i,
  /\bnot\s+valid\s+for\s+payment\b/i,
  /\bsample\s*\/\s*not\s+payable\b/i,
  /\bfictional\s+sample\s+invoice\b/i,
  /\btest\s+invoice\b/i,
  /\bdemo\s+invoice\b/i,
  /\billustrative\s+tax\s+figures\b/i,
  /\bnot\s+payable\b/i,
  /\bfor\s+demonstration\b/i,
  /^rp-demo-/i,
];

/**
 * Detects explicit sample, draft, demo, or test document markers so that
 * live WhatsApp payment demands are never sent for non-production bills.
 */
export function detectDocumentType(params: {
  extracted?: Partial<ExtractedInvoiceData> | null;
  fileName?: string;
  rawText?: string;
}): { documentType: DocumentType; markersFound: string[] } {
  const markersFound: string[] = [];
  const ext = params.extracted;

  if (ext?.is_sample_or_draft) {
    markersFound.push('FLAGGED_SAMPLE_OR_DRAFT');
  }
  if (Array.isArray(ext?.document_markers)) {
    for (const m of ext.document_markers) {
      const s = String(m || '').trim();
      if (s && !markersFound.includes(s)) markersFound.push(s.slice(0, 80));
    }
  }

  const haystacks = [
    params.rawText || '',
    ext?.invoice_number || '',
    ext?.payment_terms || '',
    params.fileName || '',
    (ext?.document_markers || []).join(' '),
  ].filter(Boolean);

  for (const text of haystacks) {
    for (const re of TEST_DOCUMENT_PATTERNS) {
      const match = text.match(re);
      if (match) {
        const label = match[0].trim().slice(0, 60);
        if (!markersFound.includes(label)) markersFound.push(label);
      }
    }
  }

  if (markersFound.length > 0) {
    return { documentType: 'TEST_DOCUMENT', markersFound };
  }
  return { documentType: 'PRODUCTION_INVOICE', markersFound: [] };
}

export type SellerDistributorMatchStatus =
  | 'MATCH'
  | 'SELLER_DISTRIBUTOR_MISMATCH'
  | 'SELLER_GSTIN_MISSING'
  | 'DISTRIBUTOR_GSTIN_MISSING';

/**
 * Compares the extracted seller GSTIN against the authenticated distributor's registered GSTIN.
 * On mismatch, callers MUST flag SELLER_DISTRIBUTOR_MISMATCH and NOT silently reassign.
 */
export function validateSellerDistributorMatch(
  extractedSellerGstin: string | undefined | null,
  registeredDistributor: Pick<Distributor, 'gstin'> | null | undefined
): { status: SellerDistributorMatchStatus; sellerGstin: string; registeredGstin: string; reason: string } {
  const sellerGstin = String(extractedSellerGstin || '').trim().toUpperCase();
  const registeredGstin = String(registeredDistributor?.gstin || '').trim().toUpperCase();

  if (!sellerGstin) {
    return {
      status: 'SELLER_GSTIN_MISSING',
      sellerGstin: '',
      registeredGstin,
      reason: 'Seller GSTIN was not present on the invoice.',
    };
  }
  if (!registeredGstin) {
    return {
      status: 'DISTRIBUTOR_GSTIN_MISSING',
      sellerGstin,
      registeredGstin: '',
      reason: 'Authenticated distributor profile has no registered GSTIN configured.',
    };
  }
  if (sellerGstin === registeredGstin) {
    return {
      status: 'MATCH',
      sellerGstin,
      registeredGstin,
      reason: 'Seller GSTIN matches the authenticated distributor GSTIN.',
    };
  }
  return {
    status: 'SELLER_DISTRIBUTOR_MISMATCH',
    sellerGstin,
    registeredGstin,
    reason: `Seller GSTIN on invoice (${sellerGstin}) does not match authenticated distributor GSTIN (${registeredGstin}).`,
  };
}

export type ExtractionErrorKind =
  | 'QUOTA_DAILY_EXHAUSTED'
  | 'RATE_LIMITED_RPM'
  | 'AUTH_OR_CONFIG'
  | 'INVALID_DOCUMENT'
  | 'TRANSIENT';

export interface ClassifiedExtractionError {
  kind: ExtractionErrorKind;
  httpStatus: number | null;
  retryAfterMs: number | null;
  shouldRetryImmediately: boolean;
  shouldAutoScheduleRetry: boolean;
  cooldownMs: number;
  message: string;
}

export function parseRetryAfterMs(input: unknown): number | null {
  if (input === null || input === undefined) return null;
  const raw = String(input).trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const secs = Number(raw);
    return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : null;
  }
  const secMatch = raw.match(/retry\s*(?:in|after)\s*(\d+(?:\.\d+)?)\s*s/i);
  if (secMatch) {
    const secs = Number(secMatch[1]);
    return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : null;
  }
  const parsedDate = Date.parse(raw);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, parsedDate - Date.now());
  }
  return null;
}

export function msUntilNextUtcMidnight(nowMs = Date.now(), bufferMs = 5 * 60_000): number {
  const now = new Date(nowMs);
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0);
  return Math.max(bufferMs, next - nowMs + bufferMs);
}

/**
 * Classifies Gemini / Document AI / Vision errors so daily quota exhaustion (429 RPD)
 * trips the circuit breaker instead of retrying endlessly.
 */
export function classifyExtractionError(
  err: unknown,
  retryAfterHeader?: string | null,
  nowMs = Date.now()
): ClassifiedExtractionError {
  const msg = err instanceof Error ? err.message : String(err || 'Unknown extraction error');
  const statusMatch = msg.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
  const errStatus =
    err && typeof err === 'object' && 'status' in err && Number.isFinite(Number((err as { status?: unknown }).status))
      ? Number((err as { status?: unknown }).status)
      : statusMatch
      ? Number(statusMatch[1])
      : null;

  const retryAfterMs = parseRetryAfterMs(retryAfterHeader) ?? parseRetryAfterMs(msg);
  const isAuthOrConfig =
    errStatus === 401 ||
    errStatus === 403 ||
    /API_KEY|GEMINI_API_KEY|PERMISSION_DENIED|UNAUTHENTICATED|not configured|deprecated/i.test(msg);

  if (isAuthOrConfig) {
    return {
      kind: 'AUTH_OR_CONFIG',
      httpStatus: errStatus,
      retryAfterMs,
      shouldRetryImmediately: false,
      shouldAutoScheduleRetry: false,
      cooldownMs: 30 * 60_000,
      message: msg,
    };
  }

  const is429 = errStatus === 429 || /rate\s*limit|too\s*many\s*requests|RESOURCE_EXHAUSTED|quota\s*exceeded/i.test(msg);
  const isDailyQuota =
    is429 &&
    /per\s*day|daily|requests\s*per\s*day|\bRPD\b|limit\s*20\b|GenerateRequestsPerDay/i.test(msg);

  if (isDailyQuota) {
    const cooldownMs = Math.max(retryAfterMs ?? 0, msUntilNextUtcMidnight(nowMs));
    return {
      kind: 'QUOTA_DAILY_EXHAUSTED',
      httpStatus: 429,
      retryAfterMs: cooldownMs,
      shouldRetryImmediately: false,
      shouldAutoScheduleRetry: false,
      cooldownMs,
      message: msg,
    };
  }

  if (is429) {
    const cooldownMs = Math.max(retryAfterMs ?? 60_000, 15_000);
    return {
      kind: 'RATE_LIMITED_RPM',
      httpStatus: 429,
      retryAfterMs: cooldownMs,
      shouldRetryImmediately: false,
      shouldAutoScheduleRetry: false,
      cooldownMs,
      message: msg,
    };
  }

  if (errStatus === 400 || /invalid\s+pdf|corrupted|unsupported\s+file|empty\s+extraction/i.test(msg)) {
    return {
      kind: 'INVALID_DOCUMENT',
      httpStatus: errStatus,
      retryAfterMs: null,
      shouldRetryImmediately: false,
      shouldAutoScheduleRetry: false,
      cooldownMs: 0,
      message: msg,
    };
  }

  return {
    kind: 'TRANSIENT',
    httpStatus: errStatus,
    retryAfterMs,
    shouldRetryImmediately: true,
    shouldAutoScheduleRetry: true,
    cooldownMs: retryAfterMs ?? 30_000,
    message: msg,
  };
}

/**
 * 4-tier automatic retailer matching priority:
 * 1. Exact retailer GSTIN match
 * 2. Verified mobile number match
 * 3. Normalized shop name + address + pincode match
 * 4. Existing retailer account information (normalized shop name match)
 */
export function matchRetailer(
  extracted: Partial<ExtractedInvoiceData>,
  retailers: Retailer[],
  manualRetailerId?: string
): RetailerMatchResult {
  const activeRetailers = retailers.filter((r) => r.status === 'active');

  if (manualRetailerId) {
    const manual = activeRetailers.find((r) => r.retailer_id === manualRetailerId);
    if (manual) {
      return { retailer: manual, matchedBy: 'MANUAL', confidence: 1.0 };
    }
  }

  // Priority 1: Exact retailer GSTIN match
  const extGstin = (extracted.retailer_gstin || '').trim().toUpperCase();
  if (extGstin && extGstin.length >= 10) {
    const byGstin = activeRetailers.find(
      (r) => (r.gstin || '').trim().toUpperCase() === extGstin
    );
    if (byGstin) {
      return { retailer: byGstin, matchedBy: 'GSTIN', confidence: 1.0 };
    }
  }

  // Priority 2: Verified mobile number match
  const extPhone = normalizeIndianPhone(extracted.retailer_mobile);
  if (extPhone) {
    const byPhone = activeRetailers.find(
      (r) => normalizeIndianPhone(r.mobile) === extPhone
    );
    if (byPhone) {
      return { retailer: byPhone, matchedBy: 'MOBILE', confidence: 0.96 };
    }
  }

  // Priority 3: Normalized shop name + address + pincode match
  const extName = normalizeTextKey(extracted.retailer_name);
  const extAddr = normalizeTextKey(extracted.retailer_address);
  const extPin =
    (extracted.retailer_pincode || '').replace(/\D/g, '').slice(0, 6) ||
    extractPincode(extracted.retailer_address);

  if (extName.length >= 3 && (extPin || extAddr.length >= 5)) {
    const byComposite = activeRetailers.find((r) => {
      const rName = normalizeTextKey(r.shop_name);
      const rAddr = normalizeTextKey(r.address);
      const rPin = (r.pincode || '').replace(/\D/g, '').slice(0, 6) || extractPincode(r.address);
      const nameMatches =
        rName === extName ||
        (rName.length >= 4 && extName.length >= 4 && (rName.includes(extName) || extName.includes(rName)));
      if (!nameMatches) return false;
      if (extPin && rPin && extPin === rPin) return true;
      if (extAddr.length >= 5 && rAddr.length >= 5 && (rAddr.includes(extAddr) || extAddr.includes(rAddr))) {
        return true;
      }
      return false;
    });
    if (byComposite) {
      return { retailer: byComposite, matchedBy: 'SHOP_NAME_ADDRESS_PINCODE', confidence: 0.9 };
    }
  }

  // Priority 4: Existing retailer account information (normalized shop name match)
  if (extName.length >= 4) {
    const byName = activeRetailers.find((r) => {
      const candidate = normalizeTextKey(r.shop_name);
      return (
        candidate === extName ||
        (candidate.length >= 5 && (candidate.includes(extName) || extName.includes(candidate)))
      );
    });
    if (byName) {
      return { retailer: byName, matchedBy: 'EXISTING_ACCOUNT', confidence: 0.82 };
    }
  }

  return { retailer: null, matchedBy: 'NONE', confidence: 0 };
}

/**
 * Builds a provisional auto-registered retailer record from validated invoice fields.
 * Uses GSTIN as primary deterministic identifier, or verified Indian mobile as secondary.
 * Returns null if neither reliable identifier exists (never invent a retailer identity).
 */
export function buildProvisionalRetailerDraft(params: {
  extracted: Partial<ExtractedInvoiceData>;
  distributorId: string;
}): {
  retailer_id: string;
  shop_name: string;
  gstin: string;
  owner_email: string;
  mobile: string;
  mobile_verified: boolean;
  address: string;
  pincode: string;
  is_provisional: boolean;
  registration_source: RegistrationSource;
  registration_status: RegistrationStatus;
  assigned_distributor_id: string;
  status: 'active';
} | null {
  const shopName = String(params.extracted.retailer_name || '').trim();
  if (shopName.length < 2) return null;

  const rawGstin = String(params.extracted.retailer_gstin || '').trim().toUpperCase().slice(0, 15);
  const validGstin = validateGstin(rawGstin) ? rawGstin : '';
  const mobile = normalizeIndianPhone(params.extracted.retailer_mobile);
  const mobileVerified = Boolean(mobile && isValidVerifiedIndianMobile(mobile));
  const address = String(params.extracted.retailer_address || '').trim().slice(0, 400);
  const pincode =
    String(params.extracted.retailer_pincode || '').replace(/\D/g, '').slice(0, 6) ||
    extractPincode(address);

  // Strict identifier requirement: GSTIN primary, verified mobile secondary; never invent identity
  const idInfo = buildDeterministicRetailerId({
    gstin: validGstin,
    mobile: mobileVerified ? mobile : '',
  });
  if (!idInfo) return null;

  return {
    retailer_id: idInfo.retailerId,
    shop_name: shopName.slice(0, 200),
    gstin: validGstin,
    owner_email: '',
    mobile: mobile ? mobile.slice(0, 20) : '',
    mobile_verified: mobileVerified,
    address,
    pincode,
    is_provisional: true,
    registration_source: 'AUTO_INVOICE_REGISTRATION',
    registration_status: idInfo.keyType === 'GSTIN' ? 'AUTO_REGISTERED' : 'PROVISIONAL',
    assigned_distributor_id: params.distributorId.slice(0, 128),
    status: 'active',
  };
}

/**
 * Computes an updated Distributor-Retailer mapping record (many-to-many).
 * Never overwrites another distributor's relationship.
 */
export function buildUpdatedMappingRecord(params: {
  existing?: DistributorRetailerMapping | null;
  distributorId: string;
  distributorName?: string;
  retailer: Pick<Retailer, 'retailer_id' | 'shop_name' | 'gstin' | 'is_provisional'>;
  mappingSource: MappingSource;
  mappingConfidence: number;
  invoiceDate: string;
  invoiceAmount: number | null;
  isDuplicate: boolean;
}): Omit<DistributorRetailerMapping, 'created_at' | 'updated_at'> {
  const mappingId = buildMappingId(params.distributorId, params.retailer.retailer_id);
  const safeAmount =
    !params.isDuplicate && params.invoiceAmount !== null && Number.isFinite(Number(params.invoiceAmount))
      ? Math.max(0, Number(params.invoiceAmount))
      : 0;
  const dateStr = (params.invoiceDate || new Date().toISOString().slice(0, 10)).slice(0, 40);

  if (params.existing) {
    const existingCount = Number(params.existing.total_invoice_count) || 0;
    const existingValue = Number(params.existing.total_invoice_value) || 0;
    return {
      mapping_id: mappingId,
      distributor_id: params.distributorId,
      distributor_name: (params.distributorName || params.existing.distributor_name || '').slice(0, 200),
      retailer_id: params.retailer.retailer_id,
      retailer_name: (params.retailer.shop_name || params.existing.retailer_name || '').slice(0, 200),
      retailer_gstin: (params.retailer.gstin || params.existing.retailer_gstin || '').slice(0, 15),
      mapping_source:
        params.mappingConfidence >= (params.existing.mapping_confidence || 0)
          ? params.mappingSource
          : params.existing.mapping_source,
      mapping_confidence: Math.max(params.existing.mapping_confidence || 0, params.mappingConfidence),
      first_invoice_date: params.existing.first_invoice_date || dateStr,
      last_invoice_date: dateStr,
      total_invoice_count: params.isDuplicate ? existingCount : existingCount + 1,
      total_invoice_value: Number((existingValue + safeAmount).toFixed(2)),
      relationship_status: params.retailer.is_provisional ? 'PROVISIONAL' : 'ACTIVE',
    };
  }

  return {
    mapping_id: mappingId,
    distributor_id: params.distributorId,
    distributor_name: (params.distributorName || '').slice(0, 200),
    retailer_id: params.retailer.retailer_id,
    retailer_name: (params.retailer.shop_name || '').slice(0, 200),
    retailer_gstin: (params.retailer.gstin || '').slice(0, 15),
    mapping_source: params.mappingSource,
    mapping_confidence: params.mappingConfidence,
    first_invoice_date: dateStr,
    last_invoice_date: dateStr,
    total_invoice_count: params.isDuplicate ? 0 : 1,
    total_invoice_value: Number(safeAmount.toFixed(2)),
    relationship_status: params.retailer.is_provisional ? 'PROVISIONAL' : 'ACTIVE',
  };
}

export function computeRetryBackoffMs(retryCount: number, baseMs = 30_000, maxMs = 15 * 60_000): number {
  const safeAttempt = Math.max(0, Math.min(10, Math.floor(retryCount)));
  return Math.min(maxMs, baseMs * Math.pow(2, safeAttempt));
}

export interface DuplicateDetectionInput {
  invoiceId: string;
  invoiceNumber: string;
  distributorId: string;
  fileHash: string;
  distributorGstinExtracted?: string;
  registeredDistributor?: Distributor | null;
  distributorHiddenCount?: number;
}

export function detectDuplicatesAndFraud(
  candidate: DuplicateDetectionInput,
  existingInvoices: Invoice[]
): { duplicateFlags: string[]; fraudAlerts: string[] } {
  const duplicateFlags: string[] = [];
  const fraudAlerts: string[] = [];

  const others = existingInvoices.filter((inv) => inv.invoice_id !== candidate.invoiceId);
  const normalizedNum = candidate.invoiceNumber.trim().toUpperCase();

  const sameHash = others.find((inv) => inv.file_hash === candidate.fileHash);
  if (sameHash) {
    duplicateFlags.push(`EXACT_FILE_DUPLICATE:${sameHash.invoice_id}`);
    fraudAlerts.push(
      `Identical file SHA-256 hash already exists on invoice ${sameHash.invoice_number} (${sameHash.invoice_id}).`
    );
  }

  if (normalizedNum && !normalizedNum.startsWith('PENDING-')) {
    const sameDistSameNum = others.find(
      (inv) =>
        inv.distributor_id === candidate.distributorId &&
        inv.invoice_number.trim().toUpperCase() === normalizedNum
    );
    if (sameDistSameNum) {
      duplicateFlags.push(`DUPLICATE_INVOICE_NUMBER:${sameDistSameNum.invoice_id}`);
      fraudAlerts.push(
        `Duplicate invoice number "${candidate.invoiceNumber}" already uploaded by this distributor (${sameDistSameNum.invoice_id}).`
      );
    }

    const otherDistSameNum = others.find(
      (inv) =>
        inv.distributor_id !== candidate.distributorId &&
        inv.invoice_number.trim().toUpperCase() === normalizedNum
    );
    if (otherDistSameNum) {
      duplicateFlags.push(`CROSS_DISTRIBUTOR_DUPLICATE:${otherDistSameNum.invoice_id}`);
      fraudAlerts.push(
        `Invoice number "${candidate.invoiceNumber}" was also uploaded by another distributor (${otherDistSameNum.distributor_name || otherDistSameNum.distributor_id}).`
      );
    }
  }

  if (
    candidate.registeredDistributor?.gstin &&
    candidate.distributorGstinExtracted &&
    candidate.distributorGstinExtracted.trim().length > 0
  ) {
    const reg = candidate.registeredDistributor.gstin.trim().toUpperCase();
    const ext = candidate.distributorGstinExtracted.trim().toUpperCase();
    if (reg !== ext) {
      fraudAlerts.push(
        `Distributor GSTIN mismatch: document shows ${ext}, registered profile has ${reg}.`
      );
    }
  }

  if ((candidate.distributorHiddenCount ?? 0) >= 3) {
    fraudAlerts.push(
      `Elevated distributor hide activity detected (${candidate.distributorHiddenCount} hidden invoices).`
    );
  }

  return { duplicateFlags, fraudAlerts };
}

export function validateInvoiceExtraction(
  extracted: ExtractedInvoiceData,
  matchedRetailer: Retailer | null,
  duplicateCheck: { duplicateFlags: string[]; fraudAlerts: string[] }
): InvoiceValidationResult {
  const validationErrors: string[] = [];
  const fraudAlerts = [...duplicateCheck.fraudAlerts];
  const duplicateFlags = [...duplicateCheck.duplicateFlags];

  if (!extracted.invoice_number || extracted.invoice_number.trim().length < 2) {
    validationErrors.push('Missing or unreadable invoice number.');
  }

  if (!extracted.invoice_date || extracted.invoice_date.trim().length < 6) {
    validationErrors.push('Missing or invalid invoice date.');
  }

  const totalAmount = extracted.total_invoice_amount;
  if (totalAmount === null || totalAmount === undefined || !Number.isFinite(totalAmount) || totalAmount <= 0) {
    validationErrors.push('Invoice total amount could not be extracted or is not greater than zero.');
  }

  if (extracted.distributor_gstin && !validateGstin(extracted.distributor_gstin)) {
    validationErrors.push(`Invalid Distributor GSTIN format: ${extracted.distributor_gstin}`);
    fraudAlerts.push(`Malformed Distributor GSTIN (${extracted.distributor_gstin}).`);
  }

  if (extracted.retailer_gstin && !validateGstin(extracted.retailer_gstin)) {
    validationErrors.push(`Invalid Retailer GSTIN format: ${extracted.retailer_gstin}`);
  }

  if (!matchedRetailer) {
    validationErrors.push('Retailer could not be identified or provisioned from invoice data.');
  } else {
    if (
      matchedRetailer.gstin &&
      extracted.retailer_gstin &&
      matchedRetailer.gstin.trim().toUpperCase() !== extracted.retailer_gstin.trim().toUpperCase()
    ) {
      validationErrors.push(
        `Retailer GSTIN mismatch: extracted ${extracted.retailer_gstin} vs registered ${matchedRetailer.gstin}.`
      );
      fraudAlerts.push(
        `Retailer GSTIN mismatch against mapped shop ${matchedRetailer.shop_name}.`
      );
    }
    if (!isValidVerifiedIndianMobile(matchedRetailer.mobile)) {
      validationErrors.push('Retailer mobile number is missing or unverified; WhatsApp dispatch blocked.');
    }
  }

  // Indian GST arithmetic verification
  const taxable = Number(extracted.taxable_value) || 0;
  const cgst = Number(extracted.cgst) || 0;
  const sgst = Number(extracted.sgst) || 0;
  const igst = Number(extracted.igst) || 0;
  const total = Number(totalAmount) || 0;

  if (igst > 0 && (cgst > 0 || sgst > 0)) {
    validationErrors.push('Invalid GST structure: IGST cannot be combined with CGST/SGST on the same tax summary.');
    fraudAlerts.push('Conflicting intra-state (CGST/SGST) and inter-state (IGST) tax lines detected.');
  }

  if (taxable > 0 && total > 0) {
    const computed = taxable + cgst + sgst + igst;
    const diff = Math.abs(computed - total);
    const tolerance = Math.max(2, total * 0.005);
    if (diff > tolerance) {
      validationErrors.push(
        `Tax calculation mismatch: taxable (${taxable.toFixed(2)}) + GST (${(cgst + sgst + igst).toFixed(2)}) = ${computed.toFixed(2)}, but invoice total is ${total.toFixed(2)}.`
      );
      fraudAlerts.push(`Invoice total discrepancy of ₹${diff.toFixed(2)} detected.`);
    }
  }

  // Line-item arithmetic consistency check
  if (Array.isArray(extracted.line_items) && extracted.line_items.length > 0) {
    let itemsTaxableSum = 0;
    let hasNegativeQty = false;
    let hasItemLineTaxable = false;
    for (const li of extracted.line_items) {
      const qty = Number(li.quantity);
      const rate = Number(li.unit_price);
      if (!Number.isFinite(qty) || qty <= 0) {
        hasNegativeQty = true;
      }
      const lineTax = Number(li.taxable_value);
      if (Number.isFinite(lineTax) && lineTax > 0) {
        itemsTaxableSum += lineTax;
        hasItemLineTaxable = true;
      } else if (Number.isFinite(qty) && qty > 0 && Number.isFinite(rate) && rate >= 0) {
        itemsTaxableSum += Math.max(0, qty * rate - (Number(li.discount) || 0));
        hasItemLineTaxable = true;
      }
    }
    if (hasNegativeQty) {
      validationErrors.push('One or more line items have missing, zero, or negative quantity.');
    }
    if (hasItemLineTaxable && taxable > 0) {
      const lineDiff = Math.abs(itemsTaxableSum - taxable);
      const lineTolerance = Math.max(2, taxable * 0.01);
      if (lineDiff > lineTolerance) {
        validationErrors.push(
          `Line items taxable sum (${itemsTaxableSum.toFixed(2)}) differs from invoice taxable value (${taxable.toFixed(2)}).`
        );
      }
    }
  }

  if (extracted.confidence_score > 0 && extracted.confidence_score < 0.7) {
    validationErrors.push(
      `Low AI extraction confidence (${Math.round(extracted.confidence_score * 100)}%).`
    );
  }

  if (duplicateFlags.length > 0) {
    validationErrors.push('Duplicate invoice detected; WhatsApp dispatch paused to prevent duplicate notification.');
  }

  const isValid = validationErrors.length === 0;
  let validationStatus: ValidationStatus = 'VALID';
  if (!extracted.invoice_number || !extracted.invoice_date || totalAmount === null || totalAmount === undefined || totalAmount <= 0) {
    validationStatus = 'INCOMPLETE';
  } else if (
    validationErrors.some((e) =>
      /mismatch|Invalid Distributor GSTIN|Invalid Retailer GSTIN|Invalid GST structure/i.test(e)
    )
  ) {
    validationStatus = 'INVALID';
  } else if (!isValid) {
    validationStatus = 'VALIDATION_WARNING';
  }

  return {
    isValid,
    validationStatus,
    processingStatus: isValid ? 'VERIFIED' : 'NEEDS_REVIEW',
    validationErrors,
    fraudAlerts,
    duplicateFlags,
  };
}

// --- Section 5: Pending Payment Calculation (Exact Ledger Formula, Zero Double-Counting) ---
export function isDuplicateInvoice(inv: Pick<Invoice, 'is_duplicate' | 'duplicate_flags'>): boolean {
  return Boolean(inv.is_duplicate) || (inv.duplicate_flags?.length ?? 0) > 0;
}

export interface CalculatePendingBalanceInput {
  currentInvoiceId: string;
  currentInvoiceAmount: number | null;
  isCurrentDuplicate: boolean;
  extractedPreviousOutstanding?: number | null;
  retailer: Retailer | null;
  priorRetailerInvoices: Invoice[];
  verifiedPayments: PaymentRecord[];
  approvedAdjustments: CreditAdjustment[];
}

export function calculatePendingBalance(
  input: CalculatePendingBalanceInput
): PendingBalanceBreakdown {
  const safeCurrentAmount =
    input.isCurrentDuplicate || input.currentInvoiceAmount === null || input.currentInvoiceAmount === undefined
      ? 0
      : Math.max(0, Number(input.currentInvoiceAmount) || 0);

  const verifiedPayTotal = input.verifiedPayments
    .filter((p) => p.status === 'VERIFIED')
    .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

  const approvedCreditTotal = input.approvedAdjustments
    .filter((a) => a.status === 'APPROVED' && a.type !== 'OPENING_BALANCE')
    .reduce((sum, a) => sum + (Number(a.amount) || 0), 0);

  const openingAdj = input.approvedAdjustments.find(
    (a) => a.status === 'APPROVED' && a.type === 'OPENING_BALANCE'
  );

  const hasExtractedPrev =
    input.extractedPreviousOutstanding !== null &&
    input.extractedPreviousOutstanding !== undefined &&
    Number.isFinite(Number(input.extractedPreviousOutstanding)) &&
    Number(input.extractedPreviousOutstanding) >= 0;

  if (hasExtractedPrev) {
    const prev = Number(input.extractedPreviousOutstanding);
    const totalPending = Math.max(
      0,
      Number((prev + safeCurrentAmount - verifiedPayTotal - approvedCreditTotal).toFixed(2))
    );
    return {
      previousOutstanding: prev,
      currentInvoiceAmount: safeCurrentAmount,
      verifiedPayments: Number(verifiedPayTotal.toFixed(2)),
      approvedAdjustments: Number(approvedCreditTotal.toFixed(2)),
      totalPendingAmount: totalPending,
      balanceStatus: 'RECONCILED',
      reconciliationRequired: false,
      basis: 'EXTRACTED_FROM_BILL',
    };
  }

  const hasVerifiedOpening =
    Boolean(input.retailer?.opening_balance_verified) || Boolean(openingAdj);

  if (hasVerifiedOpening) {
    const opening = openingAdj
      ? Number(openingAdj.amount) || 0
      : Number(input.retailer?.opening_balance) || 0;

    const priorValidInvoices = input.priorRetailerInvoices.filter(
      (inv) =>
        inv.invoice_id !== input.currentInvoiceId &&
        !isDuplicateInvoice(inv) &&
        inv.document_type !== 'TEST_DOCUMENT' &&
        inv.processing_status !== 'FAILED' &&
        inv.processing_status !== 'EXTRACTION_FAILED' &&
        inv.processing_status !== 'NEEDS_RETRY' &&
        inv.invoice_amount !== null
    );
    const priorBilled = priorValidInvoices.reduce(
      (sum, inv) => sum + (Number(inv.invoice_amount) || 0),
      0
    );

    const prevOutstanding = Number((opening + priorBilled).toFixed(2));
    const totalPending = Math.max(
      0,
      Number((prevOutstanding + safeCurrentAmount - verifiedPayTotal - approvedCreditTotal).toFixed(2))
    );

    return {
      previousOutstanding: prevOutstanding,
      currentInvoiceAmount: safeCurrentAmount,
      verifiedPayments: Number(verifiedPayTotal.toFixed(2)),
      approvedAdjustments: Number(approvedCreditTotal.toFixed(2)),
      totalPendingAmount: totalPending,
      balanceStatus: 'RECONCILED',
      reconciliationRequired: false,
      basis: 'RETAILER_LEDGER',
    };
  }

  return {
    previousOutstanding: null,
    currentInvoiceAmount: safeCurrentAmount,
    verifiedPayments: Number(verifiedPayTotal.toFixed(2)),
    approvedAdjustments: Number(approvedCreditTotal.toFixed(2)),
    totalPendingAmount: null,
    balanceStatus: 'NOT_RECONCILED',
    reconciliationRequired: true,
    basis: 'UNKNOWN_PREVIOUS_BALANCE',
  };
}

export function computeRetailerLedgerSummary(params: {
  retailer: Retailer;
  invoices: Invoice[];
  payments: PaymentRecord[];
  adjustments: CreditAdjustment[];
}): {
  nonDuplicateInvoices: Invoice[];
  totalBilled: number;
  totalVerifiedPayments: number;
  totalApprovedAdjustments: number;
  openingBalance: number | null;
  totalOutstanding: number | null;
  balanceStatus: 'RECONCILED' | 'NOT_RECONCILED';
  reconciliationRequired: boolean;
} {
  const nonDuplicateInvoices = params.invoices.filter(
    (inv) =>
      inv.retailer_id === params.retailer.retailer_id &&
      !isDuplicateInvoice(inv) &&
      inv.document_type !== 'TEST_DOCUMENT' &&
      inv.processing_status !== 'FAILED' &&
      inv.processing_status !== 'EXTRACTION_FAILED' &&
      inv.processing_status !== 'NEEDS_RETRY' &&
      inv.invoice_amount !== null &&
      inv.invoice_amount !== undefined
  );
  const totalBilled = Number(
    nonDuplicateInvoices.reduce((s, i) => s + (Number(i.invoice_amount) || 0), 0).toFixed(2)
  );
  const totalVerifiedPayments = Number(
    params.payments
      .filter((p) => p.retailer_id === params.retailer.retailer_id && p.status === 'VERIFIED')
      .reduce((s, p) => s + (Number(p.amount) || 0), 0)
      .toFixed(2)
  );
  const approvedCredits = params.adjustments.filter(
    (a) => a.retailer_id === params.retailer.retailer_id && a.status === 'APPROVED'
  );
  const openingAdj = approvedCredits.find((a) => a.type === 'OPENING_BALANCE');
  const totalApprovedAdjustments = Number(
    approvedCredits
      .filter((a) => a.type !== 'OPENING_BALANCE')
      .reduce((s, a) => s + (Number(a.amount) || 0), 0)
      .toFixed(2)
  );

  if (params.retailer.opening_balance_verified || openingAdj) {
    const openingBalance = openingAdj
      ? Number(openingAdj.amount) || 0
      : Number(params.retailer.opening_balance) || 0;
    const totalOutstanding = Math.max(
      0,
      Number((openingBalance + totalBilled - totalVerifiedPayments - totalApprovedAdjustments).toFixed(2))
    );
    return {
      nonDuplicateInvoices,
      totalBilled,
      totalVerifiedPayments,
      totalApprovedAdjustments,
      openingBalance,
      totalOutstanding,
      balanceStatus: 'RECONCILED',
      reconciliationRequired: false,
    };
  }

  const latestWithKnownBalance = nonDuplicateInvoices.find(
    (i) => !i.reconciliation_required && i.total_pending_amount !== null && i.total_pending_amount !== undefined
  );
  if (latestWithKnownBalance) {
    return {
      nonDuplicateInvoices,
      totalBilled,
      totalVerifiedPayments,
      totalApprovedAdjustments,
      openingBalance: latestWithKnownBalance.previous_outstanding ?? null,
      totalOutstanding: Math.max(0, Number(latestWithKnownBalance.total_pending_amount) || 0),
      balanceStatus: 'RECONCILED',
      reconciliationRequired: false,
    };
  }

  return {
    nonDuplicateInvoices,
    totalBilled,
    totalVerifiedPayments,
    totalApprovedAdjustments,
    openingBalance: null,
    totalOutstanding: null,
    balanceStatus: 'NOT_RECONCILED',
    reconciliationRequired: true,
  };
}

// --- Section 4 / Module 6: WhatsApp Message Builder ---
export function buildWhatsAppNotificationPayload(params: {
  retailerName: string;
  distributorName: string;
  invoiceNumber: string;
  invoiceDate: string;
  invoiceAmount: number;
  dueDate?: string | null;
  balance: PendingBalanceBreakdown;
  secureBillLink: string;
  paymentLink: string;
}): {
  mode: 'FULL_PENDING_BALANCE' | 'INVOICE_ONLY_UNKNOWN_BALANCE';
  messageText: string;
  mergeInfo: Record<string, string>;
} {
  const fmtPlain = (n: number) => Math.round(n).toLocaleString('en-IN');
  const fmt = (n: number) => `₹${fmtPlain(n)}`;
  const paymentsAdjusted = Number(
    (params.balance.verifiedPayments + params.balance.approvedAdjustments).toFixed(2)
  );
  const retailerLabel = (params.retailerName || 'Retailer').trim();
  const distributorLabel = (params.distributorName || 'Distributor').trim();
  const dueDateClean = String(params.dueDate || '').trim();

  if (
    !params.balance.reconciliationRequired &&
    params.balance.previousOutstanding !== null &&
    params.balance.totalPendingAmount !== null
  ) {
    const lines = [
      `Namaste ${retailerLabel},`,
      '',
      `Your invoice from ${distributorLabel} is ready.`,
      '',
      `Invoice Number: ${params.invoiceNumber}`,
      `Invoice Date: ${params.invoiceDate}`,
      `Invoice Amount: ${fmt(params.invoiceAmount)}`,
      `Previous Outstanding: ${fmt(params.balance.previousOutstanding)}`,
      `Total Amount Due: ${fmt(params.balance.totalPendingAmount)}`,
    ];
    if (dueDateClean) {
      lines.push(`Due Date: ${dueDateClean}`);
    }
    lines.push(
      '',
      'Please find your original invoice PDF attached.',
      '',
      `View Invoice: ${params.secureBillLink}`,
      '',
      'Thank you.',
      'Powered by RetailPulse AI.',
    );

    return {
      mode: 'FULL_PENDING_BALANCE',
      messageText: lines.join('\n'),
      mergeInfo: {
        retailer_name: retailerLabel,
        distributor_name: distributorLabel,
        invoice_number: params.invoiceNumber,
        invoice_date: params.invoiceDate,
        invoice_amount: fmtPlain(params.invoiceAmount),
        previous_outstanding: fmtPlain(params.balance.previousOutstanding),
        verified_payments: fmt(params.balance.verifiedPayments),
        payments_adjusted: fmt(paymentsAdjusted),
        total_due: fmtPlain(params.balance.totalPendingAmount),
        total_pending_amount: fmt(params.balance.totalPendingAmount),
        due_date: dueDateClean || 'As per invoice terms',
        secure_invoice_link: params.secureBillLink,
        invoice_link: params.secureBillLink,
        payment_link: params.paymentLink,
      },
    };
  }

  const lines = [
    `Namaste ${retailerLabel},`,
    '',
    `Your invoice from ${distributorLabel} is ready.`,
    '',
    `Invoice Number: ${params.invoiceNumber}`,
    `Invoice Date: ${params.invoiceDate}`,
    `Invoice Amount: ${fmt(params.invoiceAmount)}`,
  ];
  if (dueDateClean) {
    lines.push(`Due Date: ${dueDateClean}`);
  }
  lines.push(
    '',
    'Please find your original invoice PDF attached.',
    '',
    `View Invoice: ${params.secureBillLink}`,
    '',
    'Thank you.',
    'Powered by RetailPulse AI.',
  );

  return {
    mode: 'INVOICE_ONLY_UNKNOWN_BALANCE',
    messageText: lines.join('\n'),
    mergeInfo: {
      retailer_name: retailerLabel,
      distributor_name: distributorLabel,
      invoice_number: params.invoiceNumber,
      invoice_date: params.invoiceDate,
      invoice_amount: fmtPlain(params.invoiceAmount),
      previous_outstanding: '',
      verified_payments: fmt(params.balance.verifiedPayments),
      payments_adjusted: fmt(paymentsAdjusted),
      total_due: '',
      total_pending_amount: 'NOT_RECONCILED',
      due_date: dueDateClean || 'As per invoice terms',
      secure_invoice_link: params.secureBillLink,
      invoice_link: params.secureBillLink,
      payment_link: params.paymentLink,
    },
  };
}

// --- Payment Ageing Buckets ---
export interface AgeingBuckets {
  bucket0to30: { count: number; amount: number };
  bucket31to60: { count: number; amount: number };
  bucket61to90: { count: number; amount: number };
  bucket90Plus: { count: number; amount: number };
  totalOutstandingAmount: number;
}

export function computePaymentAgeingBuckets(
  invoices: Invoice[],
  payments: PaymentRecord[],
  nowMs = Date.now()
): AgeingBuckets {
  const result: AgeingBuckets = {
    bucket0to30: { count: 0, amount: 0 },
    bucket31to60: { count: 0, amount: 0 },
    bucket61to90: { count: 0, amount: 0 },
    bucket90Plus: { count: 0, amount: 0 },
    totalOutstandingAmount: 0,
  };

  const verifiedByInvoice = new Map<string, number>();
  for (const p of payments) {
    if (p.status === 'VERIFIED') {
      verifiedByInvoice.set(p.invoice_id, (verifiedByInvoice.get(p.invoice_id) || 0) + (Number(p.amount) || 0));
    }
  }

  for (const inv of invoices) {
    if (
      isDuplicateInvoice(inv) ||
      inv.document_type === 'TEST_DOCUMENT' ||
      inv.processing_status === 'FAILED' ||
      inv.processing_status === 'EXTRACTION_FAILED' ||
      inv.processing_status === 'NEEDS_RETRY' ||
      inv.payment_status === 'PAID' ||
      inv.payment_status === 'PENDING_EXTRACTION' ||
      inv.invoice_amount === null ||
      inv.invoice_amount === undefined
    ) {
      continue;
    }
    const paid = verifiedByInvoice.get(inv.invoice_id) || 0;
    const remaining = Math.max(0, (Number(inv.invoice_amount) || 0) - paid);
    if (remaining <= 0) continue;

    const refDateStr = inv.due_date || inv.invoice_date;
    const parsedMs = refDateStr ? Date.parse(refDateStr) : NaN;
    const ageDays = Number.isNaN(parsedMs)
      ? 0
      : Math.max(0, Math.floor((nowMs - parsedMs) / (1000 * 60 * 60 * 24)));

    if (ageDays <= 30) {
      result.bucket0to30.count += 1;
      result.bucket0to30.amount = Number((result.bucket0to30.amount + remaining).toFixed(2));
    } else if (ageDays <= 60) {
      result.bucket31to60.count += 1;
      result.bucket31to60.amount = Number((result.bucket31to60.amount + remaining).toFixed(2));
    } else if (ageDays <= 90) {
      result.bucket61to90.count += 1;
      result.bucket61to90.amount = Number((result.bucket61to90.amount + remaining).toFixed(2));
    } else {
      result.bucket90Plus.count += 1;
      result.bucket90Plus.amount = Number((result.bucket90Plus.amount + remaining).toFixed(2));
    }
    result.totalOutstandingAmount = Number((result.totalOutstandingAmount + remaining).toFixed(2));
  }

  return result;
}

// --- Retailer & Distributor Intelligence ---
export interface RetailerIntelligenceRow {
  retailer: Retailer;
  invoiceCount: number;
  totalBilled: number;
  totalVerifiedPayments: number;
  totalApprovedAdjustments: number;
  totalOutstanding: number | null;
  reconciliationRequired: boolean;
  purchaseFrequencyLabel: string;
  topProducts: Array<{ name: string; quantity: number; value: number }>;
  byManufacturer: Array<{ name: string; amount: number; count: number }>;
  byDistributor: Array<{ name: string; amount: number; count: number }>;
  paymentsCount: number;
}

export function computeRetailerIntelligence(params: {
  retailers: Retailer[];
  invoices: Invoice[];
  invoiceItems: InvoiceItem[];
  payments: PaymentRecord[];
  adjustments: CreditAdjustment[];
}): RetailerIntelligenceRow[] {
  return params.retailers.map((retailer) => {
    const ledger = computeRetailerLedgerSummary({
      retailer,
      invoices: params.invoices,
      payments: params.payments,
      adjustments: params.adjustments,
    });
    const rInvoices = ledger.nonDuplicateInvoices;

    let purchaseFrequencyLabel = 'No orders yet';
    if (rInvoices.length === 1) {
      purchaseFrequencyLabel = '1 bill recorded';
    } else if (rInvoices.length > 1) {
      const dates = rInvoices
        .map((i) => Date.parse(i.invoice_date))
        .filter((ms) => !Number.isNaN(ms))
        .sort((a, b) => a - b);
      if (dates.length >= 2) {
        const spanDays = Math.max(1, (dates[dates.length - 1] - dates[0]) / (1000 * 60 * 60 * 24));
        const avgDays = Math.round(spanDays / (dates.length - 1));
        purchaseFrequencyLabel = avgDays <= 1 ? `${rInvoices.length} bills (Daily)` : `Every ~${avgDays} days`;
      } else {
        purchaseFrequencyLabel = `${rInvoices.length} bills`;
      }
    }

    const prodMap = new Map<string, { quantity: number; value: number }>();
    const rItems = params.invoiceItems.filter((it) => it.retailer_id === retailer.retailer_id);
    if (rItems.length > 0) {
      for (const it of rItems) {
        const cur = prodMap.get(it.product_name) || { quantity: 0, value: 0 };
        cur.quantity += Number(it.quantity) || 0;
        cur.value += Number(it.taxable_value) || (Number(it.quantity) || 0) * (Number(it.unit_price) || 0);
        prodMap.set(it.product_name, cur);
      }
    } else {
      for (const inv of rInvoices) {
        for (const li of inv.extracted_data?.line_items || []) {
          const cur = prodMap.get(li.product_name) || { quantity: 0, value: 0 };
          cur.quantity += Number(li.quantity) || 0;
          cur.value += Number(li.taxable_value) || (Number(li.quantity) || 0) * (Number(li.unit_price) || 0);
          prodMap.set(li.product_name, cur);
        }
      }
    }
    const topProducts = Array.from(prodMap.entries())
      .map(([name, v]) => ({ name, quantity: v.quantity, value: Number(v.value.toFixed(2)) }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 5);

    const mfgMap = new Map<string, { amount: number; count: number }>();
    for (const inv of rInvoices) {
      const mName = inv.manufacturer_name || inv.extracted_data?.manufacturer_name || 'Unassigned';
      const cur = mfgMap.get(mName) || { amount: 0, count: 0 };
      cur.amount += Number(inv.invoice_amount) || 0;
      cur.count += 1;
      mfgMap.set(mName, cur);
    }
    const byManufacturer = Array.from(mfgMap.entries())
      .map(([name, v]) => ({ name, amount: Number(v.amount.toFixed(2)), count: v.count }))
      .sort((a, b) => b.amount - a.amount);

    const distMap = new Map<string, { amount: number; count: number }>();
    for (const inv of rInvoices) {
      const dName = inv.distributor_name || inv.distributor_id;
      const cur = distMap.get(dName) || { amount: 0, count: 0 };
      cur.amount += Number(inv.invoice_amount) || 0;
      cur.count += 1;
      distMap.set(dName, cur);
    }
    const byDistributor = Array.from(distMap.entries())
      .map(([name, v]) => ({ name, amount: Number(v.amount.toFixed(2)), count: v.count }))
      .sort((a, b) => b.amount - a.amount);

    const paymentsCount = params.payments.filter(
      (p) => p.retailer_id === retailer.retailer_id
    ).length;

    return {
      retailer,
      invoiceCount: rInvoices.length,
      totalBilled: ledger.totalBilled,
      totalVerifiedPayments: ledger.totalVerifiedPayments,
      totalApprovedAdjustments: ledger.totalApprovedAdjustments,
      totalOutstanding: ledger.totalOutstanding,
      reconciliationRequired: ledger.reconciliationRequired,
      purchaseFrequencyLabel,
      topProducts,
      byManufacturer,
      byDistributor,
      paymentsCount,
    };
  });
}

export interface DistributorIntelligenceRow {
  distributor: Distributor;
  totalInvoicesUploaded: number;
  totalInvoiceValue: number;
  retailersSupplied: number;
  uploadFrequencyLabel: string;
  failedProcessingCount: number;
  duplicateAlertCount: number;
  hiddenByDistributorCount: number;
}

export function computeDistributorIntelligence(params: {
  distributors: Distributor[];
  invoices: Invoice[];
}): DistributorIntelligenceRow[] {
  return params.distributors.map((distributor) => {
    const dInvoices = params.invoices.filter((i) => i.distributor_id === distributor.distributor_id);
    const validInvoices = dInvoices.filter(
      (i) => !isDuplicateInvoice(i) && i.invoice_amount !== null && i.invoice_amount !== undefined
    );
    const totalInvoiceValue = Number(
      validInvoices.reduce((s, i) => s + (Number(i.invoice_amount) || 0), 0).toFixed(2)
    );
    const retailersSupplied = new Set(dInvoices.map((i) => i.retailer_id).filter(Boolean)).size;
    const failedProcessingCount = dInvoices.filter(
      (i) =>
        i.processing_status === 'FAILED' ||
        i.processing_status === 'EXTRACTION_FAILED' ||
        i.processing_status === 'NEEDS_REVIEW'
    ).length;
    const duplicateAlertCount = dInvoices.filter((i) => isDuplicateInvoice(i)).length;
    const hiddenByDistributorCount = dInvoices.filter((i) => !i.distributor_visibility).length;

    let uploadFrequencyLabel = 'No uploads yet';
    if (dInvoices.length === 1) {
      uploadFrequencyLabel = '1 upload';
    } else if (dInvoices.length > 1) {
      const dates = dInvoices
        .map((i) => Date.parse(i.invoice_date))
        .filter((ms) => !Number.isNaN(ms))
        .sort((a, b) => a - b);
      if (dates.length >= 2) {
        const spanDays = Math.max(1, (dates[dates.length - 1] - dates[0]) / (1000 * 60 * 60 * 24));
        const perWeek = Number(((dInvoices.length / spanDays) * 7).toFixed(1));
        uploadFrequencyLabel = `${perWeek}/week`;
      } else {
        uploadFrequencyLabel = `${dInvoices.length} uploads`;
      }
    }

    return {
      distributor,
      totalInvoicesUploaded: dInvoices.length,
      totalInvoiceValue,
      retailersSupplied,
      uploadFrequencyLabel,
      failedProcessingCount,
      duplicateAlertCount,
      hiddenByDistributorCount,
    };
  });
}

export function filterDistributorVisibleInvoices(
  invoices: Invoice[],
  distributorId: string
): Invoice[] {
  return invoices.filter(
    (inv) => inv.distributor_id === distributorId && inv.distributor_visibility === true
  );
}

export function filterRetailerInvoices(
  invoices: Invoice[],
  retailerId: string
): Invoice[] {
  return invoices.filter((inv) => inv.retailer_id === retailerId);
}

export function canConfirmPaymentAsPaid(role: UserRole): boolean {
  return role === 'admin';
}

export function canPermanentlyDeleteInvoice(role: UserRole): boolean {
  return role === 'admin';
}

export function formatINR(amount: number | undefined | null): string {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) {
    return '—';
  }
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(Number(amount));
}

export function formatTimestamp(ts: unknown): string {
  if (!ts) return '—';
  if (typeof ts === 'string') {
    const d = new Date(ts);
    return Number.isNaN(d.getTime()) ? ts : d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  }
  if (typeof ts === 'object' && ts !== null && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    return (ts as { toDate: () => Date }).toDate().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  }
  if (typeof ts === 'object' && ts !== null && 'seconds' in ts) {
    const sec = Number((ts as { seconds: number }).seconds);
    return new Date(sec * 1000).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  }
  return '—';
}
