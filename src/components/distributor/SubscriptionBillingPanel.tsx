import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  QrCode,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import type { DistributorSubscription, SubscriptionPayment } from '../../types/domain';
import {
  fetchAuthenticatedBlobUrl,
  fetchPlatformUpiConfig,
  submitSubscriptionUpiPayment,
  type PlatformUpiConfig,
} from '../../services/apiClient';
import {
  downloadSubscriptionReceiptHtml,
  formatFirestoreTimestamp,
} from '../../services/firestoreService';
import {
  DEFAULT_ANNUAL_SUBSCRIPTION_PRICE,
  DEFAULT_UPI_ID,
  DEFAULT_UPI_RECEIVER_NAME,
  buildUpiPaymentIntent,
  evaluateSubscriptionState,
} from '../../utils/platformUpgrade';

interface Props {
  subscription: DistributorSubscription | null;
  payments: SubscriptionPayment[];
}

export function SubscriptionBillingPanel({ subscription, payments }: Props) {
  const [upiConfig, setUpiConfig] = useState<PlatformUpiConfig | null>(null);
  const [qrBlobUrl, setQrBlobUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [utr, setUtr] = useState('');
  const [notes, setNotes] = useState('');
  const [screenshot, setScreenshot] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    fetchPlatformUpiConfig()
      .then(async (cfg) => {
        if (!active) return;
        setUpiConfig(cfg);
        if (cfg.has_qr_image) {
          const url = await fetchAuthenticatedBlobUrl('/api/platform/upi-qr-image');
          if (!active && url) {
            URL.revokeObjectURL(url);
            return;
          }
          createdUrl = url;
          setQrBlobUrl(url);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, []);

  const evaluated = useMemo(
    () =>
      evaluateSubscriptionState({
        subscription,
        pendingPayments: payments,
        graceDays: upiConfig?.subscription_grace_days,
        accessPolicy: upiConfig?.subscription_access_policy,
      }),
    [subscription, payments, upiConfig],
  );

  const upiId = upiConfig?.upi_id || DEFAULT_UPI_ID;
  const receiverName = upiConfig?.upi_receiver_name || DEFAULT_UPI_RECEIVER_NAME;
  const price = upiConfig?.annual_subscription_price || DEFAULT_ANNUAL_SUBSCRIPTION_PRICE;
  const intentUrl =
    upiConfig?.upi_intent_url ||
    buildUpiPaymentIntent({
      upiId,
      receiverName,
      amount: price,
      note: 'RetailPulse AI Annual Subscription',
    });

  const handleCopyUpi = async () => {
    try {
      await navigator.clipboard.writeText(upiId);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError(`Copy this UPI ID manually: ${upiId}`);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (utr.trim().length < 8) {
      setError('Enter the exact 8–36 character UPI UTR / reference number.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await submitSubscriptionUpiPayment({
        upi_reference: utr.trim(),
        notes: notes.trim() || undefined,
        screenshot,
      });
      setNotice(res.message);
      setUtr('');
      setNotes('');
      setScreenshot(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit payment verification.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-slate-900">Subscription & UPI Billing</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          New distributors receive ₹0 free trial for the first 3 months from onboarding. Annual plan
          is ₹{price.toLocaleString('en-IN')} for 12 months.
        </p>
      </div>

      {/* Status Overview */}
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Current Plan</div>
          <div className="text-base font-bold text-slate-900 mt-1">
            {subscription?.plan_name || 'Onboarding Free Trial (3 Months)'}
          </div>
          <div className="mt-2 inline-flex px-2 py-0.5 rounded-md border text-[11px] font-semibold bg-slate-50 text-slate-800 border-slate-200">
            {evaluated.badgeLabel}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Days Remaining</div>
          <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {evaluated.daysRemaining}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {evaluated.activePeriodEndIso
              ? `Valid until ${new Date(evaluated.activePeriodEndIso).toLocaleDateString('en-IN')}`
              : 'Trial initializing'}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Next Renewal Amount</div>
          <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            ₹{price.toLocaleString('en-IN')}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">12 months full access</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Free Trial Window</div>
          <div className="text-xs font-semibold text-slate-900 mt-1.5">
            {subscription?.trial_start_at
              ? `${new Date(subscription.trial_start_at).toLocaleDateString('en-IN')} → ${new Date(subscription.trial_end_at).toLocaleDateString('en-IN')}`
              : '3 calendar months from onboarding'}
          </div>
        </div>
      </div>

      {evaluated.showRenewalBanner && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-950 leading-relaxed">
            <span className="font-bold">Subscription notice ({evaluated.badgeLabel}):</span> Your
            invoices, retailers, field agents, and payment history remain intact. Complete the UPI
            payment below and submit your UTR number to activate or renew 12 months upon Admin
            verification.
          </div>
        </div>
      )}

      {/* UPI Payment & Proof Submission */}
      <div className="grid lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-slate-900">Pay ₹{price.toLocaleString('en-IN')} via UPI</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Receiver: <span className="font-semibold text-slate-800">{receiverName}</span>
              </p>
            </div>
            <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0" />
          </div>

          {/* Exact Admin-uploaded QR Code (NEVER redrawn or fabricated) */}
          <div className="border border-slate-200 rounded-xl bg-slate-50 p-4 flex flex-col items-center justify-center min-h-[220px]">
            {qrBlobUrl ? (
              <img
                src={qrBlobUrl}
                alt={`Official PhonePe UPI QR for ${receiverName}`}
                className="max-h-72 w-auto object-contain rounded-lg border border-slate-200 bg-white"
              />
            ) : (
              <div className="text-center space-y-2 max-w-xs">
                <QrCode className="w-10 h-10 text-slate-400 mx-auto" />
                <div className="text-xs font-semibold text-slate-700">
                  Original PhonePe QR image pending upload
                </div>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Admin can upload the exact PhonePe QR file in Admin → Subscriptions → Payment
                  Settings. Meanwhile, pay directly using the UPI ID or button below.
                </p>
              </div>
            )}
          </div>

          {/* Copyable UPI ID */}
          <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-lg">
            <div>
              <div className="text-[11px] text-slate-500">UPI ID</div>
              <div className="text-sm font-mono font-bold text-slate-900">{upiId}</div>
            </div>
            <button
              type="button"
              onClick={handleCopyUpi}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-lg hover:bg-slate-100"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy UPI ID'}
            </button>
          </div>

          {/* Direct UPI Intent Deep Link */}
          <a
            href={intentUrl}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors"
          >
            Pay ₹{price.toLocaleString('en-IN')} using UPI
            <ExternalLink className="w-4 h-4" />
          </a>

          <p className="text-[11px] text-slate-500 leading-relaxed">
            Opening the UPI app does not automatically activate the subscription. After completing
            payment, submit your UTR / reference number on the right for Admin verification.
          </p>
        </div>

        {/* Payment Proof Form */}
        <form
          onSubmit={handleSubmit}
          className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4"
        >
          <div>
            <h3 className="text-base font-bold text-slate-900">Submit Payment Verification</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Duplicate UTR references are automatically blocked. Your subscription activates for 12
              months once Admin approves.
            </p>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
              {error}
            </div>
          )}
          {notice && (
            <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
              {notice}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              UPI Transaction / UTR Reference Number
            </label>
            <input
              type="text"
              value={utr}
              onChange={(e) => setUtr(e.target.value)}
              placeholder="e.g. 435612349876"
              required
              className="w-full px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy-700"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Payment Screenshot (Optional)
            </label>
            <label className="flex items-center justify-center gap-2 px-4 py-4 border border-dashed border-slate-300 rounded-lg bg-slate-50 hover:bg-slate-100 cursor-pointer text-xs text-slate-600">
              <Upload className="w-4 h-4 text-navy-900" />
              <span>{screenshot ? screenshot.name : 'Upload PNG, JPG, WEBP, or PDF screenshot'}</span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,application/pdf"
                className="sr-only"
                onChange={(e) => setScreenshot(e.target.files?.[0] || null)}
              />
            </label>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Notes (Optional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Paid from PhonePe / GPay / Business account"
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
          >
            {submitting ? 'Submitting...' : 'Submit for Admin Verification'}
          </button>
        </form>
      </div>

      {/* Payment History & Receipts */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50">
          <h3 className="text-sm font-bold text-slate-900">Payment History & Receipts</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-white border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Submitted</th>
                <th className="px-4 py-3">UTR Reference</th>
                <th className="px-4 py-3 text-right">Amount</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Receipt</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {payments.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                    No subscription payments submitted yet.
                  </td>
                </tr>
              ) : (
                payments.map((p) => (
                  <tr key={p.payment_id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                      {formatFirestoreTimestamp(p.submitted_at)}
                    </td>
                    <td className="px-4 py-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                      {p.upi_reference}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold tabular-nums">
                      ₹{Number(p.amount).toLocaleString('en-IN')}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-md border font-semibold text-[11px] ${
                          p.status === 'VERIFIED'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : p.status === 'REJECTED'
                              ? 'bg-red-50 text-red-800 border-red-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                        }`}
                      >
                        {p.status.replace(/_/g, ' ')}
                      </span>
                      {p.rejection_reason && (
                        <div className="text-[10px] text-red-700 mt-0.5">{p.rejection_reason}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {p.status === 'VERIFIED' ? (
                        <button
                          type="button"
                          onClick={() => downloadSubscriptionReceiptHtml(p)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded-md hover:bg-slate-100"
                        >
                          <Download className="w-3 h-3" />
                          {p.receipt_number || 'Receipt'}
                        </button>
                      ) : (
                        <span className="text-slate-400">Pending</span>
                      )}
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
