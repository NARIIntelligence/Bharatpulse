import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUpiPaymentIntent,
  calculateOnboardingTrial,
  calculateRenewalEndDate,
  computeAdminMasterMetrics,
  computeFieldCollectionSummary,
  computeOfficialRetailerOutstanding,
  computeWhatsAppTrackingSummary,
  evaluateSubscriptionState,
  isDuplicateUtr,
  isValidUtrReference,
  normalizeZohoWebhookStatus,
  shouldApplyWhatsAppStatusUpdate,
} from './platformUpgrade.js';
import type { DistributorSubscription, FieldCollection, SubscriptionPayment } from '../types/domain.js';

test('calculateOnboardingTrial grants exact 3 calendar months from actual onboarding timestamp', () => {
  const trial = calculateOnboardingTrial('2026-01-15T10:00:00.000Z', 3);
  assert.equal(trial.trial_start_at, '2026-01-15T10:00:00.000Z');
  assert.equal(trial.trial_end_at, '2026-04-15T10:00:00.000Z');

  // Month-end clamping check: Nov 30 + 3 months -> Feb 28 (non-leap year 2027)
  const clamped = calculateOnboardingTrial('2026-11-30T08:30:00.000Z', 3);
  assert.equal(clamped.trial_end_at, '2027-02-28T08:30:00.000Z');
});

test('calculateRenewalEndDate extends from remaining future end date or from approval when expired', () => {
  // Active trial still has time left -> extend from trial end
  const extended = calculateRenewalEndDate('2027-02-01T00:00:00.000Z', '2027-01-20T00:00:00.000Z', 12);
  assert.equal(extended.subscription_end_at, '2028-02-01T00:00:00.000Z');

  // Expired 10 days ago -> start 12 months from approval date
  const restarted = calculateRenewalEndDate('2027-01-01T00:00:00.000Z', '2027-01-11T00:00:00.000Z', 12);
  assert.equal(restarted.subscription_end_at, '2028-01-11T00:00:00.000Z');
});

test('buildUpiPaymentIntent generates exact PhonePe/UPI intent for ADITIYA BANSAL / ₹1,999', () => {
  const intent = buildUpiPaymentIntent({
    upiId: 'bansal.aditiya@ybl',
    receiverName: 'ADITIYA BANSAL',
    amount: 1999,
  });
  assert.equal(
    intent,
    'upi://pay?pa=bansal.aditiya%40ybl&pn=ADITIYA%20BANSAL&am=1999&cu=INR&tn=RetailPulse%20AI%20Annual%20Subscription',
  );
});

test('duplicate UTR protection rejects duplicate pending/verified UTRs but allows resubmission of rejected', () => {
  assert.equal(isValidUtrReference('123456789012'), true);
  assert.equal(isValidUtrReference('ab'), false);

  const existing: Array<Pick<SubscriptionPayment, 'payment_id' | 'upi_reference' | 'status'>> = [
    { payment_id: 'p1', upi_reference: 'UTR123456789', status: 'PENDING_VERIFICATION' },
    { payment_id: 'p2', upi_reference: 'REJ987654321', status: 'REJECTED' },
  ];
  assert.equal(isDuplicateUtr('utr 123456789', existing), true);
  assert.equal(isDuplicateUtr('REJ987654321', existing), false);
  assert.equal(isDuplicateUtr('UTR123456789', existing, 'p1'), false);
});

test('evaluateSubscriptionState enforces reminders (15,7,3,0), pending verification, and grace period', () => {
  const baseSub: DistributorSubscription = {
    distributor_id: 'dist_1',
    plan_id: 'ONBOARDING_FREE_3M',
    plan_name: 'Onboarding Free Trial (3 Months)',
    trial_start_at: '2026-01-01T00:00:00.000Z',
    trial_end_at: '2026-04-01T00:00:00.000Z',
    amount: 0,
    currency: 'INR',
    status: 'FREE_TRIAL_ACTIVE',
    grace_period_days: 7,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };

  // 10 days remaining -> EXPIRING_SOON + reminder milestone 15
  const expiring = evaluateSubscriptionState({
    subscription: baseSub,
    nowIso: '2026-03-22T00:00:00.000Z',
  });
  assert.equal(expiring.effectiveStatus, 'EXPIRING_SOON');
  assert.equal(expiring.isUploadAllowed, true);
  assert.deepEqual(expiring.dueReminders, [15]);

  // Payment submitted does NOT activate subscription — shows PAYMENT_VERIFICATION_PENDING
  const pending = evaluateSubscriptionState({
    subscription: baseSub,
    pendingPayments: [{ status: 'PENDING_VERIFICATION' }],
    nowIso: '2026-03-29T00:00:00.000Z',
  });
  assert.equal(pending.effectiveStatus, 'PAYMENT_VERIFICATION_PENDING');

  // Expired within 7-day grace window -> read allowed, upload allowed under READ_ONLY_GRACE
  const grace = evaluateSubscriptionState({
    subscription: baseSub,
    nowIso: '2026-04-04T00:00:00.000Z',
    accessPolicy: 'READ_ONLY_GRACE',
  });
  assert.equal(grace.effectiveStatus, 'EXPIRED');
  assert.equal(grace.inGracePeriod, true);
  assert.equal(grace.isUploadAllowed, true);
  assert.equal(grace.isPortalReadAllowed, true);

  // Past grace window -> upload blocked, read still allowed (history/renewal intact)
  const pastGrace = evaluateSubscriptionState({
    subscription: baseSub,
    nowIso: '2026-04-12T00:00:00.000Z',
    accessPolicy: 'READ_ONLY_GRACE',
  });
  assert.equal(pastGrace.effectiveStatus, 'EXPIRED');
  assert.equal(pastGrace.isUploadAllowed, false);
  assert.equal(pastGrace.isPortalReadAllowed, true);
});

test('WhatsApp webhook normalization and duplicate/downgrade guard', () => {
  assert.equal(normalizeZohoWebhookStatus('accepted'), 'SENT');
  assert.equal(normalizeZohoWebhookStatus('message_delivered'), 'DELIVERED');
  assert.equal(normalizeZohoWebhookStatus('seen'), 'READ');
  assert.equal(normalizeZohoWebhookStatus('deferred'), 'RETRY_PENDING');
  assert.equal(normalizeZohoWebhookStatus('undelivered'), 'FAILED');

  // Duplicate event key ignored
  assert.equal(
    shouldApplyWhatsAppStatusUpdate({
      currentStatus: 'SENT',
      incomingStatus: 'DELIVERED',
      currentEventKey: 'evt_1',
      incomingEventKey: 'evt_1',
    }),
    false,
  );
  // Cannot downgrade DELIVERED back to SENT
  assert.equal(
    shouldApplyWhatsAppStatusUpdate({
      currentStatus: 'DELIVERED',
      incomingStatus: 'SENT',
      currentEventKey: 'evt_1',
      incomingEventKey: 'evt_2',
    }),
    false,
  );
  // DELIVERED -> READ allowed
  assert.equal(
    shouldApplyWhatsAppStatusUpdate({
      currentStatus: 'DELIVERED',
      incomingStatus: 'READ',
      currentEventKey: 'evt_1',
      incomingEventKey: 'evt_3',
    }),
    true,
  );
});

test('computeWhatsAppTrackingSummary never counts SENT as DELIVERED', () => {
  const summary = computeWhatsAppTrackingSummary([
    { status: 'QUEUED' },
    { status: 'SENT' },
    { status: 'SENT' },
    { status: 'DELIVERED' },
    { status: 'READ' },
    { status: 'FAILED' },
    { status: 'RETRY_PENDING' },
  ]);
  assert.equal(summary.total, 7);
  assert.equal(summary.queued, 1);
  assert.equal(summary.sent, 2);
  assert.equal(summary.delivered, 1);
  assert.equal(summary.read, 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.retryPending, 1);
  // Only delivered + read = 2 / 7 = 28.6%
  assert.equal(summary.deliveryRatePct, 28.6);
});

test('pending field collections never reduce retailer outstanding balance', () => {
  const res = computeOfficialRetailerOutstanding({
    openingBalance: 1000,
    invoiceTotals: [5000],
    verifiedPayments: [{ amount: 1500, status: 'VERIFIED' }],
    approvedAdjustments: [{ amount: 500, status: 'APPROVED' }],
    pendingFieldCollections: [
      { amount: 2000, status: 'PENDING_RECONCILIATION' },
      { amount: 800, status: 'REJECTED' },
    ],
  });
  assert.equal(res.officialOutstanding, 4000);
  assert.equal(res.pendingReconciliationExcluded, 2000);
});

test('computeFieldCollectionSummary and computeAdminMasterMetrics calculate exact KPIs', () => {
  const cols: FieldCollection[] = [
    {
      collection_id: 'c1',
      distributor_id: 'd1',
      agent_id: 'a1',
      agent_name: 'Ravi',
      retailer_id: 'r1',
      retailer_name: 'Om Mart',
      amount: 2500,
      payment_mode: 'CASH',
      collection_date: '2026-12-22',
      submitted_by: 'u1',
      submitted_at: '2026-12-22T05:00:00Z',
      status: 'VERIFIED',
      updated_at: '2026-12-22T06:00:00Z',
    },
    {
      collection_id: 'c2',
      distributor_id: 'd1',
      agent_id: 'a1',
      agent_name: 'Ravi',
      retailer_id: 'r2',
      retailer_name: 'Shree Stores',
      amount: 1200,
      payment_mode: 'UPI',
      collection_date: '2026-12-20',
      submitted_by: 'u1',
      submitted_at: '2026-12-20T05:00:00Z',
      status: 'VERIFIED',
      updated_at: '2026-12-20T06:00:00Z',
    },
    {
      collection_id: 'c3',
      distributor_id: 'd1',
      agent_id: 'a1',
      agent_name: 'Ravi',
      retailer_id: 'r2',
      retailer_name: 'Shree Stores',
      amount: 900,
      payment_mode: 'CASH',
      collection_date: '2026-12-22',
      submitted_by: 'u1',
      submitted_at: '2026-12-22T07:00:00Z',
      status: 'PENDING_RECONCILIATION',
      updated_at: '2026-12-22T07:00:00Z',
    },
  ];
  const cs = computeFieldCollectionSummary(cols, '2026-12-22T12:00:00Z');
  assert.equal(cs.todayTotal, 2500);
  assert.equal(cs.monthTotal, 3700);
  assert.equal(cs.cashTotal, 2500);
  assert.equal(cs.digitalTotal, 1200);
  assert.equal(cs.pendingCount, 1);
  assert.equal(cs.pendingAmount, 900);

  const metrics = computeAdminMasterMetrics({
    distributors: [
      { distributor_id: 'd1', status: 'active' },
      { distributor_id: 'd2', status: 'active' },
    ],
    subscriptions: [
      {
        distributor_id: 'd1',
        plan_id: 'ANNUAL_1999',
        plan_name: 'Annual ₹1,999',
        trial_start_at: '2026-01-01T00:00:00Z',
        trial_end_at: '2026-04-01T00:00:00Z',
        subscription_start_at: '2026-04-01T00:00:00Z',
        subscription_end_at: '2027-04-01T00:00:00Z',
        amount: 1999,
        currency: 'INR',
        status: 'ACTIVE',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-04-01T00:00:00Z',
      },
      {
        distributor_id: 'd2',
        plan_id: 'ONBOARDING_FREE_3M',
        plan_name: 'Free Trial',
        trial_start_at: '2026-11-01T00:00:00Z',
        trial_end_at: '2027-02-01T00:00:00Z',
        amount: 0,
        currency: 'INR',
        status: 'FREE_TRIAL_ACTIVE',
        created_at: '2026-11-01T00:00:00Z',
        updated_at: '2026-11-01T00:00:00Z',
      },
    ],
    subscriptionPayments: [
      {
        payment_id: 'sp1',
        distributor_id: 'd1',
        amount: 1999,
        currency: 'INR',
        payment_mode: 'UPI',
        upi_reference: 'UTR1111222233',
        status: 'VERIFIED',
        submitted_by: 'u1',
        submitted_at: '2026-04-01T00:00:00Z',
        updated_at: '2026-04-01T00:00:00Z',
      },
      {
        payment_id: 'sp2',
        distributor_id: 'd2',
        amount: 1999,
        currency: 'INR',
        payment_mode: 'UPI',
        upi_reference: 'UTR4444555566',
        status: 'PENDING_VERIFICATION',
        submitted_by: 'u2',
        submitted_at: '2026-12-22T00:00:00Z',
        updated_at: '2026-12-22T00:00:00Z',
      },
    ],
    fieldAgents: [{ agent_id: 'a1', status: 'active' }],
    fieldCollections: cols,
    whatsAppLogs: [{ status: 'DELIVERED' }, { status: 'SENT' }],
    nowIso: '2026-12-22T12:00:00Z',
  });
  assert.equal(metrics.paidSubscribers, 1);
  assert.equal(metrics.freeTrialDistributors, 1);
  assert.equal(metrics.totalSubscriptionRevenue, 1999);
  assert.equal(metrics.pendingUpiVerifications, 1);
  assert.equal(metrics.totalCashCollections, 3700);
  assert.equal(metrics.pendingReconciliations, 1);
  assert.equal(metrics.trialToPaidConversionPct, 50);
  assert.equal(metrics.arr, 1999);
  assert.equal(metrics.whatsAppDeliveredPct, 50);
});
