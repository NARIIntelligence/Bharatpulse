import {
  AlertCircle,
  CheckCircle2,
  Clock,
  EyeOff,
  Send,
  XCircle,
} from 'lucide-react';

export function ProcessingStatusText({ status }: { status: string }) {
  switch (status) {
    case 'COMPLETED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          Completed
        </span>
      );
    case 'VERIFIED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          Verified
        </span>
      );
    case 'NEEDS_REVIEW':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          Needs Review
        </span>
      );
    case 'EXTRACTION_FAILED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 whitespace-nowrap">
          <XCircle className="w-3.5 h-3.5 shrink-0" />
          Extraction Failed
        </span>
      );
    case 'NEEDS_RETRY':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          Needs Retry (Quota)
        </span>
      );
    case 'FAILED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 whitespace-nowrap">
          <XCircle className="w-3.5 h-3.5 shrink-0" />
          Failed
        </span>
      );
    case 'PROCESSING':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-navy-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          Processing
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          Uploaded
        </span>
      );
  }
}

export function WhatsAppStatusText({ status }: { status: string }) {
  switch (status) {
    case 'READ':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          Read
        </span>
      );
    case 'DELIVERED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          Delivered
        </span>
      );
    case 'SENT':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 whitespace-nowrap">
          <Send className="w-3.5 h-3.5 shrink-0" />
          Sent
        </span>
      );
    case 'DOCUMENT_PREPARED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          Document Prepared
        </span>
      );
    case 'QUEUED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-navy-700 whitespace-nowrap">
          <Send className="w-3.5 h-3.5 shrink-0" />
          Queued
        </span>
      );
    case 'RETRY_PENDING':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          Retry Pending
        </span>
      );
    case 'DOCUMENT_MISSING':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-700 whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          Document Missing
        </span>
      );
    case 'DELIVERY_BLOCKED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          Delivery Blocked
        </span>
      );
    case 'BLOCKED_UNVERIFIED_RECIPIENT':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          Blocked — No Mobile
        </span>
      );
    case 'SKIPPED_TEST_DOCUMENT':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          Skipped — Test Document
        </span>
      );
    case 'FAILED':
    case 'PROCESS_FAILED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 whitespace-nowrap">
          <XCircle className="w-3.5 h-3.5 shrink-0" />
          {status === 'PROCESS_FAILED' ? 'Process Failed' : 'Failed'}
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          Not Sent
        </span>
      );
  }
}

export function PaymentStatusText({ status }: { status: string }) {
  switch (status) {
    case 'PAID':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          Paid
        </span>
      );
    case 'PARTIAL':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          Partial
        </span>
      );
    case 'PENDING_VERIFICATION':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          Pending Verification
        </span>
      );
    case 'PENDING_EXTRACTION':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          Pending Extraction
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          Unpaid
        </span>
      );
  }
}

export function VisibilityStatusText({ visible }: { visible: boolean }) {
  if (visible) {
    return <span className="text-xs text-slate-600 whitespace-nowrap">Visible</span>;
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 whitespace-nowrap">
      <EyeOff className="w-3.5 h-3.5 shrink-0" />
      Hidden by Distributor
    </span>
  );
}

export function PipelineStageText({ stage }: { stage?: string }) {
  switch (stage) {
    case 'DELIVERED':
    case 'WHATSAPP_DELIVERED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          Delivered
        </span>
      );
    case 'WHATSAPP_SENT':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 whitespace-nowrap">
          <Send className="w-3.5 h-3.5 shrink-0" />
          WhatsApp Sent
        </span>
      );
    case 'WHATSAPP_QUEUED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-navy-700 whitespace-nowrap">
          <Send className="w-3.5 h-3.5 shrink-0" />
          WhatsApp Queued
        </span>
      );
    case 'PENDING_AMOUNT_CALCULATED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          Pending Balance Calculated
        </span>
      );
    case 'DUPLICATE_CHECK_COMPLETED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-navy-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          Duplicate Check Done
        </span>
      );
    case 'INVOICE_VALIDATED':
    case 'VALIDATION_COMPLETED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          Invoice Validated
        </span>
      );
    case 'RETAILER_IDENTIFIED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-navy-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          Retailer Identified
        </span>
      );
    case 'AI_EXTRACTION_COMPLETED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-navy-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          AI Extracted
        </span>
      );
    case 'AI_EXTRACTION_STARTED':
    case 'PROCESSING':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          Processing
        </span>
      );
    case 'TEST_DOCUMENT_BLOCKED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          Test Doc — WA Blocked
        </span>
      );
    case 'SELLER_DISTRIBUTOR_MISMATCH':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 whitespace-nowrap">
          <XCircle className="w-3.5 h-3.5 shrink-0" />
          Seller GSTIN Mismatch
        </span>
      );
    case 'UNMATCHED_EXCEPTION':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          Unmatched Exception
        </span>
      );
    case 'NEEDS_RETRY':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          Awaiting Quota Retry
        </span>
      );
    case 'MANUAL_REVIEW_REQUIRED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          Review Flagged
        </span>
      );
    case 'EXTRACTION_FAILED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 whitespace-nowrap">
          <XCircle className="w-3.5 h-3.5 shrink-0" />
          Extraction Failed
        </span>
      );
    case 'TERMINAL_EXCEPTION':
    case 'PROCESSING_FAILED':
    case 'FAILED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 whitespace-nowrap">
          <XCircle className="w-3.5 h-3.5 shrink-0" />
          {stage === 'TERMINAL_EXCEPTION' ? 'Terminal Exception' : 'Processing Failed'}
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          Uploaded
        </span>
      );
  }
}
