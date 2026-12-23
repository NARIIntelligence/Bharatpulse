import type {
  DistributorSubscription,
  FieldCollection,
  SubscriptionAccessPolicy,
  SubscriptionPayment,
  SubscriptionStatus,
  WhatsAppLog,
  WhatsAppStatus,
} from '../types/domain.ts';

export const DEFAULT_UPI_ID = 'bansal.aditiya@ybl';
export const DEFAULT_UPI_RECEIVER_NAME = 'ADITIYA BANSAL';
export const DEFAULT_ANNUAL_SUBSCRIPTION_PRICE = 1999;
export const DEFAULT_FREE_TRIAL_MONTHS = 3;
export const DEFAULT_SUBSCRIPTION_GRACE_DAYS = 7;
export const RENEWAL_REMINDER_MILESTONES = [15, 7, 3, 0] as const;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Adds exact calendar months in UTC, clamping day-of-month to end of target month
 * (e.g., Nov 30 + 3 months -> Feb 28/29).
 */
export function addCalendarMonths(isoOrDate: string | Date, months: number): Date {
  const src = isoOrDate instanceof Date ? new Date(isoOrDate.getTime()) : new Date(isoOrDate);
  if (Number.isNaN(src.getTime())) {
    throw new Error('Invalid date provided to addCalendarMonths');
  }
  const day = src.getUTCDate();
  const target = new Date(src.getTime());
  target.setUTCDate(1);
  target.setUTCMonth(target.getUTCMonth() + months);
  const lastDayOfTargetMonth = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(day, lastDayOfTargetMonth));
  return target;
}

/**
 * Computes the onboarding free trial period (default 3 calendar months) from the
 * distributor's actual onboarding timestamp. Never uses a fixed calendar date.
 */
export function calculateOnboardingTrial(
  onboardingIso: string,
  trialMonths: number = DEFAULT_FREE_TRIAL_MONTHS,
): { trial_start_at: string; trial_end_at: string } {
  const safeMonths = Number.isFinite(trialMonths) && trialMonths >= 1 ? Math.floor(trialMonths) : DEFAULT_FREE_TRIAL_MONTHS;
  const start = new Date(onboardingIso);
  if (Number.isNaN(start.getTime())) {
    throw new Error('Invalid onboarding timestamp');
  }
  const end = addCalendarMonths(start, safeMonths);
  return {
    trial_start_at: start.toISOString(),
    trial_end_at: end.toISOString(),
  };
}

/**
 * Calculates the next 12-month subscription expiry date when an Admin approves a payment.
 * If the distributor still has remaining paid or trial days, extends from that expiry date;
 * otherwise starts fresh from the approval timestamp.
 */
export function calculateRenewalEndDate(
  currentEndIso: string | null | undefined,
  approvalIso: string,
  months: number = 12,
): { subscription_start_at: string; subscription_end_at: string } {
  const approval = new Date(approvalIso);
  if (Number.isNaN(approval.getTime())) {
    throw new Error('Invalid approval timestamp');
  }
  let base = approval;
  if (currentEndIso) {
    const currentEnd = new Date(currentEndIso);
    if (!Number.isNaN(currentEnd.getTime()) && currentEnd.getTime() > approval.getTime()) {
      base = currentEnd;
    }
  }
  return {
    subscription_start_at: approval.toISOString(),
    subscription_end_at: addCalendarMonths(base, months).toISOString(),
  };
}

export function buildUpiPaymentIntent(params: {
  upiId?: string;
  receiverName?: string;
  amount?: number;
  note?: string;
}): string {
  const pa = (params.upiId || DEFAULT_UPI_ID).trim();
  const pn = (params.receiverName || DEFAULT_UPI_RECEIVER_NAME).trim();
  const am = Number.isFinite(params.amount) && (params.amount ?? 0) > 0 ? Math.round((params.amount as number) * 100) / 100 : DEFAULT_ANNUAL_SUBSCRIPTION_PRICE;
  const tn = (params.note || 'RetailPulse AI Annual Subscription').trim();
  return `upi://pay?pa=${encodeURIComponent(pa)}&pn=${encodeURIComponent(pn)}&am=${encodeURIComponent(String(am))}&cu=INR&tn=${encodeURIComponent(tn)}`;
}

export function normalizeUtrReference(raw: string): string {
  return String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
}

export function isValidUtrReference(raw: string): boolean {
  const clean = normalizeUtrReference(raw);
  return /^[A-Z0-9-]{8,36}$/.test(clean);
}

export function isDuplicateUtr(
  utr: string,
  existingPayments: Array<Pick<SubscriptionPayment, 'upi_reference' | 'status' | 'payment_id'>>,
  excludePaymentId?: string,
): boolean {
  const normalized = normalizeUtrReference(utr);
  if (!normalized) return false;
  return existingPayments.some(
    (p) =>
      p.payment_id !== excludePaymentId &&
      p.status !== 'REJECTED' &&
      normalizeUtrReference(p.upi_reference) === normalized,
  );
}

export interface EvaluatedSubscriptionState {
  effectiveStatus: SubscriptionStatus;
  activePeriodEndIso: string | null;
  daysRemaining: number;
  inGracePeriod: boolean;
  graceEndsIso: string | null;
  isUploadAllowed: boolean;
  isPortalReadAllowed: boolean;
  activeReminderMilestone: number | null;
  dueReminders: number[];
  badgeLabel: string;
  showRenewalBanner: boolean;
}

export function evaluateSubscriptionState(params: {
  subscription: Partial<DistributorSubscription> | null | undefined;
  pendingPayments?: Array<Pick<SubscriptionPayment, 'status'>>;
  nowIso?: string;
  graceDays?: number;
  accessPolicy?: SubscriptionAccessPolicy;
}): EvaluatedSubscriptionState {
  const now = params.nowIso ? new Date(params.nowIso) : new Date();
  const graceDays =
    typeof params.graceDays === 'number' && params.graceDays >= 0
      ? params.graceDays
      : typeof params.subscription?.grace_period_days === 'number'
        ? params.subscription.grace_period_days
        : DEFAULT_SUBSCRIPTION_GRACE_DAYS;
  const policy: SubscriptionAccessPolicy = params.accessPolicy || 'READ_ONLY_GRACE';
  const hasPendingPayment = (params.pendingPayments || []).some(
    (p) => p.status === 'PENDING_VERIFICATION',
  );

  const sub = params.subscription;
  if (!sub) {
    return {
      effectiveStatus: hasPendingPayment ? 'PAYMENT_VERIFICATION_PENDING' : 'FREE_TRIAL_ACTIVE',
      activePeriodEndIso: null,
      daysRemaining: 90,
      inGracePeriod: false,
      graceEndsIso: null,
      isUploadAllowed: true,
      isPortalReadAllowed: true,
      activeReminderMilestone: null,
      dueReminders: [],
      badgeLabel: hasPendingPayment ? 'Payment Verification Pending' : 'Free Trial Initializing',
      showRenewalBanner: false,
    };
  }

  if (sub.status === 'SUSPENDED') {
    return {
      effectiveStatus: 'SUSPENDED',
      activePeriodEndIso: sub.subscription_end_at || sub.trial_end_at || null,
      daysRemaining: 0,
      inGracePeriod: false,
      graceEndsIso: null,
      isUploadAllowed: false,
      isPortalReadAllowed: true,
      activeReminderMilestone: null,
      dueReminders: [],
      badgeLabel: 'Suspended',
      showRenewalBanner: true,
    };
  }

  const paidEnd = sub.subscription_end_at ? new Date(sub.subscription_end_at) : null;
  const trialEnd = sub.trial_end_at ? new Date(sub.trial_end_at) : null;
  const hasValidPaidEnd = paidEnd && !Number.isNaN(paidEnd.getTime());
  const hasValidTrialEnd = trialEnd && !Number.isNaN(trialEnd.getTime());

  const activeEndDate =
    hasValidPaidEnd && hasValidTrialEnd
      ? paidEnd.getTime() >= trialEnd.getTime()
        ? paidEnd
        : trialEnd
      : hasValidPaidEnd
        ? paidEnd
        : hasValidTrialEnd
          ? trialEnd
          : null;

  if (!activeEndDate) {
    return {
      effectiveStatus: hasPendingPayment ? 'PAYMENT_VERIFICATION_PENDING' : sub.status || 'FREE_TRIAL_ACTIVE',
      activePeriodEndIso: null,
      daysRemaining: 0,
      inGracePeriod: false,
      graceEndsIso: null,
      isUploadAllowed: true,
      isPortalReadAllowed: true,
      activeReminderMilestone: null,
      dueReminders: [],
      badgeLabel: hasPendingPayment ? 'Verification Pending' : 'Active',
      showRenewalBanner: false,
    };
  }

  const diffMs = activeEndDate.getTime() - now.getTime();
  const daysRemaining = Math.ceil(diffMs / MS_PER_DAY);
  const graceEndsDate = new Date(activeEndDate.getTime() + graceDays * MS_PER_DAY);
  const inGracePeriod = diffMs <= 0 && now.getTime() <= graceEndsDate.getTime();
  const pastGrace = now.getTime() > graceEndsDate.getTime();

  const dueReminders =
    daysRemaining <= 15
      ? RENEWAL_REMINDER_MILESTONES.filter((m) => daysRemaining <= m)
      : [];
  const activeReminderMilestone = dueReminders.length > 0 ? dueReminders[dueReminders.length - 1] : null;

  const isPaidActive = Boolean(hasValidPaidEnd && (!hasValidTrialEnd || paidEnd.getTime() >= trialEnd.getTime()));

  let effectiveStatus: SubscriptionStatus;
  if (hasPendingPayment && diffMs <= 15 * MS_PER_DAY) {
    effectiveStatus = 'PAYMENT_VERIFICATION_PENDING';
  } else if (hasPendingPayment && sub.status === 'PAYMENT_VERIFICATION_PENDING') {
    effectiveStatus = 'PAYMENT_VERIFICATION_PENDING';
  } else if (diffMs <= 0) {
    effectiveStatus = 'EXPIRED';
  } else if (daysRemaining <= 15) {
    effectiveStatus = 'EXPIRING_SOON';
  } else if (isPaidActive) {
    effectiveStatus = 'ACTIVE';
  } else {
    effectiveStatus = 'FREE_TRIAL_ACTIVE';
  }

  let isUploadAllowed = true;
  if (diffMs <= 0) {
    if (policy === 'BLOCK_UPLOADS_ON_EXPIRY') {
      isUploadAllowed = false;
    } else if (policy === 'READ_ONLY_GRACE') {
      isUploadAllowed = inGracePeriod && !pastGrace;
    } else {
      isUploadAllowed = !pastGrace;
    }
  }

  // Never block access to payment verification, billing history, or existing invoices
  const isPortalReadAllowed = true;

  const badgeLabelMap: Record<SubscriptionStatus, string> = {
    FREE_TRIAL_ACTIVE: 'Free Trial Active',
    ACTIVE: 'Active',
    EXPIRING_SOON: `Expiring in ${Math.max(0, daysRemaining)}d`,
    EXPIRED: inGracePeriod ? 'Expired (Grace Period)' : 'Expired',
    PAYMENT_PENDING: 'Payment Pending',
    PAYMENT_VERIFICATION_PENDING: 'Verification Pending',
    SUSPENDED: 'Suspended',
  };

  return {
    effectiveStatus,
    activePeriodEndIso: activeEndDate.toISOString(),
    daysRemaining: Math.max(0, daysRemaining),
    inGracePeriod,
    graceEndsIso: graceEndsDate.toISOString(),
    isUploadAllowed,
    isPortalReadAllowed,
    activeReminderMilestone,
    dueReminders,
    badgeLabel: badgeLabelMap[effectiveStatus],
    showRenewalBanner:
      effectiveStatus === 'EXPIRING_SOON' ||
      effectiveStatus === 'EXPIRED' ||
      effectiveStatus === 'PAYMENT_VERIFICATION_PENDING',
  };
}

export function normalizeZohoWebhookStatus(
  rawStatus: string,
): Exclude<WhatsAppStatus, 'NOT_SENT' | 'BLOCKED_UNVERIFIED_RECIPIENT' | 'SKIPPED_TEST_DOCUMENT'> | null {
  const s = String(rawStatus || '').trim().toUpperCase();
  if (!s) return null;
  if (s === 'READ' || s === 'SEEN' || s === 'MESSAGE_READ') return 'READ';
  if (s === 'DELIVERED' || s === 'MESSAGE_DELIVERED') return 'DELIVERED';
  if (s === 'SENT' || s === 'ACCEPTED' || s === 'DISPATCHED' || s === 'SUBMITTED' || s === 'MESSAGE_SENT') return 'SENT';
  if (s === 'RETRY' || s === 'RETRY_PENDING' || s === 'DEFERRED' || s === 'THROTTLED' || s === 'TEMPORARY_FAILURE') return 'RETRY_PENDING';
  if (s === 'FAILED' || s === 'UNDELIVERED' || s === 'ERROR' || s === 'REJECTED' || s === 'BOUNCED' || s === 'EXPIRED') return 'FAILED';
  if (s === 'QUEUED' || s === 'PENDING') return 'QUEUED';
  return null;
}

const WHATSAPP_STATUS_RANK: Record<string, number> = {
  QUEUED: 1,
  DOCUMENT_PREPARED: 2,
  RETRY_PENDING: 2,
  SENT: 3,
  DELIVERED: 4,
  READ: 5,
  FAILED: 3,
  PROCESS_FAILED: 3,
  DOCUMENT_MISSING: 3,
  DELIVERY_BLOCKED: 3,
  BLOCKED_UNVERIFIED_RECIPIENT: 3,
  SKIPPED_TEST_DOCUMENT: 1,
};

/**
 * Prevents stale or duplicate webhook callbacks from downgrading a terminal READ/DELIVERED
 * state back to SENT or QUEUED.
 */
export function shouldApplyWhatsAppStatusUpdate(params: {
  currentStatus: WhatsAppStatus;
  incomingStatus: Exclude<WhatsAppStatus, 'NOT_SENT'>;
  currentEventKey?: string;
  incomingEventKey?: string;
}): boolean {
  if (params.incomingEventKey && params.currentEventKey && params.incomingEventKey === params.currentEventKey) {
    return false;
  }
  if (params.currentStatus === 'READ' && params.incomingStatus !== 'READ') {
    return false;
  }
  if (
    params.currentStatus === 'DELIVERED' &&
    (params.incomingStatus === 'SENT' ||
      params.incomingStatus === 'QUEUED' ||
      params.incomingStatus === 'DOCUMENT_PREPARED' ||
      params.incomingStatus === 'RETRY_PENDING')
  ) {
    return false;
  }
  const currRank = WHATSAPP_STATUS_RANK[params.currentStatus] ?? 0;
  const nextRank = WHATSAPP_STATUS_RANK[params.incomingStatus] ?? 0;
  if (params.incomingStatus === 'FAILED' && (params.currentStatus === 'DELIVERED' || params.currentStatus === 'READ')) {
    return false;
  }
  return nextRank >= currRank || params.incomingStatus === 'FAILED' || params.incomingStatus === 'RETRY_PENDING';
}

export interface WhatsAppTrackingSummary {
  total: number;
  queued: number;
  documentPrepared: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  documentMissing: number;
  retryPending: number;
  deliveryRatePct: number;
}

export function computeWhatsAppTrackingSummary(
  logs: Array<Pick<WhatsAppLog, 'status'>>,
): WhatsAppTrackingSummary {
  let queued = 0;
  let documentPrepared = 0;
  let sent = 0;
  let delivered = 0;
  let read = 0;
  let failed = 0;
  let documentMissing = 0;
  let retryPending = 0;

  for (const log of logs) {
    switch (log.status) {
      case 'QUEUED':
        queued++;
        break;
      case 'DOCUMENT_PREPARED':
        documentPrepared++;
        break;
      case 'SENT':
        sent++;
        break;
      case 'DELIVERED':
        delivered++;
        break;
      case 'READ':
        read++;
        break;
      case 'RETRY_PENDING':
        retryPending++;
        break;
      case 'DOCUMENT_MISSING':
      case 'DELIVERY_BLOCKED':
        documentMissing++;
        failed++;
        break;
      case 'FAILED':
      case 'PROCESS_FAILED':
      case 'BLOCKED_UNVERIFIED_RECIPIENT':
        failed++;
        break;
      default:
        break;
    }
  }

  const total = logs.length;
  const confirmedDelivered = delivered + read;
  const deliveryRatePct = total > 0 ? Math.round((confirmedDelivered / total) * 1000) / 10 : 0;

  return {
    total,
    queued,
    documentPrepared,
    sent,
    delivered,
    read,
    failed,
    documentMissing,
    retryPending,
    deliveryRatePct,
  };
}

export interface FieldCollectionSummary {
  todayTotal: number;
  monthTotal: number;
  pendingCount: number;
  pendingAmount: number;
  verifiedCount: number;
  verifiedAmount: number;
  rejectedCount: number;
  cashTotal: number;
  digitalTotal: number;
  byAgent: Array<{ agent_id: string; agent_name: string; verifiedAmount: number; pendingAmount: number; count: number }>;
  byRetailer: Array<{ retailer_id: string; retailer_name: string; verifiedAmount: number; pendingAmount: number; count: number }>;
}

export function computeFieldCollectionSummary(
  collections: FieldCollection[],
  todayIso: string = new Date().toISOString(),
): FieldCollectionSummary {
  const todayStr = todayIso.slice(0, 10);
  const monthStr = todayIso.slice(0, 7);

  let todayTotal = 0;
  let monthTotal = 0;
  let pendingCount = 0;
  let pendingAmount = 0;
  let verifiedCount = 0;
  let verifiedAmount = 0;
  let rejectedCount = 0;
  let cashTotal = 0;
  let digitalTotal = 0;

  const agentMap = new Map<string, { agent_id: string; agent_name: string; verifiedAmount: number; pendingAmount: number; count: number }>();
  const retailerMap = new Map<string, { retailer_id: string; retailer_name: string; verifiedAmount: number; pendingAmount: number; count: number }>();

  for (const col of collections) {
    const amt = Number(col.amount) || 0;
    const dateKey = String(col.collection_date || '').slice(0, 10);

    if (col.status === 'PENDING_RECONCILIATION') {
      pendingCount++;
      pendingAmount += amt;
    } else if (col.status === 'VERIFIED') {
      verifiedCount++;
      verifiedAmount += amt;
      if (dateKey === todayStr) todayTotal += amt;
      if (dateKey.startsWith(monthStr)) monthTotal += amt;
      if (col.payment_mode === 'CASH') cashTotal += amt;
      else digitalTotal += amt;
    } else if (col.status === 'REJECTED') {
      rejectedCount++;
    }

    const aEntry = agentMap.get(col.agent_id) || {
      agent_id: col.agent_id,
      agent_name: col.agent_name || col.agent_id,
      verifiedAmount: 0,
      pendingAmount: 0,
      count: 0,
    };
    aEntry.count++;
    if (col.status === 'VERIFIED') aEntry.verifiedAmount += amt;
    if (col.status === 'PENDING_RECONCILIATION') aEntry.pendingAmount += amt;
    agentMap.set(col.agent_id, aEntry);

    const rEntry = retailerMap.get(col.retailer_id) || {
      retailer_id: col.retailer_id,
      retailer_name: col.retailer_name || col.retailer_id,
      verifiedAmount: 0,
      pendingAmount: 0,
      count: 0,
    };
    rEntry.count++;
    if (col.status === 'VERIFIED') rEntry.verifiedAmount += amt;
    if (col.status === 'PENDING_RECONCILIATION') rEntry.pendingAmount += amt;
    retailerMap.set(col.retailer_id, rEntry);
  }

  return {
    todayTotal: Math.round(todayTotal * 100) / 100,
    monthTotal: Math.round(monthTotal * 100) / 100,
    pendingCount,
    pendingAmount: Math.round(pendingAmount * 100) / 100,
    verifiedCount,
    verifiedAmount: Math.round(verifiedAmount * 100) / 100,
    rejectedCount,
    cashTotal: Math.round(cashTotal * 100) / 100,
    digitalTotal: Math.round(digitalTotal * 100) / 100,
    byAgent: Array.from(agentMap.values()).sort((a, b) => b.verifiedAmount - a.verifiedAmount),
    byRetailer: Array.from(retailerMap.values()).sort((a, b) => b.verifiedAmount - a.verifiedAmount),
  };
}

/**
 * Computes retailer official outstanding balance strictly from verified payments and
 * approved credit adjustments. PENDING_RECONCILIATION field collections are EXCLUDED.
 */
export function computeOfficialRetailerOutstanding(params: {
  openingBalance: number;
  invoiceTotals: number[];
  verifiedPayments: Array<{ amount: number; status: string }>;
  approvedAdjustments: Array<{ amount: number; status: string }>;
  pendingFieldCollections?: Array<{ amount: number; status: string }>;
}): { officialOutstanding: number; pendingReconciliationExcluded: number } {
  const billed = params.invoiceTotals.reduce((s, n) => s + (Number(n) || 0), 0);
  const paid = params.verifiedPayments
    .filter((p) => p.status === 'VERIFIED')
    .reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const adj = params.approvedAdjustments
    .filter((a) => a.status === 'APPROVED')
    .reduce((s, a) => s + (Number(a.amount) || 0), 0);
  const pendingExcluded = (params.pendingFieldCollections || [])
    .filter((c) => c.status === 'PENDING_RECONCILIATION')
    .reduce((s, c) => s + (Number(c.amount) || 0), 0);

  return {
    officialOutstanding: Math.round(((Number(params.openingBalance) || 0) + billed - paid - adj) * 100) / 100,
    pendingReconciliationExcluded: Math.round(pendingExcluded * 100) / 100,
  };
}

export interface AdminMasterMetrics {
  totalDistributors: number;
  activeDistributors: number;
  freeTrialDistributors: number;
  paidSubscribers: number;
  expiredSubscriptions: number;
  totalSubscriptionRevenue: number;
  pendingUpiVerifications: number;
  totalFieldAgents: number;
  totalCashCollections: number;
  pendingReconciliations: number;
  totalWhatsAppMessages: number;
  whatsAppDeliveredPct: number;
  failedWhatsAppMessages: number;
  mrr: number;
  arr: number;
  trialToPaidConversionPct: number;
}

export function computeAdminMasterMetrics(params: {
  distributors: Array<{ distributor_id: string; status: string }>;
  subscriptions: DistributorSubscription[];
  subscriptionPayments: SubscriptionPayment[];
  fieldAgents: Array<{ agent_id: string; status: string }>;
  fieldCollections: FieldCollection[];
  whatsAppLogs: Array<Pick<WhatsAppLog, 'status'>>;
  annualPrice?: number;
  nowIso?: string;
}): AdminMasterMetrics {
  const nowIso = params.nowIso || new Date().toISOString();
  const annualPrice = params.annualPrice || DEFAULT_ANNUAL_SUBSCRIPTION_PRICE;

  const subByDist = new Map<string, DistributorSubscription>();
  for (const s of params.subscriptions) subByDist.set(s.distributor_id, s);

  const pendingByDist = new Map<string, SubscriptionPayment[]>();
  for (const p of params.subscriptionPayments) {
    if (p.status === 'PENDING_VERIFICATION') {
      const list = pendingByDist.get(p.distributor_id) || [];
      list.push(p);
      pendingByDist.set(p.distributor_id, list);
    }
  }

  let freeTrialDistributors = 0;
  let paidSubscribers = 0;
  let expiredSubscriptions = 0;

  for (const d of params.distributors) {
    const sub = subByDist.get(d.distributor_id);
    if (!sub) {
      freeTrialDistributors++;
      continue;
    }
    const evaluated = evaluateSubscriptionState({
      subscription: sub,
      pendingPayments: pendingByDist.get(d.distributor_id) || [],
      nowIso,
    });
    if (evaluated.effectiveStatus === 'EXPIRED') {
      expiredSubscriptions++;
    } else if (sub.plan_id === 'ANNUAL_1999' && (evaluated.effectiveStatus === 'ACTIVE' || evaluated.effectiveStatus === 'EXPIRING_SOON' || evaluated.effectiveStatus === 'PAYMENT_VERIFICATION_PENDING')) {
      paidSubscribers++;
    } else if (evaluated.effectiveStatus === 'FREE_TRIAL_ACTIVE' || evaluated.effectiveStatus === 'EXPIRING_SOON' || evaluated.effectiveStatus === 'PAYMENT_VERIFICATION_PENDING') {
      freeTrialDistributors++;
    }
  }

  const verifiedSubPayments = params.subscriptionPayments.filter((p) => p.status === 'VERIFIED');
  const totalSubscriptionRevenue = Math.round(
    verifiedSubPayments.reduce((s, p) => s + (Number(p.amount) || 0), 0) * 100,
  ) / 100;
  const pendingUpiVerifications = params.subscriptionPayments.filter(
    (p) => p.status === 'PENDING_VERIFICATION',
  ).length;

  const verifiedCollections = params.fieldCollections.filter((c) => c.status === 'VERIFIED');
  const totalCashCollections = Math.round(
    verifiedCollections.reduce((s, c) => s + (Number(c.amount) || 0), 0) * 100,
  ) / 100;
  const pendingReconciliations = params.fieldCollections.filter(
    (c) => c.status === 'PENDING_RECONCILIATION',
  ).length;

  const wa = computeWhatsAppTrackingSummary(params.whatsAppLogs);
  const arr = Math.round(paidSubscribers * annualPrice * 100) / 100;
  const mrr = Math.round((arr / 12) * 100) / 100;
  const totalDist = params.distributors.length;
  const trialToPaidConversionPct =
    totalDist > 0 ? Math.round((paidSubscribers / totalDist) * 1000) / 10 : 0;

  return {
    totalDistributors: totalDist,
    activeDistributors: params.distributors.filter((d) => d.status === 'active').length,
    freeTrialDistributors,
    paidSubscribers,
    expiredSubscriptions,
    totalSubscriptionRevenue,
    pendingUpiVerifications,
    totalFieldAgents: params.fieldAgents.length,
    totalCashCollections,
    pendingReconciliations,
    totalWhatsAppMessages: wa.total,
    whatsAppDeliveredPct: wa.deliveryRatePct,
    failedWhatsAppMessages: wa.failed,
    mrr,
    arr,
    trialToPaidConversionPct,
  };
}
