import React, { useEffect, useState } from 'react';
import { CheckCircle2, Eye, QrCode, Upload, XCircle } from 'lucide-react';
import type {
  Distributor,
  DistributorSubscription,
  SubscriptionPayment,
  SystemSetting,
  UserProfile,
} from '../../types/domain';
import {
  adjustDistributorSubscriptionOnBackend,
  fetchAuthenticatedBlobUrl,
  fetchPlatformUpiConfig,
  reviewSubscriptionPaymentOnBackend,
  uploadAdminUpiQrImage,
  type PlatformUpiConfig,
} from '../../services/apiClient';
import {
  formatFirestoreTimestamp,
  savePlatformSettings,
} from '../../services/firestoreService';
import {
  DEFAULT_ANNUAL_SUBSCRIPTION_PRICE,
  DEFAULT_FREE_TRIAL_MONTHS,
  DEFAULT_SUBSCRIPTION_GRACE_DAYS,
  DEFAULT_UPI_ID,
  DEFAULT_UPI_RECEIVER_NAME,
  evaluateSubscriptionState,
} from '../../utils/platformUpgrade';

interface Props {
  distributors: Distributor[];
  subscriptions: DistributorSubscription[];
  subscriptionPayments: SubscriptionPayment[];
  settings: SystemSetting | null;
  actor: UserProfile;
  onSettingsSaved?: () => void;
}

export function AdminSubscriptionPanel({
  distributors,
  subscriptions,
  subscriptionPayments,
  settings,
  actor,
  onSettingsSaved,
}: Props) {
  const [subTab, setSubTab] = useState<'payments' | 'distributors' | 'settings'>('payments');
  const [upiConfig, setUpiConfig] = useState<PlatformUpiConfig | null>(null);
  const [qrPreviewUrl, setQrPreviewUrl] = useState<string | null>(null);
  const [proofPreviewUrl, setProofPreviewUrl] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [adjustReasonByDist, setAdjustReasonByDist] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Payment Settings Form
  const [upiId, setUpiId] = useState(settings?.upi_id || DEFAULT_UPI_ID);
  const [receiverName, setReceiverName] = useState(settings?.upi_receiver_name || DEFAULT_UPI_RECEIVER_NAME);
  const [annualPrice, setAnnualPrice] = useState(String(settings?.annual_subscription_price || DEFAULT_ANNUAL_SUBSCRIPTION_PRICE));
  const [trialMonths, setTrialMonths] = useState(String(settings?.free_trial_months || DEFAULT_FREE_TRIAL_MONTHS));
  const [graceDays, setGraceDays] = useState(String(settings?.subscription_grace_days ?? DEFAULT_SUBSCRIPTION_GRACE_DAYS));
  const [accessPolicy, setAccessPolicy] = useState<'READ_ONLY_GRACE' | 'BLOCK_UPLOADS_ON_EXPIRY' | 'FULL_RESTRICT_AFTER_GRACE'>(
    settings?.subscription_access_policy || 'READ_ONLY_GRACE',
  );
  const [reminderEnabled, setReminderEnabled] = useState(settings?.renewal_reminder_enabled ?? true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [uploadingQr, setUploadingQr] = useState(false);

  const loadUpiConfig = async () => {
    try {
      const cfg = await fetchPlatformUpiConfig();
      setUpiConfig(cfg);
      if (cfg.has_qr_image) {
        const url = await fetchAuthenticatedBlobUrl('/api/platform/upi-qr-image');
        setQrPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return url;
        });
      }
    } catch {
      // non-fatal
    }
  };

  useEffect(() => {
    void loadUpiConfig();
    return () => {
      setQrPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    };
  }, []);

  const handleReviewPayment = async (p: SubscriptionPayment, decision: 'APPROVE' | 'REJECT') => {
    setError(null);
    setNotice(null);
    if (decision === 'REJECT' && rejectReason.trim().length < 3) {
      setError('Enter a rejection reason (min 3 characters).');
      return;
    }
    setBusyId(p.payment_id);
    try {
      const res = await reviewSubscriptionPaymentOnBackend({
        paymentId: p.payment_id,
        decision,
        rejection_reason: decision === 'REJECT' ? rejectReason.trim() : undefined,
      });
      setNotice(
        decision === 'APPROVE'
          ? `Approved UTR ${p.upi_reference}. Activated 12-month subscription (Receipt: ${res.receipt_number}).`
          : `Rejected payment ${p.payment_id}. Subscription unchanged.`,
      );
      setRejectingId(null);
      setRejectReason('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process payment review.');
    } finally {
      setBusyId(null);
    }
  };

  const handleAdjust = async (
    distributorId: string,
    action: 'EXTEND_TRIAL' | 'ACTIVATE_ANNUAL' | 'SUSPEND' | 'RESTORE',
  ) => {
    const reason = (adjustReasonByDist[distributorId] || '').trim();
    if (reason.length < 3) {
      setError('Enter an audit reason (min 3 characters) before adjusting a distributor plan.');
      return;
    }
    setError(null);
    setNotice(null);
    setBusyId(distributorId);
    try {
      await adjustDistributorSubscriptionOnBackend({
        distributorId,
        action,
        extend_days: action === 'EXTEND_TRIAL' ? 30 : undefined,
        reason,
      });
      setNotice(`Applied ${action} for ${distributorId} and logged audit entry.`);
      setAdjustReasonByDist((prev) => ({ ...prev, [distributorId]: '' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Adjustment failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSavingSettings(true);
    try {
      await savePlatformSettings(
        {
          upi_id: upiId.trim() || DEFAULT_UPI_ID,
          upi_receiver_name: receiverName.trim() || DEFAULT_UPI_RECEIVER_NAME,
          annual_subscription_price: Math.max(1, Number(annualPrice) || DEFAULT_ANNUAL_SUBSCRIPTION_PRICE),
          free_trial_months: Math.max(1, Math.min(24, Number(trialMonths) || DEFAULT_FREE_TRIAL_MONTHS)),
          subscription_grace_days: Math.max(0, Math.min(90, Number(graceDays) || 0)),
          subscription_access_policy: accessPolicy,
          renewal_reminder_enabled: reminderEnabled,
        },
        actor,
      );
      setNotice('UPI & subscription settings saved.');
      await loadUpiConfig();
      onSettingsSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save payment settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleQrUpload = async (file: File) => {
    setError(null);
    setNotice(null);
    setUploadingQr(true);
    try {
      const res = await uploadAdminUpiQrImage(file);
      setNotice(
        `Exact PhonePe QR uploaded (${res.upi_qr_file_name}). Preserved byte-for-byte in ${res.upi_qr_storage_path}.`,
      );
      await loadUpiConfig();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload PhonePe QR image.');
    } finally {
      setUploadingQr(false);
    }
  };

  const subByDist = new Map(subscriptions.map((s) => [s.distributor_id, s]));
  const pendingCount = subscriptionPayments.filter((p) => p.status === 'PENDING_VERIFICATION').length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {[
          { id: 'payments', label: `UPI Payment Queue (${pendingCount} pending)` },
          { id: 'distributors', label: `Distributor Plans (${distributors.length})` },
          { id: 'settings', label: 'Payment & QR Settings' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id as typeof subTab)}
            className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors ${
              subTab === t.id
                ? 'bg-navy-900 text-white'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">{error}</div>
      )}
      {notice && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">{notice}</div>
      )}

      {subTab === 'payments' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">Submitted</th>
                  <th className="px-4 py-3">Distributor</th>
                  <th className="px-4 py-3">UTR Reference</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3">Proof</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {subscriptionPayments.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                      No UPI subscription payments submitted yet.
                    </td>
                  </tr>
                ) : (
                  subscriptionPayments.map((p) => (
                    <tr key={p.payment_id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                        {formatFirestoreTimestamp(p.submitted_at)}
                      </td>
                      <td className="px-4 py-3 font-semibold text-slate-900">
                        {p.distributor_name || p.distributor_id}
                      </td>
                      <td className="px-4 py-3 font-mono font-bold text-slate-900">
                        {p.upi_reference}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold tabular-nums">
                        ₹{Number(p.amount).toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3">
                        {p.payment_proof_path ? (
                          <button
                            type="button"
                            onClick={async () => {
                              const url = await fetchAuthenticatedBlobUrl(
                                `/api/platform/proof-file?path=${encodeURIComponent(p.payment_proof_path!)}`,
                              );
                              if (url) setProofPreviewUrl(url);
                              else setError('Could not load screenshot.');
                            }}
                            className="inline-flex items-center gap-1 text-blue-700 font-semibold hover:underline"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            View
                          </button>
                        ) : (
                          <span className="text-slate-400">None</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border font-semibold text-[11px] ${
                            p.status === 'VERIFIED'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : p.status === 'REJECTED'
                                ? 'bg-red-50 text-red-800 border-red-200'
                                : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {p.status === 'VERIFIED' && <CheckCircle2 className="w-3 h-3" />}
                          {p.status === 'REJECTED' && <XCircle className="w-3 h-3" />}
                          {p.status.replace(/_/g, ' ')}
                        </span>
                        {p.receipt_number && (
                          <div className="text-[10px] font-mono text-slate-400">{p.receipt_number}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {p.status === 'PENDING_VERIFICATION' ? (
                          rejectingId === p.payment_id ? (
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                value={rejectReason}
                                onChange={(e) => setRejectReason(e.target.value)}
                                placeholder="Reason"
                                className="w-28 px-2 py-1 text-[11px] border border-slate-300 rounded"
                              />
                              <button
                                type="button"
                                disabled={busyId === p.payment_id}
                                onClick={() => handleReviewPayment(p, 'REJECT')}
                                className="px-2 py-1 text-[11px] font-semibold text-white bg-red-700 rounded"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setRejectingId(null)}
                                className="px-1.5 py-1 text-[11px] text-slate-600"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="flex gap-1.5">
                              <button
                                type="button"
                                disabled={busyId === p.payment_id}
                                onClick={() => handleReviewPayment(p, 'APPROVE')}
                                className="px-2.5 py-1 text-[11px] font-semibold text-white bg-emerald-700 rounded hover:bg-emerald-800 disabled:opacity-50"
                              >
                                Approve (12m)
                              </button>
                              <button
                                type="button"
                                onClick={() => setRejectingId(p.payment_id)}
                                className="px-2.5 py-1 text-[11px] font-semibold text-red-700 bg-white border border-red-200 rounded hover:bg-red-50"
                              >
                                Reject
                              </button>
                            </div>
                          )
                        ) : (
                          <span className="text-slate-400">Reviewed</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'distributors' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">Distributor</th>
                  <th className="px-4 py-3">Plan & Status</th>
                  <th className="px-4 py-3">Trial / Expiry</th>
                  <th className="px-4 py-3">Audit Reason</th>
                  <th className="px-4 py-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {distributors.map((d) => {
                  const sub = subByDist.get(d.distributor_id) || null;
                  const ev = evaluateSubscriptionState({ subscription: sub });
                  return (
                    <tr key={d.distributor_id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{d.name}</div>
                        <div className="text-[11px] font-mono text-slate-400">{d.distributor_id}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-800">{sub?.plan_name || 'Onboarding Free Trial'}</div>
                        <span className="inline-flex mt-0.5 px-2 py-0.5 rounded border text-[10px] font-semibold bg-slate-50 border-slate-200">
                          {ev.badgeLabel}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                        {ev.activePeriodEndIso
                          ? `${new Date(ev.activePeriodEndIso).toLocaleDateString('en-IN')} (${ev.daysRemaining}d left)`
                          : 'Not started'}
                      </td>
                      <td className="px-4 py-3">
                        <input
                          type="text"
                          value={adjustReasonByDist[d.distributor_id] || ''}
                          onChange={(e) =>
                            setAdjustReasonByDist((prev) => ({
                              ...prev,
                              [d.distributor_id]: e.target.value,
                            }))
                          }
                          placeholder="Reason for audit log"
                          className="w-44 px-2 py-1 text-[11px] border border-slate-300 rounded"
                        />
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap space-x-1.5">
                        <button
                          type="button"
                          disabled={busyId === d.distributor_id}
                          onClick={() => handleAdjust(d.distributor_id, 'EXTEND_TRIAL')}
                          className="px-2 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded hover:bg-slate-100"
                        >
                          +30d Trial
                        </button>
                        <button
                          type="button"
                          disabled={busyId === d.distributor_id}
                          onClick={() => handleAdjust(d.distributor_id, 'ACTIVATE_ANNUAL')}
                          className="px-2 py-1 text-[11px] font-semibold text-white bg-emerald-700 rounded hover:bg-emerald-800"
                        >
                          Activate 12m
                        </button>
                        <button
                          type="button"
                          disabled={busyId === d.distributor_id}
                          onClick={() =>
                            handleAdjust(
                              d.distributor_id,
                              ev.effectiveStatus === 'SUSPENDED' ? 'RESTORE' : 'SUSPEND',
                            )
                          }
                          className="px-2 py-1 text-[11px] font-semibold text-red-700 bg-white border border-red-200 rounded hover:bg-red-50"
                        >
                          {ev.effectiveStatus === 'SUSPENDED' ? 'Restore' : 'Suspend'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'settings' && (
        <div className="grid lg:grid-cols-2 gap-6">
          <form
            onSubmit={handleSaveSettings}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
          >
            <h3 className="text-sm font-bold text-slate-900">UPI & Subscription Policy</h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">UPI ID</label>
                <input
                  type="text"
                  value={upiId}
                  onChange={(e) => setUpiId(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Receiver Name</label>
                <input
                  type="text"
                  value={receiverName}
                  onChange={(e) => setReceiverName(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Annual Price (INR)</label>
                <input
                  type="number"
                  min="1"
                  value={annualPrice}
                  onChange={(e) => setAnnualPrice(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Free Trial (Months)</label>
                <input
                  type="number"
                  min="1"
                  max="24"
                  value={trialMonths}
                  onChange={(e) => setTrialMonths(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Grace Period (Days)</label>
                <input
                  type="number"
                  min="0"
                  max="90"
                  value={graceDays}
                  onChange={(e) => setGraceDays(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Expiry Access Policy</label>
                <select
                  value={accessPolicy}
                  onChange={(e) => setAccessPolicy(e.target.value as typeof accessPolicy)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                >
                  <option value="READ_ONLY_GRACE">Allow Grace Period Uploads</option>
                  <option value="BLOCK_UPLOADS_ON_EXPIRY">Block Uploads Immediately on Expiry</option>
                  <option value="FULL_RESTRICT_AFTER_GRACE">Restrict After Grace Window</option>
                </select>
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={reminderEnabled}
                onChange={(e) => setReminderEnabled(e.target.checked)}
              />
              Enable renewal reminders (15, 7, 3, and 0 days before expiry)
            </label>
            <button
              type="submit"
              disabled={savingSettings}
              className="px-4 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50"
            >
              {savingSettings ? 'Saving...' : 'Save Payment Settings'}
            </button>
          </form>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Exact PhonePe QR Code Image</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Upload the original unmodified PhonePe QR image. RetailPulse AI preserves it
                byte-for-byte without redrawing, resizing, or regenerating.
              </p>
            </div>
            <div className="border border-slate-200 rounded-xl bg-slate-50 p-4 flex flex-col items-center justify-center min-h-[200px]">
              {qrPreviewUrl ? (
                <img
                  src={qrPreviewUrl}
                  alt="Uploaded official PhonePe QR"
                  className="max-h-64 w-auto object-contain rounded-lg border border-slate-200 bg-white"
                />
              ) : (
                <div className="text-center space-y-1.5">
                  <QrCode className="w-8 h-8 text-slate-400 mx-auto" />
                  <div className="text-xs font-semibold text-slate-700">No QR image uploaded yet</div>
                  <div className="text-[11px] text-slate-500">
                    Storage path: <span className="font-mono">platform-assets/upi-qr/phonepe-qr.png</span>
                  </div>
                </div>
              )}
            </div>
            <label className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-navy-900 bg-slate-100 border border-slate-300 rounded-lg hover:bg-slate-200 cursor-pointer">
              <Upload className="w-4 h-4" />
              {uploadingQr ? 'Uploading Original QR...' : 'Upload Original PhonePe QR Image (PNG/JPG/WEBP)'}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                disabled={uploadingQr}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void handleQrUpload(f);
                }}
              />
            </label>
            {upiConfig?.upi_qr_file_name && (
              <div className="text-[11px] text-slate-500">
                Active file: <span className="font-mono">{upiConfig.upi_qr_file_name}</span>
              </div>
            )}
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
              <h3 className="font-semibold text-sm text-slate-900">UPI Payment Proof Screenshot</h3>
              <button
                type="button"
                onClick={() => {
                  URL.revokeObjectURL(proofPreviewUrl);
                  setProofPreviewUrl(null);
                }}
                className="text-xs font-semibold text-slate-600"
              >
                Close
              </button>
            </div>
            <img src={proofPreviewUrl} alt="UPI payment proof" className="w-full rounded-lg border border-slate-200" />
          </div>
        </div>
      )}
    </div>
  );
}
