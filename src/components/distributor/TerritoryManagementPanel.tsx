import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  Loader2,
  MapPin,
  Plus,
  RefreshCw,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import type { DistributorAgentTerritory, FieldAgent } from '../../types/domain';
import {
  assignRetailersToFieldAgentOnBackend,
  createDistributorTerritoryOnBackend,
  fetchCollectionControlCentre,
  runAutoAssignTerritoriesOnBackend,
  updateDistributorTerritoryOnBackend,
  type CollectionControlCentreResponse,
  type TerritoryConflictError,
} from '../../services/apiClient';
import { formatTerritoryLabel } from '../../utils/territoryCollectionEngine';

interface Props {
  agents: FieldAgent[];
  territories: DistributorAgentTerritory[];
  onChanged?: () => void;
}

export function TerritoryManagementPanel({ agents, territories, onChanged }: Props) {
  const [controlData, setControlData] = useState<CollectionControlCentreResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [autoAssigning, setAutoAssigning] = useState(false);
  const [manualAssignBusyId, setManualAssignBusyId] = useState<string | null>(null);
  const [manualAgentByRetailer, setManualAgentByRetailer] = useState<Record<string, string>>({});

  // Create/Edit form state
  const [editingTerritoryId, setEditingTerritoryId] = useState<string | null>(null);
  const [fieldAgentId, setFieldAgentId] = useState('');
  const [district, setDistrict] = useState('');
  const [city, setCity] = useState('');
  const [area, setArea] = useState('');
  const [pinCodesText, setPinCodesText] = useState('');
  const [territoryName, setTerritoryName] = useState('');
  const [allowSharedCoverage, setAllowSharedCoverage] = useState(false);

  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const activeAgents = useMemo(() => agents.filter((a) => a.status === 'active'), [agents]);
  const agentById = useMemo(() => new Map(agents.map((a) => [a.agent_id, a])), [agents]);

  const loadCoverageSnapshot = async () => {
    setLoading(true);
    try {
      const data = await fetchCollectionControlCentre();
      setControlData(data);
    } catch {
      // Non-fatal: real-time territories list still renders
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCoverageSnapshot();
  }, [territories.length]);

  const resetForm = () => {
    setEditingTerritoryId(null);
    setFieldAgentId('');
    setDistrict('');
    setCity('');
    setArea('');
    setPinCodesText('');
    setTerritoryName('');
    setAllowSharedCoverage(false);
    setConflictMsg(null);
  };

  const startEdit = (t: DistributorAgentTerritory) => {
    setEditingTerritoryId(t.territoryId);
    setFieldAgentId(t.fieldAgentId);
    setDistrict(t.district || '');
    setCity(t.city || '');
    setArea(t.area || '');
    setPinCodesText((t.pinCodes || []).join(', '));
    setTerritoryName(t.territoryName || '');
    setAllowSharedCoverage(Boolean(t.allowSharedCoverage));
    setConflictMsg(null);
    setError(null);
    setNotice(null);
  };

  const handleSaveTerritory = async (e: React.FormEvent, forceShared = false) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setConflictMsg(null);

    if (!fieldAgentId) {
      setError('Select an active field agent.');
      return;
    }
    if (district.trim().length < 2) {
      setError('Enter a valid district name.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        field_agent_id: fieldAgentId,
        district: district.trim(),
        city: city.trim() || undefined,
        area: area.trim() || undefined,
        pin_codes: pinCodesText,
        territory_name: territoryName.trim() || undefined,
        allow_shared_coverage: forceShared || allowSharedCoverage,
      };

      if (editingTerritoryId) {
        await updateDistributorTerritoryOnBackend(editingTerritoryId, payload);
        setNotice('Territory updated successfully.');
      } else {
        await createDistributorTerritoryOnBackend(payload);
        setNotice('Field agent territory created successfully.');
      }
      resetForm();
      onChanged?.();
      await loadCoverageSnapshot();
    } catch (err) {
      const tErr = err as TerritoryConflictError;
      if (tErr.code === 'TERRITORY_OVERLAP_CONFLICT') {
        setConflictMsg(tErr.message);
      } else {
        setError(tErr.message || 'Failed to save territory.');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (t: DistributorAgentTerritory) => {
    setError(null);
    setNotice(null);
    const nextStatus = t.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    try {
      await updateDistributorTerritoryOnBackend(t.territoryId, { status: nextStatus });
      setNotice(`Territory "${formatTerritoryLabel(t)}" marked ${nextStatus}.`);
      onChanged?.();
      await loadCoverageSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle territory status.');
    }
  };

  const handleRunAutoAssign = async () => {
    setError(null);
    setNotice(null);
    setAutoAssigning(true);
    try {
      const res = await runAutoAssignTerritoriesOnBackend();
      setNotice(
        `Auto-assignment complete: ${res.retailers_auto_assigned} retailer(s) assigned by territory, ${res.invoices_assigned} eligible open invoice task(s) created, ${res.retailers_still_unassigned} retailer(s) remain in Unassigned queue.`,
      );
      onChanged?.();
      await loadCoverageSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Auto-assignment failed.');
    } finally {
      setAutoAssigning(false);
    }
  };

  const handleManualAssignRetailer = async (retailerId: string) => {
    const selectedAgent = manualAgentByRetailer[retailerId];
    if (!selectedAgent) {
      setError('Choose a field agent before assigning.');
      return;
    }
    setError(null);
    setNotice(null);
    setManualAssignBusyId(retailerId);
    try {
      await assignRetailersToFieldAgentOnBackend({
        field_agent_id: selectedAgent,
        retailer_ids: [retailerId],
      });
      setNotice('Retailer manually assigned to field agent.');
      onChanged?.();
      await loadCoverageSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to assign retailer.');
    } finally {
      setManualAssignBusyId(null);
    }
  };

  const unassignedRetailers = controlData?.unassigned_retailers || [];
  const fmt = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Field Agent Territory Management</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Define district, city, area, and PIN code territories per agent. Newly processed invoices
            automatically route retailers and collection tasks by exact PIN → Area → City → District.
          </p>
        </div>
        <div className="flex items-center gap-2 self-start">
          <button
            type="button"
            disabled={autoAssigning || activeAgents.length === 0}
            onClick={() => void handleRunAutoAssign()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
          >
            {autoAssigning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            Run Auto-Assign by Territory
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadCoverageSnapshot()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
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
      {conflictMsg && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 space-y-2">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700 mt-0.5" />
            <div>
              <div className="font-semibold">Territory Overlap Conflict Blocked</div>
              <p className="mt-0.5">{conflictMsg}</p>
              <p className="text-[11px] text-amber-800 mt-1">
                Adjust the PIN codes / locality so each agent owns a clean zone, or explicitly authorize shared coverage below.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 pl-6">
            <button
              type="button"
              disabled={saving}
              onClick={(e) => void handleSaveTerritory(e, true)}
              className="px-3 py-1.5 text-[11px] font-semibold text-white bg-amber-700 rounded-md hover:bg-amber-800"
            >
              Authorize Shared Coverage &amp; Save
            </button>
            <button
              type="button"
              onClick={() => setConflictMsg(null)}
              className="px-3 py-1.5 text-[11px] font-semibold text-amber-900 bg-white border border-amber-300 rounded-md"
            >
              Edit Territory Instead
            </button>
          </div>
        </div>
      )}

      {/* Create / Edit Territory Form */}
      <form
        onSubmit={(e) => void handleSaveTerritory(e, false)}
        className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <MapPin className="w-4 h-4 text-emerald-700" />
            <h3 className="text-sm font-bold text-slate-900">
              {editingTerritoryId ? 'Edit Agent Territory' : 'Add Field Agent Territory'}
            </h3>
          </div>
          {editingTerritoryId && (
            <button
              type="button"
              onClick={resetForm}
              className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900"
            >
              <X className="w-3.5 h-3.5" /> Cancel Edit
            </button>
          )}
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">Field Agent *</label>
            <select
              required
              value={fieldAgentId}
              onChange={(e) => setFieldAgentId(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
            >
              <option value="">Select active agent…</option>
              {activeAgents.map((a) => (
                <option key={a.agent_id} value={a.agent_id}>
                  {a.name} ({a.mobile})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">District *</label>
            <input
              type="text"
              required
              value={district}
              onChange={(e) => setDistrict(e.target.value)}
              placeholder="e.g., Kanpur Nagar"
              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">City / Town</label>
            <input
              type="text"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              placeholder="e.g., Kanpur"
              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">Area / Locality</label>
            <input
              type="text"
              value={area}
              onChange={(e) => setArea(e.target.value)}
              placeholder="e.g., Kidwai Nagar, Govind Nagar"
              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">
              PIN Codes (comma-separated 6-digit)
            </label>
            <input
              type="text"
              value={pinCodesText}
              onChange={(e) => setPinCodesText(e.target.value)}
              placeholder="e.g., 208011, 208012"
              className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">Territory Display Name</label>
            <input
              type="text"
              value={territoryName}
              onChange={(e) => setTerritoryName(e.target.value)}
              placeholder="e.g., South Zone Route A"
              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
            />
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-1">
          <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={allowSharedCoverage}
              onChange={(e) => setAllowSharedCoverage(e.target.checked)}
              className="rounded border-slate-300 text-emerald-700"
            />
            Allow shared coverage (authorize overlapping PIN/area with another agent)
          </label>

          <button
            type="submit"
            disabled={saving || activeAgents.length === 0}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            {editingTerritoryId ? 'Save Changes' : 'Create Territory'}
          </button>
        </div>
      </form>

      {/* Active & Inactive Territories Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900">Configured Agent Territories ({territories.length})</h3>
          <span className="text-[11px] text-slate-500">Strictly scoped to your distributor account</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Territory</th>
                <th className="px-4 py-3">Field Agent</th>
                <th className="px-4 py-3">District / City / Area</th>
                <th className="px-4 py-3">PIN Codes</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {territories.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                    No agent territories configured yet. Add a territory above to enable automatic area-wise retailer &amp; invoice routing.
                  </td>
                </tr>
              ) : (
                territories.map((t) => {
                  const agent = agentById.get(t.fieldAgentId);
                  return (
                    <tr key={t.territoryId} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-semibold text-slate-900">
                        <div>{t.territoryName || formatTerritoryLabel(t)}</div>
                        {t.allowSharedCoverage && (
                          <div className="text-[10px] text-amber-700 font-medium">Shared coverage authorized</div>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="font-medium text-slate-900">{agent?.name || t.fieldAgentId}</div>
                        {agent && <div className="text-[10px] text-slate-500">{agent.mobile}</div>}
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {[t.district, t.city, t.area].filter(Boolean).join(' · ')}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-700">
                        {t.pinCodes && t.pinCodes.length > 0 ? t.pinCodes.join(', ') : '—'}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                            t.status === 'ACTIVE'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : 'bg-slate-100 text-slate-600 border-slate-200'
                          }`}
                        >
                          {t.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => startEdit(t)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                          >
                            <Edit3 className="w-3 h-3" /> Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleStatus(t)}
                            className="px-2.5 py-1 text-[11px] font-semibold text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200"
                          >
                            {t.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Unassigned Retailers Queue (Module 3 Fallback) */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Unassigned Retailers Queue ({unassignedRetailers.length})
            </h3>
            <p className="text-[11px] text-slate-500">
              Retailers with missing PIN/address, ambiguous multi-agent coverage, or no matching territory wait here for manual assignment.
            </p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Retailer</th>
                <th className="px-4 py-3">Location / PIN</th>
                <th className="px-4 py-3 text-right">Outstanding</th>
                <th className="px-4 py-3 text-right">Open Bills</th>
                <th className="px-4 py-3">Manual Agent Assignment</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {unassignedRetailers.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                    All mapped retailers are assigned to active field agents.
                  </td>
                </tr>
              ) : (
                unassignedRetailers.map((r) => (
                  <tr key={r.retailer_id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{r.retailer_name}</div>
                      <div className="text-[10px] text-slate-500 font-mono">{r.retailer_id} · {r.mobile || 'No mobile'}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      {[r.district, r.city, r.pincode].filter(Boolean).join(' · ') || 'Location incomplete'}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold tabular-nums text-slate-900">
                      {fmt(r.total_outstanding)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-slate-700">{r.open_invoice_count}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <select
                          value={manualAgentByRetailer[r.retailer_id] || ''}
                          onChange={(e) =>
                            setManualAgentByRetailer((prev) => ({
                              ...prev,
                              [r.retailer_id]: e.target.value,
                            }))
                          }
                          className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md min-w-[160px]"
                        >
                          <option value="">Choose agent…</option>
                          {activeAgents.map((a) => (
                            <option key={a.agent_id} value={a.agent_id}>
                              {a.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={manualAssignBusyId === r.retailer_id || !manualAgentByRetailer[r.retailer_id]}
                          onClick={() => void handleManualAssignRetailer(r.retailer_id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 rounded-md hover:bg-emerald-800 disabled:opacity-50"
                        >
                          {manualAssignBusyId === r.retailer_id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <UserCheck className="w-3.5 h-3.5" />
                          )}
                          Assign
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
    </div>
  );
}
