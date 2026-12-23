import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Download,
  Eye,
  FileText,
  IndianRupee,
  Loader2,
  LogOut,
  MapPin,
  Plus,
  RefreshCw,
  RotateCcw,
  Store,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  formatFirestoreTimestamp,
  getFieldAgentProfile,
  subscribeAgentCollections,
  subscribeFieldAgentInvoiceAssignments,
} from '../services/firestoreService';
import {
  downloadAuthorizedInvoicePdf,
  fetchFieldAgentCollectionDashboard,
  fetchFieldAgentMyRetailers,
  logFieldAgentVisitOnBackend,
  submitFieldCollectionOnBackend,
  type FieldAgentAssignedRetailerItem,
  type FieldAgentCollectionDashboardResponse,
  type FieldAgentInvoiceTask,
} from '../services/apiClient';
import {
  OriginalInvoicePdfModal,
  type OriginalInvoiceViewerTarget,
} from '../components/OriginalInvoicePdfModal';
import type {
  CollectionAllocationMode,
  CollectionPaymentMode,
  FieldAgent,
  FieldCollection,
  FieldVisitStatus,
} from '../types/domain';
import { computeFieldCollectionSummary } from '../utils/platformUpgrade';
import { validateInvoiceWiseCollectionSubmission } from '../utils/territoryCollectionEngine';

const PAYMENT_MODES: CollectionPaymentMode[] = ['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'OTHER'];

const VISIT_STATUS_OPTIONS: Array<{ value: FieldVisitStatus; label: string }> = [
  { value: 'VISITED', label: 'Visited' },
  { value: 'COLLECTION_DONE', label: 'Collection Done' },
  { value: 'PROMISE_TO_PAY', label: 'Promise to Pay' },
  { value: 'SHOP_CLOSED', label: 'Shop Closed' },
  { value: 'FOLLOW_UP_NEEDED', label: 'Follow Up Needed' },
];

function formatInr(amount: number): string {
  return `₹${Number(amount || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

export function FieldAgentPortal() {
  const { profile, logout } = useAuth();
  const navigate = useNavigate();
  const handleSignOut = useCallback(async () => {
    await logout();
    navigate('/field-agent/login', { replace: true });
  }, [logout, navigate]);
  const [agent, setAgent] = useState<FieldAgent | null>(null);
  const [retailers, setRetailers] = useState<FieldAgentAssignedRetailerItem[]>([]);
  const [dashboard, setDashboard] = useState<FieldAgentCollectionDashboardResponse | null>(null);
  const [collections, setCollections] = useState<FieldCollection[]>([]);
  const [activeTab, setActiveTab] = useState<'tasks' | 'retailers' | 'collect' | 'history'>('tasks');
  const [loading, setLoading] = useState(true);
  const [retailersError, setRetailersError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Collection Entry Form
  const [retailerId, setRetailerId] = useState('');
  const [amount, setAmount] = useState('');
  const [paymentMode, setPaymentMode] = useState<CollectionPaymentMode>('CASH');
  const [txRef, setTxRef] = useState('');
  const [collectionDate, setCollectionDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [allocationMode, setAllocationMode] = useState<CollectionAllocationMode>('SINGLE_INVOICE');
  const [singleInvoiceId, setSingleInvoiceId] = useState('');
  const [multiInvoiceAmounts, setMultiInvoiceAmounts] = useState<Record<string, string>>({});
  const [isAdvancePayment, setIsAdvancePayment] = useState(false);
  const [resubmittedFromId, setResubmittedFromId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Retailer Details, Visit & Original PDF Viewer Modals
  const [detailsRetailer, setDetailsRetailer] = useState<FieldAgentAssignedRetailerItem | null>(null);
  const [visitRetailer, setVisitRetailer] = useState<FieldAgentAssignedRetailerItem | null>(null);
  const [visitStatus, setVisitStatus] = useState<FieldVisitStatus>('VISITED');
  const [visitRemarks, setVisitRemarks] = useState('');
  const [savingVisit, setSavingVisit] = useState(false);
  const [viewingInvoice, setViewingInvoice] = useState<OriginalInvoiceViewerTarget | null>(null);
  const [downloadingInvoiceId, setDownloadingInvoiceId] = useState<string | null>(null);
  const [invoiceQueryWarning, setInvoiceQueryWarning] = useState<string | null>(null);

  const handleDownloadOriginalInvoice = async (invoiceId: string, fallbackName: string) => {
    setDownloadingInvoiceId(invoiceId);
    setError(null);
    try {
      const safeFallback = fallbackName?.toLowerCase().endsWith('.pdf')
        ? fallbackName
        : `${fallbackName || invoiceId}.pdf`;
      await downloadAuthorizedInvoicePdf(invoiceId, safeFallback);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to download the original invoice PDF.',
      );
    } finally {
      setDownloadingInvoiceId(null);
    }
  };

  const loadAssignedRetailers = useCallback(async () => {
    setRetailersError(null);
    setInvoiceQueryWarning(null);
    const [retRes, dashRes] = await Promise.allSettled([
      fetchFieldAgentMyRetailers(),
      fetchFieldAgentCollectionDashboard(),
    ]);
    let warnMsg: string | null = null;
    if (retRes.status === 'fulfilled') {
      const loadedItems = retRes.value.items || [];
      setRetailers(loadedItems);
      if (retRes.value.invoice_query_error) {
        warnMsg = retRes.value.invoice_query_error;
      }
      setRetailerId((prev) => {
        if (prev && loadedItems.some((r) => r.retailer_id === prev)) return prev;
        return loadedItems[0]?.retailer_id || '';
      });
    } else {
      setRetailersError(
        retRes.reason instanceof Error ? retRes.reason.message : 'Unable to load your assigned retailers.',
      );
      setRetailers([]);
    }
    if (dashRes.status === 'fulfilled') {
      setDashboard(dashRes.value);
      if (dashRes.value.invoice_query_error && !warnMsg) {
        warnMsg = dashRes.value.invoice_query_error;
      }
    }
    setInvoiceQueryWarning(warnMsg);
  }, []);

  useEffect(() => {
    if (!profile?.entity_id) {
      setLoading(false);
      return;
    }
    let unsubCols: (() => void) | null = null;
    let unsubTasks: (() => void) | null = null;
    let taskRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    setLoading(true);
    setError(null);
    Promise.all([getFieldAgentProfile(profile.entity_id), loadAssignedRetailers()])
      .then(([a]) => {
        setAgent(a);
        if (a?.agent_id) {
          unsubCols = subscribeAgentCollections(
            a.agent_id,
            (rows) => setCollections(rows),
            (err) => setError(err.message),
          );
          unsubTasks = subscribeFieldAgentInvoiceAssignments(
            a.agent_id,
            () => {
              if (taskRefreshTimer) clearTimeout(taskRefreshTimer);
              taskRefreshTimer = setTimeout(() => {
                void loadAssignedRetailers();
              }, 300);
            },
            () => {},
          );
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load agent profile.'))
      .finally(() => setLoading(false));

    return () => {
      if (taskRefreshTimer) clearTimeout(taskRefreshTimer);
      if (unsubCols) unsubCols();
      if (unsubTasks) unsubTasks();
    };
  }, [profile?.entity_id, loadAssignedRetailers]);

  const summary = useMemo(() => computeFieldCollectionSummary(collections), [collections]);

  const collectionsByRetailer = useMemo(() => {
    const map = new Map<string, FieldCollection[]>();
    for (const c of collections) {
      const arr = map.get(c.retailer_id) || [];
      arr.push(c);
      map.set(c.retailer_id, arr);
    }
    return map;
  }, [collections]);

  const selectedRetailerForCollect = useMemo(
    () => retailers.find((r) => r.retailer_id === retailerId) || null,
    [retailers, retailerId],
  );
  const selectedOpenInvoices = selectedRetailerForCollect?.open_invoices || [];

  const openQuickCollect = (targetRetailerId: string, mode: CollectionPaymentMode) => {
    const target = retailers.find((r) => r.retailer_id === targetRetailerId);
    const openBills = target?.open_invoices || [];
    setRetailerId(targetRetailerId);
    setPaymentMode(mode);
    if (openBills.length > 0) {
      setAllocationMode('SINGLE_INVOICE');
      setSingleInvoiceId(openBills[0].invoice_id);
      setAmount(String(openBills[0].remaining_balance));
    } else {
      setAllocationMode('GENERAL_UNALLOCATED');
      setSingleInvoiceId('');
      setAmount('');
    }
    setMultiInvoiceAmounts({});
    setIsAdvancePayment(false);
    setResubmittedFromId(null);
    setError(null);
    setNotice(null);
    setActiveTab('collect');
  };

  const openCollectForTask = (task: FieldAgentInvoiceTask) => {
    setRetailerId(task.retailer_id);
    setAllocationMode('SINGLE_INVOICE');
    setSingleInvoiceId(task.invoice_id);
    setAmount(String(task.remaining_due));
    setMultiInvoiceAmounts({});
    setIsAdvancePayment(false);
    setResubmittedFromId(null);
    setError(null);
    setNotice(null);
    setActiveTab('collect');
  };

  const openResubmitCollection = (col: FieldCollection) => {
    setRetailerId(col.retailer_id);
    setAmount(String(col.amount));
    setPaymentMode(col.payment_mode);
    setTxRef(col.transaction_reference || '');
    setCollectionDate(col.collection_date || new Date().toISOString().slice(0, 10));
    setNotes(col.notes || '');
    setIsAdvancePayment(Boolean(col.is_advance_payment));
    setResubmittedFromId(col.collection_id);
    if (col.proposed_allocations && col.proposed_allocations.length === 1) {
      setAllocationMode('SINGLE_INVOICE');
      setSingleInvoiceId(col.proposed_allocations[0].invoice_id);
      setMultiInvoiceAmounts({});
    } else if (col.proposed_allocations && col.proposed_allocations.length > 1) {
      setAllocationMode('MULTI_INVOICE');
      setSingleInvoiceId('');
      const map: Record<string, string> = {};
      for (const pa of col.proposed_allocations) {
        map[pa.invoice_id] = String(pa.amount);
      }
      setMultiInvoiceAmounts(map);
    } else {
      setAllocationMode('GENERAL_UNALLOCATED');
      setSingleInvoiceId('');
      setMultiInvoiceAmounts({});
    }
    setError(null);
    setNotice(null);
    setActiveTab('collect');
  };

  const openVisitModal = (item: FieldAgentAssignedRetailerItem) => {
    setVisitRetailer(item);
    setVisitStatus(item.lastVisitStatus || 'VISITED');
    setVisitRemarks(item.lastVisitRemarks || '');
    setError(null);
  };

  const handleSaveVisit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!visitRetailer) return;
    setSavingVisit(true);
    setError(null);
    setNotice(null);
    try {
      await logFieldAgentVisitOnBackend({
        retailerId: visitRetailer.retailer_id,
        visit_status: visitStatus,
        remarks: visitRemarks.trim(),
      });
      setNotice(`Visit updated for ${visitRetailer.shop_name}.`);
      setVisitRetailer(null);
      await loadAssignedRetailers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save visit remarks.');
    } finally {
      setSavingVisit(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const numAmount = Number(amount);
    if (!retailerId) {
      setError('Select an assigned retailer.');
      return;
    }
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      setError('Enter a valid positive collection amount.');
      return;
    }

    let proposedAllocations: Array<{ invoice_id: string; invoice_number?: string; allocated_amount: number }> = [];
    if (allocationMode === 'SINGLE_INVOICE') {
      const inv = selectedOpenInvoices.find((i) => i.invoice_id === singleInvoiceId);
      if (!inv) {
        setError('Select an open invoice or switch to General / On-Account.');
        return;
      }
      proposedAllocations = [
        {
          invoice_id: inv.invoice_id,
          invoice_number: inv.invoice_number,
          allocated_amount: isAdvancePayment ? Math.min(numAmount, inv.remaining_balance) : numAmount,
        },
      ];
    } else if (allocationMode === 'MULTI_INVOICE') {
      proposedAllocations = selectedOpenInvoices
        .map((inv) => ({
          invoice_id: inv.invoice_id,
          invoice_number: inv.invoice_number,
          allocated_amount: Number(multiInvoiceAmounts[inv.invoice_id] || 0),
        }))
        .filter((x) => Number.isFinite(x.allocated_amount) && x.allocated_amount > 0);
    }

    // Strict client-side overpayment guard matching backend validation
    const openBalMap = new Map<string, number>(
      selectedOpenInvoices.map((inv) => [inv.invoice_id, inv.remaining_balance]),
    );
    const guard = validateInvoiceWiseCollectionSubmission({
      amount: numAmount,
      allocationMode,
      proposedAllocations: proposedAllocations.map((p) => ({
        invoice_id: p.invoice_id,
        amount: p.allocated_amount,
      })),
      openInvoiceBalanceById: openBalMap,
      isAdvancePayment,
    });
    if (!guard.ok) {
      setError(guard.error || 'Collection amount exceeds remaining invoice balance.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitFieldCollectionOnBackend({
        retailer_id: retailerId,
        amount: numAmount,
        payment_mode: paymentMode,
        transaction_reference: txRef.trim() || undefined,
        notes: notes.trim() || undefined,
        collection_date: collectionDate,
        allocation_mode: allocationMode,
        proposed_allocations: proposedAllocations.length > 0 ? proposedAllocations : undefined,
        is_advance_payment: isAdvancePayment,
        resubmitted_from_collection_id: resubmittedFromId || undefined,
        proof: proofFile,
      });
      setNotice(res.message);
      setAmount('');
      setTxRef('');
      setNotes('');
      setProofFile(null);
      setSingleInvoiceId('');
      setMultiInvoiceAmounts({});
      setIsAdvancePayment(false);
      setResubmittedFromId(null);
      setAllocationMode('SINGLE_INVOICE');
      setActiveTab('history');
      await loadAssignedRetailers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit collection.');
    } finally {
      setSubmitting(false);
    }
  };

  const activeDetailsHistory = detailsRetailer
    ? collectionsByRetailer.get(detailsRetailer.retailer_id) || detailsRetailer.collection_history || []
    : [];

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-emerald-700 text-white flex items-center justify-center font-bold text-sm shrink-0">
              FA
            </div>
            <div className="min-w-0">
              <div className="font-bold text-slate-900 text-sm truncate">
                {agent?.name || profile?.display_name || 'Field Agent'}
              </div>
              <div className="text-xs text-slate-500 flex items-center gap-1 truncate">
                <MapPin className="w-3 h-3 text-emerald-700 shrink-0" />
                {agent?.distributor_name || agent?.distributor_id || 'Assigned Distributor'}
                {agent?.assigned_areas?.length ? ` · ${agent.assigned_areas.join(', ')}` : ''}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadAssignedRetailers()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* 7-Metric Field Agent Summary Strip (Module 5) */}
        <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3">
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Assigned for Collection</div>
            <div className="text-base font-bold text-slate-900 mt-1 tabular-nums">
              {formatInr(dashboard?.summary.total_assigned_for_collection ?? 0)}
            </div>
            <div className="text-[10px] text-slate-500">{dashboard?.summary.tasks_count ?? 0} open bills</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Submitted</div>
            <div className="text-base font-bold text-slate-900 mt-1 tabular-nums">
              {formatInr(dashboard?.summary.amount_submitted ?? (summary.verifiedAmount + summary.pendingAmount))}
            </div>
          </div>
          <div className="bg-white border border-amber-200 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-amber-800">Awaiting Approval</div>
            <div className="text-base font-bold text-amber-700 mt-1 tabular-nums">
              {formatInr(dashboard?.summary.amount_awaiting_approval ?? summary.pendingAmount)}
            </div>
            <div className="text-[10px] text-amber-700">{summary.pendingCount} pending</div>
          </div>
          <div className="bg-white border border-emerald-200 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-emerald-700">Approved</div>
            <div className="text-base font-bold text-emerald-700 mt-1 tabular-nums">
              {formatInr(dashboard?.summary.amount_approved ?? summary.verifiedAmount)}
            </div>
          </div>
          <div className="bg-white border border-rose-200 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-rose-700">Rejected</div>
            <div className="text-base font-bold text-rose-700 mt-1 tabular-nums">
              {formatInr(dashboard?.summary.amount_rejected ?? 0)}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Remaining Due</div>
            <div className="text-base font-bold text-indigo-700 mt-1 tabular-nums">
              {formatInr(dashboard?.summary.remaining_outstanding ?? 0)}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Visits (Done / Left)</div>
            <div className="text-base font-bold text-slate-900 mt-1 tabular-nums">
              {dashboard?.summary.visited_count ?? 0} / {dashboard?.summary.pending_visits_count ?? retailers.length}
            </div>
            <div className="text-[10px] text-slate-500">{retailers.length} retailers</div>
          </div>
        </section>

        {/* Tabs */}
        <div className="flex gap-2 border-b border-slate-200 overflow-x-auto">
          {[
            { id: 'tasks', label: `Collection Tasks (${dashboard?.tasks.length ?? 0})`, icon: FileText },
            { id: 'retailers', label: `My Retailers (${retailers.length})`, icon: Store },
            { id: 'collect', label: 'Record Collection', icon: Plus },
            { id: 'history', label: `My Collections (${collections.length})`, icon: IndianRupee },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id as typeof activeTab)}
                className={`inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap ${
                  active
                    ? 'border-emerald-700 text-emerald-800'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {(error || retailersError) && (
          <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
            {error || retailersError}
          </div>
        )}
        {invoiceQueryWarning && (
          <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <strong>Invoice query warning:</strong> {invoiceQueryWarning}. Tap Refresh or contact your distributor/admin if open bills are missing.
            </div>
          </div>
        )}
        {notice && (
          <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
            {notice}
          </div>
        )}

        {loading ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
            Loading field agent workspace...
          </div>
        ) : activeTab === 'tasks' ? (
          <section className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">Assigned Invoice Collection Tasks</h2>
                <p className="text-xs text-slate-500">
                  Prioritized with overdue invoices first. Tap &ldquo;Collect This Bill&rdquo; to submit an exact invoice-wise collection.
                </p>
              </div>
              {dashboard?.agent.territories && dashboard.agent.territories.length > 0 && (
                <div className="text-[11px] font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-1.5">
                  Territories: {dashboard.agent.territories.join(' · ')}
                </div>
              )}
            </div>

            {!dashboard || dashboard.tasks.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
                <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto" />
                <p className="text-sm font-semibold text-slate-800">No open invoice collection tasks</p>
                <p className="text-xs text-slate-500">
                  When your distributor processes new invoices for your assigned retailers/territories, open bills appear here automatically.
                </p>
              </div>
            ) : (
              <div className="grid md:grid-cols-2 gap-4">
                {dashboard.tasks.map((task) => (
                  <article
                    key={task.invoice_id}
                    className={`bg-white border rounded-xl p-4 flex flex-col gap-3 ${
                      task.is_overdue ? 'border-rose-200' : 'border-slate-200'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold font-mono text-slate-900">{task.invoice_number}</span>
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded border ${
                              task.is_overdue
                                ? 'bg-rose-50 text-rose-800 border-rose-200'
                                : task.payment_status === 'PARTIALLY_PAID' || task.collection_status === 'PARTIALLY_COLLECTED'
                                  ? 'bg-blue-50 text-blue-800 border-blue-200'
                                  : 'bg-slate-100 text-slate-700 border-slate-200'
                            }`}
                          >
                            {task.is_overdue
                              ? 'OVERDUE'
                              : task.payment_status
                                ? task.payment_status.replace(/_/g, ' ')
                                : task.collection_status.replace(/_/g, ' ')}
                          </span>
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded border ${
                              task.pdf_available
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : 'bg-amber-50 text-amber-800 border-amber-200'
                            }`}
                          >
                            {task.pdf_available ? 'Original PDF Ready' : 'PDF Missing'}
                          </span>
                        </div>
                        <div className="text-xs font-semibold text-slate-800 mt-1 truncate">
                          {task.retailer_name}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {task.retailer_mobile ? `${task.retailer_mobile} · ` : ''}
                          {task.retailer_address || task.retailer_district || 'Address not on file'}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-[10px] text-slate-500">Remaining Due</div>
                        <div className="text-base font-bold text-slate-900 tabular-nums">
                          {formatInr(task.remaining_due)}
                        </div>
                        {task.pending_submission_amount > 0.01 && (
                          <div className="text-[10px] font-semibold text-amber-700 tabular-nums">
                            {formatInr(task.pending_submission_amount)} awaiting approval
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 text-[11px] bg-slate-50 border border-slate-100 rounded-lg p-2.5 tabular-nums">
                      <div>
                        <div className="text-slate-400">Invoice Amount</div>
                        <div className="font-semibold text-slate-800">{formatInr(task.original_amount)}</div>
                      </div>
                      <div>
                        <div className="text-slate-400">Previously Paid</div>
                        <div className="font-semibold text-emerald-700">{formatInr(task.paid_amount)}</div>
                      </div>
                      <div>
                        <div className="text-slate-400">Date / Due</div>
                        <div className="font-semibold text-slate-800">
                          {task.invoice_date || '—'}
                          {task.due_date ? ` · ${task.due_date}` : ''}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setViewingInvoice({
                              invoiceId: task.invoice_id,
                              invoiceNumber: task.invoice_number,
                              retailerName: task.retailer_name,
                              invoiceDate: task.invoice_date,
                              dueDate: task.due_date,
                              invoiceAmount: task.original_amount,
                              paidAmount: task.paid_amount,
                              remainingDue: task.remaining_due,
                            })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-navy-900 bg-slate-100 border border-slate-200 rounded-lg hover:bg-slate-200"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          View Original Invoice
                        </button>
                        <button
                          type="button"
                          disabled={downloadingInvoiceId === task.invoice_id}
                          onClick={() =>
                            void handleDownloadOriginalInvoice(task.invoice_id, task.invoice_number)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-60"
                        >
                          {downloadingInvoiceId === task.invoice_id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Download className="w-3.5 h-3.5" />
                          )}
                          Download
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => openCollectForTask(task)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800"
                      >
                        <IndianRupee className="w-3.5 h-3.5" />
                        Collect This Bill
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        ) : activeTab === 'retailers' ? (
          <section className="space-y-4">
            {retailers.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
                <Store className="w-8 h-8 text-slate-300 mx-auto" />
                <p className="text-sm font-semibold text-slate-800">No assigned retailers yet</p>
                <p className="text-xs text-slate-500">
                  You only see retailers actively assigned to you by your distributor. Ask your distributor to assign retailers from the My Retailers tab.
                </p>
              </div>
            ) : (
              <div className="grid md:grid-cols-2 gap-4">
                {retailers.map((item) => {
                  const historyRows =
                    collectionsByRetailer.get(item.retailer_id) || item.collection_history || [];
                  const locationStr = [item.address, item.city, item.district, item.state]
                    .filter(Boolean)
                    .join(', ');
                  return (
                    <article
                      key={item.retailer_id}
                      className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col gap-3"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="text-sm font-bold text-slate-900 truncate">
                            {item.shop_name}
                          </h3>
                          <p className="font-mono text-[11px] text-slate-500 mt-0.5">
                            {item.retailer_id} · {item.distributorName}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-[10px] font-medium text-slate-500">
                            {item.payment_status || 'Outstanding'}
                          </div>
                          <div className="text-base font-bold text-slate-900 tabular-nums">
                            {formatInr(item.outstanding_balance)}
                          </div>
                          {(item.overdue_amount || 0) > 0.01 && (
                            <div className="text-[11px] font-semibold text-rose-700 tabular-nums">
                              Overdue {formatInr(item.overdue_amount || 0)}
                            </div>
                          )}
                          {(item.open_invoices?.length || 0) > 0 && (
                            <div className="text-[10px] text-slate-500 tabular-nums">
                              {item.open_invoices?.length} open bill{item.open_invoices?.length === 1 ? '' : 's'}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-1.5 text-xs text-slate-600 border-t border-slate-100 pt-3">
                        <div className="flex justify-between gap-2">
                          <span className="text-slate-400">Mobile</span>
                          <span className="font-mono text-slate-800">{item.mobile || '—'}</span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-slate-400 shrink-0">Address</span>
                          <span className="text-right truncate">{locationStr || '—'}</span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-slate-400 shrink-0">District</span>
                          <span className="text-slate-800">{item.district || item.city || '—'}</span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-slate-400 shrink-0">Last Visit</span>
                          <span className="text-right text-slate-800">
                            {item.lastVisitAt ? (
                              <>
                                {item.lastVisitStatus ? `${item.lastVisitStatus.replace(/_/g, ' ')} · ` : ''}
                                {item.lastVisitAt.slice(0, 10)}
                              </>
                            ) : (
                              'Not visited yet'
                            )}
                          </span>
                        </div>
                        {item.lastVisitRemarks && (
                          <div className="text-[11px] text-slate-500 bg-slate-50 border border-slate-100 rounded-md px-2.5 py-1.5">
                            &ldquo;{item.lastVisitRemarks}&rdquo;
                          </div>
                        )}
                        <div className="flex justify-between gap-2">
                          <span className="text-slate-400">Collection History</span>
                          <span className="font-medium text-slate-800">
                            {historyRows.length} {historyRows.length === 1 ? 'entry' : 'entries'}
                          </span>
                        </div>
                      </div>

                      {/* Assigned Retailer Invoices with Original PDF Actions */}
                      <div className="border-t border-slate-100 pt-2.5 space-y-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-semibold text-slate-700">
                            Invoices ({item.all_invoices?.length ?? item.open_invoices?.length ?? 0})
                          </span>
                          {(item.all_invoices?.length || 0) > 2 && (
                            <button
                              type="button"
                              onClick={() => setDetailsRetailer(item)}
                              className="text-navy-800 font-semibold hover:underline"
                            >
                              View All
                            </button>
                          )}
                        </div>
                        {(item.all_invoices && item.all_invoices.length > 0) ? (
                          <div className="space-y-1.5">
                            {item.all_invoices.slice(0, 2).map((inv) => (
                              <div
                                key={inv.invoice_id}
                                className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200/80 rounded-lg px-2.5 py-1.5 text-[11px]"
                              >
                                <div className="min-w-0">
                                  <div className="font-mono font-semibold text-slate-900 truncate">
                                    {inv.invoice_number}
                                    <span
                                      className={`ml-1.5 font-sans text-[10px] font-semibold ${
                                        inv.ar_status === 'PAID'
                                          ? 'text-emerald-700'
                                          : inv.is_overdue
                                            ? 'text-rose-700'
                                            : 'text-amber-700'
                                      }`}
                                    >
                                      {inv.ar_status.replace(/_/g, ' ')}
                                    </span>
                                  </div>
                                  <div className="text-[10px] text-slate-500 tabular-nums">
                                    Bill {formatInr(inv.original_amount)} · Due {formatInr(inv.remaining_balance)}
                                    {inv.pdf_available ? ' · PDF Ready' : ' · PDF Missing'}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    title="View Original Invoice PDF"
                                    onClick={() =>
                                      setViewingInvoice({
                                        invoiceId: inv.invoice_id,
                                        invoiceNumber: inv.invoice_number,
                                        retailerName: item.shop_name,
                                        invoiceDate: inv.invoice_date || undefined,
                                        dueDate: inv.due_date,
                                        invoiceAmount: inv.original_amount,
                                        paidAmount: inv.paid_amount,
                                        remainingDue: inv.remaining_balance,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold text-navy-900 bg-white border border-slate-200 rounded hover:bg-slate-100"
                                  >
                                    <Eye className="w-3 h-3" />
                                    PDF
                                  </button>
                                  <button
                                    type="button"
                                    title="Download Original Invoice PDF"
                                    disabled={downloadingInvoiceId === inv.invoice_id}
                                    onClick={() =>
                                      void handleDownloadOriginalInvoice(inv.invoice_id, inv.invoice_number)
                                    }
                                    className="p-1 text-slate-600 bg-white border border-slate-200 rounded hover:bg-slate-100 disabled:opacity-50"
                                  >
                                    <Download className="w-3 h-3" />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="text-[11px] text-slate-500 bg-slate-50 border border-slate-100 rounded-md px-2.5 py-1.5">
                            {item.invoice_diagnostics?.diagnostic_message ||
                              'No invoices recorded yet for this retailer under your distributor.'}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 mt-auto">
                        <button
                          type="button"
                          onClick={() => openQuickCollect(item.retailer_id, 'CASH')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800"
                        >
                          <IndianRupee className="w-3.5 h-3.5" />
                          Record Cash
                        </button>
                        <button
                          type="button"
                          onClick={() => openQuickCollect(item.retailer_id, 'UPI')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100"
                        >
                          Record UPI
                        </button>
                        <button
                          type="button"
                          onClick={() => openVisitModal(item)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                        >
                          <ClipboardCheck className="w-3.5 h-3.5" />
                          Log Visit
                        </button>
                        <button
                          type="button"
                          onClick={() => setDetailsRetailer(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 ml-auto"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Details
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        ) : activeTab === 'collect' ? (
          <form
            onSubmit={handleSubmit}
            className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5 max-w-2xl"
          >
            <div>
              <h2 className="text-base font-bold text-slate-900">Submit Cash / Digital Collection</h2>
              <p className="text-xs text-slate-500 mt-1">
                Every entry is submitted as <span className="font-semibold">PENDING_RECONCILIATION</span>.
                The retailer&apos;s official balance updates only after distributor approval.
              </p>
            </div>

            {resubmittedFromId && (
              <div className="p-3 rounded-lg bg-orange-50 border border-orange-200 text-xs text-orange-950 flex items-center justify-between gap-2">
                <span>
                  <AlertTriangle className="w-3.5 h-3.5 inline mr-1 text-orange-700" />
                  Resubmitting corrected entry linked to <span className="font-mono">{resubmittedFromId}</span> (original audit record stays preserved).
                </span>
                <button
                  type="button"
                  onClick={() => setResubmittedFromId(null)}
                  className="text-orange-800 underline font-semibold shrink-0"
                >
                  Clear
                </button>
              </div>
            )}

            <div className="grid sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Assigned Retailer
                </label>
                <select
                  value={retailerId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setRetailerId(nextId);
                    const nextRetailer = retailers.find((r) => r.retailer_id === nextId);
                    const nextOpen = nextRetailer?.open_invoices || [];
                    if (nextOpen.length > 0) {
                      setAllocationMode('SINGLE_INVOICE');
                      setSingleInvoiceId(nextOpen[0].invoice_id);
                      setAmount(String(nextOpen[0].remaining_balance));
                    } else {
                      setAllocationMode('GENERAL_UNALLOCATED');
                      setSingleInvoiceId('');
                    }
                    setMultiInvoiceAmounts({});
                  }}
                  required
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                >
                  {retailers.length === 0 ? (
                    <option value="">No retailers actively assigned to you yet</option>
                  ) : (
                    retailers.map((r) => (
                      <option key={r.retailer_id} value={r.retailer_id}>
                        {r.shop_name} ({r.retailer_id}) · {r.open_invoices?.length || 0} unpaid bill
                        {(r.open_invoices?.length || 0) === 1 ? '' : 's'}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Amount Collected (INR)
                </label>
                <input
                  type="number"
                  min="1"
                  step="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="e.g. 2500"
                  required
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Payment Mode
                </label>
                <select
                  value={paymentMode}
                  onChange={(e) => setPaymentMode(e.target.value as CollectionPaymentMode)}
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                >
                  {PAYMENT_MODES.map((m) => (
                    <option key={m} value={m}>
                      {m.replace('_', ' ')}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Collection Date
                </label>
                <input
                  type="date"
                  value={collectionDate}
                  onChange={(e) => setCollectionDate(e.target.value)}
                  required
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Transaction / Receipt Ref (Optional)
                </label>
                <input
                  type="text"
                  value={txRef}
                  onChange={(e) => setTxRef(e.target.value)}
                  placeholder="UTR / Cheque / Slip #"
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                />
              </div>

              <div className="sm:col-span-2 pt-2 border-t border-slate-100 space-y-3">
                <label className="block text-xs font-semibold text-slate-700">
                  Bill-Wise Allocation ({selectedOpenInvoices.length} open unpaid bill
                  {selectedOpenInvoices.length === 1 ? '' : 's'})
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'SINGLE_INVOICE', label: 'Single Invoice' },
                      { id: 'MULTI_INVOICE', label: 'Multiple Invoices' },
                      { id: 'GENERAL_UNALLOCATED', label: 'Advance / On-Account' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setAllocationMode(opt.id)}
                      className={`px-3 py-2 text-xs font-semibold rounded-lg border text-center transition-colors ${
                        allocationMode === opt.id
                          ? 'bg-emerald-50 border-emerald-700 text-emerald-900'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {selectedOpenInvoices.length === 0 ? (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-1">
                    <div className="font-semibold flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                      {selectedRetailerForCollect?.invoice_diagnostics?.code === 'ALL_INVOICES_PAID'
                        ? 'All Invoices Paid'
                        : selectedRetailerForCollect?.invoice_diagnostics?.code === 'INVOICES_PENDING_EXTRACTION'
                          ? 'Invoices Pending Extraction'
                          : 'No Open Unpaid Invoices'}
                    </div>
                    <p className="text-[11px] leading-relaxed">
                      {selectedRetailerForCollect?.invoice_diagnostics?.diagnostic_message ||
                        'No unpaid invoices with positive balance exist for this retailer under your distributor. You may still record an authorized advance / on-account credit if applicable.'}
                    </p>
                  </div>
                ) : allocationMode === 'SINGLE_INVOICE' ? (
                  <div className="space-y-2">
                    <div className="max-h-64 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                      {selectedOpenInvoices.map((inv) => {
                        const isSelected = singleInvoiceId === inv.invoice_id;
                        return (
                          <div
                            key={inv.invoice_id}
                            onClick={() => {
                              setSingleInvoiceId(inv.invoice_id);
                              setAmount(String(inv.remaining_balance));
                            }}
                            className={`px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 cursor-pointer transition-colors ${
                              isSelected ? 'bg-emerald-50/70' : 'bg-white hover:bg-slate-50'
                            }`}
                          >
                            <div className="flex items-start gap-2.5 min-w-0">
                              <input
                                type="radio"
                                name="single_invoice_pick"
                                checked={isSelected}
                                onChange={() => {
                                  setSingleInvoiceId(inv.invoice_id);
                                  setAmount(String(inv.remaining_balance));
                                }}
                                className="mt-1 text-emerald-700"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-mono text-xs font-bold text-slate-900">
                                    {inv.invoice_number}
                                  </span>
                                  {inv.is_overdue && (
                                    <span className="text-[10px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded">
                                      Overdue
                                    </span>
                                  )}
                                  <span
                                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                                      inv.pdf_available
                                        ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                                        : 'text-amber-700 bg-amber-50 border-amber-200'
                                    }`}
                                  >
                                    {inv.pdf_available ? 'Original PDF' : 'PDF Missing'}
                                  </span>
                                </div>
                                <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                                  Date: {inv.invoice_date || '—'} · Due: {inv.due_date || '—'} · Bill{' '}
                                  {formatInr(inv.original_amount)} · Verified Paid {formatInr(inv.paid_amount)}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                              <div className="text-right tabular-nums">
                                <div className="text-[10px] text-slate-400">Remaining</div>
                                <div className="text-xs font-bold text-slate-900">
                                  {formatInr(inv.remaining_balance)}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  setViewingInvoice({
                                    invoiceId: inv.invoice_id,
                                    invoiceNumber: inv.invoice_number,
                                    retailerName: selectedRetailerForCollect?.shop_name,
                                    invoiceDate: inv.invoice_date || undefined,
                                    dueDate: inv.due_date,
                                    invoiceAmount: inv.original_amount,
                                    paidAmount: inv.paid_amount,
                                    remainingDue: inv.remaining_balance,
                                  });
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-navy-900 bg-white border border-slate-200 rounded hover:bg-slate-100"
                              >
                                <Eye className="w-3 h-3" />
                                View PDF
                              </button>
                              <button
                                type="button"
                                disabled={downloadingInvoiceId === inv.invoice_id}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  void handleDownloadOriginalInvoice(inv.invoice_id, inv.invoice_number);
                                }}
                                className="p-1.5 text-slate-600 bg-white border border-slate-200 rounded hover:bg-slate-100 disabled:opacity-50"
                                title="Download Original Invoice PDF"
                              >
                                <Download className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : allocationMode === 'MULTI_INVOICE' ? (
                  <div className="max-h-64 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                    {selectedOpenInvoices.map((inv) => (
                      <div key={inv.invoice_id} className="px-3 py-2.5 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-mono font-semibold text-slate-900 flex items-center gap-1.5 flex-wrap">
                            <span>{inv.invoice_number}</span>
                            {inv.is_overdue && (
                              <span className="font-sans text-[10px] text-rose-700 font-semibold">Overdue</span>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setViewingInvoice({
                                  invoiceId: inv.invoice_id,
                                  invoiceNumber: inv.invoice_number,
                                  retailerName: selectedRetailerForCollect?.shop_name,
                                  invoiceDate: inv.invoice_date || undefined,
                                  dueDate: inv.due_date,
                                  invoiceAmount: inv.original_amount,
                                  paidAmount: inv.paid_amount,
                                  remainingDue: inv.remaining_balance,
                                })
                              }
                              className="font-sans inline-flex items-center gap-0.5 text-[10px] text-navy-800 hover:underline"
                            >
                              <Eye className="w-3 h-3" />
                              PDF
                            </button>
                          </div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            Bill {formatInr(inv.original_amount)} · Paid {formatInr(inv.paid_amount)} · Remaining{' '}
                            <strong className="text-slate-800">{formatInr(inv.remaining_balance)}</strong>
                          </div>
                        </div>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          max={inv.remaining_balance}
                          placeholder="0.00"
                          value={multiInvoiceAmounts[inv.invoice_id] || ''}
                          onChange={(e) => {
                            const updated = {
                              ...multiInvoiceAmounts,
                              [inv.invoice_id]: e.target.value,
                            };
                            setMultiInvoiceAmounts(updated);
                            const sum = Object.values(updated).reduce(
                              (acc, v) => acc + (Number(v) > 0 ? Number(v) : 0),
                              0,
                            );
                            if (sum > 0) setAmount(String(Math.round(sum * 100) / 100));
                          }}
                          className="w-28 px-2 py-1 text-right tabular-nums border border-slate-300 rounded-md"
                        />
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                    On-account / advance collections are saved separately as unallocated credit until distributor verification.
                  </p>
                )}

                <label className="flex items-start gap-2 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isAdvancePayment}
                    onChange={(e) => setIsAdvancePayment(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-emerald-700"
                  />
                  <span>
                    <strong className="text-slate-900">Authorized Advance / Unallocated Credit</strong> — check this
                    only when the retailer is intentionally paying above the selected invoice balance or with no open bills.
                  </span>
                </label>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Notes (Optional)
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Invoice reference or remarks"
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Receipt / Screenshot Proof (Optional)
                </label>
                <label className="flex items-center justify-center gap-2 px-4 py-3 border border-dashed border-slate-300 rounded-lg bg-slate-50 hover:bg-slate-100 cursor-pointer text-xs text-slate-600">
                  <Upload className="w-4 h-4 text-emerald-700" />
                  <span>{proofFile ? proofFile.name : 'Upload PNG, JPG, WEBP, or PDF receipt'}</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,application/pdf"
                    className="sr-only"
                    onChange={(e) => setProofFile(e.target.files?.[0] || null)}
                  />
                </label>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting || retailers.length === 0}
              className="w-full sm:w-auto px-6 py-2.5 text-sm font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
            >
              {submitting ? 'Submitting...' : 'Submit Collection Entry'}
            </button>
          </form>
        ) : (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3">Retailer</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    <th className="px-4 py-3">Mode</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Remarks / Ref</th>
                    <th className="px-4 py-3">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {collections.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-slate-500 text-xs">
                        No collections submitted yet.
                      </td>
                    </tr>
                  ) : (
                    collections.map((c) => (
                      <tr key={c.collection_id} className="hover:bg-slate-50">
                        <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap">
                          {c.collection_date}
                          <div className="text-[11px] text-slate-400">
                            {formatFirestoreTimestamp(c.submitted_at)}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-medium text-slate-900">
                          <div>{c.retailer_name || c.retailer_id}</div>
                          {c.proposed_allocations && c.proposed_allocations.length > 0 && (
                            <div className="text-[10px] font-mono text-indigo-700">
                              {c.proposed_allocations.map((pa) => pa.invoice_number || pa.invoice_id).join(', ')}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold tabular-nums">
                          {formatInr(c.amount)}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {c.payment_mode.replace('_', ' ')}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {c.status === 'VERIFIED' ? (
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Approved
                            </span>
                          ) : c.status === 'REJECTED' ? (
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-800 bg-red-50 border border-red-200 px-2 py-0.5 rounded-md">
                              <XCircle className="w-3.5 h-3.5" />
                              Rejected
                            </span>
                          ) : c.status === 'CORRECTION_REQUESTED' ? (
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-orange-800 bg-orange-50 border border-orange-200 px-2 py-0.5 rounded-md">
                              <AlertTriangle className="w-3.5 h-3.5" />
                              Correction Requested
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md">
                              <Clock className="w-3.5 h-3.5" />
                              Pending Approval
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {c.correction_note
                            ? `Correction needed: ${c.correction_note}`
                            : c.rejection_reason
                              ? `Rejected: ${c.rejection_reason}`
                              : c.transaction_reference || c.notes || '—'}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {c.status === 'REJECTED' || c.status === 'CORRECTION_REQUESTED' ? (
                            <button
                              type="button"
                              onClick={() => openResubmitCollection(c)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-orange-800 bg-orange-50 border border-orange-200 rounded-md hover:bg-orange-100"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Resubmit
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>

      {/* Retailer Details Modal */}
      {detailsRetailer && (
        <div
          className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4"
          onClick={() => setDetailsRetailer(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl max-w-xl w-full max-h-[88vh] flex flex-col shadow-xl overflow-hidden"
          >
            <div className="p-4 sm:p-5 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">{detailsRetailer.shop_name}</h3>
                <p className="text-xs font-mono text-slate-500">{detailsRetailer.retailer_id}</p>
              </div>
              <button
                type="button"
                onClick={() => setDetailsRetailer(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1 text-xs">
              <div className="grid sm:grid-cols-2 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                <div>
                  <div className="text-slate-400">Distributor</div>
                  <div className="font-semibold text-slate-900">{detailsRetailer.distributorName}</div>
                </div>
                <div>
                  <div className="text-slate-400">Outstanding Balance</div>
                  <div className="font-bold text-slate-900 tabular-nums">
                    {formatInr(detailsRetailer.outstanding_balance)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Mobile</div>
                  <div className="font-mono text-slate-900">{detailsRetailer.mobile || '—'}</div>
                </div>
                <div>
                  <div className="text-slate-400">GSTIN</div>
                  <div className="font-mono text-slate-900">{detailsRetailer.gstin || '—'}</div>
                </div>
                <div className="sm:col-span-2">
                  <div className="text-slate-400">Address</div>
                  <div className="text-slate-800">
                    {[
                      detailsRetailer.address,
                      detailsRetailer.city,
                      detailsRetailer.district,
                      detailsRetailer.state,
                      detailsRetailer.pincode,
                    ]
                      .filter(Boolean)
                      .join(', ') || '—'}
                  </div>
                </div>
                <div className="sm:col-span-2">
                  <div className="text-slate-400">Last Visit</div>
                  <div className="text-slate-800">
                    {detailsRetailer.lastVisitAt
                      ? `${detailsRetailer.lastVisitStatus?.replace(/_/g, ' ') || 'VISITED'} on ${detailsRetailer.lastVisitAt.slice(0, 10)}`
                      : 'No visit recorded yet'}
                    {detailsRetailer.lastVisitRemarks ? ` — "${detailsRetailer.lastVisitRemarks}"` : ''}
                  </div>
                </div>
              </div>

              {/* Assigned Retailer Invoices (All Bills with Original PDF Access) */}
              <div>
                <h4 className="font-bold text-slate-900 mb-2">
                  Retailer Invoices ({detailsRetailer.all_invoices?.length ?? detailsRetailer.open_invoices?.length ?? 0})
                </h4>
                {(!detailsRetailer.all_invoices || detailsRetailer.all_invoices.length === 0) ? (
                  <p className="text-slate-500 py-3 px-3 text-center border border-slate-200 rounded-lg">
                    {detailsRetailer.invoice_diagnostics?.diagnostic_message ||
                      'No invoices recorded yet for this retailer under your distributor.'}
                  </p>
                ) : (
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-64 overflow-y-auto">
                    {detailsRetailer.all_invoices.map((inv) => (
                      <div key={inv.invoice_id} className="px-3 py-2.5 flex flex-col gap-2">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="font-mono font-semibold text-slate-900 flex items-center gap-1.5 flex-wrap">
                              <span>{inv.invoice_number}</span>
                              <span
                                className={`font-sans text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                                  inv.pdf_available
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : 'bg-amber-50 text-amber-700 border-amber-200'
                                }`}
                              >
                                {inv.pdf_available ? 'Original PDF Ready' : 'PDF Missing'}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                              Date: {inv.invoice_date || '—'} · Due: {inv.due_date || '—'} · Bill{' '}
                              {formatInr(inv.original_amount)} · Paid {formatInr(inv.paid_amount)}
                            </div>
                          </div>
                          <div className="text-right tabular-nums shrink-0">
                            <div className="font-semibold text-slate-900">{formatInr(inv.remaining_balance)}</div>
                            <div
                              className={`text-[10px] font-semibold ${
                                inv.ar_status === 'PAID'
                                  ? 'text-emerald-700'
                                  : inv.is_overdue
                                    ? 'text-rose-700'
                                    : 'text-amber-700'
                              }`}
                            >
                              {inv.ar_status.replace(/_/g, ' ')}
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setViewingInvoice({
                                invoiceId: inv.invoice_id,
                                invoiceNumber: inv.invoice_number,
                                retailerName: detailsRetailer.shop_name,
                                invoiceDate: inv.invoice_date || undefined,
                                dueDate: inv.due_date,
                                invoiceAmount: inv.original_amount,
                                paidAmount: inv.paid_amount,
                                remainingDue: inv.remaining_balance,
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-navy-900 bg-slate-100 border border-slate-200 rounded hover:bg-slate-200"
                          >
                            <Eye className="w-3 h-3" />
                            View Original Invoice
                          </button>
                          <button
                            type="button"
                            disabled={downloadingInvoiceId === inv.invoice_id}
                            onClick={() =>
                              void handleDownloadOriginalInvoice(inv.invoice_id, inv.invoice_number)
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-50 disabled:opacity-50"
                          >
                            <Download className="w-3 h-3" />
                            Download Original Invoice
                          </button>
                          {inv.remaining_balance > 0.01 && (
                            <button
                              type="button"
                              onClick={() => {
                                const rid = detailsRetailer.retailer_id;
                                setDetailsRetailer(null);
                                setRetailerId(rid);
                                setAllocationMode('SINGLE_INVOICE');
                                setSingleInvoiceId(inv.invoice_id);
                                setAmount(String(inv.remaining_balance));
                                setMultiInvoiceAmounts({});
                                setIsAdvancePayment(false);
                                setActiveTab('collect');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-white bg-emerald-700 rounded hover:bg-emerald-800 ml-auto"
                            >
                              Collect
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <h4 className="font-bold text-slate-900 mb-2">
                  My Collection History ({activeDetailsHistory.length})
                </h4>
                {activeDetailsHistory.length === 0 ? (
                  <p className="text-slate-500 py-4 text-center border border-slate-200 rounded-lg">
                    No collections recorded for this retailer yet.
                  </p>
                ) : (
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                    {activeDetailsHistory.map((c) => (
                      <div
                        key={c.collection_id}
                        className="px-3 py-2.5 flex items-center justify-between gap-2"
                      >
                        <div>
                          <div className="font-semibold text-slate-900">
                            {formatInr(c.amount)} · {c.payment_mode.replace('_', ' ')}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {c.collection_date}
                            {c.transaction_reference ? ` · Ref: ${c.transaction_reference}` : ''}
                          </div>
                        </div>
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded border ${
                            c.status === 'VERIFIED'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : c.status === 'REJECTED'
                              ? 'bg-red-50 text-red-800 border-red-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {c.status.replace(/_/g, ' ')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div className="p-4 border-t border-slate-200 bg-slate-50 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  const rid = detailsRetailer.retailer_id;
                  setDetailsRetailer(null);
                  openQuickCollect(rid, 'CASH');
                }}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800"
              >
                Record Cash
              </button>
              <button
                type="button"
                onClick={() => {
                  const rid = detailsRetailer.retailer_id;
                  setDetailsRetailer(null);
                  openQuickCollect(rid, 'UPI');
                }}
                className="px-3.5 py-2 text-xs font-semibold text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100"
              >
                Record UPI
              </button>
              <button
                type="button"
                onClick={() => setDetailsRetailer(null)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Log Visit Modal */}
      {visitRetailer && (
        <div
          className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4"
          onClick={() => setVisitRetailer(null)}
        >
          <form
            onSubmit={handleSaveVisit}
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl max-w-md w-full shadow-xl overflow-hidden"
          >
            <div className="p-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Log Visit — {visitRetailer.shop_name}</h3>
                <p className="text-[11px] font-mono text-slate-500">{visitRetailer.retailer_id}</p>
              </div>
              <button
                type="button"
                onClick={() => setVisitRetailer(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Visit Status</label>
                <select
                  value={visitStatus}
                  onChange={(e) => setVisitStatus(e.target.value as FieldVisitStatus)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                >
                  {VISIT_STATUS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Visit Remarks
                </label>
                <textarea
                  rows={3}
                  maxLength={400}
                  value={visitRemarks}
                  onChange={(e) => setVisitRemarks(e.target.value)}
                  placeholder="e.g. Owner promised ₹5,000 payment on Friday."
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                />
              </div>
            </div>
            <div className="p-4 border-t border-slate-200 bg-slate-50 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setVisitRetailer(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingVisit}
                className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
              >
                {savingVisit ? 'Saving...' : 'Save Visit'}
              </button>
            </div>
          </form>
        </div>
      )}
      <OriginalInvoicePdfModal
        target={viewingInvoice}
        onClose={() => setViewingInvoice(null)}
      />
    </div>
  );
}
