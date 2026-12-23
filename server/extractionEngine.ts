import { GoogleGenAI } from '@google/genai';
import type { ExtractedInvoiceData } from '../src/types/domain.ts';
import {
  classifyExtractionError,
  extractPincode,
  type ExtractionErrorKind,
} from '../src/utils/invoiceLogic.ts';

export type ExtractionProviderName = 'gemini' | 'document_ai' | 'vision_ocr';

const DEPRECATED_GEMINI_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro',
  'gemini-2.0-flash',
  'gemini-2.0-pro',
  'gemini-2.0-flash-thinking',
]);

export const INVOICE_EXTRACTION_SCHEMA = {
  type: 'object',
  properties: {
    invoice_number: { type: 'string', description: 'Unique tax invoice or Tally voucher number.' },
    invoice_date: { type: 'string', description: 'Invoice date in YYYY-MM-DD format if possible.' },
    distributor_name: { type: 'string', description: 'Seller or distributor company name.' },
    distributor_gstin: { type: 'string', description: '15-character Indian GSTIN of the distributor/seller.' },
    manufacturer_name: { type: 'string', description: 'Brand or manufacturer name if present.' },
    manufacturer_gstin: { type: 'string', description: '15-character GSTIN of manufacturer if present.' },
    retailer_name: { type: 'string', description: 'Buyer, retailer, or shop name.' },
    retailer_gstin: { type: 'string', description: '15-character Indian GSTIN of the buyer/retailer.' },
    retailer_mobile: { type: 'string', description: 'Retailer phone or mobile number.' },
    retailer_address: { type: 'string', description: 'Full billing/shipping address of retailer.' },
    retailer_city: { type: 'string', description: 'City or town of the buyer/retailer ONLY if explicitly printed; otherwise empty string.' },
    retailer_district: { type: 'string', description: 'District of the buyer/retailer ONLY if explicitly printed; otherwise empty string.' },
    retailer_state: { type: 'string', description: 'State or UT of the buyer/retailer ONLY if explicitly printed; otherwise empty string.' },
    retailer_pincode: { type: 'string', description: '6-digit Indian postal pincode of the retailer if shown.' },
    taxable_value: { type: 'number', description: 'Total taxable value before GST.' },
    cgst: { type: 'number', description: 'Total Central GST (CGST) amount.' },
    sgst: { type: 'number', description: 'Total State GST (SGST/UTGST) amount.' },
    igst: { type: 'number', description: 'Total Integrated GST (IGST) amount.' },
    total_invoice_amount: {
      type: ['number', 'null'],
      description: 'Final grand total invoice amount in INR. Return null if unreadable; never invent 0.',
    },
    previous_outstanding: {
      type: ['number', 'null'],
      description: 'Previous outstanding or opening balance ONLY if explicitly printed on the bill; otherwise null. Never invent 0 if not printed.',
    },
    payment_terms: { type: 'string', description: 'Payment terms such as Net 15 Days, Immediate, Credit, or Sample / Not Payable.' },
    due_date: { type: 'string', description: 'Payment due date in YYYY-MM-DD format if present.' },
    is_sample_or_draft: {
      type: 'boolean',
      description: 'True if the document explicitly says SAMPLE, DRAFT, TEST INVOICE, DEMO, FICTIONAL, or NOT VALID FOR GST FILING / PAYMENT.',
    },
    document_markers: {
      type: 'array',
      items: { type: 'string' },
      description: 'Exact sample/draft/disclaimer banners printed on the invoice, if any.',
    },
    confidence_score: { type: 'number', description: 'Extraction confidence between 0 and 1.' },
    line_items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          product_name: { type: 'string' },
          sku_or_hsn: { type: 'string' },
          quantity: { type: 'number' },
          unit_price: { type: 'number' },
          discount: { type: 'number' },
          taxable_value: { type: 'number' },
          cgst: { type: 'number' },
          sgst: { type: 'number' },
          igst: { type: 'number' },
        },
        required: ['product_name', 'quantity', 'unit_price'],
      },
    },
  },
  required: ['invoice_number', 'invoice_date', 'retailer_name', 'total_invoice_amount', 'confidence_score'],
};

export interface CircuitState {
  exhaustedUntilMs: number;
  errorKind: ExtractionErrorKind | null;
  reason: string;
  lastErrorAt: string | null;
  rpdHits: number;
  rpmHits: number;
}

export interface ExtractionAttemptRecord {
  provider: string;
  model: string;
  status: 'SUCCESS' | 'RATE_LIMITED' | 'QUOTA_EXHAUSTED' | 'FAILED' | 'SKIPPED_CIRCUIT_OPEN';
  duration_ms: number;
  confidence?: number;
  error_code?: string;
  error_message?: string;
  retry_after_ms?: number;
  quota_exhausted?: boolean;
}

export interface ExtractionOutcome {
  ok: boolean;
  extracted?: ExtractedInvoiceData;
  provider?: string;
  model?: string;
  quotaExhausted: boolean;
  needsRetry: boolean;
  retryAfterMs: number | null;
  errorCode: string;
  error: string;
  attempts: ExtractionAttemptRecord[];
}

export interface ProviderAvailability {
  provider: string;
  model: string;
  configured: boolean;
  active: boolean;
  role: 'primary' | 'fallback';
  reason: string;
  circuit_open: boolean;
  circuit_reset_at: string | null;
}

const circuitBreakers = new Map<string, CircuitState>();

function circuitKey(provider: string, model: string): string {
  return `${provider}:${model}`;
}

export function getCircuitState(provider: string, model: string): CircuitState {
  return (
    circuitBreakers.get(circuitKey(provider, model)) || {
      exhaustedUntilMs: 0,
      errorKind: null,
      reason: '',
      lastErrorAt: null,
      rpdHits: 0,
      rpmHits: 0,
    }
  );
}

export function recordCircuitFailure(
  provider: string,
  model: string,
  kind: ExtractionErrorKind,
  cooldownMs: number,
  reason: string,
  nowMs = Date.now()
): void {
  const key = circuitKey(provider, model);
  const prev = getCircuitState(provider, model);
  circuitBreakers.set(key, {
    exhaustedUntilMs: cooldownMs > 0 ? Math.max(prev.exhaustedUntilMs, nowMs + cooldownMs) : prev.exhaustedUntilMs,
    errorKind: kind,
    reason: reason.slice(0, 300),
    lastErrorAt: new Date(nowMs).toISOString(),
    rpdHits: prev.rpdHits + (kind === 'QUOTA_DAILY_EXHAUSTED' ? 1 : 0),
    rpmHits: prev.rpmHits + (kind === 'RATE_LIMITED_RPM' ? 1 : 0),
  });
}

export function clearCircuitStateForTest(): void {
  circuitBreakers.clear();
}

export function getProcessingVersion(): string {
  return (process.env.PROCESSING_VERSION?.trim() || 'v2').slice(0, 24);
}

function sanitizeGeminiModel(raw: string | undefined, fallback: string): string {
  const candidate = (raw || '').trim();
  if (!candidate) return fallback;
  if (DEPRECATED_GEMINI_MODELS.has(candidate.toLowerCase())) {
    throw new Error(
      `Configured model "${candidate}" is deprecated and prohibited. Use a supported model such as "gemini-helium" or "gemini-3.5-flash-lite".`
    );
  }
  return candidate;
}

export function getConfiguredProviders(): {
  processingVersion: string;
  primaryProvider: ExtractionProviderName;
  geminiPrimaryModel: string;
  geminiFallbackModel: string;
  hasGeminiKey: boolean;
  hasDocumentAi: boolean;
  hasVisionOcr: boolean;
  providers: ProviderAvailability[];
} {
  const now = Date.now();
  const processingVersion = getProcessingVersion();
  const rawPrimary = (process.env.EXTRACTION_PROVIDER?.trim().toLowerCase() || 'gemini') as ExtractionProviderName;
  const primaryProvider: ExtractionProviderName =
    rawPrimary === 'document_ai' || rawPrimary === 'vision_ocr' ? rawPrimary : 'gemini';

  const geminiPrimaryModel = process.env.GEMINI_EXTRACTION_MODEL?.trim() || 'gemini-helium';
  const geminiFallbackModel =
    process.env.GEMINI_FALLBACK_MODEL !== undefined
      ? process.env.GEMINI_FALLBACK_MODEL.trim()
      : geminiPrimaryModel === 'gemini-3.5-flash-lite'
      ? ''
      : 'gemini-3.5-flash-lite';
  const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasDocumentAi = Boolean(
    process.env.GOOGLE_DOCUMENT_AI_PROCESSOR_NAME?.trim() &&
      process.env.GOOGLE_DOCUMENT_AI_LOCATION?.trim() &&
      process.env.GOOGLE_DOCUMENT_AI_ACCESS_TOKEN?.trim()
  );
  const hasVisionOcr = Boolean(process.env.GOOGLE_VISION_API_KEY?.trim());

  const makeEntry = (
    provider: string,
    model: string,
    configured: boolean,
    role: 'primary' | 'fallback',
    missingReason: string
  ): ProviderAvailability => {
    const deprecated = provider === 'gemini' && DEPRECATED_GEMINI_MODELS.has(model.toLowerCase());
    const cs = getCircuitState(provider, model);
    const open = cs.exhaustedUntilMs > now;
    return {
      provider,
      model,
      configured: configured && !deprecated,
      active: configured && !deprecated && !open,
      role,
      reason: deprecated
        ? `Deprecated model "${model}" blocked`
        : !configured
        ? missingReason
        : open
        ? `Circuit open (${cs.errorKind || 'COOLDOWN'}) until ${new Date(cs.exhaustedUntilMs).toISOString()}`
        : 'Configured and ready (subject to upstream quota)',
      circuit_open: open,
      circuit_reset_at: open ? new Date(cs.exhaustedUntilMs).toISOString() : null,
    };
  };

  const providers: ProviderAvailability[] = [
    makeEntry(
      'gemini',
      geminiPrimaryModel,
      hasGeminiKey,
      primaryProvider === 'gemini' ? 'primary' : 'fallback',
      'GEMINI_API_KEY not set'
    ),
  ];

  if (geminiFallbackModel && geminiFallbackModel !== geminiPrimaryModel) {
    providers.push(
      makeEntry(
        'gemini',
        geminiFallbackModel,
        hasGeminiKey,
        'fallback',
        'GEMINI_API_KEY not set'
      )
    );
  }

  providers.push(
    makeEntry(
      'document_ai',
      'enterprise-invoice-processor',
      hasDocumentAi,
      primaryProvider === 'document_ai' ? 'primary' : 'fallback',
      'Missing GOOGLE_DOCUMENT_AI_PROCESSOR_NAME / LOCATION / ACCESS_TOKEN'
    ),
    makeEntry(
      'vision_ocr',
      'document-text-detection',
      hasVisionOcr,
      primaryProvider === 'vision_ocr' ? 'primary' : 'fallback',
      'GOOGLE_VISION_API_KEY not set'
    )
  );

  return {
    processingVersion,
    primaryProvider,
    geminiPrimaryModel,
    geminiFallbackModel,
    hasGeminiKey,
    hasDocumentAi,
    hasVisionOcr,
    providers,
  };
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in server environment secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function normalizeParsedExtraction(
  parsed: Partial<ExtractedInvoiceData>,
  isPdf: boolean,
  provider: string,
  model: string
): ExtractedInvoiceData {
  const prevRaw = parsed.previous_outstanding;
  const previousOutstanding =
    prevRaw === null || prevRaw === undefined || !Number.isFinite(Number(prevRaw))
      ? null
      : Math.max(0, Number(prevRaw));

  const totalRaw = parsed.total_invoice_amount;
  const totalInvoiceAmount =
    totalRaw === null || totalRaw === undefined || !Number.isFinite(Number(totalRaw)) || Number(totalRaw) <= 0
      ? null
      : Number(totalRaw);
  const addrStr = String(parsed.retailer_address || '').trim();
  const pinStr =
    String(parsed.retailer_pincode || '').replace(/\D/g, '').slice(0, 6) ||
    extractPincode(addrStr);

  return {
    invoice_number: String(parsed.invoice_number || '').trim(),
    invoice_date: String(parsed.invoice_date || '').trim(),
    distributor_name: String(parsed.distributor_name || '').trim(),
    distributor_gstin: String(parsed.distributor_gstin || '').trim().toUpperCase(),
    manufacturer_name: String(parsed.manufacturer_name || '').trim(),
    manufacturer_gstin: String(parsed.manufacturer_gstin || '').trim().toUpperCase(),
    retailer_name: String(parsed.retailer_name || '').trim(),
    retailer_gstin: String(parsed.retailer_gstin || '').trim().toUpperCase(),
    retailer_mobile: String(parsed.retailer_mobile || '').trim(),
    retailer_address: addrStr,
    retailer_city: String(parsed.retailer_city || '').trim(),
    retailer_district: String(parsed.retailer_district || '').trim(),
    retailer_state: String(parsed.retailer_state || '').trim(),
    retailer_pincode: pinStr,
    taxable_value: Number(parsed.taxable_value) || 0,
    cgst: Number(parsed.cgst) || 0,
    sgst: Number(parsed.sgst) || 0,
    igst: Number(parsed.igst) || 0,
    total_invoice_amount: totalInvoiceAmount,
    previous_outstanding: previousOutstanding,
    payment_terms: String(parsed.payment_terms || '').trim(),
    due_date: String(parsed.due_date || '').trim(),
    confidence_score: Number.isFinite(Number(parsed.confidence_score))
      ? Math.max(0, Math.min(1, Number(parsed.confidence_score)))
      : 0.75,
    source_format: isPdf ? 'PDF' : 'IMAGE',
    is_sample_or_draft: Boolean(parsed.is_sample_or_draft),
    document_markers: Array.isArray(parsed.document_markers)
      ? parsed.document_markers.map((m) => String(m || '').trim()).filter(Boolean).slice(0, 20)
      : [],
    extraction_provider: provider,
    extraction_model: model,
    line_items: Array.isArray(parsed.line_items)
      ? parsed.line_items.slice(0, 100).map((li) => ({
          product_name: String(li.product_name || '').trim(),
          sku_or_hsn: String(li.sku_or_hsn || '').trim(),
          quantity: Number(li.quantity) || 0,
          unit_price: Number(li.unit_price) || 0,
          discount: Number(li.discount) || 0,
          taxable_value: Number(li.taxable_value) || 0,
          cgst: Number(li.cgst) || 0,
          sgst: Number(li.sgst) || 0,
          igst: Number(li.igst) || 0,
        }))
      : [],
  };
}

async function callGeminiModel(
  model: string,
  buffer: Buffer,
  mimeType: string,
  fileName: string
): Promise<ExtractedInvoiceData> {
  const safeModel = sanitizeGeminiModel(model, 'gemini-helium');
  const ai = getGeminiClient();
  const base64Data = buffer.toString('base64');
  const isPdf = mimeType === 'application/pdf' || fileName.toLowerCase().endsWith('.pdf');
  const contentBlock = isPdf
    ? { type: 'document' as const, mime_type: 'application/pdf', data: base64Data }
    : { type: 'image' as const, mime_type: mimeType || 'image/jpeg', data: base64Data };

  const promptText =
    'Extract all Indian GST invoice fields accurately from this distributor invoice or Tally bill, including seller/distributor name & GSTIN, manufacturer, buyer/retailer name, GSTIN, mobile number, address, pincode, line items, taxable value, CGST, SGST, IGST, grand total, payment terms, due date, and previous outstanding balance if explicitly shown. ' +
    'Also detect if the invoice carries any SAMPLE, DRAFT, DEMO, TEST, FICTIONAL, ILLUSTRATIVE, or NOT VALID FOR GST FILING / PAYMENT banners — set is_sample_or_draft=true and copy those banners into document_markers. ' +
    'Return numbers as plain numeric values (no currency symbols). If previous_outstanding or total_invoice_amount is not printed, return null. Never fabricate GSTINs, phone numbers, or amounts.';

  const interaction = await ai.interactions.create({
    model: safeModel,
    system_instruction:
      'You are an Indian GST tax invoice and Tally ERP bill parser for RetailPulse AI. Extract structured fields with strict numerical accuracy and flag sample/draft/test invoices.',
    input: [contentBlock, { type: 'text', text: promptText }],
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: INVOICE_EXTRACTION_SCHEMA,
    },
    store: false,
  });

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error(`Gemini model ${safeModel} returned an empty extraction response.`);
  }

  const parsed = JSON.parse(rawText) as Partial<ExtractedInvoiceData>;
  return normalizeParsedExtraction(parsed, isPdf, 'gemini', safeModel);
}

/**
 * Calls Google Cloud Document AI when configured with verified credentials.
 * Uses the raw processor response without fabricating fields.
 */
async function callDocumentAi(
  buffer: Buffer,
  mimeType: string,
  fileName: string
): Promise<ExtractedInvoiceData> {
  const processorName = process.env.GOOGLE_DOCUMENT_AI_PROCESSOR_NAME?.trim();
  const location = process.env.GOOGLE_DOCUMENT_AI_LOCATION?.trim() || 'us';
  const accessToken = process.env.GOOGLE_DOCUMENT_AI_ACCESS_TOKEN?.trim();
  if (!processorName || !accessToken) {
    throw new Error(
      'Google Cloud Document AI is not configured (requires GOOGLE_DOCUMENT_AI_PROCESSOR_NAME, GOOGLE_DOCUMENT_AI_LOCATION, and GOOGLE_DOCUMENT_AI_ACCESS_TOKEN).'
    );
  }
  const url = `https://${location}-documentai.googleapis.com/v1/${processorName}:process`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      rawDocument: {
        content: buffer.toString('base64'),
        mimeType: mimeType || 'application/pdf',
      },
    }),
  });
  if (!resp.ok) {
    const body = await resp.text();
    const retryAfter = resp.headers.get('retry-after');
    const err = new Error(
      `Document AI HTTP ${resp.status}: ${body.slice(0, 300)}${retryAfter ? ` (retry-after: ${retryAfter})` : ''}`
    ) as Error & { status?: number };
    err.status = resp.status;
    throw err;
  }
  const data = (await resp.json()) as {
    document?: {
      text?: string;
      entities?: Array<{ type?: string; mentionText?: string; confidence?: number }>;
    };
  };
  const entities = data.document?.entities || [];
  const getEntity = (types: string[]) => {
    const found = entities.find((e) => e.type && types.includes(e.type));
    return found?.mentionText?.trim() || '';
  };
  const parseNum = (raw: string) => {
    const cleaned = raw.replace(/[^0-9.-]/g, '');
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : 0;
  };
  const rawTotal = getEntity(['total_amount', 'invoice_total']);
  const totalNum = rawTotal ? parseNum(rawTotal) : 0;
  const fullText = data.document?.text || '';
  const avgConfidence =
    entities.length > 0
      ? entities.reduce((s, e) => s + (Number(e.confidence) || 0.7), 0) / entities.length
      : 0.7;
  const isPdf = mimeType === 'application/pdf' || fileName.toLowerCase().endsWith('.pdf');
  const markers: string[] = [];
  if (/sample|draft|not\s+valid\s+for\s+gst|not\s+valid\s+for\s+payment/i.test(fullText)) {
    markers.push('OCR_SAMPLE_OR_DRAFT_MARKER');
  }

  return normalizeParsedExtraction(
    {
      invoice_number: getEntity(['invoice_id', 'invoice_number']),
      invoice_date: getEntity(['invoice_date']),
      distributor_name: getEntity(['supplier_name']),
      distributor_gstin: getEntity(['supplier_tax_id']),
      retailer_name: getEntity(['receiver_name']),
      retailer_gstin: getEntity(['receiver_tax_id']),
      retailer_mobile: getEntity(['receiver_phone']),
      retailer_address: getEntity(['receiver_address']),
      taxable_value: parseNum(getEntity(['net_amount', 'total_taxable_amount'])),
      cgst: parseNum(getEntity(['total_tax_amount'])),
      total_invoice_amount: totalNum > 0 ? totalNum : null,
      confidence_score: avgConfidence,
      is_sample_or_draft: markers.length > 0,
      document_markers: markers,
      line_items: [],
    },
    isPdf,
    'document_ai',
    'enterprise-invoice-processor'
  );
}

/**
 * Calls Google Cloud Vision document text detection for image invoices when configured.
 */
async function callVisionOcr(
  buffer: Buffer,
  mimeType: string,
  fileName: string
): Promise<ExtractedInvoiceData> {
  const apiKey = process.env.GOOGLE_VISION_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('Google Cloud Vision OCR is not configured (GOOGLE_VISION_API_KEY not set).');
  }
  const isPdf = mimeType === 'application/pdf' || fileName.toLowerCase().endsWith('.pdf');
  if (isPdf) {
    throw new Error(
      'Google Cloud Vision synchronous annotate endpoint supports images only; configure Document AI or a Gemini model with available quota for PDFs.'
    );
  }
  const resp = await fetch(
    `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: [
          {
            image: { content: buffer.toString('base64') },
            features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
          },
        ],
      }),
    }
  );
  if (!resp.ok) {
    const body = await resp.text();
    const err = new Error(`Vision OCR HTTP ${resp.status}: ${body.slice(0, 300)}`) as Error & { status?: number };
    err.status = resp.status;
    throw err;
  }
  const json = (await resp.json()) as {
    responses?: Array<{ fullTextAnnotation?: { text?: string }; error?: { message?: string } }>;
  };
  const first = json.responses?.[0];
  if (first?.error?.message) {
    throw new Error(`Vision OCR error: ${first.error.message}`);
  }
  const text = first?.fullTextAnnotation?.text?.trim() || '';
  if (!text) {
    throw new Error('Vision OCR returned empty text.');
  }
  // Never fabricate structured amounts from raw OCR text — only return structured markers if reliably parsed.
  throw new Error(
    `Vision OCR extracted ${text.length} characters, but structured invoice parsing requires GEMINI_API_KEY with quota or GOOGLE_DOCUMENT_AI_PROCESSOR_NAME.`
  );
}

/**
 * Orchestrates configurable extraction with circuit breaker & explicit fallback chain.
 * - Does NOT loop 3× on 429 daily quota exhaustion (trips circuit immediately).
 * - Respects Retry-After headers.
 * - Never fabricates or hardcodes extraction results.
 */
export async function extractInvoiceWithFallback(params: {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  bypassCircuitBreaker?: boolean;
}): Promise<ExtractionOutcome> {
  const cfg = getConfiguredProviders();
  const attempts: ExtractionAttemptRecord[] = [];
  const now = Date.now();

  const candidateOrder: Array<{ provider: ExtractionProviderName; model: string }> = [];
  if (cfg.primaryProvider === 'document_ai') {
    candidateOrder.push({ provider: 'document_ai', model: 'enterprise-invoice-processor' });
    candidateOrder.push({ provider: 'gemini', model: cfg.geminiPrimaryModel });
  } else if (cfg.primaryProvider === 'vision_ocr') {
    candidateOrder.push({ provider: 'vision_ocr', model: 'document-text-detection' });
    candidateOrder.push({ provider: 'gemini', model: cfg.geminiPrimaryModel });
  } else {
    candidateOrder.push({ provider: 'gemini', model: cfg.geminiPrimaryModel });
  }

  if (cfg.geminiFallbackModel && cfg.geminiFallbackModel !== cfg.geminiPrimaryModel) {
    candidateOrder.push({ provider: 'gemini', model: cfg.geminiFallbackModel });
  }
  if (cfg.hasDocumentAi && cfg.primaryProvider !== 'document_ai') {
    candidateOrder.push({ provider: 'document_ai', model: 'enterprise-invoice-processor' });
  }
  if (cfg.hasVisionOcr && cfg.primaryProvider !== 'vision_ocr') {
    candidateOrder.push({ provider: 'vision_ocr', model: 'document-text-detection' });
  }

  let anyQuotaExhausted = false;
  let longestRetryAfterMs: number | null = null;
  let lastErrorCode = 'EXTRACTION_FAILED';
  let lastErrorMsg = 'No extraction provider succeeded.';

  for (const candidate of candidateOrder) {
    // Check whether credentials exist for this provider
    if (candidate.provider === 'gemini' && !cfg.hasGeminiKey) {
      attempts.push({
        provider: candidate.provider,
        model: candidate.model,
        status: 'FAILED',
        duration_ms: 0,
        error_code: 'NOT_CONFIGURED',
        error_message: 'GEMINI_API_KEY is not set in server environment.',
      });
      lastErrorCode = 'NOT_CONFIGURED';
      lastErrorMsg = 'GEMINI_API_KEY is not configured in server environment secrets.';
      continue;
    }
    if (candidate.provider === 'document_ai' && !cfg.hasDocumentAi) {
      continue;
    }
    if (candidate.provider === 'vision_ocr' && !cfg.hasVisionOcr) {
      continue;
    }

    // Circuit breaker check (skip open daily-quota / cooldown providers)
    const cs = getCircuitState(candidate.provider, candidate.model);
    if (!params.bypassCircuitBreaker && cs.exhaustedUntilMs > now) {
      const remainingMs = cs.exhaustedUntilMs - now;
      anyQuotaExhausted = anyQuotaExhausted || cs.errorKind === 'QUOTA_DAILY_EXHAUSTED';
      longestRetryAfterMs = Math.max(longestRetryAfterMs ?? 0, remainingMs);
      lastErrorCode = cs.errorKind || 'CIRCUIT_OPEN';
      lastErrorMsg = `Provider ${candidate.provider}:${candidate.model} circuit is open until ${new Date(cs.exhaustedUntilMs).toISOString()} (${cs.reason}).`;
      attempts.push({
        provider: candidate.provider,
        model: candidate.model,
        status: 'SKIPPED_CIRCUIT_OPEN',
        duration_ms: 0,
        error_code: cs.errorKind || 'CIRCUIT_OPEN',
        error_message: lastErrorMsg,
        retry_after_ms: remainingMs,
        quota_exhausted: cs.errorKind === 'QUOTA_DAILY_EXHAUSTED',
      });
      continue;
    }

    // Execute up to 2 attempts ONLY for transient 5xx/network errors — NEVER loop on 429 or auth errors!
    const maxAttemptsForCandidate = 2;
    for (let i = 0; i < maxAttemptsForCandidate; i++) {
      const started = Date.now();
      try {
        let extracted: ExtractedInvoiceData;
        if (candidate.provider === 'gemini') {
          extracted = await callGeminiModel(
            candidate.model,
            params.buffer,
            params.mimeType,
            params.fileName
          );
        } else if (candidate.provider === 'document_ai') {
          extracted = await callDocumentAi(params.buffer, params.mimeType, params.fileName);
        } else {
          extracted = await callVisionOcr(params.buffer, params.mimeType, params.fileName);
        }

        attempts.push({
          provider: candidate.provider,
          model: candidate.model,
          status: 'SUCCESS',
          duration_ms: Date.now() - started,
          confidence: extracted.confidence_score,
        });

        return {
          ok: true,
          extracted,
          provider: candidate.provider,
          model: candidate.model,
          quotaExhausted: false,
          needsRetry: false,
          retryAfterMs: null,
          errorCode: '',
          error: '',
          attempts,
        };
      } catch (err) {
        const durationMs = Date.now() - started;
        const classified = classifyExtractionError(err);
        lastErrorCode = classified.kind;
        lastErrorMsg = classified.message;

        if (classified.kind === 'QUOTA_DAILY_EXHAUSTED' || classified.kind === 'RATE_LIMITED_RPM') {
          recordCircuitFailure(
            candidate.provider,
            candidate.model,
            classified.kind,
            classified.cooldownMs,
            classified.message
          );
          anyQuotaExhausted = anyQuotaExhausted || classified.kind === 'QUOTA_DAILY_EXHAUSTED';
          longestRetryAfterMs = Math.max(longestRetryAfterMs ?? 0, classified.cooldownMs);
          attempts.push({
            provider: candidate.provider,
            model: candidate.model,
            status: classified.kind === 'QUOTA_DAILY_EXHAUSTED' ? 'QUOTA_EXHAUSTED' : 'RATE_LIMITED',
            duration_ms: durationMs,
            error_code: classified.kind,
            error_message: classified.message.slice(0, 400),
            retry_after_ms: classified.cooldownMs,
            quota_exhausted: classified.kind === 'QUOTA_DAILY_EXHAUSTED',
          });
          // Break inner loop immediately — do NOT retry a quota-limited model!
          break;
        }

        attempts.push({
          provider: candidate.provider,
          model: candidate.model,
          status: 'FAILED',
          duration_ms: durationMs,
          error_code: classified.kind,
          error_message: classified.message.slice(0, 400),
        });

        if (!classified.shouldRetryImmediately || i === maxAttemptsForCandidate - 1) {
          break;
        }
        await new Promise((r) => setTimeout(r, 800 * Math.pow(2, i)));
      }
    }
  }

  return {
    ok: false,
    quotaExhausted: anyQuotaExhausted,
    needsRetry: anyQuotaExhausted || lastErrorCode === 'RATE_LIMITED_RPM' || lastErrorCode === 'TRANSIENT',
    retryAfterMs: longestRetryAfterMs,
    errorCode: lastErrorCode,
    error: lastErrorMsg,
    attempts,
  };
}
