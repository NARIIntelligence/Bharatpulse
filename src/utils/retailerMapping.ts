import type {
  DistributorRetailerMapping,
  ExtractedInvoiceData,
  Invoice,
  MappingOutcome,
  MappingSource,
  Retailer,
} from '../types/domain.ts';
import {
  buildMappingId,
  extractPincode,
  isValidVerifiedIndianMobile,
  normalizeIndianPhone,
  normalizeTextKey,
  validateGstin,
} from './invoiceLogic.ts';

// Canonical list of Indian states & UTs for non-fabricating address extraction
const INDIAN_STATES: Array<{ name: string; aliases: string[] }> = [
  { name: 'Andhra Pradesh', aliases: ['andhra pradesh'] },
  { name: 'Arunachal Pradesh', aliases: ['arunachal pradesh'] },
  { name: 'Assam', aliases: ['assam'] },
  { name: 'Bihar', aliases: ['bihar'] },
  { name: 'Chhattisgarh', aliases: ['chhattisgarh', 'chattisgarh'] },
  { name: 'Delhi', aliases: ['new delhi', 'delhi', 'nct of delhi'] },
  { name: 'Goa', aliases: ['goa'] },
  { name: 'Gujarat', aliases: ['gujarat'] },
  { name: 'Haryana', aliases: ['haryana'] },
  { name: 'Himachal Pradesh', aliases: ['himachal pradesh'] },
  { name: 'Jammu and Kashmir', aliases: ['jammu and kashmir', 'jammu & kashmir'] },
  { name: 'Jharkhand', aliases: ['jharkhand'] },
  { name: 'Karnataka', aliases: ['karnataka'] },
  { name: 'Kerala', aliases: ['kerala'] },
  { name: 'Madhya Pradesh', aliases: ['madhya pradesh'] },
  { name: 'Maharashtra', aliases: ['maharashtra'] },
  { name: 'Manipur', aliases: ['manipur'] },
  { name: 'Meghalaya', aliases: ['meghalaya'] },
  { name: 'Mizoram', aliases: ['mizoram'] },
  { name: 'Nagaland', aliases: ['nagaland'] },
  { name: 'Odisha', aliases: ['odisha', 'orissa'] },
  { name: 'Punjab', aliases: ['punjab'] },
  { name: 'Rajasthan', aliases: ['rajasthan'] },
  { name: 'Sikkim', aliases: ['sikkim'] },
  { name: 'Tamil Nadu', aliases: ['tamil nadu'] },
  { name: 'Telangana', aliases: ['telangana'] },
  { name: 'Tripura', aliases: ['tripura'] },
  { name: 'Uttar Pradesh', aliases: ['uttar pradesh'] },
  { name: 'Uttarakhand', aliases: ['uttarakhand', 'uttaranchal'] },
  { name: 'West Bengal', aliases: ['west bengal'] },
  { name: 'Chandigarh', aliases: ['chandigarh'] },
  { name: 'Puducherry', aliases: ['puducherry', 'pondicherry'] },
];

export const GST_STATE_CODES: Record<string, string> = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '30': 'Goa',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
};

export const MAPPING_OUTCOME_LABELS: Record<MappingOutcome, string> = {
  NEW_RETAILER_CREATED_AND_MAPPED: 'New retailer created and mapped',
  EXISTING_RETAILER_MAPPED: 'Existing retailer successfully mapped',
  ALREADY_MAPPED: 'Already mapped',
  IDENTITY_VERIFICATION_REQUIRED: 'Identity verification required',
};

export function cleanNullableText(val: unknown, maxLen = 200): string | null {
  const s = String(val ?? '').trim();
  if (!s) return null;
  const lower = s.toLowerCase();
  if (lower === 'null' || lower === 'n/a' || lower === 'na' || lower === 'none' || lower === '-' || lower === '—') {
    return null;
  }
  return s.slice(0, maxLen);
}

/**
 * Extracts city, district, state, and pincode from invoice fields without inventing missing data.
 * Missing values are explicitly returned as null.
 */
export function parseIndianAddressComponents(params: {
  address?: string | null;
  city?: string | null;
  district?: string | null;
  state?: string | null;
  pincode?: string | null;
  gstin?: string | null;
}): {
  address: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  pincode: string | null;
} {
  const address = cleanNullableText(params.address, 400);
  const explicitPin = String(params.pincode || '').replace(/\D/g, '');
  const extractedPin = address ? extractPincode(address) : '';
  const pincode =
    explicitPin.length === 6 ? explicitPin : extractedPin.length === 6 ? extractedPin : null;

  let state = cleanNullableText(params.state, 80);
  if (!state && address) {
    const addrLower = address.toLowerCase();
    for (const st of INDIAN_STATES) {
      if (st.aliases.some((alias) => new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(addrLower))) {
        state = st.name;
        break;
      }
    }
  }
  const cleanGstin = String(params.gstin || '').trim().toUpperCase();
  if (!state && validateGstin(cleanGstin)) {
    const code = cleanGstin.slice(0, 2);
    if (GST_STATE_CODES[code]) state = GST_STATE_CODES[code];
  }

  let city = cleanNullableText(params.city, 100);
  let district = cleanNullableText(params.district, 100);

  if (address && (!city || !district)) {
    const rawParts = address
      .replace(/\b\d{6}\b/g, '')
      .split(/[,;\n]+/)
      .map((p) => p.replace(/\b(pin|pincode|zip|code|dist|district|india)\b[:.\-\s]*/gi, '').trim())
      .filter((p) => p.length >= 2 && /[a-zA-Z]/.test(p));

    // Check explicit "Dist: X" pattern first
    const distMatch = address.match(/\bdist(?:rict)?[:.\-\s]+([a-zA-Z][a-zA-Z\s]{1,35}?)(?:[,;\n\d]|$)/i);
    if (!district && distMatch?.[1]) {
      const candidate = distMatch[1].trim();
      if (candidate.length >= 2 && (!state || candidate.toLowerCase() !== state.toLowerCase())) {
        district = candidate.slice(0, 100);
      }
    }

    // Filter out parts that are purely the state name or street/house numbers
    const locParts = rawParts.filter((p) => {
      if (state && p.toLowerCase() === state.toLowerCase()) return false;
      if (/^(shop|plot|house|h\.?no|ward|floor|flat|unit|block|sector|road|rd|marg|street|st|opp|near|behind|bazar|bazaar|market|main)\b/i.test(p)) {
        return false;
      }
      return p.length <= 40 && !/\d{3,}/.test(p);
    });

    if (!city && locParts.length >= 1) {
      city = locParts[locParts.length - 1].slice(0, 100);
    }
    if (!district && locParts.length >= 2) {
      district = locParts[locParts.length - 1].slice(0, 100);
    }
  }

  return {
    address,
    city: city || null,
    district: district || null,
    state: state || null,
    pincode,
  };
}

/**
 * Simple deterministic FNV-1a 64-bit hex hash (works in both browser & Node without node:crypto).
 */
export function stableKeyHash(input: string): string {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const p1 = (h2 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h1 >>> 0).toString(16).padStart(8, '0');
  return `${p1}${p2}`;
}

export interface RetailerIdentityKeyDescriptor {
  keyId: string;
  keyType: 'GSTIN' | 'MOBILE' | 'COMPOSITE';
  normalizedValue: string;
}

/**
 * Computes canonical cross-distributor lookup keys in strict matching priority:
 * 1. Exact valid GSTIN
 * 2. Verified Indian mobile number
 * 3. Normalized shop name + address + 6-digit PIN code
 *
 * Returns null/empty entries for missing components — never invents identifiers.
 */
export function buildRetailerIdentityKeys(extracted: Partial<ExtractedInvoiceData>): {
  gstinKey: RetailerIdentityKeyDescriptor | null;
  mobileKey: RetailerIdentityKeyDescriptor | null;
  compositeKey: RetailerIdentityKeyDescriptor | null;
  primaryKey: RetailerIdentityKeyDescriptor | null;
  validGstin: string | null;
  verifiedMobile: string | null;
  normalizedShopName: string;
  normalizedAddress: string;
  pincode: string | null;
} {
  const rawGstin = String(extracted.retailer_gstin || '').trim().toUpperCase();
  const validGstin = validateGstin(rawGstin) ? rawGstin : null;

  const normPhone = normalizeIndianPhone(extracted.retailer_mobile);
  const verifiedMobile =
    normPhone && isValidVerifiedIndianMobile(normPhone) ? normPhone : null;

  const addrInfo = parseIndianAddressComponents({
    address: extracted.retailer_address,
    city: extracted.retailer_city,
    district: extracted.retailer_district,
    state: extracted.retailer_state,
    pincode: extracted.retailer_pincode,
    gstin: validGstin,
  });

  const normalizedShopName = normalizeTextKey(extracted.retailer_name);
  const normalizedAddress = normalizeTextKey(addrInfo.address || '');
  const pincode = addrInfo.pincode;

  const gstinKey: RetailerIdentityKeyDescriptor | null = validGstin
    ? {
        keyId: `gstin_${validGstin.toLowerCase()}`,
        keyType: 'GSTIN',
        normalizedValue: validGstin,
      }
    : null;

  const mobileDigits = verifiedMobile ? verifiedMobile.replace(/\D/g, '').slice(-10) : '';
  const mobileKey: RetailerIdentityKeyDescriptor | null =
    mobileDigits.length === 10
      ? {
          keyId: `mob_${mobileDigits}`,
          keyType: 'MOBILE',
          normalizedValue: `+91${mobileDigits}`,
        }
      : null;

  // Composite key strictly requires shop name + meaningful address + 6-digit PIN code
  const compositeKey: RetailerIdentityKeyDescriptor | null =
    normalizedShopName.length >= 3 && normalizedAddress.length >= 5 && pincode && pincode.length === 6
      ? {
          keyId: `comp_${stableKeyHash(`${normalizedShopName}|${normalizedAddress}|${pincode}`)}`,
          keyType: 'COMPOSITE',
          normalizedValue: `${normalizedShopName}|${pincode}`,
        }
      : null;

  const primaryKey = gstinKey || mobileKey || compositeKey;

  return {
    gstinKey,
    mobileKey,
    compositeKey,
    primaryKey,
    validGstin,
    verifiedMobile,
    normalizedShopName,
    normalizedAddress,
    pincode,
  };
}

/**
 * Formats a human-readable unique Retailer ID such as RPT-000125.
 */
export function formatRetailerCode(sequenceNumber: number): string {
  const safeSeq = Math.max(1, Math.floor(Number(sequenceNumber) || 1));
  return `RPT-${String(safeSeq).padStart(6, '0')}`;
}

/**
 * Deterministic fallback RPT ID when counter allocation is bypassed or retrying.
 */
export function buildFallbackRptId(primaryKeyId: string): string {
  const raw = stableKeyHash(primaryKeyId).slice(0, 8).toUpperCase();
  return `RPT-${raw}`;
}

/**
 * Checks whether two retailer shop names share enough identity tokens to avoid
 * wrongly matching unrelated accounts on a shared phone number.
 */
export function areShopNamesCompatible(nameA: string | null | undefined, nameB: string | null | undefined): boolean {
  const a = normalizeTextKey(nameA || '');
  const b = normalizeTextKey(nameB || '');
  if (!a || !b) return true; // If one side is blank, rely on primary key
  if (a === b || a.includes(b) || b.includes(a)) return true;

  const stop = new Set(['general', 'store', 'stores', 'mart', 'traders', 'trading', 'agency', 'agencies', 'enterprise', 'enterprises', 'super', 'kirana', 'shop', 'and', 'co', 'pvt', 'ltd', 'llp', 'm/s', 'ms', 'shri', 'sri', 'new']);
  const tokensA = a.split(/\s+/).filter((t) => t.length >= 3 && !stop.has(t));
  const tokensB = b.split(/\s+/).filter((t) => t.length >= 3 && !stop.has(t));
  if (tokensA.length === 0 || tokensB.length === 0) return false;
  return tokensA.some((t) => tokensB.includes(t));
}

export type StrictMatchDecision =
  | {
      kind: 'MATCHED';
      retailer: Retailer;
      matchedBy: 'GSTIN' | 'MOBILE' | 'SHOP_NAME_ADDRESS_PINCODE';
      confidence: number;
    }
  | {
      kind: 'CREATE_NEW';
      primaryKey: RetailerIdentityKeyDescriptor;
      reason: string;
    }
  | {
      kind: 'IDENTITY_CONFLICT';
      reason: string;
      conflictingRetailerIds: string[];
    }
  | {
      kind: 'INCOMPLETE_IDENTITY';
      reason: string;
    };

/**
 * Strict 3-tier retailer matching with ZERO fuzzy-name-only merging and explicit conflict detection:
 * 1. Exact valid GSTIN match
 * 2. Verified mobile number match (WITH additional GSTIN & shop-name compatibility checks)
 * 3. Normalized shop name + address + 6-digit PIN code match (NEVER merges different valid GSTINs)
 *
 * Returns IDENTITY_CONFLICT or INCOMPLETE_IDENTITY when human Admin review is required.
 */
export function resolveRetailerIdentityStrict(
  extracted: Partial<ExtractedInvoiceData>,
  retailers: Retailer[],
): StrictMatchDecision {
  const activeRetailers = retailers.filter((r) => r.status === 'active' && !r.merged_into_retailer_id);
  const shopName = cleanNullableText(extracted.retailer_name, 200);
  const keys = buildRetailerIdentityKeys(extracted);

  if (!shopName || shopName.length < 2) {
    return {
      kind: 'INCOMPLETE_IDENTITY',
      reason: 'Extracted buyer/shop name is missing or unreadable.',
    };
  }

  // Raw invalid GSTIN warning (e.g. garbled OCR GSTIN that failed format validation)
  const rawGstin = String(extracted.retailer_gstin || '').trim().toUpperCase();
  const hasInvalidGstin = rawGstin.length > 0 && !keys.validGstin;

  // Priority 1: Exact valid GSTIN match
  let byGstin: Retailer | null = null;
  if (keys.validGstin) {
    byGstin =
      activeRetailers.find(
        (r) => String(r.gstin || '').trim().toUpperCase() === keys.validGstin,
      ) || null;
  }

  // Priority 2: Verified mobile number match (candidate check)
  let byMobile: Retailer | null = null;
  if (keys.verifiedMobile) {
    byMobile =
      activeRetailers.find(
        (r) => normalizeIndianPhone(r.mobile) === keys.verifiedMobile,
      ) || null;
  }

  // Detect GSTIN vs Mobile conflict (two different existing retailers!)
  if (byGstin && byMobile && byGstin.retailer_id !== byMobile.retailer_id) {
    return {
      kind: 'IDENTITY_CONFLICT',
      reason: `Conflicting identity: GSTIN ${keys.validGstin} matches "${byGstin.shop_name}" (${byGstin.retailer_id}) while mobile ${keys.verifiedMobile} matches "${byMobile.shop_name}" (${byMobile.retailer_id}). Sent to Admin exception queue.`,
      conflictingRetailerIds: [byGstin.retailer_id, byMobile.retailer_id],
    };
  }

  if (byGstin) {
    return {
      kind: 'MATCHED',
      retailer: byGstin,
      matchedBy: 'GSTIN',
      confidence: 1.0,
    };
  }

  if (byMobile) {
    const existingGstin = String(byMobile.gstin || '').trim().toUpperCase();
    const existingValidGstin = validateGstin(existingGstin) ? existingGstin : null;

    // Never merge two retailers with DIFFERENT valid GSTINs
    if (keys.validGstin && existingValidGstin && keys.validGstin !== existingValidGstin) {
      return {
        kind: 'CREATE_NEW',
        primaryKey: keys.gstinKey!,
        reason: `Extracted GSTIN ${keys.validGstin} differs from existing retailer ${byMobile.retailer_id} GSTIN ${existingValidGstin}; creating a separate retailer record.`,
      };
    }

    // If neither side has a matching GSTIN, verify shop name compatibility before trusting phone match
    if (!keys.validGstin && !areShopNamesCompatible(shopName, byMobile.shop_name)) {
      return {
        kind: 'IDENTITY_CONFLICT',
        reason: `Mobile ${keys.verifiedMobile} matches existing retailer "${byMobile.shop_name}" (${byMobile.retailer_id}), but invoice shop name "${shopName}" is materially different without matching GSTIN. Sent to Admin review.`,
        conflictingRetailerIds: [byMobile.retailer_id],
      };
    }

    // If invoice has a valid GSTIN and existing mobile-matched retailer had NO GSTIN, match safely only if shop name is compatible
    if (keys.validGstin && !existingValidGstin && !areShopNamesCompatible(shopName, byMobile.shop_name)) {
      return {
        kind: 'IDENTITY_CONFLICT',
        reason: `Invoice has GSTIN ${keys.validGstin} for "${shopName}", while mobile ${keys.verifiedMobile} belongs to "${byMobile.shop_name}" (${byMobile.retailer_id}). Sent to Admin review.`,
        conflictingRetailerIds: [byMobile.retailer_id],
      };
    }

    return {
      kind: 'MATCHED',
      retailer: byMobile,
      matchedBy: 'MOBILE',
      confidence: 0.96,
    };
  }

  // Priority 3: Normalized shop name + address + 6-digit PIN code match
  if (keys.compositeKey && keys.pincode) {
    const byComposite = activeRetailers.find((r) => {
      const rName = normalizeTextKey(r.shop_name);
      const rAddr = normalizeTextKey(r.address || '');
      const rPin =
        String(r.pincode || '').replace(/\D/g, '').slice(0, 6) ||
        extractPincode(r.address || '');
      if (rPin !== keys.pincode) return false;
      if (rName !== keys.normalizedShopName) return false;
      if (!rAddr || rAddr.length < 5) return false;
      if (!(rAddr === keys.normalizedAddress || rAddr.includes(keys.normalizedAddress) || keys.normalizedAddress.includes(rAddr))) {
        return false;
      }
      // Critical guard: NEVER merge if both have valid DIFFERENT GSTINs!
      const rGstin = String(r.gstin || '').trim().toUpperCase();
      if (keys.validGstin && validateGstin(rGstin) && rGstin !== keys.validGstin) {
        return false;
      }
      return true;
    });

    if (byComposite) {
      return {
        kind: 'MATCHED',
        retailer: byComposite,
        matchedBy: 'SHOP_NAME_ADDRESS_PINCODE',
        confidence: 0.9,
      };
    }
  }

  // Incomplete / malformed GSTIN guard (don't auto-create garbage identity from corrupted GSTIN without valid mobile)
  if (hasInvalidGstin && !keys.verifiedMobile) {
    return {
      kind: 'INCOMPLETE_IDENTITY',
      reason: `Extracted buyer GSTIN "${rawGstin}" failed format validation and no verified mobile number was found. Sent to Admin exception queue.`,
    };
  }

  // Eligible for automatic creation ONLY when a reliable primary identity exists (GSTIN, verified mobile, or name+address+PIN)
  if (keys.primaryKey) {
    return {
      kind: 'CREATE_NEW',
      primaryKey: keys.primaryKey,
      reason: `No existing retailer matched via ${keys.primaryKey.keyType}; creating provisional retailer.`,
    };
  }

  return {
    kind: 'INCOMPLETE_IDENTITY',
    reason: 'Incomplete buyer identity: missing valid GSTIN, verified mobile number, and full address + PIN code. No retailer account was guessed or invented.',
  };
}

/**
 * Evaluates exact mapping outcome status for Distributor UI & audit logs.
 */
export function evaluateMappingOutcome(params: {
  matched: boolean;
  retailerCreated: boolean;
  hadExistingMapping: boolean;
}): MappingOutcome {
  if (!params.matched) return 'IDENTITY_VERIFICATION_REQUIRED';
  if (params.retailerCreated) return 'NEW_RETAILER_CREATED_AND_MAPPED';
  if (params.hadExistingMapping) return 'ALREADY_MAPPED';
  return 'EXISTING_RETAILER_MAPPED';
}

/**
 * Builds an audited merge plan combining a duplicate source retailer into a target retailer.
 * Preserves ALL distributor mappings and NEVER changes invoice distributor ownership.
 */
export function buildAuditedMergePlan(params: {
  sourceRetailer: Retailer;
  targetRetailer: Retailer;
  allMappings: DistributorRetailerMapping[];
  allInvoices: Invoice[];
}): {
  mappingsToUpsert: Array<{
    mappingId: string;
    isUpdate: boolean;
    data: Omit<DistributorRetailerMapping, 'created_at' | 'updated_at'>;
  }>;
  mappingIdsToDeactivate: string[];
  invoiceIdsToRepoint: string[];
} {
  const srcId = params.sourceRetailer.retailer_id;
  const tgtId = params.targetRetailer.retailer_id;
  if (srcId === tgtId) {
    throw new Error('Cannot merge a retailer into itself.');
  }

  const targetByDist = new Map<string, DistributorRetailerMapping>();
  const sourceMappings: DistributorRetailerMapping[] = [];
  for (const m of params.allMappings) {
    if (m.retailer_id === tgtId) targetByDist.set(m.distributor_id, m);
    if (m.retailer_id === srcId) sourceMappings.push(m);
  }

  const mappingsToUpsert: Array<{
    mappingId: string;
    isUpdate: boolean;
    data: Omit<DistributorRetailerMapping, 'created_at' | 'updated_at'>;
  }> = [];
  const mappingIdsToDeactivate: string[] = [];

  for (const sm of sourceMappings) {
    const targetMappingId = buildMappingId(sm.distributor_id, tgtId);
    const existingTarget = targetByDist.get(sm.distributor_id);

    if (existingTarget) {
      const firstDate =
        [existingTarget.first_invoice_date, sm.first_invoice_date].filter(Boolean).sort()[0] ||
        existingTarget.first_invoice_date;
      const lastDate =
        [existingTarget.last_invoice_date, sm.last_invoice_date].filter(Boolean).sort().pop() ||
        existingTarget.last_invoice_date;
      mappingsToUpsert.push({
        mappingId: targetMappingId,
        isUpdate: true,
        data: {
          mapping_id: targetMappingId,
          distributor_id: sm.distributor_id,
          distributor_name: existingTarget.distributor_name || sm.distributor_name || '',
          retailer_id: tgtId,
          retailer_name: params.targetRetailer.shop_name,
          retailer_gstin: params.targetRetailer.gstin || existingTarget.retailer_gstin || '',
          source_invoice_id: existingTarget.source_invoice_id || sm.source_invoice_id || '',
          mapping_source:
            (existingTarget.mapping_confidence || 0) >= (sm.mapping_confidence || 0)
              ? existingTarget.mapping_source
              : sm.mapping_source,
          mapping_confidence: Math.max(
            existingTarget.mapping_confidence || 0,
            sm.mapping_confidence || 0,
          ),
          first_invoice_date: firstDate,
          last_invoice_date: lastDate,
          total_invoice_count:
            (Number(existingTarget.total_invoice_count) || 0) +
            (Number(sm.total_invoice_count) || 0),
          total_invoice_value: Number(
            (
              (Number(existingTarget.total_invoice_value) || 0) +
              (Number(sm.total_invoice_value) || 0)
            ).toFixed(2),
          ),
          relationship_status: params.targetRetailer.is_provisional ? 'PROVISIONAL' : 'ACTIVE',
          mapping_status: 'MAPPED',
        },
      });
    } else {
      mappingsToUpsert.push({
        mappingId: targetMappingId,
        isUpdate: false,
        data: {
          mapping_id: targetMappingId,
          distributor_id: sm.distributor_id,
          distributor_name: sm.distributor_name || '',
          retailer_id: tgtId,
          retailer_name: params.targetRetailer.shop_name,
          retailer_gstin: params.targetRetailer.gstin || sm.retailer_gstin || '',
          source_invoice_id: sm.source_invoice_id || '',
          mapping_source: sm.mapping_source,
          mapping_confidence: sm.mapping_confidence,
          first_invoice_date: sm.first_invoice_date,
          last_invoice_date: sm.last_invoice_date,
          total_invoice_count: Number(sm.total_invoice_count) || 0,
          total_invoice_value: Number(sm.total_invoice_value) || 0,
          relationship_status: params.targetRetailer.is_provisional ? 'PROVISIONAL' : 'ACTIVE',
          mapping_status: sm.mapping_status || 'MAPPED',
        },
      });
    }
    mappingIdsToDeactivate.push(sm.mapping_id);
  }

  // Only repoint retailer_id on invoices; distributor_id ownership NEVER changes!
  const invoiceIdsToRepoint = params.allInvoices
    .filter((inv) => inv.retailer_id === srcId)
    .map((inv) => inv.invoice_id);

  return {
    mappingsToUpsert,
    mappingIdsToDeactivate,
    invoiceIdsToRepoint,
  };
}
