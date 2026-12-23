import type { Express, Request, Response } from 'express';
import {
  type FsConfig,
  fsCommitAtomicWrites,
  fsCommitSetDoc,
  fsCommitUpdateDoc,
  fsGetDoc,
  fsRunQuery,
  isFirestorePreconditionError,
} from './firestoreRest.ts';
import type {
  CreditAdjustment,
  Distributor,
  DistributorRetailerMapping,
  ExtractedInvoiceData,
  FieldAgent,
  FieldAgentRetailerAssignment,
  FieldCollection,
  FieldVisitStatus,
  Invoice,
  InvoiceCollectionAssignment,
  MappingOutcome,
  MappingSource,
  MappingStatus,
  PaymentAllocation,
  PaymentRecord,
  Retailer,
  RetailerIdentityKey,
  UserProfile,
  UserRole,
} from '../src/types/domain.ts';
import { buildRetailerCompleteStatement } from '../src/utils/accountsReceivable.ts';
import { diagnoseRetailerInvoicesForAgent } from '../src/utils/invoicePdfWorkflow.ts';
import { buildMappingId, validateGstin } from '../src/utils/invoiceLogic.ts';
import {
  areShopNamesCompatible,
  buildAuditedMergePlan,
  buildFallbackRptId,
  buildRetailerIdentityKeys,
  cleanNullableText,
  evaluateMappingOutcome,
  formatRetailerCode,
  MAPPING_OUTCOME_LABELS,
  parseIndianAddressComponents,
  resolveRetailerIdentityStrict,
} from '../src/utils/retailerMapping.ts';
import {
  buildAgentPerformanceSummary,
  buildActiveAssignmentId,
  canFieldAgentCollectForRetailer,
  computeDistributorRetailerOutstanding,
  planBulkRetailerAssignment,
  validateAssignmentEligibility,
} from '../src/utils/fieldAgentAssignments.ts';

export interface RetailerResolutionStore {
  getIdentityKey(keyId: string): Promise<RetailerIdentityKey | null>;
  getRetailer(retailerId: string): Promise<Retailer | null>;
  listKnownRetailers(): Promise<Retailer[]>;
  getMapping(mappingId: string): Promise<DistributorRetailerMapping | null>;
  allocateRetailerId(fallbackKeyId: string): Promise<string>;
  /**
   * Atomically creates the retailer record AND claims every identity key (GSTIN, mobile, composite)
   * with exists=false preconditions. Must throw a precondition error if ANY key or retailer ID already exists.
   */
  atomicCreateRetailerAndKeys(params: {
    retailer: Omit<Retailer, 'created_at' | 'updated_at'>;
    keys: Array<Omit<RetailerIdentityKey, 'created_at' | 'updated_at'>>;
  }): Promise<void>;
  /**
   * Upserts the distributor-retailer mapping (scoped strictly to distributorId + retailerId).
   * Never overwrites another distributor's mapping.
   */
  upsertMapping(params: {
    mapping: Omit<DistributorRetailerMapping, 'created_at' | 'updated_at'>;
    isUpdate: boolean;
  }): Promise<void>;
}

export interface ResolveAndMapResult {
  retailer: Retailer | null;
  retailerCreated: boolean;
  mappingId: string;
  hadExistingMapping: boolean;
  matchMethod: MappingSource;
  matchConfidence: number;
  mappingStatus: MappingStatus;
  mappingOutcome: MappingOutcome;
  mappingOutcomeLabel: string;
  validationNotes: string[];
  eventDescription: string;
  conflictRetailerIds: string[];
}

/**
 * Trusted backend resolver for automatic retailer matching, race-safe creation,
 * and many-to-many distributor-retailer mapping.
 *
 * Strictly enforces:
 * - No fuzzy-name-only merging (similar names with different GSTINs stay separate!)
 * - Atomic identity-key locking so simultaneous uploads from multiple distributors create EXACTLY ONE retailer
 * - Never overwrites another distributor's mapping
 * - Never invents missing mobile numbers, GSTINs, or addresses (stores missing values as null)
 */
export async function resolveCreateAndMapRetailer(params: {
  store: RetailerResolutionStore;
  extracted: Partial<ExtractedInvoiceData>;
  distributorId: string;
  distributorName: string;
  invoiceId: string;
  invoiceDate: string;
  invoiceAmount: number | null;
  isDuplicate: boolean;
  isTestDocument: boolean;
}): Promise<ResolveAndMapResult> {
  const { store, extracted, distributorId, distributorName, invoiceId } = params;
  const validationNotes: string[] = [];
  const keys = buildRetailerIdentityKeys(extracted);
  const addrInfo = parseIndianAddressComponents({
    address: extracted.retailer_address,
    city: extracted.retailer_city,
    district: extracted.retailer_district,
    state: extracted.retailer_state,
    pincode: extracted.retailer_pincode,
    gstin: keys.validGstin,
  });

  // Step 1: Cross-distributor exact identity index lookup (GSTIN > MOBILE > COMPOSITE)
  const [idxGstin, idxMobile, idxComposite] = await Promise.all([
    keys.gstinKey ? store.getIdentityKey(keys.gstinKey.keyId).catch(() => null) : Promise.resolve(null),
    keys.mobileKey ? store.getIdentityKey(keys.mobileKey.keyId).catch(() => null) : Promise.resolve(null),
    keys.compositeKey ? store.getIdentityKey(keys.compositeKey.keyId).catch(() => null) : Promise.resolve(null),
  ]);

  let matchedRetailer: Retailer | null = null;
  let retailerCreated = false;
  let matchMethod: MappingSource = 'NONE';
  let matchConfidence = 0;

  // Detect conflict between GSTIN index entry and Mobile index entry
  if (idxGstin && idxMobile && idxGstin.retailer_id !== idxMobile.retailer_id) {
    const note = `IDENTITY_CONFLICT: GSTIN ${keys.validGstin} points to retailer ${idxGstin.retailer_id} ("${idxGstin.shop_name}") while mobile ${keys.verifiedMobile} points to ${idxMobile.retailer_id} ("${idxMobile.shop_name}"). Sent to Admin exception queue.`;
    return {
      retailer: null,
      retailerCreated: false,
      mappingId: '',
      hadExistingMapping: false,
      matchMethod: 'NONE',
      matchConfidence: 0,
      mappingStatus: 'UNMATCHED_EXCEPTION',
      mappingOutcome: 'IDENTITY_VERIFICATION_REQUIRED',
      mappingOutcomeLabel: MAPPING_OUTCOME_LABELS.IDENTITY_VERIFICATION_REQUIRED,
      validationNotes: [note],
      eventDescription: note,
      conflictRetailerIds: [idxGstin.retailer_id, idxMobile.retailer_id],
    };
  }

  const indexHit =
    idxGstin
      ? { hit: idxGstin, method: 'GSTIN' as const, confidence: 1.0 }
      : idxMobile
      ? { hit: idxMobile, method: 'MOBILE' as const, confidence: 0.96 }
      : idxComposite
      ? { hit: idxComposite, method: 'SHOP_NAME_ADDRESS_PINCODE' as const, confidence: 0.9 }
      : null;

  if (indexHit) {
    const { hit, method, confidence } = indexHit;
    const hitGstin = String(hit.gstin || '').trim().toUpperCase();
    const hitValidGstin = validateGstin(hitGstin) ? hitGstin : null;

    // Critical safety check: NEVER reuse mobile/composite match if BOTH sides have DIFFERENT valid GSTINs
    const hasGstinMismatch = Boolean(
      method !== 'GSTIN' && keys.validGstin && hitValidGstin && keys.validGstin !== hitValidGstin,
    );

    // Critical safety check: On mobile-only match without GSTIN match, confirm shop name compatibility
    const hasMobileNameConflict = Boolean(
      method === 'MOBILE' &&
        (!keys.validGstin || !hitValidGstin) &&
        !areShopNamesCompatible(extracted.retailer_name, hit.shop_name),
    );

    if (hasMobileNameConflict) {
      const note = `IDENTITY_CONFLICT: Mobile ${keys.verifiedMobile} belongs to "${hit.shop_name}" (${hit.retailer_id}), which conflicts with extracted buyer "${extracted.retailer_name}". Sent to Admin exception queue.`;
      return {
        retailer: null,
        retailerCreated: false,
        mappingId: '',
        hadExistingMapping: false,
        matchMethod: 'NONE',
        matchConfidence: 0,
        mappingStatus: 'UNMATCHED_EXCEPTION',
        mappingOutcome: 'IDENTITY_VERIFICATION_REQUIRED',
        mappingOutcomeLabel: MAPPING_OUTCOME_LABELS.IDENTITY_VERIFICATION_REQUIRED,
        validationNotes: [note],
        eventDescription: note,
        conflictRetailerIds: [hit.retailer_id],
      };
    }

    if (!hasGstinMismatch) {
      const fetched = await store.getRetailer(hit.retailer_id).catch(() => null);
      if (fetched && fetched.merged_into_retailer_id) {
        const mergedTarget = await store.getRetailer(fetched.merged_into_retailer_id).catch(() => null);
        matchedRetailer = mergedTarget || fetched;
      } else {
        matchedRetailer =
          fetched ||
          ({
            retailer_id: hit.retailer_id,
            shop_name: hit.shop_name,
            gstin: hit.gstin || '',
            owner_email: '',
            mobile: keys.verifiedMobile || '',
            is_provisional: Boolean(hit.is_provisional),
            status: 'active',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          } as Retailer);
      }
      matchMethod = method;
      matchConfidence = confidence;
    }
  }

  // Step 2: Fallback check against accessible retailer list (handles legacy retailers created before identity index!)
  let decisionCreateKey = keys.primaryKey;
  if (!matchedRetailer) {
    const knownRetailers = await store.listKnownRetailers().catch(() => [] as Retailer[]);
    const strictDecision = resolveRetailerIdentityStrict(extracted, knownRetailers);

    if (strictDecision.kind === 'MATCHED') {
      matchedRetailer = strictDecision.retailer;
      matchMethod = strictDecision.matchedBy;
      matchConfidence = strictDecision.confidence;
    } else if (strictDecision.kind === 'IDENTITY_CONFLICT') {
      return {
        retailer: null,
        retailerCreated: false,
        mappingId: '',
        hadExistingMapping: false,
        matchMethod: 'NONE',
        matchConfidence: 0,
        mappingStatus: 'UNMATCHED_EXCEPTION',
        mappingOutcome: 'IDENTITY_VERIFICATION_REQUIRED',
        mappingOutcomeLabel: MAPPING_OUTCOME_LABELS.IDENTITY_VERIFICATION_REQUIRED,
        validationNotes: [strictDecision.reason],
        eventDescription: strictDecision.reason,
        conflictRetailerIds: strictDecision.conflictingRetailerIds,
      };
    } else if (strictDecision.kind === 'INCOMPLETE_IDENTITY') {
      return {
        retailer: null,
        retailerCreated: false,
        mappingId: '',
        hadExistingMapping: false,
        matchMethod: 'NONE',
        matchConfidence: 0,
        mappingStatus: 'UNMATCHED_EXCEPTION',
        mappingOutcome: 'IDENTITY_VERIFICATION_REQUIRED',
        mappingOutcomeLabel: MAPPING_OUTCOME_LABELS.IDENTITY_VERIFICATION_REQUIRED,
        validationNotes: [strictDecision.reason],
        eventDescription: strictDecision.reason,
        conflictRetailerIds: [],
      };
    } else {
      decisionCreateKey = strictDecision.primaryKey;
    }
  }

  // Step 3: Race-safe atomic creation if still unmatched
  if (!matchedRetailer && decisionCreateKey) {
    const shopName = cleanNullableText(extracted.retailer_name, 200)!;
    const allocatedId = await store.allocateRetailerId(decisionCreateKey.keyId);
    const hasVerifiedContact = Boolean(keys.validGstin && keys.verifiedMobile);
    const retailerDraft: Omit<Retailer, 'created_at' | 'updated_at'> = {
      retailer_id: allocatedId,
      shop_name: shopName,
      gstin: keys.validGstin || '',
      owner_email: '',
      mobile: keys.verifiedMobile || '',
      mobile_verified: Boolean(keys.verifiedMobile),
      address: addrInfo.address || '',
      city: addrInfo.city,
      district: addrInfo.district,
      state: addrInfo.state,
      pincode: addrInfo.pincode || '',
      source_invoice_id: invoiceId,
      is_provisional: !hasVerifiedContact,
      registration_source: 'AUTO_INVOICE_REGISTRATION',
      registration_status: keys.validGstin ? 'PROVISIONAL' : 'PROVISIONAL',
      assigned_distributor_id: distributorId,
      status: 'active',
    };

    const keysToClaim: Array<Omit<RetailerIdentityKey, 'created_at' | 'updated_at'>> = [];
    if (keys.gstinKey) {
      keysToClaim.push({
        key_id: keys.gstinKey.keyId,
        key_type: 'GSTIN',
        retailer_id: allocatedId,
        shop_name: shopName,
        gstin: keys.validGstin || '',
        is_provisional: retailerDraft.is_provisional,
      });
    }
    if (keys.mobileKey && !keys.gstinKey) {
      // Only claim mobile lock as primary if no GSTIN (or avoid blocking distinct GSTINs sharing a phone)
      keysToClaim.push({
        key_id: keys.mobileKey.keyId,
        key_type: 'MOBILE',
        retailer_id: allocatedId,
        shop_name: shopName,
        gstin: '',
        is_provisional: retailerDraft.is_provisional,
      });
    } else if (keys.mobileKey && keys.gstinKey && !idxMobile) {
      keysToClaim.push({
        key_id: keys.mobileKey.keyId,
        key_type: 'MOBILE',
        retailer_id: allocatedId,
        shop_name: shopName,
        gstin: keys.validGstin || '',
        is_provisional: retailerDraft.is_provisional,
      });
    }
    if (keys.compositeKey && !idxComposite) {
      keysToClaim.push({
        key_id: keys.compositeKey.keyId,
        key_type: 'COMPOSITE',
        retailer_id: allocatedId,
        shop_name: shopName,
        gstin: keys.validGstin || '',
        is_provisional: retailerDraft.is_provisional,
      });
    }

    try {
      await store.atomicCreateRetailerAndKeys({
        retailer: retailerDraft,
        keys: keysToClaim,
      });
      matchedRetailer = {
        ...retailerDraft,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      retailerCreated = true;
      matchMethod = 'PROVISIONAL_AUTO_CREATED';
      matchConfidence = keys.validGstin ? 0.95 : keys.verifiedMobile ? 0.88 : 0.82;
    } catch (err) {
      if (isFirestorePreconditionError(err) || (err as { code?: string })?.code === 'ALREADY_EXISTS') {
        // Simultaneous upload race: another distributor just created this retailer — re-read winner!
        const winnerKey =
          (keys.gstinKey ? await store.getIdentityKey(keys.gstinKey.keyId).catch(() => null) : null) ||
          (keys.mobileKey ? await store.getIdentityKey(keys.mobileKey.keyId).catch(() => null) : null) ||
          (keys.compositeKey ? await store.getIdentityKey(keys.compositeKey.keyId).catch(() => null) : null);

        if (winnerKey) {
          const winnerRetailer = await store.getRetailer(winnerKey.retailer_id).catch(() => null);
          matchedRetailer =
            winnerRetailer ||
            ({
              retailer_id: winnerKey.retailer_id,
              shop_name: winnerKey.shop_name,
              gstin: winnerKey.gstin || '',
              owner_email: '',
              mobile: keys.verifiedMobile || '',
              is_provisional: Boolean(winnerKey.is_provisional),
              status: 'active',
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            } as Retailer);
          retailerCreated = false;
          matchMethod =
            winnerKey.key_type === 'GSTIN'
              ? 'GSTIN'
              : winnerKey.key_type === 'MOBILE'
              ? 'MOBILE'
              : 'SHOP_NAME_ADDRESS_PINCODE';
          matchConfidence = winnerKey.key_type === 'GSTIN' ? 1.0 : winnerKey.key_type === 'MOBILE' ? 0.96 : 0.9;
        } else {
          const note = `Concurrent retailer creation conflict on ${decisionCreateKey.keyId}; queued for Admin review.`;
          return {
            retailer: null,
            retailerCreated: false,
            mappingId: '',
            hadExistingMapping: false,
            matchMethod: 'NONE',
            matchConfidence: 0,
            mappingStatus: 'UNMATCHED_EXCEPTION',
            mappingOutcome: 'IDENTITY_VERIFICATION_REQUIRED',
            mappingOutcomeLabel: MAPPING_OUTCOME_LABELS.IDENTITY_VERIFICATION_REQUIRED,
            validationNotes: [note],
            eventDescription: note,
            conflictRetailerIds: [],
          };
        }
      } else {
        throw err;
      }
    }
  }

  if (!matchedRetailer) {
    const note = 'Could not determine retailer identity reliably; queued for Admin review.';
    return {
      retailer: null,
      retailerCreated: false,
      mappingId: '',
      hadExistingMapping: false,
      matchMethod: 'NONE',
      matchConfidence: 0,
      mappingStatus: 'UNMATCHED_EXCEPTION',
      mappingOutcome: 'IDENTITY_VERIFICATION_REQUIRED',
      mappingOutcomeLabel: MAPPING_OUTCOME_LABELS.IDENTITY_VERIFICATION_REQUIRED,
      validationNotes: [note],
      eventDescription: note,
      conflictRetailerIds: [],
    };
  }

  // Step 4: Upsert unique many-to-many distributor_retailer_mapping (never overwrites other distributors!)
  const mappingId = buildMappingId(distributorId, matchedRetailer.retailer_id);
  const existingMapping = await store.getMapping(mappingId).catch(() => null);
  const hadExistingMapping = Boolean(existingMapping);
  const mappingStatus: MappingStatus = retailerCreated
    ? 'AUTO_REGISTERED_AND_MAPPED'
    : 'MAPPED';
  const mappingOutcome = evaluateMappingOutcome({
    matched: true,
    retailerCreated,
    hadExistingMapping,
  });

  const dateStr = (params.invoiceDate || new Date().toISOString().slice(0, 10)).slice(0, 40);
  const safeAmount =
    !params.isDuplicate &&
    !params.isTestDocument &&
    params.invoiceAmount !== null &&
    Number.isFinite(Number(params.invoiceAmount))
      ? Math.max(0, Number(params.invoiceAmount))
      : 0;

  const isDuplicateOrTest = params.isDuplicate || params.isTestDocument;
  const mappingRecord: Omit<DistributorRetailerMapping, 'created_at' | 'updated_at'> = existingMapping
    ? {
        mapping_id: mappingId,
        distributor_id: distributorId,
        distributor_name: (distributorName || existingMapping.distributor_name || distributorId).slice(0, 200),
        retailer_id: matchedRetailer.retailer_id,
        retailer_name: (matchedRetailer.shop_name || existingMapping.retailer_name || '').slice(0, 200),
        retailer_gstin: (matchedRetailer.gstin || existingMapping.retailer_gstin || '').slice(0, 15),
        source_invoice_id: existingMapping.source_invoice_id || invoiceId,
        mapping_source:
          matchConfidence >= (existingMapping.mapping_confidence || 0)
            ? matchMethod
            : existingMapping.mapping_source,
        mapping_confidence: Math.max(existingMapping.mapping_confidence || 0, matchConfidence),
        first_invoice_date:
          [existingMapping.first_invoice_date, dateStr].filter(Boolean).sort()[0] || dateStr,
        last_invoice_date:
          [existingMapping.last_invoice_date, dateStr].filter(Boolean).sort().pop() || dateStr,
        total_invoice_count: isDuplicateOrTest
          ? Number(existingMapping.total_invoice_count) || 0
          : (Number(existingMapping.total_invoice_count) || 0) + 1,
        total_invoice_value: Number(
          ((Number(existingMapping.total_invoice_value) || 0) + safeAmount).toFixed(2),
        ),
        relationship_status: matchedRetailer.is_provisional ? 'PROVISIONAL' : 'ACTIVE',
        mapping_status: mappingStatus,
      }
    : {
        mapping_id: mappingId,
        distributor_id: distributorId,
        distributor_name: (distributorName || distributorId).slice(0, 200),
        retailer_id: matchedRetailer.retailer_id,
        retailer_name: (matchedRetailer.shop_name || '').slice(0, 200),
        retailer_gstin: (matchedRetailer.gstin || '').slice(0, 15),
        source_invoice_id: invoiceId,
        mapping_source: matchMethod,
        mapping_confidence: matchConfidence,
        first_invoice_date: dateStr,
        last_invoice_date: dateStr,
        total_invoice_count: isDuplicateOrTest ? 0 : 1,
        total_invoice_value: Number(safeAmount.toFixed(2)),
        relationship_status: matchedRetailer.is_provisional ? 'PROVISIONAL' : 'ACTIVE',
        mapping_status: mappingStatus,
      };

  await store.upsertMapping({
    mapping: mappingRecord,
    isUpdate: hadExistingMapping,
  });

  const outcomeLabel = MAPPING_OUTCOME_LABELS[mappingOutcome];
  const eventDescription = `${outcomeLabel}: ${matchedRetailer.shop_name} (${matchedRetailer.retailer_id}) via ${matchMethod} (${Math.round(matchConfidence * 100)}%). Mapping: ${mappingId}.`;

  return {
    retailer: matchedRetailer,
    retailerCreated,
    mappingId,
    hadExistingMapping,
    matchMethod,
    matchConfidence,
    mappingStatus,
    mappingOutcome,
    mappingOutcomeLabel: outcomeLabel,
    validationNotes,
    eventDescription,
    conflictRetailerIds: [],
  };
}

/**
 * Creates a Firestore-REST-backed RetailerResolutionStore using the caller's verified Firebase ID token.
 */
export function createFirestoreRetailerStore(params: {
  fsCfg: FsConfig;
  idToken: string;
  actorRole: UserRole;
  distributorId: string;
}): RetailerResolutionStore {
  const { fsCfg, idToken, actorRole, distributorId } = params;

  return {
    async getIdentityKey(keyId) {
      return fsGetDoc<RetailerIdentityKey>(fsCfg, idToken, 'retailer_identity_keys', keyId);
    },
    async getRetailer(retailerId) {
      return fsGetDoc<Retailer>(fsCfg, idToken, 'retailers', retailerId);
    },
    async listKnownRetailers() {
      return fsRunQuery<Retailer>(
        fsCfg,
        idToken,
        'retailers',
        actorRole === 'admin' ? [] : [{ field: 'assigned_distributor_id', value: distributorId }],
        300,
      );
    },
    async getMapping(mappingId) {
      return fsGetDoc<DistributorRetailerMapping>(
        fsCfg,
        idToken,
        'distributor_retailer_mapping',
        mappingId,
      );
    },
    async allocateRetailerId(fallbackKeyId) {
      // Attempt monotonic human-readable RPT-000001 sequence with optimistic retry
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const seqDoc = await fsGetDoc<{ counter_id: string; next_value: number }>(
            fsCfg,
            idToken,
            'system_counters',
            'retailer_seq',
          );
          if (!seqDoc) {
            await fsCommitAtomicWrites(fsCfg, idToken, [
              {
                collection: 'system_counters',
                docId: 'retailer_seq',
                mode: 'create',
                data: { counter_id: 'retailer_seq', next_value: 2 },
                serverTimestampFields: ['updated_at'],
              },
            ]);
            return formatRetailerCode(1);
          }
          const currentVal = Math.max(1, Number(seqDoc.next_value) || 1);
          // Conditional write via deterministic allocation fallback if update races
          await fsCommitUpdateDoc(
            fsCfg,
            idToken,
            'system_counters',
            'retailer_seq',
            { next_value: currentVal + 1 },
            ['updated_at'],
          );
          return formatRetailerCode(currentVal);
        } catch {
          // Retry briefly, then use collision-resistant RPT-XXXXXXXX fallback
        }
      }
      return buildFallbackRptId(fallbackKeyId);
    },
    async atomicCreateRetailerAndKeys({ retailer, keys }) {
      await fsCommitAtomicWrites(fsCfg, idToken, [
        {
          collection: 'retailers',
          docId: retailer.retailer_id,
          mode: 'create',
          data: retailer as unknown as Record<string, unknown>,
          serverTimestampFields: ['created_at', 'updated_at'],
        },
        ...keys.map((k) => ({
          collection: 'retailer_identity_keys',
          docId: k.key_id,
          mode: 'create' as const,
          data: k as unknown as Record<string, unknown>,
          serverTimestampFields: ['created_at', 'updated_at'],
        })),
      ]);
    },
    async upsertMapping({ mapping, isUpdate }) {
      if (isUpdate) {
        await fsCommitUpdateDoc(
          fsCfg,
          idToken,
          'distributor_retailer_mapping',
          mapping.mapping_id,
          mapping as unknown as Record<string, unknown>,
          ['updated_at'],
        );
      } else {
        await fsCommitSetDoc(
          fsCfg,
          idToken,
          'distributor_retailer_mapping',
          mapping.mapping_id,
          mapping as unknown as Record<string, unknown>,
          ['created_at', 'updated_at'],
        );
      }
    },
  };
}

const BOOTSTRAP_ADMIN_EMAIL = 'houseofnari797@gmail.com';
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const ALLOWED_VISIT_STATUSES = new Set<FieldVisitStatus>([
  'VISITED',
  'COLLECTION_DONE',
  'PROMISE_TO_PAY',
  'SHOP_CLOSED',
  'FOLLOW_UP_NEEDED',
]);

async function resolveCallerProfile(fsCfg: FsConfig, req: AuthedRequest): Promise<UserProfile | null> {
  if (!req.authUser?.uid || !req.rawIdToken) return null;
  const existing = await fsGetDoc<UserProfile>(fsCfg, req.rawIdToken, 'users', req.authUser.uid).catch(() => null);
  if (existing) return existing;
  if (req.authUser.email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL && req.authUser.email_verified) {
    return {
      uid: req.authUser.uid,
      email: BOOTSTRAP_ADMIN_EMAIL,
      display_name: 'Bootstrap Admin',
      role: 'admin',
      status: 'active',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
  }
  return null;
}

async function writeRetailerAuditLog(
  fsCfg: FsConfig,
  idToken: string,
  params: {
    action: string;
    entityType: string;
    entityId: string;
    actorUid: string;
    actorEmail: string;
    actorRole: UserRole;
    details: string;
  },
): Promise<void> {
  const auditId = `aud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  await fsCommitSetDoc(
    fsCfg,
    idToken,
    'audit_logs',
    auditId,
    {
      audit_id: auditId,
      action: params.action.slice(0, 100),
      entity_type: params.entityType.slice(0, 64),
      entity_id: params.entityId.slice(0, 128),
      actor_uid: params.actorUid,
      actor_email: params.actorEmail.slice(0, 200),
      actor_role: params.actorRole,
      details: params.details.slice(0, 580),
    },
    ['created_at'],
  ).catch((err) => console.warn('[RetailPulse AuditLog] write skipped:', err instanceof Error ? err.message : err));
}

interface AuthedRequest extends Request {
  authUser?: {
    uid: string;
    email: string;
    email_verified: boolean;
    role?: UserRole;
    entity_id?: string;
    status?: string;
  };
  rawIdToken?: string;
}

export function registerRetailerRoutes(params: {
  app: Express;
  fsCfg: FsConfig;
  requireAuth: (req: AuthedRequest, res: Response, next: () => void) => unknown;
  rateLimit: (max: number, windowMs: number) => (req: Request, res: Response, next: () => void) => void;
}) {
  const { app, fsCfg, requireAuth, rateLimit } = params;

  // Shared helper: load mapped + self-healed retailers for a distributor with ledger balances & agent assignment
  async function loadDistributorRetailerSnapshot(idToken: string, distributorId: string) {
    const [
      distributorDoc,
      rawMappings,
      assignedRetailers,
      invoices,
      payments,
      adjustments,
      assignments,
      agents,
    ] = await Promise.all([
      fsGetDoc<Distributor>(fsCfg, idToken, 'distributors', distributorId).catch(() => null),
      fsRunQuery<DistributorRetailerMapping>(
        fsCfg,
        idToken,
        'distributor_retailer_mapping',
        [{ field: 'distributor_id', value: distributorId }],
        400,
      ),
      fsRunQuery<Retailer>(
        fsCfg,
        idToken,
        'retailers',
        [{ field: 'assigned_distributor_id', value: distributorId }],
        400,
      ).catch(() => [] as Retailer[]),
      fsRunQuery<Invoice>(
        fsCfg,
        idToken,
        'invoices',
        [{ field: 'distributor_id', value: distributorId }],
        500,
      ).catch(() => [] as Invoice[]),
      fsRunQuery<PaymentRecord>(
        fsCfg,
        idToken,
        'payments',
        [{ field: 'distributor_id', value: distributorId }],
        500,
      ).catch(() => [] as PaymentRecord[]),
      fsRunQuery<CreditAdjustment>(
        fsCfg,
        idToken,
        'credit_adjustments',
        [
          { field: 'distributor_id', value: distributorId },
          { field: 'status', value: 'APPROVED' },
        ],
        300,
      ).catch(() => [] as CreditAdjustment[]),
      fsRunQuery<FieldAgentRetailerAssignment>(
        fsCfg,
        idToken,
        'field_agent_retailer_assignments',
        [{ field: 'distributorId', value: distributorId }],
        500,
      ).catch(() => [] as FieldAgentRetailerAssignment[]),
      fsRunQuery<FieldAgent>(
        fsCfg,
        idToken,
        'field_agents',
        [{ field: 'distributor_id', value: distributorId }],
        200,
      ).catch(() => [] as FieldAgent[]),
    ]);

    const mappingByRetailerId = new Map<string, DistributorRetailerMapping>();
    for (const m of rawMappings) {
      if (m.relationship_status !== 'INACTIVE') {
        mappingByRetailerId.set(m.retailer_id, m);
      }
    }

    const retailerById = new Map<string, Retailer>();
    for (const r of assignedRetailers) {
      retailerById.set(r.retailer_id, r);
    }

    // Collect every retailer_id referenced by this distributor's real mappings, assigned retailers, or processed invoices
    const candidateIds = new Set<string>();
    for (const m of mappingByRetailerId.values()) candidateIds.add(m.retailer_id);
    for (const r of assignedRetailers) {
      if (r.status === 'active' && !r.merged_into_retailer_id) {
        candidateIds.add(r.retailer_id);
      }
    }
    for (const inv of invoices) {
      const rid = String(inv.retailer_id || '').trim();
      if (rid && SAFE_ID_REGEX.test(rid)) candidateIds.add(rid);
    }

    // Fetch any mapped/invoiced retailer doc not already loaded via assigned_distributor_id query
    const missingRetailerIds = Array.from(candidateIds).filter((rid) => !retailerById.has(rid));
    if (missingRetailerIds.length > 0) {
      const fetched = await Promise.all(
        missingRetailerIds.map((rid) =>
          fsGetDoc<Retailer>(fsCfg, idToken, 'retailers', rid).catch(() => null),
        ),
      );
      for (const r of fetched) {
        if (r) retailerById.set(r.retailer_id, r);
      }
    }

    // Self-healing backfill: persist real distributor_retailer_mapping rows for existing retailers/invoices
    let backfilledCount = 0;
    const distName = distributorDoc?.name || distributorId;
    const todayStr = new Date().toISOString().slice(0, 10);
    for (const rid of candidateIds) {
      if (mappingByRetailerId.has(rid)) continue;
      const r = retailerById.get(rid);
      if (r && (r.status !== 'active' || r.merged_into_retailer_id)) continue;

      const ledger = computeDistributorRetailerOutstanding({
        retailer: r || null,
        distributorId,
        retailerId: rid,
        invoices,
        payments,
        adjustments,
      });
      const sampleInv = invoices.find((i) => i.retailer_id === rid);
      const mapId = buildMappingId(distributorId, rid);
      const createdMapping: Omit<DistributorRetailerMapping, 'created_at' | 'updated_at'> = {
        mapping_id: mapId,
        distributor_id: distributorId,
        distributor_name: distName.slice(0, 200),
        retailer_id: rid,
        retailer_name: (r?.shop_name || sampleInv?.retailer_name || rid).slice(0, 200),
        retailer_gstin: (r?.gstin || sampleInv?.buyer_gstin || '').slice(0, 15),
        source_invoice_id: r?.source_invoice_id || sampleInv?.invoice_id || '',
        mapping_source: r?.gstin ? 'GSTIN' : r?.mobile ? 'MOBILE' : 'EXISTING_ACCOUNT',
        mapping_confidence: r?.gstin ? 1 : r?.mobile ? 0.95 : 0.85,
        first_invoice_date: ledger.firstInvoiceDate || todayStr,
        last_invoice_date: ledger.lastInvoiceDate || todayStr,
        total_invoice_count: ledger.invoiceCount,
        total_invoice_value: ledger.totalInvoiceValue,
        relationship_status: r?.is_provisional ? 'PROVISIONAL' : 'ACTIVE',
        mapping_status: 'MAPPED',
      };
      mappingByRetailerId.set(rid, {
        ...createdMapping,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      // Fire-and-forget real backfill (never creates dummy data; strictly derived from real Firestore docs)
      await fsCommitSetDoc(
        fsCfg,
        idToken,
        'distributor_retailer_mapping',
        mapId,
        createdMapping as unknown as Record<string, unknown>,
        ['created_at', 'updated_at'],
      )
        .then(() => {
          backfilledCount++;
        })
        .catch(() => {});
    }

    const agentMap = new Map(agents.map((a) => [a.agent_id, a]));
    const activeAssignmentByRetailer = new Map<string, FieldAgentRetailerAssignment>();
    for (const a of assignments) {
      if (a.status === 'ACTIVE') {
        activeAssignmentByRetailer.set(a.retailerId, a);
      }
    }

    const items = Array.from(mappingByRetailerId.values())
      .map((m) => {
        const r = retailerById.get(m.retailer_id) || null;
        if (r && r.merged_into_retailer_id) return null;
        const ledger = computeDistributorRetailerOutstanding({
          retailer: r,
          distributorId,
          retailerId: m.retailer_id,
          invoices,
          payments,
          adjustments,
        });
        const activeAssign = activeAssignmentByRetailer.get(m.retailer_id) || null;
        const assignedAgent = activeAssign ? agentMap.get(activeAssign.fieldAgentId) || null : null;

        return {
          mapping: {
            ...m,
            first_invoice_date: ledger.firstInvoiceDate || m.first_invoice_date || '',
            last_invoice_date: ledger.lastInvoiceDate || m.last_invoice_date || '',
            total_invoice_count: Math.max(ledger.invoiceCount, Number(m.total_invoice_count) || 0),
            total_invoice_value: Math.max(ledger.totalInvoiceValue, Number(m.total_invoice_value) || 0),
          },
          retailer: r
            ? {
                retailer_id: r.retailer_id,
                shop_name: r.shop_name,
                gstin: r.gstin || '',
                mobile: r.mobile || '',
                address: r.address || '',
                city: r.city ?? null,
                district: r.district ?? null,
                state: r.state ?? null,
                pincode: r.pincode || '',
                registration_status: r.registration_status || (r.is_provisional ? 'PROVISIONAL' : 'VERIFIED'),
                is_provisional: Boolean(r.is_provisional),
                status: r.status,
              }
            : null,
          outstanding_balance: ledger.outstandingBalance,
          verified_payments: ledger.verifiedPayments,
          approved_adjustments: ledger.approvedAdjustments,
          assigned_agent: activeAssign
            ? {
                assignmentId: activeAssign.assignmentId,
                fieldAgentId: activeAssign.fieldAgentId,
                name: assignedAgent?.name || activeAssign.fieldAgentId,
                status: assignedAgent?.status || 'disabled',
                lastVisitAt: activeAssign.lastVisitAt ?? null,
                lastVisitStatus: activeAssign.lastVisitStatus ?? null,
                lastVisitRemarks: activeAssign.lastVisitRemarks ?? null,
              }
            : null,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) =>
        String(a.retailer?.shop_name || a.mapping.retailer_name || '').localeCompare(
          String(b.retailer?.shop_name || b.mapping.retailer_name || ''),
        ),
      );

    return {
      distributor: distributorDoc,
      items,
      agents,
      assignments,
      backfilledCount,
    };
  }

  // Distributor-only: list own mapped retailers with self-healing backfill, ledger balances & assigned field agent
  app.get(
    '/api/distributor/mapped-retailers',
    rateLimit(90, 60_000),
    requireAuth as never,
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.status !== 'active' || (profile.role !== 'distributor' && profile.role !== 'admin')) {
          return res.status(403).json({ error: 'Only active distributors or admins can access mapped retailers.' });
        }
        const distributorId =
          profile.role === 'admin'
            ? String(req.query.distributor_id || profile.entity_id || '').trim()
            : String(profile.entity_id || '').trim();
        if (!distributorId || !SAFE_ID_REGEX.test(distributorId)) {
          return res.status(400).json({ error: 'Distributor ID is missing from authenticated profile.' });
        }

        const snapshot = await loadDistributorRetailerSnapshot(req.rawIdToken!, distributorId);
        const assignedCount = snapshot.items.filter((i) => Boolean(i.assigned_agent)).length;
        const provisionalCount = snapshot.items.filter(
          (i) => i.retailer?.is_provisional || i.mapping.relationship_status === 'PROVISIONAL',
        ).length;

        return res.json({
          distributor_id: distributorId,
          count: snapshot.items.length,
          assigned_count: assignedCount,
          unassigned_count: snapshot.items.length - assignedCount,
          provisional_count: provisionalCount,
          backfilled_count: snapshot.backfilledCount,
          items: snapshot.items,
        });
      } catch (err) {
        return res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to load mapped retailers.',
        });
      }
    },
  );

  // Distributor-only: load full field agent assignments, unassigned retailers & agent performance summary
  app.get(
    '/api/distributor/field-agent-assignments',
    rateLimit(90, 60_000),
    requireAuth as never,
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.status !== 'active' || (profile.role !== 'distributor' && profile.role !== 'admin')) {
          return res.status(403).json({ error: 'Only active distributors or admins can view assignments.' });
        }
        const distributorId =
          profile.role === 'admin'
            ? String(req.query.distributor_id || profile.entity_id || '').trim()
            : String(profile.entity_id || '').trim();
        if (!distributorId || !SAFE_ID_REGEX.test(distributorId)) {
          return res.status(400).json({ error: 'Distributor ID is missing from authenticated profile.' });
        }

        const [snapshot, collections] = await Promise.all([
          loadDistributorRetailerSnapshot(req.rawIdToken!, distributorId),
          fsRunQuery<FieldCollection>(
            fsCfg,
            req.rawIdToken!,
            'field_collections',
            [{ field: 'distributor_id', value: distributorId }],
            500,
          ).catch(() => [] as FieldCollection[]),
        ]);

        const performance = buildAgentPerformanceSummary({
          agents: snapshot.agents,
          assignments: snapshot.assignments,
          collections,
        });

        return res.json({
          distributor_id: distributorId,
          agents: snapshot.agents,
          assignments: snapshot.assignments,
          performance,
          retailers: snapshot.items,
        });
      } catch (err) {
        return res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to load field agent assignments.',
        });
      }
    },
  );

  // Distributor-only: assign or reassign one or multiple mapped retailers to a field agent (same distributor only)
  app.post(
    '/api/distributor/field-agent-assignments/assign',
    rateLimit(60, 60_000),
    requireAuth as never,
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.status !== 'active' || (profile.role !== 'distributor' && profile.role !== 'admin')) {
          return res.status(403).json({ error: 'Only active distributors or admins can assign retailers.' });
        }
        const distributorId =
          profile.role === 'admin'
            ? String(req.body?.distributor_id || profile.entity_id || '').trim()
            : String(profile.entity_id || '').trim();
        const fieldAgentId = String(req.body?.field_agent_id || '').trim();
        const retailerIds: string[] = Array.isArray(req.body?.retailer_ids)
          ? req.body.retailer_ids.map((x: unknown) => String(x || '').trim()).filter(Boolean)
          : [];

        if (!distributorId || !SAFE_ID_REGEX.test(distributorId)) {
          return res.status(400).json({ error: 'Valid distributor ID is required.' });
        }
        if (!fieldAgentId || !SAFE_ID_REGEX.test(fieldAgentId)) {
          return res.status(400).json({ error: 'Please select a valid field agent.' });
        }

        const [agent, snapshot] = await Promise.all([
          fsGetDoc<FieldAgent>(fsCfg, req.rawIdToken!, 'field_agents', fieldAgentId),
          loadDistributorRetailerSnapshot(req.rawIdToken!, distributorId),
        ]);

        const mappedIds = new Set(snapshot.items.map((i) => i.mapping.retailer_id));
        const check = validateAssignmentEligibility({
          distributorId,
          agent,
          mappedRetailerIds: mappedIds,
          requestedRetailerIds: retailerIds,
        });
        if (!check.ok) {
          return res.status(403).json({ error: check.error });
        }

        const existingByAssignmentId = new Map(
          snapshot.assignments.map((a) => [a.assignmentId, a]),
        );

        const planned = planBulkRetailerAssignment({
          distributorId,
          actorUid: req.authUser!.uid,
          fieldAgentId,
          retailerIds: check.validRetailerIds,
          existingByAssignmentId,
        });

        let assignedCount = 0;
        let reassignedCount = 0;
        let skippedCount = 0;

        for (const w of planned) {
          if (w.skippedAlreadyAssigned) {
            skippedCount++;
            continue;
          }
          if (w.historySnapshot) {
            await fsCommitSetDoc(
              fsCfg,
              req.rawIdToken!,
              'field_agent_retailer_assignments',
              w.historySnapshot.assignmentId,
              w.historySnapshot as unknown as Record<string, unknown>,
              ['assignedAt', 'updatedAt'],
            );
            reassignedCount++;
          } else {
            assignedCount++;
          }

          if (w.isUpdate) {
            await fsCommitUpdateDoc(
              fsCfg,
              req.rawIdToken!,
              'field_agent_retailer_assignments',
              w.activeDocId,
              w.data as unknown as Record<string, unknown>,
              ['assignedAt', 'updatedAt'],
            );
          } else {
            await fsCommitSetDoc(
              fsCfg,
              req.rawIdToken!,
              'field_agent_retailer_assignments',
              w.activeDocId,
              w.data as unknown as Record<string, unknown>,
              ['assignedAt', 'updatedAt'],
            );
          }
        }

        await writeRetailerAuditLog(fsCfg, req.rawIdToken!, {
          action: 'FIELD_AGENT_RETAILERS_ASSIGNED',
          entityType: 'field_agent_retailer_assignments',
          entityId: fieldAgentId,
          actorUid: req.authUser!.uid,
          actorEmail: req.authUser!.email,
          actorRole: profile.role,
          details: `Assigned ${assignedCount} new and reassigned ${reassignedCount} retailers to ${agent?.name || fieldAgentId} (skipped ${skippedCount} already assigned) under ${distributorId}.`,
        });

        return res.json({
          ok: true,
          distributor_id: distributorId,
          field_agent_id: fieldAgentId,
          assigned_count: assignedCount,
          reassigned_count: reassignedCount,
          skipped_count: skippedCount,
        });
      } catch (err) {
        return res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to assign retailers to field agent.',
        });
      }
    },
  );

  // Distributor-only: remove active assignment while preserving assignment history
  app.post(
    '/api/distributor/field-agent-assignments/unassign',
    rateLimit(60, 60_000),
    requireAuth as never,
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.status !== 'active' || (profile.role !== 'distributor' && profile.role !== 'admin')) {
          return res.status(403).json({ error: 'Only active distributors or admins can remove assignments.' });
        }
        const distributorId =
          profile.role === 'admin'
            ? String(req.body?.distributor_id || profile.entity_id || '').trim()
            : String(profile.entity_id || '').trim();
        const retailerId = String(req.body?.retailer_id || '').trim();
        if (!distributorId || !SAFE_ID_REGEX.test(distributorId) || !retailerId || !SAFE_ID_REGEX.test(retailerId)) {
          return res.status(400).json({ error: 'Valid distributor ID and retailer ID are required.' });
        }

        const activeDocId = buildActiveAssignmentId(distributorId, retailerId);
        const existing = await fsGetDoc<FieldAgentRetailerAssignment>(
          fsCfg,
          req.rawIdToken!,
          'field_agent_retailer_assignments',
          activeDocId,
        );
        if (!existing) {
          return res.status(404).json({ error: 'Active assignment not found.' });
        }
        if (profile.role === 'distributor' && existing.distributorId !== distributorId) {
          return res.status(403).json({ error: 'Cannot modify another distributor assignment.' });
        }

        await fsCommitUpdateDoc(
          fsCfg,
          req.rawIdToken!,
          'field_agent_retailer_assignments',
          activeDocId,
          {
            status: 'INACTIVE',
            unassignedAt: new Date().toISOString(),
          },
          ['updatedAt'],
        );

        await writeRetailerAuditLog(fsCfg, req.rawIdToken!, {
          action: 'FIELD_AGENT_RETAILER_UNASSIGNED',
          entityType: 'field_agent_retailer_assignments',
          entityId: activeDocId,
          actorUid: req.authUser!.uid,
          actorEmail: req.authUser!.email,
          actorRole: profile.role,
          details: `Removed active assignment of retailer ${retailerId} from agent ${existing.fieldAgentId} (history preserved).`,
        });

        return res.json({ ok: true, assignmentId: activeDocId, status: 'INACTIVE' });
      } catch (err) {
        return res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to remove assignment.',
        });
      }
    },
  );

  // Field-Agent-only: list ONLY retailers actively assigned to this specific authenticated field agent
  app.get(
    '/api/field-agent/my-retailers',
    rateLimit(90, 60_000),
    requireAuth as never,
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.role !== 'field_agent' || profile.status !== 'active' || !profile.entity_id) {
          return res.status(403).json({ error: 'Only active Field Agents can view assigned retailers.' });
        }
        const agent = await fsGetDoc<FieldAgent>(fsCfg, req.rawIdToken!, 'field_agents', profile.entity_id);
        if (!agent || agent.status !== 'active') {
          return res.status(403).json({ error: 'Field agent account is inactive or suspended.' });
        }

        let invoiceQueryError: string | null = null;
        const [
          assignments,
          invoiceAssignments,
          distributorDoc,
          collections,
          distInvoices,
          distPayments,
          distAllocations,
          distAdjustments,
        ] = await Promise.all([
          fsRunQuery<FieldAgentRetailerAssignment>(
            fsCfg,
            req.rawIdToken!,
            'field_agent_retailer_assignments',
            [
              { field: 'fieldAgentId', value: agent.agent_id },
              { field: 'status', value: 'ACTIVE' },
            ],
            300,
          ).catch(() => [] as FieldAgentRetailerAssignment[]),
          fsRunQuery<InvoiceCollectionAssignment>(
            fsCfg,
            req.rawIdToken!,
            'invoice_collection_assignments',
            [{ field: 'fieldAgentId', value: agent.agent_id }],
            500,
          ).catch(() => [] as InvoiceCollectionAssignment[]),
          fsGetDoc<Distributor>(fsCfg, req.rawIdToken!, 'distributors', agent.distributor_id).catch(() => null),
          fsRunQuery<FieldCollection>(
            fsCfg,
            req.rawIdToken!,
            'field_collections',
            [{ field: 'agent_id', value: agent.agent_id }],
            300,
          ).catch(() => [] as FieldCollection[]),
          fsRunQuery<Invoice>(
            fsCfg,
            req.rawIdToken!,
            'invoices',
            [{ field: 'distributor_id', value: agent.distributor_id }],
            1000,
          ).catch((invErr) => {
            invoiceQueryError =
              invErr instanceof Error ? invErr.message.slice(0, 260) : 'Failed to query distributor invoices.';
            console.error(
              `[RetailPulse FieldAgent] invoices query failed for distributor ${agent.distributor_id}:`,
              invoiceQueryError,
            );
            return [] as Invoice[];
          }),
          fsRunQuery<PaymentRecord>(
            fsCfg,
            req.rawIdToken!,
            'payments',
            [{ field: 'distributor_id', value: agent.distributor_id }],
            1000,
          ).catch(() => [] as PaymentRecord[]),
          fsRunQuery<PaymentAllocation>(
            fsCfg,
            req.rawIdToken!,
            'payment_allocations',
            [{ field: 'distributor_id', value: agent.distributor_id }],
            1000,
          ).catch(() => [] as PaymentAllocation[]),
          fsRunQuery<CreditAdjustment>(
            fsCfg,
            req.rawIdToken!,
            'credit_adjustments',
            [
              { field: 'distributor_id', value: agent.distributor_id },
              { field: 'status', value: 'APPROVED' },
            ],
            500,
          ).catch(() => [] as CreditAdjustment[]),
        ]);

        // Double-enforce same-distributor isolation and union direct retailer assignments + invoice-level assignments
        const ownAssignments = assignments.filter((a) => a.distributorId === agent.distributor_id);
        const ownInvAssignments = invoiceAssignments.filter(
          (a) => a.distributorId === agent.distributor_id && a.status !== 'REASSIGNED' && a.status !== 'CLOSED',
        );
        const assignByRetailer = new Map<string, FieldAgentRetailerAssignment>(
          ownAssignments.map((a) => [a.retailerId, a]),
        );
        const allRetailerIds = Array.from(
          new Set<string>([
            ...ownAssignments.map((a) => a.retailerId),
            ...ownInvAssignments.map((a) => a.retailerId),
          ]),
        );
        const asOfDate = new Date().toISOString().slice(0, 10);

        const items = await Promise.all(
          allRetailerIds.map(async (retailerId) => {
            const a = assignByRetailer.get(retailerId) || null;
            const [retailer, mapping, mergedAliases] = await Promise.all([
              fsGetDoc<Retailer>(fsCfg, req.rawIdToken!, 'retailers', retailerId).catch(() => null),
              fsGetDoc<DistributorRetailerMapping>(
                fsCfg,
                req.rawIdToken!,
                'distributor_retailer_mapping',
                buildMappingId(agent.distributor_id, retailerId),
              ).catch(() => null),
              fsRunQuery<Retailer>(
                fsCfg,
                req.rawIdToken!,
                'retailers',
                [{ field: 'merged_into_retailer_id', value: retailerId }],
                50,
              ).catch(() => [] as Retailer[]),
            ]);

            const aliasRetailerIds = mergedAliases.map((r) => r.retailer_id).filter(Boolean);
            const matchIdSet = new Set([retailerId, ...aliasRetailerIds]);
            const retailerCols = collections
              .filter((c) => matchIdSet.has(c.retailer_id))
              .sort((x, y) => String(y.collection_date || '').localeCompare(String(x.collection_date || '')));

            const stmt = buildRetailerCompleteStatement({
              distributorId: agent.distributor_id,
              retailerId,
              aliasRetailerIds,
              retailer,
              mapping,
              assignedAgent: { agent_id: agent.agent_id, name: agent.name },
              invoices: distInvoices,
              payments: distPayments,
              allocations: distAllocations,
              adjustments: distAdjustments,
              fieldCollections: retailerCols,
              asOfDate,
            });

            const invoiceDiagnostics = diagnoseRetailerInvoicesForAgent({
              distributorId: agent.distributor_id,
              retailerId,
              aliasRetailerIds,
              allDistributorInvoices: distInvoices,
              openInvoicesCount: stmt.summary.open_invoices.length,
              paidInvoicesCount: stmt.invoices.filter((i) => i.ar_status === 'PAID').length,
              queryError: invoiceQueryError,
            });

            const fallbackInvAsg = ownInvAssignments.find((ia) => ia.retailerId === retailerId);

            return {
              assignmentId: a?.assignmentId || fallbackInvAsg?.assignmentId || `inv_asg_${retailerId}`,
              distributorId: agent.distributor_id,
              distributorName: distributorDoc?.name || agent.distributor_name || agent.distributor_id,
              retailer_id: retailerId,
              retailer_code: retailer?.retailer_id ?? retailerId,
              shop_name: retailer?.shop_name || mapping?.retailer_name || retailerId,
              gstin: retailer?.gstin || mapping?.retailer_gstin || '',
              mobile: retailer?.mobile || '',
              address: retailer?.address || '',
              city: retailer?.city ?? null,
              district: retailer?.district ?? null,
              state: retailer?.state ?? null,
              pincode: retailer?.pincode || '',
              outstanding_balance: stmt.summary.total_outstanding,
              total_billed: stmt.summary.total_billed,
              total_paid: stmt.summary.total_paid,
              overdue_amount: stmt.summary.overdue_amount,
              payment_status: stmt.summary.payment_status,
              pending_collections_amount: stmt.summary.pending_collections_amount,
              open_invoices: stmt.summary.open_invoices,
              all_invoices: stmt.invoices,
              invoice_diagnostics: invoiceDiagnostics,
              lastVisitAt: a?.lastVisitAt ?? null,
              lastVisitStatus: a?.lastVisitStatus ?? null,
              lastVisitRemarks: a?.lastVisitRemarks ?? null,
              assignedAt: a?.assignedAt || fallbackInvAsg?.assignedAt || '',
              collection_history: retailerCols.slice(0, 15),
            };
          }),
        );

        items.sort((a, b) => a.shop_name.localeCompare(b.shop_name));

        return res.json({
          agent_id: agent.agent_id,
          distributor_id: agent.distributor_id,
          distributor_name: distributorDoc?.name || agent.distributor_name || agent.distributor_id,
          count: items.length,
          invoice_query_error: invoiceQueryError,
          items,
        });
      } catch (err) {
        return res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to load assigned retailers.',
        });
      }
    },
  );

  // Field-Agent-only: record visit remarks and visit status on an actively assigned retailer
  app.post(
    '/api/field-agent/my-retailers/:retailerId/visit',
    rateLimit(60, 60_000),
    requireAuth as never,
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.role !== 'field_agent' || profile.status !== 'active' || !profile.entity_id) {
          return res.status(403).json({ error: 'Only active Field Agents can update visit status.' });
        }
        const retailerId = String(req.params.retailerId || '').trim();
        if (!SAFE_ID_REGEX.test(retailerId)) {
          return res.status(400).json({ error: 'Invalid retailer ID.' });
        }
        const visitStatus = String(req.body?.visit_status || 'VISITED').trim().toUpperCase() as FieldVisitStatus;
        if (!ALLOWED_VISIT_STATUSES.has(visitStatus)) {
          return res.status(400).json({ error: 'Invalid visit status.' });
        }
        const remarks = String(req.body?.remarks || '').trim().slice(0, 400);

        const agent = await fsGetDoc<FieldAgent>(fsCfg, req.rawIdToken!, 'field_agents', profile.entity_id);
        const activeDocId = agent ? buildActiveAssignmentId(agent.distributor_id, retailerId) : '';
        const assignment = activeDocId
          ? await fsGetDoc<FieldAgentRetailerAssignment>(
              fsCfg,
              req.rawIdToken!,
              'field_agent_retailer_assignments',
              activeDocId,
            )
          : null;

        const perm = canFieldAgentCollectForRetailer({ agent, assignment, retailerId });
        if (!perm.ok) {
          return res.status(403).json({ error: perm.error });
        }

        const visitAt = new Date().toISOString();
        await fsCommitUpdateDoc(
          fsCfg,
          req.rawIdToken!,
          'field_agent_retailer_assignments',
          activeDocId,
          {
            lastVisitAt: visitAt,
            lastVisitStatus: visitStatus,
            lastVisitRemarks: remarks || null,
          },
          ['updatedAt'],
        );

        return res.json({
          ok: true,
          retailer_id: retailerId,
          lastVisitAt: visitAt,
          lastVisitStatus: visitStatus,
          lastVisitRemarks: remarks || null,
        });
      } catch (err) {
        return res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to update visit log.',
        });
      }
    },
  );

  // Admin-only: full retailer details including ALL associated distributors and their invoice histories
  app.get(
    '/api/admin/retailers/:retailerId/details',
    rateLimit(60, 60_000),
    requireAuth as never,
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.role !== 'admin' || profile.status !== 'active') {
          return res.status(403).json({ error: 'Admin access required.' });
        }
        const retailerId = String(req.params.retailerId || '').trim();
        if (!retailerId) return res.status(400).json({ error: 'retailerId is required.' });

        const [retailer, mappings, invoices, distributors] = await Promise.all([
          fsGetDoc<Retailer>(fsCfg, req.rawIdToken!, 'retailers', retailerId),
          fsRunQuery<DistributorRetailerMapping>(
            fsCfg,
            req.rawIdToken!,
            'distributor_retailer_mapping',
            [{ field: 'retailer_id', value: retailerId }],
            200,
          ),
          fsRunQuery<Invoice>(
            fsCfg,
            req.rawIdToken!,
            'invoices',
            [{ field: 'retailer_id', value: retailerId }],
            300,
          ),
          fsRunQuery<Distributor>(fsCfg, req.rawIdToken!, 'distributors', [], 200),
        ]);

        if (!retailer) {
          return res.status(404).json({ error: `Retailer ${retailerId} not found.` });
        }

        const distMap = new Map(distributors.map((d) => [d.distributor_id, d]));
        const enrichedMappings = mappings.map((m) => ({
          ...m,
          distributor_name: m.distributor_name || distMap.get(m.distributor_id)?.name || m.distributor_id,
        }));

        const sortedInvoices = [...invoices].sort((a, b) =>
          String(b.invoice_date || '').localeCompare(String(a.invoice_date || '')),
        );

        return res.json({
          retailer,
          mappings: enrichedMappings,
          invoices: sortedInvoices,
        });
      } catch (err) {
        return res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to load retailer details.',
        });
      }
    },
  );

  // Admin-only: audited duplicate retailer merge (preserves ALL distributor mappings & invoice ownership!)
  app.post(
    '/api/admin/retailers/merge',
    rateLimit(20, 60_000),
    requireAuth as never,
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.role !== 'admin' || profile.status !== 'active') {
          return res.status(403).json({ error: 'Admin access required to merge retailers.' });
        }
        const sourceRetailerId = String(req.body?.source_retailer_id || '').trim();
        const targetRetailerId = String(req.body?.target_retailer_id || '').trim();
        const reason = String(req.body?.reason || '').trim().slice(0, 400);

        if (!sourceRetailerId || !targetRetailerId) {
          return res.status(400).json({ error: 'source_retailer_id and target_retailer_id are required.' });
        }
        if (sourceRetailerId === targetRetailerId) {
          return res.status(400).json({ error: 'Cannot merge a retailer into itself.' });
        }
        if (reason.length < 3) {
          return res.status(400).json({ error: 'Provide an audit reason (at least 3 characters).' });
        }

        const [sourceRetailer, targetRetailer, allMappings, sourceInvoices] = await Promise.all([
          fsGetDoc<Retailer>(fsCfg, req.rawIdToken!, 'retailers', sourceRetailerId),
          fsGetDoc<Retailer>(fsCfg, req.rawIdToken!, 'retailers', targetRetailerId),
          fsRunQuery<DistributorRetailerMapping>(fsCfg, req.rawIdToken!, 'distributor_retailer_mapping', [], 500),
          fsRunQuery<Invoice>(fsCfg, req.rawIdToken!, 'invoices', [{ field: 'retailer_id', value: sourceRetailerId }], 300),
        ]);

        if (!sourceRetailer) return res.status(404).json({ error: `Source retailer ${sourceRetailerId} not found.` });
        if (!targetRetailer) return res.status(404).json({ error: `Target retailer ${targetRetailerId} not found.` });

        const plan = buildAuditedMergePlan({
          sourceRetailer,
          targetRetailer,
          allMappings,
          allInvoices: sourceInvoices,
        });

        for (const m of plan.mappingsToUpsert) {
          if (m.isUpdate) {
            await fsCommitUpdateDoc(
              fsCfg,
              req.rawIdToken!,
              'distributor_retailer_mapping',
              m.mappingId,
              m.data as unknown as Record<string, unknown>,
              ['updated_at'],
            );
          } else {
            await fsCommitSetDoc(
              fsCfg,
              req.rawIdToken!,
              'distributor_retailer_mapping',
              m.mappingId,
              m.data as unknown as Record<string, unknown>,
              ['created_at', 'updated_at'],
            );
          }
        }

        for (const oldMapId of plan.mappingIdsToDeactivate) {
          await fsCommitUpdateDoc(
            fsCfg,
            req.rawIdToken!,
            'distributor_retailer_mapping',
            oldMapId,
            { relationship_status: 'INACTIVE' },
            ['updated_at'],
          );
        }

        for (const invId of plan.invoiceIdsToRepoint) {
          await fsCommitUpdateDoc(
            fsCfg,
            req.rawIdToken!,
            'invoices',
            invId,
            {
              retailer_id: targetRetailerId,
              retailer_name: targetRetailer.shop_name,
              mapping_status: 'MAPPED',
            },
            ['updated_at'],
          );
        }

        await fsCommitUpdateDoc(
          fsCfg,
          req.rawIdToken!,
          'retailers',
          sourceRetailerId,
          {
            status: 'disabled',
            merged_into_retailer_id: targetRetailerId,
            identity_notes: `Merged into ${targetRetailerId} by ${req.authUser!.email}. Reason: ${reason}`.slice(0, 400),
          },
          ['updated_at'],
        );

        const sourceKeys = await fsRunQuery<RetailerIdentityKey>(
          fsCfg,
          req.rawIdToken!,
          'retailer_identity_keys',
          [{ field: 'retailer_id', value: sourceRetailerId }],
          50,
        ).catch(() => [] as RetailerIdentityKey[]);
        for (const k of sourceKeys) {
          await fsCommitUpdateDoc(
            fsCfg,
            req.rawIdToken!,
            'retailer_identity_keys',
            k.key_id,
            {
              retailer_id: targetRetailerId,
              shop_name: targetRetailer.shop_name,
              gstin: targetRetailer.gstin || k.gstin || '',
              is_provisional: Boolean(targetRetailer.is_provisional),
            },
            ['updated_at'],
          ).catch(() => {});
        }

        const auditId = `aud_merge_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        await fsCommitSetDoc(
          fsCfg,
          req.rawIdToken!,
          'audit_logs',
          auditId,
          {
            audit_id: auditId,
            action: 'MERGE_DUPLICATE_RETAILER',
            entity_type: 'retailer',
            entity_id: targetRetailerId,
            actor_uid: req.authUser!.uid,
            actor_email: req.authUser!.email,
            actor_role: profile.role,
            details: `Merged ${sourceRetailerId} ("${sourceRetailer.shop_name}") into ${targetRetailerId} ("${targetRetailer.shop_name}"). Mappings upserted: ${plan.mappingsToUpsert.length}, invoices repointed: ${plan.invoiceIdsToRepoint.length}. Reason: ${reason}`.slice(0, 480),
          },
          ['created_at'],
        );

        return res.json({
          ok: true,
          source_retailer_id: sourceRetailerId,
          target_retailer_id: targetRetailerId,
          mappings_upserted: plan.mappingsToUpsert.length,
          mappings_deactivated: plan.mappingIdsToDeactivate.length,
          invoices_repointed: plan.invoiceIdsToRepoint.length,
          audit_log_id: auditId,
        });
      } catch (err) {
        return res.status(500).json({
          error: err instanceof Error ? err.message : 'Audited retailer merge failed.',
        });
      }
    },
  );
}

