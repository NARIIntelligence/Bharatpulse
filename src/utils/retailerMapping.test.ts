import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveCreateAndMapRetailer,
  type RetailerResolutionStore,
} from '../../server/retailerRoutes';
import {
  buildAuditedMergePlan,
  formatRetailerCode,
  parseIndianAddressComponents,
  resolveRetailerIdentityStrict,
} from './retailerMapping';
import type {
  DistributorRetailerMapping,
  Invoice,
  Retailer,
  RetailerIdentityKey,
} from '../types/domain';

/**
 * In-memory atomic store simulating Firestore REST :commit with
 * currentDocument: { exists: false } preconditions.
 */
function createInMemoryAtomicStore(options?: { yieldBeforeCommit?: boolean }) {
  const retailers = new Map<string, Retailer>();
  const identityKeys = new Map<string, RetailerIdentityKey>();
  const mappings = new Map<string, DistributorRetailerMapping>();
  let nextSeq = 1;

  const store: RetailerResolutionStore = {
    async getIdentityKey(keyId) {
      return identityKeys.get(keyId) ?? null;
    },
    async getRetailer(retailerId) {
      return retailers.get(retailerId) ?? null;
    },
    async listKnownRetailers() {
      return Array.from(retailers.values());
    },
    async getMapping(mappingId) {
      return mappings.get(mappingId) ?? null;
    },
    async allocateRetailerId() {
      const code = formatRetailerCode(nextSeq++);
      return code;
    },
    async atomicCreateRetailerAndKeys({ retailer, keys }) {
      if (options?.yieldBeforeCommit) {
        // Yield so simultaneous Promise.all callers genuinely interleave before commit
        await new Promise((r) => setTimeout(r, 10));
      }
      // Check ALL preconditions atomically (before mutating any map)
      if (retailers.has(retailer.retailer_id)) {
        const err = new Error(`Document retailers/${retailer.retailer_id} already exists (ALREADY_EXISTS)`);
        (err as { code?: string }).code = 'ALREADY_EXISTS';
        throw err;
      }
      for (const k of keys) {
        if (identityKeys.has(k.key_id)) {
          const err = new Error(`Document retailer_identity_keys/${k.key_id} already exists (FAILED_PRECONDITION)`);
          (err as { code?: string }).code = 'ALREADY_EXISTS';
          throw err;
        }
      }
      const now = new Date().toISOString();
      retailers.set(retailer.retailer_id, {
        ...retailer,
        created_at: now,
        updated_at: now,
      });
      for (const k of keys) {
        identityKeys.set(k.key_id, {
          ...k,
          created_at: now,
          updated_at: now,
        });
      }
    },
    async upsertMapping({ mapping, isUpdate }) {
      const now = new Date().toISOString();
      const prev = mappings.get(mapping.mapping_id);
      mappings.set(mapping.mapping_id, {
        ...mapping,
        created_at: isUpdate && prev ? prev.created_at : now,
        updated_at: now,
      });
    },
  };

  return { store, retailers, identityKeys, mappings };
}

test('Scenario 1-4: Auto-create RPT-000001 once, reuse across repeat uploads & multi-distributor mappings (A, B, C)', async () => {
  const { store, retailers, mappings } = createInMemoryAtomicStore();
  const baseInvoice = {
    retailer_name: 'Sharma General Store',
    retailer_gstin: '09ABCDE1234F1Z5',
    retailer_mobile: '9876543210',
    retailer_address: '14 Sadar Bazar, Jhansi, Uttar Pradesh 284001',
    retailer_city: 'Jhansi',
    retailer_district: 'Jhansi',
    retailer_state: 'Uttar Pradesh',
    retailer_pincode: '284001',
  };

  // 1. Distributor A uploads bill for new retailer
  const r1 = await resolveCreateAndMapRetailer({
    store,
    extracted: baseInvoice,
    distributorId: 'dist_a',
    distributorName: 'Alpha Distributors',
    invoiceId: 'inv_a_1',
    invoiceDate: '2026-01-10',
    invoiceAmount: 12500,
    isDuplicate: false,
    isTestDocument: false,
  });

  assert.equal(r1.retailerCreated, true);
  assert.equal(r1.retailer?.retailer_id, 'RPT-000001');
  assert.equal(r1.retailer?.registration_status, 'PROVISIONAL');
  assert.equal(r1.retailer?.registration_source, 'AUTO_INVOICE_REGISTRATION');
  assert.equal(r1.retailer?.source_invoice_id, 'inv_a_1');
  assert.equal(r1.retailer?.city, 'Jhansi');
  assert.equal(r1.retailer?.district, 'Jhansi');
  assert.equal(r1.retailer?.state, 'Uttar Pradesh');
  assert.equal(r1.mappingOutcome, 'NEW_RETAILER_CREATED_AND_MAPPED');
  assert.equal(r1.mappingId, 'dist_a__RPT-000001');
  assert.equal(retailers.size, 1);
  assert.equal(mappings.size, 1);

  // 2. Distributor A uploads a second bill for the same retailer
  const r2 = await resolveCreateAndMapRetailer({
    store,
    extracted: baseInvoice,
    distributorId: 'dist_a',
    distributorName: 'Alpha Distributors',
    invoiceId: 'inv_a_2',
    invoiceDate: '2026-01-18',
    invoiceAmount: 7500,
    isDuplicate: false,
    isTestDocument: false,
  });

  assert.equal(r2.retailerCreated, false);
  assert.equal(r2.retailer?.retailer_id, 'RPT-000001');
  assert.equal(r2.mappingOutcome, 'ALREADY_MAPPED');
  assert.equal(r2.hadExistingMapping, true);
  assert.equal(retailers.size, 1);
  assert.equal(mappings.get('dist_a__RPT-000001')?.total_invoice_count, 2);
  assert.equal(mappings.get('dist_a__RPT-000001')?.total_invoice_value, 20000);
  assert.equal(mappings.get('dist_a__RPT-000001')?.first_invoice_date, '2026-01-10');
  assert.equal(mappings.get('dist_a__RPT-000001')?.last_invoice_date, '2026-01-18');

  // 3. Distributor B uploads bill for the same retailer
  const r3 = await resolveCreateAndMapRetailer({
    store,
    extracted: baseInvoice,
    distributorId: 'dist_b',
    distributorName: 'Beta Wholesale',
    invoiceId: 'inv_b_1',
    invoiceDate: '2026-02-01',
    invoiceAmount: 9000,
    isDuplicate: false,
    isTestDocument: false,
  });

  assert.equal(r3.retailerCreated, false);
  assert.equal(r3.retailer?.retailer_id, 'RPT-000001');
  assert.equal(r3.mappingOutcome, 'EXISTING_RETAILER_MAPPED');
  assert.equal(r3.mappingId, 'dist_b__RPT-000001');
  assert.equal(retailers.size, 1);
  assert.equal(mappings.size, 2);
  // Distributor A mapping must remain untouched!
  assert.equal(mappings.get('dist_a__RPT-000001')?.total_invoice_count, 2);
  assert.equal(mappings.get('dist_a__RPT-000001')?.total_invoice_value, 20000);

  // 4. Distributor C uploads bill for the same retailer
  const r4 = await resolveCreateAndMapRetailer({
    store,
    extracted: {
      retailer_name: 'Sharma General Store',
      retailer_gstin: '09ABCDE1234F1Z5',
    },
    distributorId: 'dist_c',
    distributorName: 'Gamma Traders',
    invoiceId: 'inv_c_1',
    invoiceDate: '2026-02-05',
    invoiceAmount: 5500,
    isDuplicate: false,
    isTestDocument: false,
  });

  assert.equal(r4.retailerCreated, false);
  assert.equal(r4.retailer?.retailer_id, 'RPT-000001');
  assert.equal(r4.mappingOutcome, 'EXISTING_RETAILER_MAPPED');
  assert.equal(r4.mappingId, 'dist_c__RPT-000001');
  assert.equal(retailers.size, 1);
  assert.equal(mappings.size, 3);
  assert.equal(mappings.get('dist_a__RPT-000001')?.total_invoice_count, 2);
  assert.equal(mappings.get('dist_b__RPT-000001')?.total_invoice_count, 1);
  assert.equal(mappings.get('dist_c__RPT-000001')?.total_invoice_count, 1);
});

test('Scenario 5: Simultaneous uploads from Distributors A & B create EXACTLY ONE retailer', async () => {
  const { store, retailers, mappings } = createInMemoryAtomicStore({ yieldBeforeCommit: true });
  const sharedBill = {
    retailer_name: 'Khandelwal Kirana Mart',
    retailer_gstin: '09AAACK1234M1Z2',
    retailer_mobile: '9811223344',
    retailer_address: 'Main Market, Kanpur 208001',
    retailer_city: 'Kanpur',
    retailer_state: 'Uttar Pradesh',
    retailer_pincode: '208001',
  };

  const [resA, resB] = await Promise.all([
    resolveCreateAndMapRetailer({
      store,
      extracted: sharedBill,
      distributorId: 'dist_a',
      distributorName: 'Alpha Distributors',
      invoiceId: 'inv_race_a',
      invoiceDate: '2026-03-01',
      invoiceAmount: 10000,
      isDuplicate: false,
      isTestDocument: false,
    }),
    resolveCreateAndMapRetailer({
      store,
      extracted: sharedBill,
      distributorId: 'dist_b',
      distributorName: 'Beta Distributors',
      invoiceId: 'inv_race_b',
      invoiceDate: '2026-03-01',
      invoiceAmount: 15000,
      isDuplicate: false,
      isTestDocument: false,
    }),
  ]);

  assert.equal(retailers.size, 1, 'Race condition must NEVER create duplicate retailers');
  assert.ok(resA.retailer && resB.retailer);
  assert.equal(resA.retailer.retailer_id, resB.retailer.retailer_id);
  const createdCount = [resA, resB].filter((r) => r.retailerCreated).length;
  assert.equal(createdCount, 1, 'Exactly one uploader should win atomic creation');
  assert.equal(mappings.size, 2, 'Both distributors must map to the winning retailer ID');
  assert.equal(mappings.get(`dist_a__${resA.retailer.retailer_id}`)?.total_invoice_value, 10000);
  assert.equal(mappings.get(`dist_b__${resB.retailer.retailer_id}`)?.total_invoice_value, 15000);
});

test('Scenario 6: Similar shop names with DIFFERENT valid GSTINs are NEVER merged', async () => {
  const { store, retailers } = createInMemoryAtomicStore();

  const first = await resolveCreateAndMapRetailer({
    store,
    extracted: {
      retailer_name: 'Sharma General Store',
      retailer_gstin: '09ABCDE1234F1Z5',
      retailer_mobile: '9876543210',
      retailer_address: '14 Sadar Bazar, Jhansi 284001',
      retailer_pincode: '284001',
    },
    distributorId: 'dist_a',
    distributorName: 'Alpha Distributors',
    invoiceId: 'inv_g1',
    invoiceDate: '2026-03-02',
    invoiceAmount: 4000,
    isDuplicate: false,
    isTestDocument: false,
  });

  const second = await resolveCreateAndMapRetailer({
    store,
    extracted: {
      retailer_name: 'Sharma General Stores',
      retailer_gstin: '09FGHIJ5678K1Z9',
      retailer_mobile: '9876543210',
      retailer_address: '14 Sadar Bazar, Jhansi 284001',
      retailer_pincode: '284001',
    },
    distributorId: 'dist_b',
    distributorName: 'Beta Distributors',
    invoiceId: 'inv_g2',
    invoiceDate: '2026-03-03',
    invoiceAmount: 6000,
    isDuplicate: false,
    isTestDocument: false,
  });

  assert.equal(first.retailerCreated, true);
  assert.equal(second.retailerCreated, true);
  assert.notEqual(first.retailer?.retailer_id, second.retailer?.retailer_id);
  assert.equal(retailers.size, 2);

  // Also test strict pure matcher directly
  const strictRes = resolveRetailerIdentityStrict(
    {
      retailer_name: 'Sharma General Store',
      retailer_gstin: '09LMNOP9012Q1Z3',
      retailer_address: '14 Sadar Bazar, Jhansi 284001',
      retailer_pincode: '284001',
    },
    Array.from(retailers.values()),
  );
  assert.equal(strictRes.kind, 'CREATE_NEW');
});

test('Scenario 7: Incomplete or conflicting identity routes to Admin exception queue and never invents missing fields', async () => {
  const { store, retailers } = createInMemoryAtomicStore();

  // Seed two distinct retailers for conflict check
  const seed1 = await resolveCreateAndMapRetailer({
    store,
    extracted: {
      retailer_name: 'Gupta Traders',
      retailer_gstin: '09AAAAG1111A1Z1',
      retailer_mobile: '9000011111',
    },
    distributorId: 'dist_a',
    distributorName: 'Alpha',
    invoiceId: 'inv_seed_1',
    invoiceDate: '2026-01-01',
    invoiceAmount: 1000,
    isDuplicate: false,
    isTestDocument: false,
  });
  const seed2 = await resolveCreateAndMapRetailer({
    store,
    extracted: {
      retailer_name: 'Verma Mart',
      retailer_gstin: '09AAAAV2222B1Z2',
      retailer_mobile: '9000022222',
    },
    distributorId: 'dist_a',
    distributorName: 'Alpha',
    invoiceId: 'inv_seed_2',
    invoiceDate: '2026-01-02',
    invoiceAmount: 2000,
    isDuplicate: false,
    isTestDocument: false,
  });
  assert.ok(seed1.retailer && seed2.retailer);

  // Missing location fields must remain null (never invented)
  assert.equal(seed1.retailer.city, null);
  assert.equal(seed1.retailer.district, null);
  const parsedEmpty = parseIndianAddressComponents({});
  assert.equal(parsedEmpty.address, null);
  assert.equal(parsedEmpty.city, null);
  assert.equal(parsedEmpty.district, null);
  assert.equal(parsedEmpty.state, null);
  assert.equal(parsedEmpty.pincode, null);

  // 7a. Incomplete identity (missing GSTIN, mobile, address/PIN)
  const incomplete = await resolveCreateAndMapRetailer({
    store,
    extracted: {
      retailer_name: 'Local Shop',
    },
    distributorId: 'dist_a',
    distributorName: 'Alpha',
    invoiceId: 'inv_incomplete',
    invoiceDate: '2026-01-05',
    invoiceAmount: 500,
    isDuplicate: false,
    isTestDocument: false,
  });
  assert.equal(incomplete.retailer, null);
  assert.equal(incomplete.mappingStatus, 'UNMATCHED_EXCEPTION');
  assert.equal(incomplete.mappingOutcome, 'IDENTITY_VERIFICATION_REQUIRED');

  // 7b. Conflicting identity (GSTIN matches Retailer 1, mobile matches Retailer 2)
  const conflict = await resolveCreateAndMapRetailer({
    store,
    extracted: {
      retailer_name: 'Gupta Traders',
      retailer_gstin: '09AAAAG1111A1Z1',
      retailer_mobile: '9000022222',
    },
    distributorId: 'dist_b',
    distributorName: 'Beta',
    invoiceId: 'inv_conflict',
    invoiceDate: '2026-01-06',
    invoiceAmount: 3000,
    isDuplicate: false,
    isTestDocument: false,
  });
  assert.equal(conflict.retailer, null);
  assert.equal(conflict.mappingStatus, 'UNMATCHED_EXCEPTION');
  assert.equal(conflict.mappingOutcome, 'IDENTITY_VERIFICATION_REQUIRED');
  assert.deepEqual(
    conflict.conflictRetailerIds.sort(),
    [seed1.retailer.retailer_id, seed2.retailer.retailer_id].sort(),
  );
  assert.equal(retailers.size, 2, 'Incomplete/conflicting bills must not create guessed retailer records');
});

test('Scenario 8: Audited duplicate merge preserves ALL distributor mappings and NEVER changes invoice distributor_id ownership', () => {
  const sourceRetailer: Retailer = {
    retailer_id: 'RPT-000002',
    shop_name: 'Sharma Gen Store',
    gstin: '',
    owner_email: '',
    mobile: '9876543210',
    is_provisional: true,
    status: 'active',
    created_at: '2026-01-10T00:00:00Z',
    updated_at: '2026-01-10T00:00:00Z',
  };
  const targetRetailer: Retailer = {
    retailer_id: 'RPT-000001',
    shop_name: 'Sharma General Store',
    gstin: '09ABCDE1234F1Z5',
    owner_email: '',
    mobile: '9876543210',
    is_provisional: false,
    status: 'active',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };

  const allMappings: DistributorRetailerMapping[] = [
    {
      mapping_id: 'dist_a__RPT-000001',
      distributor_id: 'dist_a',
      distributor_name: 'Alpha',
      retailer_id: 'RPT-000001',
      retailer_name: 'Sharma General Store',
      retailer_gstin: '09ABCDE1234F1Z5',
      mapping_source: 'GSTIN',
      mapping_confidence: 1,
      first_invoice_date: '2026-01-01',
      last_invoice_date: '2026-01-05',
      total_invoice_count: 2,
      total_invoice_value: 10000,
      relationship_status: 'ACTIVE',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-05T00:00:00Z',
    },
    {
      mapping_id: 'dist_a__RPT-000002',
      distributor_id: 'dist_a',
      distributor_name: 'Alpha',
      retailer_id: 'RPT-000002',
      retailer_name: 'Sharma Gen Store',
      retailer_gstin: '',
      mapping_source: 'MOBILE',
      mapping_confidence: 0.96,
      first_invoice_date: '2026-01-12',
      last_invoice_date: '2026-01-12',
      total_invoice_count: 1,
      total_invoice_value: 4000,
      relationship_status: 'PROVISIONAL',
      created_at: '2026-01-12T00:00:00Z',
      updated_at: '2026-01-12T00:00:00Z',
    },
    {
      mapping_id: 'dist_b__RPT-000002',
      distributor_id: 'dist_b',
      distributor_name: 'Beta',
      retailer_id: 'RPT-000002',
      retailer_name: 'Sharma Gen Store',
      retailer_gstin: '',
      mapping_source: 'MOBILE',
      mapping_confidence: 0.96,
      first_invoice_date: '2026-01-15',
      last_invoice_date: '2026-01-20',
      total_invoice_count: 3,
      total_invoice_value: 15000,
      relationship_status: 'PROVISIONAL',
      created_at: '2026-01-15T00:00:00Z',
      updated_at: '2026-01-20T00:00:00Z',
    },
  ];

  const allInvoices = [
    { invoice_id: 'inv_1', distributor_id: 'dist_a', retailer_id: 'RPT-000002' },
    { invoice_id: 'inv_2', distributor_id: 'dist_b', retailer_id: 'RPT-000002' },
    { invoice_id: 'inv_3', distributor_id: 'dist_a', retailer_id: 'RPT-000001' },
  ] as Invoice[];

  const plan = buildAuditedMergePlan({
    sourceRetailer,
    targetRetailer,
    allMappings,
    allInvoices,
  });

  // Alpha mapping merged cleanly (2+1=3 invoices, 10000+4000=14000)
  const mergedA = plan.mappingsToUpsert.find((m) => m.mappingId === 'dist_a__RPT-000001');
  assert.ok(mergedA);
  assert.equal(mergedA.isUpdate, true);
  assert.equal(mergedA.data.total_invoice_count, 3);
  assert.equal(mergedA.data.total_invoice_value, 14000);
  assert.equal(mergedA.data.first_invoice_date, '2026-01-01');
  assert.equal(mergedA.data.last_invoice_date, '2026-01-12');

  // Beta mapping preserved onto target retailer
  const movedB = plan.mappingsToUpsert.find((m) => m.mappingId === 'dist_b__RPT-000001');
  assert.ok(movedB);
  assert.equal(movedB.isUpdate, false);
  assert.equal(movedB.data.distributor_id, 'dist_b');
  assert.equal(movedB.data.total_invoice_count, 3);
  assert.equal(movedB.data.total_invoice_value, 15000);

  // Old source mappings deactivated (audit-retained, not deleted)
  assert.deepEqual(
    plan.mappingIdsToDeactivate.sort(),
    ['dist_a__RPT-000002', 'dist_b__RPT-000002'].sort(),
  );
  // Only source-retailer invoices are repointed (distributor_id untouched in route)
  assert.deepEqual(plan.invoiceIdsToRepoint.sort(), ['inv_1', 'inv_2']);
});
