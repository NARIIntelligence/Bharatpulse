import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import * as XLSX from 'xlsx';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import type {
  AccountStatus,
  AdjustmentType,
  AuditLog,
  CreditAdjustment,
  Distributor,
  DistributorRetailerMapping,
  DistributorSubscription,
  EmailRoleBinding,
  FieldAgent,
  FieldCollection,
  Invoice,
  InvoiceEvent,
  InvoiceExtractionLog,
  InvoiceItem,
  InvoiceProcessingJob,
  Manufacturer,
  ManufacturerReportPermission,
  PaymentMethod,
  PaymentRecord,
  PaymentStatus,
  ProductAliasMapping,
  ProductMasterItem,
  Retailer,
  SubscriptionPayment,
  SystemSetting,
  UserProfile,
  UserRole,
  WhatsAppLog,
} from '../types/domain';
import {
  normalizeIndianPhone,
  sanitizeId,
} from '../utils/invoiceLogic';
import {
  dispatchWhatsAppInvoice,
} from './apiClient';

// --- User Profile & Role Onboarding ---
export async function resolveOrProvisionUserProfile(
  uid: string,
  email: string,
  displayName: string,
  emailVerified: boolean
): Promise<UserProfile | null> {
  if (!emailVerified) return null;
  const normalizedEmail = email.trim().toLowerCase();
  const userRef = doc(db, 'users', uid);

  try {
    const existing = await getDoc(userRef);
    if (existing.exists()) {
      return existing.data() as UserProfile;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${uid}`);
  }

  // Bootstrap Admin onboarding
  if (normalizedEmail === BOOTSTRAP_ADMIN_EMAIL) {
    const profilePayload = {
      uid,
      email: normalizedEmail,
      display_name: (displayName || 'Platform Administrator').slice(0, 160),
      role: 'admin' as UserRole,
      entity_id: 'admin_root',
      status: 'active' as AccountStatus,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    };
    try {
      await setDoc(userRef, profilePayload);
      const snap = await getDoc(userRef);
      return snap.data() as UserProfile;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${uid}`);
    }
  }

  // Check Admin-provisioned email_role_bindings for distributor or retailer onboarding
  let activeBinding: EmailRoleBinding | undefined;
  try {
    const q = query(
      collection(db, 'email_role_bindings'),
      where('email', '==', normalizedEmail),
      limit(5)
    );
    const snap = await getDocs(q);
    activeBinding = snap.docs
      .map((d) => d.data() as EmailRoleBinding)
      .find((b) => b.status === 'active');
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'email_role_bindings');
  }

  if (!activeBinding) {
    return null;
  }

  const profilePayload = {
    uid,
    email: normalizedEmail,
    display_name: (activeBinding.display_name || displayName || normalizedEmail).slice(0, 160),
    role: activeBinding.role,
    entity_id: activeBinding.entity_id,
    status: 'active' as AccountStatus,
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  };

  try {
    await setDoc(userRef, profilePayload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${uid}`);
  }

  try {
    const created = await getDoc(userRef);
    return created.data() as UserProfile;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${uid}`);
  }
}

// --- Audit Logging ---
export async function writeAuditLog(params: {
  action: string;
  entity_type: string;
  entity_id: string;
  actor_uid: string;
  actor_email: string;
  actor_role: UserRole;
  details: string;
}): Promise<void> {
  const auditId = sanitizeId('aud');
  try {
    await setDoc(doc(db, 'audit_logs', auditId), {
      audit_id: auditId,
      action: params.action.slice(0, 100),
      entity_type: params.entity_type.slice(0, 64),
      entity_id: params.entity_id.slice(0, 128),
      actor_uid: params.actor_uid,
      actor_email: params.actor_email.slice(0, 200),
      actor_role: params.actor_role,
      details: params.details.slice(0, 600),
      created_at: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `audit_logs/${auditId}`);
  }
}

export async function listAuditLogs(maxCount = 120): Promise<AuditLog[]> {
  try {
    const snap = await getDocs(query(collection(db, 'audit_logs'), limit(maxCount)));
    return snap.docs
      .map((d) => d.data() as AuditLog)
      .sort((a, b) => getMillis(b.created_at) - getMillis(a.created_at));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'audit_logs');
  }
}

export async function listAllUsers(maxCount = 200): Promise<UserProfile[]> {
  try {
    const snap = await getDocs(query(collection(db, 'users'), limit(maxCount)));
    return snap.docs.map((d) => d.data() as UserProfile);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'users');
  }
}

export async function updateUserStatusOrRole(
  userId: string,
  updates: { status?: AccountStatus; role?: UserRole; entity_id?: string },
  actor: UserProfile
): Promise<void> {
  try {
    await updateDoc(doc(db, 'users', userId), {
      ...updates,
      updated_at: serverTimestamp(),
    });
    await writeAuditLog({
      action: 'UPDATE_USER_PERMISSIONS',
      entity_type: 'user',
      entity_id: userId,
      actor_uid: actor.uid,
      actor_email: actor.email,
      actor_role: actor.role,
      details: `Updated user ${userId}: ${JSON.stringify(updates)}`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${userId}`);
  }
}

// --- Distributors CRUD ---
export async function listDistributors(distributorIdFilter?: string): Promise<Distributor[]> {
  try {
    const q = distributorIdFilter
      ? query(
          collection(db, 'distributors'),
          where('distributor_id', '==', distributorIdFilter),
          limit(10)
        )
      : query(collection(db, 'distributors'), limit(200));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as Distributor);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'distributors');
  }
}

export async function saveDistributor(
  input: {
    distributor_id?: string;
    name: string;
    gstin: string;
    owner_email: string;
    phone?: string;
    address?: string;
    status: AccountStatus;
  },
  actor: UserProfile
): Promise<Distributor> {
  const distributorId = input.distributor_id || sanitizeId('dist', input.name);
  const normalizedEmail = input.owner_email.trim().toLowerCase();

  const ref = doc(db, 'distributors', distributorId);
  let isUpdate = Boolean(input.distributor_id);
  if (input.distributor_id) {
    try {
      const existingDistSnap = await getDoc(ref);
      isUpdate = existingDistSnap.exists();
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `distributors/${distributorId}`);
    }
  }

  try {
    if (isUpdate) {
      await updateDoc(ref, {
        name: input.name.trim().slice(0, 200),
        gstin: input.gstin.trim().toUpperCase().slice(0, 15),
        owner_email: normalizedEmail.slice(0, 200),
        phone: (input.phone || '').trim().slice(0, 32),
        address: (input.address || '').trim().slice(0, 400),
        status: input.status,
        updated_at: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        distributor_id: distributorId,
        name: input.name.trim().slice(0, 200),
        gstin: input.gstin.trim().toUpperCase().slice(0, 15),
        owner_email: normalizedEmail.slice(0, 200),
        phone: (input.phone || '').trim().slice(0, 32),
        address: (input.address || '').trim().slice(0, 400),
        status: input.status,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, isUpdate ? OperationType.UPDATE : OperationType.CREATE, `distributors/${distributorId}`);
  }

  // Keep email_role_bindings synchronized for secure portal login
  const bindingRef = doc(db, 'email_role_bindings', distributorId);
  let bindingExists = false;
  try {
    const bindingSnap = await getDoc(bindingRef);
    bindingExists = bindingSnap.exists();
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `email_role_bindings/${distributorId}`);
  }

  try {
    if (bindingExists) {
      await updateDoc(bindingRef, {
        email: normalizedEmail.slice(0, 200),
        display_name: input.name.trim().slice(0, 160),
        status: input.status,
        updated_at: serverTimestamp(),
      });
    } else {
      await setDoc(bindingRef, {
        binding_id: distributorId,
        email: normalizedEmail.slice(0, 200),
        role: 'distributor',
        entity_id: distributorId,
        display_name: input.name.trim().slice(0, 160),
        status: input.status,
        created_by: actor.uid,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(
      err,
      bindingExists ? OperationType.UPDATE : OperationType.CREATE,
      `email_role_bindings/${distributorId}`
    );
  }

  // Keep any existing users/{uid} doc for this owner_email synced so entity_id never orphans
  try {
    const usersSnap = await getDocs(
      query(collection(db, 'users'), where('email', '==', normalizedEmail), limit(10))
    );
    for (const userDoc of usersSnap.docs) {
      const userData = userDoc.data() as UserProfile;
      if (
        userData.role === 'distributor' &&
        (userData.entity_id !== distributorId || userData.status !== input.status)
      ) {
        await updateDoc(doc(db, 'users', userDoc.id), {
          entity_id: distributorId,
          status: input.status,
          updated_at: serverTimestamp(),
        });
      }
    }
  } catch (syncErr) {
    console.warn(`[RetailPulse] Non-blocking user entity_id sync failed for ${normalizedEmail}:`, syncErr);
  }

  await writeAuditLog({
    action: isUpdate ? 'UPDATE_DISTRIBUTOR' : 'CREATE_DISTRIBUTOR',
    entity_type: 'distributor',
    entity_id: distributorId,
    actor_uid: actor.uid,
    actor_email: actor.email,
    actor_role: actor.role,
    details: `${isUpdate ? 'Updated' : 'Created'} distributor ${input.name} (${normalizedEmail}) [${input.status}]`,
  });

  try {
    const fresh = await getDoc(ref);
    return fresh.data() as Distributor;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `distributors/${distributorId}`);
  }
}

export async function deleteDistributorAccount(
  distributorId: string,
  actor: UserProfile
): Promise<void> {
  try {
    await deleteDoc(doc(db, 'distributors', distributorId));
    const bindingRef = doc(db, 'email_role_bindings', distributorId);
    const bindingSnap = await getDoc(bindingRef);
    if (bindingSnap.exists()) {
      await deleteDoc(bindingRef);
    }
    await writeAuditLog({
      action: 'DELETE_DISTRIBUTOR',
      entity_type: 'distributor',
      entity_id: distributorId,
      actor_uid: actor.uid,
      actor_email: actor.email,
      actor_role: actor.role,
      details: `Deleted distributor account ${distributorId}. Historical invoices remain permanently retained.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `distributors/${distributorId}`);
  }
}

// --- Retailers CRUD ---
export async function listRetailers(filter?: {
  distributorId?: string;
  retailerId?: string;
}): Promise<Retailer[]> {
  try {
    let q = query(collection(db, 'retailers'), limit(200));
    if (filter?.retailerId) {
      q = query(collection(db, 'retailers'), where('retailer_id', '==', filter.retailerId), limit(10));
    } else if (filter?.distributorId) {
      q = query(
        collection(db, 'retailers'),
        where('assigned_distributor_id', '==', filter.distributorId),
        limit(200)
      );
    }
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as Retailer);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'retailers');
  }
}

export async function saveRetailer(
  input: {
    retailer_id?: string;
    shop_name: string;
    gstin?: string;
    owner_email: string;
    mobile: string;
    address?: string;
    city?: string | null;
    district?: string | null;
    state?: string | null;
    pincode?: string;
    registration_status?: 'AUTO_REGISTERED' | 'PROVISIONAL' | 'VERIFIED' | 'UNVERIFIED';
    assigned_distributor_id?: string;
    opening_balance?: number;
    opening_balance_verified?: boolean;
    status: AccountStatus;
  },
  actor: UserProfile
): Promise<Retailer> {
  const isUpdate = Boolean(input.retailer_id);
  const retailerId = input.retailer_id || sanitizeId('ret', input.shop_name);
  const normalizedEmail = input.owner_email.trim().toLowerCase();
  const normalizedMobile = normalizeIndianPhone(input.mobile);
  const openingPayload: Record<string, unknown> = {};
  if (input.opening_balance_verified !== undefined) {
    openingPayload.opening_balance_verified = Boolean(input.opening_balance_verified);
  }
  if (input.opening_balance !== undefined && Number.isFinite(Number(input.opening_balance))) {
    openingPayload.opening_balance = Math.max(0, Number(input.opening_balance));
  }
  const locationPayload: Record<string, unknown> = {
    city: input.city?.trim() ? input.city.trim().slice(0, 100) : null,
    district: input.district?.trim() ? input.district.trim().slice(0, 100) : null,
    state: input.state?.trim() ? input.state.trim().slice(0, 80) : null,
    pincode: (input.pincode || '').replace(/\D/g, '').slice(0, 6),
  };
  const verificationPayload: Record<string, unknown> = {};
  if (input.registration_status) {
    verificationPayload.registration_status = input.registration_status;
    verificationPayload.is_provisional = input.registration_status === 'PROVISIONAL';
  }

  try {
    const ref = doc(db, 'retailers', retailerId);
    if (isUpdate) {
      await updateDoc(ref, {
        shop_name: input.shop_name.trim().slice(0, 200),
        gstin: (input.gstin || '').trim().toUpperCase().slice(0, 15),
        owner_email: normalizedEmail.slice(0, 200),
        mobile: normalizedMobile.slice(0, 20),
        address: (input.address || '').trim().slice(0, 400),
        ...locationPayload,
        ...verificationPayload,
        assigned_distributor_id: (input.assigned_distributor_id || '').trim().slice(0, 128),
        ...openingPayload,
        status: input.status,
        updated_at: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        retailer_id: retailerId,
        shop_name: input.shop_name.trim().slice(0, 200),
        gstin: (input.gstin || '').trim().toUpperCase().slice(0, 15),
        owner_email: normalizedEmail.slice(0, 200),
        mobile: normalizedMobile.slice(0, 20),
        address: (input.address || '').trim().slice(0, 400),
        ...locationPayload,
        ...verificationPayload,
        assigned_distributor_id: (input.assigned_distributor_id || '').trim().slice(0, 128),
        ...openingPayload,
        status: input.status,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    }

    const bindingRef = doc(db, 'email_role_bindings', retailerId);
    const bindingSnap = await getDoc(bindingRef);
    if (bindingSnap.exists()) {
      await updateDoc(bindingRef, {
        email: normalizedEmail.slice(0, 200),
        display_name: input.shop_name.trim().slice(0, 160),
        status: input.status,
        updated_at: serverTimestamp(),
      });
    } else {
      await setDoc(bindingRef, {
        binding_id: retailerId,
        email: normalizedEmail.slice(0, 200),
        role: 'retailer',
        entity_id: retailerId,
        display_name: input.shop_name.trim().slice(0, 160),
        status: input.status,
        created_by: actor.uid,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    }

    await writeAuditLog({
      action: isUpdate ? 'UPDATE_RETAILER' : 'CREATE_RETAILER',
      entity_type: 'retailer',
      entity_id: retailerId,
      actor_uid: actor.uid,
      actor_email: actor.email,
      actor_role: actor.role,
      details: `${isUpdate ? 'Updated' : 'Created'} retailer ${input.shop_name} (${normalizedMobile}, assigned: ${input.assigned_distributor_id || 'unassigned'})`,
    });

    const fresh = await getDoc(ref);
    return fresh.data() as Retailer;
  } catch (err) {
    handleFirestoreError(err, isUpdate ? OperationType.UPDATE : OperationType.CREATE, `retailers/${retailerId}`);
  }
}

export async function deleteRetailerAccount(
  retailerId: string,
  actor: UserProfile
): Promise<void> {
  try {
    await deleteDoc(doc(db, 'retailers', retailerId));
    const bindingRef = doc(db, 'email_role_bindings', retailerId);
    const bindingSnap = await getDoc(bindingRef);
    if (bindingSnap.exists()) {
      await deleteDoc(bindingRef);
    }
    await writeAuditLog({
      action: 'DELETE_RETAILER',
      entity_type: 'retailer',
      entity_id: retailerId,
      actor_uid: actor.uid,
      actor_email: actor.email,
      actor_role: actor.role,
      details: `Deleted retailer account ${retailerId}.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `retailers/${retailerId}`);
  }
}

// --- Distributor-Retailer Mappings (Many-to-Many) ---
export async function listDistributorRetailerMappings(scope: {
  role: UserRole;
  entityId?: string;
}): Promise<DistributorRetailerMapping[]> {
  try {
    let q = query(collection(db, 'distributor_retailer_mapping'), limit(300));
    if (scope.role === 'distributor' && scope.entityId) {
      q = query(
        collection(db, 'distributor_retailer_mapping'),
        where('distributor_id', '==', scope.entityId),
        limit(300)
      );
    } else if (scope.role === 'retailer' && scope.entityId) {
      q = query(
        collection(db, 'distributor_retailer_mapping'),
        where('retailer_id', '==', scope.entityId),
        limit(300)
      );
    }
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as DistributorRetailerMapping);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'distributor_retailer_mapping');
  }
}

// --- Manufacturers CRUD ---
export async function listManufacturers(onlyActive = false): Promise<Manufacturer[]> {
  try {
    const q = onlyActive
      ? query(collection(db, 'manufacturers'), where('status', '==', 'active'), limit(200))
      : query(collection(db, 'manufacturers'), limit(200));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as Manufacturer);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'manufacturers');
  }
}

export async function saveManufacturer(
  input: {
    manufacturer_id?: string;
    name: string;
    gstin?: string;
    category?: string;
    authorized_brands?: string[];
    product_categories?: string[];
    authorized_user_emails?: string[];
    report_permissions?: ManufacturerReportPermission[];
    privacy_min_retailers?: number;
    status: AccountStatus;
  },
  actor: UserProfile
): Promise<Manufacturer> {
  const manufacturerId = input.manufacturer_id || sanitizeId('mfg', input.name);
  const ref = doc(db, 'manufacturers', manufacturerId);

  let isUpdate = Boolean(input.manufacturer_id);
  if (input.manufacturer_id) {
    try {
      const existingSnap = await getDoc(ref);
      isUpdate = existingSnap.exists();
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `manufacturers/${manufacturerId}`);
    }
  }

  const cleanBrands = Array.from(
    new Set((input.authorized_brands || []).map((b) => b.trim().slice(0, 120)).filter(Boolean))
  ).slice(0, 40);
  const cleanCategories = Array.from(
    new Set((input.product_categories || []).map((c) => c.trim().slice(0, 120)).filter(Boolean))
  ).slice(0, 40);
  const cleanEmails = Array.from(
    new Set(
      (input.authorized_user_emails || [])
        .map((e) => e.trim().toLowerCase().slice(0, 200))
        .filter((e) => e.includes('@') && e.length >= 3)
    )
  ).slice(0, 25);

  const defaultPerms: ManufacturerReportPermission[] = [
    'SALES',
    'GEOGRAPHIC',
    'PRODUCT',
    'RETAILER_AGG',
    'DISTRIBUTOR_AGG',
    'DEMAND',
    'COMPETITIVE',
    'FINANCIAL',
    'PREDICTIVE',
    'RECOMMENDATIONS',
    'EXPORT_PDF',
    'EXPORT_EXCEL',
  ];
  const cleanPerms = (
    input.report_permissions && input.report_permissions.length > 0
      ? Array.from(new Set(input.report_permissions))
      : defaultPerms
  ).slice(0, 20);

  const privacyMin = Math.min(1000, Math.max(3, Math.round(Number(input.privacy_min_retailers) || 10)));
  const categoryLabel = (input.category || cleanCategories.join(', ') || 'FMCG').trim().slice(0, 200);

  try {
    const baseFields = {
      name: input.name.trim().slice(0, 200),
      gstin: (input.gstin || '').trim().toUpperCase().slice(0, 15),
      category: categoryLabel,
      authorized_brands: cleanBrands,
      product_categories: cleanCategories,
      authorized_user_emails: cleanEmails,
      report_permissions: cleanPerms,
      privacy_min_retailers: privacyMin,
      status: input.status,
      updated_at: serverTimestamp(),
    };

    if (isUpdate) {
      await updateDoc(ref, baseFields);
    } else {
      await setDoc(ref, {
        manufacturer_id: manufacturerId,
        ...baseFields,
        created_at: serverTimestamp(),
      });
    }

    // 1. Sync email_role_bindings for every authorized Manufacturer user email
    const activeBindingIds = new Set<string>();
    for (let idx = 0; idx < cleanEmails.length; idx++) {
      const emailAddr = cleanEmails[idx];
      const bindingId = idx === 0 ? manufacturerId : `${manufacturerId}_u${idx}`;
      activeBindingIds.add(bindingId);
      const bindingRef = doc(db, 'email_role_bindings', bindingId);
      const bindingSnap = await getDoc(bindingRef);
      if (bindingSnap.exists()) {
        await updateDoc(bindingRef, {
          email: emailAddr,
          role: 'manufacturer',
          entity_id: manufacturerId,
          display_name: input.name.trim().slice(0, 160),
          status: input.status,
          updated_at: serverTimestamp(),
        });
      } else {
        await setDoc(bindingRef, {
          binding_id: bindingId,
          email: emailAddr,
          role: 'manufacturer',
          entity_id: manufacturerId,
          display_name: input.name.trim().slice(0, 160),
          status: input.status,
          created_by: actor.uid,
          created_at: serverTimestamp(),
          updated_at: serverTimestamp(),
        });
      }

      // Sync manufacturer_users directory record
      const mUserId = `${manufacturerId}_mu${idx}`;
      const mUserRef = doc(db, 'manufacturer_users', mUserId);
      const mUserSnap = await getDoc(mUserRef);
      if (mUserSnap.exists()) {
        await updateDoc(mUserRef, {
          email: emailAddr,
          display_name: input.name.trim().slice(0, 160),
          status: input.status,
          updated_at: serverTimestamp(),
        });
      } else {
        await setDoc(mUserRef, {
          manufacturer_user_id: mUserId,
          manufacturer_id: manufacturerId,
          email: emailAddr,
          display_name: input.name.trim().slice(0, 160),
          job_title: 'Authorized Brand Analyst',
          status: input.status,
          created_by: actor.uid,
          created_at: serverTimestamp(),
          updated_at: serverTimestamp(),
        });
      }

      // Sync existing users/{uid} if user already signed in previously
      try {
        const uSnap = await getDocs(
          query(collection(db, 'users'), where('email', '==', emailAddr), limit(5))
        );
        for (const uDoc of uSnap.docs) {
          const uData = uDoc.data() as UserProfile;
          if (
            uData.role === 'manufacturer' &&
            (uData.entity_id !== manufacturerId || uData.status !== input.status)
          ) {
            await updateDoc(doc(db, 'users', uDoc.id), {
              entity_id: manufacturerId,
              status: input.status,
              updated_at: serverTimestamp(),
            });
          }
        }
      } catch {
        // Non-blocking user profile sync
      }
    }

    // Remove any stale bindings for this manufacturer that are no longer authorized
    try {
      const existingBindings = await getDocs(
        query(collection(db, 'email_role_bindings'), where('entity_id', '==', manufacturerId), limit(40))
      );
      for (const bDoc of existingBindings.docs) {
        const bData = bDoc.data() as EmailRoleBinding;
        if (bData.role === 'manufacturer' && !activeBindingIds.has(bDoc.id)) {
          await deleteDoc(doc(db, 'email_role_bindings', bDoc.id));
        }
      }
    } catch {
      // Non-blocking stale binding cleanup
    }

    // 2. Sync manufacturer_brand_permissions for each authorized brand
    try {
      const activePermIds = new Set<string>();
      for (let idx = 0; idx < cleanBrands.length; idx++) {
        const brandName = cleanBrands[idx];
        const permId = `${manufacturerId}_bp${idx}`;
        activePermIds.add(permId);
        const permRef = doc(db, 'manufacturer_brand_permissions', permId);
        const permSnap = await getDoc(permRef);
        if (permSnap.exists()) {
          await updateDoc(permRef, {
            brand: brandName,
            allowed_categories: cleanCategories,
            report_permissions: cleanPerms,
            status: input.status,
            updated_by: actor.uid,
            updated_at: serverTimestamp(),
          });
        } else {
          await setDoc(permRef, {
            permission_id: permId,
            manufacturer_id: manufacturerId,
            brand: brandName,
            allowed_categories: cleanCategories,
            report_permissions: cleanPerms,
            status: input.status,
            updated_by: actor.uid,
            created_at: serverTimestamp(),
            updated_at: serverTimestamp(),
          });
        }
      }

      const existingPerms = await getDocs(
        query(
          collection(db, 'manufacturer_brand_permissions'),
          where('manufacturer_id', '==', manufacturerId),
          limit(50)
        )
      );
      for (const pDoc of existingPerms.docs) {
        if (!activePermIds.has(pDoc.id)) {
          await deleteDoc(doc(db, 'manufacturer_brand_permissions', pDoc.id));
        }
      }
    } catch {
      // Non-blocking brand permission sync
    }

    await writeAuditLog({
      action: isUpdate ? 'UPDATE_MANUFACTURER' : 'CREATE_MANUFACTURER',
      entity_type: 'manufacturer',
      entity_id: manufacturerId,
      actor_uid: actor.uid,
      actor_email: actor.email,
      actor_role: actor.role,
      details: `${isUpdate ? 'Updated' : 'Created'} manufacturer ${input.name} (brands: ${cleanBrands.join(', ') || 'none'}, users: ${cleanEmails.length}, min_retailers: ${privacyMin})`,
    });

    const fresh = await getDoc(ref);
    return fresh.data() as Manufacturer;
  } catch (err) {
    handleFirestoreError(err, isUpdate ? OperationType.UPDATE : OperationType.CREATE, `manufacturers/${manufacturerId}`);
  }
}

export async function deleteManufacturer(
  manufacturerId: string,
  actor: UserProfile
): Promise<void> {
  try {
    await deleteDoc(doc(db, 'manufacturers', manufacturerId));

    // Clean up associated email_role_bindings, manufacturer_users, and brand permissions
    const [bSnap, muSnap, bpSnap] = await Promise.all([
      getDocs(query(collection(db, 'email_role_bindings'), where('entity_id', '==', manufacturerId), limit(40))).catch(
        () => null
      ),
      getDocs(
        query(collection(db, 'manufacturer_users'), where('manufacturer_id', '==', manufacturerId), limit(40))
      ).catch(() => null),
      getDocs(
        query(
          collection(db, 'manufacturer_brand_permissions'),
          where('manufacturer_id', '==', manufacturerId),
          limit(50)
        )
      ).catch(() => null),
    ]);
    if (bSnap) {
      for (const d of bSnap.docs) {
        await deleteDoc(doc(db, 'email_role_bindings', d.id)).catch(() => {});
      }
    }
    if (muSnap) {
      for (const d of muSnap.docs) {
        await deleteDoc(doc(db, 'manufacturer_users', d.id)).catch(() => {});
      }
    }
    if (bpSnap) {
      for (const d of bpSnap.docs) {
        await deleteDoc(doc(db, 'manufacturer_brand_permissions', d.id)).catch(() => {});
      }
    }

    await writeAuditLog({
      action: 'DELETE_MANUFACTURER',
      entity_type: 'manufacturer',
      entity_id: manufacturerId,
      actor_uid: actor.uid,
      actor_email: actor.email,
      actor_role: actor.role,
      details: `Deleted manufacturer ${manufacturerId} and revoked portal bindings.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `manufacturers/${manufacturerId}`);
  }
}

// --- Product Master & Uncertain Brand Alias Governance (Admin) ---
export async function listProductMaster(maxCount = 300): Promise<ProductMasterItem[]> {
  try {
    const snap = await getDocs(query(collection(db, 'product_master'), limit(maxCount)));
    return snap.docs.map((d) => d.data() as ProductMasterItem);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'product_master');
  }
}

export async function saveProductMasterItem(
  input: {
    product_id?: string;
    manufacturer_id: string;
    brand: string;
    category: string;
    subcategory: string;
    product_name: string;
    sku_code?: string;
    hsn_code?: string;
    pack_size?: string;
    mrp?: number;
    status?: 'ACTIVE' | 'ARCHIVED';
  },
  actor: UserProfile
): Promise<void> {
  const productId = input.product_id || sanitizeId('sku', `${input.brand}_${input.product_name}`);
  const ref = doc(db, 'product_master', productId);
  const existing = input.product_id ? await getDoc(ref).catch(() => null) : null;
  const isUpdate = Boolean(existing?.exists());

  const payload: Record<string, unknown> = {
    product_id: productId,
    manufacturer_id: input.manufacturer_id.trim(),
    brand: input.brand.trim().slice(0, 120),
    category: input.category.trim().slice(0, 120),
    subcategory: (input.subcategory || 'General').trim().slice(0, 120),
    product_name: input.product_name.trim().slice(0, 240),
    sku_code: (input.sku_code || '').trim().slice(0, 80),
    hsn_code: (input.hsn_code || '').trim().slice(0, 24),
    pack_size: (input.pack_size || '').trim().slice(0, 64),
    status: input.status || 'ACTIVE',
    updated_at: serverTimestamp(),
  };
  if (input.mrp !== undefined && Number.isFinite(Number(input.mrp)) && Number(input.mrp) >= 0) {
    payload.mrp = Math.min(10_000_000, Number(input.mrp));
  }

  try {
    if (isUpdate) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, {
        ...payload,
        created_at: serverTimestamp(),
      });
    }
    await writeAuditLog({
      action: isUpdate ? 'UPDATE_PRODUCT_MASTER' : 'CREATE_PRODUCT_MASTER',
      entity_type: 'product_master',
      entity_id: productId,
      actor_uid: actor.uid,
      actor_email: actor.email,
      actor_role: actor.role,
      details: `${isUpdate ? 'Updated' : 'Added'} SKU "${input.product_name}" (${input.brand} · ${input.category})`,
    });
  } catch (err) {
    handleFirestoreError(err, isUpdate ? OperationType.UPDATE : OperationType.CREATE, `product_master/${productId}`);
  }
}

export async function deleteProductMasterItem(
  productId: string,
  actor: UserProfile
): Promise<void> {
  try {
    await deleteDoc(doc(db, 'product_master', productId));
    await writeAuditLog({
      action: 'DELETE_PRODUCT_MASTER',
      entity_type: 'product_master',
      entity_id: productId,
      actor_uid: actor.uid,
      actor_email: actor.email,
      actor_role: actor.role,
      details: `Deleted Product Master SKU ${productId}`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `product_master/${productId}`);
  }
}

export async function listProductAliases(maxCount = 300): Promise<ProductAliasMapping[]> {
  try {
    const snap = await getDocs(query(collection(db, 'product_aliases'), limit(maxCount)));
    return snap.docs
      .map((d) => d.data() as ProductAliasMapping)
      .sort((a, b) => (b.sample_count || 0) - (a.sample_count || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'product_aliases');
  }
}

export async function reviewProductAlias(
  params: {
    alias_id: string;
    review_status: 'VERIFIED' | 'REJECTED';
    manufacturer_id?: string;
    brand?: string;
    category?: string;
    subcategory?: string;
    canonical_product_name?: string;
  },
  actor: UserProfile
): Promise<void> {
  const ref = doc(db, 'product_aliases', params.alias_id);
  try {
    await updateDoc(ref, {
      review_status: params.review_status,
      manufacturer_id: (params.manufacturer_id || '').trim().slice(0, 128),
      brand: (params.brand || '').trim().slice(0, 120),
      category: (params.category || '').trim().slice(0, 120),
      subcategory: (params.subcategory || '').trim().slice(0, 120),
      canonical_product_name: (params.canonical_product_name || '').trim().slice(0, 240),
      confidence: params.review_status === 'VERIFIED' ? 1 : 0,
      reviewed_by: actor.uid,
      updated_at: serverTimestamp(),
    });
    await writeAuditLog({
      action: params.review_status === 'VERIFIED' ? 'VERIFY_PRODUCT_ALIAS' : 'REJECT_PRODUCT_ALIAS',
      entity_type: 'product_aliases',
      entity_id: params.alias_id,
      actor_uid: actor.uid,
      actor_email: actor.email,
      actor_role: actor.role,
      details: `Reviewed alias ${params.alias_id} -> ${params.review_status} (${params.brand || 'unmapped'} / ${params.category || 'unmapped'})`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `product_aliases/${params.alias_id}`);
  }
}

// --- Invoices Queries ---
export async function listAdminInvoices(maxCount = 250): Promise<Invoice[]> {
  try {
    const snap = await getDocs(query(collection(db, 'invoices'), limit(maxCount)));
    return snap.docs
      .map((d) => d.data() as Invoice)
      .sort((a, b) => getMillis(b.created_at) - getMillis(a.created_at));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'invoices');
  }
}

export async function listDistributorInvoices(distributorId: string): Promise<Invoice[]> {
  try {
    const snap = await getDocs(
      query(
        collection(db, 'invoices'),
        where('distributor_id', '==', distributorId),
        limit(250)
      )
    );
    return snap.docs
      .map((d) => d.data() as Invoice)
      .sort((a, b) => getMillis(b.created_at) - getMillis(a.created_at));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'invoices');
  }
}

export async function listRetailerInvoices(retailerId: string): Promise<Invoice[]> {
  try {
    const snap = await getDocs(
      query(
        collection(db, 'invoices'),
        where('retailer_id', '==', retailerId),
        limit(250)
      )
    );
    return snap.docs
      .map((d) => d.data() as Invoice)
      .sort((a, b) => getMillis(b.created_at) - getMillis(a.created_at));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'invoices');
  }
}

export async function getInvoiceById(invoiceId: string): Promise<Invoice | null> {
  try {
    const snap = await getDoc(doc(db, 'invoices', invoiceId));
    return snap.exists() ? (snap.data() as Invoice) : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `invoices/${invoiceId}`);
  }
}

export async function listInvoiceItems(invoiceId: string, scope: {
  role: UserRole;
  entityId?: string;
}): Promise<InvoiceItem[]> {
  // Distributors cannot access AI-extracted line items
  if (scope.role === 'distributor') return [];
  try {
    let q = query(collection(db, 'invoice_items'), where('invoice_id', '==', invoiceId), limit(100));
    if (scope.role === 'retailer' && scope.entityId) {
      q = query(
        collection(db, 'invoice_items'),
        where('invoice_id', '==', invoiceId),
        where('retailer_id', '==', scope.entityId),
        limit(100)
      );
    }
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as InvoiceItem);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'invoice_items');
  }
}

export async function listAllInvoiceItems(maxCount = 500): Promise<InvoiceItem[]> {
  try {
    const snap = await getDocs(query(collection(db, 'invoice_items'), limit(maxCount)));
    return snap.docs.map((d) => d.data() as InvoiceItem);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'invoice_items');
  }
}

export async function listInvoiceEvents(invoiceId: string, scope: {
  role: UserRole;
  entityId?: string;
}): Promise<InvoiceEvent[]> {
  // Pipeline and activity events are Admin-only
  if (scope.role !== 'admin') return [];
  try {
    const q = query(collection(db, 'invoice_events'), where('invoice_id', '==', invoiceId), limit(100));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as InvoiceEvent)
      .sort((a, b) => getMillis(b.created_at) - getMillis(a.created_at));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'invoice_events');
  }
}

export async function listRecentInvoiceEvents(maxCount = 200): Promise<InvoiceEvent[]> {
  try {
    const snap = await getDocs(query(collection(db, 'invoice_events'), limit(maxCount)));
    return snap.docs
      .map((d) => d.data() as InvoiceEvent)
      .sort((a, b) => getMillis(b.created_at) - getMillis(a.created_at));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'invoice_events');
  }
}

export async function listRecentProcessingJobs(maxCount = 120): Promise<InvoiceProcessingJob[]> {
  try {
    const snap = await getDocs(query(collection(db, 'invoice_processing_jobs'), limit(maxCount)));
    return snap.docs
      .map((d) => d.data() as InvoiceProcessingJob)
      .sort((a, b) => getMillis(b.updated_at || b.created_at) - getMillis(a.updated_at || a.created_at));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'invoice_processing_jobs');
  }
}

export async function listRecentExtractionLogs(maxCount = 120): Promise<InvoiceExtractionLog[]> {
  try {
    const snap = await getDocs(query(collection(db, 'invoice_extraction_logs'), limit(maxCount)));
    return snap.docs
      .map((d) => d.data() as InvoiceExtractionLog)
      .sort((a, b) => getMillis(b.created_at) - getMillis(a.created_at));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'invoice_extraction_logs');
  }
}

async function addInvoiceEvent(params: {
  invoice_id: string;
  distributor_id: string;
  retailer_id?: string;
  event_type: string;
  description: string;
  actor_uid: string;
  actor_role: UserRole;
}): Promise<void> {
  const eventId = sanitizeId('evt');
  try {
    await setDoc(doc(db, 'invoice_events', eventId), {
      event_id: eventId,
      invoice_id: params.invoice_id,
      distributor_id: params.distributor_id,
      retailer_id: params.retailer_id || '',
      event_type: params.event_type.slice(0, 80),
      description: params.description.slice(0, 500),
      actor_uid: params.actor_uid,
      actor_role: params.actor_role,
      created_at: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `invoice_events/${eventId}`);
  }
}

// --- Credit Notes, Adjustments & Opening Balances (Admin-Approved Ledger) ---
export async function listCreditAdjustments(scope: {
  role: UserRole;
  entityId?: string;
}): Promise<CreditAdjustment[]> {
  if (scope.role !== 'admin' && scope.role !== 'retailer') return [];
  if (scope.role === 'retailer' && !scope.entityId) return [];
  try {
    const q =
      scope.role === 'retailer' && scope.entityId
        ? query(
            collection(db, 'credit_adjustments'),
            where('retailer_id', '==', scope.entityId),
            where('status', '==', 'APPROVED'),
            limit(250)
          )
        : query(collection(db, 'credit_adjustments'), limit(250));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as CreditAdjustment)
      .sort((a, b) => getMillis(b.created_at) - getMillis(a.created_at));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'credit_adjustments');
  }
}

export async function saveCreditAdjustment(
  input: {
    retailer_id: string;
    distributor_id?: string;
    invoice_id?: string;
    type: AdjustmentType;
    amount: number;
    reference_number: string;
    reason: string;
  },
  actor: UserProfile
): Promise<CreditAdjustment> {
  const adjustmentId = sanitizeId('adj');
  const numAmount = Math.max(0, Number(input.amount) || 0);
  const payload = {
    adjustment_id: adjustmentId,
    retailer_id: input.retailer_id,
    distributor_id: (input.distributor_id || '').slice(0, 128),
    invoice_id: (input.invoice_id || '').slice(0, 128),
    type: input.type,
    amount: numAmount,
    reference_number: input.reference_number.trim().slice(0, 120),
    reason: input.reason.trim().slice(0, 400),
    status: 'APPROVED' as const,
    approved_by: actor.uid,
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'credit_adjustments', adjustmentId), payload);
    if (input.type === 'OPENING_BALANCE') {
      await updateDoc(doc(db, 'retailers', input.retailer_id), {
        opening_balance: numAmount,
        opening_balance_verified: true,
        updated_at: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `credit_adjustments/${adjustmentId}`);
  }

  await writeAuditLog({
    action: 'RECORD_CREDIT_ADJUSTMENT',
    entity_type: 'credit_adjustment',
    entity_id: adjustmentId,
    actor_uid: actor.uid,
    actor_email: actor.email,
    actor_role: actor.role,
    details: `Approved ${input.type} of ₹${numAmount} (${input.reference_number}) for retailer ${input.retailer_id}. Reason: ${input.reason}`,
  });

  const snap = await getDoc(doc(db, 'credit_adjustments', adjustmentId));
  return snap.data() as CreditAdjustment;
}

export async function voidCreditAdjustment(
  adjustmentId: string,
  actor: UserProfile
): Promise<void> {
  try {
    await updateDoc(doc(db, 'credit_adjustments', adjustmentId), {
      status: 'VOIDED',
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `credit_adjustments/${adjustmentId}`);
  }

  await writeAuditLog({
    action: 'VOID_CREDIT_ADJUSTMENT',
    entity_type: 'credit_adjustment',
    entity_id: adjustmentId,
    actor_uid: actor.uid,
    actor_email: actor.email,
    actor_role: actor.role,
    details: `Voided credit adjustment ${adjustmentId}.`,
  });
}

// --- Distributor Hide Action (NEVER Deletes) ---
export async function hideDistributorInvoice(
  invoice: Invoice,
  actor: UserProfile
): Promise<void> {
  try {
    await updateDoc(doc(db, 'invoices', invoice.invoice_id), {
      distributor_visibility: false,
      hidden_by: actor.uid,
      hidden_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `invoices/${invoice.invoice_id}`);
  }

  await addInvoiceEvent({
    invoice_id: invoice.invoice_id,
    distributor_id: invoice.distributor_id,
    retailer_id: invoice.retailer_id || '',
    event_type: 'HIDDEN_BY_DISTRIBUTOR',
    description: `Hidden from distributor dashboard by ${actor.email}. Original bill permanently retained for Admin and Retailer.`,
    actor_uid: actor.uid,
    actor_role: actor.role,
  });

  await writeAuditLog({
    action: 'DISTRIBUTOR_HIDE_INVOICE',
    entity_type: 'invoice',
    entity_id: invoice.invoice_id,
    actor_uid: actor.uid,
    actor_email: actor.email,
    actor_role: actor.role,
    details: `Distributor hid invoice ${invoice.invoice_number} (${invoice.invoice_id}). Permanent file & Firestore record preserved.`,
  });
}

// --- Admin Invoice Review, Correction & Controlled Deletion ---
export async function adminCorrectAndVerifyInvoice(
  invoice: Invoice,
  updates: {
    invoice_number: string;
    invoice_date: string;
    invoice_amount: number | null;
    retailer_id: string;
    retailer_name: string;
    manufacturer_id: string;
    manufacturer_name: string;
    processing_status: Invoice['processing_status'];
  },
  actor: UserProfile
): Promise<void> {
  const safeAmount =
    updates.invoice_amount === null || !Number.isFinite(Number(updates.invoice_amount))
      ? null
      : Number(updates.invoice_amount);
  try {
    await updateDoc(doc(db, 'invoices', invoice.invoice_id), {
      invoice_number: updates.invoice_number.trim().slice(0, 80),
      invoice_date: updates.invoice_date.trim().slice(0, 40),
      invoice_amount: safeAmount,
      retailer_id: updates.retailer_id,
      retailer_name: updates.retailer_name.slice(0, 200),
      manufacturer_id: updates.manufacturer_id,
      manufacturer_name: updates.manufacturer_name.slice(0, 200),
      processing_status: updates.processing_status,
      validation_errors:
        updates.processing_status === 'VERIFIED' || updates.processing_status === 'COMPLETED'
          ? []
          : invoice.validation_errors || [],
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `invoices/${invoice.invoice_id}`);
  }

  await addInvoiceEvent({
    invoice_id: invoice.invoice_id,
    distributor_id: invoice.distributor_id,
    retailer_id: updates.retailer_id,
    event_type: 'ADMIN_REVIEW_UPDATED',
    description: `Admin updated invoice details and set status to ${updates.processing_status}.`,
    actor_uid: actor.uid,
    actor_role: actor.role,
  });

  await writeAuditLog({
    action: 'ADMIN_CORRECT_INVOICE',
    entity_type: 'invoice',
    entity_id: invoice.invoice_id,
    actor_uid: actor.uid,
    actor_email: actor.email,
    actor_role: actor.role,
    details: `Admin updated invoice ${updates.invoice_number} -> status ${updates.processing_status}, retailer ${updates.retailer_name}.`,
  });
}

export async function adminDeleteInvoicePermanent(
  invoice: Invoice,
  reason: string,
  actor: UserProfile
): Promise<void> {
  await writeAuditLog({
    action: 'ADMIN_PERMANENT_DELETE_INVOICE',
    entity_type: 'invoice',
    entity_id: invoice.invoice_id,
    actor_uid: actor.uid,
    actor_email: actor.email,
    actor_role: actor.role,
    details: `Retention-policy deletion of invoice ${invoice.invoice_number} (SHA-256: ${invoice.file_hash.slice(0, 16)}). Reason: ${reason.slice(0, 200)}`,
  });

  try {
    await deleteDoc(doc(db, 'invoices', invoice.invoice_id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `invoices/${invoice.invoice_id}`);
  }
}

// --- WhatsApp Logs & Admin Retry ---
export async function listWhatsAppLogs(scope: {
  role: UserRole;
  entityId?: string;
}): Promise<WhatsAppLog[]> {
  if (scope.role !== 'admin') return [];
  try {
    const q = query(collection(db, 'whatsapp_logs'), limit(200));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as WhatsAppLog)
      .sort((a, b) => getMillis(b.created_at) - getMillis(a.created_at));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'whatsapp_logs');
  }
}

export async function adminSendOrRetryWhatsApp(params: {
  invoice: Invoice;
  retailer: Retailer;
  existingLog?: WhatsAppLog;
  settings?: SystemSetting | null;
  actor: UserProfile;
}): Promise<{ ok: boolean; status: string; error: string }> {
  const waResp = await dispatchWhatsAppInvoice({
    invoice_id: params.invoice.invoice_id,
    processing_status: params.invoice.processing_status,
    retailer_name: params.retailer.shop_name,
    retailer_mobile: params.retailer.mobile,
    distributor_name: params.invoice.distributor_name || params.invoice.distributor_id,
    invoice_number: params.invoice.invoice_number,
    invoice_amount: params.invoice.invoice_amount,
    invoice_date: params.invoice.invoice_date,
    previous_outstanding: params.invoice.previous_outstanding ?? null,
    verified_payments_applied: params.invoice.verified_payments_applied ?? 0,
    approved_adjustments_applied: params.invoice.approved_adjustments_applied ?? 0,
    total_pending_amount: params.invoice.total_pending_amount ?? null,
    reconciliation_required: Boolean(params.invoice.reconciliation_required),
    template_key_override: params.settings?.whatsapp_template_key,
    from_number_override: params.settings?.whatsapp_from_number,
    isRetry: Boolean(params.existingLog),
  });

  try {
    if (params.existingLog) {
      await updateDoc(doc(db, 'whatsapp_logs', params.existingLog.log_id), {
        status: waResp.status,
        zoho_message_id: (waResp.zoho_message_id || params.existingLog.zoho_message_id || '').slice(0, 160),
        zoho_request_id: (waResp.zoho_request_id || params.existingLog.zoho_request_id || '').slice(0, 160),
        error_message: (waResp.error || '').slice(0, 500),
        api_response: (waResp.api_response || '').slice(0, 980),
        attempt_count: (params.existingLog.attempt_count || 1) + 1,
        updated_at: serverTimestamp(),
      });
    } else {
      const logId = sanitizeId('wa');
      await setDoc(doc(db, 'whatsapp_logs', logId), {
        log_id: logId,
        invoice_id: params.invoice.invoice_id,
        distributor_id: params.invoice.distributor_id,
        retailer_id: params.retailer.retailer_id,
        recipient_phone: waResp.recipient_phone || '',
        template_key: (waResp.template_key || '').slice(0, 128),
        client_reference: params.invoice.invoice_id,
        zoho_message_id: (waResp.zoho_message_id || '').slice(0, 160),
        zoho_request_id: (waResp.zoho_request_id || '').slice(0, 160),
        status: waResp.status,
        error_message: (waResp.error || '').slice(0, 500),
        api_response: (waResp.api_response || '').slice(0, 980),
        attempt_count: 1,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    }

    await updateDoc(doc(db, 'invoices', params.invoice.invoice_id), {
      whatsapp_status: waResp.status,
      ...(waResp.message_preview ? { whatsapp_message_preview: waResp.message_preview.slice(0, 1980) } : {}),
      ...(waResp.api_response ? { whatsapp_api_response: waResp.api_response.slice(0, 980) } : {}),
      ...(waResp.ok
        ? { pipeline_stage: waResp.status === 'SENT' ? 'WHATSAPP_SENT' : 'WHATSAPP_QUEUED', last_error: '' }
        : { last_error: (waResp.error || '').slice(0, 480) }),
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `invoices/${params.invoice.invoice_id}`);
  }

  await writeAuditLog({
    action: params.existingLog ? 'RETRY_WHATSAPP' : 'SEND_WHATSAPP',
    entity_type: 'invoice',
    entity_id: params.invoice.invoice_id,
    actor_uid: params.actor.uid,
    actor_email: params.actor.email,
    actor_role: params.actor.role,
    details: `WhatsApp ${params.existingLog ? 'retry' : 'dispatch'} to ${params.retailer.mobile}: ${waResp.status} ${waResp.error || ''}`,
  });

  return { ok: waResp.ok, status: waResp.status, error: waResp.error };
}

// --- Payments (Test 18: Retailer submits confirmation; Admin verifies PAID) ---
export async function listPayments(scope: {
  role: UserRole;
  entityId?: string;
}): Promise<PaymentRecord[]> {
  try {
    let q = query(collection(db, 'payments'), limit(200));
    if (scope.role === 'retailer' && scope.entityId) {
      q = query(collection(db, 'payments'), where('retailer_id', '==', scope.entityId), limit(200));
    } else if (scope.role === 'distributor' && scope.entityId) {
      q = query(collection(db, 'payments'), where('distributor_id', '==', scope.entityId), limit(200));
    }
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as PaymentRecord)
      .sort((a, b) => getMillis(b.created_at) - getMillis(a.created_at));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'payments');
  }
}

export async function retailerSubmitPaymentConfirmation(params: {
  invoice: Invoice;
  amount: number;
  method: PaymentMethod;
  reference_number: string;
  notes?: string;
  actor: UserProfile;
}): Promise<void> {
  if (!params.invoice.retailer_id) {
    throw new Error('Invoice has no assigned retailer.');
  }
  const paymentId = sanitizeId('pay');
  try {
    await setDoc(doc(db, 'payments', paymentId), {
      payment_id: paymentId,
      invoice_id: params.invoice.invoice_id,
      distributor_id: params.invoice.distributor_id,
      retailer_id: params.invoice.retailer_id,
      amount: Number(params.amount),
      method: params.method,
      reference_number: params.reference_number.trim().slice(0, 120),
      status: 'SUBMITTED',
      submitted_by: params.actor.uid,
      notes: (params.notes || '').trim().slice(0, 400),
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    });

    if (params.invoice.payment_status === 'UNPAID') {
      await updateDoc(doc(db, 'invoices', params.invoice.invoice_id), {
        payment_status: 'PENDING_VERIFICATION',
        updated_at: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `payments/${paymentId}`);
  }

  await addInvoiceEvent({
    invoice_id: params.invoice.invoice_id,
    distributor_id: params.invoice.distributor_id,
    retailer_id: params.invoice.retailer_id,
    event_type: 'PAYMENT_CONFIRMATION_SUBMITTED',
    description: `Retailer submitted ${params.method} payment reference ${params.reference_number} for ₹${params.amount}. Pending Admin verification.`,
    actor_uid: params.actor.uid,
    actor_role: params.actor.role,
  });

  await writeAuditLog({
    action: 'RETAILER_SUBMIT_PAYMENT',
    entity_type: 'payment',
    entity_id: paymentId,
    actor_uid: params.actor.uid,
    actor_email: params.actor.email,
    actor_role: params.actor.role,
    details: `Submitted payment reference ${params.reference_number} (₹${params.amount}) for invoice ${params.invoice.invoice_number}`,
  });
}

export async function adminVerifyPaymentStatus(params: {
  invoice: Invoice;
  payment?: PaymentRecord;
  newInvoiceStatus: PaymentStatus;
  actor: UserProfile;
}): Promise<void> {
  try {
    await updateDoc(doc(db, 'invoices', params.invoice.invoice_id), {
      payment_status: params.newInvoiceStatus,
      updated_at: serverTimestamp(),
    });

    if (params.payment && params.payment.status !== 'VERIFIED') {
      await updateDoc(doc(db, 'payments', params.payment.payment_id), {
        status: params.newInvoiceStatus === 'PAID' || params.newInvoiceStatus === 'PARTIAL' ? 'VERIFIED' : 'REJECTED',
        verified_by: params.actor.uid,
        updated_at: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `invoices/${params.invoice.invoice_id}`);
  }

  await addInvoiceEvent({
    invoice_id: params.invoice.invoice_id,
    distributor_id: params.invoice.distributor_id,
    retailer_id: params.invoice.retailer_id || '',
    event_type: 'PAYMENT_STATUS_VERIFIED',
    description: `Authorized Admin verified payment status as ${params.newInvoiceStatus}.`,
    actor_uid: params.actor.uid,
    actor_role: params.actor.role,
  });

  await writeAuditLog({
    action: 'ADMIN_VERIFY_PAYMENT',
    entity_type: 'invoice',
    entity_id: params.invoice.invoice_id,
    actor_uid: params.actor.uid,
    actor_email: params.actor.email,
    actor_role: params.actor.role,
    details: `Confirmed payment_status=${params.newInvoiceStatus} for invoice ${params.invoice.invoice_number}`,
  });
}

// --- Platform Settings (Non-Secret Config) ---
export interface PublicPortalConfig {
  distributor_registration_enabled: boolean;
}

export async function getPublicPortalConfig(): Promise<PublicPortalConfig> {
  try {
    const snap = await getDoc(doc(db, 'system_settings', 'public_portal_config'));
    if (!snap.exists()) {
      return { distributor_registration_enabled: false };
    }
    const data = snap.data() as Partial<SystemSetting>;
    return {
      distributor_registration_enabled: Boolean(data.distributor_registration_enabled),
    };
  } catch {
    return { distributor_registration_enabled: false };
  }
}

export async function getPlatformSettings(): Promise<SystemSetting | null> {
  try {
    const snap = await getDoc(doc(db, 'system_settings', 'platform_config'));
    return snap.exists() ? (snap.data() as SystemSetting) : null;
  } catch {
    return null;
  }
}

export async function savePlatformSettings(
  input: Partial<Omit<SystemSetting, 'setting_id' | 'updated_by' | 'updated_at'>>,
  actor: UserProfile
): Promise<void> {
  const ref = doc(db, 'system_settings', 'platform_config');
  const payload: Record<string, unknown> = {
    setting_id: 'platform_config',
    updated_by: actor.uid,
    updated_at: serverTimestamp(),
  };

  if (input.zoho_agent_alias !== undefined) payload.zoho_agent_alias = (input.zoho_agent_alias || '52ca8721cdd52c64').slice(0, 128);
  if (input.whatsapp_from_number !== undefined) payload.whatsapp_from_number = (input.whatsapp_from_number || '').slice(0, 32);
  if (input.whatsapp_template_key !== undefined) payload.whatsapp_template_key = (input.whatsapp_template_key || '').slice(0, 160);
  if (input.whatsapp_template_body !== undefined) payload.whatsapp_template_body = (input.whatsapp_template_body || '').slice(0, 1500);
  if (input.auto_send_on_verify !== undefined) payload.auto_send_on_verify = Boolean(input.auto_send_on_verify);
  if (input.block_duplicate_whatsapp !== undefined) payload.block_duplicate_whatsapp = Boolean(input.block_duplicate_whatsapp);
  if (input.retention_days !== undefined) payload.retention_days = Math.min(3650, Math.max(30, Number(input.retention_days) || 2555));
  if (input.privacy_min_retailers !== undefined) payload.privacy_min_retailers = Math.min(1000, Math.max(3, Math.round(Number(input.privacy_min_retailers) || 10)));
  if (input.distributor_registration_enabled !== undefined) payload.distributor_registration_enabled = Boolean(input.distributor_registration_enabled);
  if (input.payment_instructions !== undefined) payload.payment_instructions = (input.payment_instructions || '').slice(0, 1000);
  if (input.upi_id !== undefined) payload.upi_id = String(input.upi_id || '').trim().slice(0, 128);
  if (input.upi_receiver_name !== undefined) payload.upi_receiver_name = String(input.upi_receiver_name || '').trim().slice(0, 160);
  if (input.upi_qr_storage_path !== undefined) payload.upi_qr_storage_path = String(input.upi_qr_storage_path || '').slice(0, 500);
  if (input.upi_qr_file_name !== undefined) payload.upi_qr_file_name = String(input.upi_qr_file_name || '').slice(0, 200);
  if (input.annual_subscription_price !== undefined) payload.annual_subscription_price = Math.min(1000000, Math.max(1, Number(input.annual_subscription_price) || 1999));
  if (input.free_trial_months !== undefined) payload.free_trial_months = Math.min(24, Math.max(1, Number(input.free_trial_months) || 3));
  if (input.subscription_grace_days !== undefined) payload.subscription_grace_days = Math.min(90, Math.max(0, Number(input.subscription_grace_days) || 0));
  if (input.renewal_reminder_enabled !== undefined) payload.renewal_reminder_enabled = Boolean(input.renewal_reminder_enabled);
  if (input.subscription_access_policy !== undefined) payload.subscription_access_policy = input.subscription_access_policy;

  const distributorRegEnabled =
    input.distributor_registration_enabled !== undefined
      ? Boolean(input.distributor_registration_enabled)
      : undefined;

  try {
    await setDoc(ref, payload, { merge: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'system_settings/platform_config');
  }

  // Sync non-secret public portal visibility flag when updated (zero PII / zero Zoho credentials)
  if (distributorRegEnabled !== undefined) {
    try {
      await setDoc(doc(db, 'system_settings', 'public_portal_config'), {
        setting_id: 'public_portal_config',
        distributor_registration_enabled: distributorRegEnabled,
        updated_by: actor.uid,
        updated_at: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'system_settings/public_portal_config');
    }
  }

  await writeAuditLog({
    action: 'UPDATE_SYSTEM_SETTINGS',
    entity_type: 'system_settings',
    entity_id: 'platform_config',
    actor_uid: actor.uid,
    actor_email: actor.email,
    actor_role: actor.role,
    details: `Updated platform settings (distributor_registration_enabled=${distributorRegEnabled}).`,
  });
}

// --- Excel (.xlsx) Invoice Export ---
export function exportInvoicesToExcel(invoices: Invoice[], fileName = 'retailpulse-invoices.xlsx'): void {
  const rows = invoices.map((inv) => ({
    'Invoice ID': inv.invoice_id,
    'Invoice Number': inv.invoice_number,
    'Invoice Date': inv.invoice_date,
    'Due Date': inv.due_date || inv.extracted_data?.due_date || '',
    Distributor: inv.distributor_name || inv.distributor_id,
    Retailer: inv.retailer_name || inv.retailer_id || 'Unmatched',
    Manufacturer: inv.manufacturer_name || inv.manufacturer_id || '',
    'Amount (INR)': inv.invoice_amount ?? 'Pending Extraction',
    'Previous Outstanding': inv.previous_outstanding ?? 'Not Reconciled',
    'Verified Payments Applied': inv.verified_payments_applied ?? 0,
    'Approved Adjustments': inv.approved_adjustments_applied ?? 0,
    'Total Pending Amount': inv.total_pending_amount ?? 'Not Reconciled',
    'Balance Status': inv.balance_status || (inv.reconciliation_required ? 'NOT_RECONCILED' : 'RECONCILED'),
    'Reconciliation Required': inv.reconciliation_required ? 'Yes' : 'No',
    'Retailer Match Method': inv.retailer_match_method || '',
    'Mapping ID': inv.mapping_id || '',
    'Taxable Value': inv.extracted_data?.taxable_value ?? '',
    CGST: inv.extracted_data?.cgst ?? '',
    SGST: inv.extracted_data?.sgst ?? '',
    IGST: inv.extracted_data?.igst ?? '',
    'Processing Status': inv.processing_status,
    'Pipeline Stage': inv.pipeline_stage || '',
    'WhatsApp Status': inv.whatsapp_status,
    'Payment Status': inv.payment_status,
    'Retry Count': inv.retry_count ?? 0,
    'Last Error': inv.last_error || '',
    'Distributor Visibility': inv.distributor_visibility ? 'Visible' : 'Hidden by Distributor',
    'Duplicate Flags': (inv.duplicate_flags || []).join('; '),
    'Fraud Alerts': (inv.fraud_alerts || []).join('; '),
    'SHA-256 Hash': inv.file_hash,
    'Original File Path': inv.original_file_path,
  }));

  const worksheet = XLSX.utils.json_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Invoices');
  XLSX.writeFile(workbook, fileName);
}

function getMillis(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'string') return Date.parse(ts) || 0;
  if (typeof ts === 'object' && ts !== null && 'toMillis' in ts && typeof (ts as { toMillis: () => number }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  if (typeof ts === 'object' && ts !== null && 'seconds' in ts) {
    return Number((ts as { seconds: number }).seconds) * 1000;
  }
  return 0;
}

export function formatFirestoreTimestamp(ts: unknown): string {
  const ms = getMillis(ts);
  if (!ms) return '—';
  return new Date(ms).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// --- Real-Time Platform Upgrade Subscriptions ---
export function subscribeDistributorWhatsAppLogs(
  distributorId: string,
  onData: (logs: WhatsAppLog[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'whatsapp_logs'),
    where('distributor_id', '==', distributorId),
    limit(250),
  );
  return onSnapshot(
    q,
    (snap) => {
      const rows = snap.docs
        .map((d) => d.data() as WhatsAppLog)
        .sort((a, b) => getMillis(b.updated_at || b.created_at) - getMillis(a.updated_at || a.created_at));
      onData(rows);
    },
    (err) => onError?.(err),
  );
}

export function subscribeAllWhatsAppLogs(
  onData: (logs: WhatsAppLog[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const q = query(collection(db, 'whatsapp_logs'), limit(400));
  return onSnapshot(
    q,
    (snap) => {
      const rows = snap.docs
        .map((d) => d.data() as WhatsAppLog)
        .sort((a, b) => getMillis(b.updated_at || b.created_at) - getMillis(a.updated_at || a.created_at));
      onData(rows);
    },
    (err) => onError?.(err),
  );
}

export function subscribeDistributorSubscription(
  distributorId: string,
  onData: (sub: DistributorSubscription | null) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  return onSnapshot(
    doc(db, 'distributor_subscriptions', distributorId),
    (snap) => onData(snap.exists() ? (snap.data() as DistributorSubscription) : null),
    (err) => onError?.(err),
  );
}

export function subscribeAllSubscriptions(
  onData: (subs: DistributorSubscription[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  return onSnapshot(
    query(collection(db, 'distributor_subscriptions'), limit(400)),
    (snap) => onData(snap.docs.map((d) => d.data() as DistributorSubscription)),
    (err) => onError?.(err),
  );
}

export function subscribeSubscriptionPayments(
  distributorId: string | null,
  onData: (payments: SubscriptionPayment[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const q = distributorId
    ? query(collection(db, 'subscription_payments'), where('distributor_id', '==', distributorId), limit(150))
    : query(collection(db, 'subscription_payments'), limit(400));
  return onSnapshot(
    q,
    (snap) => {
      const rows = snap.docs
        .map((d) => d.data() as SubscriptionPayment)
        .sort((a, b) => getMillis(b.submitted_at) - getMillis(a.submitted_at));
      onData(rows);
    },
    (err) => onError?.(err),
  );
}

export function subscribeDistributorFieldAgents(
  distributorId: string,
  onData: (agents: FieldAgent[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'field_agents'),
    where('distributor_id', '==', distributorId),
    limit(200),
  );
  return onSnapshot(
    q,
    (snap) => {
      const rows = snap.docs
        .map((d) => d.data() as FieldAgent)
        .sort((a, b) => getMillis(b.created_at) - getMillis(a.created_at));
      onData(rows);
    },
    (err) => onError?.(err),
  );
}

export function subscribeAllFieldAgents(
  onData: (agents: FieldAgent[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  return onSnapshot(
    query(collection(db, 'field_agents'), limit(400)),
    (snap) => {
      const rows = snap.docs
        .map((d) => d.data() as FieldAgent)
        .sort((a, b) => getMillis(b.created_at) - getMillis(a.created_at));
      onData(rows);
    },
    (err) => onError?.(err),
  );
}

export function subscribeFieldCollections(
  distributorId: string | null,
  onData: (cols: FieldCollection[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const q = distributorId
    ? query(collection(db, 'field_collections'), where('distributor_id', '==', distributorId), limit(300))
    : query(collection(db, 'field_collections'), limit(500));
  return onSnapshot(
    q,
    (snap) => {
      const rows = snap.docs
        .map((d) => d.data() as FieldCollection)
        .sort((a, b) => getMillis(b.submitted_at) - getMillis(a.submitted_at));
      onData(rows);
    },
    (err) => onError?.(err),
  );
}

export function subscribeAgentCollections(
  agentId: string,
  onData: (cols: FieldCollection[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const q = query(collection(db, 'field_collections'), where('agent_id', '==', agentId), limit(250));
  return onSnapshot(
    q,
    (snap) => {
      const rows = snap.docs
        .map((d) => d.data() as FieldCollection)
        .sort((a, b) => getMillis(b.submitted_at) - getMillis(a.submitted_at));
      onData(rows);
    },
    (err) => onError?.(err),
  );
}

export async function getFieldAgentProfile(agentId: string): Promise<FieldAgent | null> {
  const snap = await getDoc(doc(db, 'field_agents', agentId));
  return snap.exists() ? (snap.data() as FieldAgent) : null;
}

export async function getFieldAgentRetailers(distributorId: string): Promise<Retailer[]> {
  const snap = await getDocs(
    query(collection(db, 'retailers'), where('assigned_distributor_id', '==', distributorId), limit(300)),
  );
  return snap.docs.map((d) => d.data() as Retailer);
}

export function subscribeDistributorRetailerMappings(
  distributorId: string,
  onData: (rows: DistributorRetailerMapping[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'distributor_retailer_mapping'),
    where('distributor_id', '==', distributorId),
    limit(400),
  );
  return onSnapshot(
    q,
    (snap) => onData(snap.docs.map((d) => d.data() as DistributorRetailerMapping)),
    (err) => onError?.(err),
  );
}

export function subscribeDistributorFieldAgentAssignments(
  distributorId: string,
  onData: (rows: import('../types/domain').FieldAgentRetailerAssignment[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'field_agent_retailer_assignments'),
    where('distributorId', '==', distributorId),
    limit(500),
  );
  return onSnapshot(
    q,
    (snap) =>
      onData(snap.docs.map((d) => d.data() as import('../types/domain').FieldAgentRetailerAssignment)),
    (err) => onError?.(err),
  );
}

export function exportMappedRetailersToExcel(
  items: Array<{
    mapping: DistributorRetailerMapping;
    retailer: {
      retailer_id: string;
      shop_name: string;
      gstin: string;
      mobile?: string;
      address?: string;
      city: string | null;
      district: string | null;
      state: string | null;
      pincode: string;
      registration_status: string;
      is_provisional: boolean;
      status: string;
    } | null;
    outstanding_balance?: number;
    assigned_agent?: { name: string; status: string } | null;
  }>,
  fileName = 'retailpulse-my-retailers.xlsx',
): void {
  const rows = items.map(({ mapping: m, retailer: r, outstanding_balance, assigned_agent }) => ({
    'Retailer ID': m.retailer_id,
    'Shop Name': r?.shop_name || m.retailer_name || '',
    GSTIN: r?.gstin || m.retailer_gstin || '',
    Mobile: r?.mobile || '',
    Address: r?.address || '',
    City: r?.city || '',
    District: r?.district || '',
    State: r?.state || '',
    PIN: r?.pincode || '',
    'Total Invoices': m.total_invoice_count || 0,
    'Latest Invoice Date': m.last_invoice_date || '',
    'Total Business (INR)': m.total_invoice_value || 0,
    'Outstanding Balance (INR)': outstanding_balance ?? 0,
    'Assigned Field Agent': assigned_agent ? `${assigned_agent.name} (${assigned_agent.status})` : 'Unassigned',
    Status: r?.registration_status || m.relationship_status || '',
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'My Retailers');
  XLSX.writeFile(wb, fileName);
}

export async function updateFieldAgentStatus(
  agentId: string,
  status: AccountStatus,
  actor: UserProfile,
): Promise<void> {
  await updateDoc(doc(db, 'field_agents', agentId), {
    status,
    updated_at: serverTimestamp(),
  });
  await updateDoc(doc(db, 'email_role_bindings', agentId), {
    status,
    updated_at: serverTimestamp(),
  }).catch(() => {});
  await writeAuditLog({
    action: 'FIELD_AGENT_STATUS_UPDATED',
    entity_type: 'field_agents',
    entity_id: agentId,
    actor_uid: actor.uid,
    actor_email: actor.email,
    actor_role: actor.role,
    details: `Changed field agent ${agentId} status to ${status}.`,
  });
}

export async function updateFieldAgentAreas(
  agentId: string,
  assignedAreas: string[],
  actor: UserProfile,
): Promise<void> {
  await updateDoc(doc(db, 'field_agents', agentId), {
    assigned_areas: assignedAreas.slice(0, 40),
    updated_at: serverTimestamp(),
  });
  await writeAuditLog({
    action: 'FIELD_AGENT_AREAS_UPDATED',
    entity_type: 'field_agents',
    entity_id: agentId,
    actor_uid: actor.uid,
    actor_email: actor.email,
    actor_role: actor.role,
    details: `Updated assigned areas for ${agentId}.`,
  });
}

export function exportFieldCollectionsToExcel(
  collections: FieldCollection[],
  fileName = 'retailpulse-field-collections.xlsx',
): void {
  const rows = collections.map((c) => ({
    'Collection ID': c.collection_id,
    Date: c.collection_date,
    Distributor: c.distributor_name || c.distributor_id,
    Agent: c.agent_name || c.agent_id,
    Retailer: c.retailer_name || c.retailer_id,
    'Amount (INR)': c.amount,
    Mode: c.payment_mode,
    Reference: c.transaction_reference || '',
    Status: c.status,
    'Ledger Payment ID': c.ledger_payment_id || '',
    Notes: c.notes || '',
    'Rejection Reason': c.rejection_reason || '',
    'Submitted At': formatFirestoreTimestamp(c.submitted_at),
    'Verified At': formatFirestoreTimestamp(c.verified_at),
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Field Collections');
  XLSX.writeFile(wb, fileName);
}

export function exportAdminFinancialReportExcel(params: {
  subscriptions: DistributorSubscription[];
  subscriptionPayments: SubscriptionPayment[];
  collections: FieldCollection[];
  fileName?: string;
}): void {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      params.subscriptions.map((s) => ({
        'Distributor ID': s.distributor_id,
        Plan: s.plan_name,
        Status: s.status,
        'Amount (INR)': s.amount,
        'Trial Start': s.trial_start_at,
        'Trial End': s.trial_end_at,
        'Subscription Start': s.subscription_start_at || '',
        'Subscription End': s.subscription_end_at || '',
        'Adjustment Reason': s.adjustment_reason || '',
      })),
    ),
    'Subscriptions',
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      params.subscriptionPayments.map((p) => ({
        'Payment ID': p.payment_id,
        Distributor: p.distributor_name || p.distributor_id,
        'Amount (INR)': p.amount,
        'UPI Reference (UTR)': p.upi_reference,
        Status: p.status,
        Receipt: p.receipt_number || '',
        'Submitted At': formatFirestoreTimestamp(p.submitted_at),
        'Verified At': formatFirestoreTimestamp(p.verified_at),
        'Rejection Reason': p.rejection_reason || '',
      })),
    ),
    'UPI Payments',
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      params.collections.map((c) => ({
        'Collection ID': c.collection_id,
        Date: c.collection_date,
        Distributor: c.distributor_name || c.distributor_id,
        Agent: c.agent_name || c.agent_id,
        Retailer: c.retailer_name || c.retailer_id,
        'Amount (INR)': c.amount,
        Mode: c.payment_mode,
        Status: c.status,
        'Ledger Payment ID': c.ledger_payment_id || '',
      })),
    ),
    'Collections',
  );
  XLSX.writeFile(wb, params.fileName || 'retailpulse-financial-report.xlsx');
}

export function downloadSubscriptionReceiptHtml(payment: SubscriptionPayment): void {
  const esc = (v: unknown) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>Receipt ${esc(payment.receipt_number || payment.payment_id)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; margin: 40px; }
  .card { max-width: 680px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; padding: 32px; }
  .row { display: flex; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid #f1f5f9; font-size: 14px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .muted { color: #64748b; font-size: 13px; }
  .badge { display: inline-block; padding: 4px 10px; border-radius: 6px; font-size: 12px; font-weight: 600; background: #ecfdf5; color: #065f46; }
  .total { font-size: 22px; font-weight: 700; margin-top: 20px; }
</style>
</head>
<body>
  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:24px;">
      <div>
        <h1>RetailPulse AI — Subscription Receipt</h1>
        <div class="muted">Annual Distributor Platform Plan (12 Months)</div>
      </div>
      <span class="badge">${esc(payment.status)}</span>
    </div>
    <div class="row"><span>Receipt Number</span><strong>${esc(payment.receipt_number || 'Pending')}</strong></div>
    <div class="row"><span>Payment ID</span><span>${esc(payment.payment_id)}</span></div>
    <div class="row"><span>Distributor</span><span>${esc(payment.distributor_name || payment.distributor_id)}</span></div>
    <div class="row"><span>Payment Mode</span><span>UPI (${esc(payment.upi_id_used || 'bansal.aditiya@ybl')})</span></div>
    <div class="row"><span>UTR / Reference</span><strong>${esc(payment.upi_reference)}</strong></div>
    <div class="row"><span>Submitted At</span><span>${esc(formatFirestoreTimestamp(payment.submitted_at))}</span></div>
    <div class="row"><span>Verified At</span><span>${esc(formatFirestoreTimestamp(payment.verified_at))}</span></div>
    <div class="total">Total Paid: ₹${Number(payment.amount || 0).toLocaleString('en-IN')}</div>
    <p class="muted" style="margin-top:24px;">This receipt is electronically generated upon Admin verification in RetailPulse AI.</p>
  </div>
</body>
</html>`;
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `receipt-${payment.receipt_number || payment.payment_id}.html`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function exportRetailerOutstandingToExcel(
  rows: import('../utils/accountsReceivable').RetailerARSummary[],
  fileName = 'retailer-outstanding-report.xlsx',
): void {
  const wb = XLSX.utils.book_new();
  const sheetData = rows.map((r) => ({
    'Retailer ID': r.retailer_code || r.retailer_id,
    'Shop Name': r.shop_name,
    Mobile: r.mobile || '',
    District: r.district || r.city || '',
    'Total Invoices': r.total_invoices,
    'Total Billed (INR)': r.total_billed,
    'Total Paid (INR)': r.total_paid,
    'Total Outstanding (INR)': r.total_outstanding,
    'Overdue Amount (INR)': r.overdue_amount,
    'Unallocated Credit (INR)': r.unallocated_credit,
    'Last Invoice Date': r.last_invoice_date || '',
    'Last Payment Date': r.last_payment_date || '',
    'Assigned Field Agent': r.assigned_agent_name || 'Unassigned',
    'Payment Status': r.payment_status,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetData), 'Retailer Outstanding');
  XLSX.writeFile(wb, fileName);
}

export function exportRetailerStatementToExcel(
  statement: import('../utils/accountsReceivable').RetailerCompleteStatement,
  fileName?: string,
): void {
  const wb = XLSX.utils.book_new();
  const s = statement.summary;
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      {
        'Retailer ID': s.retailer_code || s.retailer_id,
        'Shop Name': s.shop_name,
        GSTIN: s.gstin || '',
        Mobile: s.mobile || '',
        District: s.district || s.city || '',
        'Assigned Agent': s.assigned_agent_name || 'Unassigned',
        'Total Billed (INR)': s.total_billed,
        'Total Paid (INR)': s.total_paid,
        'Total Adjustments (INR)': s.total_adjustments,
        'Total Outstanding (INR)': s.total_outstanding,
        'Overdue Amount (INR)': s.overdue_amount,
        'Unallocated Credit (INR)': s.unallocated_credit,
        'Payment Status': s.payment_status,
      },
    ]),
    'Account Summary',
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      statement.invoices.map((inv) => ({
        'Invoice Number': inv.invoice_number,
        'Invoice Date': inv.invoice_date || '',
        'Due Date': inv.due_date || '',
        'Original Amount (INR)': inv.original_amount,
        'Credit Adjustments (INR)': inv.credit_adjustments_amount,
        'Paid Against Bill (INR)': inv.paid_amount,
        'Remaining Balance (INR)': inv.remaining_balance,
        Status: inv.ar_status,
        'Days Overdue': inv.days_overdue,
      })),
    ),
    'Invoice Statement',
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      statement.payments.map((p) => ({
        'Receipt / Payment ID': p.receipt_number || p.payment_id,
        'Payment Date': p.payment_date || '',
        'Amount (INR)': p.amount,
        Mode: p.method,
        Reference: p.reference_number,
        'Allocated (INR)': p.allocated_amount,
        'Unallocated (INR)': p.unallocated_amount,
        'Allocation Status': p.allocation_status,
        'Field Agent': p.agent_name || '',
        'Allocated Bills': p.allocations
          .map((a) => `${a.invoice_number || a.invoice_id}: ₹${a.allocated_amount.toFixed(2)}`)
          .join('; '),
      })),
    ),
    'Payment History',
  );
  const safeName = (s.shop_name || s.retailer_id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  XLSX.writeFile(wb, fileName || `statement-${safeName}.xlsx`);
}

export function downloadPaymentReceiptHtml(params: {
  payment: import('../utils/accountsReceivable').PaymentAllocationBreakdownItem;
  retailerName: string;
  retailerCode?: string | null;
  distributorName?: string;
}): void {
  const esc = (v: unknown) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const { payment, retailerName, retailerCode, distributorName } = params;
  const allocRows =
    payment.allocations.length > 0
      ? payment.allocations
          .map(
            (a) =>
              `<tr><td style="padding:8px;border-bottom:1px solid #f1f5f9;">${esc(a.invoice_number || a.invoice_id)}</td><td style="padding:8px;border-bottom:1px solid #f1f5f9;text-align:right;">₹${Number(a.allocated_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td></tr>`,
          )
          .join('')
      : `<tr><td colspan="2" style="padding:8px;color:#64748b;">Recorded as Unallocated / On-Account Advance</td></tr>`;

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>Payment Receipt ${esc(payment.receipt_number || payment.payment_id)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; margin: 40px; }
  .card { max-width: 680px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; padding: 32px; }
  .row { display: flex; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid #f1f5f9; font-size: 14px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .muted { color: #64748b; font-size: 13px; }
  .total { font-size: 22px; font-weight: 700; margin-top: 20px; }
  table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
  th { text-align: left; padding: 8px; background: #f8fafc; border-bottom: 1px solid #e2e8f0; color: #475569; }
</style>
</head>
<body>
  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:24px;">
      <div>
        <h1>${esc(distributorName || 'RetailPulse AI')} — Payment Receipt</h1>
        <div class="muted">Verified Accounts Receivable Settlement</div>
      </div>
      <strong>${esc(payment.receipt_number || payment.payment_id)}</strong>
    </div>
    <div class="row"><span>Retailer</span><strong>${esc(retailerName)} ${retailerCode ? `(${esc(retailerCode)})` : ''}</strong></div>
    <div class="row"><span>Payment Date</span><span>${esc(payment.payment_date || '—')}</span></div>
    <div class="row"><span>Payment Mode</span><span>${esc(payment.method)}</span></div>
    <div class="row"><span>Reference / UTR</span><strong>${esc(payment.reference_number)}</strong></div>
    ${payment.agent_name ? `<div class="row"><span>Collected By Agent</span><span>${esc(payment.agent_name)}</span></div>` : ''}
    <div class="row"><span>Allocation Status</span><span>${esc(payment.allocation_status)}</span></div>
    <h3 style="font-size:14px;margin:20px 0 6px;">Bill-Wise Allocation</h3>
    <table>
      <thead><tr><th>Invoice Number</th><th style="text-align:right;">Allocated Amount</th></tr></thead>
      <tbody>${allocRows}</tbody>
    </table>
    ${payment.unallocated_amount > 0.01 ? `<div class="row" style="margin-top:8px;"><span>Unallocated / Advance Balance</span><strong>₹${payment.unallocated_amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</strong></div>` : ''}
    <div class="total">Total Received: ₹${Number(payment.amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div>
    ${payment.notes ? `<p class="muted" style="margin-top:16px;">Notes: ${esc(payment.notes)}</p>` : ''}
  </div>
</body>
</html>`;
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `payment-receipt-${payment.receipt_number || payment.payment_id}.html`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// --- Real-Time Territory & Invoice Collection Assignment Subscriptions ---
export function subscribeDistributorTerritories(
  distributorId: string,
  onData: (items: import('../types/domain').DistributorAgentTerritory[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'distributor_agent_territories'),
    where('distributorId', '==', distributorId),
    limit(300),
  );
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => d.data() as import('../types/domain').DistributorAgentTerritory));
    },
    (err) => {
      onError?.(err);
    },
  );
}

export function subscribeDistributorInvoiceAssignments(
  distributorId: string,
  onData: (items: import('../types/domain').InvoiceCollectionAssignment[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'invoice_collection_assignments'),
    where('distributorId', '==', distributorId),
    limit(500),
  );
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => d.data() as import('../types/domain').InvoiceCollectionAssignment));
    },
    (err) => {
      onError?.(err);
    },
  );
}

export function subscribeFieldAgentInvoiceAssignments(
  agentId: string,
  onData: (items: import('../types/domain').InvoiceCollectionAssignment[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'invoice_collection_assignments'),
    where('fieldAgentId', '==', agentId),
    limit(500),
  );
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => d.data() as import('../types/domain').InvoiceCollectionAssignment));
    },
    (err) => {
      onError?.(err);
    },
  );
}

export function exportCollectionControlCentreToExcel(
  report: import('../utils/territoryCollectionEngine').CollectionControlCentreReport,
  collections: import('../types/domain').FieldCollection[],
  fileName?: string,
): void {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      report.agent_wise.map((a) => ({
        'Agent Name': a.agent_name,
        Status: a.status,
        Territories: a.territories_label,
        'Assigned Retailers': a.assigned_retailers,
        'Visited': a.retailers_visited,
        'Not Visited': a.retailers_not_visited,
        'Assigned Invoices': a.assigned_invoice_count,
        'Outstanding Assigned (INR)': a.total_outstanding_assigned,
        'Submitted (INR)': a.amount_submitted,
        'Pending Approval (INR)': a.amount_pending_approval,
        'Approved (INR)': a.amount_approved,
        'Rejected (INR)': a.amount_rejected,
        'Collection Efficiency (%)': a.collection_efficiency_pct,
      })),
    ),
    'Agent Performance',
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      report.invoice_wise.map((i) => ({
        'Invoice Number': i.invoice_number,
        'Invoice Date': i.invoice_date,
        'Due Date': i.due_date || '',
        'Age (Days)': i.age_days,
        Retailer: i.retailer_name,
        District: i.retailer_district,
        PIN: i.retailer_pincode,
        'Assigned Agent': i.assigned_agent_name || 'Unassigned',
        'Invoice Amount (INR)': i.invoice_amount,
        'Paid (INR)': i.paid_amount,
        'Outstanding (INR)': i.outstanding_amount,
        'Pending Submission (INR)': i.pending_agent_submission,
        'Collection Status': i.collection_status,
        'AR Status': i.ar_status,
      })),
    ),
    'Invoice-Wise Collection',
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      report.retailer_wise.map((r) => ({
        'Retailer ID': r.retailer_id,
        'Shop Name': r.retailer_name,
        Mobile: r.mobile,
        District: r.district,
        City: r.city,
        PIN: r.pincode,
        'Total Billed (INR)': r.total_billed,
        'Total Paid (INR)': r.total_paid,
        'Outstanding (INR)': r.total_outstanding,
        'Overdue (INR)': r.overdue_amount,
        'Open Invoices': r.open_invoice_count,
        'Assigned Agent': r.assigned_agent_name || 'Unassigned',
        'Assignment Source': r.assignment_source || '',
      })),
    ),
    'Retailer Outstanding',
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      report.area_wise.map((ar) => ({
        District: ar.district,
        'Area / PIN': ar.area_or_pincode,
        'Assigned Agent': ar.assigned_agent_name,
        'Retailer Count': ar.retailer_count,
        'Total Outstanding (INR)': ar.total_outstanding,
        'Approved Collected (INR)': ar.total_collected_approved,
        'Pending Approval (INR)': ar.pending_collections,
      })),
    ),
    'Area-Wise Report',
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      collections.map((c) => ({
        'Collection ID': c.collection_id,
        Date: c.collection_date,
        Agent: c.agent_name || c.agent_id,
        Retailer: c.retailer_name || c.retailer_id,
        'Amount (INR)': c.amount,
        Mode: c.payment_mode,
        Reference: c.transaction_reference || '',
        Status: c.status,
        'Correction / Rejection Note': c.correction_note || c.rejection_reason || '',
        'Ledger Payment ID': c.ledger_payment_id || '',
      })),
    ),
    'Approval Queue',
  );
  XLSX.writeFile(
    wb,
    fileName || `collection-control-centre-${new Date().toISOString().slice(0, 10)}.xlsx`,
  );
}



