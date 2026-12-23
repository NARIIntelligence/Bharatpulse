import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  MapPin,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import type {
  FieldAgent,
  FieldAgentRetailerAssignment,
  FieldCollection,
} from '../../types/domain';
import {
  assignRetailersToFieldAgentOnBackend,
  unassignRetailerFromFieldAgentOnBackend,
  type MappedRetailerSummaryItem,
} from '../../services/apiClient';
import { buildAgentPerformanceSummary } from '../../utils/fieldAgentAssignments';
import { formatINR } from '../../utils/invoiceLogic';

interface Props {
  agents: FieldAgent[];
  retailers: MappedRetailerSummaryItem[];
  assignments: FieldAgentRetailerAssignment[];
  collections: FieldCollection[];
  onRefresh: () => void | Promise<void>;
}

export function FieldAgentAssignmentsPanel({
  agents,
  retailers,
  assignments,
  collections,
  onRefresh,
}: Props) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [quickAgentByRetailer, setQuickAgentByRetailer] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const activeAgents = useMemo(() => agents.filter((a) => a.status === 'active'), [agents]);

  const performance = useMemo(
    () => buildAgentPerformanceSummary({ agents, assignments, collections }),
    [agents, assignments, collections],
  );

  const unassignedRetailers = useMemo(
    () => retailers.filter((r) => !r.assigned_agent),
    [retailers],
  );

  const handleQuickAssign = async (retailerId: string, fieldAgentId: string) => {
    if (!fieldAgentId) {
      setError('Select an active field agent first.');
      return;
    }
    setError(null);
    setNotice(null);
    setBusyKey(retailerId);
    try {
      await assignRetailersToFieldAgentOnBackend({
        field_agent_id: fieldAgentId,
        retailer_ids: [retailerId],
      });
      const agentName = activeAgents.find((a) => a.agent_id === fieldAgentId)?.name || fieldAgentId;
      setNotice(`Assigned retailer ${retailerId} to ${agentName}.`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to assign retailer.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleUnassign = async (retailerId: string, shopName: string) => {
    setError(null);
    setNotice(null);
    setBusyKey(`un_${retailerId}`);
    try {
      await unassignRetailerFromFieldAgentOnBackend(retailerId);
      setNotice(`Removed active assignment for ${shopName}. History has been preserved.`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove assignment.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleReassignAllFromAgent = async (fromAgentId: string, toAgentId: string) => {
    if (!toAgentId || fromAgentId === toAgentId) return;
    const retailerIds = retailers
      .filter((r) => r.assigned_agent?.fieldAgentId === fromAgentId)
      .map((r) => r.mapping.retailer_id);
    if (retailerIds.length === 0) return;
    setError(null);
    setNotice(null);
    setBusyKey(`bulk_${fromAgentId}`);
    try {
      const res = await assignRetailersToFieldAgentOnBackend({
        field_agent_id: toAgentId,
        retailer_ids: retailerIds,
      });
      const toName = activeAgents.find((a) => a.agent_id === toAgentId)?.name || toAgentId;
      setNotice(`Reassigned ${res.reassigned_count + res.assigned_count} retailer(s) to ${toName}. Previous history preserved.`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reassign retailers.');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-slate-900">Field Agent Assignments</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          View retailer coverage per agent, reassign inactive agents&apos; shops, and monitor collection performance &amp; last visit activity.
        </p>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Agent Performance Cards */}
      <div className="grid md:grid-cols-2 gap-4">
        {performance.length === 0 ? (
          <div className="md:col-span-2 bg-white border border-slate-200 rounded-xl p-8 text-center text-xs text-slate-500">
            Create field agents in the Field Agents tab to assign retailers.
          </div>
        ) : (
          performance.map((row) => {
            const agentRetailers = retailers.filter(
              (r) => r.assigned_agent?.fieldAgentId === row.agent.agent_id,
            );
            const otherActiveAgents = activeAgents.filter((a) => a.agent_id !== row.agent.agent_id);
            const isInactive = row.agent.status !== 'active';

            return (
              <div
                key={row.agent.agent_id}
                className={`bg-white border rounded-xl overflow-hidden flex flex-col ${
                  isInactive ? 'border-amber-300' : 'border-slate-200'
                }`}
              >
                <div className="p-4 border-b border-slate-100 flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-bold text-slate-900">{row.agent.name}</h3>
                      <span
                        className={`text-[10px] font-semibold px-2 py-0.5 rounded border ${
                          isInactive
                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                            : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        }`}
                      >
                        {row.agent.status}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 font-mono mt-0.5">
                      {row.agent.mobile} · {row.agent.email}
                    </p>
                    {row.agent.assigned_areas?.length > 0 && (
                      <p className="text-[11px] text-slate-500 flex items-center gap-1 mt-1">
                        <MapPin className="w-3 h-3 text-slate-400" />
                        {row.agent.assigned_areas.join(', ')}
                      </p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs font-bold text-slate-900 tabular-nums">
                      {agentRetailers.length} retailers
                    </div>
                    <div className="text-[11px] font-semibold text-emerald-700 tabular-nums">
                      {formatINR(row.verifiedCollected)} verified
                    </div>
                    <div className="text-[10px] text-amber-700 tabular-nums">
                      {formatINR(row.pendingCollected)} pending
                    </div>
                    <div className="text-[10px] text-slate-400 mt-0.5">
                      Last visit: {row.lastVisitAt ? row.lastVisitAt.slice(0, 10) : '—'}
                    </div>
                  </div>
                </div>

                {isInactive && agentRetailers.length > 0 && otherActiveAgents.length > 0 && (
                  <div className="px-4 py-2.5 bg-amber-50 border-b border-amber-200 flex items-center justify-between gap-2 text-xs">
                    <span className="text-amber-950 font-medium">
                      Agent inactive — history preserved. Reassign shops:
                    </span>
                    <select
                      defaultValue=""
                      disabled={busyKey === `bulk_${row.agent.agent_id}`}
                      onChange={(e) => {
                        if (e.target.value) void handleReassignAllFromAgent(row.agent.agent_id, e.target.value);
                      }}
                      className="px-2 py-1 text-[11px] bg-white border border-amber-300 rounded"
                    >
                      <option value="">Move all to...</option>
                      {otherActiveAgents.map((a) => (
                        <option key={a.agent_id} value={a.agent_id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto flex-1">
                  {agentRetailers.length === 0 ? (
                    <div className="p-4 text-xs text-slate-400 text-center">
                      No retailers currently assigned.
                    </div>
                  ) : (
                    agentRetailers.map((item) => {
                      const rid = item.mapping.retailer_id;
                      const shop = item.retailer?.shop_name || item.mapping.retailer_name || rid;
                      return (
                        <div key={rid} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 truncate">{shop}</div>
                            <div className="text-[10px] text-slate-500">
                              <span className="font-mono">{rid}</span>
                              {item.assigned_agent?.lastVisitStatus
                                ? ` · ${item.assigned_agent.lastVisitStatus.replace(/_/g, ' ')}`
                                : ''}
                              {item.assigned_agent?.lastVisitAt
                                ? ` (${item.assigned_agent.lastVisitAt.slice(0, 10)})`
                                : ''}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {otherActiveAgents.length > 0 && (
                              <select
                                defaultValue=""
                                disabled={busyKey === rid}
                                onChange={(e) => {
                                  if (e.target.value) void handleQuickAssign(rid, e.target.value);
                                }}
                                className="px-2 py-1 text-[10px] bg-white border border-slate-300 rounded"
                              >
                                <option value="">Reassign...</option>
                                {otherActiveAgents.map((a) => (
                                  <option key={a.agent_id} value={a.agent_id}>
                                    {a.name}
                                  </option>
                                ))}
                              </select>
                            )}
                            <button
                              type="button"
                              disabled={busyKey === `un_${rid}`}
                              onClick={() => void handleUnassign(rid, shop)}
                              title="Remove active assignment (preserves history)"
                              className="p-1.5 text-slate-400 hover:text-red-700 rounded hover:bg-red-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Unassigned Retailers Section */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-amber-700" />
            <h3 className="text-sm font-bold text-slate-900">
              Unassigned Retailers ({unassignedRetailers.length})
            </h3>
          </div>
          <span className="text-xs text-slate-500">Assign to active field agents below</span>
        </div>

        {unassignedRetailers.length === 0 ? (
          <div className="p-6 text-center text-xs text-emerald-700 font-medium flex items-center justify-center gap-1.5">
            <UserCheck className="w-4 h-4" />
            All mapped retailers are currently assigned to field agents.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {unassignedRetailers.map((item) => {
              const rid = item.mapping.retailer_id;
              const selectedAgent = quickAgentByRetailer[rid] || activeAgents[0]?.agent_id || '';
              return (
                <div
                  key={rid}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 truncate">
                      {item.retailer?.shop_name || item.mapping.retailer_name || rid}
                    </div>
                    <div className="text-[10px] text-slate-500 font-mono">
                      {rid}
                      {item.retailer?.district ? ` · ${item.retailer.district}` : ''}
                      {` · Outstanding: ${formatINR(item.outstanding_balance ?? 0)}`}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <select
                      value={selectedAgent}
                      onChange={(e) =>
                        setQuickAgentByRetailer((prev) => ({ ...prev, [rid]: e.target.value }))
                      }
                      className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                    >
                      {activeAgents.length === 0 ? (
                        <option value="">No active agents</option>
                      ) : (
                        activeAgents.map((a) => (
                          <option key={a.agent_id} value={a.agent_id}>
                            {a.name}
                          </option>
                        ))
                      )}
                    </select>
                    <button
                      type="button"
                      disabled={!selectedAgent || busyKey === rid}
                      onClick={() => void handleQuickAssign(rid, selectedAgent)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      Assign
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
