import React, { useMemo, useState } from 'react';
import { CheckCircle2, Download, Eye, Loader2, X, XCircle } from 'lucide-react';
import type { AllocationPolicy, FieldCollection } from '../../types/domain';
import {
  fetchAuthenticatedBlobUrl,
  fetchRetailerAccountStatement,
  reviewFieldCollectionOnBackend,
} from '../../services/apiClient';
import {
  exportFieldCollectionsToExcel,
  formatFirestoreTimestamp,
} from '../../services/firestoreService';
import { computeFieldCollectionSummary } from '../../utils/platformUpgrade';
import {
  planPaymentAllocations,
  roundCurrency,
  type OpenInvoiceSnapshot,
} from '../../utils/accountsReceivable';

interface Props {
  collections: FieldCollection[];
  showDistributorColumn?: boolean;
  onVerified?: () => void;
}

export function FieldCollectionsPanel({
  collections,
  showDistributorColumn = false,
  onVerified,
}: Props) {
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [modeFilter, setModeFilter] = useState('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [correctingId, setCorrectingId] = useState<string | null>(null);
  const [correctionNote, setCorrectionNote] = useState('');
  const [proofPreviewUrl, setProofPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Bill-wise verification modal state
  const [verifyingCol, setVerifyingCol] = useState<FieldCollection | null>(null);
  const [verifyOpenInvoices, setVerifyOpenInvoices] = useState<OpenInvoiceSnapshot[]>([]);
  const [loadingVerifyBills, setLoadingVerifyBills] = useState(false);
  const [verifyPolicy, setVerifyPolicy] = useState<AllocationPolicy>('OLDEST_FIRST');
  const [verifyManual, setVerifyManual] = useState<Record<string, string>>({});

  const summary = useMemo(() => computeFieldCollectionSummary(collections), [collections]);

  const filtered = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return collections.filter((c) => {
      if (statusFilter !== 'ALL' && c.status !== statusFilter) return false;
      if (modeFilter !== 'ALL' && c.payment_mode !== modeFilter) return false;
      if (q) {
        const hay = `${c.agent_name || ''} ${c.retailer_name || ''} ${c.transaction_reference || ''} ${c.collection_id} ${c.distributor_name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [collections, statusFilter, modeFilter, searchTerm]);

  const openVerifyModal = async (col: FieldCollection) => {
    setError(null);
    setNotice(null);
    setVerifyingCol(col);
    setVerifyOpenInvoices([]);
    setLoadingVerifyBills(true);

    const proposedMap: Record<string, string> = {};
    if (col.proposed_allocations && col.proposed_allocations.length > 0) {
      for (const pa of col.proposed_allocations) {
        if (pa.invoice_id && pa.amount > 0) {
          proposedMap[pa.invoice_id] = String(pa.amount);
        }
      }
      setVerifyPolicy('MANUAL');
    } else {
      setVerifyPolicy('OLDEST_FIRST');
    }
    setVerifyManual(proposedMap);

    try {
      const stmt = await fetchRetailerAccountStatement(col.retailer_id, col.distributor_id);
      const open = stmt.summary.open_invoices || [];
      setVerifyOpenInvoices(open);
      if (open.length === 0) {
        setVerifyPolicy('UNALLOCATED');
      } else if (
        col.proposed_allocations &&
        col.proposed_allocations.length > 0 &&
        col.proposed_allocations.every((pa) => open.some((o) => o.invoice_id === pa.invoice_id))
      ) {
        setVerifyPolicy('MANUAL');
      } else {
        setVerifyPolicy('OLDEST_FIRST');
      }
    } catch {
      setVerifyOpenInvoices([]);
    } finally {
      setLoadingVerifyBills(false);
    }
  };

  const verifyPlanPreview = useMemo(() => {
    if (!verifyingCol) return null;
    const manualList = Object.entries(verifyManual)
      .map(([invoice_id, val]) => ({ invoice_id, amount: roundCurrency(val) }))
      .filter((x) => x.amount > 0);
    return planPaymentAllocations({
      amount: verifyingCol.amount,
      policy: verifyPolicy,
      openInvoices: verifyOpenInvoices,
      manualAllocations: manualList,
    });
  }, [verifyingCol, verifyPolicy, verifyOpenInvoices, verifyManual]);

  const handleConfirmVerify = async () => {
    if (!verifyingCol) return;
    setError(null);
    setNotice(null);
    setBusyId(verifyingCol.collection_id);
    try {
      const manualList = Object.entries(verifyManual)
        .map(([invoice_id, val]) => ({ invoice_id, amount: roundCurrency(val) }))
        .filter((x) => x.amount > 0);
      const res = await reviewFieldCollectionOnBackend({
        collectionId: verifyingCol.collection_id,
        decision: 'VERIFY',
        allocation_policy: verifyPolicy,
        allocations: verifyPolicy === 'MANUAL' ? manualList : undefined,
      });
      setNotice(
        `Verified ₹${verifyingCol.amount.toLocaleString('en-IN')} from ${verifyingCol.retailer_name || verifyingCol.retailer_id}. Payment ${res.receipt_number || res.ledger_payment_id} (${res.allocation_status || 'ALLOCATED'}).`,
      );
      setVerifyingCol(null);
      onVerified?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to verify collection.');
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (col: FieldCollection) => {
    if (rejectReason.trim().length < 3) {
      setError('Provide a rejection reason (minimum 3 characters).');
      return;
    }
    setError(null);
    setNotice(null);
    setBusyId(col.collection_id);
    try {
      await reviewFieldCollectionOnBackend({
        collectionId: col.collection_id,
        decision: 'REJECT',
        rejection_reason: rejectReason.trim(),
      });
      setNotice(`Rejected collection ${col.collection_id}.`);
      setRejectingId(null);
      setRejectReason('');
      onVerified?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reject collection.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRequestCorrection = async (col: FieldCollection) => {
    if (correctionNote.trim().length < 3) {
      setError('Provide a correction note (minimum 3 characters).');
      return;
    }
    setError(null);
    setNotice(null);
    setBusyId(col.collection_id);
    try {
      await reviewFieldCollectionOnBackend({
        collectionId: col.collection_id,
        decision: 'REQUEST_CORRECTION',
        correction_note: correctionNote.trim(),
      });
      setNotice(`Requested correction on collection ${col.collection_id}. Agent can now resubmit corrected details.`);
      setCorrectingId(null);
      setCorrectionNote('');
      onVerified?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to request correction.');
    } finally {
      setBusyId(null);
    }
  };

  const handlePreviewProof = async (proofPath: string) => {
    setError(null);
    const url = await fetchAuthenticatedBlobUrl(`/api/platform/proof-file?path=${encodeURIComponent(proofPath)}`);
    if (!url) {
      setError('Could not load proof file.');
      return;
    }
    setProofPreviewUrl(url);
  };

  const fmt = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Field Collections & Reconciliation</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Pending collections never reduce retailer outstanding balances. Only verified entries
            write an idempotent record to the official payments ledger.
          </p>
        </div>
        <button
          type="button"
          onClick={() => exportFieldCollectionsToExcel(filtered)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 self-start"
        >
          <Download className="w-3.5 h-3.5" />
          Export Excel
        </button>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">Verified Today</div>
          <div className="text-lg font-bold text-slate-900 mt-1 tabular-nums">{fmt(summary.todayTotal)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">Verified This Month</div>
          <div className="text-lg font-bold text-emerald-700 mt-1 tabular-nums">{fmt(summary.monthTotal)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">Pending Reconciliation</div>
          <div className="text-lg font-bold text-amber-700 mt-1 tabular-nums">{fmt(summary.pendingAmount)}</div>
          <div className="text-[10px] text-slate-500">{summary.pendingCount} entries</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">Total Verified</div>
          <div className="text-lg font-bold text-emerald-700 mt-1 tabular-nums">{fmt(summary.verifiedAmount)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">Cash Verified</div>
          <div className="text-lg font-bold text-slate-900 mt-1 tabular-nums">{fmt(summary.cashTotal)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">Digital Verified</div>
          <div className="text-lg font-bold text-blue-700 mt-1 tabular-nums">{fmt(summary.digitalTotal)}</div>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">{error}</div>
      )}
      {notice && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">{notice}</div>
      )}

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 grid sm:grid-cols-3 gap-3">
        <input
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder="Search agent, retailer, ref..."
          className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
        >
          <option value="ALL">All Statuses</option>
          <option value="PENDING_RECONCILIATION">Pending Approval</option>
          <option value="CORRECTION_REQUESTED">Correction Requested</option>
          <option value="VERIFIED">Verified</option>
          <option value="REJECTED">Rejected</option>
        </select>
        <select
          value={modeFilter}
          onChange={(e) => setModeFilter(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
        >
          <option value="ALL">All Modes</option>
          <option value="CASH">Cash</option>
          <option value="UPI">UPI</option>
          <option value="BANK_TRANSFER">Bank Transfer</option>
          <option value="CHEQUE">Cheque</option>
          <option value="OTHER">Other</option>
        </select>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-3.5 py-3">Date</th>
                {showDistributorColumn && <th className="px-3.5 py-3">Distributor</th>}
                <th className="px-3.5 py-3">Agent</th>
                <th className="px-3.5 py-3">Retailer</th>
                <th className="px-3.5 py-3 text-right">Amount</th>
                <th className="px-3.5 py-3">Mode</th>
                <th className="px-3.5 py-3">Proof / Ref</th>
                <th className="px-3.5 py-3">Status</th>
                <th className="px-3.5 py-3">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={showDistributorColumn ? 9 : 8} className="px-4 py-10 text-center text-slate-500">
                    No field collections found.
                  </td>
                </tr>
              ) : (
                filtered.map((col) => (
                  <tr key={col.collection_id} className="hover:bg-slate-50">
                    <td className="px-3.5 py-3 whitespace-nowrap text-slate-600">
                      {col.collection_date}
                      <div className="text-[10px] text-slate-400">
                        {formatFirestoreTimestamp(col.submitted_at)}
                      </div>
                    </td>
                    {showDistributorColumn && (
                      <td className="px-3.5 py-3 text-slate-700 whitespace-nowrap">
                        {col.distributor_name || col.distributor_id}
                      </td>
                    )}
                    <td className="px-3.5 py-3 font-medium text-slate-900 whitespace-nowrap">
                      {col.agent_name || col.agent_id}
                    </td>
                    <td className="px-3.5 py-3 text-slate-800 whitespace-nowrap">
                      <div>{col.retailer_name || col.retailer_id}</div>
                      {col.proposed_allocations && col.proposed_allocations.length > 0 && (
                        <div className="text-[10px] text-indigo-700 font-mono mt-0.5 max-w-[200px] truncate">
                          Bills: {col.proposed_allocations.map((pa) => pa.invoice_number || pa.invoice_id).join(', ')}
                        </div>
                      )}
                    </td>
                    <td className="px-3.5 py-3 text-right font-semibold tabular-nums whitespace-nowrap">
                      {fmt(col.amount)}
                    </td>
                    <td className="px-3.5 py-3 text-slate-600 whitespace-nowrap">
                      {col.payment_mode.replace('_', ' ')}
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap">
                      <div className="text-slate-700">{col.transaction_reference || '—'}</div>
                      {col.proof_path && (
                        <button
                          type="button"
                          onClick={() => handlePreviewProof(col.proof_path!)}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:underline mt-0.5"
                        >
                          <Eye className="w-3 h-3" />
                          View Proof
                        </button>
                      )}
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap">
                      {col.status === 'VERIFIED' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border bg-emerald-50 text-emerald-800 border-emerald-200 font-semibold text-[11px]">
                          <CheckCircle2 className="w-3 h-3" />
                          Verified
                        </span>
                      ) : col.status === 'REJECTED' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border bg-red-50 text-red-800 border-red-200 font-semibold text-[11px]">
                          <XCircle className="w-3 h-3" />
                          Rejected
                        </span>
                      ) : col.status === 'CORRECTION_REQUESTED' ? (
                        <span className="inline-flex px-2 py-0.5 rounded-md border bg-orange-50 text-orange-800 border-orange-200 font-semibold text-[11px]">
                          Correction Requested
                        </span>
                      ) : (
                        <span className="inline-flex px-2 py-0.5 rounded-md border bg-amber-50 text-amber-800 border-amber-200 font-semibold text-[11px]">
                          Pending
                        </span>
                      )}
                      {col.ledger_payment_id && (
                        <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                          {col.ledger_payment_id}
                        </div>
                      )}
                      {col.rejection_reason && (
                        <div className="text-[10px] text-red-700 mt-0.5 max-w-[180px] truncate" title={col.rejection_reason}>
                          {col.rejection_reason}
                        </div>
                      )}
                      {col.correction_note && (
                        <div className="text-[10px] text-orange-700 mt-0.5 max-w-[180px] truncate" title={col.correction_note}>
                          Note: {col.correction_note}
                        </div>
                      )}
                      {col.resubmitted_from_collection_id && (
                        <div className="text-[10px] text-indigo-700 mt-0.5">
                          Resubmission of {col.resubmitted_from_collection_id.slice(-6)}
                        </div>
                      )}
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap">
                      {col.status === 'PENDING_RECONCILIATION' || col.status === 'CORRECTION_REQUESTED' ? (
                        rejectingId === col.collection_id ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                              placeholder="Rejection reason"
                              className="w-32 px-2 py-1 text-[11px] border border-slate-300 rounded"
                            />
                            <button
                              type="button"
                              disabled={busyId === col.collection_id}
                              onClick={() => handleReject(col)}
                              className="px-2 py-1 text-[11px] font-semibold text-white bg-red-700 rounded hover:bg-red-800"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRejectingId(null);
                                setRejectReason('');
                              }}
                              className="px-2 py-1 text-[11px] text-slate-600"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : correctingId === col.collection_id ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={correctionNote}
                              onChange={(e) => setCorrectionNote(e.target.value)}
                              placeholder="What needs fixing?"
                              className="w-36 px-2 py-1 text-[11px] border border-orange-300 rounded"
                            />
                            <button
                              type="button"
                              disabled={busyId === col.collection_id}
                              onClick={() => handleRequestCorrection(col)}
                              className="px-2 py-1 text-[11px] font-semibold text-white bg-orange-600 rounded hover:bg-orange-700"
                            >
                              Send
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setCorrectingId(null);
                                setCorrectionNote('');
                              }}
                              className="px-2 py-1 text-[11px] text-slate-600"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <button
                              type="button"
                              disabled={busyId === col.collection_id}
                              onClick={() => void openVerifyModal(col)}
                              className="px-2.5 py-1 text-[11px] font-semibold text-white bg-emerald-700 rounded-md hover:bg-emerald-800 disabled:opacity-50"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              disabled={busyId === col.collection_id}
                              onClick={() => {
                                setRejectingId(null);
                                setCorrectingId(col.collection_id);
                              }}
                              className="px-2.5 py-1 text-[11px] font-semibold text-orange-800 bg-orange-50 border border-orange-200 rounded-md hover:bg-orange-100"
                            >
                              Request Fix
                            </button>
                            <button
                              type="button"
                              disabled={busyId === col.collection_id}
                              onClick={() => {
                                setCorrectingId(null);
                                setRejectingId(col.collection_id);
                              }}
                              className="px-2.5 py-1 text-[11px] font-semibold text-red-700 bg-white border border-red-200 rounded-md hover:bg-red-50"
                            >
                              Reject
                            </button>
                          </div>
                        )
                      ) : (
                        <span className="text-slate-400">Reconciled</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {verifyingCol && (
        <div
          className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4"
          onClick={() => setVerifyingCol(null)}
        >
          <div
            className="bg-white rounded-xl border border-slate-200 max-w-lg w-full shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Verify &amp; Allocate Collection
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {verifyingCol.retailer_name || verifyingCol.retailer_id} · {fmt(verifyingCol.amount)} ({verifyingCol.payment_mode.replace('_', ' ')})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setVerifyingCol(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
              {verifyingCol.proposed_allocations && verifyingCol.proposed_allocations.length > 0 && (
                <div className="bg-indigo-50/60 border border-indigo-200 rounded-lg px-3 py-2 text-xs text-indigo-900">
                  <span className="font-semibold">Agent Proposed Bills:</span>{' '}
                  {verifyingCol.proposed_allocations
                    .map((pa) => `${pa.invoice_number || pa.invoice_id} (${fmt(pa.amount)})`)
                    .join(', ')}
                </div>
              )}

              <div>
                <div className="text-xs font-semibold text-slate-800 mb-2">Allocation Method</div>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'OLDEST_FIRST', label: 'Oldest Bills (FIFO)' },
                      { id: 'MANUAL', label: 'Manual Split' },
                      { id: 'UNALLOCATED', label: 'Unallocated' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setVerifyPolicy(opt.id)}
                      className={`px-2.5 py-2 text-xs font-medium rounded-lg border text-center ${
                        verifyPolicy === opt.id
                          ? 'bg-emerald-50 border-emerald-600 text-emerald-900'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {loadingVerifyBills ? (
                <div className="py-4 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-700" />
                  Loading retailer open invoices…
                </div>
              ) : verifyPolicy === 'MANUAL' ? (
                verifyOpenInvoices.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No open invoices found. Switch to Unallocated to record as advance credit.
                  </p>
                ) : (
                  <div className="max-h-48 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                    {verifyOpenInvoices.map((inv) => (
                      <div key={inv.invoice_id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                        <div>
                          <div className="font-medium text-slate-900">{inv.invoice_number}</div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            {inv.invoice_date || '—'} · Due {fmt(inv.remaining_balance)}
                          </div>
                        </div>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          max={inv.remaining_balance}
                          placeholder="0.00"
                          value={verifyManual[inv.invoice_id] || ''}
                          onChange={(e) =>
                            setVerifyManual((prev) => ({ ...prev, [inv.invoice_id]: e.target.value }))
                          }
                          className="w-24 px-2 py-1 text-right tabular-nums border border-slate-300 rounded"
                        />
                      </div>
                    ))}
                  </div>
                )
              ) : null}

              {!loadingVerifyBills && verifyPlanPreview && (
                <div
                  className={`rounded-lg px-3 py-2.5 text-xs border ${
                    verifyPlanPreview.ok
                      ? 'bg-slate-50 border-slate-200 text-slate-700'
                      : 'bg-rose-50 border-rose-200 text-rose-800'
                  }`}
                >
                  {!verifyPlanPreview.ok ? (
                    <span>{verifyPlanPreview.error}</span>
                  ) : (
                    <div className="space-y-1">
                      <div className="font-semibold text-slate-900">Ledger Allocation Preview</div>
                      {verifyPlanPreview.allocations.map((line) => (
                        <div key={line.invoice_id} className="flex justify-between tabular-nums">
                          <span>{line.invoice_number}</span>
                          <span>
                            {fmt(line.allocated_amount)} (new bal {fmt(line.new_remaining)})
                          </span>
                        </div>
                      ))}
                      {verifyPlanPreview.unallocated_amount > 0.01 && (
                        <div className="flex justify-between tabular-nums text-indigo-700 font-medium pt-1 border-t border-slate-200">
                          <span>Unallocated / Advance</span>
                          <span>{fmt(verifyPlanPreview.unallocated_amount)}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setVerifyingCol(null)}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  busyId === verifyingCol.collection_id ||
                  loadingVerifyBills ||
                  Boolean(verifyPlanPreview && !verifyPlanPreview.ok)
                }
                onClick={() => void handleConfirmVerify()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
              >
                {busyId === verifyingCol.collection_id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Confirm &amp; Post to Ledger
              </button>
            </div>
          </div>
        </div>
      )}

      {proofPreviewUrl && (
        <div
          className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4"
          onClick={() => {
            URL.revokeObjectURL(proofPreviewUrl);
            setProofPreviewUrl(null);
          }}
        >
          <div
            className="bg-white rounded-xl p-4 max-w-2xl w-full max-h-[85vh] overflow-auto space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-sm text-slate-900">Collection Receipt Proof</h3>
              <button
                type="button"
                onClick={() => {
                  URL.revokeObjectURL(proofPreviewUrl);
                  setProofPreviewUrl(null);
                }}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900"
              >
                Close
              </button>
            </div>
            <img src={proofPreviewUrl} alt="Collection receipt proof" className="w-full rounded-lg border border-slate-200" />
          </div>
        </div>
      )}
    </div>
  );
}
