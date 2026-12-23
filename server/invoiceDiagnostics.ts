import { fromFsValue, fsValueType, type FsDocument, type FsValue } from './firestoreRest.ts';

export const INVOICE_REQUIRED_KEYS = [
  'invoice_id',
  'distributor_id',
  'invoice_number',
  'invoice_date',
  'invoice_amount',
  'original_file_path',
  'file_hash',
  'processing_status',
  'whatsapp_status',
  'payment_status',
  'distributor_visibility',
  'created_at',
  'updated_at',
  'created_by',
];

export const INVOICE_ALLOWED_KEYS = new Set([
  'invoice_id',
  'distributor_id',
  'distributor_name',
  'seller_gstin',
  'retailer_id',
  'retailer_name',
  'buyer_gstin',
  'retailer_match_method',
  'retailer_match_confidence',
  'mapping_id',
  'mapping_status',
  'manufacturer_id',
  'manufacturer_name',
  'invoice_number',
  'invoice_date',
  'due_date',
  'payment_terms',
  'invoice_amount',
  'previous_outstanding',
  'verified_payments_applied',
  'approved_adjustments_applied',
  'total_pending_amount',
  'balance_status',
  'reconciliation_required',
  'is_duplicate',
  'pipeline_stage',
  'extraction_provider',
  'extraction_model',
  'extraction_confidence',
  'extraction_status',
  'validation_status',
  'document_type',
  'processing_version',
  'idempotency_key',
  'whatsapp_message_preview',
  'whatsapp_api_response',
  'extracted_data',
  'original_file_path',
  'storage_path',
  'storage_bucket',
  'original_file_name',
  'original_file_mime',
  'content_type',
  'file_size',
  'upload_id',
  'document_storage_status',
  'upload_status',
  'whatsapp_document_status',
  'uploaded_at',
  'file_hash',
  'processing_status',
  'whatsapp_status',
  'payment_status',
  'distributor_visibility',
  'duplicate_flags',
  'validation_errors',
  'fraud_alerts',
  'retry_count',
  'next_retry_at',
  'last_error',
  'hidden_by',
  'hidden_at',
  'created_at',
  'updated_at',
  'created_by',
]);

const VALID_MATCH_METHODS = new Set([
  'GSTIN',
  'MOBILE',
  'SHOP_NAME_ADDRESS_PINCODE',
  'EXISTING_ACCOUNT',
  'PROVISIONAL_AUTO_CREATED',
  'MANUAL',
  'NONE',
  '',
]);

const VALID_BALANCE_STATUSES = new Set(['RECONCILED', 'NOT_RECONCILED', '']);

const VALID_PIPELINE_STAGES = new Set([
  'UPLOADED',
  'UPLOAD_RECEIVED',
  'PROCESSING',
  'AI_EXTRACTION_STARTED',
  'AI_EXTRACTION_COMPLETED',
  'RETAILER_IDENTIFIED',
  'INVOICE_VALIDATED',
  'DUPLICATE_CHECK_COMPLETED',
  'PENDING_AMOUNT_CALCULATED',
  'VALIDATION_COMPLETED',
  'SELLER_DISTRIBUTOR_MISMATCH',
  'UNMATCHED_EXCEPTION',
  'TEST_DOCUMENT_BLOCKED',
  'NEEDS_RETRY',
  'WHATSAPP_QUEUED',
  'WHATSAPP_SENT',
  'DELIVERED',
  'WHATSAPP_DELIVERED',
  'EXTRACTION_FAILED',
  'PROCESSING_FAILED',
  'MANUAL_REVIEW_REQUIRED',
  'TERMINAL_EXCEPTION',
  'FAILED',
  '',
]);

const VALID_PROCESSING_STATUSES = new Set([
  'UPLOADED',
  'PROCESSING',
  'COMPLETED',
  'VERIFIED',
  'NEEDS_RETRY',
  'EXTRACTION_FAILED',
  'NEEDS_REVIEW',
  'FAILED',
]);

const VALID_WHATSAPP_STATUSES = new Set([
  'NOT_SENT',
  'QUEUED',
  'DOCUMENT_PREPARED',
  'SENT',
  'DELIVERED',
  'READ',
  'FAILED',
  'RETRY_PENDING',
  'PROCESS_FAILED',
  'DOCUMENT_MISSING',
  'DELIVERY_BLOCKED',
  'BLOCKED_UNVERIFIED_RECIPIENT',
  'SKIPPED_TEST_DOCUMENT',
]);

const VALID_PAYMENT_STATUSES = new Set([
  'PENDING_EXTRACTION',
  'UNPAID',
  'PENDING_VERIFICATION',
  'PARTIAL',
  'PAID',
]);

const ID_RE = /^[a-zA-Z0-9_-]+$/;

/**
 * Validates every predicate of firestore.rules `isValidInvoice(incoming(), invoiceId)`
 * against the raw Firestore REST wire document (preserving timestampValue vs stringValue).
 * Never emits secrets or auth tokens.
 */
export function diagnoseRawInvoiceRuleMismatch(params: {
  rawDoc: FsDocument | null;
  invoiceId: string;
  expectedDistributorId: string;
  actorRole: 'admin' | 'distributor';
  lookupError?: string;
  isBootstrapAdmin?: boolean;
  emailVerified?: boolean;
  updateFields?: string[];
  updateTransforms?: string[];
}): Record<string, unknown> {
  const {
    rawDoc,
    invoiceId,
    expectedDistributorId,
    actorRole,
    lookupError = '',
    isBootstrapAdmin,
    emailVerified,
    updateFields,
    updateTransforms,
  } = params;

  if (!rawDoc || !rawDoc.fields) {
    return {
      existing_found: false,
      actor_role: actorRole,
      invoice_id: invoiceId,
      expected_distributor_id: expectedDistributorId,
      is_bootstrap_admin: isBootstrapAdmin ?? null,
      email_verified: emailVerified ?? null,
      lookup_error: lookupError || 'document_not_found',
    };
  }

  const fields: Record<string, FsValue> = rawDoc.fields;
  const keys = Object.keys(fields);
  const missingRequired = INVOICE_REQUIRED_KEYS.filter((k) => !(k in fields));
  const extraKeys = keys.filter((k) => !INVOICE_ALLOWED_KEYS.has(k));
  const nullKeys = keys.filter((k) => fsValueType(fields[k]) === 'nullValue');
  const ruleFailures: string[] = [];

  const getDecoded = (k: string) => fromFsValue(fields[k]);

  const checkId = (k: string) => {
    const t = fsValueType(fields[k]);
    const v = getDecoded(k);
    if (t !== 'stringValue' || typeof v !== 'string' || v.length < 1 || v.length > 128 || !ID_RE.test(v)) {
      ruleFailures.push(`${k}:invalid_id(${t}:${String(v).slice(0, 32)})`);
    }
  };

  const checkRequiredStr = (k: string, minLen: number, maxLen: number) => {
    const t = fsValueType(fields[k]);
    const v = getDecoded(k);
    if (t !== 'stringValue' || typeof v !== 'string' || v.length < minLen || v.length > maxLen) {
      ruleFailures.push(
        `${k}:bad_req_str(${t}:${typeof v === 'string' ? v.length : String(v).slice(0, 24)} not in ${minLen}..${maxLen})`
      );
    }
  };

  const checkNullableOptionalStr = (k: string, maxLen: number) => {
    if (!(k in fields)) return;
    const t = fsValueType(fields[k]);
    if (t === 'nullValue') return;
    const v = getDecoded(k);
    if (t !== 'stringValue' || typeof v !== 'string' || v.length > maxLen) {
      ruleFailures.push(`${k}:bad_str(${t}:${typeof v === 'string' ? v.length : String(v).slice(0, 20)}>${maxLen})`);
    }
  };

  const checkNumRange = (k: string, min: number, max: number, required = false) => {
    if (!(k in fields)) {
      if (required) ruleFailures.push(`${k}:missing`);
      return;
    }
    const t = fsValueType(fields[k]);
    if (t === 'nullValue') return;
    const v = getDecoded(k);
    if ((t !== 'integerValue' && t !== 'doubleValue') || typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
      ruleFailures.push(`${k}:bad_num(${t}:${String(v)})`);
    }
  };

  const checkBoundedList = (k: string, maxLen: number) => {
    if (!(k in fields)) return;
    const t = fsValueType(fields[k]);
    if (t === 'nullValue') return;
    const arr = getDecoded(k);
    if (t !== 'arrayValue' || !Array.isArray(arr) || arr.length > maxLen) {
      ruleFailures.push(`${k}:bad_list(${t}:len=${Array.isArray(arr) ? arr.length : -1})`);
      return;
    }
    if (arr.length > 0) {
      const firstRaw = fields[k] && 'arrayValue' in fields[k] ? fields[k].arrayValue.values?.[0] : undefined;
      if (fsValueType(firstRaw) !== 'stringValue') {
        ruleFailures.push(`${k}:bad_list_item0(${fsValueType(firstRaw)})`);
      }
    }
  };

  const checkRequiredTimestamp = (k: string) => {
    const t = fsValueType(fields[k]);
    if (t !== 'timestampValue') {
      ruleFailures.push(`${k}:not_timestamp(${t})`);
    }
  };

  const checkOptionalTimestamp = (k: string) => {
    if (!(k in fields)) return;
    const t = fsValueType(fields[k]);
    if (t !== 'nullValue' && t !== 'timestampValue') {
      ruleFailures.push(`${k}:not_optional_timestamp(${t})`);
    }
  };

  const checkOptionalBool = (k: string) => {
    if (!(k in fields)) return;
    const t = fsValueType(fields[k]);
    if (t !== 'nullValue' && t !== 'booleanValue') {
      ruleFailures.push(`${k}:bad_bool(${t})`);
    }
  };

  if (getDecoded('invoice_id') !== invoiceId) ruleFailures.push('invoice_id_mismatch');
  if (!ID_RE.test(invoiceId) || invoiceId.length < 1 || invoiceId.length > 128) {
    ruleFailures.push('param_invoice_id_invalid');
  }
  checkId('invoice_id');
  checkId('distributor_id');
  checkId('created_by');
  checkRequiredStr('invoice_number', 1, 80);
  checkRequiredStr('invoice_date', 1, 40);
  checkRequiredStr('original_file_path', 1, 500);
  checkRequiredStr('file_hash', 16, 128);
  checkNullableOptionalStr('distributor_name', 200);
  checkNullableOptionalStr('retailer_id', 128);
  checkNullableOptionalStr('retailer_name', 200);
  checkNullableOptionalStr('mapping_id', 128);
  checkNullableOptionalStr('manufacturer_id', 128);
  checkNullableOptionalStr('manufacturer_name', 200);
  checkNullableOptionalStr('due_date', 40);
  checkNullableOptionalStr('payment_terms', 120);
  checkNullableOptionalStr('whatsapp_message_preview', 2000);
  checkNullableOptionalStr('whatsapp_api_response', 1000);
  checkNullableOptionalStr('original_file_name', 260);
  checkNullableOptionalStr('original_file_mime', 120);
  checkNullableOptionalStr('storage_path', 500);
  checkNullableOptionalStr('storage_bucket', 160);
  checkNullableOptionalStr('content_type', 120);
  checkNullableOptionalStr('upload_id', 128);
  checkNullableOptionalStr('next_retry_at', 64);
  checkNullableOptionalStr('last_error', 500);
  checkNullableOptionalStr('hidden_by', 128);
  checkNumRange('retailer_match_confidence', 0, 1);
  checkNumRange('invoice_amount', 0, 1000000000, true);
  checkNumRange('previous_outstanding', 0, 1000000000);
  checkNumRange('verified_payments_applied', 0, 1000000000);
  checkNumRange('approved_adjustments_applied', 0, 1000000000);
  checkNumRange('total_pending_amount', 0, 1000000000);
  checkNumRange('file_size', 0, 100000000);
  checkNumRange('retry_count', 0, 20);
  checkBoundedList('duplicate_flags', 20);
  checkBoundedList('validation_errors', 30);
  checkBoundedList('fraud_alerts', 20);
  checkOptionalBool('reconciliation_required');
  checkOptionalBool('is_duplicate');
  checkOptionalTimestamp('uploaded_at');
  for (const [field, allowed] of [
    ['document_storage_status', ['', 'PENDING', 'VERIFIED', 'MISSING', 'CORRUPTED']],
    ['upload_status', ['', 'UPLOADING', 'UPLOADED', 'COMPLETED', 'FAILED']],
    ['whatsapp_document_status', ['', 'NOT_SENT', 'PENDING', 'DOCUMENT_PREPARED', 'ATTACHED_QUEUED', 'ATTACHED_SENT', 'DELIVERED', 'BLOCKED', 'DOCUMENT_MISSING', 'DELIVERY_BLOCKED', 'FAILED', 'SKIPPED_TEST_DOCUMENT']],
    ['mapping_status', ['', 'PENDING', 'MAPPED', 'AUTO_REGISTERED_AND_MAPPED', 'SELLER_DISTRIBUTOR_MISMATCH', 'UNMATCHED_EXCEPTION']],
    ['extraction_status', ['', 'PENDING', 'COMPLETED', 'NEEDS_RETRY', 'EXTRACTION_FAILED']],
    ['validation_status', ['', 'VALID', 'VALIDATION_WARNING', 'INVALID', 'INCOMPLETE']],
    ['document_type', ['', 'PRODUCTION_INVOICE', 'TEST_DOCUMENT', 'DRAFT_SAMPLE']],
  ] as Array<[string, string[]]>) {
    if (field in fields) {
      const t = fsValueType(fields[field]);
      const v = getDecoded(field);
      if (t !== 'nullValue' && (t !== 'stringValue' || typeof v !== 'string' || !allowed.includes(v))) {
        ruleFailures.push(`${field}:${t}:${JSON.stringify(v)}`);
      }
    }
  }
  if (fsValueType(fields.distributor_visibility) !== 'booleanValue') {
    ruleFailures.push(`distributor_visibility:bad_bool(${fsValueType(fields.distributor_visibility)})`);
  }
  if ('extracted_data' in fields) {
    const t = fsValueType(fields.extracted_data);
    if (t !== 'nullValue' && t !== 'mapValue') {
      ruleFailures.push(`extracted_data:bad_type(${t})`);
    }
  }
  if ('retailer_match_method' in fields) {
    const t = fsValueType(fields.retailer_match_method);
    const v = getDecoded('retailer_match_method');
    if (t !== 'nullValue' && (t !== 'stringValue' || typeof v !== 'string' || !VALID_MATCH_METHODS.has(v))) {
      ruleFailures.push(`retailer_match_method:${t}:${JSON.stringify(v)}`);
    }
  }
  if ('balance_status' in fields) {
    const t = fsValueType(fields.balance_status);
    const v = getDecoded('balance_status');
    if (t !== 'nullValue' && (t !== 'stringValue' || typeof v !== 'string' || !VALID_BALANCE_STATUSES.has(v))) {
      ruleFailures.push(`balance_status:${t}:${JSON.stringify(v)}`);
    }
  }
  if ('pipeline_stage' in fields) {
    const t = fsValueType(fields.pipeline_stage);
    const v = getDecoded('pipeline_stage');
    if (t !== 'nullValue' && (t !== 'stringValue' || typeof v !== 'string' || !VALID_PIPELINE_STAGES.has(v))) {
      ruleFailures.push(`pipeline_stage:${t}:${JSON.stringify(v)}`);
    }
  }
  {
    const t = fsValueType(fields.processing_status);
    const v = getDecoded('processing_status');
    if (t !== 'stringValue' || typeof v !== 'string' || !VALID_PROCESSING_STATUSES.has(v)) {
      ruleFailures.push(`processing_status:${t}:${JSON.stringify(v)}`);
    }
  }
  {
    const t = fsValueType(fields.whatsapp_status);
    const v = getDecoded('whatsapp_status');
    if (t !== 'stringValue' || typeof v !== 'string' || !VALID_WHATSAPP_STATUSES.has(v)) {
      ruleFailures.push(`whatsapp_status:${t}:${JSON.stringify(v)}`);
    }
  }
  {
    const t = fsValueType(fields.payment_status);
    const v = getDecoded('payment_status');
    if (t !== 'stringValue' || typeof v !== 'string' || !VALID_PAYMENT_STATUSES.has(v)) {
      ruleFailures.push(`payment_status:${t}:${JSON.stringify(v)}`);
    }
  }
  checkOptionalTimestamp('hidden_at');
  checkRequiredTimestamp('created_at');
  checkRequiredTimestamp('updated_at');

  const wireTypes: Record<string, string> = {};
  for (const k of [
    'created_at',
    'updated_at',
    'hidden_at',
    'invoice_amount',
    'invoice_number',
    'invoice_date',
    'file_hash',
    'original_file_path',
    'retry_count',
    'extracted_data',
    'duplicate_flags',
    'validation_errors',
    'fraud_alerts',
  ]) {
    if (k in fields) wireTypes[k] = fsValueType(fields[k]);
  }

  return {
    existing_found: true,
    actor_role: actorRole,
    is_bootstrap_admin: isBootstrapAdmin ?? null,
    email_verified: emailVerified ?? null,
    distributor_id: String(getDecoded('distributor_id') ?? ''),
    distributor_matches: getDecoded('distributor_id') === expectedDistributorId,
    processing_status: 'processing_status' in fields ? getDecoded('processing_status') : '<absent>',
    payment_status: 'payment_status' in fields ? getDecoded('payment_status') : '<absent>',
    whatsapp_status: 'whatsapp_status' in fields ? getDecoded('whatsapp_status') : '<absent>',
    pipeline_stage: 'pipeline_stage' in fields ? getDecoded('pipeline_stage') : '<absent>',
    balance_status: 'balance_status' in fields ? getDecoded('balance_status') : '<absent>',
    retailer_match_method: 'retailer_match_method' in fields ? getDecoded('retailer_match_method') : '<absent>',
    missing_required: missingRequired,
    extra_keys: extraKeys,
    null_keys: nullKeys,
    wire_types: wireTypes,
    rule_failures: ruleFailures,
    update_fields: updateFields || [],
    update_transforms: updateTransforms || [],
    doc_update_time: rawDoc.updateTime || null,
  };
}
