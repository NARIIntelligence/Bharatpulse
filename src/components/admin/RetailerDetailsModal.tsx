import React, { useEffect, useState } from 'react';
import { GitMerge, Store, Truck, X } from 'lucide-react';
import type { DistributorRetailerMapping, Invoice, Retailer } from '../../types/domain';
import {
  fetchAdminRetailerDetails,
  mergeDuplicateRetailersOnBackend,
} from '../../services/apiClient';
import { formatINR } from '../../utils/invoiceLogic';

interface Props {
  retailerId: string;
  allRetailers: Retailer[];
  onClose: () => void;
  onMerged: (msg: string) => void;
}

export function RetailerDetailsModal({ retailerId, allRetailers, onClose, onMerged }: Props) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retailer, setRetailer] = useState<Retailer | null>(null);
  const [mappings, setMappings] = useState<DistributorRetailerMapping[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);

  const [showMerge, setShowMerge] = useState(false);
  const [targetId, setTargetId] = useState('');
  const [mergeReason, setMergeReason] = useState('');
  const [merging, setMerging] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    fetchAdminRetailerDetails(retailerId)
      .then((res) => {
        if (!active) return;
        setRetailer(res.retailer);
        setMappings(res.mappings);
        setInvoices(res.invoices);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load retailer details.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [retailerId]);

  const mergeCandidates = allRetailers.filter(
    (r) => r.retailer_id !== retailerId && r.status === 'active' && !r.merged_into_retailer_id,
  );

  const handleMerge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetId) {
      setError('Select a target retailer account to merge into.');
      return;
    }
    if (mergeReason.trim().length < 3) {
      setError('Enter an audit reason for merging these records.');
      return;
    }
    setMerging(true);
    setError(null);
    try {
      const res = await mergeDuplicateRetailersOnBackend({
        source_retailer_id: retailerId,
        target_retailer_id: targetId,
        reason: mergeReason.trim(),
      });
      onMerged(
        `Merged ${res.source_retailer_id} into ${res.target_retailer_id} (${res.mappings_upserted} mappings synced, ${res.invoices_repointed} invoices repointed, Audit: ${res.audit_log_id}).`,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Merge failed.');
    } finally {
      setMerging(false);
    }
  };

  const activeMappings = mappings.filter((m) => m.relationship_status !== 'INACTIVE');

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl border border-slate-200 max-w-5xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-xl">
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Store className="w-4 h-4 text-navy-700 shrink-0" />
              <h2 className="text-base font-bold text-slate-900 truncate">
                {retailer?.shop_name || retailerId}
              </h2>
              <span className="font-mono text-[11px] bg-slate-100 text-slate-700 px-2 py-0.5 rounded border border-slate-200">
                {retailerId}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Full multi-distributor relationship history and cross-distributor invoice log (Admin only).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close retailer details"
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5">
          {error && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
              {error}
            </div>
          )}

          {loading ? (
            <div className="p-8 text-center text-xs text-slate-500">Loading retailer details...</div>
          ) : retailer ? (
            <>
              {/* Profile Summary Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-4 text-xs">
                <div>
                  <p className="text-slate-500">GSTIN</p>
                  <p className="font-mono font-semibold text-slate-900 mt-0.5">{retailer.gstin || '—'}</p>
                </div>
                <div>
                  <p className="text-slate-500">Mobile</p>
                  <p className="font-mono font-semibold text-slate-900 mt-0.5">
                    {retailer.mobile || 'Not provided'}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">City / District / State</p>
                  <p className="font-semibold text-slate-900 mt-0.5">
                    {[retailer.city, retailer.district, retailer.state].filter(Boolean).join(', ') || '—'}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Verification Status</p>
                  <p className="font-semibold mt-0.5 text-amber-800">
                    {retailer.merged_into_retailer_id
                      ? `MERGED → ${retailer.merged_into_retailer_id}`
                      : retailer.registration_status || (retailer.is_provisional ? 'PROVISIONAL' : 'VERIFIED')}
                  </p>
                </div>
                <div className="col-span-2">
                  <p className="text-slate-500">Address &amp; PIN</p>
                  <p className="text-slate-900 mt-0.5">
                    {retailer.address || '—'} {retailer.pincode ? `(${retailer.pincode})` : ''}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Source Invoice</p>
                  <p className="font-mono text-slate-900 mt-0.5 truncate">{retailer.source_invoice_id || 'Manual'}</p>
                </div>
                <div>
                  <p className="text-slate-500">Connected Distributors</p>
                  <p className="font-mono font-bold text-navy-900 mt-0.5">{activeMappings.length}</p>
                </div>
              </div>

              {/* Connected Distributors Table */}
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                  <h3 className="text-xs font-bold text-slate-900 flex items-center gap-2">
                    <Truck className="w-4 h-4 text-navy-700" />
                    Connected Distributors ({mappings.length})
                  </h3>
                  {!retailer.merged_into_retailer_id && mergeCandidates.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowMerge((v) => !v)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-amber-950 bg-amber-100 border border-amber-300 rounded-lg hover:bg-amber-200"
                    >
                      <GitMerge className="w-3.5 h-3.5" />
                      {showMerge ? 'Cancel Merge' : 'Merge Duplicate'}
                    </button>
                  )}
                </div>

                {showMerge && (
                  <form onSubmit={handleMerge} className="p-4 bg-amber-50 border-b border-amber-200 space-y-3 text-xs">
                    <p className="text-amber-950 font-semibold">
                      Audited Merge: Move all distributor mappings &amp; invoice pointers from{' '}
                      <span className="font-mono">{retailerId}</span> into a target retailer. Original distributor
                      invoice ownership is NEVER modified.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <select
                        required
                        value={targetId}
                        onChange={(e) => setTargetId(e.target.value)}
                        className="px-3 py-2 bg-white border border-amber-300 rounded-lg text-xs"
                      >
                        <option value="">Select surviving target retailer...</option>
                        {mergeCandidates.map((c) => (
                          <option key={c.retailer_id} value={c.retailer_id}>
                            {c.shop_name} ({c.retailer_id}) {c.gstin ? `· ${c.gstin}` : ''}
                          </option>
                        ))}
                      </select>
                      <input
                        required
                        value={mergeReason}
                        onChange={(e) => setMergeReason(e.target.value)}
                        placeholder="Audit reason (e.g. Same GSTIN confirmed via Tally export)"
                        className="px-3 py-2 bg-white border border-amber-300 rounded-lg text-xs"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={merging}
                      className="px-4 py-2 text-xs font-semibold text-white bg-amber-800 rounded-lg hover:bg-amber-900 disabled:opacity-50"
                    >
                      {merging ? 'Merging...' : 'Confirm Audited Merge'}
                    </button>
                  </form>
                )}

                {mappings.length === 0 ? (
                  <div className="p-4 text-xs text-slate-500">No distributor mappings recorded yet.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-white text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="py-2.5 px-4 font-semibold">Distributor</th>
                          <th className="py-2.5 px-4 font-semibold">Match Method</th>
                          <th className="py-2.5 px-4 font-semibold">First Invoice</th>
                          <th className="py-2.5 px-4 font-semibold">Last Invoice</th>
                          <th className="py-2.5 px-4 font-semibold text-right">Bills</th>
                          <th className="py-2.5 px-4 font-semibold text-right">Total Value</th>
                          <th className="py-2.5 px-4 font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {mappings.map((m) => (
                          <tr key={m.mapping_id}>
                            <td className="py-2.5 px-4">
                              <p className="font-semibold text-slate-900">{m.distributor_name || m.distributor_id}</p>
                              <p className="font-mono text-[10px] text-slate-500">{m.distributor_id}</p>
                            </td>
                            <td className="py-2.5 px-4 font-mono text-[11px] text-slate-700">
                              {m.mapping_source} ({Math.round((m.mapping_confidence || 0) * 100)}%)
                            </td>
                            <td className="py-2.5 px-4 font-mono text-slate-600">{m.first_invoice_date || '—'}</td>
                            <td className="py-2.5 px-4 font-mono text-slate-600">{m.last_invoice_date || '—'}</td>
                            <td className="py-2.5 px-4 text-right font-mono">{m.total_invoice_count || 0}</td>
                            <td className="py-2.5 px-4 text-right font-mono font-semibold">
                              {formatINR(m.total_invoice_value || 0)}
                            </td>
                            <td className="py-2.5 px-4">
                              <span
                                className={`text-[10px] font-semibold px-2 py-0.5 rounded border ${
                                  m.relationship_status === 'INACTIVE'
                                    ? 'bg-slate-100 text-slate-500 border-slate-200'
                                    : m.relationship_status === 'PROVISIONAL'
                                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                                    : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                }`}
                              >
                                {m.relationship_status}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Invoice Histories Across Distributors */}
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-4 py-3 bg-slate-50 border-b border-slate-200">
                  <h3 className="text-xs font-bold text-slate-900">
                    Associated Invoice History ({invoices.length})
                  </h3>
                </div>
                {invoices.length === 0 ? (
                  <div className="p-4 text-xs text-slate-500">No invoices linked to this retailer yet.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-white text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="py-2.5 px-4 font-semibold">Invoice #</th>
                          <th className="py-2.5 px-4 font-semibold">Distributor</th>
                          <th className="py-2.5 px-4 font-semibold">Date</th>
                          <th className="py-2.5 px-4 font-semibold text-right">Amount</th>
                          <th className="py-2.5 px-4 font-semibold">Match / Mapping</th>
                          <th className="py-2.5 px-4 font-semibold">Payment</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {invoices.map((inv) => (
                          <tr key={inv.invoice_id}>
                            <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">{inv.invoice_number}</td>
                            <td className="py-2.5 px-4 text-slate-700">{inv.distributor_name || inv.distributor_id}</td>
                            <td className="py-2.5 px-4 font-mono text-slate-600">{inv.invoice_date}</td>
                            <td className="py-2.5 px-4 text-right font-mono">{formatINR(inv.invoice_amount)}</td>
                            <td className="py-2.5 px-4 text-[11px] text-slate-600">
                              {inv.mapping_status || inv.retailer_match_method || '—'}
                            </td>
                            <td className="py-2.5 px-4 text-[11px] font-semibold text-slate-700">{inv.payment_status}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
