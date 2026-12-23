import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CreditCard,
  Download,
  Eye,
  FileText,
  LogOut,
  RefreshCw,
  Search,
  Store,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  getPlatformSettings,
  listCreditAdjustments,
  listPayments,
  listRetailerInvoices,
  listRetailers,
} from '../services/firestoreService';
import { downloadAuthorizedInvoicePdf } from '../services/apiClient';
import type {
  CreditAdjustment,
  Invoice,
  PaymentRecord,
  Retailer,
  SystemSetting,
} from '../types/domain';
import {
  computeRetailerLedgerSummary,
  filterRetailerInvoices,
  formatINR,
  formatTimestamp,
  isDuplicateInvoice,
} from '../utils/invoiceLogic';
import { PaymentStatusText } from '../components/StatusText';
import { InvoiceDetailModal } from '../components/InvoiceDetailModal';

type RetailerTab = 'invoices' | 'payments';

export function RetailerPortal() {
  const { profile, logout } = useAuth();
  const [activeTab, setActiveTab] = useState<RetailerTab>('invoices');

  const [retailer, setRetailer] = useState<Retailer | null>(null);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [adjustments, setAdjustments] = useState<CreditAdjustment[]>([]);
  const [settings, setSettings] = useState<SystemSetting | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchTerm, setSearchTerm] = useState('');
  const [paymentFilter, setPaymentFilter] = useState<string>('ALL');
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);

  const loadData = useCallback(async () => {
    if (!profile?.entity_id) return;
    setLoading(true);
    setError(null);
    try {
      const [rets, invs, pays, adjs, cfg] = await Promise.all([
        listRetailers({ retailerId: profile.entity_id }),
        listRetailerInvoices(profile.entity_id),
        listPayments({ role: 'retailer', entityId: profile.entity_id }),
        listCreditAdjustments({ role: 'retailer', entityId: profile.entity_id }),
        getPlatformSettings(),
      ]);
      setRetailer(rets[0] || null);
      // Retailers see non-duplicate, non-failed verified/active bills assigned to them
      setInvoices(
        filterRetailerInvoices(invs, profile.entity_id).filter(
          (i) =>
            !isDuplicateInvoice(i) &&
            i.processing_status !== 'FAILED' &&
            i.processing_status !== 'EXTRACTION_FAILED'
        )
      );
      setPayments(pays);
      setAdjustments(adjs);
      setSettings(cfg);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load retailer invoices.');
    } finally {
      setLoading(false);
    }
  }, [profile?.entity_id]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Exact ledger formula (Previous Outstanding + Current Invoices - Verified Payments - Approved Credits)
  const ledgerSummary = useMemo(() => {
    if (!retailer) return null;
    return computeRetailerLedgerSummary({
      retailer,
      invoices,
      payments,
      adjustments,
    });
  }, [retailer, invoices, payments, adjustments]);

  // Per-invoice verified payment map
  const verifiedPaidByInvoice = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of payments) {
      if (p.status === 'VERIFIED') {
        map.set(p.invoice_id, (map.get(p.invoice_id) || 0) + (Number(p.amount) || 0));
      }
    }
    return map;
  }, [payments]);

  const kpis = useMemo(() => {
    const totalBills = invoices.length;
    const pendingBills = invoices.filter((i) => i.payment_status !== 'PAID').length;
    return {
      totalBills,
      totalVerifiedPayments: ledgerSummary?.totalVerifiedPayments ?? 0,
      totalApprovedAdjustments: ledgerSummary?.totalApprovedAdjustments ?? 0,
      totalOutstanding: ledgerSummary?.totalOutstanding ?? null,
      reconciliationRequired: ledgerSummary?.reconciliationRequired ?? true,
      pendingBills,
    };
  }, [invoices, ledgerSummary]);

  const filteredInvoices = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return invoices.filter((inv) => {
      if (paymentFilter !== 'ALL' && inv.payment_status !== paymentFilter) return false;
      if (!q) return true;
      return (
        inv.invoice_number.toLowerCase().includes(q) ||
        (inv.distributor_name || '').toLowerCase().includes(q) ||
        inv.invoice_date.toLowerCase().includes(q)
      );
    });
  }, [invoices, searchTerm, paymentFilter]);

  const handleQuickDownload = async (inv: Invoice) => {
    try {
      await downloadAuthorizedInvoicePdf(
        inv.invoice_id,
        inv.original_file_name || `${inv.invoice_number}.pdf`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download the original invoice PDF.');
    }
  };

  if (!profile) return null;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Independent Retailer Portal Header */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-navy-900 text-white flex items-center justify-center shrink-0">
              <Store className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <span className="text-sm font-bold font-display text-slate-950 block truncate">
                {retailer?.shop_name || profile.display_name}
              </span>
              <span className="text-xs text-slate-500 font-mono block truncate">
                RetailPulse AI · Retailer Portal {retailer?.gstin ? `· ${retailer.gstin}` : ''}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={loadData}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
            <button
              type="button"
              onClick={logout}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl w-full mx-auto p-4 sm:p-6 space-y-6 flex-1">
        {error && (
          <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
            {error}
          </div>
        )}

        {/* Retailer Financial Summary */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">Total Outstanding Balance</p>
            {kpis.reconciliationRequired || kpis.totalOutstanding === null ? (
              <p className="mt-1 text-base font-bold text-amber-700">
                Pending Reconciliation
              </p>
            ) : (
              <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-red-700">
                {formatINR(kpis.totalOutstanding)}
              </p>
            )}
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">New Bills Received</p>
            <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-950">
              {kpis.totalBills}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">Verified Payments & Credits</p>
            <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700">
              {formatINR(kpis.totalVerifiedPayments + kpis.totalApprovedAdjustments)}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">Pending Payment Bills</p>
            <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-amber-700">
              {kpis.pendingBills}
            </p>
          </div>
        </div>

        {kpis.reconciliationRequired && invoices.length > 0 && (
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              Your previous opening balance is pending reconciliation. Individual bill amounts are shown below while your cumulative ledger balance is confirmed.
            </span>
          </div>
        )}

        {/* Navigation Tabs */}
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setActiveTab('invoices')}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'invoices' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            Invoice History ({invoices.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('payments')}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'payments' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <CreditCard className="w-3.5 h-3.5" />
            Payment History & Instructions ({payments.length})
          </button>
        </div>

        {activeTab === 'invoices' && (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search invoice #, distributor, or date..."
                  className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-navy-700"
                />
              </div>
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
                {['ALL', 'UNPAID', 'PENDING_VERIFICATION', 'PAID'].map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setPaymentFilter(st)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                      paymentFilter === st
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {st === 'ALL' ? 'All Bills' : st.replace('_', ' ')}
                  </button>
                ))}
              </div>
            </div>

            {loading ? (
              <div className="p-8 text-xs text-slate-500">Loading your invoices...</div>
            ) : filteredInvoices.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <FileText className="w-8 h-8 text-slate-400 mx-auto" />
                <p className="text-sm font-semibold text-slate-900">No invoices assigned yet</p>
                <p className="text-xs text-slate-500">
                  When a distributor uploads a bill for your shop, it will appear here automatically along with a WhatsApp notification.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="py-3 px-4 font-semibold">Invoice #</th>
                      <th className="py-3 px-4 font-semibold">Date / Due</th>
                      <th className="py-3 px-4 font-semibold">Distributor</th>
                      <th className="py-3 px-4 font-semibold text-right">Invoice Amount</th>
                      <th className="py-3 px-4 font-semibold text-right">Payments Made</th>
                      <th className="py-3 px-4 font-semibold text-right">Pending</th>
                      <th className="py-3 px-4 font-semibold">Status</th>
                      <th className="py-3 px-4 font-semibold text-right">Original Bill</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredInvoices.map((inv) => {
                      const paidForInv = verifiedPaidByInvoice.get(inv.invoice_id) || 0;
                      const pendingForInv =
                        inv.payment_status === 'PAID'
                          ? 0
                          : inv.invoice_amount === null || inv.invoice_amount === undefined
                          ? null
                          : Math.max(0, Number(inv.invoice_amount) - paidForInv);
                      return (
                        <tr key={inv.invoice_id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4 font-mono font-semibold text-slate-900">
                            {inv.invoice_number}
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap">
                            <div>{inv.invoice_date}</div>
                            {(inv.due_date || inv.extracted_data?.due_date) && (
                              <div className="text-[11px] text-slate-400">
                                Due {inv.due_date || inv.extracted_data?.due_date}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-slate-900 font-medium">
                            {inv.distributor_name || inv.distributor_id}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                            {formatINR(inv.invoice_amount)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                            {formatINR(paidForInv)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                            {formatINR(pendingForInv)}
                          </td>
                          <td className="py-3 px-4">
                            <PaymentStatusText status={inv.payment_status} />
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setSelectedInvoice(inv)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-navy-900 bg-navy-50 rounded-md hover:bg-navy-100 whitespace-nowrap"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                Open / Pay
                              </button>
                              <button
                                type="button"
                                onClick={() => handleQuickDownload(inv)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
                              >
                                <Download className="w-3.5 h-3.5" />
                                PDF
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {activeTab === 'payments' && (
          <div className="space-y-6">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
              <h2 className="text-sm font-bold text-slate-900">Payment Settlement Instructions</h2>
              <p className="text-xs text-slate-600 leading-relaxed whitespace-pre-line">
                {settings?.payment_instructions ||
                  'Transfer invoice balance via UPI, NEFT, or RTGS to your distributor bank account. Open any unpaid invoice above and submit your UTR / transaction reference number for verified confirmation.'}
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="p-4 border-b border-slate-200">
                <h2 className="text-sm font-bold text-slate-900">Payment Confirmation History</h2>
              </div>
              {payments.length === 0 ? (
                <div className="p-8 text-xs text-slate-500">No payment confirmations submitted yet.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="py-3 px-4 font-semibold">Invoice ID</th>
                        <th className="py-3 px-4 font-semibold">Method</th>
                        <th className="py-3 px-4 font-semibold">UTR / Reference</th>
                        <th className="py-3 px-4 font-semibold text-right">Amount</th>
                        <th className="py-3 px-4 font-semibold">Verification Status</th>
                        <th className="py-3 px-4 font-semibold">Submitted At</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {payments.map((p) => (
                        <tr key={p.payment_id}>
                          <td className="py-3 px-4 font-mono text-slate-900">{p.invoice_id}</td>
                          <td className="py-3 px-4 font-medium text-slate-700">{p.method}</td>
                          <td className="py-3 px-4 font-mono text-slate-900">{p.reference_number}</td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                            {formatINR(p.amount)}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`text-xs font-semibold ${
                                p.status === 'VERIFIED'
                                  ? 'text-emerald-700'
                                  : p.status === 'REJECTED'
                                  ? 'text-red-700'
                                  : 'text-amber-700'
                              }`}
                            >
                              {p.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-500">
                            {formatTimestamp(p.created_at)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {selectedInvoice && (
        <InvoiceDetailModal
          invoice={selectedInvoice}
          actor={profile}
          platformSettings={settings}
          onClose={() => setSelectedInvoice(null)}
          onUpdated={loadData}
        />
      )}
    </div>
  );
}
