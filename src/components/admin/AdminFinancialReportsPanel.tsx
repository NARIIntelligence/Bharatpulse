import React, { useMemo } from 'react';
import { Download, Printer } from 'lucide-react';
import type {
  Distributor,
  DistributorSubscription,
  FieldAgent,
  FieldCollection,
  SubscriptionPayment,
  WhatsAppLog,
} from '../../types/domain';
import { exportAdminFinancialReportExcel } from '../../services/firestoreService';
import {
  computeAdminMasterMetrics,
  computeFieldCollectionSummary,
} from '../../utils/platformUpgrade';

interface Props {
  distributors: Distributor[];
  subscriptions: DistributorSubscription[];
  subscriptionPayments: SubscriptionPayment[];
  fieldAgents: FieldAgent[];
  fieldCollections: FieldCollection[];
  whatsAppLogs: WhatsAppLog[];
  annualPrice?: number;
}

export function AdminFinancialReportsPanel({
  distributors,
  subscriptions,
  subscriptionPayments,
  fieldAgents,
  fieldCollections,
  whatsAppLogs,
  annualPrice,
}: Props) {
  const m = useMemo(
    () =>
      computeAdminMasterMetrics({
        distributors,
        subscriptions,
        subscriptionPayments,
        fieldAgents,
        fieldCollections,
        whatsAppLogs,
        annualPrice,
      }),
    [distributors, subscriptions, subscriptionPayments, fieldAgents, fieldCollections, whatsAppLogs, annualPrice],
  );
  const colSummary = useMemo(() => computeFieldCollectionSummary(fieldCollections), [fieldCollections]);

  const fmt = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Financial & Revenue Reports</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Live SaaS subscription revenue, trial-to-paid conversion, and reconciled field
            collections across all distributors.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() =>
              exportAdminFinancialReportExcel({
                subscriptions,
                subscriptionPayments,
                collections: fieldCollections,
              })
            }
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800"
          >
            <Download className="w-3.5 h-3.5" />
            Export Excel (.xlsx)
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            <Printer className="w-3.5 h-3.5" />
            Print / Save PDF
          </button>
        </div>
      </div>

      {/* SaaS Revenue KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Monthly Recurring Revenue (MRR)</div>
          <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">{fmt(m.mrr)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Annual Recurring Revenue (ARR)</div>
          <div className="text-2xl font-bold text-emerald-700 mt-1 tabular-nums">{fmt(m.arr)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Trial-to-Paid Conversion</div>
          <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {m.trialToPaidConversionPct}%
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {m.paidSubscribers} paid / {m.totalDistributors} distributors
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Collected Subscription Revenue</div>
          <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {fmt(m.totalSubscriptionRevenue)}
          </div>
          <div className="text-[11px] text-amber-700 mt-0.5">
            {m.pendingUpiVerifications} pending UPI verifications
          </div>
        </div>
      </div>

      {/* Agent-Wise Verified Collections Breakdown */}
      <div className="grid lg:grid-cols-2 gap-5">
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 font-semibold text-xs text-slate-800">
            Agent-wise Collection Summary
          </div>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-100 text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Agent</th>
                <th className="px-4 py-2.5 text-right">Verified</th>
                <th className="px-4 py-2.5 text-right">Pending</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {colSummary.byAgent.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-4 py-8 text-center text-slate-500">
                    No collections recorded yet.
                  </td>
                </tr>
              ) : (
                colSummary.byAgent.map((a) => (
                  <tr key={a.agent_id}>
                    <td className="px-4 py-2.5 font-medium text-slate-900">{a.agent_name}</td>
                    <td className="px-4 py-2.5 text-right font-semibold text-emerald-700 tabular-nums">
                      {fmt(a.verifiedAmount)}
                    </td>
                    <td className="px-4 py-2.5 text-right text-amber-700 tabular-nums">
                      {fmt(a.pendingAmount)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 font-semibold text-xs text-slate-800">
            Collection Mode & Reconciliation Breakdown
          </div>
          <div className="p-4 space-y-3 text-xs">
            <div className="flex justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-600">Verified Cash Collections</span>
              <span className="font-bold text-slate-900 tabular-nums">{fmt(colSummary.cashTotal)}</span>
            </div>
            <div className="flex justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-600">Verified Digital Collections (UPI/Bank/Cheque)</span>
              <span className="font-bold text-blue-700 tabular-nums">{fmt(colSummary.digitalTotal)}</span>
            </div>
            <div className="flex justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-600">Pending Reconciliation ({colSummary.pendingCount})</span>
              <span className="font-bold text-amber-700 tabular-nums">{fmt(colSummary.pendingAmount)}</span>
            </div>
            <div className="flex justify-between py-1.5">
              <span className="text-slate-600">Rejected Entries</span>
              <span className="font-bold text-red-700 tabular-nums">{colSummary.rejectedCount}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
