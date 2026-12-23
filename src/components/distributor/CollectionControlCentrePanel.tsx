import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  CheckCircle2,
  Download,
  Loader2,
  MapPin,
  RefreshCw,
  Search,
  Users,
  X,
} from 'lucide-react';
import type { FieldAgent, FieldCollection } from '../../types/domain';
import {
  assignInvoiceCollectionOnBackend,
  fetchCollectionControlCentre,
  type CollectionControlCentreResponse,
} from '../../services/apiClient';
import { exportCollectionControlCentreToExcel } from '../../services/firestoreService';
import type { InvoiceCollectionControlRow } from '../../utils/territoryCollectionEngine';
import { FieldCollectionsPanel } from './FieldCollectionsPanel';

interface Props {
  agents: FieldAgent[];
  liveCollections: FieldCollection[];
  onOpenRetailerStatement?: (retailerId: string) => void;
  onDataMutated?: () => void;
}

type ControlTab = 'agents' | 'invoices' | 'retailers' | 'areas' | 'approvals';

export function CollectionControlCentrePanel({
  agents,
  liveCollections,
  onOpenRetailerStatement,
  onDataMutated,
}: Props) {
  const [activeTab, setActiveTab] = useState<ControlTab>('agents');
  const [report, setReport] = useState<CollectionControlCentreResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [agentFilter, setAgentFilter] = useState('ALL');
  const [districtFilter, setDistrictFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');

  // Reassign Invoice Modal
  const [reassignInvoice, setReassignInvoice] = useState<InvoiceCollectionControlRow | null>(null);
  const [targetAgentId, setTargetAgentId] = useState('');
  const [reassignBusy, setReassignBusy] = useState(false);

  const activeAgents = useMemo(() => agents.filter((a) => a.status === 'active'), [agents]);

  const loadControlCentre = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchCollectionControlCentre();
      setReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Collection Control Centre.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadControlCentre();
  }, [liveCollections.length]);

  const districts = useMemo(() => {
    if (!report) return [];
    return Array.from(
      new Set(report.retailer_wise.map((r) => r.district).filter((d) => Boolean(d))),
    ).sort();
  }, [report]);

  const filteredAgents = useMemo(() => {
    if (!report) return [];
    const q = search.trim().toLowerCase();
    return report.agent_wise.filter((a) => {
      if (agentFilter !== 'ALL' && a.agent_id !== agentFilter) return false;
      if (q) {
        const hay = `${a.agent_name} ${a.mobile} ${a.territories_label}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [report, search, agentFilter]);

  const filteredInvoices = useMemo(() => {
    if (!report) return [];
    const q = search.trim().toLowerCase();
    return report.invoice_wise.filter((inv) => {
      if (agentFilter !== 'ALL' && inv.assigned_agent_id !== agentFilter) return false;
      if (districtFilter !== 'ALL' && inv.retailer_district !== districtFilter) return false;
      if (statusFilter !== 'ALL' && inv.collection_status !== statusFilter && inv.ar_status !== statusFilter) {
        return false;
      }
      if (q) {
        const hay = `${inv.invoice_number} ${inv.retailer_name} ${inv.assigned_agent_name || ''} ${inv.retailer_district} ${inv.retailer_pincode}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [report, search, agentFilter, districtFilter, statusFilter]);

  const filteredRetailers = useMemo(() => {
    if (!report) return [];
    const q = search.trim().toLowerCase();
    return report.retailer_wise.filter((r) => {
      if (agentFilter !== 'ALL' && r.assigned_agent_id !== agentFilter) return false;
      if (districtFilter !== 'ALL' && r.district !== districtFilter) return false;
      if (statusFilter === 'UNASSIGNED' && r.assigned_agent_id) return false;
      if (statusFilter === 'OVERDUE' && r.overdue_amount <= 0.01) return false;
      if (q) {
        const hay = `${r.retailer_name} ${r.retailer_id} ${r.mobile} ${r.district} ${r.pincode} ${r.assigned_agent_name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [report, search, agentFilter, districtFilter, statusFilter]);

  const filteredAreas = useMemo(() => {
    if (!report) return [];
    const q = search.trim().toLowerCase();
    return report.area_wise.filter((a) => {
      if (agentFilter !== 'ALL' && a.assigned_agent_id !== agentFilter) return false;
      if (districtFilter !== 'ALL' && a.district !== districtFilter) return false;
      if (q) {
        const hay = `${a.district} ${a.area_or_pincode} ${a.assigned_agent_name}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [report, search, agentFilter, districtFilter]);

  const handleConfirmReassign = async () => {
    if (!reassignInvoice || !targetAgentId) return;
    setReassignBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await assignInvoiceCollectionOnBackend({
        field_agent_id: targetAgentId,
        invoice_ids: [reassignInvoice.invoice_id],
      });
      if (res.assigned_count === 0 && res.skipped.length > 0) {
        setError(res.skipped[0].reason);
      } else {
        setNotice(
          `Invoice ${reassignInvoice.invoice_number} assigned to selected agent. Previous assignment history preserved.`,
        );
        setReassignInvoice(null);
        setTargetAgentId('');
        onDataMutated?.();
        await loadControlCentre();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reassign invoice.');
    } finally {
      setReassignBusy(false);
    }
  };

  const fmt = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  const k = report?.kpis;
  const effectiveCollections = liveCollections.length > 0 ? liveCollections : report?.collections || [];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Collection Control Centre</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Live invoice-wise, retailer-wise, area-wise, and field agent collection oversight backed
            by verified payments and real-time approval reconciliation.
          </p>
        </div>
        <div className="flex items-center gap-2 self-start">
          {report && (
            <button
              type="button"
              onClick={() => exportCollectionControlCentreToExcel(report, effectiveCollections)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              <Download className="w-3.5 h-3.5" />
              Export Excel
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadControlCentre()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* 7 KPI Cards (Module 8) */}
      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">Total Outstanding</div>
          <div className="text-base font-bold text-slate-900 mt-1 tabular-nums">
            {k ? fmt(k.total_retailer_outstanding) : '—'}
          </div>
        </div>
        <div className="bg-white border border-rose-200 rounded-xl p-3.5">
          <div className="text-[11px] text-rose-700">Total Overdue</div>
          <div className="text-base font-bold text-rose-700 mt-1 tabular-nums">
            {k ? fmt(k.total_overdue_outstanding) : '—'}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">Assigned to Agents</div>
          <div className="text-base font-bold text-indigo-700 mt-1 tabular-nums">
            {k ? fmt(k.amount_assigned_to_agents) : '—'}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">Submitted by Agents</div>
          <div className="text-base font-bold text-slate-900 mt-1 tabular-nums">
            {k ? fmt(k.amount_submitted_by_agents) : '—'}
          </div>
        </div>
        <div className="bg-white border border-amber-200 rounded-xl p-3.5">
          <div className="text-[11px] text-amber-800">Pending Approval</div>
          <div className="text-base font-bold text-amber-700 mt-1 tabular-nums">
            {k ? fmt(k.amount_pending_approval) : '—'}
          </div>
          {k && <div className="text-[10px] text-amber-700">{k.pending_approval_count} awaiting</div>}
        </div>
        <div className="bg-white border border-emerald-200 rounded-xl p-3.5">
          <div className="text-[11px] text-emerald-700">Approved Today</div>
          <div className="text-base font-bold text-emerald-700 mt-1 tabular-nums">
            {k ? fmt(k.approved_collections_today) : '—'}
          </div>
        </div>
        <div className="bg-white border border-emerald-200 rounded-xl p-3.5">
          <div className="text-[11px] text-emerald-700">Approved This Month</div>
          <div className="text-base font-bold text-emerald-800 mt-1 tabular-nums">
            {k ? fmt(k.approved_collections_this_month) : '—'}
          </div>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">{error}</div>
      )}
      {notice && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700" />
          <span>{notice}</span>
        </div>
      )}

      {/* 5 Section Tabs */}
      <div className="flex items-center gap-1.5 border-b border-slate-200 overflow-x-auto pb-2">
        {(
          [
            { id: 'agents', label: `A. Agent Performance (${report?.agent_wise.length ?? 0})` },
            { id: 'invoices', label: `B. Invoice-Wise (${report?.invoice_wise.length ?? 0})` },
            { id: 'retailers', label: `C. Retailer Outstanding (${report?.retailer_wise.length ?? 0})` },
            { id: 'areas', label: `D. Area-Wise Report (${report?.area_wise.length ?? 0})` },
            {
              id: 'approvals',
              label: `E. Approval Queue (${
                effectiveCollections.filter(
                  (c) => c.status === 'PENDING_RECONCILIATION' || c.status === 'CORRECTION_REQUESTED',
                ).length
              })`,
            },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
              activeTab === tab.id
                ? 'bg-slate-900 text-white'
                : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Filter Bar (for tabs A–D; Tab E has its own filters) */}
      {activeTab !== 'approvals' && (
        <div className="bg-white border border-slate-200 rounded-xl p-3 grid sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search invoice, retailer, agent, PIN…"
              className="w-full pl-8 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
            />
          </div>
          <select
            value={agentFilter}
            onChange={(e) => setAgentFilter(e.target.value)}
            className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
          >
            <option value="ALL">All Field Agents</option>
            {agents.map((a) => (
              <option key={a.agent_id} value={a.agent_id}>
                {a.name}
              </option>
            ))}
          </select>
          <select
            value={districtFilter}
            onChange={(e) => setDistrictFilter(e.target.value)}
            className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
          >
            <option value="ALL">All Districts</option>
            {districts.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
          >
            <option value="ALL">All Statuses</option>
            <option value="OVERDUE">Overdue</option>
            <option value="ASSIGNED">Assigned</option>
            <option value="PARTIALLY_COLLECTED">Partially Collected</option>
            <option value="COLLECTED">Collected / Paid</option>
            <option value="UNASSIGNED">Unassigned</option>
          </select>
        </div>
      )}

      {loading && !report ? (
        <div className="py-12 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-emerald-700" />
          Loading real-time collection metrics…
        </div>
      ) : activeTab === 'agents' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-3.5 py-3">Field Agent</th>
                  <th className="px-3.5 py-3">Territories</th>
                  <th className="px-3.5 py-3 text-right">Retailers (Visited / Pending)</th>
                  <th className="px-3.5 py-3 text-right">Open Bills</th>
                  <th className="px-3.5 py-3 text-right">Outstanding Assigned</th>
                  <th className="px-3.5 py-3 text-right">Submitted</th>
                  <th className="px-3.5 py-3 text-right">Pending Approval</th>
                  <th className="px-3.5 py-3 text-right">Approved</th>
                  <th className="px-3.5 py-3 text-right">Rejected</th>
                  <th className="px-3.5 py-3 text-right">Efficiency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredAgents.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-4 py-10 text-center text-slate-500">
                      <Users className="w-5 h-5 mx-auto mb-1 text-slate-400" />
                      No field agents match the selected filter.
                    </td>
                  </tr>
                ) : (
                  filteredAgents.map((a) => (
                    <tr key={a.agent_id} className="hover:bg-slate-50">
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <div className="font-semibold text-slate-900">{a.agent_name}</div>
                        <div className="text-[10px] text-slate-500">{a.mobile} · {a.status}</div>
                      </td>
                      <td className="px-3.5 py-3 text-slate-700 max-w-[220px]">
                        <div className="truncate" title={a.territories_label}>{a.territories_label}</div>
                      </td>
                      <td className="px-3.5 py-3 text-right tabular-nums whitespace-nowrap">
                        <span className="font-semibold text-slate-900">{a.assigned_retailers}</span>
                        <span className="text-[10px] text-slate-500 ml-1">
                          ({a.retailers_visited} / {a.retailers_not_visited})
                        </span>
                      </td>
                      <td className="px-3.5 py-3 text-right tabular-nums">{a.assigned_invoice_count}</td>
                      <td className="px-3.5 py-3 text-right font-semibold tabular-nums text-slate-900">
                        {fmt(a.total_outstanding_assigned)}
                      </td>
                      <td className="px-3.5 py-3 text-right tabular-nums text-slate-700">
                        {fmt(a.amount_submitted)}
                      </td>
                      <td className="px-3.5 py-3 text-right tabular-nums text-amber-700 font-medium">
                        {fmt(a.amount_pending_approval)}
                      </td>
                      <td className="px-3.5 py-3 text-right tabular-nums text-emerald-700 font-semibold">
                        {fmt(a.amount_approved)}
                      </td>
                      <td className="px-3.5 py-3 text-right tabular-nums text-rose-700">
                        {fmt(a.amount_rejected)}
                      </td>
                      <td className="px-3.5 py-3 text-right tabular-nums font-bold">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md text-[11px] ${
                            a.collection_efficiency_pct >= 60
                              ? 'bg-emerald-50 text-emerald-800'
                              : a.collection_efficiency_pct >= 25
                                ? 'bg-amber-50 text-amber-800'
                                : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {a.collection_efficiency_pct.toFixed(1)}%
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : activeTab === 'invoices' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-3.5 py-3">Invoice</th>
                  <th className="px-3.5 py-3">Retailer</th>
                  <th className="px-3.5 py-3">Assigned Agent</th>
                  <th className="px-3.5 py-3 text-right">Bill Amount</th>
                  <th className="px-3.5 py-3 text-right">Paid</th>
                  <th className="px-3.5 py-3 text-right">Outstanding</th>
                  <th className="px-3.5 py-3 text-right">Pending Submit</th>
                  <th className="px-3.5 py-3">Status</th>
                  <th className="px-3.5 py-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredInvoices.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-10 text-center text-slate-500">
                      No invoices match the selected filters.
                    </td>
                  </tr>
                ) : (
                  filteredInvoices.map((inv) => (
                    <tr key={inv.invoice_id} className="hover:bg-slate-50">
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <div className="font-semibold text-slate-900">{inv.invoice_number}</div>
                        <div className="text-[10px] text-slate-500">
                          {inv.invoice_date || '—'} · {inv.age_days}d old
                          {inv.due_date ? ` · Due ${inv.due_date}` : ''}
                        </div>
                      </td>
                      <td className="px-3.5 py-3">
                        <div className="font-medium text-slate-900">{inv.retailer_name}</div>
                        <div className="text-[10px] text-slate-500">
                          {inv.retailer_district} {inv.retailer_pincode ? `· ${inv.retailer_pincode}` : ''}
                        </div>
                      </td>
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        {inv.assigned_agent_name ? (
                          <span className="font-medium text-slate-800">{inv.assigned_agent_name}</span>
                        ) : (
                          <span className="text-amber-700 font-medium">Unassigned</span>
                        )}
                      </td>
                      <td className="px-3.5 py-3 text-right tabular-nums">{fmt(inv.invoice_amount)}</td>
                      <td className="px-3.5 py-3 text-right tabular-nums text-emerald-700">{fmt(inv.paid_amount)}</td>
                      <td className="px-3.5 py-3 text-right tabular-nums font-semibold text-slate-900">
                        {fmt(inv.outstanding_amount)}
                      </td>
                      <td className="px-3.5 py-3 text-right tabular-nums text-amber-700">
                        {inv.pending_agent_submission > 0 ? fmt(inv.pending_agent_submission) : '—'}
                      </td>
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-semibold ${
                            inv.collection_status === 'COLLECTED'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : inv.is_overdue
                                ? 'bg-rose-50 text-rose-800 border-rose-200'
                                : inv.collection_status === 'PARTIALLY_COLLECTED'
                                  ? 'bg-blue-50 text-blue-800 border-blue-200'
                                  : inv.collection_status === 'UNASSIGNED'
                                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                                    : 'bg-slate-100 text-slate-700 border-slate-200'
                          }`}
                        >
                          {inv.is_overdue && inv.outstanding_amount > 0.01 ? 'OVERDUE' : inv.collection_status}
                        </span>
                      </td>
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        {inv.outstanding_amount > 0.01 ? (
                          <button
                            type="button"
                            onClick={() => {
                              setReassignInvoice(inv);
                              setTargetAgentId(inv.assigned_agent_id || '');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                          >
                            <ArrowRightLeft className="w-3 h-3" />
                            {inv.assigned_agent_id ? 'Reassign' : 'Assign'}
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-400">Settled</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : activeTab === 'retailers' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-3.5 py-3">Retailer</th>
                  <th className="px-3.5 py-3">District / PIN</th>
                  <th className="px-3.5 py-3 text-right">Billed</th>
                  <th className="px-3.5 py-3 text-right">Paid</th>
                  <th className="px-3.5 py-3 text-right">Outstanding</th>
                  <th className="px-3.5 py-3 text-right">Overdue</th>
                  <th className="px-3.5 py-3">Assigned Agent</th>
                  {onOpenRetailerStatement && <th className="px-3.5 py-3">Statement</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredRetailers.length === 0 ? (
                  <tr>
                    <td colSpan={onOpenRetailerStatement ? 8 : 7} className="px-4 py-10 text-center text-slate-500">
                      No retailers match the selected filters.
                    </td>
                  </tr>
                ) : (
                  filteredRetailers.map((r) => (
                    <tr key={r.retailer_id} className="hover:bg-slate-50">
                      <td className="px-3.5 py-3">
                        <div className="font-semibold text-slate-900">{r.retailer_name}</div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          {r.retailer_id} {r.mobile ? `· ${r.mobile}` : ''}
                        </div>
                      </td>
                      <td className="px-3.5 py-3 text-slate-700">
                        {r.district} {r.pincode ? `· ${r.pincode}` : ''}
                      </td>
                      <td className="px-3.5 py-3 text-right tabular-nums">{fmt(r.total_billed)}</td>
                      <td className="px-3.5 py-3 text-right tabular-nums text-emerald-700">{fmt(r.total_paid)}</td>
                      <td className="px-3.5 py-3 text-right tabular-nums font-semibold text-slate-900">
                        {fmt(r.total_outstanding)}
                      </td>
                      <td className="px-3.5 py-3 text-right tabular-nums text-rose-700 font-medium">
                        {r.overdue_amount > 0 ? fmt(r.overdue_amount) : '—'}
                      </td>
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        {r.assigned_agent_name ? (
                          <div>
                            <div className="font-medium text-slate-900">{r.assigned_agent_name}</div>
                            <div className="text-[10px] text-slate-500">
                              {r.assignment_source === 'AUTO_TERRITORY' ? 'Auto-Territory' : 'Manual'}
                            </div>
                          </div>
                        ) : (
                          <span className="text-amber-700 font-semibold">Unassigned</span>
                        )}
                      </td>
                      {onOpenRetailerStatement && (
                        <td className="px-3.5 py-3 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => onOpenRetailerStatement(r.retailer_id)}
                            className="px-2.5 py-1 text-[11px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100"
                          >
                            View Ledger
                          </button>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : activeTab === 'areas' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">District</th>
                  <th className="px-4 py-3">Area / PIN</th>
                  <th className="px-4 py-3">Assigned Agent</th>
                  <th className="px-4 py-3 text-right">Retailers</th>
                  <th className="px-4 py-3 text-right">Total Outstanding</th>
                  <th className="px-4 py-3 text-right">Approved Collected</th>
                  <th className="px-4 py-3 text-right">Pending Approval</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredAreas.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                      <MapPin className="w-5 h-5 mx-auto mb-1 text-slate-400" />
                      No area-wise records match the selected filter.
                    </td>
                  </tr>
                ) : (
                  filteredAreas.map((ar) => (
                    <tr key={ar.area_key} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-semibold text-slate-900">{ar.district}</td>
                      <td className="px-4 py-3 font-mono text-slate-700">{ar.area_or_pincode}</td>
                      <td className="px-4 py-3 text-slate-800">{ar.assigned_agent_name}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{ar.retailer_count}</td>
                      <td className="px-4 py-3 text-right tabular-nums font-semibold text-slate-900">
                        {fmt(ar.total_outstanding)}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-emerald-700 font-semibold">
                        {fmt(ar.total_collected_approved)}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-amber-700">
                        {fmt(ar.pending_collections)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <FieldCollectionsPanel
          collections={effectiveCollections}
          onVerified={() => {
            onDataMutated?.();
            void loadControlCentre();
          }}
        />
      )}

      {/* Invoice Reassignment Modal */}
      {reassignInvoice && (
        <div
          className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4"
          onClick={() => setReassignInvoice(null)}
        >
          <div
            className="bg-white rounded-xl border border-slate-200 max-w-md w-full shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Assign / Reassign Invoice Task</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {reassignInvoice.invoice_number} · {reassignInvoice.retailer_name} ({fmt(reassignInvoice.outstanding_amount)} due)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReassignInvoice(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-xs text-slate-600">
                Select an active field agent. Reassigning preserves the prior agent&apos;s assignment record as <span className="font-mono">REASSIGNED</span> in Firestore history.
              </p>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Target Field Agent</label>
                <select
                  value={targetAgentId}
                  onChange={(e) => setTargetAgentId(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="">Choose active agent…</option>
                  {activeAgents.map((a) => (
                    <option key={a.agent_id} value={a.agent_id}>
                      {a.name} ({a.mobile})
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setReassignInvoice(null)}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={reassignBusy || !targetAgentId}
                onClick={() => void handleConfirmReassign()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
              >
                {reassignBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Save Assignment
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
