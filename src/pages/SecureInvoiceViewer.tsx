import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Calendar, FileText, Lock, RefreshCw, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getInvoiceById } from '../services/firestoreService';
import {
  fetchPublicInvoiceMeta,
  type PublicInvoiceMetaResponse,
} from '../services/apiClient';
import type { Invoice } from '../types/domain';
import { formatINR } from '../utils/invoiceLogic';
import { getDashboardPathForRole } from '../utils/portalAuth';
import { PaymentStatusText, ProcessingStatusText } from '../components/StatusText';
import { PdfDocumentViewer } from '../components/PdfDocumentViewer';

export function SecureInvoiceViewer() {
  const { invoiceId } = useParams<{ invoiceId: string }>();
  const [searchParams] = useSearchParams();
  const publicToken = searchParams.get('token')?.trim() || '';
  const { profile, authReady } = useAuth();
  const navigate = useNavigate();

  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [publicMeta, setPublicMeta] = useState<PublicInvoiceMetaResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    if (!invoiceId) {
      setError('Missing invoice identifier.');
      setLoading(false);
      return;
    }

    let active = true;

    // Mode 1: Expiring HMAC-signed WhatsApp secure retailer link (?token=...) — no Firebase login required
    if (publicToken) {
      setLoading(true);
      setError(null);
      fetchPublicInvoiceMeta(invoiceId, publicToken)
        .then((meta) => {
          if (!active) return;
          setPublicMeta(meta);
        })
        .catch((err) => {
          if (active) {
            setError(
              err instanceof Error
                ? err.message
                : 'This secure invoice link is invalid or has expired.'
            );
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });

      return () => {
        active = false;
      };
    }

    // Mode 2: Authenticated portal session (Distributor / Field Agent / Retailer / Admin)
    if (!authReady) return;
    if (!profile) {
      navigate(`/retailer/login?invoice=${encodeURIComponent(invoiceId)}`, { replace: true });
      return;
    }

    setLoading(true);
    setError(null);
    (async () => {
      try {
        const inv = await getInvoiceById(invoiceId);
        if (!inv) {
          if (active) setError('Invoice not found or access denied for your account.');
          return;
        }
        if (active) setInvoice(inv);
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to authorize invoice access.');
        }
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [authReady, profile, invoiceId, publicToken, navigate, retryTick]);

  const handleRetryMeta = useCallback(() => {
    setRetryTick((n) => n + 1);
  }, []);

  const displayInvoiceNumber = publicMeta?.invoice_number || invoice?.invoice_number || invoiceId || '';
  const displayDistributor = publicMeta?.distributor_name || invoice?.distributor_name || invoice?.distributor_id || '';
  const displayRetailer = publicMeta?.retailer_name || invoice?.retailer_name || 'Retailer';
  const displayDate = publicMeta?.invoice_date || invoice?.invoice_date || '';
  const displayDueDate = publicMeta?.due_date || invoice?.due_date || '';
  const displayAmount = publicMeta ? publicMeta.invoice_amount : invoice?.invoice_amount ?? null;
  const displayFileName =
    publicMeta?.file_name || invoice?.original_file_name || `${displayInvoiceNumber}.pdf`;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="bg-white border-b border-slate-200 px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Link
            to={profile ? getDashboardPathForRole(profile.role) : '/'}
            className="text-base font-bold text-navy-900 font-display whitespace-nowrap shrink-0"
          >
            RetailPulse AI
          </Link>
          <span className="hidden sm:inline text-xs text-slate-400">/</span>
          <span className="hidden sm:inline text-xs font-medium text-slate-600 truncate">
            Secure Original Invoice
          </span>
        </div>
        {profile ? (
          <Link
            to={getDashboardPathForRole(profile.role)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-navy-800 hover:underline whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Return to Portal
          </Link>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap shrink-0">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
            <span className="sm:hidden">Verified Link</span>
            <span className="hidden sm:inline">Expiring Verified Link</span>
          </span>
        )}
      </header>

      <main className="max-w-5xl w-full mx-auto p-4 sm:p-6 flex-1 space-y-6">
        {loading && (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-600">
            {publicToken
              ? 'Verifying expiring secure invoice link and loading original document...'
              : 'Verifying authorization and preparing original invoice document...'}
          </div>
        )}

        {!loading && error && (
          <div className="bg-white border border-red-200 rounded-xl p-6 space-y-3">
            <div className="flex items-center gap-2 text-red-700 font-semibold text-sm">
              <Lock className="w-4 h-4" />
              Access Denied or Link Expired
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">{error}</p>
            {publicToken && (
              <p className="text-xs text-slate-500">
                For security, WhatsApp invoice links expire automatically. Please contact your distributor or sign in to the Retailer Portal to view your invoice history.
              </p>
            )}
            <div className="pt-1 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleRetryMeta}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold border border-slate-300 text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
              <Link
                to="/retailer/login"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-navy-900 text-white hover:bg-navy-800"
              >
                Open Retailer Portal Sign In
              </Link>
            </div>
          </div>
        )}

        {!loading && !error && (publicMeta || invoice) && invoiceId && (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-5 sm:p-6 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h1 className="text-xl font-bold font-mono text-slate-950">{displayInvoiceNumber}</h1>
                <p className="text-xs text-slate-600 mt-1">
                  {displayDistributor} · {displayRetailer}
                  {displayDate ? ` · Dated ${displayDate}` : ''}
                </p>
                {displayDueDate && (
                  <p className="text-xs text-slate-500 mt-0.5 inline-flex items-center gap-1">
                    <Calendar className="w-3 h-3" />
                    Due Date: {displayDueDate}
                  </p>
                )}
              </div>
              {displayAmount !== null && (
                <div className="text-left sm:text-right">
                  <p className="text-xs text-slate-500">Invoice Amount</p>
                  <p className="text-lg font-bold font-mono tabular-nums text-slate-950">
                    {formatINR(displayAmount)}
                  </p>
                </div>
              )}
            </div>

            <div className="px-5 sm:px-6 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
              <div className="flex items-center gap-1.5 text-emerald-700 font-medium">
                <ShieldCheck className="w-3.5 h-3.5" />
                Exact Original Distributor PDF
              </div>
              {invoice && profile?.role === 'admin' && (
                <div className="flex items-center gap-2">
                  <span className="text-slate-500">Verification:</span>
                  <ProcessingStatusText status={invoice.processing_status} />
                </div>
              )}
              {invoice && (
                <div className="flex items-center gap-2">
                  <span className="text-slate-500">Payment:</span>
                  <PaymentStatusText status={invoice.payment_status} />
                </div>
              )}
              {invoice &&
                !invoice.reconciliation_required &&
                invoice.total_pending_amount !== null &&
                invoice.total_pending_amount !== undefined && (
                  <div className="flex items-center gap-2">
                    <span className="text-slate-500">Total Pending Balance:</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {formatINR(invoice.total_pending_amount)}
                    </span>
                  </div>
                )}
              {publicMeta?.expires_at && (
                <div className="text-slate-500">
                  Link valid until {new Date(publicMeta.expires_at).toLocaleDateString()}
                </div>
              )}
              {invoice && profile?.role === 'admin' && invoice.file_hash && (
                <div className="flex items-center gap-2 text-slate-500 font-mono">
                  <FileText className="w-3.5 h-3.5" />
                  SHA-256: {invoice.file_hash.slice(0, 20)}…
                </div>
              )}
            </div>

            <div className="p-3 sm:p-5">
              <PdfDocumentViewer
                invoiceId={invoiceId}
                invoiceNumber={displayInvoiceNumber}
                fallbackFileName={displayFileName}
                mode={publicToken ? 'public_url' : 'authenticated'}
                publicUrl={publicMeta?.view_url}
                showDownloadButton
              />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
