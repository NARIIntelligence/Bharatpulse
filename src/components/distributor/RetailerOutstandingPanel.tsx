import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';
import type { RetailerPaymentStatus } from '../../types/domain';
import {
  fetchDistributorAROverview,
  type DistributorAROverviewResponse,
} from '../../services/apiClient';
import { exportRetailerOutstandingToExcel } from '../../services/firestoreService';
import { RetailerAccountStatementView } from './RetailerAccountStatementView';

interface RetailerOutstandingPanelProps {
  distributorId?: string;
  distributorName?: string;
  initialRetailerId?: string | null;
  refreshToken?: number;
  onClearInitialRetailer?: () => void;
}

const fmtCurrency = (amount: number): string =>
  `₹${Number(amount || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

function statusTextClass(status: RetailerPaymentStatus): string {
  switch (status) {
    case 'Overdue':
      return 'text-rose-700 font-semibold';
    case 'Unpaid':
      return 'text-slate-800 font-semibold';
    case 'Partially Paid':
      return 'text-amber-700 font-semibold';
    case 'Fully Paid':
      return 'text-emerald-700 font-semibold';
    default:
      return 'text-slate-500 font-medium';
  }
}

export const RetailerOutstandingPanel: React.FC<RetailerOutstandingPanelProps> = ({
  distributorId,
  distributorName,
  initialRetailerId = null,
  refreshToken = 0,
  onClearInitialRetailer,
}) => {
  const [overview, setOverview] = useState<DistributorAROverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedRetailerId, setSelectedRetailerId] = useState<string | null>(initialRetailerId);
  const [openRecordOnDetail, setOpenRecordOnDetail] = useState(false);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | RetailerPaymentStatus>('ALL');
  const [districtFilter, setDistrictFilter] = useState('ALL');
  const [agentFilter, setAgentFilter] = useState('ALL');

  useEffect(() => {
    if (initialRetailerId) {
      setSelectedRetailerId(initialRetailerId);
      setOpenRecordOnDetail(false);
    }
  }, [initialRetailerId]);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchDistributorAROverview(distributorId);
      setOverview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load retailer outstanding balances.');
    } finally {
      setLoading(false);
    }
  }, [distributorId]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, refreshToken]);

  const districts = useMemo(() => {
    if (!overview) return [];
    return Array.from(
      new Set(
        overview.retailers
          .map((r) => (r.district || r.city || '').trim())
          .filter(Boolean),
      ),
    ).sort();
  }, [overview]);

  const agents = useMemo(() => {
    if (!overview) return [];
    return Array.from(
      new Set(
        overview.retailers
          .map((r) => (r.assigned_agent_name || '').trim())
          .filter(Boolean),
      ),
    ).sort();
  }, [overview]);

  const filteredRetailers = useMemo(() => {
    if (!overview) return [];
    const q = searchQuery.trim().toLowerCase();
    return overview.retailers.filter((r) => {
      if (statusFilter !== 'ALL' && r.payment_status !== statusFilter) return false;
      const distVal = (r.district || r.city || '').trim();
      if (districtFilter !== 'ALL' && distVal !== districtFilter) return false;
      if (agentFilter === 'UNASSIGNED' && r.assigned_agent_name) return false;
      if (agentFilter !== 'ALL' && agentFilter !== 'UNASSIGNED' && r.assigned_agent_name !== agentFilter) {
        return false;
      }
      if (q) {
        const hay = `${r.shop_name} ${r.retailer_code || ''} ${r.retailer_id} ${r.mobile || ''} ${r.gstin || ''} ${distVal}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [overview, searchQuery, statusFilter, districtFilter, agentFilter]);

  if (selectedRetailerId) {
    return (
      <RetailerAccountStatementView
        retailerId={selectedRetailerId}
        distributorId={distributorId}
        distributorName={distributorName}
        initialOpenRecordModal={openRecordOnDetail}
        onBack={() => {
          setSelectedRetailerId(null);
          setOpenRecordOnDetail(false);
          onClearInitialRetailer?.();
        }}
        onDataChanged={() => {
          void loadOverview();
        }}
      />
    );
  }

  const kpis = overview?.kpis;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 tracking-tight">
            Retailer Outstanding &amp; Payments
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Live bill-wise receivables computed from verified invoices, payments, and approved adjustments.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadOverview()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            disabled={!filteredRetailers.length}
            onClick={() => exportRetailerOutstandingToExcel(filteredRetailers)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
            Export Excel
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-rose-50 border border-rose-200 rounded-lg px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {/* 6 Required KPI Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Total Billed</div>
          <div className="mt-1.5 text-lg font-semibold text-slate-900 tabular-nums">
            {fmtCurrency(kpis?.total_billed || 0)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
            {kpis?.retailers_count || 0} mapped retailers
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Total Received</div>
          <div className="mt-1.5 text-lg font-semibold text-emerald-700 tabular-nums">
            {fmtCurrency(kpis?.total_received || 0)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
            Verified payments
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Total Outstanding</div>
          <div className="mt-1.5 text-lg font-semibold text-slate-900 tabular-nums">
            {fmtCurrency(kpis?.total_outstanding || 0)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
            {kpis?.retailers_with_outstanding || 0} retailers due
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Total Overdue</div>
          <div
            className={`mt-1.5 text-lg font-semibold tabular-nums ${
              (kpis?.total_overdue || 0) > 0 ? 'text-rose-700' : 'text-slate-900'
            }`}
          >
            {fmtCurrency(kpis?.total_overdue || 0)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
            {kpis?.retailers_overdue || 0} overdue accounts
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Received Today</div>
          <div className="mt-1.5 text-lg font-semibold text-indigo-700 tabular-nums">
            {fmtCurrency(kpis?.received_today || 0)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
            {overview?.as_of_date || 'Today'}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Received This Month</div>
          <div className="mt-1.5 text-lg font-semibold text-indigo-700 tabular-nums">
            {fmtCurrency(kpis?.received_this_month || 0)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
            {(kpis?.pending_collections_count || 0) > 0
              ? `${kpis?.pending_collections_count} pending review`
              : 'All collections synced'}
          </div>
        </div>
      </div>

      {/* Filters & Retailer Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search retailer, ID, mobile, GSTIN..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'ALL' | RetailerPaymentStatus)}
            className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
          >
            <option value="ALL">All Statuses</option>
            <option value="Overdue">Overdue</option>
            <option value="Unpaid">Unpaid</option>
            <option value="Partially Paid">Partially Paid</option>
            <option value="Fully Paid">Fully Paid</option>
            <option value="No Outstanding">No Outstanding</option>
          </select>

          {districts.length > 0 && (
            <select
              value={districtFilter}
              onChange={(e) => setDistrictFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
            >
              <option value="ALL">All Districts</option>
              {districts.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          )}

          <select
            value={agentFilter}
            onChange={(e) => setAgentFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
          >
            <option value="ALL">All Field Agents</option>
            <option value="UNASSIGNED">Unassigned</option>
            {agents.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 px-4">Retailer</th>
                <th className="py-3 px-3">Mobile &amp; District</th>
                <th className="py-3 px-3 text-right">Bills</th>
                <th className="py-3 px-3 text-right">Billed</th>
                <th className="py-3 px-3 text-right">Paid</th>
                <th className="py-3 px-3 text-right">Outstanding</th>
                <th className="py-3 px-3">Last Activity</th>
                <th className="py-3 px-3">Field Agent</th>
                <th className="py-3 px-3">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {loading && !overview ? (
                <tr>
                  <td colSpan={10} className="py-12 text-center text-slate-500">
                    <Loader2 className="w-5 h-5 animate-spin text-indigo-600 mx-auto mb-2" />
                    <span className="text-xs">Calculating live accounts receivable…</span>
                  </td>
                </tr>
              ) : filteredRetailers.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 text-center text-sm text-slate-500">
                    No mapped retailers found for the selected filters.
                  </td>
                </tr>
              ) : (
                filteredRetailers.map((r) => (
                  <tr
                    key={r.retailer_id}
                    onClick={() => {
                      setSelectedRetailerId(r.retailer_id);
                      setOpenRecordOnDetail(false);
                    }}
                    className="hover:bg-slate-50/90 cursor-pointer transition-colors"
                  >
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{r.shop_name}</div>
                      <div className="text-[11px] font-mono text-slate-500">
                        {r.retailer_code || r.retailer_id}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600">
                      <div className="tabular-nums">{r.mobile || '—'}</div>
                      <div className="text-[11px] text-slate-500">
                        {r.district || r.city || '—'}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right text-xs tabular-nums text-slate-700">
                      {r.total_invoices}
                    </td>
                    <td className="py-3 px-3 text-right text-xs tabular-nums text-slate-800 whitespace-nowrap">
                      {fmtCurrency(r.total_billed)}
                    </td>
                    <td className="py-3 px-3 text-right text-xs tabular-nums text-emerald-700 font-medium whitespace-nowrap">
                      {fmtCurrency(r.total_paid)}
                    </td>
                    <td className="py-3 px-3 text-right whitespace-nowrap">
                      <div className="text-xs font-semibold tabular-nums text-slate-900">
                        {fmtCurrency(r.total_outstanding)}
                      </div>
                      {r.overdue_amount > 0.01 && (
                        <div className="text-[11px] tabular-nums text-rose-600">
                          Overdue {fmtCurrency(r.overdue_amount)}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
                      <div>Inv: {r.last_invoice_date || '—'}</div>
                      <div className="text-slate-500">Pay: {r.last_payment_date || '—'}</div>
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-700 whitespace-nowrap">
                      {r.assigned_agent_name || (
                        <span className="text-slate-400">Unassigned</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-xs whitespace-nowrap">
                      <span className={statusTextClass(r.payment_status)}>
                        {r.payment_status}
                      </span>
                    </td>
                    <td
                      className="py-3 px-4 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedRetailerId(r.retailer_id);
                            setOpenRecordOnDetail(true);
                          }}
                          className="text-xs font-medium text-emerald-700 hover:text-emerald-900 whitespace-nowrap"
                        >
                          Record Pay
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedRetailerId(r.retailer_id);
                            setOpenRecordOnDetail(false);
                          }}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800 whitespace-nowrap"
                        >
                          Statement
                          <ArrowRight className="w-3.5 h-3.5" />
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
};
