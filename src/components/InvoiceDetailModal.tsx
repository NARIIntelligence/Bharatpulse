import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Printer,
  RotateCw,
  Send,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  Invoice,
  InvoiceEvent,
  InvoiceItem,
  Manufacturer,
  PaymentMethod,
  PaymentStatus,
  Retailer,
  SystemSetting,
  UserProfile,
} from '../types/domain';
import { formatINR, formatTimestamp } from '../utils/invoiceLogic';
import {
  adminRepairInvoiceStorage,
  adminReprocessInvoice,
  downloadAuthorizedInvoicePdf,
  requestSignedInvoiceUrl,
  reuploadOriginalInvoiceDocument,
} from '../services/apiClient';
import { PdfDocumentViewer } from './PdfDocumentViewer';
import {
  adminCorrectAndVerifyInvoice,
  adminDeleteInvoicePermanent,
  adminSendOrRetryWhatsApp,
  adminVerifyPaymentStatus,
  listInvoiceEvents,
  listInvoiceItems,
  retailerSubmitPaymentConfirmation,
} from '../services/firestoreService';
import {
  PaymentStatusText,
  PipelineStageText,
  ProcessingStatusText,
  VisibilityStatusText,
  WhatsAppStatusText,
} from './StatusText';

interface InvoiceDetailModalProps {
  invoice: Invoice;
  actor: UserProfile;
  retailers?: Retailer[];
  manufacturers?: Manufacturer[];
  platformSettings?: SystemSetting | null;
  onClose: () => void;
  onUpdated: () => Promise<void> | void;
}

export function InvoiceDetailModal({
  invoice,
  actor,
  retailers = [],
  manufacturers = [],
  platformSettings,
  onClose,
  onUpdated,
}: InvoiceDetailModalProps) {
  const isAdmin = actor.role === 'admin';
  const isRetailer = actor.role === 'retailer';

  const [signedUrl, setSignedUrl] = useState<string | null>(null);
  const [signedError, setSignedError] = useState<string | null>(null);
  const [items, setItems] = useState<InvoiceItem[]>([]);
  const [events, setEvents] = useState<InvoiceEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Admin correction state
  const [editMode, setEditMode] = useState(false);
  const [editNumber, setEditNumber] = useState(invoice.invoice_number);
  const [editDate, setEditDate] = useState(invoice.invoice_date);
  const [editAmount, setEditAmount] = useState(
    invoice.invoice_amount !== null && invoice.invoice_amount !== undefined
      ? String(invoice.invoice_amount)
      : ''
  );
  const [editRetailerId, setEditRetailerId] = useState(invoice.retailer_id || '');
  const [editMfgId, setEditMfgId] = useState(invoice.manufacturer_id || '');
  const [editStatus, setEditStatus] = useState(invoice.processing_status);
  const [deleteReason, setDeleteReason] = useState('');
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  // Retailer payment confirmation form (cannot mark PAID directly — submits PENDING_VERIFICATION)
  const [payAmount, setPayAmount] = useState(
    invoice.invoice_amount !== null && invoice.invoice_amount !== undefined
      ? String(invoice.invoice_amount)
      : ''
  );
  const [payMethod, setPayMethod] = useState<PaymentMethod>('UPI');
  const [payRef, setPayRef] = useState('');
  const [payNotes, setPayNotes] = useState('');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const link = await requestSignedInvoiceUrl(invoice.invoice_id, 15);
        if (active) setSignedUrl(link.url);
      } catch (err) {
        if (active) setSignedError(err instanceof Error ? err.message : 'Original file unavailable');
      }

      try {
        const itms = await listInvoiceItems(invoice.invoice_id, {
          role: actor.role,
          entityId: actor.entity_id,
        });
        if (active) setItems(itms);
        if (isAdmin) {
          const evts = await listInvoiceEvents(invoice.invoice_id, {
            role: actor.role,
            entityId: actor.entity_id,
          });
          if (active) setEvents(evts);
        }
      } catch {
        // Non-blocking secondary load
      }
    })();
    return () => {
      active = false;
    };
  }, [invoice.invoice_id, actor.role, actor.entity_id, isAdmin]);

  // Distributors are strictly barred from opening the AI intelligence modal
  if (!isAdmin && !isRetailer) return null;

  const isXml =
    invoice.original_file_mime?.includes('xml') ||
    invoice.original_file_name?.toLowerCase().endsWith('.xml');
  const isPdf =
    invoice.original_file_mime === 'application/pdf' ||
    invoice.original_file_name?.toLowerCase().endsWith('.pdf');
  const isImage = invoice.original_file_mime?.startsWith('image/');

  const handleAdminSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const matchedRet = retailers.find((r) => r.retailer_id === editRetailerId);
      const matchedMfg = manufacturers.find((m) => m.manufacturer_id === editMfgId);
      await adminCorrectAndVerifyInvoice(
        invoice,
        {
          invoice_number: editNumber,
          invoice_date: editDate,
          invoice_amount:
            editAmount.trim() === ''
              ? null
              : Number.isFinite(Number(editAmount))
              ? Number(editAmount)
              : null,
          retailer_id: editRetailerId,
          retailer_name: matchedRet?.shop_name || invoice.retailer_name || '',
          manufacturer_id: editMfgId,
          manufacturer_name: matchedMfg?.name || invoice.manufacturer_name || '',
          processing_status: editStatus,
        },
        actor
      );
      setEditMode(false);
      setFeedback({ type: 'ok', text: 'Invoice metadata updated and recorded in audit log.' });
      await onUpdated();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Update failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleAdminReprocess = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await adminReprocessInvoice(invoice.invoice_id);
      setFeedback({
        type: res.ok ? 'ok' : 'err',
        text: res.ok
          ? `Backend AI reprocessing completed (${res.processingStatus} · ${res.pipelineStage}).`
          : `Reprocessing finished with alert: ${res.error || res.processingStatus}`,
      });
      await onUpdated();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Reprocessing failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleAdminRepairStorage = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await adminRepairInvoiceStorage(invoice.invoice_id);
      const item = res.results[0];
      setFeedback({
        type: item?.ok ? 'ok' : 'err',
        text: item?.ok
          ? `Original PDF verified (${item.storage_path || invoice.original_file_path}, ${item.file_size || 0} bytes)${item.restored ? ' and copied to permanent vault.' : '.'}`
          : item?.error || 'Original invoice document is missing in Firebase Storage.',
      });
      await onUpdated();
      if (item?.ok) {
        try {
          const link = await requestSignedInvoiceUrl(invoice.invoice_id, 15);
          setSignedUrl(link.url);
          setSignedError(null);
        } catch {
          // ignore secondary preview error
        }
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Storage verification failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleAdminReuploadOriginal = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await reuploadOriginalInvoiceDocument({
        invoiceId: invoice.invoice_id,
        distributorId: invoice.distributor_id,
        file,
      });
      setFeedback({
        type: 'ok',
        text: `Original PDF restored on ${invoice.invoice_id} (${res.storage_path}, ${res.file_size} bytes).`,
      });
      setSignedError(null);
      await onUpdated();
      try {
        const link = await requestSignedInvoiceUrl(invoice.invoice_id, 15);
        setSignedUrl(link.url);
      } catch {
        // ignore secondary preview error
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Original PDF re-upload failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleAdminWhatsApp = async () => {
    const retailer = retailers.find((r) => r.retailer_id === invoice.retailer_id);
    if (!retailer) {
      setFeedback({ type: 'err', text: 'Assign a registered retailer before dispatching WhatsApp.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await adminSendOrRetryWhatsApp({
        invoice,
        retailer,
        settings: platformSettings,
        actor,
      });
      setFeedback({
        type: res.ok ? 'ok' : 'err',
        text: res.ok
          ? `WhatsApp notification queued via Zoho CPaaS (${res.status}).`
          : `WhatsApp dispatch ${res.status}: ${res.error}`,
      });
      await onUpdated();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Dispatch error.' });
    } finally {
      setBusy(false);
    }
  };

  const handleAdminPaymentStatus = async (status: PaymentStatus) => {
    setBusy(true);
    setFeedback(null);
    try {
      await adminVerifyPaymentStatus({
        invoice,
        newInvoiceStatus: status,
        actor,
      });
      setFeedback({ type: 'ok', text: `Payment status updated to ${status}.` });
      await onUpdated();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Payment update failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleAdminPermanentDelete = async () => {
    if (deleteReason.trim().length < 5) {
      setFeedback({ type: 'err', text: 'Provide a retention-policy reason (at least 5 characters).' });
      return;
    }
    setBusy(true);
    try {
      await adminDeleteInvoicePermanent(invoice, deleteReason.trim(), actor);
      await onUpdated();
      onClose();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Deletion failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleRetailerPaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payRef.trim() || payRef.trim().length < 3) {
      setFeedback({ type: 'err', text: 'Enter a valid UTR / transaction reference number.' });
      return;
    }
    const amt = Number(payAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setFeedback({ type: 'err', text: 'Enter a valid payment amount greater than zero.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await retailerSubmitPaymentConfirmation({
        invoice,
        amount: amt,
        method: payMethod,
        reference_number: payRef.trim(),
        notes: payNotes.trim(),
        actor,
      });
      setPayRef('');
      setPayNotes('');
      setFeedback({
        type: 'ok',
        text: 'Payment confirmation submitted. Status updates to Paid after verification.',
      });
      await onUpdated();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Submission failed.' });
    } finally {
      setBusy(false);
    }
  };

  const ext = invoice.extracted_data;
  const paymentsAdjusted =
    (Number(invoice.verified_payments_applied) || 0) +
    (Number(invoice.approved_adjustments_applied) || 0);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Invoice ${invoice.invoice_number} details`}
    >
      <div className="bg-white w-full max-w-4xl h-full overflow-y-auto border-l border-slate-200 flex flex-col">
        {/* Header */}
        <div className="sticky top-0 z-10 bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-slate-900 truncate font-mono">
              {invoice.invoice_number}
            </h2>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-0.5">
              <span>{invoice.distributor_name || invoice.distributor_id}</span>
              <span aria-hidden="true">·</span>
              <span>{invoice.retailer_name || 'Unmatched Retailer'}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{invoice.invoice_date}</span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setFeedback(null);
                downloadAuthorizedInvoicePdf(
                  invoice.invoice_id,
                  invoice.original_file_name || `${invoice.invoice_number}.pdf`
                ).catch((err) => {
                  setFeedback({
                    type: 'err',
                    text: err instanceof Error ? err.message : 'Unable to download original bill.',
                  });
                });
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Download Original Bill
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close invoice detail drawer"
              className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-6 space-y-6 flex-1">
          {feedback && (
            <div
              className={`p-3.5 rounded-lg border text-sm ${
                feedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              {feedback.text}
            </div>
          )}

          {invoice.document_type === 'TEST_DOCUMENT' && (
            <div className="p-3.5 rounded-lg border border-amber-300 bg-amber-50 text-xs text-amber-950 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">TEST / SAMPLE DOCUMENT DETECTED</p>
                <p className="mt-0.5 text-amber-900">
                  This bill contains sample/draft markers and is excluded from live retailer balances. Real WhatsApp payment demands are automatically blocked.
                </p>
              </div>
            </div>
          )}

          {/* Status Strip — Strictly role-scoped */}
          {isAdmin ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pb-5 border-b border-slate-200">
              <div>
                <p className="text-xs text-slate-500 mb-1">Invoice Amount</p>
                <p className="text-lg font-bold text-slate-900 font-mono tabular-nums">
                  {formatINR(invoice.invoice_amount)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500 mb-1">AI & Pipeline Stage</p>
                <ProcessingStatusText status={invoice.processing_status} />
                <div className="mt-0.5">
                  <PipelineStageText stage={invoice.pipeline_stage} />
                </div>
              </div>
              <div>
                <p className="text-xs text-slate-500 mb-1">WhatsApp Status</p>
                <WhatsAppStatusText status={invoice.whatsapp_status} />
              </div>
              <div>
                <p className="text-xs text-slate-500 mb-1">Payment Status</p>
                <PaymentStatusText status={invoice.payment_status} />
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pb-5 border-b border-slate-200">
              <div>
                <p className="text-xs text-slate-500 mb-1">Invoice Amount</p>
                <p className="text-lg font-bold text-slate-900 font-mono tabular-nums">
                  {formatINR(invoice.invoice_amount)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500 mb-1">Due Date</p>
                <p className="text-sm font-semibold text-slate-900 font-mono">
                  {invoice.due_date || ext?.due_date || 'As per bill'}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500 mb-1">Total Pending Balance</p>
                <p className="text-sm font-bold font-mono tabular-nums text-slate-900">
                  {invoice.reconciliation_required || invoice.total_pending_amount === null || invoice.total_pending_amount === undefined
                    ? 'Pending Reconciliation'
                    : formatINR(invoice.total_pending_amount)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500 mb-1">Payment Status</p>
                <PaymentStatusText status={invoice.payment_status} />
              </div>
            </div>
          )}

          {/* Pending Balance Breakdown (Visible to both Admin and Retailer) */}
          <section className="p-4 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
                Pending Balance Breakdown
              </h3>
              <span className="text-[11px] font-mono font-semibold text-slate-600">
                {invoice.balance_status ||
                  (invoice.reconciliation_required ||
                  invoice.total_pending_amount === null ||
                  invoice.total_pending_amount === undefined
                    ? 'NOT_RECONCILED'
                    : 'RECONCILED')}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <span className="text-slate-500 block">Previous Outstanding</span>
                <span className="font-mono font-semibold text-slate-900">
                  {invoice.previous_outstanding !== null && invoice.previous_outstanding !== undefined
                    ? formatINR(invoice.previous_outstanding)
                    : 'Not on record'}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Current Invoice</span>
                <span className="font-mono font-semibold text-slate-900">
                  {invoice.invoice_amount !== null && invoice.invoice_amount !== undefined
                    ? formatINR(invoice.invoice_amount)
                    : 'Pending Extraction'}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Verified Payments & Credits</span>
                <span className="font-mono font-semibold text-emerald-700">
                  {formatINR(paymentsAdjusted)}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Total Pending Amount</span>
                <span className="font-mono font-bold text-slate-950">
                  {invoice.invoice_amount === null || invoice.invoice_amount === undefined
                    ? 'Pending Extraction'
                    : invoice.reconciliation_required ||
                      invoice.total_pending_amount === null ||
                      invoice.total_pending_amount === undefined
                    ? 'NOT_RECONCILED'
                    : formatINR(invoice.total_pending_amount)}
                </span>
              </div>
            </div>
          </section>

          {/* Admin-ONLY Retailer Match, Mapping Record & Retry Diagnostics */}
          {isAdmin && (
            <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-lg border border-slate-200 bg-white space-y-2 text-xs">
                <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
                  Retailer Identification & Mapping Record
                </h3>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="text-slate-500 block">Match Method</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {invoice.retailer_match_method || 'NONE'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Match Confidence</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {typeof invoice.retailer_match_confidence === 'number'
                        ? `${Math.round(invoice.retailer_match_confidence * 100)}%`
                        : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Mapping Status</span>
                    <span className={`font-mono font-semibold ${
                      invoice.mapping_status === 'SELLER_DISTRIBUTOR_MISMATCH' || invoice.mapping_status === 'UNMATCHED_EXCEPTION'
                        ? 'text-red-700'
                        : 'text-slate-900'
                    }`}>
                      {invoice.mapping_status || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Validation Status</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {invoice.validation_status || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Seller GSTIN</span>
                    <span className="font-mono text-slate-800 break-all">
                      {invoice.seller_gstin || ext?.distributor_gstin || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Buyer GSTIN</span>
                    <span className="font-mono text-slate-800 break-all">
                      {invoice.buyer_gstin || ext?.retailer_gstin || '—'}
                    </span>
                  </div>
                  <div className="col-span-2">
                    <span className="text-slate-500 block">Distributor–Retailer Mapping ID</span>
                    <span className="font-mono text-slate-800 break-all">
                      {invoice.mapping_id || 'Not yet mapped'}
                    </span>
                  </div>
                  <div className="col-span-2">
                    <span className="text-slate-500 block">Duplicate Check</span>
                    <span
                      className={`font-semibold ${
                        invoice.is_duplicate ? 'text-amber-700' : 'text-emerald-700'
                      }`}
                    >
                      {invoice.is_duplicate
                        ? `Flagged (${invoice.duplicate_flags?.join(', ') || 'DUPLICATE'})`
                        : 'Clear — No duplicate detected'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="p-4 rounded-lg border border-slate-200 bg-white space-y-2 text-xs">
                <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
                  Extraction Engine & Retry Diagnostics
                </h3>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="text-slate-500 block">Provider / Model</span>
                    <span className="font-mono font-semibold text-slate-900 break-all">
                      {invoice.extraction_provider
                        ? `${invoice.extraction_provider}${invoice.extraction_model ? ` · ${invoice.extraction_model}` : ''}`
                        : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Document Type</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {invoice.document_type || 'PRODUCTION_INVOICE'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Retry Attempts</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {invoice.retry_count ?? 0}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Next Auto-Retry</span>
                    <span className="font-mono text-slate-800">
                      {invoice.next_retry_at ? formatTimestamp(invoice.next_retry_at) : '—'}
                    </span>
                  </div>
                  <div className="col-span-2">
                    <span className="text-slate-500 block">Last Error</span>
                    <span className={invoice.last_error ? 'text-red-700 font-medium break-words' : 'text-emerald-700'}>
                      {invoice.last_error || 'None recorded'}
                    </span>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* Admin-ONLY Validation, Duplicate & Fraud Alerts */}
          {isAdmin &&
            ((invoice.validation_errors?.length || 0) > 0 ||
              (invoice.fraud_alerts?.length || 0) > 0 ||
              (invoice.duplicate_flags?.length || 0) > 0) && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 space-y-2">
                <div className="flex items-center gap-2 text-amber-900 font-semibold text-sm">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  Admin Validation, Duplicate & Fraud Alerts
                </div>
                <ul className="list-disc pl-5 text-xs text-amber-900 space-y-1">
                  {(invoice.validation_errors || []).map((err, i) => (
                    <li key={`ve-${i}`}>{err}</li>
                  ))}
                  {(invoice.fraud_alerts || []).map((al, i) => (
                    <li key={`fa-${i}`}>{al}</li>
                  ))}
                </ul>
              </div>
            )}

          {/* Original Document Preview */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <FileText className="w-4 h-4 text-navy-700" />
                Original Tally / GST Document
              </h3>
              <div className="flex items-center gap-3 text-xs text-slate-500">
                {isAdmin && (
                  <span className="font-mono">SHA-256: {invoice.file_hash.slice(0, 16)}…</span>
                )}
                {signedUrl && (
                  <a
                    href={signedUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-navy-700 hover:underline font-medium"
                  >
                    Open Signed View
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            </div>

            {(isPdf || isImage) && (
              <PdfDocumentViewer
                key={invoice.invoice_id}
                invoiceId={invoice.invoice_id}
                invoiceNumber={invoice.invoice_number}
                fallbackFileName={invoice.original_file_name}
                mode="authenticated"
                compact
                showDownloadButton
              />
            )}

            {signedError && !isPdf && !isImage && (
              <div className="p-4 border border-slate-200 rounded-lg bg-slate-50 text-xs text-slate-600">
                Original file preview note: {signedError}
              </div>
            )}

            {isXml && ext && (
              <div className="border border-slate-200 rounded-lg p-4 bg-slate-50 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold text-slate-700">
                    Original Tally XML Sales Voucher
                  </p>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Print Voucher
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Admin-ONLY AI-Extracted GST Details & Correction Form */}
          {isAdmin && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  AI-Extracted Indian GST Intelligence
                </h3>
                <button
                  type="button"
                  onClick={() => setEditMode((v) => !v)}
                  className="text-xs font-semibold text-navy-700 hover:underline"
                >
                  {editMode ? 'Cancel Correction' : 'Edit & Verify Fields'}
                </button>
              </div>

              {editMode ? (
                <form
                  onSubmit={handleAdminSave}
                  className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 border border-slate-200 rounded-lg bg-slate-50"
                >
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Invoice Number</label>
                    <input
                      value={editNumber}
                      onChange={(e) => setEditNumber(e.target.value)}
                      required
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Invoice Date</label>
                    <input
                      value={editDate}
                      onChange={(e) => setEditDate(e.target.value)}
                      required
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Invoice Amount (INR)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={editAmount}
                      onChange={(e) => setEditAmount(e.target.value)}
                      placeholder="Leave blank if unextracted"
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Processing Status</label>
                    <select
                      value={editStatus}
                      onChange={(e) => setEditStatus(e.target.value as Invoice['processing_status'])}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                    >
                      <option value="COMPLETED">COMPLETED</option>
                      <option value="VERIFIED">VERIFIED</option>
                      <option value="NEEDS_RETRY">NEEDS_RETRY</option>
                      <option value="NEEDS_REVIEW">NEEDS_REVIEW</option>
                      <option value="EXTRACTION_FAILED">EXTRACTION_FAILED</option>
                      <option value="FAILED">FAILED</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Mapped Retailer</label>
                    <select
                      value={editRetailerId}
                      onChange={(e) => setEditRetailerId(e.target.value)}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                    >
                      <option value="">-- Unassigned --</option>
                      {retailers.map((r) => (
                        <option key={r.retailer_id} value={r.retailer_id}>
                          {r.shop_name} ({r.mobile || 'No mobile'})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Manufacturer</label>
                    <select
                      value={editMfgId}
                      onChange={(e) => setEditMfgId(e.target.value)}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                    >
                      <option value="">-- Unassigned --</option>
                      {manufacturers.map((m) => (
                        <option key={m.manufacturer_id} value={m.manufacturer_id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setEditMode(false)}
                      className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={busy}
                      className="px-4 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50"
                    >
                      Save Correction
                    </button>
                  </div>
                </form>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3 p-4 border border-slate-200 rounded-lg text-xs">
                  <div>
                    <span className="text-slate-500 block">Distributor & GSTIN</span>
                    <span className="font-medium text-slate-900">
                      {ext?.distributor_name || invoice.distributor_name || '—'}
                    </span>
                    <span className="block font-mono text-slate-500">{ext?.distributor_gstin || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Retailer & GSTIN</span>
                    <span className="font-medium text-slate-900">
                      {ext?.retailer_name || invoice.retailer_name || '—'}
                    </span>
                    <span className="block font-mono text-slate-500">{ext?.retailer_gstin || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Retailer Mobile & Address</span>
                    <span className="font-mono text-slate-900">{ext?.retailer_mobile || '—'}</span>
                    <span className="block text-slate-500 truncate">{ext?.retailer_address || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Manufacturer</span>
                    <span className="font-medium text-slate-900">
                      {invoice.manufacturer_name || ext?.manufacturer_name || '—'}
                    </span>
                    <span className="block font-mono text-slate-500">{ext?.manufacturer_gstin || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Tax Breakdown (INR)</span>
                    <span className="font-mono tabular-nums text-slate-900">
                      Taxable {formatINR(ext?.taxable_value)} · CGST {formatINR(ext?.cgst)} · SGST {formatINR(ext?.sgst)} · IGST {formatINR(ext?.igst)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Payment Terms & Due Date</span>
                    <span className="font-medium text-slate-900">{invoice.payment_terms || ext?.payment_terms || 'Standard'}</span>
                    <span className="block font-mono text-slate-500">
                      Due: {invoice.due_date || ext?.due_date || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Distributor Portal Visibility</span>
                    <VisibilityStatusText visible={invoice.distributor_visibility} />
                  </div>
                  <div>
                    <span className="text-slate-500 block">Uploaded At</span>
                    <span className="text-slate-900 font-mono">{formatTimestamp(invoice.uploaded_at || invoice.created_at)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Document Storage Status</span>
                    <span
                      className={`font-mono font-semibold ${
                        invoice.document_storage_status === 'VERIFIED'
                          ? 'text-emerald-700'
                          : invoice.document_storage_status === 'MISSING' ||
                            invoice.document_storage_status === 'CORRUPTED'
                          ? 'text-red-700'
                          : 'text-amber-700'
                      }`}
                    >
                      {invoice.document_storage_status || 'PENDING'}
                    </span>
                    <span className="block font-mono text-[11px] text-slate-500">
                      {invoice.file_size ? `${invoice.file_size.toLocaleString('en-IN')} B · ` : ''}
                      {invoice.content_type || invoice.original_file_mime || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">WhatsApp PDF Attachment</span>
                    <span
                      className={`font-mono font-semibold ${
                        invoice.whatsapp_document_status === 'DELIVERED' ||
                        invoice.whatsapp_document_status === 'ATTACHED_SENT'
                          ? 'text-emerald-700'
                          : invoice.whatsapp_document_status === 'BLOCKED' ||
                            invoice.whatsapp_document_status === 'FAILED'
                          ? 'text-red-700'
                          : 'text-slate-700'
                      }`}
                    >
                      {invoice.whatsapp_document_status || 'NOT_SENT'}
                    </span>
                  </div>
                  <div className="sm:col-span-2 lg:col-span-3">
                    <span className="text-slate-500 block">Permanent Vault Location</span>
                    <span className="text-slate-700 font-mono break-all">
                      {invoice.storage_bucket ? `${invoice.storage_bucket}/` : ''}
                      {invoice.storage_path || invoice.original_file_path}
                    </span>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Admin-ONLY Rendered WhatsApp Message Preview & API Response */}
          {isAdmin && invoice.whatsapp_message_preview && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold text-slate-900">
                WhatsApp Notification Message Preview
              </h3>
              <pre className="p-4 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-800 whitespace-pre-wrap font-sans leading-relaxed">
                {invoice.whatsapp_message_preview}
              </pre>
            </section>
          )}
          {isAdmin && invoice.whatsapp_api_response && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold text-slate-900">
                WhatsApp API Response (Zoho CPaaS)
              </h3>
              <pre className="p-3.5 rounded-lg border border-slate-200 bg-slate-900 text-slate-100 text-[11px] font-mono overflow-x-auto whitespace-pre-wrap break-all">
                {invoice.whatsapp_api_response}
              </pre>
            </section>
          )}

          {/* Bill Line Items */}
          {(items.length > 0 || (ext?.line_items?.length || 0) > 0) && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold text-slate-900">Bill Line Items</h3>
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-3 font-semibold">Product</th>
                      <th className="py-2.5 px-3 font-semibold">HSN/SKU</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Qty</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Unit Price</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Taxable</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(items.length > 0 ? items : ext?.line_items || []).map((li, idx) => (
                      <tr key={idx}>
                        <td className="py-2 px-3 text-slate-900 font-medium">{li.product_name}</td>
                        <td className="py-2 px-3 font-mono text-slate-600">{li.sku_or_hsn || '—'}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{li.quantity}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{formatINR(li.unit_price)}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{formatINR(li.taxable_value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Admin Controls */}
          {isAdmin && (
            <section className="border-t border-slate-200 pt-5 space-y-4">
              <h3 className="text-sm font-semibold text-slate-900">Administrative Controls</h3>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleAdminRepairStorage}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                >
                  <FileText className="w-3.5 h-3.5" />
                  Verify / Repair Storage
                </button>
                <label className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-amber-950 bg-amber-50 border border-amber-300 rounded-lg hover:bg-amber-100 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  Re-upload Original PDF
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    disabled={busy}
                    onChange={handleAdminReuploadOriginal}
                    className="hidden"
                  />
                </label>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleAdminReprocess}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-navy-900 bg-navy-50 border border-navy-200 rounded-lg hover:bg-navy-100 disabled:opacity-50"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  Re-run AI Processing
                </button>
                <button
                  type="button"
                  disabled={
                    busy ||
                    invoice.document_type === 'TEST_DOCUMENT' ||
                    (invoice.processing_status !== 'COMPLETED' &&
                      invoice.processing_status !== 'VERIFIED')
                  }
                  onClick={handleAdminWhatsApp}
                  title={
                    invoice.document_type === 'TEST_DOCUMENT'
                      ? 'WhatsApp payment demand disabled for TEST / SAMPLE documents'
                      : undefined
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  {invoice.document_type === 'TEST_DOCUMENT'
                    ? 'WhatsApp Blocked (Test Doc)'
                    : invoice.whatsapp_status === 'NOT_SENT'
                    ? 'Send WhatsApp Now'
                    : 'Retry WhatsApp'}
                </button>
                <button
                  type="button"
                  disabled={busy || invoice.payment_status === 'PAID'}
                  onClick={() => handleAdminPaymentStatus('PAID')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Verify & Mark Paid
                </button>
                <button
                  type="button"
                  disabled={busy || invoice.payment_status === 'PARTIAL'}
                  onClick={() => handleAdminPaymentStatus('PARTIAL')}
                  className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                >
                  Mark Partial
                </button>
                <button
                  type="button"
                  disabled={busy || invoice.payment_status === 'UNPAID'}
                  onClick={() => handleAdminPaymentStatus('UNPAID')}
                  className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                >
                  Reset Unpaid
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteOpen((v) => !v)}
                  className="ml-auto inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Retention Delete
                </button>
              </div>

              {confirmDeleteOpen && (
                <div className="p-4 border border-red-200 bg-red-50/70 rounded-lg space-y-3">
                  <p className="text-xs text-red-900 font-medium">
                    Controlled Permanent Deletion: This action writes an immutable audit log entry before removing the Firestore invoice document.
                  </p>
                  <input
                    value={deleteReason}
                    onChange={(e) => setDeleteReason(e.target.value)}
                    placeholder="Enter retention-policy authorization reason..."
                    className="w-full px-3 py-2 text-xs bg-white border border-red-300 rounded-lg"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteOpen(false)}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleAdminPermanentDelete}
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-red-700 rounded-md hover:bg-red-800 disabled:opacity-50"
                    >
                      Confirm Permanent Delete
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Retailer Payment Submission */}
          {isRetailer && (
            <section className="border-t border-slate-200 pt-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Payment Instructions & Verification</h3>
                <p className="text-xs text-slate-600 mt-1 whitespace-pre-line">
                  {platformSettings?.payment_instructions ||
                    'Complete NEFT / RTGS / UPI settlement to your distributor account and submit the UTR / transaction reference below. Payment status updates to Paid after verification.'}
                </p>
              </div>

              {invoice.payment_status !== 'PAID' ? (
                <form
                  onSubmit={handleRetailerPaymentSubmit}
                  className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 border border-slate-200 rounded-lg bg-slate-50"
                >
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Amount Paid (INR)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={payAmount}
                      onChange={(e) => setPayAmount(e.target.value)}
                      required
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Payment Method</label>
                    <select
                      value={payMethod}
                      onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                    >
                      <option value="UPI">UPI</option>
                      <option value="NEFT">NEFT</option>
                      <option value="RTGS">RTGS</option>
                      <option value="IMPS">IMPS</option>
                      <option value="CHEQUE">Cheque</option>
                      <option value="GATEWAY">Payment Gateway</option>
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      UTR / Transaction Reference Number
                    </label>
                    <input
                      value={payRef}
                      onChange={(e) => setPayRef(e.target.value)}
                      placeholder="e.g., UTR435612987654"
                      required
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">Notes (Optional)</label>
                    <input
                      value={payNotes}
                      onChange={(e) => setPayNotes(e.target.value)}
                      placeholder="Bank branch or remittance remarks"
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div className="sm:col-span-2 flex items-center justify-between gap-3 pt-1">
                    <p className="text-xs text-slate-500 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      Status becomes Paid after verified confirmation.
                    </p>
                    <button
                      type="submit"
                      disabled={busy}
                      className="px-4 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 whitespace-nowrap disabled:opacity-50"
                    >
                      Submit Payment Proof
                    </button>
                  </div>
                </form>
              ) : (
                <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-900 font-medium">
                  This invoice has been verified as Paid.
                </div>
              )}
            </section>
          )}

          {/* Admin-ONLY Pipeline & Activity Log Timeline */}
          {isAdmin && (
            <section className="border-t border-slate-200 pt-5 space-y-2.5">
              <h3 className="text-sm font-semibold text-slate-900">Invoice Pipeline & Activity History</h3>
              {events.length === 0 ? (
                <p className="text-xs text-slate-500">No activity events recorded yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {events.map((evt) => (
                    <div key={evt.event_id} className="px-4 py-2.5 flex items-start justify-between gap-4 text-xs">
                      <div>
                        <span className="font-semibold text-slate-900">{evt.event_type}</span>
                        <p className="text-slate-600 mt-0.5">{evt.description}</p>
                      </div>
                      <span className="text-slate-500 font-mono whitespace-nowrap shrink-0">
                        {formatTimestamp(evt.created_at)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
