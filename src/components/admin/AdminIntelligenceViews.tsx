import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Eye,
  Plus,
  RotateCw,
  Trash2,
} from 'lucide-react';
import type {
  AdjustmentType,
  CreditAdjustment,
  Distributor,
  DistributorRetailerMapping,
  Invoice,
  InvoiceEvent,
  InvoiceExtractionLog,
  InvoiceItem,
  InvoiceProcessingJob,
  PaymentRecord,
  PipelineStage,
  Retailer,
} from '../../types/domain';
import type { ExtractionStatusResponse } from '../../services/apiClient';
import {
  computeDistributorIntelligence,
  computePaymentAgeingBuckets,
  computeRetailerIntelligence,
  formatINR,
  formatTimestamp,
} from '../../utils/invoiceLogic';
import {
  PipelineStageText,
  ProcessingStatusText,
  WhatsAppStatusText,
} from '../StatusText';

// =====================================================================
// B. RETAILER INTELLIGENCE VIEW
// =====================================================================
export function RetailerIntelligenceView(props: {
  retailers: Retailer[];
  invoices: Invoice[];
  invoiceItems: InvoiceItem[];
  payments: PaymentRecord[];
  adjustments: CreditAdjustment[];
  mappings?: DistributorRetailerMapping[];
  onSaveAdjustment: (input: {
    retailer_id: string;
    type: AdjustmentType;
    amount: number;
    reference_number: string;
    reason: string;
  }) => Promise<void>;
}) {
  const rows = useMemo(
    () =>
      computeRetailerIntelligence({
        retailers: props.retailers,
        invoices: props.invoices,
        invoiceItems: props.invoiceItems,
        payments: props.payments,
        adjustments: props.adjustments,
      }),
    [props.retailers, props.invoices, props.invoiceItems, props.payments, props.adjustments]
  );

  const [selectedRetailerId, setSelectedRetailerId] = useState<string>('');
  const selectedRow = useMemo(
    () => rows.find((r) => r.retailer.retailer_id === selectedRetailerId) || rows[0] || null,
    [rows, selectedRetailerId]
  );

  const [openingInput, setOpeningInput] = useState('');
  const [openingRef, setOpeningRef] = useState('OPENING-BAL-RECON');
  const [savingOpening, setSavingOpening] = useState(false);

  const handleSetOpeningBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRow) return;
    const amt = Number(openingInput);
    if (!Number.isFinite(amt) || amt < 0) return;
    setSavingOpening(true);
    try {
      await props.onSaveAdjustment({
        retailer_id: selectedRow.retailer.retailer_id,
        type: 'OPENING_BALANCE',
        amount: amt,
        reference_number: openingRef.trim() || 'OPENING-BAL',
        reason: 'Admin-verified opening balance reconciliation',
      });
      setOpeningInput('');
    } finally {
      setSavingOpening(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200">
          <h2 className="text-sm font-bold text-slate-900">
            Retailer Intelligence — Purchases, Payments & Ledger Balances
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Calculates pending balances strictly using verified payments, approved adjustments, and verified opening balances. Duplicates are never double-counted.
          </p>
        </div>

        {rows.length === 0 ? (
          <div className="p-8 text-xs text-slate-500">No retailers registered yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="py-3 px-4 font-semibold">Retailer</th>
                  <th className="py-3 px-4 font-semibold text-right">Bills</th>
                  <th className="py-3 px-4 font-semibold text-right">Total Billed</th>
                  <th className="py-3 px-4 font-semibold text-right">Verified Paid</th>
                  <th className="py-3 px-4 font-semibold text-right">Credits</th>
                  <th className="py-3 px-4 font-semibold text-right">Total Outstanding</th>
                  <th className="py-3 px-4 font-semibold">Frequency</th>
                  <th className="py-3 px-4 font-semibold text-right">Breakdown</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => {
                  const isSelected = selectedRow?.retailer.retailer_id === r.retailer.retailer_id;
                  return (
                    <tr
                      key={r.retailer.retailer_id}
                      className={isSelected ? 'bg-navy-50/50' : 'hover:bg-slate-50/70'}
                    >
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-900">
                          {r.retailer.shop_name}
                          {r.retailer.is_provisional && (
                            <span className="ml-2 text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                              Provisional
                            </span>
                          )}
                        </p>
                        <p className="font-mono text-[11px] text-slate-500">
                          {r.retailer.mobile || 'No mobile on file'}{' '}
                          {r.retailer.gstin ? `· ${r.retailer.gstin}` : ''}
                        </p>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{r.invoiceCount}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                        {formatINR(r.totalBilled)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                        {formatINR(r.totalVerifiedPayments)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                        {formatINR(r.totalApprovedAdjustments)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-bold">
                        {r.reconciliationRequired || r.totalOutstanding === null ? (
                          <span className="text-amber-700 font-sans font-semibold">
                            Reconciliation Required
                          </span>
                        ) : (
                          <span className={r.totalOutstanding > 0 ? 'text-red-700' : 'text-emerald-700'}>
                            {formatINR(r.totalOutstanding)}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                        {r.purchaseFrequencyLabel}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => setSelectedRetailerId(r.retailer.retailer_id)}
                          className="px-2.5 py-1 text-xs font-semibold text-navy-900 bg-navy-50 rounded-md hover:bg-navy-100 whitespace-nowrap"
                        >
                          {isSelected ? 'Viewing' : 'Inspect'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selectedRow && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Product Demand */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900">
              Top Product Demand — {selectedRow.retailer.shop_name}
            </h3>
            {selectedRow.topProducts.length === 0 ? (
              <p className="text-xs text-slate-500">No line items extracted for this retailer yet.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {selectedRow.topProducts.map((p) => (
                  <div key={p.name} className="py-2 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 truncate">{p.name}</p>
                      <p className="text-slate-500 font-mono">Qty: {p.quantity}</p>
                    </div>
                    <span className="font-mono font-semibold text-slate-900 shrink-0">
                      {formatINR(p.value)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Manufacturer & Distributor Purchases */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Manufacturer-wise Purchases</h3>
              {selectedRow.byManufacturer.length === 0 ? (
                <p className="text-xs text-slate-500 mt-1">No purchases recorded.</p>
              ) : (
                <div className="mt-2 divide-y divide-slate-100">
                  {selectedRow.byManufacturer.map((m) => (
                    <div key={m.name} className="py-1.5 flex items-center justify-between text-xs">
                      <span className="text-slate-700 truncate">{m.name} ({m.count})</span>
                      <span className="font-mono font-semibold text-slate-900">{formatINR(m.amount)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="border-t border-slate-100 pt-3">
              <h3 className="text-sm font-bold text-slate-900">Distributor-wise Purchases</h3>
              {selectedRow.byDistributor.length === 0 ? (
                <p className="text-xs text-slate-500 mt-1">No purchases recorded.</p>
              ) : (
                <div className="mt-2 divide-y divide-slate-100">
                  {selectedRow.byDistributor.map((d) => (
                    <div key={d.name} className="py-1.5 flex items-center justify-between text-xs">
                      <span className="text-slate-700 truncate">{d.name} ({d.count})</span>
                      <span className="font-mono font-semibold text-slate-900">{formatINR(d.amount)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Opening Balance Reconciliation Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900">Reconcile Opening Balance</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              {selectedRow.reconciliationRequired
                ? 'Previous balance is currently unknown. Set a verified opening balance (0 if starting fresh) so WhatsApp and ledger notifications include total pending balance.'
                : `Verified opening balance is active (${formatINR(selectedRow.retailer.opening_balance ?? 0)}). You can update it below with an audit reference.`}
            </p>
            <form onSubmit={handleSetOpeningBalance} className="space-y-3 pt-1">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Verified Opening Balance (INR)
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  required
                  value={openingInput}
                  onChange={(e) => setOpeningInput(e.target.value)}
                  placeholder="e.g., 10000 or 0"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Ledger Reference
                </label>
                <input
                  required
                  value={openingRef}
                  onChange={(e) => setOpeningRef(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <button
                type="submit"
                disabled={savingOpening}
                className="w-full py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50"
              >
                {savingOpening ? 'Saving...' : 'Verify & Set Opening Balance'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Multi-Distributor to Retailer Mapping Table */}
      {props.mappings && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200">
            <h3 className="text-sm font-bold text-slate-900">
              Distributor–Retailer Mapping Records ({props.mappings.length})
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Many-to-many relationships automatically created and updated from verified invoices without overwriting other distributors.
            </p>
          </div>
          {props.mappings.length === 0 ? (
            <div className="p-6 text-xs text-slate-500">No distributor–retailer mappings recorded yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="py-2.5 px-4 font-semibold">Distributor</th>
                    <th className="py-2.5 px-4 font-semibold">Retailer & GSTIN</th>
                    <th className="py-2.5 px-4 font-semibold">Source</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Conf.</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Bills</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Total Value</th>
                    <th className="py-2.5 px-4 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {props.mappings.map((m) => (
                    <tr key={m.mapping_id}>
                      <td className="py-2.5 px-4 text-slate-900 font-medium">
                        {m.distributor_name || m.distributor_id}
                      </td>
                      <td className="py-2.5 px-4">
                        <span className="font-semibold text-slate-900">
                          {m.retailer_name || m.retailer_id}
                        </span>
                        <span className="block font-mono text-[11px] text-slate-500">
                          {m.retailer_gstin || '—'}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-700">
                        {m.mapping_source}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                        {Math.round((m.mapping_confidence || 0) * 100)}%
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                        {m.total_invoice_count}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold">
                        {formatINR(m.total_invoice_value)}
                      </td>
                      <td className="py-2.5 px-4">
                        <span
                          className={`text-xs font-semibold ${
                            m.relationship_status === 'ACTIVE'
                              ? 'text-emerald-700'
                              : m.relationship_status === 'PROVISIONAL'
                              ? 'text-amber-700'
                              : 'text-slate-500'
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
      )}
    </div>
  );
}

// =====================================================================
// C. DISTRIBUTOR INTELLIGENCE VIEW
// =====================================================================
export function DistributorIntelligenceView(props: {
  distributors: Distributor[];
  invoices: Invoice[];
}) {
  const rows = useMemo(
    () =>
      computeDistributorIntelligence({
        distributors: props.distributors,
        invoices: props.invoices,
      }),
    [props.distributors, props.invoices]
  );

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="p-4 border-b border-slate-200">
        <h2 className="text-sm font-bold text-slate-900">
          Distributor Intelligence — Upload Volume, Quality & Compliance
        </h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Tracks total bills uploaded, net non-duplicate billing value, retailers supplied, upload cadence, AI review/failure counts, duplicate alerts, and hidden bills.
        </p>
      </div>

      {rows.length === 0 ? (
        <div className="p-8 text-xs text-slate-500">No distributors registered yet.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="py-3 px-4 font-semibold">Distributor</th>
                <th className="py-3 px-4 font-semibold text-right">Uploaded</th>
                <th className="py-3 px-4 font-semibold text-right">Net Invoice Value</th>
                <th className="py-3 px-4 font-semibold text-right">Retailers Supplied</th>
                <th className="py-3 px-4 font-semibold">Upload Frequency</th>
                <th className="py-3 px-4 font-semibold text-right">Failed / Review</th>
                <th className="py-3 px-4 font-semibold text-right">Duplicates</th>
                <th className="py-3 px-4 font-semibold text-right">Hidden Bills</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => (
                <tr key={r.distributor.distributor_id} className="hover:bg-slate-50/70">
                  <td className="py-3 px-4">
                    <p className="font-semibold text-slate-900">{r.distributor.name}</p>
                    <p className="font-mono text-[11px] text-slate-500">{r.distributor.gstin}</p>
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                    {r.totalInvoicesUploaded}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-950">
                    {formatINR(r.totalInvoiceValue)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    {r.retailersSupplied}
                  </td>
                  <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                    {r.uploadFrequencyLabel}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    <span className={r.failedProcessingCount > 0 ? 'text-red-700 font-semibold' : 'text-slate-500'}>
                      {r.failedProcessingCount}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    <span className={r.duplicateAlertCount > 0 ? 'text-amber-700 font-semibold' : 'text-slate-500'}>
                      {r.duplicateAlertCount}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    <span className={r.hiddenByDistributorCount > 0 ? 'text-amber-700 font-semibold' : 'text-slate-500'}>
                      {r.hiddenByDistributorCount}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// =====================================================================
// D. PAYMENT INTELLIGENCE VIEW (Ageing Buckets + UTR Verification + Credit Notes)
// =====================================================================
export function PaymentIntelligenceView(props: {
  retailers: Retailer[];
  invoices: Invoice[];
  payments: PaymentRecord[];
  adjustments: CreditAdjustment[];
  onVerifyPayment: (pay: PaymentRecord, approve: boolean) => Promise<void>;
  onSaveAdjustment: (input: {
    retailer_id: string;
    invoice_id?: string;
    type: AdjustmentType;
    amount: number;
    reference_number: string;
    reason: string;
  }) => Promise<void>;
  onVoidAdjustment: (adjustmentId: string) => Promise<void>;
}) {
  const ageing = useMemo(
    () => computePaymentAgeingBuckets(props.invoices, props.payments),
    [props.invoices, props.payments]
  );

  const [adjForm, setAdjForm] = useState<{
    retailer_id: string;
    type: AdjustmentType;
    amount: string;
    reference_number: string;
    reason: string;
  }>({
    retailer_id: '',
    type: 'CREDIT_NOTE',
    amount: '',
    reference_number: '',
    reason: '',
  });
  const [submittingAdj, setSubmittingAdj] = useState(false);

  const handleAdjSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjForm.retailer_id || !adjForm.reference_number.trim()) return;
    setSubmittingAdj(true);
    try {
      await props.onSaveAdjustment({
        retailer_id: adjForm.retailer_id,
        type: adjForm.type,
        amount: Number(adjForm.amount) || 0,
        reference_number: adjForm.reference_number.trim(),
        reason: adjForm.reason.trim() || `${adjForm.type} approved by Admin`,
      });
      setAdjForm({
        retailer_id: '',
        type: 'CREDIT_NOTE',
        amount: '',
        reference_number: '',
        reason: '',
      });
    } finally {
      setSubmittingAdj(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Ageing of Outstanding Invoices */}
      <div>
        <h2 className="text-sm font-bold text-slate-900 mb-3">
          Ageing of Outstanding Invoices (Excludes Duplicates & Verified Paid Amounts)
        </h2>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            { label: '0–30 Days', data: ageing.bucket0to30, tone: 'text-slate-950' },
            { label: '31–60 Days', data: ageing.bucket31to60, tone: 'text-amber-700' },
            { label: '61–90 Days', data: ageing.bucket61to90, tone: 'text-amber-800' },
            { label: 'Above 90 Days', data: ageing.bucket90Plus, tone: 'text-red-700' },
          ].map((b) => (
            <div key={b.label} className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500 font-medium">{b.label}</p>
              <p className={`mt-1 text-xl font-bold font-mono tabular-nums ${b.tone}`}>
                {formatINR(b.data.amount)}
              </p>
              <p className="text-[11px] text-slate-500 mt-1 font-mono">
                {b.data.count} open bill{b.data.count === 1 ? '' : 's'}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* Payment Verification Queue */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200">
          <h2 className="text-sm font-bold text-slate-900">
            Retailer Payment Verification Queue & Verified History
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Only verified payments reduce a retailer&apos;s pending balance. Retailers cannot self-mark invoices Paid.
          </p>
        </div>
        {props.payments.length === 0 ? (
          <div className="p-8 text-xs text-slate-500">No payment confirmations submitted yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="py-3 px-4 font-semibold">Invoice ID</th>
                  <th className="py-3 px-4 font-semibold">Retailer</th>
                  <th className="py-3 px-4 font-semibold">Method & UTR</th>
                  <th className="py-3 px-4 font-semibold text-right">Amount</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold">Submitted</th>
                  <th className="py-3 px-4 font-semibold text-right">Admin Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {props.payments.map((pay) => {
                  const retName =
                    props.retailers.find((r) => r.retailer_id === pay.retailer_id)?.shop_name ||
                    pay.retailer_id;
                  return (
                    <tr key={pay.payment_id}>
                      <td className="py-3 px-4 font-mono text-slate-900">{pay.invoice_id}</td>
                      <td className="py-3 px-4 text-slate-700 font-medium">{retName}</td>
                      <td className="py-3 px-4">
                        <span className="font-semibold text-slate-900">{pay.method}</span>
                        <span className="block font-mono text-slate-600">{pay.reference_number}</span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                        {formatINR(pay.amount)}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`font-semibold ${
                            pay.status === 'VERIFIED'
                              ? 'text-emerald-700'
                              : pay.status === 'REJECTED'
                              ? 'text-red-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {pay.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-500">
                        {formatTimestamp(pay.created_at)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        {pay.status === 'SUBMITTED' && (
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => props.onVerifyPayment(pay, true)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-emerald-700 rounded-md hover:bg-emerald-800 whitespace-nowrap"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Verify Paid
                            </button>
                            <button
                              type="button"
                              onClick={() => props.onVerifyPayment(pay, false)}
                              className="px-2.5 py-1.5 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-md hover:bg-red-100"
                            >
                              Reject
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Approved Credit Notes & Adjustments */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <form
          onSubmit={handleAdjSubmit}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 h-fit"
        >
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Plus className="w-4 h-4 text-navy-700" />
            Record Credit Note / Adjustment
          </h3>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Retailer</label>
            <select
              required
              value={adjForm.retailer_id}
              onChange={(e) => setAdjForm({ ...adjForm, retailer_id: e.target.value })}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
            >
              <option value="">-- Select Retailer --</option>
              {props.retailers.map((r) => (
                <option key={r.retailer_id} value={r.retailer_id}>
                  {r.shop_name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Entry Type</label>
            <select
              value={adjForm.type}
              onChange={(e) => setAdjForm({ ...adjForm, type: e.target.value as AdjustmentType })}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
            >
              <option value="CREDIT_NOTE">Approved Credit Note (Reduces Balance)</option>
              <option value="ADJUSTMENT">Authorized Adjustment (Reduces Balance)</option>
              <option value="OPENING_BALANCE">Verified Opening Balance</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Amount (INR)</label>
            <input
              type="number"
              min={0}
              step="0.01"
              required
              value={adjForm.amount}
              onChange={(e) => setAdjForm({ ...adjForm, amount: e.target.value })}
              placeholder="2500"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Reference #</label>
            <input
              required
              value={adjForm.reference_number}
              onChange={(e) => setAdjForm({ ...adjForm, reference_number: e.target.value })}
              placeholder="CN-2026-014"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Reason / Audit Note</label>
            <input
              required
              value={adjForm.reason}
              onChange={(e) => setAdjForm({ ...adjForm, reason: e.target.value })}
              placeholder="Damaged stock return credit note"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
          </div>
          <button
            type="submit"
            disabled={submittingAdj}
            className="w-full py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50"
          >
            {submittingAdj ? 'Saving...' : 'Approve & Record Entry'}
          </button>
        </form>

        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200">
            <h3 className="text-sm font-bold text-slate-900">
              Credit Notes, Adjustments & Opening Balances ({props.adjustments.length})
            </h3>
          </div>
          {props.adjustments.length === 0 ? (
            <div className="p-8 text-xs text-slate-500">
              No credit notes or balance adjustments recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Retailer</th>
                    <th className="py-3 px-4 font-semibold">Type & Ref</th>
                    <th className="py-3 px-4 font-semibold text-right">Amount</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                    <th className="py-3 px-4 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {props.adjustments.map((adj) => {
                    const retName =
                      props.retailers.find((r) => r.retailer_id === adj.retailer_id)?.shop_name ||
                      adj.retailer_id;
                    return (
                      <tr key={adj.adjustment_id}>
                        <td className="py-3 px-4 font-medium text-slate-900">{retName}</td>
                        <td className="py-3 px-4">
                          <span className="font-mono font-semibold text-slate-900">{adj.type}</span>
                          <span className="block text-slate-500">
                            {adj.reference_number} · {adj.reason}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                          {formatINR(adj.amount)}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={
                              adj.status === 'APPROVED'
                                ? 'text-emerald-700 font-semibold'
                                : 'text-slate-400 line-through'
                            }
                          >
                            {adj.status}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          {adj.status === 'APPROVED' && (
                            <button
                              type="button"
                              onClick={() => props.onVoidAdjustment(adj.adjustment_id)}
                              className="inline-flex items-center gap-1 text-red-700 font-semibold hover:underline"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Void
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// =====================================================================
// E. AI PROCESSING MONITOR VIEW
// =====================================================================
const MONITOR_STAGES: Array<{ id: PipelineStage; label: string }> = [
  { id: 'UPLOADED', label: 'Uploaded' },
  { id: 'PROCESSING', label: 'Processing' },
  { id: 'AI_EXTRACTION_COMPLETED', label: 'AI Extracted' },
  { id: 'RETAILER_IDENTIFIED', label: 'Retailer Matched' },
  { id: 'INVOICE_VALIDATED', label: 'Validated' },
  { id: 'DUPLICATE_CHECK_COMPLETED', label: 'Dup Check Done' },
  { id: 'PENDING_AMOUNT_CALCULATED', label: 'Pending Calc.' },
  { id: 'WHATSAPP_QUEUED', label: 'WA Queued' },
  { id: 'WHATSAPP_SENT', label: 'WA Sent' },
  { id: 'DELIVERED', label: 'Delivered' },
  { id: 'TEST_DOCUMENT_BLOCKED', label: 'Test Doc Blocked' },
  { id: 'SELLER_DISTRIBUTOR_MISMATCH', label: 'GSTIN Mismatch' },
  { id: 'UNMATCHED_EXCEPTION', label: 'Unmatched Exc.' },
  { id: 'NEEDS_RETRY', label: 'Needs Retry' },
  { id: 'EXTRACTION_FAILED', label: 'Extraction Fail' },
  { id: 'TERMINAL_EXCEPTION', label: 'Terminal Exc.' },
];

export function AIProcessingMonitorView(props: {
  invoices: Invoice[];
  events: InvoiceEvent[];
  processingJobs?: InvoiceProcessingJob[];
  extractionLogs?: InvoiceExtractionLog[];
  extractionStatus?: ExtractionStatusResponse | null;
  onInspectInvoice: (inv: Invoice) => void;
  onReprocessInvoice: (invoiceId: string) => Promise<void>;
}) {
  const [reprocessingId, setReprocessingId] = useState<string | null>(null);

  const stageCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const inv of props.invoices) {
      let stage: string = inv.pipeline_stage || '';
      if (!stage) {
        stage =
          inv.processing_status === 'EXTRACTION_FAILED'
            ? 'EXTRACTION_FAILED'
            : inv.processing_status === 'FAILED'
            ? 'TERMINAL_EXCEPTION'
            : inv.whatsapp_status === 'DELIVERED'
            ? 'DELIVERED'
            : inv.whatsapp_status === 'SENT'
            ? 'WHATSAPP_SENT'
            : inv.whatsapp_status === 'QUEUED'
            ? 'WHATSAPP_QUEUED'
            : inv.processing_status === 'COMPLETED' || inv.processing_status === 'VERIFIED'
            ? 'PENDING_AMOUNT_CALCULATED'
            : inv.processing_status === 'PROCESSING'
            ? 'PROCESSING'
            : 'UPLOADED';
      }
      // Normalize legacy aliases into canonical stage buckets
      if (stage === 'UPLOAD_RECEIVED') stage = 'UPLOADED';
      if (stage === 'AI_EXTRACTION_STARTED') stage = 'PROCESSING';
      if (stage === 'VALIDATION_COMPLETED') stage = 'INVOICE_VALIDATED';
      if (stage === 'WHATSAPP_DELIVERED') stage = 'DELIVERED';
      if (stage === 'PROCESSING_FAILED' || stage === 'FAILED') stage = 'TERMINAL_EXCEPTION';
      map.set(stage, (map.get(stage) || 0) + 1);
    }
    return map;
  }, [props.invoices]);

  const handleRerun = async (invoiceId: string) => {
    setReprocessingId(invoiceId);
    try {
      await props.onReprocessInvoice(invoiceId);
    } finally {
      setReprocessingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Stage Summary Strip */}
      <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-2.5">
        {MONITOR_STAGES.map((st) => {
          const count = stageCounts.get(st.id) || 0;
          const tone =
            st.id === 'EXTRACTION_FAILED' ||
            st.id === 'TERMINAL_EXCEPTION' ||
            st.id === 'SELLER_DISTRIBUTOR_MISMATCH'
              ? 'text-red-700'
              : st.id === 'NEEDS_RETRY' || st.id === 'UNMATCHED_EXCEPTION'
              ? 'text-amber-700'
              : st.id === 'DELIVERED' ||
                st.id === 'WHATSAPP_SENT' ||
                st.id === 'PENDING_AMOUNT_CALCULATED' ||
                st.id === 'INVOICE_VALIDATED'
              ? 'text-emerald-700'
              : 'text-slate-950';
          return (
            <div key={st.id} className="bg-white border border-slate-200 rounded-lg p-3">
              <p className="text-[11px] text-slate-500 leading-tight">{st.label}</p>
              <p className={`mt-1 text-lg font-bold font-mono tabular-nums ${tone}`}>{count}</p>
            </div>
          );
        })}
      </div>

      {/* Extraction Providers & Quota Circuit Breakers */}
      {props.extractionStatus && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900">
              Extraction Providers & Quota Circuit Breakers
            </h2>
            <span className="text-[11px] font-mono text-slate-500">
              Version: {props.extractionStatus.processingVersion} · Primary: {props.extractionStatus.primaryProvider}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {props.extractionStatus.providers.map((p) => (
              <div
                key={`${p.provider}-${p.model}`}
                className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-1 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-bold text-slate-900 truncate">
                    {p.provider} · {p.model}
                  </span>
                  <span
                    className={`text-[10px] font-semibold uppercase whitespace-nowrap ${
                      p.circuit_open
                        ? 'text-amber-700'
                        : p.active
                        ? 'text-emerald-700'
                        : 'text-slate-500'
                    }`}
                  >
                    {p.circuit_open ? 'Cooldown' : p.active ? 'Ready' : 'Inactive'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600">{p.reason}</p>
                {p.circuit_reset_at && (
                  <p className="text-[11px] font-mono text-amber-800">
                    Reset: {formatTimestamp(p.circuit_reset_at)}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Live Backend Processing Queue */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Cpu className="w-4 h-4 text-navy-700" />
              Backend Automatic AI Processing Pipeline
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Invisible to distributors. Monitor every invoice stage from upload receipt through Gemini extraction, validation, balance calculation, and WhatsApp dispatch.
            </p>
          </div>
        </div>

        {props.invoices.length === 0 ? (
          <div className="p-8 text-xs text-slate-500">No uploads received yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="py-3 px-4 font-semibold">Invoice / File</th>
                  <th className="py-3 px-4 font-semibold">Distributor</th>
                  <th className="py-3 px-4 font-semibold">Matched Retailer</th>
                  <th className="py-3 px-4 font-semibold">Pipeline Stage</th>
                  <th className="py-3 px-4 font-semibold">AI Status</th>
                  <th className="py-3 px-4 font-semibold">WhatsApp</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {props.invoices.map((inv) => (
                  <tr key={inv.invoice_id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4">
                      <p className="font-mono font-semibold text-slate-900">{inv.invoice_number}</p>
                      <p className="text-[11px] text-slate-500 truncate max-w-[200px]">
                        {inv.original_file_name || inv.invoice_id}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-slate-700">
                      {inv.distributor_name || inv.distributor_id}
                    </td>
                    <td className="py-3 px-4 text-slate-700">
                      {inv.retailer_name || 'Unmatched'}
                      {inv.retailer_match_method && inv.retailer_match_method !== 'NONE' && (
                        <span className="block text-[11px] font-mono text-slate-500">
                          {inv.retailer_match_method}
                          {inv.mapping_id ? ` · mapped` : ''}
                        </span>
                      )}
                      {inv.reconciliation_required && (
                        <span className="block text-[11px] text-amber-700 font-medium">
                          NOT_RECONCILED
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <PipelineStageText stage={inv.pipeline_stage} />
                      {(inv.retry_count ?? 0) > 0 && (
                        <span className="block text-[11px] font-mono text-slate-500">
                          Retries: {inv.retry_count}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <ProcessingStatusText status={inv.processing_status} />
                      {inv.last_error && (
                        <span className="block text-[11px] text-red-700 max-w-[200px] truncate" title={inv.last_error}>
                          {inv.last_error}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <WhatsAppStatusText status={inv.whatsapp_status} />
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => props.onInspectInvoice(inv)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-navy-900 bg-navy-50 rounded-md hover:bg-navy-100 whitespace-nowrap"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Inspect
                        </button>
                        <button
                          type="button"
                          disabled={reprocessingId === inv.invoice_id}
                          onClick={() => handleRerun(inv.invoice_id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                        >
                          <RotateCw className="w-3.5 h-3.5" />
                          {reprocessingId === inv.invoice_id ? 'Running...' : 'Re-run AI'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Persistent Processing Jobs (Idempotency Queue) */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200">
          <h3 className="text-sm font-bold text-slate-900">
            Processing Queue Jobs ({props.processingJobs?.length || 0})
          </h3>
        </div>
        {!props.processingJobs || props.processingJobs.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">No processing jobs recorded yet.</div>
        ) : (
          <div className="overflow-x-auto max-h-72 overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-4 font-semibold">Invoice ID</th>
                  <th className="py-2.5 px-4 font-semibold">Status</th>
                  <th className="py-2.5 px-4 font-semibold">Provider / Model</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Attempts</th>
                  <th className="py-2.5 px-4 font-semibold">Next Retry</th>
                  <th className="py-2.5 px-4 font-semibold">Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {props.processingJobs.slice(0, 40).map((job) => (
                  <tr key={job.job_id}>
                    <td className="py-2 px-4 font-mono text-slate-900 whitespace-nowrap">{job.invoice_id}</td>
                    <td className={`py-2 px-4 font-semibold whitespace-nowrap ${
                      job.status === 'COMPLETED'
                        ? 'text-emerald-700'
                        : job.status === 'NEEDS_RETRY'
                        ? 'text-amber-700'
                        : job.status === 'FAILED'
                        ? 'text-red-700'
                        : 'text-slate-700'
                    }`}>
                      {job.status}{job.quota_exhausted ? ' (Quota)' : ''}
                    </td>
                    <td className="py-2 px-4 font-mono text-slate-600 whitespace-nowrap">
                      {job.provider ? `${job.provider}${job.model ? ` · ${job.model}` : ''}` : '—'}
                    </td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums">{job.attempt_count}</td>
                    <td className="py-2 px-4 font-mono text-slate-500 whitespace-nowrap">
                      {job.next_retry_at ? formatTimestamp(job.next_retry_at) : '—'}
                    </td>
                    <td className="py-2 px-4 text-red-700 max-w-[260px] truncate" title={job.last_error || ''}>
                      {job.last_error || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Extraction Provider Attempt Logs */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200">
          <h3 className="text-sm font-bold text-slate-900">
            AI Extraction Attempt Logs ({props.extractionLogs?.length || 0})
          </h3>
        </div>
        {!props.extractionLogs || props.extractionLogs.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">No extraction attempts logged yet.</div>
        ) : (
          <div className="overflow-x-auto max-h-72 overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-4 font-semibold">Invoice</th>
                  <th className="py-2.5 px-4 font-semibold">Provider / Model</th>
                  <th className="py-2.5 px-4 font-semibold">Status</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Duration</th>
                  <th className="py-2.5 px-4 font-semibold">Details</th>
                  <th className="py-2.5 px-4 font-semibold">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {props.extractionLogs.slice(0, 40).map((log) => (
                  <tr key={log.log_id}>
                    <td className="py-2 px-4 font-mono text-slate-900 whitespace-nowrap">{log.invoice_id}</td>
                    <td className="py-2 px-4 font-mono text-slate-700 whitespace-nowrap">
                      {log.provider} · {log.model}
                    </td>
                    <td className={`py-2 px-4 font-semibold whitespace-nowrap ${
                      log.status === 'SUCCESS'
                        ? 'text-emerald-700'
                        : log.status === 'QUOTA_EXHAUSTED' || log.status === 'RATE_LIMITED' || log.status === 'SKIPPED_CIRCUIT_OPEN'
                        ? 'text-amber-700'
                        : 'text-red-700'
                    }`}>
                      {log.status}
                    </td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                      {(log.duration_ms / 1000).toFixed(1)}s
                    </td>
                    <td className="py-2 px-4 text-slate-600 max-w-[260px] truncate" title={log.error_message || ''}>
                      {log.error_message || (typeof log.confidence === 'number' ? `Confidence ${Math.round(log.confidence * 100)}%` : 'OK')}
                    </td>
                    <td className="py-2 px-4 font-mono text-slate-500 whitespace-nowrap">
                      {formatTimestamp(log.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Recent Stage Event Feed */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200">
          <h3 className="text-sm font-bold text-slate-900">
            Recent Backend Pipeline Events ({props.events.length})
          </h3>
        </div>
        {props.events.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">No backend pipeline events recorded yet.</div>
        ) : (
          <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
            {props.events.slice(0, 40).map((evt) => (
              <div
                key={evt.event_id}
                className="px-4 py-2.5 flex items-start justify-between gap-4 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-slate-900">{evt.event_type}</span>
                    <span className="font-mono text-[11px] text-slate-400">{evt.invoice_id}</span>
                  </div>
                  <p className="text-slate-600 mt-0.5">{evt.description}</p>
                </div>
                <span className="font-mono text-slate-500 whitespace-nowrap shrink-0">
                  {formatTimestamp(evt.created_at)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// Helper banner if needed
export function ReconciliationNoticeBanner({ message }: { message: string }) {
  return (
    <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center gap-2">
      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
      <span>{message}</span>
    </div>
  );
}
