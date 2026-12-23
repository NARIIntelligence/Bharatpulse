import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CreditCard,
  Download,
  Eye,
  FileSpreadsheet,
  IndianRupee,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Split,
  X,
} from 'lucide-react';
import type { AllocationPolicy, InvoiceARStatus, PaymentMethod } from '../../types/domain';
import {
  allocatePaymentCreditOnBackend,
  downloadAuthorizedInvoicePdf,
  fetchRetailerAccountStatement,
  recordDistributorPaymentOnBackend,
  type RetailerAccountStatementResponse,
} from '../../services/apiClient';
import {
  OriginalInvoicePdfModal,
  type OriginalInvoiceViewerTarget,
} from '../OriginalInvoicePdfModal';
import {
  downloadPaymentReceiptHtml,
  exportRetailerStatementToExcel,
} from '../../services/firestoreService';
import {
  planPaymentAllocations,
  roundCurrency,
  type InvoiceStatementRow,
  type PaymentAllocationBreakdownItem,
} from '../../utils/accountsReceivable';

interface RetailerAccountStatementViewProps {
  retailerId: string;
  distributorId?: string;
  distributorName?: string;
  initialOpenRecordModal?: boolean;
  onBack: () => void;
  onDataChanged?: () => void;
}

const fmtCurrency = (amount: number): string =>
  `₹${Number(amount || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const PAYMENT_METHODS: PaymentMethod[] = [
  'UPI',
  'CASH',
  'BANK_TRANSFER',
  'NEFT',
  'RTGS',
  'IMPS',
  'CHEQUE',
  'OTHER',
];

function invoiceStatusColor(status: InvoiceARStatus): string {
  switch (status) {
    case 'PAID':
      return 'text-emerald-700 font-semibold';
    case 'PARTIALLY_PAID':
      return 'text-amber-700 font-semibold';
    case 'OVERDUE':
      return 'text-rose-700 font-semibold';
    default:
      return 'text-slate-700 font-semibold';
  }
}

function invoiceStatusLabel(status: InvoiceARStatus): string {
  switch (status) {
    case 'PAID':
      return 'Paid';
    case 'PARTIALLY_PAID':
      return 'Partially Paid';
    case 'OVERDUE':
      return 'Overdue';
    default:
      return 'Unpaid';
  }
}

export const RetailerAccountStatementView: React.FC<RetailerAccountStatementViewProps> = ({
  retailerId,
  distributorId,
  distributorName,
  initialOpenRecordModal = false,
  onBack,
  onDataChanged,
}) => {
  const [statement, setStatement] = useState<RetailerAccountStatementResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Invoice filters
  const [statusFilter, setStatusFilter] = useState<'ALL' | InvoiceARStatus>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [expandedInvoiceId, setExpandedInvoiceId] = useState<string | null>(null);
  const [viewingInvoice, setViewingInvoice] = useState<OriginalInvoiceViewerTarget | null>(null);
  const [downloadingInvoiceId, setDownloadingInvoiceId] = useState<string | null>(null);

  // Record Payment Modal state
  const [showRecordModal, setShowRecordModal] = useState(initialOpenRecordModal);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('UPI');
  const [payDate, setPayDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [payRef, setPayRef] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [payPolicy, setPayPolicy] = useState<AllocationPolicy>('OLDEST_FIRST');
  const [directInvoiceId, setDirectInvoiceId] = useState('');
  const [manualAmounts, setManualAmounts] = useState<Record<string, string>>({});
  const [submittingPay, setSubmittingPay] = useState(false);

  // Allocate Existing Unallocated Credit Modal
  const [allocatingPayment, setAllocatingPayment] = useState<PaymentAllocationBreakdownItem | null>(null);
  const [allocPolicy, setAllocPolicy] = useState<'OLDEST_FIRST' | 'MANUAL'>('OLDEST_FIRST');
  const [allocManual, setAllocManual] = useState<Record<string, string>>({});
  const [submittingAlloc, setSubmittingAlloc] = useState(false);

  const loadStatement = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchRetailerAccountStatement(retailerId, distributorId);
      setStatement(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load retailer statement.');
    } finally {
      setLoading(false);
    }
  }, [retailerId, distributorId]);

  useEffect(() => {
    void loadStatement();
  }, [loadStatement]);

  useEffect(() => {
    if (initialOpenRecordModal && statement && !payAmount) {
      const open = statement.summary.open_invoices || [];
      setPayPolicy(open.length > 0 ? 'OLDEST_FIRST' : 'UNALLOCATED');
      setDirectInvoiceId(open[0]?.invoice_id || '');
      if (statement.summary.total_outstanding > 0) {
        setPayAmount(String(statement.summary.total_outstanding));
      }
    }
  }, [initialOpenRecordModal, statement, payAmount]);

  const filteredInvoices = useMemo<InvoiceStatementRow[]>(() => {
    if (!statement) return [];
    const q = invoiceSearch.trim().toLowerCase();
    return statement.invoices.filter((inv) => {
      if (statusFilter !== 'ALL' && inv.ar_status !== statusFilter) return false;
      if (dateFrom && inv.invoice_date && inv.invoice_date < dateFrom) return false;
      if (dateTo && inv.invoice_date && inv.invoice_date > dateTo) return false;
      if (q && !inv.invoice_number.toLowerCase().includes(q) && !inv.invoice_id.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [statement, statusFilter, dateFrom, dateTo, invoiceSearch]);

  const openInvoices = statement?.summary.open_invoices || [];

  const openRecordPaymentForBill = (inv?: InvoiceStatementRow) => {
    setError(null);
    setNotice(null);
    setPayDate(new Date().toISOString().slice(0, 10));
    setPayRef('');
    setPayNotes('');
    setManualAmounts({});
    if (inv && inv.remaining_balance > 0) {
      setPayPolicy('DIRECT_INVOICE');
      setDirectInvoiceId(inv.invoice_id);
      setPayAmount(String(inv.remaining_balance));
    } else {
      setPayPolicy(openInvoices.length > 0 ? 'OLDEST_FIRST' : 'UNALLOCATED');
      setDirectInvoiceId(openInvoices[0]?.invoice_id || '');
      setPayAmount(statement && statement.summary.total_outstanding > 0 ? String(statement.summary.total_outstanding) : '');
    }
    setShowRecordModal(true);
  };

  // Live preview of FIFO or Direct or Manual plan in the Record Payment modal
  const livePlan = useMemo(() => {
    const amt = roundCurrency(payAmount);
    if (amt <= 0) return null;
    const manualList = Object.entries(manualAmounts)
      .map(([invoice_id, val]) => ({ invoice_id, amount: roundCurrency(val) }))
      .filter((x) => x.amount > 0);
    return planPaymentAllocations({
      amount: amt,
      policy: payPolicy,
      openInvoices,
      targetInvoiceId: directInvoiceId || undefined,
      manualAllocations: manualList,
    });
  }, [payAmount, payPolicy, openInvoices, directInvoiceId, manualAmounts]);

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = roundCurrency(payAmount);
    if (amt <= 0) {
      setError('Enter a valid payment amount greater than ₹0.');
      return;
    }
    const manualList = Object.entries(manualAmounts)
      .map(([invoice_id, val]) => ({ invoice_id, amount: roundCurrency(val) }))
      .filter((x) => x.amount > 0);

    setSubmittingPay(true);
    setError(null);
    try {
      const res = await recordDistributorPaymentOnBackend({
        retailer_id: retailerId,
        distributor_id: distributorId,
        amount: amt,
        method: payMethod,
        payment_date: payDate,
        reference_number: payRef.trim() || undefined,
        notes: payNotes.trim() || undefined,
        allocation_policy: payPolicy,
        invoice_id: payPolicy === 'DIRECT_INVOICE' ? directInvoiceId : undefined,
        allocations: payPolicy === 'MANUAL' ? manualList : undefined,
      });
      setShowRecordModal(false);
      setNotice(
        `Payment recorded (${res.receipt_number}). Allocated: ${fmtCurrency(res.allocated_amount)}${
          res.unallocated_amount > 0 ? ` · Unallocated Advance: ${fmtCurrency(res.unallocated_amount)}` : ''
        }.`,
      );
      await loadStatement();
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record payment.');
    } finally {
      setSubmittingPay(false);
    }
  };

  const handleAllocateCredit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!allocatingPayment) return;
    const manualList = Object.entries(allocManual)
      .map(([invoice_id, val]) => ({ invoice_id, amount: roundCurrency(val) }))
      .filter((x) => x.amount > 0);

    setSubmittingAlloc(true);
    setError(null);
    try {
      const res = await allocatePaymentCreditOnBackend({
        paymentId: allocatingPayment.payment_id,
        allocation_policy: allocPolicy,
        allocations: allocPolicy === 'MANUAL' ? manualList : undefined,
      });
      setAllocatingPayment(null);
      setAllocManual({});
      setNotice(
        `Credit allocated cleanly. Total allocated on payment: ${fmtCurrency(res.allocated_amount)}.`,
      );
      await loadStatement();
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to allocate payment credit.');
    } finally {
      setSubmittingAlloc(false);
    }
  };

  if (loading && !statement) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 flex flex-col items-center justify-center text-slate-500">
        <Loader2 className="w-6 h-6 animate-spin text-indigo-600 mb-3" />
        <p className="text-sm font-medium">Loading complete retailer account statement…</p>
      </div>
    );
  }

  if (!statement) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-indigo-600 hover:text-indigo-800 mb-4"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Retailer Outstanding
        </button>
        <p className="text-sm text-rose-700">{error || 'Unable to load statement.'}</p>
      </div>
    );
  }

  const s = statement.summary;

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Retailer Outstanding
        </button>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadStatement()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => exportRetailerStatementToExcel(statement)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
            Export Statement
          </button>
          <button
            type="button"
            onClick={() => openRecordPaymentForBill()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Record Payment
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-rose-50 border border-rose-200 rounded-lg px-4 py-3 text-sm text-rose-800 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-600 hover:text-rose-800">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {notice && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 text-sm text-emerald-800 flex items-center justify-between">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            {notice}
          </span>
          <button type="button" onClick={() => setNotice(null)} className="text-emerald-600 hover:text-emerald-800">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Retailer Account Summary Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4 pb-5 border-b border-slate-100">
          <div>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <h2 className="text-xl font-semibold text-slate-900 tracking-tight">{s.shop_name}</h2>
              <span className="text-xs font-mono text-slate-500">
                {s.retailer_code || s.retailer_id}
              </span>
              <span className="text-slate-300">·</span>
              <span
                className={`text-xs font-semibold ${
                  s.payment_status === 'Overdue'
                    ? 'text-rose-700'
                    : s.payment_status === 'Fully Paid' || s.payment_status === 'No Outstanding'
                      ? 'text-emerald-700'
                      : 'text-amber-700'
                }`}
              >
                {s.payment_status}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
              {s.gstin && (
                <span>
                  GSTIN: <span className="font-mono text-slate-800">{s.gstin}</span>
                </span>
              )}
              {s.mobile && (
                <>
                  {s.gstin && <span className="text-slate-300">·</span>}
                  <span>Mobile: {s.mobile}</span>
                </>
              )}
              {(s.district || s.city || s.state) && (
                <>
                  <span className="text-slate-300">·</span>
                  <span>{[s.city, s.district, s.state, s.pincode].filter(Boolean).join(', ')}</span>
                </>
              )}
              <span className="text-slate-300">·</span>
              <span>
                Field Agent:{' '}
                <strong className="font-medium text-slate-800">
                  {s.assigned_agent_name || 'Unassigned'}
                </strong>
              </span>
            </div>
            {s.address && <p className="mt-1 text-xs text-slate-500">{s.address}</p>}
          </div>
          <div className="text-xs text-slate-500 tabular-nums lg:text-right shrink-0">
            <div>Statement as of {statement.as_of_date}</div>
            <div className="mt-0.5">
              {s.total_invoices} bills · Last invoice {s.last_invoice_date || '—'} · Last payment{' '}
              {s.last_payment_date || '—'}
            </div>
          </div>
        </div>

        {/* Account Totals Row */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 pt-5">
          <div>
            <p className="text-xs text-slate-500 font-medium">Total Billed</p>
            <p className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">{fmtCurrency(s.total_billed)}</p>
            {s.total_adjustments > 0 && (
              <p className="text-[11px] text-slate-500 tabular-nums">
                Credit notes: −{fmtCurrency(s.total_adjustments)}
              </p>
            )}
          </div>
          <div>
            <p className="text-xs text-slate-500 font-medium">Total Paid (Verified)</p>
            <p className="mt-1 text-lg font-semibold text-emerald-700 tabular-nums">{fmtCurrency(s.total_paid)}</p>
            <p className="text-[11px] text-slate-500 tabular-nums">
              Bill-allocated: {fmtCurrency(s.total_allocated_paid)}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500 font-medium">Total Outstanding</p>
            <p className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">
              {fmtCurrency(s.total_outstanding)}
            </p>
            <p className="text-[11px] text-slate-500 tabular-nums">
              {openInvoices.length} open bill{openInvoices.length === 1 ? '' : 's'}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500 font-medium">Overdue Amount</p>
            <p
              className={`mt-1 text-lg font-semibold tabular-nums ${
                s.overdue_amount > 0 ? 'text-rose-700' : 'text-slate-900'
              }`}
            >
              {fmtCurrency(s.overdue_amount)}
            </p>
            <p className="text-[11px] text-slate-500 tabular-nums">
              {s.overdue_invoices_count} overdue bill{s.overdue_invoices_count === 1 ? '' : 's'}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500 font-medium">Unallocated / Advance</p>
            <p className="mt-1 text-lg font-semibold text-indigo-700 tabular-nums">
              {fmtCurrency(s.unallocated_credit)}
            </p>
            {s.pending_collections_count > 0 && (
              <p className="text-[11px] text-amber-700 tabular-nums">
                Pending review: {fmtCurrency(s.pending_collections_amount)}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Invoice-Wise Statement Section */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Invoice-Wise Statement</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Click any invoice row to inspect its bill-wise payment history.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(['ALL', 'OVERDUE', 'UNPAID', 'PARTIALLY_PAID', 'PAID'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md border whitespace-nowrap transition-colors ${
                  statusFilter === st
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {st === 'ALL' ? `All (${statement.invoices.length})` : invoiceStatusLabel(st)}
              </button>
            ))}
          </div>
        </div>

        {/* Date range + search filter strip */}
        <div className="px-4 sm:px-5 py-3 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={invoiceSearch}
              onChange={(e) => setInvoiceSearch(e.target.value)}
              placeholder="Search invoice number..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
            />
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <span>From</span>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="px-2.5 py-1 bg-white border border-slate-200 rounded-lg text-xs"
            />
            <span>To</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="px-2.5 py-1 bg-white border border-slate-200 rounded-lg text-xs"
            />
            {(dateFrom || dateTo || invoiceSearch || statusFilter !== 'ALL') && (
              <button
                type="button"
                onClick={() => {
                  setDateFrom('');
                  setDateTo('');
                  setInvoiceSearch('');
                  setStatusFilter('ALL');
                }}
                className="text-xs font-medium text-indigo-600 hover:text-indigo-800 whitespace-nowrap"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 px-4">Invoice Number</th>
                <th className="py-3 px-3">Invoice Date</th>
                <th className="py-3 px-3">Due Date</th>
                <th className="py-3 px-3 text-right">Bill Amount</th>
                <th className="py-3 px-3 text-right">Adjustments</th>
                <th className="py-3 px-3 text-right">Paid</th>
                <th className="py-3 px-3 text-right">Balance</th>
                <th className="py-3 px-3">Status</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredInvoices.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-sm text-slate-500">
                    No invoices match the selected filters.
                  </td>
                </tr>
              ) : (
                filteredInvoices.map((inv) => {
                  const isExpanded = expandedInvoiceId === inv.invoice_id;
                  return (
                    <React.Fragment key={inv.invoice_id}>
                      <tr
                        onClick={() =>
                          setExpandedInvoiceId(isExpanded ? null : inv.invoice_id)
                        }
                        className="hover:bg-slate-50/90 cursor-pointer transition-colors"
                      >
                        <td className="py-3 px-4 font-medium text-slate-900 whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4 text-slate-400" />
                            ) : (
                              <ChevronRight className="w-4 h-4 text-slate-400" />
                            )}
                            <span>{inv.invoice_number}</span>
                            {inv.payment_history.length > 0 && (
                              <span className="text-[11px] text-slate-400 font-normal">
                                ({inv.payment_history.length} pay)
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {inv.invoice_date || '—'}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {inv.due_date || '—'}
                          {inv.days_overdue > 0 && (
                            <span className="ml-1.5 text-[11px] text-rose-600 font-medium">
                              +{inv.days_overdue}d
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right tabular-nums text-slate-900">
                          {fmtCurrency(inv.original_amount)}
                        </td>
                        <td className="py-3 px-3 text-right tabular-nums text-slate-600">
                          {inv.credit_adjustments_amount > 0
                            ? `−${fmtCurrency(inv.credit_adjustments_amount)}`
                            : '—'}
                        </td>
                        <td className="py-3 px-3 text-right tabular-nums text-emerald-700 font-medium">
                          {fmtCurrency(inv.paid_amount)}
                        </td>
                        <td className="py-3 px-3 text-right tabular-nums font-semibold text-slate-900">
                          {fmtCurrency(inv.remaining_balance)}
                        </td>
                        <td className="py-3 px-3 text-xs whitespace-nowrap">
                          <span className={invoiceStatusColor(inv.ar_status)}>
                            {invoiceStatusLabel(inv.ar_status)}
                          </span>
                        </td>
                        <td
                          className="py-3 px-4 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                setViewingInvoice({
                                  invoiceId: inv.invoice_id,
                                  invoiceNumber: inv.invoice_number,
                                  fileName: inv.original_file_name || undefined,
                                  retailerName: statement?.summary?.shop_name || undefined,
                                  invoiceDate: inv.invoice_date || undefined,
                                  dueDate: inv.due_date || undefined,
                                  invoiceAmount: inv.original_amount,
                                  paidAmount: inv.paid_amount,
                                  remainingDue: inv.remaining_balance,
                                })
                              }
                              title="View original invoice PDF"
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-navy-900"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              PDF
                            </button>
                            <button
                              type="button"
                              disabled={downloadingInvoiceId === inv.invoice_id}
                              onClick={async () => {
                                setDownloadingInvoiceId(inv.invoice_id);
                                try {
                                  await downloadAuthorizedInvoicePdf(
                                    inv.invoice_id,
                                    inv.original_file_name || `${inv.invoice_number}.pdf`
                                  );
                                } catch (err) {
                                  setError(
                                    err instanceof Error
                                      ? err.message
                                      : 'Unable to download original invoice PDF.'
                                  );
                                } finally {
                                  setDownloadingInvoiceId(null);
                                }
                              }}
                              title="Download original invoice PDF"
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-navy-900 disabled:opacity-50"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </button>
                            {inv.remaining_balance > 0.01 ? (
                              <button
                                type="button"
                                onClick={() => openRecordPaymentForBill(inv)}
                                className="text-xs font-medium text-indigo-600 hover:text-indigo-800 whitespace-nowrap"
                              >
                                Pay Bill
                              </button>
                            ) : (
                              <span className="text-xs text-slate-400">Settled</span>
                            )}
                          </div>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-slate-50/80">
                          <td colSpan={9} className="px-6 py-4">
                            <div className="text-xs font-semibold text-slate-700 mb-2">
                              Payment History for Invoice {inv.invoice_number}
                            </div>
                            {inv.payment_history.length === 0 ? (
                              <p className="text-xs text-slate-500">
                                No verified payments have been allocated to this invoice yet.
                              </p>
                            ) : (
                              <div className="overflow-x-auto bg-white border border-slate-200 rounded-lg">
                                <table className="w-full text-left text-xs border-collapse">
                                  <thead>
                                    <tr className="border-b border-slate-100 text-slate-500 bg-slate-50">
                                      <th className="py-2 px-3 font-medium">Date</th>
                                      <th className="py-2 px-3 font-medium">Receipt / Ref</th>
                                      <th className="py-2 px-3 font-medium">Mode</th>
                                      <th className="py-2 px-3 font-medium">Collector</th>
                                      <th className="py-2 px-3 font-medium text-right">Applied to Bill</th>
                                      <th className="py-2 px-3 font-medium text-right">Total Payment</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {inv.payment_history.map((h) => (
                                      <tr key={h.allocation_id}>
                                        <td className="py-2 px-3 tabular-nums text-slate-700">
                                          {h.payment_date || '—'}
                                        </td>
                                        <td className="py-2 px-3 font-mono text-slate-800">
                                          {h.receipt_number || h.reference_number}
                                        </td>
                                        <td className="py-2 px-3 text-slate-700">{h.payment_mode}</td>
                                        <td className="py-2 px-3 text-slate-600">
                                          {h.agent_name ? `Agent: ${h.agent_name}` : 'Direct'}
                                        </td>
                                        <td className="py-2 px-3 text-right tabular-nums font-semibold text-emerald-700">
                                          {fmtCurrency(h.allocated_amount)}
                                        </td>
                                        <td className="py-2 px-3 text-right tabular-nums text-slate-600">
                                          {fmtCurrency(h.payment_amount)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Verified Payment History & Allocations */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Verified Payment History ({statement.payments.length})
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Download receipts or allocate any unallocated/advance payment balance to open bills.
            </p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-3">Receipt / Reference</th>
                <th className="py-3 px-3">Mode & Source</th>
                <th className="py-3 px-3 text-right">Amount</th>
                <th className="py-3 px-3">Bill Allocations</th>
                <th className="py-3 px-3 text-right">Unallocated</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {statement.payments.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-sm text-slate-500">
                    No verified payments recorded for this retailer yet.
                  </td>
                </tr>
              ) : (
                statement.payments.map((p) => (
                  <tr key={p.payment_id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 text-xs tabular-nums text-slate-700 whitespace-nowrap">
                      {p.payment_date || '—'}
                    </td>
                    <td className="py-3 px-3">
                      <div className="text-xs font-semibold text-slate-900 font-mono">
                        {p.receipt_number || p.payment_id}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono">Ref: {p.reference_number}</div>
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-700 whitespace-nowrap">
                      <div className="font-medium">{p.method}</div>
                      <div className="text-[11px] text-slate-500">
                        {p.agent_name ? `Field Agent: ${p.agent_name}` : 'Distributor Direct'}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right tabular-nums font-semibold text-emerald-700 whitespace-nowrap">
                      {fmtCurrency(p.amount)}
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600 max-w-xs">
                      {p.allocations.length > 0 ? (
                        <div className="space-y-0.5">
                          {p.allocations.map((a) => (
                            <div key={a.allocation_id} className="tabular-nums">
                              <span className="font-medium text-slate-800">{a.invoice_number || a.invoice_id}</span>:{' '}
                              {fmtCurrency(a.allocated_amount)}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <span className="text-slate-400">On-account / Unallocated</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right tabular-nums text-xs whitespace-nowrap">
                      {p.unallocated_amount > 0.01 ? (
                        <span className="font-semibold text-indigo-700">
                          {fmtCurrency(p.unallocated_amount)}
                        </span>
                      ) : (
                        <span className="text-slate-400">₹0.00</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-3">
                        {p.unallocated_amount > 0.01 && openInvoices.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setAllocatingPayment(p);
                              setAllocPolicy('OLDEST_FIRST');
                              setAllocManual({});
                            }}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800"
                          >
                            <Split className="w-3.5 h-3.5" />
                            Allocate
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            downloadPaymentReceiptHtml({
                              payment: p,
                              retailerName: s.shop_name,
                              retailerCode: s.retailer_code,
                              distributorName,
                            })
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Receipt
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pending Field Collections (Informational Only) */}
      {statement.pending_collections.length > 0 && (
        <div className="bg-amber-50/50 border border-amber-200 rounded-xl p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h3 className="text-sm font-semibold text-amber-950">
                Pending Field Agent Collections ({statement.pending_collections.length})
              </h3>
              <p className="text-xs text-amber-800 mt-0.5">
                Pending collections do not reduce the official outstanding balance until verified in Field Collections.
              </p>
            </div>
            <div className="text-sm font-semibold text-amber-900 tabular-nums">
              Pending Total: {fmtCurrency(s.pending_collections_amount)}
            </div>
          </div>
          <div className="space-y-2">
            {statement.pending_collections.map((c) => (
              <div
                key={c.collection_id}
                className="bg-white border border-amber-200/80 rounded-lg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div>
                  <span className="font-semibold text-slate-900">{c.agent_name || c.agent_id}</span>
                  <span className="text-slate-300 mx-1.5">·</span>
                  <span className="text-slate-600 tabular-nums">{c.collection_date}</span>
                  <span className="text-slate-300 mx-1.5">·</span>
                  <span className="text-slate-700">{c.payment_mode}</span>
                  {c.proposed_allocations && c.proposed_allocations.length > 0 && (
                    <span className="text-slate-500 ml-2">
                      Proposed:{' '}
                      {c.proposed_allocations
                        .map((pa) => `${pa.invoice_number || pa.invoice_id} (${fmtCurrency(pa.amount)})`)
                        .join(', ')}
                    </span>
                  )}
                </div>
                <span className="font-semibold text-amber-900 tabular-nums">{fmtCurrency(c.amount)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Record Payment Modal */}
      {showRecordModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-xl my-8 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CreditCard className="w-4 h-4 text-indigo-600" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Record Verified Payment — {s.shop_name}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowRecordModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleRecordPayment} className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Amount Received (₹) *</label>
                  <div className="relative">
                    <IndianRupee className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={payAmount}
                      onChange={(e) => setPayAmount(e.target.value)}
                      className="w-full pl-8 pr-3 py-2 text-sm tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Payment Date *</label>
                  <input
                    type="date"
                    required
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Payment Mode *</label>
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  >
                    {PAYMENT_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {m.replace('_', ' ')}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Reference / UTR / Cheque #</label>
                  <input
                    type="text"
                    value={payRef}
                    onChange={(e) => setPayRef(e.target.value)}
                    placeholder="Auto-generated if blank"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                </div>
              </div>

              {/* Allocation Policy Selector */}
              <div className="pt-2 border-t border-slate-100">
                <label className="block text-xs font-semibold text-slate-800 mb-2">
                  Bill-Wise Allocation Strategy
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { id: 'OLDEST_FIRST', label: 'Oldest Bills First (FIFO)' },
                      { id: 'DIRECT_INVOICE', label: 'Single Specific Invoice' },
                      { id: 'MANUAL', label: 'Manual Multi-Invoice Split' },
                      { id: 'UNALLOCATED', label: 'Unallocated / Advance' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setPayPolicy(opt.id)}
                      className={`px-3 py-2 text-xs font-medium rounded-lg border text-left transition-colors ${
                        payPolicy === opt.id
                          ? 'bg-indigo-50 border-indigo-600 text-indigo-800'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {payPolicy === 'DIRECT_INVOICE' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Select Open Invoice</label>
                  {openInvoices.length === 0 ? (
                    <p className="text-xs text-slate-500">No open unpaid invoices found. Use Unallocated / Advance.</p>
                  ) : (
                    <select
                      value={directInvoiceId}
                      onChange={(e) => setDirectInvoiceId(e.target.value)}
                      className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                    >
                      <option value="">-- Choose Invoice --</option>
                      {openInvoices.map((inv) => (
                        <option key={inv.invoice_id} value={inv.invoice_id}>
                          {inv.invoice_number} · Date {inv.invoice_date || '—'} · Due {fmtCurrency(inv.remaining_balance)}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              {payPolicy === 'MANUAL' && (
                <div className="space-y-2">
                  <div className="text-xs font-medium text-slate-700">
                    Assign amounts to open invoices (max total {fmtCurrency(roundCurrency(payAmount))})
                  </div>
                  {openInvoices.length === 0 ? (
                    <p className="text-xs text-slate-500">No open invoices available.</p>
                  ) : (
                    <div className="max-h-48 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                      {openInvoices.map((inv) => (
                        <div key={inv.invoice_id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                          <div>
                            <div className="font-medium text-slate-900">{inv.invoice_number}</div>
                            <div className="text-[11px] text-slate-500 tabular-nums">
                              {inv.invoice_date || '—'} · Remaining {fmtCurrency(inv.remaining_balance)}
                            </div>
                          </div>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            max={inv.remaining_balance}
                            placeholder="0.00"
                            value={manualAmounts[inv.invoice_id] || ''}
                            onChange={(e) =>
                              setManualAmounts((prev) => ({ ...prev, [inv.invoice_id]: e.target.value }))
                            }
                            className="w-28 px-2 py-1 text-right tabular-nums border border-slate-300 rounded-md"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Live Allocation Preview */}
              {livePlan && (
                <div
                  className={`rounded-lg px-3.5 py-2.5 text-xs border ${
                    livePlan.ok
                      ? 'bg-slate-50 border-slate-200 text-slate-700'
                      : 'bg-rose-50 border-rose-200 text-rose-800'
                  }`}
                >
                  {!livePlan.ok ? (
                    <span>{livePlan.error}</span>
                  ) : (
                    <div className="space-y-1">
                      <div className="font-semibold text-slate-900">Allocation Preview</div>
                      {livePlan.allocations.map((line) => (
                        <div key={line.invoice_id} className="flex justify-between tabular-nums">
                          <span>{line.invoice_number}</span>
                          <span>
                            {fmtCurrency(line.allocated_amount)} (new bal {fmtCurrency(line.new_remaining)})
                          </span>
                        </div>
                      ))}
                      {livePlan.unallocated_amount > 0.01 && (
                        <div className="flex justify-between tabular-nums text-indigo-700 font-medium pt-1 border-t border-slate-200">
                          <span>Unallocated / Advance Balance</span>
                          <span>{fmtCurrency(livePlan.unallocated_amount)}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes (optional)</label>
                <input
                  type="text"
                  value={payNotes}
                  onChange={(e) => setPayNotes(e.target.value)}
                  maxLength={350}
                  placeholder="Optional remark for ledger audit trail"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowRecordModal(false)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingPay || Boolean(livePlan && !livePlan.ok)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50"
                >
                  {submittingPay && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Save Verified Payment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Allocate Unallocated Credit Modal */}
      {allocatingPayment && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Allocate Available Credit ({fmtCurrency(allocatingPayment.unallocated_amount)})
              </h3>
              <button
                type="button"
                onClick={() => setAllocatingPayment(null)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleAllocateCredit} className="p-5 space-y-4">
              <div className="text-xs text-slate-600">
                Payment <strong className="font-mono text-slate-900">{allocatingPayment.receipt_number || allocatingPayment.payment_id}</strong>{' '}
                has <strong className="text-indigo-700 tabular-nums">{fmtCurrency(allocatingPayment.unallocated_amount)}</strong> unallocated.
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setAllocPolicy('OLDEST_FIRST')}
                  className={`px-3 py-2 text-xs font-medium rounded-lg border ${
                    allocPolicy === 'OLDEST_FIRST'
                      ? 'bg-indigo-50 border-indigo-600 text-indigo-800'
                      : 'bg-white border-slate-200 text-slate-700'
                  }`}
                >
                  Auto-Apply Oldest First (FIFO)
                </button>
                <button
                  type="button"
                  onClick={() => setAllocPolicy('MANUAL')}
                  className={`px-3 py-2 text-xs font-medium rounded-lg border ${
                    allocPolicy === 'MANUAL'
                      ? 'bg-indigo-50 border-indigo-600 text-indigo-800'
                      : 'bg-white border-slate-200 text-slate-700'
                  }`}
                >
                  Choose Specific Bills
                </button>
              </div>
              {allocPolicy === 'MANUAL' && (
                <div className="max-h-52 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                  {openInvoices.map((inv) => (
                    <div key={inv.invoice_id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                      <div>
                        <div className="font-medium text-slate-900">{inv.invoice_number}</div>
                        <div className="text-[11px] text-slate-500 tabular-nums">
                          Due {fmtCurrency(inv.remaining_balance)}
                        </div>
                      </div>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        max={Math.min(inv.remaining_balance, allocatingPayment.unallocated_amount)}
                        placeholder="0.00"
                        value={allocManual[inv.invoice_id] || ''}
                        onChange={(e) =>
                          setAllocManual((prev) => ({ ...prev, [inv.invoice_id]: e.target.value }))
                        }
                        className="w-28 px-2 py-1 text-right tabular-nums border border-slate-300 rounded-md"
                      />
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setAllocatingPayment(null)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingAlloc}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50"
                >
                  {submittingAlloc && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Confirm Allocation
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <OriginalInvoicePdfModal
        target={viewingInvoice}
        onClose={() => setViewingInvoice(null)}
      />
    </div>
  );
};
