import * as admin from 'firebase-admin';
import { onCall, HttpsError, CallableRequest } from 'firebase-functions/v2/https';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { defineSecret, defineString } from 'firebase-functions/params';
import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';

admin.initializeApp();

const DATABASE_ID = 'ai-studio-c6deeda0-a786-4da7-82b8-2453878a21a2';
const db = admin.firestore();
db.settings({ databaseId: DATABASE_ID });
const bucket = admin.storage().bucket();

// Google Cloud Secret Manager / Firebase Secret Parameters
const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');
const ZOHO_API_KEY = defineSecret('ZOHO_API_KEY');
const ZOHO_AGENT_ALIAS = defineString('ZOHO_AGENT_ALIAS', { default: '52ca8721cdd52c64' });
const WHATSAPP_FROM_NUMBER = defineString('WHATSAPP_FROM_NUMBER');
const WHATSAPP_TEMPLATE_KEY = defineString('WHATSAPP_TEMPLATE_KEY');
const APP_URL = defineString('APP_URL');

const BOOTSTRAP_ADMIN_EMAIL = 'houseofnari797@gmail.com';
const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

interface AuthContextUser {
  uid: string;
  email: string;
  role: 'admin' | 'distributor' | 'retailer';
  entity_id: string;
}

function normalizeIndianPhone(phone: string | undefined | null): string {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `+91${digits.slice(1)}`;
  return phone.trim();
}

function normalizeTextKey(val: string | undefined | null): string {
  return (val || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

async function verifyCaller(req: CallableRequest): Promise<AuthContextUser> {
  if (!req.auth || !req.auth.token.email_verified || !req.auth.token.email) {
    throw new HttpsError('unauthenticated', 'Verified Firebase Authentication session required.');
  }
  const uid = req.auth.uid;
  const email = String(req.auth.token.email).toLowerCase();
  const snap = await db.collection('users').doc(uid).get();

  if (snap.exists) {
    const data = snap.data()!;
    if (data.status !== 'active') {
      throw new HttpsError('permission-denied', 'Account is disabled.');
    }
    return {
      uid,
      email,
      role: data.role,
      entity_id: String(data.entity_id || ''),
    };
  }

  if (email === BOOTSTRAP_ADMIN_EMAIL) {
    return { uid, email, role: 'admin', entity_id: 'admin_root' };
  }
  throw new HttpsError('permission-denied', 'No active RetailPulse AI role assigned to this account.');
}

async function writeAudit(
  action: string,
  entityType: string,
  entityId: string,
  caller: AuthContextUser,
  details: string
): Promise<void> {
  const auditId = `aud_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  await db.collection('audit_logs').doc(auditId).set({
    audit_id: auditId,
    action,
    entity_type: entityType,
    entity_id: entityId,
    actor_uid: caller.uid,
    actor_email: caller.email,
    actor_role: caller.role,
    details: details.slice(0, 600),
    created_at: admin.firestore.FieldValue.serverTimestamp(),
  });
}

async function writeInvoiceEvent(params: {
  invoice_id: string;
  distributor_id: string;
  retailer_id?: string;
  event_type: string;
  description: string;
  actor_uid: string;
  actor_role: string;
}): Promise<void> {
  const eventId = `evt_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  await db.collection('invoice_events').doc(eventId).set({
    event_id: eventId,
    invoice_id: params.invoice_id,
    distributor_id: params.distributor_id,
    retailer_id: params.retailer_id || '',
    event_type: params.event_type.slice(0, 80),
    description: params.description.slice(0, 500),
    actor_uid: params.actor_uid,
    actor_role: params.actor_role,
    created_at: admin.firestore.FieldValue.serverTimestamp(),
  });
}

function buildWhatsAppMessage(params: {
  retailerName: string;
  distributorName: string;
  invoiceNumber: string;
  invoiceDate: string;
  invoiceAmount: number;
  previousOutstanding: number | null;
  paymentsAdjusted: number;
  totalPendingAmount: number | null;
  reconciliationRequired: boolean;
  secureBillLink: string;
  paymentLink: string;
}) {
  const fmt = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
  if (
    !params.reconciliationRequired &&
    params.previousOutstanding !== null &&
    params.totalPendingAmount !== null
  ) {
    const messageText = [
      `Dear ${params.retailerName || 'Retailer'},`,
      '',
      'A new bill has been received from your distributor.',
      '',
      `Distributor: ${params.distributorName}`,
      `Invoice Number: ${params.invoiceNumber}`,
      `Invoice Amount: ${fmt(params.invoiceAmount)}`,
      `Previous Outstanding: ${fmt(params.previousOutstanding)}`,
      `Payments Adjusted: ${fmt(params.paymentsAdjusted)}`,
      `Total Pending Amount: ${fmt(params.totalPendingAmount)}`,
      '',
      'Please review your bill and arrange payment.',
      '',
      `View Original Bill: ${params.secureBillLink}`,
      '',
      'RetailPulse AI',
    ].join('\n');

    return {
      messageText,
      mergeInfo: {
        retailer_name: params.retailerName || 'Retailer',
        distributor_name: params.distributorName,
        invoice_number: params.invoiceNumber,
        invoice_date: params.invoiceDate,
        invoice_amount: fmt(params.invoiceAmount),
        previous_outstanding: fmt(params.previousOutstanding),
        payments_adjusted: fmt(params.paymentsAdjusted),
        total_pending_amount: fmt(params.totalPendingAmount),
        invoice_link: params.secureBillLink,
        payment_link: params.paymentLink,
      },
    };
  }

  const messageText = [
    `Dear ${params.retailerName || 'Retailer'},`,
    '',
    'A new bill has been received from your distributor.',
    '',
    `Distributor: ${params.distributorName}`,
    `Invoice Number: ${params.invoiceNumber}`,
    `Invoice Amount: ${fmt(params.invoiceAmount)}`,
    '',
    'Please review your bill in the RetailPulse AI Retailer Portal.',
    '',
    `View Original Bill: ${params.secureBillLink}`,
    '',
    'RetailPulse AI',
  ].join('\n');

  return {
    messageText,
    mergeInfo: {
      retailer_name: params.retailerName || 'Retailer',
      distributor_name: params.distributorName,
      invoice_number: params.invoiceNumber,
      invoice_date: params.invoiceDate,
      invoice_amount: fmt(params.invoiceAmount),
      previous_outstanding: 'Pending Reconciliation',
      payments_adjusted: fmt(params.paymentsAdjusted),
      total_pending_amount: 'Pending Reconciliation',
      invoice_link: params.secureBillLink,
      payment_link: params.paymentLink,
    },
  };
}

// 1. createUser (Admin-only account provisioning)
export const createUser = onCall(async (req) => {
  const caller = await verifyCaller(req);
  if (caller.role !== 'admin') {
    throw new HttpsError('permission-denied', 'Only administrators can create accounts.');
  }
  const { email, password, display_name, role, entity_id, phone } = req.data as Record<string, string>;
  if (!email || !role || !['admin', 'distributor', 'retailer'].includes(role)) {
    throw new HttpsError('invalid-argument', 'Valid email and role are required.');
  }
  const normalizedEmail = email.trim().toLowerCase();
  let authUser: admin.auth.UserRecord;
  try {
    authUser = await admin.auth().getUserByEmail(normalizedEmail);
  } catch {
    authUser = await admin.auth().createUser({
      email: normalizedEmail,
      password: password || undefined,
      displayName: display_name || normalizedEmail,
      emailVerified: true,
    });
  }

  const now = admin.firestore.FieldValue.serverTimestamp();
  await db.collection('users').doc(authUser.uid).set({
    uid: authUser.uid,
    email: normalizedEmail,
    display_name: display_name || normalizedEmail,
    role,
    entity_id: entity_id || '',
    phone: phone || '',
    status: 'active',
    created_at: now,
    updated_at: now,
  });

  await writeAudit('CREATE_USER', 'user', authUser.uid, caller, `Provisioned ${role} account for ${normalizedEmail}`);
  return { uid: authUser.uid, email: normalizedEmail, role };
});

// 2. uploadInvoice (Simple Distributor Upload Only -> triggers automatic backend processing)
export const uploadInvoice = onCall(async (req) => {
  const caller = await verifyCaller(req);
  if (caller.role !== 'distributor' && caller.role !== 'admin') {
    throw new HttpsError('permission-denied', 'Only distributors or admins can upload invoices.');
  }
  const { fileBase64, fileName, mimeType, distributor_id } = req.data as Record<string, string>;
  const targetDistributorId = caller.role === 'admin' ? distributor_id : caller.entity_id;
  if (!fileBase64 || !fileName || !targetDistributorId) {
    throw new HttpsError('invalid-argument', 'fileBase64, fileName, and distributor_id are required.');
  }

  const buffer = Buffer.from(fileBase64, 'base64');
  const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');
  const invoiceId = `inv_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  const storagePath = `invoices/${targetDistributorId}/${invoiceId}/${safeName}`;

  await bucket.file(storagePath).save(buffer, {
    contentType: mimeType || 'application/pdf',
    metadata: { metadata: { invoiceId, distributorId: targetDistributorId, fileHash } },
  });

  const distSnap = await db.collection('distributors').doc(targetDistributorId).get();
  const distName = distSnap.exists ? String(distSnap.data()?.name || targetDistributorId) : targetDistributorId;

  const now = admin.firestore.FieldValue.serverTimestamp();
  await db.collection('invoices').doc(invoiceId).set({
    invoice_id: invoiceId,
    distributor_id: targetDistributorId,
    distributor_name: distName.slice(0, 200),
    retailer_id: '',
    retailer_name: '',
    manufacturer_id: '',
    manufacturer_name: '',
    invoice_number: `PENDING-${invoiceId.slice(-6).toUpperCase()}`,
    invoice_date: new Date().toISOString().slice(0, 10),
    invoice_amount: null,
    total_pending_amount: null,
    balance_status: 'NOT_RECONCILED',
    reconciliation_required: true,
    original_file_path: storagePath,
    original_file_name: safeName,
    original_file_mime: mimeType || 'application/pdf',
    file_hash: fileHash,
    processing_status: 'UPLOADED',
    pipeline_stage: 'UPLOADED',
    whatsapp_status: 'NOT_SENT',
    payment_status: 'PENDING_EXTRACTION',
    distributor_visibility: true,
    retry_count: 0,
    last_error: '',
    created_at: now,
    updated_at: now,
    created_by: caller.uid,
  });

  await writeInvoiceEvent({
    invoice_id: invoiceId,
    distributor_id: targetDistributorId,
    event_type: 'UPLOAD_RECEIVED',
    description: `Original file "${safeName}" archived permanently (SHA-256: ${fileHash.slice(0, 16)}...).`,
    actor_uid: caller.uid,
    actor_role: caller.role,
  });

  await writeAudit('UPLOAD_INVOICE', 'invoice', invoiceId, caller, `Uploaded original invoice ${safeName}`);
  return { invoice_id: invoiceId, message: 'Invoice uploaded successfully' };
});

// 3. processInvoice (Automatic Invisible Backend AI Processing on Invoice Upload)
export const processInvoice = onDocumentCreated(
  { document: 'invoices/{invoiceId}', database: DATABASE_ID, secrets: [GEMINI_API_KEY, ZOHO_API_KEY] },
  async (event) => {
    const snap = event.data;
    if (!snap) return;
    const invoice = snap.data();
    const invoiceId = snap.id;
    if (invoice.processing_status !== 'UPLOADED') return;

    const now = () => admin.firestore.FieldValue.serverTimestamp();

    try {
      await snap.ref.update({
        processing_status: 'PROCESSING',
        pipeline_stage: 'AI_EXTRACTION_STARTED',
        updated_at: now(),
      });

      await writeInvoiceEvent({
        invoice_id: invoiceId,
        distributor_id: invoice.distributor_id,
        event_type: 'AI_EXTRACTION_STARTED',
        description: 'Backend Gemini AI extraction started automatically.',
        actor_uid: 'system_backend',
        actor_role: 'admin',
      });

      // Download unmodified original document from Firebase Storage
      const [buffer] = await bucket.file(invoice.original_file_path).download();
      const mimeType = String(invoice.original_file_mime || 'application/pdf');
      const isPdf = mimeType.includes('pdf') || String(invoice.original_file_path).toLowerCase().endsWith('.pdf');

      const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
      const prompt = [
        'Extract all Indian GST / Tally invoice fields as strict JSON with keys:',
        'invoice_number, invoice_date (YYYY-MM-DD), distributor_name, distributor_gstin,',
        'manufacturer_name, manufacturer_gstin, retailer_name, retailer_gstin, retailer_mobile,',
        'retailer_address, taxable_value (number), cgst (number), sgst (number), igst (number),',
        'total_invoice_amount (number), previous_outstanding (number or null — ONLY if explicitly printed on the bill, NEVER invent or default to 0),',
        'payment_terms, due_date (YYYY-MM-DD or empty), confidence_score (0-1),',
        'line_items (array of { product_name, sku_or_hsn, quantity, unit_price, discount, taxable_value, cgst, sgst, igst }).',
      ].join(' ');

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: [
          isPdf
            ? { type: 'document', mime_type: 'application/pdf', data: buffer.toString('base64') }
            : { type: 'image', mime_type: mimeType, data: buffer.toString('base64') },
          { type: 'text', text: prompt },
        ],
        response_format: { type: 'text', mime_type: 'application/json' },
        store: false,
      });

      const extracted = JSON.parse(interaction.output_text || '{}') as Record<string, unknown>;
      const invoiceNumber = String(extracted.invoice_number || '').trim();
      const invoiceDate = String(extracted.invoice_date || invoice.invoice_date || '').trim();
      const totalRaw = extracted.total_invoice_amount;
      const totalAmount =
        totalRaw === null || totalRaw === undefined || !Number.isFinite(Number(totalRaw)) || Number(totalRaw) <= 0
          ? null
          : Number(totalRaw);
      if (totalAmount === null) {
        await snap.ref.update({
          processing_status: 'EXTRACTION_FAILED',
          pipeline_stage: 'EXTRACTION_FAILED',
          invoice_amount: null,
          total_pending_amount: null,
          balance_status: 'NOT_RECONCILED',
          reconciliation_required: true,
          last_error: 'Invoice total amount could not be reliably extracted from the document.',
          retry_count: (Number(invoice.retry_count) || 0) + 1,
          updated_at: now(),
        });
        await writeInvoiceEvent({
          invoice_id: invoiceId,
          distributor_id: invoice.distributor_id,
          event_type: 'EXTRACTION_FAILED',
          description: 'Invoice total amount could not be reliably extracted. WhatsApp dispatch held.',
          actor_uid: 'system_backend',
          actor_role: 'admin',
        });
        return;
      }

      const prevOutstandingRaw = extracted.previous_outstanding;
      const extractedPrevOutstanding =
        prevOutstandingRaw !== null &&
        prevOutstandingRaw !== undefined &&
        Number.isFinite(Number(prevOutstandingRaw)) &&
        Number(prevOutstandingRaw) >= 0
          ? Number(prevOutstandingRaw)
          : null;

      await writeInvoiceEvent({
        invoice_id: invoiceId,
        distributor_id: invoice.distributor_id,
        event_type: 'AI_EXTRACTION_COMPLETED',
        description: `Extracted invoice ${invoiceNumber || 'UNREADABLE'} for ₹${totalAmount}.`,
        actor_uid: 'system_backend',
        actor_role: 'admin',
      });

      // Match active retailer in Firestore
      const retailersSnap = await db.collection('retailers').where('status', '==', 'active').limit(500).get();
      const retailers = retailersSnap.docs.map((d) => d.data());

      let matchedRetailer: Record<string, unknown> | null = null;
      let matchedBy = 'NONE';
      const extGstin = String(extracted.retailer_gstin || '').trim().toUpperCase();
      const extMobile = normalizeIndianPhone(String(extracted.retailer_mobile || ''));
      const extNameKey = normalizeTextKey(String(extracted.retailer_name || ''));

      const extAddr = String(extracted.retailer_address || '').trim();
      const pinMatch = extAddr.match(/\b([1-9][0-9]{5})\b/);
      const extPin = pinMatch ? pinMatch[1] : '';

      if (extGstin) {
        matchedRetailer = retailers.find((r) => String(r.gstin || '').trim().toUpperCase() === extGstin) || null;
        if (matchedRetailer) matchedBy = 'GSTIN';
      }
      if (!matchedRetailer && extMobile) {
        matchedRetailer = retailers.find((r) => normalizeIndianPhone(String(r.mobile || '')) === extMobile) || null;
        if (matchedRetailer) matchedBy = 'MOBILE';
      }
      if (!matchedRetailer && extNameKey.length >= 3 && (extPin || extAddr.length >= 5)) {
        matchedRetailer =
          retailers.find((r) => {
            const rn = normalizeTextKey(String(r.shop_name || ''));
            const rPin = String(r.pincode || '') || (String(r.address || '').match(/\b([1-9][0-9]{5})\b/)?.[1] || '');
            return rn === extNameKey && Boolean(extPin && rPin && extPin === rPin);
          }) || null;
        if (matchedRetailer) matchedBy = 'SHOP_NAME_ADDRESS_PINCODE';
      }
      if (!matchedRetailer && extNameKey.length >= 4) {
        matchedRetailer =
          retailers.find((r) => {
            const k = normalizeTextKey(String(r.shop_name || ''));
            return k === extNameKey || (k.length >= 5 && (k.includes(extNameKey) || extNameKey.includes(k)));
          }) || null;
        if (matchedRetailer) matchedBy = 'EXISTING_ACCOUNT';
      }

      // Auto-create provisional retailer record without inventing missing mobile numbers
      if (!matchedRetailer && String(extracted.retailer_name || '').trim().length >= 2) {
        const seed = extGstin
          ? `g_${extGstin.toLowerCase()}`
          : extMobile
          ? `m_${extMobile.replace(/\D/g, '')}`
          : `n_${extNameKey.slice(0, 24)}_${extPin || 'x'}`;
        const provId = `ret_prov_${seed}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
        const provRef = db.collection('retailers').doc(provId);
        const provSnap = await provRef.get();
        if (provSnap.exists) {
          matchedRetailer = provSnap.data()!;
          matchedBy = 'EXISTING_ACCOUNT';
        } else {
          const provData = {
            retailer_id: provId,
            shop_name: String(extracted.retailer_name).trim().slice(0, 200),
            gstin: extGstin.slice(0, 15),
            owner_email: '',
            mobile: extMobile ? extMobile.slice(0, 20) : '',
            mobile_verified: /^\+91[6-9][0-9]{9}$/.test(extMobile),
            address: extAddr.slice(0, 400),
            pincode: extPin,
            is_provisional: true,
            assigned_distributor_id: invoice.distributor_id,
            status: 'active',
            created_at: now(),
            updated_at: now(),
          };
          await provRef.set(provData);
          matchedRetailer = provData;
          matchedBy = 'PROVISIONAL_AUTO_CREATED';
        }
      }

      let mappingId = '';
      if (matchedRetailer) {
        const retailerIdStr = String(matchedRetailer.retailer_id || '');
        mappingId = `${String(invoice.distributor_id).slice(0, 56)}__${retailerIdStr.slice(0, 56)}`.slice(0, 128);
        const mapRef = db.collection('distributor_retailer_mapping').doc(mappingId);
        const mapSnap = await mapRef.get();
        if (mapSnap.exists) {
          const cur = mapSnap.data()!;
          await mapRef.update({
            last_invoice_date: (invoiceDate || new Date().toISOString().slice(0, 10)).slice(0, 40),
            total_invoice_count: (Number(cur.total_invoice_count) || 0) + 1,
            total_invoice_value: Number(((Number(cur.total_invoice_value) || 0) + totalAmount).toFixed(2)),
            updated_at: now(),
          });
        } else {
          await mapRef.set({
            mapping_id: mappingId,
            distributor_id: invoice.distributor_id,
            distributor_name: String(invoice.distributor_name || '').slice(0, 200),
            retailer_id: retailerIdStr,
            retailer_name: String(matchedRetailer.shop_name || '').slice(0, 200),
            retailer_gstin: String(matchedRetailer.gstin || '').slice(0, 15),
            mapping_source: matchedBy,
            mapping_confidence: matchedBy === 'GSTIN' ? 1 : matchedBy === 'MOBILE' ? 0.96 : 0.8,
            first_invoice_date: (invoiceDate || new Date().toISOString().slice(0, 10)).slice(0, 40),
            last_invoice_date: (invoiceDate || new Date().toISOString().slice(0, 10)).slice(0, 40),
            total_invoice_count: 1,
            total_invoice_value: Number(totalAmount.toFixed(2)),
            relationship_status: matchedRetailer.is_provisional ? 'PROVISIONAL' : 'ACTIVE',
            created_at: now(),
            updated_at: now(),
          });
        }

        await writeInvoiceEvent({
          invoice_id: invoiceId,
          distributor_id: invoice.distributor_id,
          retailer_id: retailerIdStr,
          event_type: 'RETAILER_IDENTIFIED',
          description: `Identified retailer ${matchedRetailer.shop_name} via ${matchedBy}. Mapping: ${mappingId}.`,
          actor_uid: 'system_backend',
          actor_role: 'admin',
        });
      }

      // Persist extracted line items
      const lineItems = Array.isArray(extracted.line_items) ? extracted.line_items.slice(0, 30) : [];
      for (const li of lineItems as Array<Record<string, unknown>>) {
        const itemId = `itm_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
        await db.collection('invoice_items').doc(itemId).set({
          item_id: itemId,
          invoice_id: invoiceId,
          distributor_id: invoice.distributor_id,
          retailer_id: matchedRetailer ? String(matchedRetailer.retailer_id || '') : '',
          product_name: String(li.product_name || 'Item').slice(0, 240),
          sku_or_hsn: String(li.sku_or_hsn || '').slice(0, 64),
          quantity: Number(li.quantity) || 0,
          unit_price: Number(li.unit_price) || 0,
          discount: Number(li.discount) || 0,
          taxable_value: Number(li.taxable_value) || 0,
          cgst: Number(li.cgst) || 0,
          sgst: Number(li.sgst) || 0,
          igst: Number(li.igst) || 0,
          created_at: now(),
        });
      }

      // Duplicate detection
      const duplicateFlags: string[] = [];
      const fraudAlerts: string[] = [];
      const byHash = await db.collection('invoices').where('file_hash', '==', invoice.file_hash).limit(5).get();
      for (const d of byHash.docs) {
        if (d.id !== invoiceId) {
          duplicateFlags.push(`EXACT_FILE_DUPLICATE:${d.id}`);
          fraudAlerts.push(`Identical file hash already exists on invoice ${d.id}.`);
        }
      }
      if (invoiceNumber) {
        const byNum = await db.collection('invoices').where('invoice_number', '==', invoiceNumber).limit(5).get();
        for (const d of byNum.docs) {
          if (d.id !== invoiceId) {
            duplicateFlags.push(`DUPLICATE_INVOICE_NUMBER:${d.id}`);
            fraudAlerts.push(`Duplicate invoice number ${invoiceNumber} already exists (${d.id}).`);
          }
        }
      }
      const isDuplicate = duplicateFlags.length > 0;

      // Validation
      const validationErrors: string[] = [];
      if (!invoiceNumber) validationErrors.push('Missing invoice number.');
      if (totalAmount <= 0) validationErrors.push('Invoice amount must be greater than zero.');
      if (!matchedRetailer) validationErrors.push('Unable to match retailer in database.');
      if (extracted.distributor_gstin && !GSTIN_REGEX.test(String(extracted.distributor_gstin).toUpperCase())) {
        validationErrors.push('Invalid Distributor GSTIN.');
      }
      const taxable = Number(extracted.taxable_value) || 0;
      const taxSum = (Number(extracted.cgst) || 0) + (Number(extracted.sgst) || 0) + (Number(extracted.igst) || 0);
      if (taxable > 0 && Math.abs(taxable + taxSum - totalAmount) > Math.max(2, totalAmount * 0.005)) {
        validationErrors.push('GST tax arithmetic mismatch.');
      }
      if (isDuplicate) {
        validationErrors.push('Duplicate invoice detected; WhatsApp paused.');
      }

      const processingStatus = 'COMPLETED';

      // Pending Payment Calculation (NEVER invent previous balance, NEVER double-count duplicates)
      let previousOutstanding: number | null = null;
      let verifiedPaymentsApplied = 0;
      let approvedAdjustmentsApplied = 0;
      let totalPendingAmount: number | null = null;
      let reconciliationRequired = true;

      if (matchedRetailer) {
        const retailerId = String(matchedRetailer.retailer_id);
        const [retInvsSnap, retPaysSnap, retAdjsSnap] = await Promise.all([
          db.collection('invoices').where('retailer_id', '==', retailerId).limit(300).get(),
          db.collection('payments').where('retailer_id', '==', retailerId).where('status', '==', 'VERIFIED').limit(300).get(),
          db.collection('credit_adjustments').where('retailer_id', '==', retailerId).where('status', '==', 'APPROVED').limit(200).get(),
        ]);

        verifiedPaymentsApplied = retPaysSnap.docs.reduce((s, d) => s + (Number(d.data().amount) || 0), 0);
        const adjs = retAdjsSnap.docs.map((d) => d.data());
        const openingAdj = adjs.find((a) => a.type === 'OPENING_BALANCE');
        approvedAdjustmentsApplied = adjs
          .filter((a) => a.type !== 'OPENING_BALANCE')
          .reduce((s, a) => s + (Number(a.amount) || 0), 0);

        const safeCurrent = isDuplicate ? 0 : totalAmount;

        if (extractedPrevOutstanding !== null) {
          previousOutstanding = extractedPrevOutstanding;
          totalPendingAmount = Math.max(
            0,
            Number((previousOutstanding + safeCurrent - verifiedPaymentsApplied - approvedAdjustmentsApplied).toFixed(2))
          );
          reconciliationRequired = false;
        } else if (Boolean(matchedRetailer.opening_balance_verified) || Boolean(openingAdj)) {
          const opening = openingAdj ? Number(openingAdj.amount) || 0 : Number(matchedRetailer.opening_balance) || 0;
          const priorBilled = retInvsSnap.docs
            .filter((d) => {
              const data = d.data();
              return d.id !== invoiceId && !data.is_duplicate && (data.duplicate_flags?.length || 0) === 0 && data.processing_status !== 'FAILED';
            })
            .reduce((s, d) => s + (Number(d.data().invoice_amount) || 0), 0);
          previousOutstanding = Number((opening + priorBilled).toFixed(2));
          totalPendingAmount = Math.max(
            0,
            Number((previousOutstanding + safeCurrent - verifiedPaymentsApplied - approvedAdjustmentsApplied).toFixed(2))
          );
          reconciliationRequired = false;
        }
      }

      let whatsappStatus = 'NOT_SENT';
      let pipelineStage = 'PENDING_AMOUNT_CALCULATED';
      let whatsappPreview = '';
      let whatsappApiResponse = '';

      if (matchedRetailer && !isDuplicate) {
        const retMobile = normalizeIndianPhone(String(matchedRetailer.mobile || ''));
        if (!/^\+91[6-9][0-9]{9}$/.test(retMobile)) {
          whatsappStatus = 'BLOCKED_UNVERIFIED_RECIPIENT';
          pipelineStage = 'TERMINAL_EXCEPTION';
        } else {
          const secureBillLink = `${APP_URL.value()}/invoice/${invoiceId}`;
          const paymentLink = `${APP_URL.value()}/retailer/login?invoice=${invoiceId}`;
          const built = buildWhatsAppMessage({
            retailerName: String(matchedRetailer.shop_name || 'Retailer'),
            distributorName: String(invoice.distributor_name || invoice.distributor_id),
            invoiceNumber,
            invoiceDate,
            invoiceAmount: totalAmount,
            previousOutstanding,
            paymentsAdjusted: verifiedPaymentsApplied + approvedAdjustmentsApplied,
            totalPendingAmount,
            reconciliationRequired,
            secureBillLink,
            paymentLink,
          });
          whatsappPreview = built.messageText;

          const resp = await fetch('https://cpaas.zoho.in/v1.1/whatsapp', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Zoho-enczapikey ${ZOHO_API_KEY.value()}`,
            },
            body: JSON.stringify({
              from: WHATSAPP_FROM_NUMBER.value(),
              to: retMobile,
              agent_alias: ZOHO_AGENT_ALIAS.value(),
              template_key: WHATSAPP_TEMPLATE_KEY.value(),
              merge_info: built.mergeInfo,
              client_reference: invoiceId,
            }),
          });
          const body = (await resp.json().catch(() => ({}))) as Record<string, string>;
          whatsappStatus = resp.ok ? (body.message_id ? 'SENT' : 'QUEUED') : 'FAILED';
          whatsappApiResponse = JSON.stringify(body).slice(0, 980);
          if (resp.ok) pipelineStage = body.message_id ? 'WHATSAPP_SENT' : 'WHATSAPP_QUEUED';

          const logId = `wa_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
          await db.collection('whatsapp_logs').doc(logId).set({
            log_id: logId,
            invoice_id: invoiceId,
            distributor_id: invoice.distributor_id,
            retailer_id: String(matchedRetailer.retailer_id || ''),
            recipient_phone: retMobile,
            template_key: WHATSAPP_TEMPLATE_KEY.value(),
            client_reference: invoiceId,
            zoho_message_id: body.message_id || '',
            zoho_request_id: body.request_id || '',
            status: whatsappStatus,
            error_message: resp.ok ? '' : JSON.stringify(body).slice(0, 400),
            api_response: whatsappApiResponse,
            attempt_count: 1,
            created_at: now(),
            updated_at: now(),
          });
        }
      }

      await snap.ref.update({
        extracted_data: extracted,
        invoice_number: (invoiceNumber || invoice.invoice_number).slice(0, 80),
        invoice_date: (invoiceDate || invoice.invoice_date).slice(0, 40),
        due_date: String(extracted.due_date || '').slice(0, 40),
        payment_terms: String(extracted.payment_terms || '').slice(0, 120),
        invoice_amount: totalAmount,
        previous_outstanding: previousOutstanding,
        verified_payments_applied: verifiedPaymentsApplied,
        approved_adjustments_applied: approvedAdjustmentsApplied,
        total_pending_amount: totalPendingAmount,
        balance_status: reconciliationRequired ? 'NOT_RECONCILED' : 'RECONCILED',
        reconciliation_required: reconciliationRequired,
        is_duplicate: isDuplicate,
        retailer_id: matchedRetailer ? String(matchedRetailer.retailer_id || '') : '',
        retailer_name: String(matchedRetailer?.shop_name || extracted.retailer_name || 'Unmatched Retailer').slice(0, 200),
        retailer_match_method: matchedBy,
        mapping_id: mappingId,
        manufacturer_name: String(extracted.manufacturer_name || '').slice(0, 200),
        processing_status: processingStatus,
        payment_status: invoice.payment_status === 'PENDING_EXTRACTION' ? 'UNPAID' : invoice.payment_status,
        pipeline_stage: pipelineStage,
        whatsapp_status: whatsappStatus,
        whatsapp_message_preview: whatsappPreview.slice(0, 1980),
        whatsapp_api_response: whatsappApiResponse,
        duplicate_flags: duplicateFlags.slice(0, 20),
        validation_errors: validationErrors.slice(0, 30),
        fraud_alerts: fraudAlerts.slice(0, 20),
        updated_at: now(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Backend processing failed';
      await snap.ref.update({
        processing_status: 'FAILED',
        pipeline_stage: 'PROCESSING_FAILED',
        validation_errors: [msg.slice(0, 300)],
        updated_at: now(),
      });
      await writeInvoiceEvent({
        invoice_id: invoiceId,
        distributor_id: invoice.distributor_id,
        event_type: 'PROCESSING_FAILED',
        description: msg.slice(0, 480),
        actor_uid: 'system_backend',
        actor_role: 'admin',
      });
    }
  }
);

// 4. sendWhatsAppInvoice (Admin-only dispatch / retry with Pending Balance breakdown)
export const sendWhatsAppInvoice = onCall({ secrets: [ZOHO_API_KEY] }, async (req) => {
  const caller = await verifyCaller(req);
  if (caller.role !== 'admin') {
    throw new HttpsError('permission-denied', 'Only administrators can dispatch or retry WhatsApp notifications.');
  }
  const { invoice_id } = req.data as { invoice_id: string };
  const invRef = db.collection('invoices').doc(invoice_id);
  const invSnap = await invRef.get();
  if (!invSnap.exists) throw new HttpsError('not-found', 'Invoice not found.');
  const inv = invSnap.data()!;
  if (!['COMPLETED', 'VERIFIED'].includes(String(inv.processing_status))) {
    throw new HttpsError('failed-precondition', 'Cannot send WhatsApp before invoice extraction is COMPLETED.');
  }
  const retSnap = await db.collection('retailers').doc(inv.retailer_id).get();
  if (!retSnap.exists) throw new HttpsError('failed-precondition', 'Retailer record missing.');
  const retailer = retSnap.data()!;

  const built = buildWhatsAppMessage({
    retailerName: String(retailer.shop_name || 'Retailer'),
    distributorName: String(inv.distributor_name || inv.distributor_id),
    invoiceNumber: String(inv.invoice_number),
    invoiceDate: String(inv.invoice_date),
    invoiceAmount: Number(inv.invoice_amount) || 0,
    previousOutstanding: inv.previous_outstanding ?? null,
    paymentsAdjusted: (Number(inv.verified_payments_applied) || 0) + (Number(inv.approved_adjustments_applied) || 0),
    totalPendingAmount: inv.total_pending_amount ?? null,
    reconciliationRequired: Boolean(inv.reconciliation_required),
    secureBillLink: `${APP_URL.value()}/invoice/${invoice_id}`,
    paymentLink: `${APP_URL.value()}/retailer/login?invoice=${invoice_id}`,
  });

  const payload = {
    from: WHATSAPP_FROM_NUMBER.value(),
    to: retailer.mobile,
    agent_alias: ZOHO_AGENT_ALIAS.value(),
    template_key: WHATSAPP_TEMPLATE_KEY.value(),
    merge_info: built.mergeInfo,
    client_reference: invoice_id,
  };

  const resp = await fetch('https://cpaas.zoho.in/v1.1/whatsapp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Zoho-enczapikey ${ZOHO_API_KEY.value()}`,
    },
    body: JSON.stringify(payload),
  });
  const body = (await resp.json().catch(() => ({}))) as Record<string, string>;
  const status = resp.ok ? 'QUEUED' : 'FAILED';
  const now = admin.firestore.FieldValue.serverTimestamp();

  const logId = `wa_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  await db.collection('whatsapp_logs').doc(logId).set({
    log_id: logId,
    invoice_id,
    distributor_id: inv.distributor_id,
    retailer_id: inv.retailer_id,
    recipient_phone: retailer.mobile,
    template_key: WHATSAPP_TEMPLATE_KEY.value(),
    client_reference: invoice_id,
    zoho_message_id: body.message_id || '',
    zoho_request_id: body.request_id || '',
    status,
    error_message: resp.ok ? '' : JSON.stringify(body).slice(0, 400),
    attempt_count: 1,
    created_at: now,
    updated_at: now,
  });

  await invRef.update({
    whatsapp_status: status,
    whatsapp_message_preview: built.messageText.slice(0, 2000),
    pipeline_stage: resp.ok ? 'WHATSAPP_QUEUED' : inv.pipeline_stage || 'VALIDATION_COMPLETED',
    updated_at: now,
  });
  return { status, log_id: logId, zoho_message_id: body.message_id || '', zoho_request_id: body.request_id || '' };
});

// 5. recordCreditAdjustment (Admin-only credit notes, adjustments, opening balances)
export const recordCreditAdjustment = onCall(async (req) => {
  const caller = await verifyCaller(req);
  if (caller.role !== 'admin') {
    throw new HttpsError('permission-denied', 'Only administrators can record credit adjustments or opening balances.');
  }
  const { retailer_id, distributor_id, invoice_id, type, amount, reference_number, reason } =
    req.data as Record<string, unknown>;
  if (!retailer_id || !['CREDIT_NOTE', 'ADJUSTMENT', 'OPENING_BALANCE'].includes(String(type))) {
    throw new HttpsError('invalid-argument', 'Valid retailer_id and adjustment type required.');
  }
  const numAmount = Number(amount);
  if (!Number.isFinite(numAmount) || numAmount < 0) {
    throw new HttpsError('invalid-argument', 'Valid non-negative amount required.');
  }

  const adjId = `adj_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const now = admin.firestore.FieldValue.serverTimestamp();
  await db.collection('credit_adjustments').doc(adjId).set({
    adjustment_id: adjId,
    retailer_id: String(retailer_id),
    distributor_id: String(distributor_id || ''),
    invoice_id: String(invoice_id || ''),
    type: String(type),
    amount: numAmount,
    reference_number: String(reference_number || adjId).slice(0, 120),
    reason: String(reason || '').slice(0, 400),
    status: 'APPROVED',
    approved_by: caller.uid,
    created_at: now,
    updated_at: now,
  });

  if (type === 'OPENING_BALANCE') {
    await db.collection('retailers').doc(String(retailer_id)).update({
      opening_balance: numAmount,
      opening_balance_verified: true,
      updated_at: now,
    });
  }

  await writeAudit(
    'RECORD_CREDIT_ADJUSTMENT',
    'credit_adjustment',
    adjId,
    caller,
    `Recorded ${type} of ₹${numAmount} for retailer ${retailer_id}`
  );
  return { ok: true, adjustment_id: adjId };
});

// 6. hideDistributorInvoice (Enforces Permanent Retention — NEVER deletes)
export const hideDistributorInvoice = onCall(async (req) => {
  const caller = await verifyCaller(req);
  if (caller.role !== 'distributor') {
    throw new HttpsError('permission-denied', 'Only distributors can hide invoices from their own portal.');
  }
  const { invoice_id } = req.data as { invoice_id: string };
  const invRef = db.collection('invoices').doc(invoice_id);
  const snap = await invRef.get();
  if (!snap.exists || snap.data()!.distributor_id !== caller.entity_id) {
    throw new HttpsError('permission-denied', 'Invoice does not belong to your distributor account.');
  }
  const now = admin.firestore.FieldValue.serverTimestamp();
  await invRef.update({
    distributor_visibility: false,
    hidden_by: caller.uid,
    hidden_at: now,
    updated_at: now,
  });
  await writeAudit('DISTRIBUTOR_HIDE_INVOICE', 'invoice', invoice_id, caller, 'Invoice hidden from distributor portal; permanently retained for Admin and Retailer.');
  return { ok: true, distributor_visibility: false };
});

// 7. generateSecureInvoiceLink (Signed expiring Cloud Storage URL — Admin & assigned Retailer)
export const generateSecureInvoiceLink = onCall(async (req) => {
  const caller = await verifyCaller(req);
  const { invoice_id } = req.data as { invoice_id: string };
  const snap = await db.collection('invoices').doc(invoice_id).get();
  if (!snap.exists) throw new HttpsError('not-found', 'Invoice not found.');
  const inv = snap.data()!;
  const allowed =
    caller.role === 'admin' ||
    (caller.role === 'retailer' && inv.retailer_id === caller.entity_id);
  if (!allowed) throw new HttpsError('permission-denied', 'Not authorized to access this original bill.');

  const [url] = await bucket.file(inv.original_file_path).getSignedUrl({
    action: 'read',
    expires: Date.now() + 15 * 60 * 1000,
  });
  return { url, expiresInMinutes: 15 };
});

// 8. updatePaymentStatus (Admin-only payment verification)
export const updatePaymentStatus = onCall(async (req) => {
  const caller = await verifyCaller(req);
  if (caller.role !== 'admin') {
    throw new HttpsError('permission-denied', 'Only verified payment gateways or Admins can confirm PAID status.');
  }
  const { invoice_id, payment_id, payment_status } = req.data as Record<string, string>;
  if (!['UNPAID', 'PARTIAL', 'PAID'].includes(payment_status)) {
    throw new HttpsError('invalid-argument', 'Invalid payment status.');
  }
  const now = admin.firestore.FieldValue.serverTimestamp();
  await db.collection('invoices').doc(invoice_id).update({ payment_status, updated_at: now });
  if (payment_id) {
    await db.collection('payments').doc(payment_id).update({
      status: payment_status === 'PAID' || payment_status === 'PARTIAL' ? 'VERIFIED' : 'REJECTED',
      verified_by: caller.uid,
      updated_at: now,
    });
  }
  await writeAudit('VERIFY_PAYMENT', 'invoice', invoice_id, caller, `Payment status confirmed as ${payment_status}`);
  return { ok: true, payment_status };
});

// 9. getWhatsAppLogs (Admin-only)
export const getWhatsAppLogs = onCall(async (req) => {
  const caller = await verifyCaller(req);
  if (caller.role !== 'admin') {
    throw new HttpsError('permission-denied', 'Admin role required to access WhatsApp logs.');
  }
  const snap = await db.collection('whatsapp_logs').limit(200).get();
  return { logs: snap.docs.map((d) => d.data()) };
});

// 10. exportInvoiceData (Admin-only)
export const exportInvoiceData = onCall(async (req) => {
  const caller = await verifyCaller(req);
  if (caller.role !== 'admin') throw new HttpsError('permission-denied', 'Admin role required.');
  const snap = await db.collection('invoices').orderBy('created_at', 'desc').limit(1000).get();
  return {
    exportedAt: new Date().toISOString(),
    rows: snap.docs.map((d) => {
      const inv = d.data();
      return {
        invoice_id: inv.invoice_id,
        invoice_number: inv.invoice_number,
        invoice_date: inv.invoice_date,
        due_date: inv.due_date || '',
        distributor_name: inv.distributor_name || inv.distributor_id,
        retailer_name: inv.retailer_name || inv.retailer_id,
        manufacturer_name: inv.manufacturer_name || inv.manufacturer_id,
        invoice_amount: inv.invoice_amount,
        previous_outstanding: inv.previous_outstanding ?? null,
        verified_payments_applied: inv.verified_payments_applied ?? 0,
        approved_adjustments_applied: inv.approved_adjustments_applied ?? 0,
        total_pending_amount: inv.total_pending_amount ?? null,
        reconciliation_required: Boolean(inv.reconciliation_required),
        processing_status: inv.processing_status,
        pipeline_stage: inv.pipeline_stage || '',
        whatsapp_status: inv.whatsapp_status,
        payment_status: inv.payment_status,
        distributor_visibility: inv.distributor_visibility,
        file_hash: inv.file_hash,
      };
    }),
  };
});
