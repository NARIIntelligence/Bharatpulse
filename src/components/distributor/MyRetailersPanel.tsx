import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  RefreshCw,
  Search,
  Store,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import type { FieldAgent } from '../../types/domain';
import {
  assignRetailersToFieldAgentOnBackend,
  type MappedRetailerSummaryItem,
} from '../../services/apiClient';
import { exportMappedRetailersToExcel } from '../../services/firestoreService';
import { formatINR } from '../../utils/invoiceLogic';

interface Props {
  items: MappedRetailerSummaryItem[];
  agents: FieldAgent[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void | Promise<void>;
  onOpenStatement?: (retailerId: string) => void;
}

export function MyRetailersPanel({
  items,
  agents,
  loading,
  error,
  onRefresh,
  onOpenStatement,
}: Props) {
  const [searchTerm, setSearchTerm] = useState('');
  const [districtFilter, setDistrictFilter] = useState('ALL');
  const [agentFilter, setAgentFilter] = useState('ALL');
  const [assignModalOpen, setAssignModalOpen] = useState(false);

  // Assignment modal state
  const [targetAgentId, setTargetAgentId] = useState('');
  const [modalSearch, setModalSearch] = useState('');
  const [selectedRetailerIds, setSelectedRetailerIds] = useState<string[]>([]);
  const [assigning, setAssigning] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [assignNotice, setAssignNotice] = useState<string | null>(null);

  const activeAgents = useMemo(() => agents.filter((a) => a.status === 'active'), [agents]);

  const districts = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) {
      const d = item.retailer?.district || item.retailer?.city;
      if (d && d.trim()) set.add(d.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [items]);

  const counts = useMemo(() => {
    const total = items.length;
    const assigned = items.filter((i) => Boolean(i.assigned_agent)).length;
    const provisional = items.filter(
      (i) => i.retailer?.is_provisional || i.mapping.relationship_status === 'PROVISIONAL',
    ).length;
    return {
      total,
      assigned,
      unassigned: total - assigned,
      provisional,
    };
  }, [items]);

  const filtered = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return items.filter((item) => {
      const r = item.retailer;
      const m = item.mapping;
      if (districtFilter !== 'ALL') {
        const d = (r?.district || r?.city || '').trim();
        if (d !== districtFilter) return false;
      }
      if (agentFilter === 'UNASSIGNED') {
        if (item.assigned_agent) return false;
      } else if (agentFilter !== 'ALL') {
        if (item.assigned_agent?.fieldAgentId !== agentFilter) return false;
      }
      if (q) {
        const hay = [
          m.retailer_id,
          r?.shop_name || m.retailer_name || '',
          r?.gstin || m.retailer_gstin || '',
          r?.mobile || '',
          r?.address || '',
          r?.city || '',
          r?.district || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, searchTerm, districtFilter, agentFilter]);

  const modalFilteredRetailers = useMemo(() => {
    const q = modalSearch.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      const r = item.retailer;
      const m = item.mapping;
      return `${m.retailer_id} ${r?.shop_name || m.retailer_name || ''} ${r?.gstin || ''} ${r?.mobile || ''} ${r?.district || ''}`
        .toLowerCase()
        .includes(q);
    });
  }, [items, modalSearch]);

  const openAssignModal = (preselectedIds: string[] = []) => {
    setAssignError(null);
    setAssignNotice(null);
    setModalSearch('');
    setSelectedRetailerIds(preselectedIds);
    setTargetAgentId(activeAgents[0]?.agent_id || '');
    setAssignModalOpen(true);
  };

  const toggleRetailerSelection = (retailerId: string) => {
    setSelectedRetailerIds((prev) =>
      prev.includes(retailerId) ? prev.filter((id) => id !== retailerId) : [...prev, retailerId],
    );
  };

  const allModalSelected =
    modalFilteredRetailers.length > 0 &&
    modalFilteredRetailers.every((i) => selectedRetailerIds.includes(i.mapping.retailer_id));

  const toggleSelectAllModal = () => {
    if (allModalSelected) {
      const visibleIds = new Set(modalFilteredRetailers.map((i) => i.mapping.retailer_id));
      setSelectedRetailerIds((prev) => prev.filter((id) => !visibleIds.has(id)));
    } else {
      const merged = new Set([
        ...selectedRetailerIds,
        ...modalFilteredRetailers.map((i) => i.mapping.retailer_id),
      ]);
      setSelectedRetailerIds(Array.from(merged));
    }
  };

  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAssignError(null);
    if (!targetAgentId) {
      setAssignError('Select an active field agent.');
      return;
    }
    if (selectedRetailerIds.length === 0) {
      setAssignError('Select at least one retailer to assign.');
      return;
    }
    setAssigning(true);
    try {
      const res = await assignRetailersToFieldAgentOnBackend({
        field_agent_id: targetAgentId,
        retailer_ids: selectedRetailerIds,
      });
      const agentName = activeAgents.find((a) => a.agent_id === targetAgentId)?.name || targetAgentId;
      setAssignNotice(
        `Assigned ${res.assigned_count} new and reassigned ${res.reassigned_count} retailer(s) to ${agentName}.`,
      );
      setAssignModalOpen(false);
      await onRefresh();
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : 'Failed to assign retailers.');
    } finally {
      setAssigning(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header + Actions */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">
            My Mapped Retailers ({counts.total})
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Automatically synced from your invoices &amp; retailer directory. Strictly isolated to your distributor account.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openAssignModal()}
            disabled={items.length === 0 || activeAgents.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50"
          >
            <UserPlus className="w-3.5 h-3.5" />
            Assign to Field Agent
          </button>
          <button
            type="button"
            onClick={() => exportMappedRetailersToExcel(filtered)}
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Export Excel
          </button>
          <button
            type="button"
            onClick={() => void onRefresh()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {/* KPI Counters */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <div className="text-[11px] font-medium text-slate-500">Total Mapped</div>
          <div className="text-xl font-bold text-slate-900 mt-0.5 tabular-nums">{counts.total}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <div className="text-[11px] font-medium text-slate-500">Assigned to Agents</div>
          <div className="text-xl font-bold text-emerald-700 mt-0.5 tabular-nums">{counts.assigned}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <div className="text-[11px] font-medium text-slate-500">Unassigned Retailers</div>
          <div className="text-xl font-bold text-amber-700 mt-0.5 tabular-nums">{counts.unassigned}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <div className="text-[11px] font-medium text-slate-500">Provisional Accounts</div>
          <div className="text-xl font-bold text-slate-700 mt-0.5 tabular-nums">{counts.provisional}</div>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {assignNotice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
          <span>{assignNotice}</span>
        </div>
      )}

      {/* Search & Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="relative lg:col-span-2">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search retailer name, ID, GSTIN, or mobile..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-navy-700"
          />
        </div>
        <select
          value={districtFilter}
          onChange={(e) => setDistrictFilter(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
        >
          <option value="ALL">All Districts / Cities</option>
          {districts.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
        <select
          value={agentFilter}
          onChange={(e) => setAgentFilter(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
        >
          <option value="ALL">All Agents</option>
          <option value="UNASSIGNED">Unassigned Only</option>
          {agents.map((a) => (
            <option key={a.agent_id} value={a.agent_id}>
              {a.name} {a.status !== 'active' ? `(${a.status})` : ''}
            </option>
          ))}
        </select>
      </div>

      {/* Retailers Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-xs text-slate-500">Loading mapped retailers...</div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Store className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-800">
              {items.length === 0 ? 'No mapped retailers yet' : 'No retailers match your filters'}
            </p>
            <p className="text-xs text-slate-500">
              {items.length === 0
                ? 'Upload an invoice PDF or image to automatically identify, create, and map your retailers.'
                : 'Clear search or filter options to view all mapped retailers.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="py-3 px-3.5 font-semibold">Retailer &amp; ID</th>
                  <th className="py-3 px-3.5 font-semibold">GSTIN / Mobile</th>
                  <th className="py-3 px-3.5 font-semibold">Address / District</th>
                  <th className="py-3 px-3.5 font-semibold text-right">Invoices</th>
                  <th className="py-3 px-3.5 font-semibold">Latest Bill</th>
                  <th className="py-3 px-3.5 font-semibold text-right">Outstanding</th>
                  <th className="py-3 px-3.5 font-semibold">Field Agent</th>
                  <th className="py-3 px-3.5 font-semibold">Status</th>
                  <th className="py-3 px-3.5 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((item) => {
                  const m = item.mapping;
                  const r = item.retailer;
                  const isProvisional = r?.is_provisional || m.relationship_status === 'PROVISIONAL';
                  return (
                    <tr key={m.mapping_id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-3.5">
                        <p className="font-semibold text-slate-900">
                          {r?.shop_name || m.retailer_name || m.retailer_id}
                        </p>
                        <p className="font-mono text-[10px] text-slate-500">{m.retailer_id}</p>
                      </td>
                      <td className="py-3 px-3.5 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                        <div>{r?.gstin || m.retailer_gstin || '—'}</div>
                        <div className="text-slate-500">{r?.mobile || '—'}</div>
                      </td>
                      <td className="py-3 px-3.5 text-slate-600 max-w-[220px]">
                        <div className="truncate">{r?.address || '—'}</div>
                        <div className="text-[10px] text-slate-500">
                          {[r?.city, r?.district, r?.state].filter(Boolean).join(', ') || '—'}
                        </div>
                      </td>
                      <td className="py-3 px-3.5 text-right font-mono tabular-nums">
                        {m.total_invoice_count || 0}
                      </td>
                      <td className="py-3 px-3.5 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                        {m.last_invoice_date || '—'}
                      </td>
                      <td className="py-3 px-3.5 text-right font-mono font-semibold text-slate-900 whitespace-nowrap">
                        {formatINR(item.outstanding_balance ?? 0)}
                      </td>
                      <td className="py-3 px-3.5 whitespace-nowrap">
                        {item.assigned_agent ? (
                          <span
                            className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded border ${
                              item.assigned_agent.status === 'active'
                                ? 'bg-blue-50 text-blue-800 border-blue-200'
                                : 'bg-red-50 text-red-800 border-red-200'
                            }`}
                          >
                            <UserCheck className="w-3 h-3" />
                            {item.assigned_agent.name}
                            {item.assigned_agent.status !== 'active' ? ' (Inactive)' : ''}
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400">Unassigned</span>
                        )}
                      </td>
                      <td className="py-3 px-3.5 whitespace-nowrap">
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded border ${
                            isProvisional
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          }`}
                        >
                          {isProvisional ? 'Provisional' : 'Active'}
                        </span>
                      </td>
                      <td className="py-3 px-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          {onOpenStatement && (
                            <button
                              type="button"
                              onClick={() => onOpenStatement(m.retailer_id)}
                              className="px-2.5 py-1 text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md hover:bg-indigo-100"
                            >
                              Statement
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={activeAgents.length === 0}
                            onClick={() => openAssignModal([m.retailer_id])}
                            className="px-2.5 py-1 text-[11px] font-semibold text-navy-900 bg-white border border-slate-300 rounded-md hover:bg-slate-100 disabled:opacity-50"
                          >
                            {item.assigned_agent ? 'Reassign' : 'Assign'}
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

      {/* Assign Retailers to Field Agent Modal */}
      {assignModalOpen && (
        <div
          className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4"
          onClick={() => setAssignModalOpen(false)}
        >
          <form
            onSubmit={handleAssignSubmit}
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl max-w-2xl w-full max-h-[88vh] flex flex-col shadow-xl overflow-hidden"
          >
            <div className="p-4 sm:p-5 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">Assign Retailers to Field Agent</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Each retailer has one active primary field agent per distributor. Reassignment preserves full history.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAssignModalOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1">
              {assignError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
                  {assignError}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Select Field Agent (Active agents under your distributor)
                </label>
                <select
                  value={targetAgentId}
                  onChange={(e) => setTargetAgentId(e.target.value)}
                  required
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg"
                >
                  {activeAgents.length === 0 ? (
                    <option value="">No active field agents available</option>
                  ) : (
                    activeAgents.map((a) => (
                      <option key={a.agent_id} value={a.agent_id}>
                        {a.name} ({a.mobile})
                        {a.assigned_areas?.length ? ` · ${a.assigned_areas.join(', ')}` : ''}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={modalSearch}
                    onChange={(e) => setModalSearch(e.target.value)}
                    placeholder="Filter retailers..."
                    className="w-full pl-8 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                  />
                </div>
                <button
                  type="button"
                  onClick={toggleSelectAllModal}
                  className="px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                >
                  {allModalSelected ? 'Deselect All' : 'Select All'} ({modalFilteredRetailers.length})
                </button>
              </div>

              <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-72 overflow-y-auto">
                {modalFilteredRetailers.map((item) => {
                  const rid = item.mapping.retailer_id;
                  const checked = selectedRetailerIds.includes(rid);
                  return (
                    <label
                      key={rid}
                      className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs cursor-pointer ${
                        checked ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleRetailerSelection(rid)}
                          className="w-4 h-4 rounded border-slate-300 text-navy-900"
                        />
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 truncate">
                            {item.retailer?.shop_name || item.mapping.retailer_name || rid}
                          </div>
                          <div className="text-[10px] text-slate-500 font-mono">
                            {rid}
                            {item.retailer?.district ? ` · ${item.retailer.district}` : ''}
                            {item.retailer?.mobile ? ` · ${item.retailer.mobile}` : ''}
                          </div>
                        </div>
                      </div>
                      <span className="text-[10px] font-medium text-slate-500 whitespace-nowrap shrink-0">
                        {item.assigned_agent
                          ? `Current: ${item.assigned_agent.name}`
                          : 'Unassigned'}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="p-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-slate-600">
                {selectedRetailerIds.length} retailer{selectedRetailerIds.length === 1 ? '' : 's'} selected
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setAssignModalOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={assigning || selectedRetailerIds.length === 0 || !targetAgentId}
                  className="px-5 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50"
                >
                  {assigning ? 'Assigning...' : 'Assign Retailers'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
