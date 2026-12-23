export type UserRole = 'admin' | 'distributor' | 'retailer' | 'manufacturer' | 'field_agent';
export type AccountStatus = 'active' | 'suspended' | 'disabled';

export type ProcessingStatus =
  | 'UPLOADED'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'VERIFIED'
  | 'NEEDS_RETRY'
  | 'EXTRACTION_FAILED'
  | 'NEEDS_REVIEW'
  | 'FAILED';

export type WhatsAppStatus =
  | 'NOT_SENT'
  | 'QUEUED'
  | 'DOCUMENT_PREPARED'
  | 'SENT'
  | 'DELIVERED'
  | 'READ'
  | 'FAILED'
  | 'RETRY_PENDING'
  | 'PROCESS_FAILED'
  | 'DOCUMENT_MISSING'
  | 'DELIVERY_BLOCKED'
  | 'BLOCKED_UNVERIFIED_RECIPIENT'
  | 'SKIPPED_TEST_DOCUMENT';

export type DocumentStorageStatus = 'PENDING' | 'VERIFIED' | 'MISSING' | 'CORRUPTED';

export type UploadStatus = 'UPLOADING' | 'UPLOADED' | 'COMPLETED' | 'FAILED';

export type WhatsAppDocumentStatus =
  | 'NOT_SENT'
  | 'PENDING'
  | 'DOCUMENT_PREPARED'
  | 'ATTACHED_QUEUED'
  | 'ATTACHED_SENT'
  | 'DELIVERED'
  | 'BLOCKED'
  | 'DOCUMENT_MISSING'
  | 'DELIVERY_BLOCKED'
  | 'FAILED'
  | 'SKIPPED_TEST_DOCUMENT';

export type PaymentStatus =
  | 'PENDING_EXTRACTION'
  | 'UNPAID'
  | 'PENDING_VERIFICATION'
  | 'PARTIAL'
  | 'PAID';

export type PaymentMethod = 'CASH' | 'UPI' | 'NEFT' | 'RTGS' | 'IMPS' | 'BANK_TRANSFER' | 'CHEQUE' | 'GATEWAY' | 'OTHER';
export type PaymentVerificationStatus = 'SUBMITTED' | 'VERIFIED' | 'REJECTED';
export type AdjustmentType = 'CREDIT_NOTE' | 'ADJUSTMENT' | 'OPENING_BALANCE';
export type AdjustmentStatus = 'APPROVED' | 'VOIDED';
export type BalanceStatus = 'RECONCILED' | 'NOT_RECONCILED';

export type DocumentType = 'PRODUCTION_INVOICE' | 'TEST_DOCUMENT' | 'DRAFT_SAMPLE';
export type ExtractionStatus = 'PENDING' | 'COMPLETED' | 'NEEDS_RETRY' | 'EXTRACTION_FAILED';
export type MappingStatus =
  | 'PENDING'
  | 'MAPPED'
  | 'AUTO_REGISTERED_AND_MAPPED'
  | 'SELLER_DISTRIBUTOR_MISMATCH'
  | 'UNMATCHED_EXCEPTION';
export type MappingOutcome =
  | 'NEW_RETAILER_CREATED_AND_MAPPED'
  | 'EXISTING_RETAILER_MAPPED'
  | 'ALREADY_MAPPED'
  | 'IDENTITY_VERIFICATION_REQUIRED';
export type ValidationStatus = 'VALID' | 'VALIDATION_WARNING' | 'INVALID' | 'INCOMPLETE';
export type RegistrationSource =
  | 'AUTO_INVOICE_REGISTRATION'
  | 'ADMIN_MANUAL'
  | 'RETAILER_SIGNUP';
export type RegistrationStatus =
  | 'AUTO_REGISTERED'
  | 'PROVISIONAL'
  | 'VERIFIED'
  | 'UNVERIFIED';

export type MappingSource =
  | 'GSTIN'
  | 'MOBILE'
  | 'SHOP_NAME_ADDRESS_PINCODE'
  | 'EXISTING_ACCOUNT'
  | 'PROVISIONAL_AUTO_CREATED'
  | 'MANUAL'
  | 'NONE';

export type PipelineStage =
  | 'UPLOADED'
  | 'UPLOAD_RECEIVED'
  | 'PROCESSING'
  | 'AI_EXTRACTION_STARTED'
  | 'AI_EXTRACTION_COMPLETED'
  | 'RETAILER_IDENTIFIED'
  | 'INVOICE_VALIDATED'
  | 'DUPLICATE_CHECK_COMPLETED'
  | 'PENDING_AMOUNT_CALCULATED'
  | 'VALIDATION_COMPLETED'
  | 'SELLER_DISTRIBUTOR_MISMATCH'
  | 'UNMATCHED_EXCEPTION'
  | 'TEST_DOCUMENT_BLOCKED'
  | 'NEEDS_RETRY'
  | 'WHATSAPP_QUEUED'
  | 'WHATSAPP_SENT'
  | 'DELIVERED'
  | 'WHATSAPP_DELIVERED'
  | 'EXTRACTION_FAILED'
  | 'PROCESSING_FAILED'
  | 'MANUAL_REVIEW_REQUIRED'
  | 'TERMINAL_EXCEPTION'
  | 'FAILED';

export interface UserProfile {
  uid: string;
  email: string;
  display_name: string;
  role: UserRole;
  entity_id?: string;
  status: AccountStatus;
  phone?: string;
  created_at: unknown;
  updated_at: unknown;
}

export interface EmailRoleBinding {
  binding_id: string;
  email: string;
  role: UserRole;
  entity_id: string;
  display_name?: string;
  status: AccountStatus;
  created_by: string;
  created_at: unknown;
  updated_at: unknown;
}

export interface Distributor {
  distributor_id: string;
  name: string;
  gstin: string;
  owner_email: string;
  phone?: string;
  address?: string;
  status: AccountStatus;
  created_at: unknown;
  updated_at: unknown;
}

export interface Retailer {
  retailer_id: string;
  shop_name: string;
  gstin?: string;
  owner_email: string;
  mobile: string;
  mobile_verified?: boolean;
  address?: string;
  city?: string | null;
  district?: string | null;
  state?: string | null;
  pincode?: string;
  source_invoice_id?: string;
  is_provisional?: boolean;
  registration_source?: RegistrationSource;
  registration_status?: RegistrationStatus;
  assigned_distributor_id?: string;
  merged_into_retailer_id?: string;
  identity_notes?: string;
  opening_balance?: number;
  opening_balance_verified?: boolean;
  status: AccountStatus;
  created_at: unknown;
  updated_at: unknown;
}

export interface RetailerIdentityKey {
  key_id: string;
  key_type: 'GSTIN' | 'MOBILE' | 'COMPOSITE';
  retailer_id: string;
  shop_name: string;
  gstin?: string;
  is_provisional?: boolean;
  created_at: unknown;
  updated_at: unknown;
}

export interface DistributorRetailerMapping {
  mapping_id: string;
  distributor_id: string;
  distributor_name?: string;
  retailer_id: string;
  retailer_name?: string;
  retailer_gstin?: string;
  source_invoice_id?: string;
  mapping_source: MappingSource;
  mapping_confidence: number;
  first_invoice_date: string;
  last_invoice_date: string;
  total_invoice_count: number;
  total_invoice_value: number;
  relationship_status: 'ACTIVE' | 'PROVISIONAL' | 'INACTIVE';
  mapping_status?: MappingStatus;
  created_at: unknown;
  updated_at: unknown;
}

export type ManufacturerReportPermission =
  | 'SALES'
  | 'GEOGRAPHIC'
  | 'PRODUCT'
  | 'RETAILER_AGG'
  | 'DISTRIBUTOR_AGG'
  | 'DEMAND'
  | 'COMPETITIVE'
  | 'FINANCIAL'
  | 'PREDICTIVE'
  | 'RECOMMENDATIONS'
  | 'EXPORT_PDF'
  | 'EXPORT_EXCEL';

export interface Manufacturer {
  manufacturer_id: string;
  name: string;
  gstin?: string;
  category?: string;
  authorized_brands?: string[];
  product_categories?: string[];
  authorized_user_emails?: string[];
  report_permissions?: ManufacturerReportPermission[];
  privacy_min_retailers?: number;
  status: AccountStatus;
  created_at: unknown;
  updated_at: unknown;
}

export interface ManufacturerUser {
  manufacturer_user_id: string;
  manufacturer_id: string;
  email: string;
  display_name: string;
  job_title?: string;
  status: AccountStatus;
  created_by: string;
  created_at: unknown;
  updated_at: unknown;
}

export interface ManufacturerBrandPermission {
  permission_id: string;
  manufacturer_id: string;
  brand: string;
  allowed_categories: string[];
  report_permissions: ManufacturerReportPermission[];
  status: AccountStatus;
  updated_by: string;
  created_at: unknown;
  updated_at: unknown;
}

export interface ProductMasterItem {
  product_id: string;
  manufacturer_id: string;
  brand: string;
  category: string;
  subcategory: string;
  product_name: string;
  sku_code?: string;
  hsn_code?: string;
  pack_size?: string;
  mrp?: number;
  status: 'ACTIVE' | 'ARCHIVED';
  created_at: unknown;
  updated_at: unknown;
}

export interface ProductAliasMapping {
  alias_id: string;
  raw_text: string;
  normalized_key: string;
  manufacturer_id?: string;
  brand?: string;
  category?: string;
  subcategory?: string;
  product_id?: string;
  canonical_product_name?: string;
  hsn_code?: string;
  confidence: number;
  review_status: 'VERIFIED' | 'UNCERTAIN_REQUIRES_REVIEW' | 'REJECTED';
  sample_count: number;
  reviewed_by?: string;
  created_at: unknown;
  updated_at: unknown;
}

export interface ProductCategoryNode {
  category_id: string;
  category_name: string;
  subcategories: string[];
  default_hsn_prefixes?: string[];
  status: 'ACTIVE' | 'INACTIVE';
  created_at: unknown;
  updated_at: unknown;
}

export interface AnalyticsDailyProduct {
  agg_id: string;
  manufacturer_id: string;
  brand: string;
  category: string;
  subcategory: string;
  product_name: string;
  sku_or_hsn: string;
  date: string; // YYYY-MM-DD
  month: string; // YYYY-MM
  state: string;
  district: string;
  total_sales_value: number;
  total_taxable_value: number;
  total_gst_value: number;
  total_quantity: number;
  invoice_count: number;
  distinct_retailer_count: number;
  distinct_distributor_count: number;
  privacy_threshold_met: boolean;
  confidence_score: number;
  updated_at: unknown;
}

export interface AnalyticsMonthlyProduct {
  agg_id: string;
  manufacturer_id: string;
  brand: string;
  category: string;
  subcategory: string;
  product_name: string;
  month: string; // YYYY-MM
  state: string;
  total_sales_value: number;
  total_quantity: number;
  invoice_count: number;
  distinct_retailer_count: number;
  repeat_retailer_count: number;
  distinct_distributor_count: number;
  mom_growth_pct: number | null;
  privacy_threshold_met: boolean;
  confidence_score: number;
  updated_at: unknown;
}

export interface AnalyticsGeographic {
  geo_id: string;
  manufacturer_id: string;
  brand: string;
  category: string;
  period_month: string; // YYYY-MM or ALL
  state: string;
  district: string;
  city: string;
  pincode_prefix: string;
  area_tier: 'METRO_TIER1' | 'URBAN_TIER2' | 'SEMI_URBAN_TIER3' | 'RURAL' | 'UNCLASSIFIED';
  total_sales_value: number;
  total_quantity: number;
  invoice_count: number;
  distinct_retailer_count: number;
  active_outlet_coverage_pct: number | null;
  distinct_distributor_count: number;
  growth_pct: number | null;
  privacy_threshold_met: boolean;
  confidence_score: number;
  updated_at: unknown;
}

export interface AnalyticsDistribution {
  dist_agg_id: string;
  manufacturer_id: string;
  brand: string;
  category: string;
  period_month: string;
  state: string;
  active_distributor_count: number;
  active_retailer_count: number;
  repeat_retailer_count: number;
  new_retailer_count: number;
  inactive_retailer_count: number;
  avg_order_value: number;
  avg_lines_per_order: number;
  reorder_rate_pct: number | null;
  white_space_districts: number;
  privacy_threshold_met: boolean;
  updated_at: unknown;
}

export interface AnalyticsDemand {
  demand_id: string;
  manufacturer_id: string;
  brand: string;
  category: string;
  subcategory: string;
  state: string;
  district: string;
  period_month: string;
  observed_purchase_value: number;
  observed_purchase_units: number;
  estimated_unmet_demand_index: number | null;
  reorder_cycle_days: number | null;
  seasonal_index: number | null;
  velocity_tier: 'FAST_MOVING' | 'STEADY' | 'SLOW_MOVING' | 'INSUFFICIENT_DATA';
  is_estimated: boolean;
  privacy_threshold_met: boolean;
  confidence_score: number;
  updated_at: unknown;
}

export interface AnalyticsForecast {
  forecast_id: string;
  manufacturer_id: string;
  brand: string;
  category: string;
  state: string;
  horizon_days: 30 | 90;
  target_period: string;
  projected_sales_mid: number | null;
  projected_sales_low: number | null;
  projected_sales_high: number | null;
  projected_units_mid: number | null;
  stockout_risk_level: 'LOW' | 'MODERATE' | 'HIGH' | 'INSUFFICIENT_HISTORY';
  methodology: string;
  assumptions: string[];
  confidence_score: number;
  based_on_months: number;
  updated_at: unknown;
}

export type MetricDomainCode =
  | 'SALES'
  | 'GEOGRAPHIC'
  | 'PRODUCT'
  | 'RETAILER_AGG'
  | 'DISTRIBUTOR_AGG'
  | 'DEMAND'
  | 'COMPETITIVE'
  | 'FINANCIAL'
  | 'PREDICTIVE'
  | 'RECOMMENDATIONS';

export type MetricAvailabilityStatus =
  | 'AVAILABLE'
  | 'PRIVACY_SUPPRESSED'
  | 'INSUFFICIENT_DATA'
  | 'PERMISSION_RESTRICTED';

export interface MetricDefinition {
  metric_id: string;
  code_number: number;
  name: string;
  domain: MetricDomainCode;
  domain_label: string;
  definition: string;
  formula: string;
  unit: 'INR' | 'UNITS' | 'PERCENT' | 'COUNT' | 'DAYS' | 'INDEX' | 'RATIO' | 'SCORE';
  required_fields: string[];
  aggregation_level: 'BRAND' | 'CATEGORY' | 'SUBCATEGORY' | 'SKU' | 'STATE' | 'DISTRICT' | 'COHORT';
  time_period: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'YOY' | 'ROLLING_90D' | 'FORECAST';
  required_permission: ManufacturerReportPermission;
  is_estimated: boolean;
}

export interface EvaluatedMetricValue extends MetricDefinition {
  value: number | null;
  formatted_value: string;
  availability_status: MetricAvailabilityStatus;
  status_reason?: string;
  confidence_indicator: 'HIGH' | 'MEDIUM' | 'LOW' | 'NA';
  sample_invoices: number;
  distinct_retailers: number;
}

export interface TraceableRecommendation {
  recommendation_id: string;
  priority: 'HIGH' | 'MEDIUM' | 'MONITOR';
  category:
    | 'EXPAND_DISTRIBUTION'
    | 'INCREASE_INVENTORY'
    | 'TARGET_HIGH_GROWTH_DISTRICT'
    | 'PROMOTE_UNDERPENETRATED_SKU'
    | 'LAUNCH_REGIONAL_CAMPAIGN'
    | 'IMPROVE_PACK_SIZE_MIX'
    | 'REDUCE_SLOW_MOVING_ALLOCATION'
    | 'STRENGTHEN_REPEAT_PURCHASE';
  title: string;
  recommended_action: string;
  supporting_metrics: Array<{
    metric_id: string;
    metric_name: string;
    observed_value: string;
  }>;
  evidence_period: string;
  target_geography: string;
  target_product_scope: string;
  confidence_level: 'HIGH' | 'MEDIUM' | 'LOW';
  assumptions: string[];
  limitations: string[];
}

export interface ReportSectionBlock {
  section_code: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J' | 'K';
  title: string;
  summary: string;
  key_metrics: Array<{ label: string; value: string; note?: string }>;
  table_columns?: string[];
  table_rows?: Array<Array<string | number>>;
  caveat?: string;
}

export interface ManufacturerReportPayload {
  executive_summary: string;
  methodology_note: string;
  privacy_threshold_retailers: number;
  privacy_suppressed_cells: number;
  total_observed_sales: number | null;
  total_observed_units: number | null;
  total_observed_invoices: number;
  distinct_retailers_covered: number | null;
  distinct_distributors_covered: number;
  sections: ReportSectionBlock[];
  state_rows: Array<{
    state: string;
    sales_inr: number | null;
    units: number | null;
    invoices: number;
    outlets_display: string;
    growth_pct: number | null;
    privacy_met: boolean;
  }>;
  district_rows: Array<{
    rank: number;
    state: string;
    district: string;
    sales_inr: number | null;
    units: number | null;
    invoices: number;
    outlets_display: string;
    coverage_pct: number | null;
    growth_pct: number | null;
    privacy_met: boolean;
  }>;
  monthly_rows: Array<{
    month: string;
    sales_inr: number | null;
    units: number | null;
    invoices: number;
    outlets_display: string;
    mom_growth_pct: number | null;
    privacy_met: boolean;
  }>;
  product_rows: Array<{
    brand: string;
    category: string;
    subcategory: string;
    product_name: string;
    sales_inr: number | null;
    units: number | null;
    share_within_brand_pct: number | null;
    outlets_display: string;
    privacy_met: boolean;
  }>;
  outlet_coverage_rows: Array<{
    state: string;
    active_outlets_display: string;
    repeat_outlets_display: string;
    reorder_rate_pct: number | null;
    avg_order_value_inr: number | null;
    white_space_districts: number;
    privacy_met: boolean;
  }>;
  growth_rows: Array<{
    segment: string;
    segment_type: 'DISTRICT' | 'PRODUCT' | 'MONTH';
    current_sales_inr: number | null;
    growth_pct: number | null;
    classification: 'ACCELERATING' | 'STEADY' | 'DECLINING' | 'PRIVACY_SUPPRESSED' | 'INSUFFICIENT_DATA';
  }>;
  recommendations: TraceableRecommendation[];
  data_limitations: string[];
}

export interface ManufacturerReport {
  report_id: string;
  manufacturer_id: string;
  manufacturer_name: string;
  title: string;
  query_prompt: string;
  filters_applied: {
    brand?: string;
    category?: string;
    state?: string;
    district?: string;
    date_from?: string;
    date_to?: string;
  };
  date_period_label: string;
  authorized_brands_scope: string[];
  status: 'READY' | 'FAILED';
  report_payload: ManufacturerReportPayload;
  created_by: string;
  created_by_email?: string;
  created_at: unknown;
  updated_at: unknown;
}

export interface ManufacturerChatMessage {
  chat_id: string;
  manufacturer_id: string;
  session_id: string;
  role: 'user' | 'assistant';
  prompt?: string;
  response_text: string;
  blocked_privacy_violation?: boolean;
  chart_spec?: {
    chart_type: 'BAR' | 'LINE' | 'COMPARISON' | 'NONE';
    title: string;
    x_label: string;
    y_label: string;
    series: Array<{ label: string; value: number; secondary_value?: number }>;
  };
  table_spec?: {
    title: string;
    columns: string[];
    rows: Array<Array<string | number>>;
  };
  recommendations?: TraceableRecommendation[];
  linked_report_id?: string;
  ai_model_used?: string;
  confidence_level?: 'HIGH' | 'MEDIUM' | 'LOW';
  data_coverage_note?: string;
  created_by: string;
  created_at: unknown;
}

export interface ManufacturerReportJob {
  job_id: string;
  manufacturer_id: string;
  report_id?: string;
  query_prompt: string;
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  error_message?: string;
  created_by: string;
  created_at: unknown;
  updated_at: unknown;
}

export interface AnalyticsDataQuality {
  quality_id: string;
  manufacturer_id: string;
  total_verified_invoices_in_scope: number;
  total_classified_line_items: number;
  unclassified_line_items_pending_review: number;
  pincode_mapped_coverage_pct: number;
  gstin_verified_outlet_pct: number;
  avg_extraction_confidence: number;
  privacy_min_retailers_threshold: number;
  suppressed_cells_count: number;
  earliest_invoice_date: string;
  latest_invoice_date: string;
  data_freshness_status: 'LIVE_WAREHOUSE' | 'SPARSE_SAMPLE' | 'NO_AUTHORIZED_DATA';
  last_warehouse_sync_at: string;
  updated_at: unknown;
}

export interface ExtractedLineItem {
  product_name: string;
  sku_or_hsn: string;
  quantity: number;
  unit_price: number;
  discount: number;
  taxable_value: number;
  cgst: number;
  sgst: number;
  igst: number;
}

export interface ExtractedInvoiceData {
  invoice_number: string;
  invoice_date: string;
  distributor_name: string;
  distributor_gstin: string;
  manufacturer_name: string;
  manufacturer_gstin: string;
  retailer_name: string;
  retailer_gstin: string;
  retailer_mobile: string;
  retailer_address: string;
  retailer_city?: string;
  retailer_district?: string;
  retailer_state?: string;
  retailer_pincode?: string;
  taxable_value: number;
  cgst: number;
  sgst: number;
  igst: number;
  total_invoice_amount: number | null;
  previous_outstanding?: number | null;
  payment_terms: string;
  due_date: string;
  confidence_score: number;
  source_format: 'PDF' | 'IMAGE' | 'TALLY_XML';
  is_sample_or_draft?: boolean;
  document_markers?: string[];
  extraction_provider?: string;
  extraction_model?: string;
  line_items: ExtractedLineItem[];
}

export interface Invoice {
  invoice_id: string;
  distributor_id: string;
  distributor_name?: string;
  seller_gstin?: string;
  retailer_id?: string;
  retailer_name?: string;
  buyer_gstin?: string;
  retailer_match_method?: MappingSource;
  retailer_match_confidence?: number;
  mapping_id?: string;
  mapping_status?: MappingStatus;
  mapping_outcome?: MappingOutcome;
  manufacturer_id?: string;
  manufacturer_name?: string;
  invoice_number: string;
  invoice_date: string;
  due_date?: string;
  payment_terms?: string;
  invoice_amount: number | null;
  previous_outstanding?: number | null;
  verified_payments_applied?: number;
  approved_adjustments_applied?: number;
  total_pending_amount?: number | null;
  balance_status?: BalanceStatus;
  reconciliation_required?: boolean;
  is_duplicate?: boolean;
  pipeline_stage?: PipelineStage;
  extraction_provider?: string;
  extraction_model?: string;
  extraction_confidence?: number;
  extraction_status?: ExtractionStatus;
  validation_status?: ValidationStatus;
  document_type?: DocumentType;
  processing_version?: string;
  idempotency_key?: string;
  whatsapp_message_preview?: string;
  whatsapp_api_response?: string;
  extracted_data?: ExtractedInvoiceData;
  original_file_path: string;
  storage_path?: string;
  storage_bucket?: string;
  original_file_name?: string;
  original_file_mime?: string;
  content_type?: string;
  file_size?: number;
  upload_id?: string;
  document_storage_status?: DocumentStorageStatus;
  upload_status?: UploadStatus;
  whatsapp_document_status?: WhatsAppDocumentStatus;
  uploaded_at?: unknown;
  file_hash: string;
  processing_status: ProcessingStatus;
  whatsapp_status: WhatsAppStatus;
  payment_status: PaymentStatus;
  distributor_visibility: boolean;
  duplicate_flags?: string[];
  validation_errors?: string[];
  fraud_alerts?: string[];
  retry_count?: number;
  next_retry_at?: string;
  last_error?: string;
  hidden_by?: string;
  hidden_at?: unknown;
  created_at: unknown;
  updated_at: unknown;
  created_by: string;
}

export interface InvoiceItem {
  item_id: string;
  invoice_id: string;
  distributor_id: string;
  retailer_id?: string;
  product_name: string;
  sku_or_hsn?: string;
  quantity: number;
  unit_price: number;
  discount?: number;
  taxable_value?: number;
  cgst?: number;
  sgst?: number;
  igst?: number;
  created_at: unknown;
}

export interface InvoiceEvent {
  event_id: string;
  invoice_id: string;
  distributor_id: string;
  retailer_id?: string;
  event_type: string;
  description: string;
  actor_uid: string;
  actor_role?: string;
  created_at: unknown;
}

export interface WhatsAppLog {
  log_id: string;
  invoice_id: string;
  distributor_id: string;
  retailer_id?: string;
  invoice_number?: string;
  retailer_name?: string;
  invoice_amount?: number | null;
  recipient_phone: string;
  template_key?: string;
  client_reference: string;
  zoho_message_id?: string;
  provider_message_id?: string;
  zoho_request_id?: string;
  document_name?: string;
  document_storage_path?: string;
  message_type?: string;
  secure_invoice_link?: string;
  status: Exclude<WhatsAppStatus, 'NOT_SENT'>;
  error_message?: string;
  failure_reason?: string;
  api_response?: string;
  last_event_key?: string;
  sent_at?: unknown;
  delivered_at?: unknown;
  read_at?: unknown;
  failed_at?: unknown;
  next_retry_at?: string;
  attempt_count: number;
  created_at: unknown;
  updated_at: unknown;
}

export type CollectionPaymentMode = 'CASH' | 'UPI' | 'BANK_TRANSFER' | 'CHEQUE' | 'OTHER';
export type CollectionStatus =
  | 'PENDING_RECONCILIATION'
  | 'VERIFIED'
  | 'REJECTED'
  | 'CORRECTION_REQUESTED';

export type SubscriptionStatus =
  | 'FREE_TRIAL_ACTIVE'
  | 'ACTIVE'
  | 'EXPIRING_SOON'
  | 'EXPIRED'
  | 'PAYMENT_PENDING'
  | 'PAYMENT_VERIFICATION_PENDING'
  | 'SUSPENDED';

export type SubscriptionPaymentStatus =
  | 'PENDING_VERIFICATION'
  | 'VERIFIED'
  | 'REJECTED';

export type SubscriptionAccessPolicy =
  | 'READ_ONLY_GRACE'
  | 'BLOCK_UPLOADS_ON_EXPIRY'
  | 'FULL_RESTRICT_AFTER_GRACE';

export interface DistributorSubscription {
  distributor_id: string;
  plan_id: 'ONBOARDING_FREE_3M' | 'ANNUAL_1999';
  plan_name: string;
  trial_start_at: string;
  trial_end_at: string;
  subscription_start_at?: string | null;
  subscription_end_at?: string | null;
  amount: number;
  currency: 'INR';
  status: SubscriptionStatus;
  grace_period_days?: number;
  last_reminder_milestone?: number | null;
  adjustment_reason?: string;
  created_at: unknown;
  updated_at: unknown;
}

export interface SubscriptionPayment {
  payment_id: string;
  distributor_id: string;
  distributor_name?: string;
  amount: number;
  currency: 'INR';
  payment_mode: 'UPI';
  upi_id_used?: string;
  upi_reference: string;
  payment_proof_path?: string;
  payment_proof_name?: string;
  notes?: string;
  status: SubscriptionPaymentStatus;
  receipt_number?: string;
  submitted_by: string;
  submitted_at: unknown;
  verified_at?: unknown;
  verified_by?: string;
  rejection_reason?: string;
  updated_at: unknown;
}

export type FieldVisitStatus =
  | 'VISITED'
  | 'COLLECTION_DONE'
  | 'PROMISE_TO_PAY'
  | 'SHOP_CLOSED'
  | 'FOLLOW_UP_NEEDED';

export type FieldAssignmentStatus = 'ACTIVE' | 'REASSIGNED' | 'INACTIVE';
export type FieldAssignmentSource = 'AUTO_TERRITORY' | 'MANUAL';
export type TerritoryStatus = 'ACTIVE' | 'INACTIVE';
export type InvoiceCollectionStatus =
  | 'ASSIGNED'
  | 'IN_PROGRESS'
  | 'PARTIALLY_COLLECTED'
  | 'COLLECTED'
  | 'REASSIGNED'
  | 'CLOSED';

export interface DistributorAgentTerritory {
  territoryId: string;
  distributorId: string;
  fieldAgentId: string;
  district: string;
  city?: string;
  area?: string;
  pinCodes: string[];
  territoryName?: string;
  allowSharedCoverage?: boolean;
  status: TerritoryStatus;
  createdBy: string;
  createdAt: unknown;
  updatedAt: unknown;
}

export interface InvoiceCollectionAssignment {
  assignmentId: string;
  distributorId: string;
  invoiceId: string;
  retailerId: string;
  fieldAgentId: string;
  territoryId?: string | null;
  assignmentSource?: 'AUTO_PIPELINE' | 'AUTO_TERRITORY' | 'MANUAL';
  assignedBy: string;
  assignedAt: unknown;
  status: InvoiceCollectionStatus;
  outstandingAtAssignment: number;
  previousFieldAgentId?: string | null;
  reassignedAt?: string | null;
  updatedAt: unknown;
}

export interface FieldAgentRetailerAssignment {
  assignmentId: string;
  distributorId: string;
  fieldAgentId: string;
  retailerId: string;
  assignedBy: string;
  assignmentSource?: FieldAssignmentSource;
  territoryId?: string | null;
  territoryLabel?: string | null;
  assignedAt: unknown;
  status: FieldAssignmentStatus;
  previousFieldAgentId?: string | null;
  lastVisitAt?: string | null;
  lastVisitStatus?: FieldVisitStatus | null;
  lastVisitRemarks?: string | null;
  unassignedAt?: string | null;
  updatedAt: unknown;
}

export interface FieldAgent {
  agent_id: string;
  distributor_id: string;
  distributor_name?: string;
  name: string;
  mobile: string;
  email: string;
  auth_uid?: string;
  assigned_areas: string[];
  status: AccountStatus;
  created_by: string;
  created_at: unknown;
  updated_at: unknown;
}

export type AllocationPolicy = 'MANUAL' | 'OLDEST_FIRST' | 'DIRECT_INVOICE' | 'UNALLOCATED' | 'ADJUSTMENT_REALLOCATION';
export type PaymentAllocationStatus = 'ALLOCATED' | 'PARTIALLY_ALLOCATED' | 'UNALLOCATED';
export type CollectionAllocationMode = 'SINGLE_INVOICE' | 'MULTI_INVOICE' | 'GENERAL_UNALLOCATED';
export type InvoiceARStatus = 'PAID' | 'PARTIALLY_PAID' | 'UNPAID' | 'OVERDUE';
export type RetailerPaymentStatus = 'Fully Paid' | 'Partially Paid' | 'Unpaid' | 'Overdue' | 'No Outstanding';

export interface ProposedInvoiceAllocation {
  invoice_id: string;
  invoice_number?: string;
  amount: number;
}

export interface PaymentAllocation {
  allocation_id: string;
  payment_id: string;
  collection_id?: string;
  distributor_id: string;
  retailer_id: string;
  invoice_id: string;
  invoice_number?: string;
  allocated_amount: number;
  allocation_policy: AllocationPolicy;
  status: 'ACTIVE' | 'REVERSED';
  notes?: string;
  created_by: string;
  allocated_by?: string;
  reversed_by?: string;
  reversed_at?: unknown;
  reversal_reason?: string;
  created_at: unknown;
  updated_at: unknown;
}

export interface FieldCollection {
  collection_id: string;
  distributor_id: string;
  distributor_name?: string;
  agent_id: string;
  agent_name?: string;
  retailer_id: string;
  retailer_name?: string;
  amount: number;
  payment_mode: CollectionPaymentMode;
  allocation_mode?: CollectionAllocationMode;
  proposed_invoice_ids?: string[];
  proposed_allocations?: ProposedInvoiceAllocation[];
  is_advance_payment?: boolean;
  transaction_reference?: string;
  notes?: string;
  proof_path?: string;
  proof_name?: string;
  collection_date: string;
  submitted_by: string;
  submitted_at: unknown;
  status: CollectionStatus;
  ledger_payment_id?: string;
  verified_by?: string;
  verified_at?: unknown;
  rejection_reason?: string;
  correction_note?: string;
  resubmitted_from_collection_id?: string;
  updated_at: unknown;
}

export interface PaymentRecord {
  payment_id: string;
  invoice_id: string;
  distributor_id: string;
  retailer_id: string;
  amount: number;
  method: PaymentMethod;
  reference_number: string;
  status: PaymentVerificationStatus;
  submitted_by: string;
  verified_by?: string;
  verified_at?: unknown;
  payment_date?: string;
  collection_id?: string;
  agent_id?: string;
  agent_name?: string;
  allocation_status?: PaymentAllocationStatus;
  allocated_amount?: number;
  unallocated_amount?: number;
  allocation_policy?: AllocationPolicy;
  is_advance?: boolean;
  receipt_number?: string;
  invoice_allocations_summary?: string;
  notes?: string;
  created_at: unknown;
  updated_at: unknown;
}

export interface CreditAdjustment {
  adjustment_id: string;
  retailer_id: string;
  distributor_id?: string;
  invoice_id?: string;
  type: AdjustmentType;
  amount: number;
  reference_number: string;
  reason: string;
  status: AdjustmentStatus;
  approved_by: string;
  created_at: unknown;
  updated_at: unknown;
}

export interface AuditLog {
  audit_id: string;
  action: string;
  entity_type: string;
  entity_id: string;
  actor_uid: string;
  actor_email?: string;
  actor_role: UserRole;
  details: string;
  created_at: unknown;
}

export interface SystemSetting {
  setting_id: string;
  zoho_agent_alias?: string;
  whatsapp_from_number?: string;
  whatsapp_template_key?: string;
  whatsapp_template_body?: string;
  auto_send_on_verify?: boolean;
  block_duplicate_whatsapp?: boolean;
  retention_days?: number;
  privacy_min_retailers?: number;
  distributor_registration_enabled?: boolean;
  upi_id?: string;
  upi_receiver_name?: string;
  upi_qr_storage_path?: string;
  upi_qr_file_name?: string;
  annual_subscription_price?: number;
  free_trial_months?: number;
  subscription_grace_days?: number;
  renewal_reminder_enabled?: boolean;
  subscription_access_policy?: SubscriptionAccessPolicy;
  payment_instructions?: string;
  updated_by: string;
  updated_at: unknown;
}

export interface InvoiceProcessingJob {
  job_id: string;
  invoice_id: string;
  distributor_id: string;
  file_hash: string;
  processing_version: string;
  idempotency_key: string;
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'NEEDS_RETRY' | 'FAILED';
  provider?: string;
  model?: string;
  attempt_count: number;
  quota_exhausted?: boolean;
  next_retry_at?: string;
  last_error?: string;
  error_code?: string;
  created_at: unknown;
  updated_at: unknown;
}

export interface InvoiceExtractionLog {
  log_id: string;
  invoice_id: string;
  job_id?: string;
  distributor_id: string;
  provider: string;
  model: string;
  status: 'SUCCESS' | 'RATE_LIMITED' | 'QUOTA_EXHAUSTED' | 'FAILED' | 'SKIPPED_CIRCUIT_OPEN';
  duration_ms: number;
  confidence?: number;
  error_code?: string;
  error_message?: string;
  retry_after_ms?: number;
  quota_exhausted?: boolean;
  created_at: unknown;
}

export interface RetailerMatchResult {
  retailer: Retailer | null;
  matchedBy: MappingSource;
  confidence: number;
}

export interface InvoiceValidationResult {
  isValid: boolean;
  validationStatus: ValidationStatus;
  processingStatus: 'COMPLETED' | 'VERIFIED' | 'NEEDS_REVIEW' | 'EXTRACTION_FAILED';
  validationErrors: string[];
  fraudAlerts: string[];
  duplicateFlags: string[];
}

export interface PendingBalanceBreakdown {
  previousOutstanding: number | null;
  currentInvoiceAmount: number;
  verifiedPayments: number;
  approvedAdjustments: number;
  totalPendingAmount: number | null;
  balanceStatus: BalanceStatus;
  reconciliationRequired: boolean;
  basis: 'EXTRACTED_FROM_BILL' | 'RETAILER_LEDGER' | 'UNKNOWN_PREVIOUS_BALANCE';
}

export interface InvoicePdfMeta {
  invoice_id: string;
  distributor_id: string;
  retailer_id: string | null;
  original_file_path: string;
  original_file_name: string;
  content_type: string;
  file_size: number;
  sha256_hash: string;
  uploaded_at: string | null;
  storage_status: DocumentStorageStatus;
  pdf_available: boolean;
  distributor_hidden: boolean;
}

export type RetailerInvoiceDiagnosticCode =
  | 'OPEN_INVOICES_AVAILABLE'
  | 'ALL_INVOICES_PAID'
  | 'NO_INVOICES_FOR_DISTRIBUTOR'
  | 'INVOICES_PENDING_EXTRACTION'
  | 'INVOICE_QUERY_ERROR'
  | 'ONLY_DUPLICATE_OR_TEST_INVOICES';

export interface RetailerInvoiceDiagnostics {
  code: RetailerInvoiceDiagnosticCode;
  total_distributor_invoices_for_retailer: number;
  billable_invoices_count: number;
  open_invoices_count: number;
  paid_invoices_count: number;
  pending_extraction_count: number;
  duplicate_or_test_count: number;
  query_error?: string | null;
  diagnostic_message: string;
}

export interface DocumentAccessAuditRecord {
  access_id: string;
  invoice_id: string;
  invoice_number?: string;
  distributor_id: string;
  retailer_id?: string | null;
  actor_uid: string;
  actor_email?: string;
  actor_role: string;
  action: 'VIEW' | 'DOWNLOAD' | 'PUBLIC_LINK_VIEW' | 'PUBLIC_LINK_DOWNLOAD';
  outcome: 'GRANTED' | 'DENIED' | 'MISSING_DOCUMENT';
  reason: string;
  created_at: string;
}
