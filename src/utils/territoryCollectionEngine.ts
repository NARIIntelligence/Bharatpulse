import type {
  CreditAdjustment,
  DistributorAgentTerritory,
  DistributorRetailerMapping,
  FieldAgent,
  FieldAgentRetailerAssignment,
  FieldCollection,
  Invoice,
  InvoiceCollectionAssignment,
  InvoiceCollectionStatus,
  PaymentAllocation,
  PaymentRecord,
  Retailer,
} from '../types/domain.ts';
import {
  buildRetailerCompleteStatement,
  getInvoiceBillableAmount,
  resolveInvoiceDueDate,
  roundCurrency,
} from './accountsReceivable.ts';

// ---------------------------------------------------------------------------
// 1. Territory Normalization & Overlap Detection (Module 2)
// ---------------------------------------------------------------------------

export function normalizeGeoToken(value: string | null | undefined): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizePinCodes(raw: string[] | string | null | undefined): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[\s,;]+/)
      : [];
  const cleaned = list
    .map((p) => String(p || '').replace(/\D/g, '').trim())
    .filter((p) => /^[1-9][0-9]{5}$/.test(p));
  return Array.from(new Set(cleaned)).slice(0, 30);
}

export function extractRetailerPincode(retailer: Partial<Retailer> | null | undefined): string {
  if (!retailer) return '';
  const direct = String(retailer.pincode || '').replace(/\D/g, '').trim();
  if (/^[1-9][0-9]{5}$/.test(direct)) return direct;
  const addrMatch = String(retailer.address || '').match(/\b([1-9][0-9]{5})\b/);
  return addrMatch ? addrMatch[1] : '';
}

export function formatTerritoryLabel(t: Pick<DistributorAgentTerritory, 'district' | 'city' | 'area' | 'pinCodes' | 'territoryName'>): string {
  if (t.territoryName && t.territoryName.trim()) return t.territoryName.trim();
  const parts = [t.area, t.city, t.district].map((v) => String(v || '').trim()).filter(Boolean);
  const base = parts.join(', ') || 'Territory';
  if (t.pinCodes && t.pinCodes.length > 0) {
    return `${base} (PIN: ${t.pinCodes.slice(0, 3).join(', ')}${t.pinCodes.length > 3 ? ` +${t.pinCodes.length - 3}` : ''})`;
  }
  return base;
}

export interface TerritoryOverlapConflict {
  conflictingTerritoryId: string;
  conflictingAgentId: string;
  reason: string;
  overlappingPinCodes: string[];
}

/**
 * Checks whether a candidate territory overlaps an existing active territory for another agent
 * under the same distributor. Returns conflicts unless shared coverage is explicitly authorized.
 */
export function detectTerritoryOverlap(params: {
  distributorId: string;
  candidate: {
    territoryId?: string;
    fieldAgentId: string;
    district: string;
    city?: string;
    area?: string;
    pinCodes: string[];
    allowSharedCoverage?: boolean;
  };
  existingTerritories: DistributorAgentTerritory[];
}): TerritoryOverlapConflict[] {
  const { distributorId, candidate, existingTerritories } = params;
  const candDistrict = normalizeGeoToken(candidate.district);
  const candCity = normalizeGeoToken(candidate.city);
  const candArea = normalizeGeoToken(candidate.area);
  const candPins = new Set(normalizePinCodes(candidate.pinCodes));

  const conflicts: TerritoryOverlapConflict[] = [];

  for (const existing of existingTerritories) {
    if (existing.distributorId !== distributorId) continue;
    if (existing.status !== 'ACTIVE') continue;
    if (candidate.territoryId && existing.territoryId === candidate.territoryId) continue;
    if (existing.fieldAgentId === candidate.fieldAgentId) continue;

    const existingPins = normalizePinCodes(existing.pinCodes);
    const sharedPins = existingPins.filter((p) => candPins.has(p));

    if (sharedPins.length > 0) {
      if (candidate.allowSharedCoverage && existing.allowSharedCoverage) continue;
      if (candidate.allowSharedCoverage) continue;
      conflicts.push({
        conflictingTerritoryId: existing.territoryId,
        conflictingAgentId: existing.fieldAgentId,
        reason: `PIN code(s) ${sharedPins.join(', ')} already assigned to another active agent.`,
        overlappingPinCodes: sharedPins,
      });
      continue;
    }

    // Check area / city / district exact overlap when neither specifies disjoint PINs
    const exDistrict = normalizeGeoToken(existing.district);
    const exCity = normalizeGeoToken(existing.city);
    const exArea = normalizeGeoToken(existing.area);

    const sameDistrict = Boolean(candDistrict && exDistrict && candDistrict === exDistrict);
    if (!sameDistrict) continue;

    const bothWithoutPins = candPins.size === 0 && existingPins.length === 0;
    const sameArea = Boolean(candArea && exArea && candArea === exArea);
    const sameCityNoArea = Boolean(candCity && exCity && candCity === exCity && !candArea && !exArea);
    const wholeDistrictOverlap = bothWithoutPins && !candCity && !exCity && !candArea && !exArea;

    if (sameArea || sameCityNoArea || wholeDistrictOverlap) {
      if (candidate.allowSharedCoverage) continue;
      conflicts.push({
        conflictingTerritoryId: existing.territoryId,
        conflictingAgentId: existing.fieldAgentId,
        reason: `Territory "${formatTerritoryLabel(existing)}" overlaps on ${sameArea ? 'area' : sameCityNoArea ? 'city' : 'district'}.`,
        overlappingPinCodes: [],
      });
    }
  }

  return conflicts;
}

// ---------------------------------------------------------------------------
// 2. Automatic Retailer-to-Agent Territory Matching (Module 3)
// ---------------------------------------------------------------------------

export type TerritoryMatchStatus =
  | 'MATCHED'
  | 'AMBIGUOUS_MULTI_AGENT'
  | 'INSUFFICIENT_LOCATION'
  | 'NO_MATCHING_TERRITORY';

export type TerritoryMatchTier =
  | 'EXACT_PINCODE'
  | 'DISTRICT_CITY_AREA'
  | 'DISTRICT_CITY'
  | 'DISTRICT_ONLY'
  | 'NONE';

export interface TerritoryMatchResult {
  status: TerritoryMatchStatus;
  tier: TerritoryMatchTier;
  matchedAgentId: string | null;
  matchedTerritoryId: string | null;
  matchedTerritoryLabel: string | null;
  candidateAgentIds: string[];
  reason: string;
}

/**
 * Matches a retailer's verified/extracted location strictly against ONE distributor's active
 * territories & active agents. Automatically assigns ONLY when exactly ONE active agent matches
 * at the highest specificity tier; otherwise returns Unassigned queue status.
 */
export function matchRetailerToTerritory(params: {
  distributorId: string;
  retailer: Partial<Retailer> | null | undefined;
  territories: DistributorAgentTerritory[];
  activeAgentIds: Set<string>;
}): TerritoryMatchResult {
  const { distributorId, retailer, territories, activeAgentIds } = params;
  if (!retailer) {
    return {
      status: 'INSUFFICIENT_LOCATION',
      tier: 'NONE',
      matchedAgentId: null,
      matchedTerritoryId: null,
      matchedTerritoryLabel: null,
      candidateAgentIds: [],
      reason: 'Retailer record missing.',
    };
  }

  const pin = extractRetailerPincode(retailer);
  const district = normalizeGeoToken(retailer.district);
  const city = normalizeGeoToken(retailer.city);
  const addressNorm = normalizeGeoToken(retailer.address);

  if (!pin && !district && !city && !addressNorm) {
    return {
      status: 'INSUFFICIENT_LOCATION',
      tier: 'NONE',
      matchedAgentId: null,
      matchedTerritoryId: null,
      matchedTerritoryLabel: null,
      candidateAgentIds: [],
      reason: 'Retailer address, district, city, and PIN code are all missing — routed to Unassigned Retailers queue.',
    };
  }

  const eligibleTerritories = territories.filter(
    (t) =>
      t.distributorId === distributorId &&
      t.status === 'ACTIVE' &&
      activeAgentIds.has(t.fieldAgentId),
  );

  if (eligibleTerritories.length === 0) {
    return {
      status: 'NO_MATCHING_TERRITORY',
      tier: 'NONE',
      matchedAgentId: null,
      matchedTerritoryId: null,
      matchedTerritoryLabel: null,
      candidateAgentIds: [],
      reason: 'No active field agent territories configured for this distributor.',
    };
  }

  const evaluateTier = (
    tier: TerritoryMatchTier,
    matches: DistributorAgentTerritory[],
  ): TerritoryMatchResult | null => {
    if (matches.length === 0) return null;
    const distinctAgents = Array.from(new Set(matches.map((m) => m.fieldAgentId)));
    if (distinctAgents.length === 1) {
      const chosen = matches[0];
      return {
        status: 'MATCHED',
        tier,
        matchedAgentId: chosen.fieldAgentId,
        matchedTerritoryId: chosen.territoryId,
        matchedTerritoryLabel: formatTerritoryLabel(chosen),
        candidateAgentIds: distinctAgents,
        reason: `Auto-matched via ${tier} to territory "${formatTerritoryLabel(chosen)}".`,
      };
    }
    return {
      status: 'AMBIGUOUS_MULTI_AGENT',
      tier,
      matchedAgentId: null,
      matchedTerritoryId: null,
      matchedTerritoryLabel: null,
      candidateAgentIds: distinctAgents,
      reason: `Multiple active field agents (${distinctAgents.length}) cover this location (${tier}) — routed to Unassigned Retailers queue for manual selection.`,
    };
  };

  // Tier 1: Exact 6-digit PIN code match
  if (pin) {
    const pinMatches = eligibleTerritories.filter((t) => normalizePinCodes(t.pinCodes).includes(pin));
    const res = evaluateTier('EXACT_PINCODE', pinMatches);
    if (res) return res;
  }

  // Tier 2: District + Area/Locality match (area token appears in retailer address/city)
  if (district || city || addressNorm) {
    const areaMatches = eligibleTerritories.filter((t) => {
      const tArea = normalizeGeoToken(t.area);
      const tDistrict = normalizeGeoToken(t.district);
      const tCity = normalizeGeoToken(t.city);
      if (!tArea) return false;
      const areaHit =
        (addressNorm && addressNorm.includes(tArea)) ||
        (city && city === tArea);
      if (!areaHit) return false;
      const distCompatible = !tDistrict || !district || tDistrict === district;
      const cityCompatible = !tCity || !city || tCity === city || addressNorm.includes(tCity);
      return distCompatible && cityCompatible;
    });
    const res = evaluateTier('DISTRICT_CITY_AREA', areaMatches);
    if (res) return res;
  }

  // Tier 3: District + City match (for territories not restricted to a different specific area)
  if (city || addressNorm) {
    const cityMatches = eligibleTerritories.filter((t) => {
      const tCity = normalizeGeoToken(t.city);
      const tDistrict = normalizeGeoToken(t.district);
      const tArea = normalizeGeoToken(t.area);
      if (!tCity || tArea) return false;
      const cityHit = city === tCity || (addressNorm && addressNorm.includes(tCity));
      if (!cityHit) return false;
      return !tDistrict || !district || tDistrict === district;
    });
    const res = evaluateTier('DISTRICT_CITY', cityMatches);
    if (res) return res;
  }

  // Tier 4: District-wide territory (no city/area/PIN narrower restriction)
  if (district || addressNorm) {
    const districtMatches = eligibleTerritories.filter((t) => {
      const tDistrict = normalizeGeoToken(t.district);
      const tCity = normalizeGeoToken(t.city);
      const tArea = normalizeGeoToken(t.area);
      const tPins = normalizePinCodes(t.pinCodes);
      if (!tDistrict || tCity || tArea || tPins.length > 0) return false;
      return district === tDistrict || (addressNorm && addressNorm.includes(tDistrict));
    });
    const res = evaluateTier('DISTRICT_ONLY', districtMatches);
    if (res) return res;
  }

  return {
    status: 'NO_MATCHING_TERRITORY',
    tier: 'NONE',
    matchedAgentId: null,
    matchedTerritoryId: null,
    matchedTerritoryLabel: null,
    candidateAgentIds: [],
    reason: 'No active agent territory covers this retailer location — routed to Unassigned Retailers queue.',
  };
}

// ---------------------------------------------------------------------------
// 3. Automatic Invoice Collection Assignment Eligibility & History (Module 4)
// ---------------------------------------------------------------------------

export function buildActiveInvoiceAssignmentId(distributorId: string, invoiceId: string): string {
  const d = String(distributorId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 56);
  const inv = String(invoiceId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return `ica_${d}__${inv}`.slice(0, 128);
}

export function buildInvoiceAssignmentHistoryId(invoiceId: string, prevAgentId: string, seed?: string): string {
  const inv = String(invoiceId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 28);
  const ag = String(prevAgentId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20);
  const ts = Date.now().toString(36);
  const suffix = (seed || Math.random().toString(36).slice(2, 7)).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 8);
  return `icah_${inv}_${ag}_${ts}_${suffix}`.slice(0, 120);
}

export interface InvoiceCollectionEligibilityResult {
  eligible: boolean;
  reason: string;
  remainingBalance: number;
}

/**
 * Enforces Module 4 guardrails:
 * An invoice MUST NOT be assigned for collection if it is:
 * - a duplicate
 * - a test/draft document
 * - invalid or awaiting validation/review/extraction
 * - missing/unreconciled original bill amount
 * - zero outstanding balance
 * - unmapped to a retailer
 */
export function evaluateInvoiceCollectionEligibility(params: {
  invoice: Invoice;
  remainingBalance: number;
}): InvoiceCollectionEligibilityResult {
  const { invoice } = params;
  const remaining = roundCurrency(params.remainingBalance);

  if (invoice.is_duplicate) {
    return { eligible: false, reason: 'Duplicate invoice is excluded from collection tasks.', remainingBalance: 0 };
  }
  if (invoice.document_type === 'TEST_DOCUMENT' || invoice.document_type === 'DRAFT_SAMPLE') {
    return { eligible: false, reason: 'Test or draft document cannot be assigned for collection.', remainingBalance: 0 };
  }
  if (!invoice.retailer_id) {
    return { eligible: false, reason: 'Invoice is not yet mapped to a verified/provisional retailer.', remainingBalance: 0 };
  }
  const proc = String(invoice.processing_status || '').toUpperCase();
  if (proc !== 'COMPLETED' && proc !== 'VERIFIED') {
    return {
      eligible: false,
      reason: `Invoice processing status is ${proc || 'PENDING'} (awaiting completion/validation).`,
      remainingBalance: 0,
    };
  }
  const valStatus = String(invoice.validation_status || '').toUpperCase();
  if (valStatus === 'INVALID' || valStatus === 'INCOMPLETE') {
    return {
      eligible: false,
      reason: `Invoice validation status is ${valStatus}.`,
      remainingBalance: 0,
    };
  }
  const billAmount = getInvoiceBillableAmount(invoice);
  if (!Number.isFinite(billAmount) || billAmount <= 0) {
    return { eligible: false, reason: 'Original invoice amount is missing or unreconciled.', remainingBalance: 0 };
  }
  if (remaining <= 0.01) {
    return { eligible: false, reason: 'Invoice outstanding balance is zero.', remainingBalance: 0 };
  }

  return { eligible: true, reason: 'Eligible for field agent collection assignment.', remainingBalance: remaining };
}

export interface PlannedInvoiceAssignment {
  activeDocId: string;
  isUpdate: boolean;
  skippedNoChange: boolean;
  activeRecord: {
    assignmentId: string;
    distributorId: string;
    invoiceId: string;
    retailerId: string;
    fieldAgentId: string;
    territoryId: string | null;
    assignmentSource: 'AUTO_PIPELINE' | 'AUTO_TERRITORY' | 'MANUAL';
    assignedBy: string;
    status: InvoiceCollectionStatus;
    outstandingAtAssignment: number;
    previousFieldAgentId: string | null;
    reassignedAt: string | null;
  };
  historySnapshot?: {
    assignmentId: string;
    distributorId: string;
    invoiceId: string;
    retailerId: string;
    fieldAgentId: string;
    territoryId: string | null;
    assignmentSource: 'AUTO_PIPELINE' | 'AUTO_TERRITORY' | 'MANUAL';
    assignedBy: string;
    status: 'REASSIGNED';
    outstandingAtAssignment: number;
    previousFieldAgentId: string | null;
    reassignedAt: string;
  };
}

export function planInvoiceCollectionAssignment(params: {
  distributorId: string;
  invoiceId: string;
  retailerId: string;
  fieldAgentId: string;
  territoryId?: string | null;
  assignmentSource: 'AUTO_PIPELINE' | 'AUTO_TERRITORY' | 'MANUAL';
  assignedBy: string;
  outstandingAtAssignment: number;
  existing?: InvoiceCollectionAssignment | null;
  nowIso?: string;
}): PlannedInvoiceAssignment {
  const activeDocId = buildActiveInvoiceAssignmentId(params.distributorId, params.invoiceId);
  const existing = params.existing || null;
  const nowIso = params.nowIso || new Date().toISOString();

  if (
    existing &&
    existing.fieldAgentId === params.fieldAgentId &&
    existing.status !== 'REASSIGNED' &&
    existing.status !== 'CLOSED'
  ) {
    return {
      activeDocId,
      isUpdate: true,
      skippedNoChange: true,
      activeRecord: {
        assignmentId: activeDocId,
        distributorId: params.distributorId,
        invoiceId: params.invoiceId,
        retailerId: params.retailerId,
        fieldAgentId: params.fieldAgentId,
        territoryId: existing.territoryId ?? params.territoryId ?? null,
        assignmentSource: existing.assignmentSource || params.assignmentSource,
        assignedBy: existing.assignedBy || params.assignedBy,
        status: existing.status,
        outstandingAtAssignment: existing.outstandingAtAssignment,
        previousFieldAgentId: existing.previousFieldAgentId ?? null,
        reassignedAt: existing.reassignedAt ?? null,
      },
    };
  }

  let historySnapshot: PlannedInvoiceAssignment['historySnapshot'];
  let previousFieldAgentId: string | null = null;
  if (existing && existing.fieldAgentId && existing.fieldAgentId !== params.fieldAgentId) {
    previousFieldAgentId = existing.fieldAgentId;
    historySnapshot = {
      assignmentId: buildInvoiceAssignmentHistoryId(params.invoiceId, existing.fieldAgentId),
      distributorId: params.distributorId,
      invoiceId: params.invoiceId,
      retailerId: params.retailerId,
      fieldAgentId: existing.fieldAgentId,
      territoryId: existing.territoryId ?? null,
      assignmentSource: existing.assignmentSource || 'MANUAL',
      assignedBy: existing.assignedBy || params.assignedBy,
      status: 'REASSIGNED',
      outstandingAtAssignment: existing.outstandingAtAssignment,
      previousFieldAgentId: existing.previousFieldAgentId ?? null,
      reassignedAt: nowIso,
    };
  }

  return {
    activeDocId,
    isUpdate: Boolean(existing),
    skippedNoChange: false,
    activeRecord: {
      assignmentId: activeDocId,
      distributorId: params.distributorId,
      invoiceId: params.invoiceId,
      retailerId: params.retailerId,
      fieldAgentId: params.fieldAgentId,
      territoryId: params.territoryId ?? null,
      assignmentSource: params.assignmentSource,
      assignedBy: params.assignedBy,
      status: 'ASSIGNED',
      outstandingAtAssignment: roundCurrency(params.outstandingAtAssignment),
      previousFieldAgentId,
      reassignedAt: previousFieldAgentId ? nowIso : null,
    },
    historySnapshot,
  };
}

// ---------------------------------------------------------------------------
// 4. Collection Control Centre & Field Agent Performance Engine (Modules 8 & 9)
// ---------------------------------------------------------------------------

export interface ControlCentreSummaryKpis {
  total_retailer_outstanding: number;
  total_overdue_outstanding: number;
  amount_assigned_to_agents: number;
  amount_submitted_by_agents: number;
  amount_pending_approval: number;
  approved_collections_today: number;
  approved_collections_this_month: number;
  pending_approval_count: number;
  unassigned_retailer_count: number;
}

export interface AgentCollectionPerformanceRow {
  agent_id: string;
  agent_name: string;
  mobile: string;
  email: string;
  status: FieldAgent['status'];
  territories_label: string;
  assigned_retailers: number;
  retailers_visited: number;
  retailers_not_visited: number;
  assigned_invoice_count: number;
  total_outstanding_assigned: number;
  amount_submitted: number;
  amount_pending_approval: number;
  amount_approved: number;
  amount_rejected: number;
  collection_efficiency_pct: number;
}

export interface InvoiceCollectionControlRow {
  invoice_id: string;
  invoice_number: string;
  invoice_date: string;
  due_date: string | null;
  age_days: number;
  retailer_id: string;
  retailer_name: string;
  retailer_district: string;
  retailer_pincode: string;
  assigned_agent_id: string | null;
  assigned_agent_name: string | null;
  invoice_assignment_id: string | null;
  invoice_amount: number;
  paid_amount: number;
  outstanding_amount: number;
  pending_agent_submission: number;
  collection_status: InvoiceCollectionStatus | 'UNASSIGNED';
  ar_status: 'PAID' | 'PARTIALLY_PAID' | 'UNPAID' | 'OVERDUE';
  is_overdue: boolean;
}

export interface RetailerOutstandingControlRow {
  retailer_id: string;
  retailer_name: string;
  mobile: string;
  district: string;
  city: string;
  pincode: string;
  total_billed: number;
  total_paid: number;
  total_outstanding: number;
  overdue_amount: number;
  open_invoice_count: number;
  assigned_agent_id: string | null;
  assigned_agent_name: string | null;
  assignment_source: string | null;
  territory_label: string | null;
}

export interface AreaWiseCollectionRow {
  area_key: string;
  district: string;
  area_or_pincode: string;
  assigned_agent_id: string | null;
  assigned_agent_name: string;
  retailer_count: number;
  total_outstanding: number;
  total_collected_approved: number;
  pending_collections: number;
}

export interface CollectionControlCentreReport {
  kpis: ControlCentreSummaryKpis;
  agent_wise: AgentCollectionPerformanceRow[];
  invoice_wise: InvoiceCollectionControlRow[];
  retailer_wise: RetailerOutstandingControlRow[];
  area_wise: AreaWiseCollectionRow[];
  unassigned_retailers: RetailerOutstandingControlRow[];
}

function isoDateFromUnknown(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val.slice(0, 10);
  if (typeof val === 'object' && val !== null) {
    const obj = val as Record<string, unknown>;
    if (typeof obj.toDate === 'function') {
      try {
        return (obj.toDate() as Date).toISOString().slice(0, 10);
      } catch {
        return '';
      }
    }
    if (typeof obj.seconds === 'number') {
      return new Date(obj.seconds * 1000).toISOString().slice(0, 10);
    }
  }
  return '';
}

function daysBetween(dateStr: string, refIso: string): number {
  const a = Date.parse(dateStr);
  const b = Date.parse(refIso);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.max(0, Math.floor((b - a) / (24 * 60 * 60 * 1000)));
}

/**
 * Computes the complete Collection Control Centre & Field Agent Performance dataset
 * strictly for ONE distributor from real Firestore entities.
 * Never counts pending, correction-requested, or rejected collections as approved!
 */
export function buildCollectionControlCentreReport(params: {
  distributorId: string;
  retailers: Retailer[];
  mappings: DistributorRetailerMapping[];
  agents: FieldAgent[];
  territories: DistributorAgentTerritory[];
  retailerAssignments: FieldAgentRetailerAssignment[];
  invoiceAssignments: InvoiceCollectionAssignment[];
  invoices: Invoice[];
  payments: PaymentRecord[];
  allocations: PaymentAllocation[];
  adjustments: CreditAdjustment[];
  collections: FieldCollection[];
  referenceDateIso?: string;
}): CollectionControlCentreReport {
  const {
    distributorId,
    retailers,
    mappings,
    agents,
    territories,
    retailerAssignments,
    invoiceAssignments,
    invoices,
    payments,
    allocations,
    adjustments,
    collections,
  } = params;

  const refDate = (params.referenceDateIso || new Date().toISOString()).slice(0, 10);
  const refMonth = refDate.slice(0, 7);

  // Scope strictly to this distributor
  const distAgents = agents.filter((a) => a.distributor_id === distributorId);
  const agentById = new Map(distAgents.map((a) => [a.agent_id, a]));
  const distTerritories = territories.filter((t) => t.distributorId === distributorId && t.status === 'ACTIVE');
  const distRetAssignments = retailerAssignments.filter(
    (a) => a.distributorId === distributorId && a.status === 'ACTIVE',
  );
  const retAssignmentByRetailer = new Map(distRetAssignments.map((a) => [a.retailerId, a]));

  const distInvAssignments = invoiceAssignments.filter(
    (a) => a.distributorId === distributorId && a.status !== 'REASSIGNED',
  );
  const invAssignmentByInvoice = new Map(distInvAssignments.map((a) => [a.invoiceId, a]));

  const distInvoices = invoices.filter((i) => i.distributor_id === distributorId);
  const distPayments = payments.filter((p) => p.distributor_id === distributorId);
  const distAllocations = allocations.filter((a) => a.distributor_id === distributorId);
  const distAdjustments = adjustments.filter(
    (a) => !a.distributor_id || a.distributor_id === distributorId,
  );
  const distCollections = collections.filter((c) => c.distributor_id === distributorId);

  const retailerById = new Map(retailers.map((r) => [r.retailer_id, r]));
  const mappedRetailerIds = new Set<string>();
  for (const m of mappings) {
    if (m.distributor_id === distributorId && m.retailer_id) mappedRetailerIds.add(m.retailer_id);
  }
  for (const inv of distInvoices) {
    if (inv.retailer_id && !inv.is_duplicate && inv.document_type !== 'TEST_DOCUMENT') {
      mappedRetailerIds.add(inv.retailer_id);
    }
  }

  // Pending collection amount mapped by invoice_id (proposed) for visibility
  const pendingSubmissionByInvoice = new Map<string, number>();
  for (const col of distCollections) {
    if (col.status !== 'PENDING_RECONCILIATION') continue;
    for (const pa of col.proposed_allocations || []) {
      if (!pa.invoice_id) continue;
      pendingSubmissionByInvoice.set(
        pa.invoice_id,
        roundCurrency((pendingSubmissionByInvoice.get(pa.invoice_id) || 0) + (Number(pa.amount) || 0)),
      );
    }
  }

  const retailerWise: RetailerOutstandingControlRow[] = [];
  const invoiceWise: InvoiceCollectionControlRow[] = [];

  for (const rid of mappedRetailerIds) {
    const retailer = retailerById.get(rid) || null;
    const retAssignment = retAssignmentByRetailer.get(rid) || null;
    const assignedAgent = retAssignment ? agentById.get(retAssignment.fieldAgentId) || null : null;

    const stmt = buildRetailerCompleteStatement({
      distributorId,
      retailerId: rid,
      retailer,
      invoices: distInvoices,
      payments: distPayments,
      allocations: distAllocations,
      adjustments: distAdjustments,
      fieldCollections: distCollections,
      asOfDate: refDate,
    });

    const district = String(retailer?.district || '').trim();
    const city = String(retailer?.city || '').trim();
    const pincode = extractRetailerPincode(retailer);
    const shopName =
      retailer?.shop_name ||
      mappings.find((m) => m.distributor_id === distributorId && m.retailer_id === rid)?.retailer_name ||
      rid;

    retailerWise.push({
      retailer_id: rid,
      retailer_name: shopName,
      mobile: retailer?.mobile || '',
      district: district || 'Unclassified',
      city,
      pincode,
      total_billed: stmt.summary.total_billed,
      total_paid: stmt.summary.total_paid,
      total_outstanding: stmt.summary.total_outstanding,
      overdue_amount: stmt.summary.overdue_amount,
      open_invoice_count: stmt.summary.open_invoices.length,
      assigned_agent_id: assignedAgent?.agent_id || retAssignment?.fieldAgentId || null,
      assigned_agent_name: assignedAgent?.name || null,
      assignment_source: retAssignment?.assignmentSource || (retAssignment ? 'MANUAL' : null),
      territory_label: retAssignment?.territoryLabel || null,
    });

    for (const invRow of stmt.invoices) {
      const explicitInvAssign = invAssignmentByInvoice.get(invRow.invoice_id) || null;
      const effectiveAgentId =
        explicitInvAssign?.fieldAgentId || retAssignment?.fieldAgentId || null;
      const effectiveAgent = effectiveAgentId ? agentById.get(effectiveAgentId) || null : null;

      let colStatus: InvoiceCollectionStatus | 'UNASSIGNED';
      if (invRow.remaining_balance <= 0.01) {
        colStatus = 'COLLECTED';
      } else if (explicitInvAssign) {
        colStatus =
          invRow.paid_amount > 0.01 && explicitInvAssign.status === 'ASSIGNED'
            ? 'PARTIALLY_COLLECTED'
            : explicitInvAssign.status;
      } else if (effectiveAgentId) {
        colStatus = invRow.paid_amount > 0.01 ? 'PARTIALLY_COLLECTED' : 'ASSIGNED';
      } else {
        colStatus = 'UNASSIGNED';
      }

      const safeInvoiceDate = invRow.invoice_date || '';
      invoiceWise.push({
        invoice_id: invRow.invoice_id,
        invoice_number: invRow.invoice_number,
        invoice_date: safeInvoiceDate,
        due_date: invRow.due_date,
        age_days: safeInvoiceDate ? daysBetween(safeInvoiceDate, refDate) : 0,
        retailer_id: rid,
        retailer_name: shopName,
        retailer_district: district || 'Unclassified',
        retailer_pincode: pincode,
        assigned_agent_id: effectiveAgentId,
        assigned_agent_name: effectiveAgent?.name || null,
        invoice_assignment_id: explicitInvAssign?.assignmentId || null,
        invoice_amount: invRow.original_amount,
        paid_amount: invRow.paid_amount,
        outstanding_amount: invRow.remaining_balance,
        pending_agent_submission: pendingSubmissionByInvoice.get(invRow.invoice_id) || 0,
        collection_status: colStatus,
        ar_status: invRow.ar_status,
        is_overdue: invRow.is_overdue,
      });
    }
  }

  // Sort lists deterministically
  retailerWise.sort((a, b) => b.total_outstanding - a.total_outstanding || a.retailer_name.localeCompare(b.retailer_name));
  invoiceWise.sort((a, b) => b.outstanding_amount - a.outstanding_amount || (b.invoice_date || '').localeCompare(a.invoice_date || ''));

  const unassignedRetailers = retailerWise.filter((r) => !r.assigned_agent_id);

  // Agent-wise performance (Module 8A + Module 9)
  const agentWise: AgentCollectionPerformanceRow[] = distAgents.map((agent) => {
    const myRetAssignments = distRetAssignments.filter((a) => a.fieldAgentId === agent.agent_id);
    const retailersVisited = myRetAssignments.filter((a) => Boolean(a.lastVisitAt || a.lastVisitStatus)).length;
    const retailersNotVisited = Math.max(0, myRetAssignments.length - retailersVisited);

    const myInvoices = invoiceWise.filter(
      (i) => i.assigned_agent_id === agent.agent_id && i.outstanding_amount > 0.01,
    );
    const totalOutstandingAssigned = roundCurrency(
      myInvoices.reduce((s, i) => s + i.outstanding_amount, 0),
    );

    const myCollections = distCollections.filter((c) => c.agent_id === agent.agent_id);
    const amountSubmitted = roundCurrency(
      myCollections.reduce((s, c) => s + (Number(c.amount) || 0), 0),
    );
    const amountPendingApproval = roundCurrency(
      myCollections
        .filter((c) => c.status === 'PENDING_RECONCILIATION' || c.status === 'CORRECTION_REQUESTED')
        .reduce((s, c) => s + (Number(c.amount) || 0), 0),
    );
    const amountApproved = roundCurrency(
      myCollections
        .filter((c) => c.status === 'VERIFIED')
        .reduce((s, c) => s + (Number(c.amount) || 0), 0),
    );
    const amountRejected = roundCurrency(
      myCollections
        .filter((c) => c.status === 'REJECTED')
        .reduce((s, c) => s + (Number(c.amount) || 0), 0),
    );

    // Efficiency strictly uses APPROVED collections over (approved + remaining assigned outstanding)
    const denom = amountApproved + totalOutstandingAssigned;
    const efficiencyPct = denom > 0 ? roundCurrency((amountApproved / denom) * 100) : 0;

    const myTerritories = distTerritories.filter((t) => t.fieldAgentId === agent.agent_id);
    const territoriesLabel =
      myTerritories.length > 0
        ? myTerritories.map((t) => formatTerritoryLabel(t)).join(' · ')
        : agent.assigned_areas?.join(', ') || 'No territory assigned';

    return {
      agent_id: agent.agent_id,
      agent_name: agent.name,
      mobile: agent.mobile,
      email: agent.email,
      status: agent.status,
      territories_label: territoriesLabel,
      assigned_retailers: myRetAssignments.length,
      retailers_visited: retailersVisited,
      retailers_not_visited: retailersNotVisited,
      assigned_invoice_count: myInvoices.length,
      total_outstanding_assigned: totalOutstandingAssigned,
      amount_submitted: amountSubmitted,
      amount_pending_approval: amountPendingApproval,
      amount_approved: amountApproved,
      amount_rejected: amountRejected,
      collection_efficiency_pct: efficiencyPct,
    };
  });

  // Area-wise report (Module 8D)
  const areaBucket = new Map<string, AreaWiseCollectionRow>();
  for (const r of retailerWise) {
    const areaPart = r.pincode || r.city || 'General Area';
    const key = `${r.district.toLowerCase()}::${areaPart.toLowerCase()}::${r.assigned_agent_id || 'unassigned'}`;
    const existing = areaBucket.get(key) || {
      area_key: key,
      district: r.district,
      area_or_pincode: areaPart,
      assigned_agent_id: r.assigned_agent_id,
      assigned_agent_name: r.assigned_agent_name || 'Unassigned',
      retailer_count: 0,
      total_outstanding: 0,
      total_collected_approved: 0,
      pending_collections: 0,
    };
    existing.retailer_count += 1;
    existing.total_outstanding = roundCurrency(existing.total_outstanding + r.total_outstanding);
    existing.total_collected_approved = roundCurrency(existing.total_collected_approved + r.total_paid);
    const retPending = distCollections
      .filter(
        (c) =>
          c.retailer_id === r.retailer_id &&
          (c.status === 'PENDING_RECONCILIATION' || c.status === 'CORRECTION_REQUESTED'),
      )
      .reduce((s, c) => s + (Number(c.amount) || 0), 0);
    existing.pending_collections = roundCurrency(existing.pending_collections + retPending);
    areaBucket.set(key, existing);
  }
  const areaWise = Array.from(areaBucket.values()).sort(
    (a, b) => b.total_outstanding - a.total_outstanding,
  );

  // Top 7 KPI summary cards (Module 8)
  const totalRetailerOutstanding = roundCurrency(
    retailerWise.reduce((s, r) => s + r.total_outstanding, 0),
  );
  const totalOverdueOutstanding = roundCurrency(
    retailerWise.reduce((s, r) => s + r.overdue_amount, 0),
  );
  const amountAssignedToAgents = roundCurrency(
    invoiceWise
      .filter((i) => Boolean(i.assigned_agent_id) && i.outstanding_amount > 0.01)
      .reduce((s, i) => s + i.outstanding_amount, 0),
  );
  const amountSubmittedByAgents = roundCurrency(
    distCollections.reduce((s, c) => s + (Number(c.amount) || 0), 0),
  );
  const pendingApprovalCols = distCollections.filter(
    (c) => c.status === 'PENDING_RECONCILIATION' || c.status === 'CORRECTION_REQUESTED',
  );
  const amountPendingApproval = roundCurrency(
    pendingApprovalCols.reduce((s, c) => s + (Number(c.amount) || 0), 0),
  );

  let approvedToday = 0;
  let approvedThisMonth = 0;
  for (const p of distPayments) {
    if (p.status !== 'VERIFIED') continue;
    const payDate = (p.payment_date || isoDateFromUnknown(p.verified_at) || isoDateFromUnknown(p.created_at)).slice(0, 10);
    if (payDate === refDate) approvedToday += Number(p.amount) || 0;
    if (payDate.slice(0, 7) === refMonth) approvedThisMonth += Number(p.amount) || 0;
  }

  return {
    kpis: {
      total_retailer_outstanding: totalRetailerOutstanding,
      total_overdue_outstanding: totalOverdueOutstanding,
      amount_assigned_to_agents: amountAssignedToAgents,
      amount_submitted_by_agents: amountSubmittedByAgents,
      amount_pending_approval: amountPendingApproval,
      approved_collections_today: roundCurrency(approvedToday),
      approved_collections_this_month: roundCurrency(approvedThisMonth),
      pending_approval_count: pendingApprovalCols.length,
      unassigned_retailer_count: unassignedRetailers.length,
    },
    agent_wise: agentWise,
    invoice_wise: invoiceWise,
    retailer_wise: retailerWise,
    area_wise: areaWise,
    unassigned_retailers: unassignedRetailers,
  };
}

// ---------------------------------------------------------------------------
// 5. Strict Collection Overpayment Guard (Module 6)
// ---------------------------------------------------------------------------

export function validateInvoiceWiseCollectionSubmission(params: {
  amount: number;
  allocationMode: 'SINGLE_INVOICE' | 'MULTI_INVOICE' | 'GENERAL_UNALLOCATED';
  proposedAllocations: Array<{ invoice_id: string; amount: number }>;
  openInvoiceBalanceById: Map<string, number>;
  isAdvancePayment: boolean;
}): { ok: boolean; error?: string } {
  const totalAmount = roundCurrency(params.amount);
  if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
    return { ok: false, error: 'Collection amount must be greater than zero.' };
  }

  if (params.allocationMode === 'GENERAL_UNALLOCATED') {
    if (!params.isAdvancePayment && params.openInvoiceBalanceById.size === 0) {
      return {
        ok: false,
        error: 'This retailer has no open invoices. Mark as Authorized Advance / Unallocated Credit to proceed.',
      };
    }
    return { ok: true };
  }

  if (params.proposedAllocations.length === 0) {
    return { ok: false, error: 'Select at least one open invoice for invoice-wise collection.' };
  }

  let allocatedSum = 0;
  for (const line of params.proposedAllocations) {
    const lineAmt = roundCurrency(line.amount);
    if (lineAmt <= 0) {
      return { ok: false, error: 'Each selected invoice must have a positive amount.' };
    }
    const openBal = params.openInvoiceBalanceById.get(line.invoice_id);
    if (openBal === undefined || openBal <= 0.01) {
      return {
        ok: false,
        error: `Invoice ${line.invoice_id} has no remaining open balance.`,
      };
    }
    if (lineAmt > openBal + 0.01) {
      return {
        ok: false,
        error: `Amount ₹${lineAmt} exceeds remaining balance ₹${openBal} on invoice ${line.invoice_id}. Use the authorized Advance / Unallocated Credit option for overpayment.`,
      };
    }
    allocatedSum = roundCurrency(allocatedSum + lineAmt);
  }

  if (allocatedSum > totalAmount + 0.01) {
    return {
      ok: false,
      error: `Allocated invoice total (₹${allocatedSum}) exceeds collection amount (₹${totalAmount}).`,
    };
  }

  if (totalAmount > allocatedSum + 0.01 && !params.isAdvancePayment) {
    return {
      ok: false,
      error: `Collection amount (₹${totalAmount}) exceeds selected invoice allocation (₹${allocatedSum}). Reduce the amount or explicitly authorize the excess as Advance / Unallocated Credit.`,
    };
  }

  return { ok: true };
}

export function resolveInvoiceDueDateAndAge(invoice: Invoice, refDateIso?: string): {
  dueDate: string | null;
  ageDays: number;
} {
  const ref = (refDateIso || new Date().toISOString()).slice(0, 10);
  const dueDate = resolveInvoiceDueDate(invoice);
  const ageDays = daysBetween(invoice.invoice_date || ref, ref);
  return { dueDate, ageDays };
}
