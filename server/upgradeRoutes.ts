import type { Express, Request, RequestHandler, Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import {
  fsCommitSetDoc,
  fsCommitUpdateDoc,
  fsGetDoc,
  fsRunQuery,
  type FsConfig,
} from './firestoreRest.ts';
import { fsStorageUploadBuffer } from './storageVault.ts';
import type {
  AllocationPolicy,
  CollectionAllocationMode,
  CreditAdjustment,
  Distributor,
  DistributorSubscription,
  FieldAgent,
  FieldCollection,
  Invoice,
  PaymentAllocation,
  PaymentMethod,
  PaymentRecord,
  ProposedInvoiceAllocation,
  Retailer,
  SubscriptionPayment,
  SystemSetting,
  UserProfile,
} from '../src/types/domain.ts';
import {
  buildRetailerCompleteStatement,
  planPaymentAllocations,
  roundCurrency,
} from '../src/utils/accountsReceivable.ts';
import { syncAffectedInvoicesAfterAllocation } from './arRoutes.ts';
import { validateInvoiceWiseCollectionSubmission } from '../src/utils/territoryCollectionEngine.ts';
import { sanitizeId } from '../src/utils/invoiceLogic.ts';
import {
  DEFAULT_ANNUAL_SUBSCRIPTION_PRICE,
  DEFAULT_FREE_TRIAL_MONTHS,
  DEFAULT_SUBSCRIPTION_GRACE_DAYS,
  DEFAULT_UPI_ID,
  DEFAULT_UPI_RECEIVER_NAME,
  buildUpiPaymentIntent,
  calculateOnboardingTrial,
  calculateRenewalEndDate,
  isDuplicateUtr,
  isValidUtrReference,
  normalizeUtrReference,
} from '../src/utils/platformUpgrade.ts';

interface AuthedRequest extends Request {
  authUser?: {
    uid: string;
    email?: string;
    email_verified?: boolean;
  };
  rawIdToken?: string;
}

const BOOTSTRAP_ADMIN_EMAIL = 'houseofnari797@gmail.com';
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const ALLOWED_PROOF_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'application/pdf']);

const proofUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

function mimeToExt(mime: string): string {
  switch (mime) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'application/pdf':
      return 'pdf';
    default:
      return 'bin';
  }
}

function extToMime(ext: string): string {
  switch (ext.toLowerCase().replace(/^\./, '')) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'pdf':
      return 'application/pdf';
    default:
      return 'application/octet-stream';
  }
}

function isValidImageMagicBytes(buf: Buffer, mime: string): boolean {
  if (buf.length < 12) return false;
  if (mime === 'image/png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (mime === 'image/jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mime === 'image/webp') {
    return buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  if (mime === 'application/pdf') {
    return buf.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  return false;
}

function safeResolveVaultFile(vaultBaseDir: string, relativePath: string): string | null {
  const cleanRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('..') || cleanRel.includes('\0')) return null;
  const resolvedBase = path.resolve(vaultBaseDir);
  const full = path.resolve(resolvedBase, cleanRel);
  if (!full.startsWith(resolvedBase + path.sep)) return null;
  return full;
}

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

async function downloadFromFirebaseStorage(
  bucket: string,
  storagePath: string,
  idToken: string,
): Promise<{ buffer: Buffer; contentType: string } | null> {
  try {
    const encoded = encodeURIComponent(storagePath);
    const url = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o/${encoded}?alt=media`;
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!resp.ok) return null;
    const arr = await resp.arrayBuffer();
    const ct = resp.headers.get('content-type') || extToMime(path.extname(storagePath));
    return { buffer: Buffer.from(arr), contentType: ct };
  } catch {
    return null;
  }
}

async function writeAuditLog(
  fsCfg: FsConfig,
  idToken: string,
  params: {
    action: string;
    entityType: string;
    entityId: string;
    actorUid: string;
    actorEmail?: string;
    actorRole: UserProfile['role'];
    details: string;
  },
): Promise<void> {
  const auditId = `aud_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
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
      ...(params.actorEmail ? { actor_email: params.actorEmail } : {}),
      actor_role: params.actorRole,
      details: params.details.slice(0, 600),
    },
    ['created_at'],
  ).catch(() => {});
}

export function registerPlatformUpgradeRoutes(
  app: Express,
  deps: {
    fsCfg: FsConfig;
    requireAuth: RequestHandler;
    rateLimit: (max: number, windowMs: number) => RequestHandler;
    storageBucket: string;
  },
): void {
  const { fsCfg, requireAuth, rateLimit, storageBucket } = deps;
  const platformVaultDir = path.resolve(process.cwd(), '.vault', 'platform-assets');
  fs.mkdirSync(platformVaultDir, { recursive: true });

  // --- 1. UPI Payment Config & Exact QR Image Check ---
  app.get('/api/platform/upi-config', requireAuth, rateLimit(120, 60_000), async (req: AuthedRequest, res: Response) => {
    try {
      const cfg = await fsGetDoc<SystemSetting>(fsCfg, req.rawIdToken!, 'system_settings', 'platform_config').catch(() => null);
      const upiId = cfg?.upi_id || DEFAULT_UPI_ID;
      const receiverName = cfg?.upi_receiver_name || DEFAULT_UPI_RECEIVER_NAME;
      const annualPrice = cfg?.annual_subscription_price || DEFAULT_ANNUAL_SUBSCRIPTION_PRICE;
      const freeTrialMonths = cfg?.free_trial_months || DEFAULT_FREE_TRIAL_MONTHS;
      const graceDays = cfg?.subscription_grace_days ?? DEFAULT_SUBSCRIPTION_GRACE_DAYS;
      const qrStoragePath = cfg?.upi_qr_storage_path || '';

      let hasQrImage = false;
      if (qrStoragePath) {
        const localFile = safeResolveVaultFile(platformVaultDir, qrStoragePath);
        if (localFile && fs.existsSync(localFile)) {
          hasQrImage = true;
        }
      }
      if (!hasQrImage) {
        const qrDir = path.join(platformVaultDir, 'platform-assets', 'upi-qr');
        if (fs.existsSync(qrDir)) {
          const found = fs.readdirSync(qrDir).find((f) => /^phonepe-qr\.(png|jpg|jpeg|webp)$/i.test(f));
          if (found) hasQrImage = true;
        }
      }
      if (!hasQrImage && qrStoragePath) {
        const remote = await downloadFromFirebaseStorage(storageBucket, qrStoragePath, req.rawIdToken!);
        if (remote && remote.buffer.length > 0) hasQrImage = true;
      }

      res.json({
        upi_id: upiId,
        upi_receiver_name: receiverName,
        annual_subscription_price: annualPrice,
        free_trial_months: freeTrialMonths,
        subscription_grace_days: graceDays,
        renewal_reminder_enabled: cfg?.renewal_reminder_enabled ?? true,
        subscription_access_policy: cfg?.subscription_access_policy || 'READ_ONLY_GRACE',
        upi_qr_storage_path: qrStoragePath,
        upi_qr_file_name: cfg?.upi_qr_file_name || '',
        has_qr_image: hasQrImage,
        upi_intent_url: buildUpiPaymentIntent({
          upiId,
          receiverName,
          amount: annualPrice,
          note: 'RetailPulse AI Annual Subscription',
        }),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load UPI configuration.' });
    }
  });

  // --- 2. Serve Exact Uploaded PhonePe QR Image (Byte-for-Byte, Zero Redraw) ---
  app.get('/api/platform/upi-qr-image', requireAuth, rateLimit(120, 60_000), async (req: AuthedRequest, res: Response) => {
    try {
      const cfg = await fsGetDoc<SystemSetting>(fsCfg, req.rawIdToken!, 'system_settings', 'platform_config').catch(() => null);
      const qrStoragePath = cfg?.upi_qr_storage_path || '';

      if (qrStoragePath) {
        const localFile = safeResolveVaultFile(platformVaultDir, qrStoragePath);
        if (localFile && fs.existsSync(localFile)) {
          const ct = extToMime(path.extname(localFile));
          res.setHeader('Content-Type', ct);
          res.setHeader('Cache-Control', 'private, max-age=300');
          res.send(fs.readFileSync(localFile));
          return;
        }
      }

      const qrDir = path.join(platformVaultDir, 'platform-assets', 'upi-qr');
      if (fs.existsSync(qrDir)) {
        const found = fs.readdirSync(qrDir).find((f) => /^phonepe-qr\.(png|jpg|jpeg|webp)$/i.test(f));
        if (found) {
          const full = path.join(qrDir, found);
          res.setHeader('Content-Type', extToMime(path.extname(found)));
          res.setHeader('Cache-Control', 'private, max-age=300');
          res.send(fs.readFileSync(full));
          return;
        }
      }

      if (qrStoragePath) {
        const remote = await downloadFromFirebaseStorage(storageBucket, qrStoragePath, req.rawIdToken!);
        if (remote) {
          res.setHeader('Content-Type', remote.contentType);
          res.setHeader('Cache-Control', 'private, max-age=300');
          res.send(remote.buffer);
          return;
        }
      }

      res.status(404).json({
        error: 'Exact PhonePe QR image has not been uploaded yet. Please upload the original QR image in Admin → Subscriptions → Payment Settings.',
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load QR image.' });
    }
  });

  // --- 3. Admin Upload Exact PhonePe QR Image (Byte-for-Byte Preservation) ---
  app.post(
    '/api/admin/settings/upi-qr',
    requireAuth,
    rateLimit(20, 60_000),
    proofUpload.single('file'),
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.role !== 'admin' || profile.status !== 'active') {
          res.status(403).json({ error: 'Admin access required to update payment QR image.' });
          return;
        }
        const file = req.file;
        if (!file || !file.buffer || file.buffer.length === 0) {
          res.status(400).json({ error: 'Please select a PNG, JPG, or WEBP image of the original PhonePe QR code.' });
          return;
        }
        if (!ALLOWED_IMAGE_MIMES.has(file.mimetype) || !isValidImageMagicBytes(file.buffer, file.mimetype)) {
          res.status(400).json({ error: 'Invalid image file. Only original PNG, JPG, or WEBP images are accepted.' });
          return;
        }

        const ext = mimeToExt(file.mimetype);
        const storagePath = `platform-assets/upi-qr/phonepe-qr.${ext}`;
        const localFile = safeResolveVaultFile(platformVaultDir, storagePath);
        if (!localFile) {
          res.status(400).json({ error: 'Invalid storage path.' });
          return;
        }

        fs.mkdirSync(path.dirname(localFile), { recursive: true });
        // Remove previous extensions to avoid serving stale QR
        for (const oldFile of fs.readdirSync(path.dirname(localFile))) {
          if (/^phonepe-qr\.(png|jpg|jpeg|webp)$/i.test(oldFile)) {
            fs.unlinkSync(path.join(path.dirname(localFile), oldFile));
          }
        }
        fs.writeFileSync(localFile, file.buffer);

        let firebaseUploaded = false;
        try {
          await fsStorageUploadBuffer({
            bucket: storageBucket,
            objectPath: storagePath,
            buffer: file.buffer,
            contentType: file.mimetype,
            idToken: req.rawIdToken!,
            customMetadata: {
              uploaded_by: req.authUser!.uid,
              asset_type: 'phonepe_upi_qr',
            },
          });
          firebaseUploaded = true;
        } catch {
          // Local vault still stores the exact uploaded image bytes even if storage.rules haven't been published yet
        }

        const existingCfg = await fsGetDoc<SystemSetting>(fsCfg, req.rawIdToken!, 'system_settings', 'platform_config').catch(() => null);
        const payload: Record<string, unknown> = {
          ...(existingCfg || {}),
          setting_id: 'platform_config',
          upi_qr_storage_path: storagePath,
          upi_qr_file_name: path.basename(file.originalname || `phonepe-qr.${ext}`).slice(0, 200),
          upi_id: existingCfg?.upi_id || DEFAULT_UPI_ID,
          upi_receiver_name: existingCfg?.upi_receiver_name || DEFAULT_UPI_RECEIVER_NAME,
          annual_subscription_price: existingCfg?.annual_subscription_price || DEFAULT_ANNUAL_SUBSCRIPTION_PRICE,
          free_trial_months: existingCfg?.free_trial_months || DEFAULT_FREE_TRIAL_MONTHS,
          subscription_grace_days: existingCfg?.subscription_grace_days ?? DEFAULT_SUBSCRIPTION_GRACE_DAYS,
          renewal_reminder_enabled: existingCfg?.renewal_reminder_enabled ?? true,
          subscription_access_policy: existingCfg?.subscription_access_policy || 'READ_ONLY_GRACE',
          updated_by: req.authUser!.uid,
        };
        await fsCommitSetDoc(fsCfg, req.rawIdToken!, 'system_settings', 'platform_config', payload, ['updated_at']);

        await writeAuditLog(fsCfg, req.rawIdToken!, {
          action: 'UPI_QR_UPLOADED',
          entityType: 'system_settings',
          entityId: 'platform_config',
          actorUid: req.authUser!.uid,
          actorEmail: req.authUser!.email,
          actorRole: 'admin',
          details: `Uploaded exact PhonePe QR image (${file.originalname}, ${file.size} bytes, firebaseStorage=${firebaseUploaded}).`,
        });

        res.json({
          ok: true,
          upi_qr_storage_path: storagePath,
          upi_qr_file_name: payload.upi_qr_file_name,
          firebase_storage_uploaded: firebaseUploaded,
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to upload QR image.' });
      }
    },
  );

  // --- 4. Ensure Distributor Onboarding 3-Month Free Trial (Idempotent) ---
  app.post('/api/subscription/ensure-trial', requireAuth, rateLimit(60, 60_000), async (req: AuthedRequest, res: Response) => {
    try {
      const profile = await resolveCallerProfile(fsCfg, req);
      if (!profile || profile.status !== 'active') {
        res.status(403).json({ error: 'Active account required.' });
        return;
      }
      const requestedDistId = typeof req.body?.distributor_id === 'string' ? req.body.distributor_id.trim() : '';
      const distributorId = profile.role === 'admin' && requestedDistId ? requestedDistId : profile.entity_id || '';
      if (!SAFE_ID_REGEX.test(distributorId) || (profile.role !== 'admin' && profile.role !== 'distributor')) {
        res.status(403).json({ error: 'Distributor or Admin authorization required.' });
        return;
      }

      const existingSub = await fsGetDoc<DistributorSubscription>(
        fsCfg,
        req.rawIdToken!,
        'distributor_subscriptions',
        distributorId,
      ).catch(() => null);
      if (existingSub) {
        res.json({ ok: true, created: false, subscription: existingSub });
        return;
      }

      const dist = await fsGetDoc<Distributor>(fsCfg, req.rawIdToken!, 'distributors', distributorId).catch(() => null);
      const cfg = await fsGetDoc<SystemSetting>(fsCfg, req.rawIdToken!, 'system_settings', 'platform_config').catch(() => null);
      const onboardingIso =
        typeof dist?.created_at === 'string' && !Number.isNaN(new Date(dist.created_at).getTime())
          ? dist.created_at
          : new Date().toISOString();
      const trialMonths = cfg?.free_trial_months || DEFAULT_FREE_TRIAL_MONTHS;
      const { trial_start_at, trial_end_at } = calculateOnboardingTrial(onboardingIso, trialMonths);

      const newSub = {
        distributor_id: distributorId,
        plan_id: 'ONBOARDING_FREE_3M',
        plan_name: `Onboarding Free Trial (${trialMonths} Months)`,
        trial_start_at,
        trial_end_at,
        subscription_start_at: null,
        subscription_end_at: null,
        amount: 0,
        currency: 'INR',
        status: 'FREE_TRIAL_ACTIVE',
        grace_period_days: cfg?.subscription_grace_days ?? DEFAULT_SUBSCRIPTION_GRACE_DAYS,
        last_reminder_milestone: null,
      };
      await fsCommitSetDoc(fsCfg, req.rawIdToken!, 'distributor_subscriptions', distributorId, newSub, [
        'created_at',
        'updated_at',
      ]);

      res.json({ ok: true, created: true, subscription: newSub });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to initialize free trial.' });
    }
  });

  // --- 5. Distributor Submits UPI Subscription Payment Proof (NEVER Auto-Activates!) ---
  app.post(
    '/api/subscription/submit-payment',
    requireAuth,
    rateLimit(20, 60_000),
    proofUpload.single('screenshot'),
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.role !== 'distributor' || profile.status !== 'active' || !profile.entity_id) {
          res.status(403).json({ error: 'Only active distributors can submit subscription payments.' });
          return;
        }
        const distributorId = profile.entity_id;
        const rawUtr = String(req.body?.upi_reference || '').trim();
        const utRef = normalizeUtrReference(rawUtr);
        if (!isValidUtrReference(utRef)) {
          res.status(400).json({ error: 'Please enter a valid UPI Transaction / UTR reference number (8–36 alphanumeric characters).' });
          return;
        }

        const existingPayments = await fsRunQuery<SubscriptionPayment>(
          fsCfg,
          req.rawIdToken!,
          'subscription_payments',
          [{ field: 'distributor_id', value: distributorId }],
          100,
        ).catch(() => []);
        if (isDuplicateUtr(utRef, existingPayments)) {
          res.status(409).json({
            error: `Duplicate UTR / reference number (${utRef}). This payment reference has already been submitted.`,
          });
          return;
        }

        const cfg = await fsGetDoc<SystemSetting>(fsCfg, req.rawIdToken!, 'system_settings', 'platform_config').catch(() => null);
        const dist = await fsGetDoc<Distributor>(fsCfg, req.rawIdToken!, 'distributors', distributorId).catch(() => null);
        const expectedAmount = cfg?.annual_subscription_price || DEFAULT_ANNUAL_SUBSCRIPTION_PRICE;
        const paymentId = `subpay_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;

        let proofPath: string | undefined;
        let proofName: string | undefined;
        const file = req.file;
        if (file && file.buffer && file.buffer.length > 0) {
          if (!ALLOWED_PROOF_MIMES.has(file.mimetype) || !isValidImageMagicBytes(file.buffer, file.mimetype)) {
            res.status(400).json({ error: 'Invalid proof file. Upload PNG, JPG, WEBP, or PDF screenshot.' });
            return;
          }
          const ext = mimeToExt(file.mimetype);
          proofPath = `subscription-proofs/${distributorId}/${paymentId}/proof.${ext}`;
          proofName = path.basename(file.originalname || `proof.${ext}`).slice(0, 200);
          const localFile = safeResolveVaultFile(platformVaultDir, proofPath);
          if (localFile) {
            fs.mkdirSync(path.dirname(localFile), { recursive: true });
            fs.writeFileSync(localFile, file.buffer);
          }
          await fsStorageUploadBuffer({
            bucket: storageBucket,
            objectPath: proofPath,
            buffer: file.buffer,
            contentType: file.mimetype,
            idToken: req.rawIdToken!,
            customMetadata: {
              uploaded_by: req.authUser!.uid,
              distributor_id: distributorId,
              payment_id: paymentId,
            },
          }).catch(() => {});
        }

        const notes = String(req.body?.notes || '').trim().slice(0, 400);
        const paymentDoc: Record<string, unknown> = {
          payment_id: paymentId,
          distributor_id: distributorId,
          distributor_name: dist?.name || profile.display_name || distributorId,
          amount: expectedAmount,
          currency: 'INR',
          payment_mode: 'UPI',
          upi_id_used: cfg?.upi_id || DEFAULT_UPI_ID,
          upi_reference: utRef,
          ...(proofPath ? { payment_proof_path: proofPath, payment_proof_name: proofName } : {}),
          ...(notes ? { notes } : {}),
          status: 'PENDING_VERIFICATION',
          submitted_by: req.authUser!.uid,
        };

        await fsCommitSetDoc(fsCfg, req.rawIdToken!, 'subscription_payments', paymentId, paymentDoc, [
          'submitted_at',
          'updated_at',
        ]);

        await writeAuditLog(fsCfg, req.rawIdToken!, {
          action: 'SUBSCRIPTION_PAYMENT_SUBMITTED',
          entityType: 'subscription_payments',
          entityId: paymentId,
          actorUid: req.authUser!.uid,
          actorEmail: req.authUser!.email,
          actorRole: 'distributor',
          details: `Submitted ₹${expectedAmount} UPI subscription proof (UTR: ${utRef}). Status: PENDING_VERIFICATION (awaiting Admin approval).`,
        });

        res.json({
          ok: true,
          payment: paymentDoc,
          message: 'Payment submitted for Admin verification. Your 12-month subscription will activate once Admin approves the UTR.',
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to submit subscription payment.' });
      }
    },
  );

  // --- 6. Admin Reviews Subscription Payment (Approve Activates 12 Months / Reject Keeps Unchanged) ---
  app.post(
    '/api/admin/subscription-payments/:paymentId/review',
    requireAuth,
    rateLimit(60, 60_000),
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.role !== 'admin' || profile.status !== 'active') {
          res.status(403).json({ error: 'Only authorized Admins can approve or reject subscription payments.' });
          return;
        }
        const paymentId = req.params.paymentId;
        if (!SAFE_ID_REGEX.test(paymentId)) {
          res.status(400).json({ error: 'Invalid payment ID.' });
          return;
        }
        const decision = String(req.body?.decision || '').trim().toUpperCase();
        const rejectionReason = String(req.body?.rejection_reason || '').trim().slice(0, 400);
        if (decision !== 'APPROVE' && decision !== 'REJECT') {
          res.status(400).json({ error: 'Decision must be APPROVE or REJECT.' });
          return;
        }
        if (decision === 'REJECT' && rejectionReason.length < 3) {
          res.status(400).json({ error: 'Please provide a rejection reason (minimum 3 characters).' });
          return;
        }

        const payment = await fsGetDoc<SubscriptionPayment>(fsCfg, req.rawIdToken!, 'subscription_payments', paymentId);
        if (!payment) {
          res.status(404).json({ error: 'Subscription payment record not found.' });
          return;
        }
        if (payment.status !== 'PENDING_VERIFICATION') {
          res.status(409).json({ error: `Payment is already ${payment.status}.` });
          return;
        }

        if (decision === 'REJECT') {
          await fsCommitUpdateDoc(
            fsCfg,
            req.rawIdToken!,
            'subscription_payments',
            paymentId,
            {
              status: 'REJECTED',
              rejection_reason: rejectionReason,
              verified_by: req.authUser!.uid,
            },
            ['verified_at', 'updated_at'],
          );

          await writeAuditLog(fsCfg, req.rawIdToken!, {
            action: 'SUBSCRIPTION_PAYMENT_REJECTED',
            entityType: 'subscription_payments',
            entityId: paymentId,
            actorUid: req.authUser!.uid,
            actorEmail: req.authUser!.email,
            actorRole: 'admin',
            details: `Rejected UPI payment ${payment.upi_reference} for ${payment.distributor_id}. Reason: ${rejectionReason}`,
          });

          res.json({ ok: true, status: 'REJECTED', payment_id: paymentId });
          return;
        }

        // Global duplicate UTR check across all verified payments
        const allPayments = await fsRunQuery<SubscriptionPayment>(fsCfg, req.rawIdToken!, 'subscription_payments', [], 500);
        if (isDuplicateUtr(payment.upi_reference, allPayments, paymentId)) {
          res.status(409).json({
            error: `Cannot approve: UTR ${payment.upi_reference} is already used by another pending or verified payment.`,
          });
          return;
        }

        const nowIso = new Date().toISOString();
        const receiptNumber = `RP-SUB-${new Date().getUTCFullYear()}-${paymentId.slice(-6).toUpperCase()}`;

        const existingSub = await fsGetDoc<DistributorSubscription>(
          fsCfg,
          req.rawIdToken!,
          'distributor_subscriptions',
          payment.distributor_id,
        ).catch(() => null);
        const cfg = await fsGetDoc<SystemSetting>(fsCfg, req.rawIdToken!, 'system_settings', 'platform_config').catch(() => null);

        const currentEndIso = existingSub?.subscription_end_at || existingSub?.trial_end_at || null;
        const { subscription_start_at, subscription_end_at } = calculateRenewalEndDate(currentEndIso, nowIso, 12);

        await fsCommitUpdateDoc(
          fsCfg,
          req.rawIdToken!,
          'subscription_payments',
          paymentId,
          {
            status: 'VERIFIED',
            receipt_number: receiptNumber,
            verified_by: req.authUser!.uid,
          },
          ['verified_at', 'updated_at'],
        );

        const trialFallback = calculateOnboardingTrial(nowIso, cfg?.free_trial_months || DEFAULT_FREE_TRIAL_MONTHS);
        const subUpdate: Record<string, unknown> = {
          distributor_id: payment.distributor_id,
          plan_id: 'ANNUAL_1999',
          plan_name: `Annual Plan (₹${payment.amount} / 12 Months)`,
          trial_start_at: existingSub?.trial_start_at || trialFallback.trial_start_at,
          trial_end_at: existingSub?.trial_end_at || trialFallback.trial_end_at,
          subscription_start_at,
          subscription_end_at,
          amount: payment.amount,
          currency: 'INR',
          status: 'ACTIVE',
          grace_period_days: cfg?.subscription_grace_days ?? DEFAULT_SUBSCRIPTION_GRACE_DAYS,
          last_reminder_milestone: null,
        };

        if (existingSub) {
          await fsCommitUpdateDoc(fsCfg, req.rawIdToken!, 'distributor_subscriptions', payment.distributor_id, subUpdate, [
            'updated_at',
          ]);
        } else {
          await fsCommitSetDoc(fsCfg, req.rawIdToken!, 'distributor_subscriptions', payment.distributor_id, subUpdate, [
            'created_at',
            'updated_at',
          ]);
        }

        await writeAuditLog(fsCfg, req.rawIdToken!, {
          action: 'SUBSCRIPTION_PAYMENT_APPROVED',
          entityType: 'distributor_subscriptions',
          entityId: payment.distributor_id,
          actorUid: req.authUser!.uid,
          actorEmail: req.authUser!.email,
          actorRole: 'admin',
          details: `Approved UPI UTR ${payment.upi_reference} (₹${payment.amount}, receipt ${receiptNumber}). Annual subscription active until ${subscription_end_at}.`,
        });

        res.json({
          ok: true,
          status: 'VERIFIED',
          receipt_number: receiptNumber,
          subscription_end_at,
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to review subscription payment.' });
      }
    },
  );

  // --- 7. Admin Manual Subscription Adjustment (Extend Trial / Change Plan / Suspend) ---
  app.post(
    '/api/admin/subscriptions/:distributorId/adjust',
    requireAuth,
    rateLimit(60, 60_000),
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.role !== 'admin' || profile.status !== 'active') {
          res.status(403).json({ error: 'Admin authorization required.' });
          return;
        }
        const distributorId = req.params.distributorId;
        if (!SAFE_ID_REGEX.test(distributorId)) {
          res.status(400).json({ error: 'Invalid distributor ID.' });
          return;
        }
        const reason = String(req.body?.reason || '').trim().slice(0, 400);
        if (reason.length < 3) {
          res.status(400).json({ error: 'An audit reason (minimum 3 characters) is required for manual adjustments.' });
          return;
        }
        const action = String(req.body?.action || '').trim().toUpperCase();
        const existingSub = await fsGetDoc<DistributorSubscription>(
          fsCfg,
          req.rawIdToken!,
          'distributor_subscriptions',
          distributorId,
        ).catch(() => null);
        const nowIso = new Date().toISOString();
        const baseTrial = calculateOnboardingTrial(nowIso, DEFAULT_FREE_TRIAL_MONTHS);

        const nextDoc: Record<string, unknown> = {
          distributor_id: distributorId,
          plan_id: existingSub?.plan_id || 'ONBOARDING_FREE_3M',
          plan_name: existingSub?.plan_name || 'Onboarding Free Trial (3 Months)',
          trial_start_at: existingSub?.trial_start_at || baseTrial.trial_start_at,
          trial_end_at: existingSub?.trial_end_at || baseTrial.trial_end_at,
          subscription_start_at: existingSub?.subscription_start_at || null,
          subscription_end_at: existingSub?.subscription_end_at || null,
          amount: existingSub?.amount ?? 0,
          currency: 'INR',
          status: existingSub?.status || 'FREE_TRIAL_ACTIVE',
          grace_period_days: existingSub?.grace_period_days ?? DEFAULT_SUBSCRIPTION_GRACE_DAYS,
          adjustment_reason: reason,
        };

        if (action === 'EXTEND_TRIAL') {
          const days = Math.min(365, Math.max(1, Number(req.body?.extend_days) || 30));
          const baseDate = new Date(nextDoc.trial_end_at as string);
          const start = baseDate.getTime() > Date.now() ? baseDate : new Date();
          start.setUTCDate(start.getUTCDate() + days);
          nextDoc.trial_end_at = start.toISOString();
          nextDoc.status = 'FREE_TRIAL_ACTIVE';
        } else if (action === 'ACTIVATE_ANNUAL') {
          const renewal = calculateRenewalEndDate(existingSub?.subscription_end_at || existingSub?.trial_end_at, nowIso, 12);
          nextDoc.plan_id = 'ANNUAL_1999';
          nextDoc.plan_name = 'Annual Plan (Admin Activated)';
          nextDoc.subscription_start_at = renewal.subscription_start_at;
          nextDoc.subscription_end_at = renewal.subscription_end_at;
          nextDoc.amount = DEFAULT_ANNUAL_SUBSCRIPTION_PRICE;
          nextDoc.status = 'ACTIVE';
        } else if (action === 'SUSPEND') {
          nextDoc.status = 'SUSPENDED';
        } else if (action === 'RESTORE') {
          nextDoc.status = nextDoc.plan_id === 'ANNUAL_1999' ? 'ACTIVE' : 'FREE_TRIAL_ACTIVE';
        } else {
          res.status(400).json({ error: 'Invalid adjustment action.' });
          return;
        }

        if (existingSub) {
          await fsCommitUpdateDoc(fsCfg, req.rawIdToken!, 'distributor_subscriptions', distributorId, nextDoc, ['updated_at']);
        } else {
          await fsCommitSetDoc(fsCfg, req.rawIdToken!, 'distributor_subscriptions', distributorId, nextDoc, [
            'created_at',
            'updated_at',
          ]);
        }

        await writeAuditLog(fsCfg, req.rawIdToken!, {
          action: `SUBSCRIPTION_${action}`,
          entityType: 'distributor_subscriptions',
          entityId: distributorId,
          actorUid: req.authUser!.uid,
          actorEmail: req.authUser!.email,
          actorRole: 'admin',
          details: `Admin action ${action} on distributor ${distributorId}. Reason: ${reason}`,
        });

        res.json({ ok: true, subscription: nextDoc });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to adjust subscription.' });
      }
    },
  );

  // --- 8. Create Field Agent + Email Role Binding (Distributor or Admin) ---
  app.post('/api/distributor/field-agents', requireAuth, rateLimit(40, 60_000), async (req: AuthedRequest, res: Response) => {
    try {
      const profile = await resolveCallerProfile(fsCfg, req);
      if (!profile || profile.status !== 'active' || (profile.role !== 'distributor' && profile.role !== 'admin')) {
        res.status(403).json({ error: 'Distributor or Admin authorization required.' });
        return;
      }
      const distributorId =
        profile.role === 'admin' && typeof req.body?.distributor_id === 'string' && req.body.distributor_id.trim()
          ? req.body.distributor_id.trim()
          : profile.entity_id || '';
      if (!SAFE_ID_REGEX.test(distributorId)) {
        res.status(400).json({ error: 'Valid distributor ID required.' });
        return;
      }

      const name = String(req.body?.name || '').trim().slice(0, 160);
      const mobile = String(req.body?.mobile || '').trim().slice(0, 20);
      const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 200);
      const rawAreas = Array.isArray(req.body?.assigned_areas)
        ? req.body.assigned_areas
        : String(req.body?.assigned_areas || '').split(',');
      const assignedAreas = rawAreas
        .map((a: unknown) => String(a || '').trim())
        .filter(Boolean)
        .slice(0, 40);

      if (name.length < 2 || mobile.length < 8 || !email.includes('@')) {
        res.status(400).json({ error: 'Name, valid mobile number, and email address are required.' });
        return;
      }

      const dist = await fsGetDoc<Distributor>(fsCfg, req.rawIdToken!, 'distributors', distributorId).catch(() => null);
      const agentId = sanitizeId(`agent_${distributorId.slice(-8)}_${Date.now().toString(36)}`);
      const agentDoc: Record<string, unknown> = {
        agent_id: agentId,
        distributor_id: distributorId,
        distributor_name: dist?.name || distributorId,
        name,
        mobile,
        email,
        assigned_areas: assignedAreas,
        status: 'active',
        created_by: req.authUser!.uid,
      };
      await fsCommitSetDoc(fsCfg, req.rawIdToken!, 'field_agents', agentId, agentDoc, ['created_at', 'updated_at']);

      const bindingId = agentId;
      await fsCommitSetDoc(
        fsCfg,
        req.rawIdToken!,
        'email_role_bindings',
        bindingId,
        {
          binding_id: bindingId,
          email,
          role: 'field_agent',
          entity_id: agentId,
          display_name: name,
          status: 'active',
          created_by: req.authUser!.uid,
        },
        ['created_at', 'updated_at'],
      );

      await writeAuditLog(fsCfg, req.rawIdToken!, {
        action: 'FIELD_AGENT_CREATED',
        entityType: 'field_agents',
        entityId: agentId,
        actorUid: req.authUser!.uid,
        actorEmail: req.authUser!.email,
        actorRole: profile.role,
        details: `Created field agent ${name} (${email}) assigned to distributor ${distributorId}.`,
      });

      res.json({ ok: true, agent: agentDoc });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create field agent.' });
    }
  });

  // --- 9. Field Agent Submits Cash/Digital Collection (Strictly PENDING_RECONCILIATION) ---
  app.post(
    '/api/distributor/field-collections/submit',
    requireAuth,
    rateLimit(60, 60_000),
    proofUpload.single('proof'),
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.role !== 'field_agent' || profile.status !== 'active' || !profile.entity_id) {
          res.status(403).json({ error: 'Only active Field Agents can submit field collections.' });
          return;
        }
        const agent = await fsGetDoc<FieldAgent>(fsCfg, req.rawIdToken!, 'field_agents', profile.entity_id);
        if (!agent || agent.status !== 'active') {
          res.status(403).json({ error: 'Field agent account is inactive or suspended.' });
          return;
        }

        const retailerId = String(req.body?.retailer_id || '').trim();
        const amount = Number(req.body?.amount);
        const paymentMode = String(req.body?.payment_mode || 'CASH').trim().toUpperCase();
        const allowedModes = new Set(['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'OTHER']);
        if (!SAFE_ID_REGEX.test(retailerId)) {
          res.status(400).json({ error: 'Please select a valid retailer.' });
          return;
        }
        if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000) {
          res.status(400).json({ error: 'Collection amount must be a positive number.' });
          return;
        }
        if (!allowedModes.has(paymentMode)) {
          res.status(400).json({ error: 'Invalid payment mode.' });
          return;
        }

        const activeAssignId = `${agent.distributor_id}__${retailerId}`;
        const assignment = await fsGetDoc<{
          assignmentId: string;
          distributorId: string;
          fieldAgentId: string;
          retailerId: string;
          status: string;
        }>(fsCfg, req.rawIdToken!, 'field_agent_retailer_assignments', activeAssignId).catch(() => null);
        if (
          !assignment ||
          assignment.status !== 'ACTIVE' ||
          assignment.distributorId !== agent.distributor_id ||
          assignment.fieldAgentId !== agent.agent_id
        ) {
          res.status(403).json({
            error: 'This retailer is not actively assigned to you. Ask your distributor to assign it first.',
          });
          return;
        }

        const retailer = await fsGetDoc<Retailer>(fsCfg, req.rawIdToken!, 'retailers', retailerId).catch(() => null);
        if (!retailer) {
          res.status(404).json({ error: 'Assigned retailer record could not be loaded.' });
          return;
        }

        const collectionId = `col_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
        let proofPath: string | undefined;
        let proofName: string | undefined;
        const file = req.file;
        if (file && file.buffer && file.buffer.length > 0) {
          if (!ALLOWED_PROOF_MIMES.has(file.mimetype) || !isValidImageMagicBytes(file.buffer, file.mimetype)) {
            res.status(400).json({ error: 'Proof must be a valid PNG, JPG, WEBP, or PDF file.' });
            return;
          }
          const ext = mimeToExt(file.mimetype);
          proofPath = `collection-proofs/${agent.distributor_id}/${collectionId}/receipt.${ext}`;
          proofName = path.basename(file.originalname || `receipt.${ext}`).slice(0, 200);
          const localFile = safeResolveVaultFile(platformVaultDir, proofPath);
          if (localFile) {
            fs.mkdirSync(path.dirname(localFile), { recursive: true });
            fs.writeFileSync(localFile, file.buffer);
          }
          await fsStorageUploadBuffer({
            bucket: storageBucket,
            objectPath: proofPath,
            buffer: file.buffer,
            contentType: file.mimetype,
            idToken: req.rawIdToken!,
            customMetadata: {
              uploaded_by: req.authUser!.uid,
              distributor_id: agent.distributor_id,
              collection_id: collectionId,
            },
          }).catch(() => {});
        }

        const txRef = String(req.body?.transaction_reference || '').trim().slice(0, 120);
        const notes = String(req.body?.notes || '').trim().slice(0, 400);
        const collectionDate = String(req.body?.collection_date || new Date().toISOString().slice(0, 10)).slice(0, 32);

        const rawAllocMode = String(req.body?.allocation_mode || '').trim().toUpperCase();
        const allowedAllocModes = new Set<CollectionAllocationMode>([
          'SINGLE_INVOICE',
          'MULTI_INVOICE',
          'GENERAL_UNALLOCATED',
        ]);
        const allocationMode: CollectionAllocationMode | undefined = allowedAllocModes.has(
          rawAllocMode as CollectionAllocationMode,
        )
          ? (rawAllocMode as CollectionAllocationMode)
          : undefined;

        let parsedProposedAllocs: ProposedInvoiceAllocation[] = [];
        if (req.body?.proposed_allocations) {
          try {
            const raw =
              typeof req.body.proposed_allocations === 'string'
                ? JSON.parse(req.body.proposed_allocations)
                : req.body.proposed_allocations;
            if (Array.isArray(raw)) {
              parsedProposedAllocs = raw
                .slice(0, 30)
                .map((item: unknown) => {
                  const obj = (item || {}) as Record<string, unknown>;
                  return {
                    invoice_id: String(obj.invoice_id || '').trim(),
                    invoice_number: obj.invoice_number ? String(obj.invoice_number).trim().slice(0, 80) : undefined,
                    amount: roundCurrency(obj.amount ?? obj.allocated_amount),
                  };
                })
                .filter(
                  (entry: ProposedInvoiceAllocation) =>
                    SAFE_ID_REGEX.test(entry.invoice_id) && entry.amount > 0,
                );
            }
          } catch {
            parsedProposedAllocs = [];
          }
        }
        const proposedInvoiceIds = Array.from(
          new Set(parsedProposedAllocs.map((a) => a.invoice_id)),
        ).slice(0, 30);
        const isAdvancePayment =
          req.body?.is_advance_payment === true || req.body?.is_advance_payment === 'true';
        const resubmittedFromId = String(req.body?.resubmitted_from_collection_id || '').trim();
        const validResubmittedFromId = SAFE_ID_REGEX.test(resubmittedFromId) ? resubmittedFromId : undefined;

        // Enforce strict invoice-wise overpayment guard against live retailer statement
        const [retInvoices, retPayments, retAllocations, retAdjustments] = await Promise.all([
          fsRunQuery<Invoice>(
            fsCfg,
            req.rawIdToken!,
            'invoices',
            [
              { field: 'distributor_id', value: agent.distributor_id },
              { field: 'retailer_id', value: retailer.retailer_id },
            ],
            500,
          ).catch(() => [] as Invoice[]),
          fsRunQuery<PaymentRecord>(
            fsCfg,
            req.rawIdToken!,
            'payments',
            [
              { field: 'distributor_id', value: agent.distributor_id },
              { field: 'retailer_id', value: retailer.retailer_id },
            ],
            500,
          ).catch(() => [] as PaymentRecord[]),
          fsRunQuery<PaymentAllocation>(
            fsCfg,
            req.rawIdToken!,
            'payment_allocations',
            [
              { field: 'distributor_id', value: agent.distributor_id },
              { field: 'retailer_id', value: retailer.retailer_id },
            ],
            500,
          ).catch(() => [] as PaymentAllocation[]),
          fsRunQuery<CreditAdjustment>(
            fsCfg,
            req.rawIdToken!,
            'credit_adjustments',
            [
              { field: 'distributor_id', value: agent.distributor_id },
              { field: 'status', value: 'APPROVED' },
            ],
            300,
          ).catch(() => [] as CreditAdjustment[]),
        ]);

        const liveStmt = buildRetailerCompleteStatement({
          distributorId: agent.distributor_id,
          retailerId: retailer.retailer_id,
          retailer,
          invoices: retInvoices,
          payments: retPayments,
          allocations: retAllocations,
          adjustments: retAdjustments.filter((a) => a.retailer_id === retailer.retailer_id),
        });
        const openInvoiceBalanceById = new Map<string, number>(
          liveStmt.summary.open_invoices.map((inv) => [inv.invoice_id, inv.remaining_balance]),
        );

        const effectiveAllocMode: CollectionAllocationMode =
          allocationMode ||
          (parsedProposedAllocs.length > 1
            ? 'MULTI_INVOICE'
            : parsedProposedAllocs.length === 1
              ? 'SINGLE_INVOICE'
              : 'GENERAL_UNALLOCATED');

        const guardCheck = validateInvoiceWiseCollectionSubmission({
          amount,
          allocationMode: effectiveAllocMode,
          proposedAllocations: parsedProposedAllocs,
          openInvoiceBalanceById,
          isAdvancePayment,
        });
        if (!guardCheck.ok) {
          res.status(400).json({ error: guardCheck.error || 'Collection amount exceeds open invoice balance.' });
          return;
        }

        const colDoc: Record<string, unknown> = {
          collection_id: collectionId,
          distributor_id: agent.distributor_id,
          distributor_name: agent.distributor_name || agent.distributor_id,
          agent_id: agent.agent_id,
          agent_name: agent.name,
          retailer_id: retailer.retailer_id,
          retailer_name: retailer.shop_name,
          amount: Math.round(amount * 100) / 100,
          payment_mode: paymentMode,
          ...(txRef ? { transaction_reference: txRef } : {}),
          ...(notes ? { notes } : {}),
          ...(proofPath ? { proof_path: proofPath, proof_name: proofName } : {}),
          allocation_mode: effectiveAllocMode,
          ...(proposedInvoiceIds.length > 0 ? { proposed_invoice_ids: proposedInvoiceIds } : {}),
          ...(parsedProposedAllocs.length > 0 ? { proposed_allocations: parsedProposedAllocs } : {}),
          ...(isAdvancePayment ? { is_advance_payment: true } : {}),
          ...(validResubmittedFromId ? { resubmitted_from_collection_id: validResubmittedFromId } : {}),
          collection_date: collectionDate,
          submitted_by: req.authUser!.uid,
          status: 'PENDING_RECONCILIATION',
        };

        await fsCommitSetDoc(fsCfg, req.rawIdToken!, 'field_collections', collectionId, colDoc, [
          'submitted_at',
          'updated_at',
        ]);

        await writeAuditLog(fsCfg, req.rawIdToken!, {
          action: 'FIELD_COLLECTION_SUBMITTED',
          entityType: 'field_collections',
          entityId: collectionId,
          actorUid: req.authUser!.uid,
          actorEmail: req.authUser!.email,
          actorRole: 'field_agent',
          details: `Agent ${agent.name} submitted ₹${amount} (${paymentMode}) from ${retailer.shop_name}. Status: PENDING_RECONCILIATION.`,
        });

        res.json({
          ok: true,
          collection: colDoc,
          message: 'Collection submitted as PENDING_RECONCILIATION. Retailer balance updates only after distributor verification.',
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to submit collection.' });
      }
    },
  );

  // --- 10. Distributor/Admin Verifies or Rejects Field Collection (Idempotent Single Ledger Entry) ---
  app.post(
    '/api/distributor/field-collections/:collectionId/review',
    requireAuth,
    rateLimit(60, 60_000),
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.status !== 'active' || (profile.role !== 'distributor' && profile.role !== 'admin')) {
          res.status(403).json({ error: 'Distributor or Admin authorization required.' });
          return;
        }
        const collectionId = req.params.collectionId;
        if (!SAFE_ID_REGEX.test(collectionId)) {
          res.status(400).json({ error: 'Invalid collection ID.' });
          return;
        }
        const decision = String(req.body?.decision || '').trim().toUpperCase();
        const rejectionReason = String(req.body?.rejection_reason || '').trim().slice(0, 400);
        const correctionNote = String(req.body?.correction_note || '').trim().slice(0, 400);
        if (decision !== 'VERIFY' && decision !== 'REJECT' && decision !== 'REQUEST_CORRECTION') {
          res.status(400).json({ error: 'Decision must be VERIFY, REJECT, or REQUEST_CORRECTION.' });
          return;
        }
        if (decision === 'REJECT' && rejectionReason.length < 3) {
          res.status(400).json({ error: 'Please provide a rejection reason (minimum 3 characters).' });
          return;
        }
        if (decision === 'REQUEST_CORRECTION' && correctionNote.length < 3) {
          res.status(400).json({ error: 'Please provide a correction note (minimum 3 characters).' });
          return;
        }

        const col = await fsGetDoc<FieldCollection>(fsCfg, req.rawIdToken!, 'field_collections', collectionId);
        if (!col) {
          res.status(404).json({ error: 'Collection record not found.' });
          return;
        }
        if (profile.role === 'distributor' && col.distributor_id !== profile.entity_id) {
          res.status(403).json({ error: 'Cannot review a collection belonging to another distributor.' });
          return;
        }
        if (col.status !== 'PENDING_RECONCILIATION' && col.status !== 'CORRECTION_REQUESTED') {
          res.status(409).json({ error: `Collection is already ${col.status}.` });
          return;
        }

        if (decision === 'REQUEST_CORRECTION') {
          await fsCommitUpdateDoc(
            fsCfg,
            req.rawIdToken!,
            'field_collections',
            collectionId,
            {
              status: 'CORRECTION_REQUESTED',
              correction_note: correctionNote,
              verified_by: req.authUser!.uid,
            },
            ['updated_at'],
          );
          await writeAuditLog(fsCfg, req.rawIdToken!, {
            action: 'FIELD_COLLECTION_CORRECTION_REQUESTED',
            entityType: 'field_collections',
            entityId: collectionId,
            actorUid: req.authUser!.uid,
            actorEmail: req.authUser!.email,
            actorRole: profile.role,
            details: `Requested correction for collection ${collectionId} (₹${col.amount}). Note: ${correctionNote}`,
          });
          res.json({ ok: true, status: 'CORRECTION_REQUESTED', collection_id: collectionId });
          return;
        }

        if (decision === 'REJECT') {
          await fsCommitUpdateDoc(
            fsCfg,
            req.rawIdToken!,
            'field_collections',
            collectionId,
            {
              status: 'REJECTED',
              rejection_reason: rejectionReason,
              verified_by: req.authUser!.uid,
            },
            ['verified_at', 'updated_at'],
          );
          await writeAuditLog(fsCfg, req.rawIdToken!, {
            action: 'FIELD_COLLECTION_REJECTED',
            entityType: 'field_collections',
            entityId: collectionId,
            actorUid: req.authUser!.uid,
            actorEmail: req.authUser!.email,
            actorRole: profile.role,
            details: `Rejected collection ${collectionId} (₹${col.amount}). Reason: ${rejectionReason}`,
          });
          res.json({ ok: true, status: 'REJECTED', collection_id: collectionId });
          return;
        }

        // Single idempotent ledger payment record ID derived from collectionId — prevents double deduction
        const ledgerPaymentId = `pay_${collectionId}`;
        const existingPay = await fsGetDoc<PaymentRecord>(fsCfg, req.rawIdToken!, 'payments', ledgerPaymentId).catch(() => null);

        // Load retailer open invoices, verified payments, allocations, and adjustments to execute bill-wise allocation
        const [invoices, payments, allocations, adjustments] = await Promise.all([
          fsRunQuery<Invoice>(
            fsCfg,
            req.rawIdToken!,
            'invoices',
            [
              { field: 'distributor_id', value: col.distributor_id },
              { field: 'retailer_id', value: col.retailer_id },
            ],
            500,
          ).catch(() => [] as Invoice[]),
          fsRunQuery<PaymentRecord>(
            fsCfg,
            req.rawIdToken!,
            'payments',
            [
              { field: 'distributor_id', value: col.distributor_id },
              { field: 'retailer_id', value: col.retailer_id },
            ],
            500,
          ).catch(() => [] as PaymentRecord[]),
          fsRunQuery<PaymentAllocation>(
            fsCfg,
            req.rawIdToken!,
            'payment_allocations',
            [
              { field: 'distributor_id', value: col.distributor_id },
              { field: 'retailer_id', value: col.retailer_id },
            ],
            500,
          ).catch(() => [] as PaymentAllocation[]),
          fsRunQuery<CreditAdjustment>(
            fsCfg,
            req.rawIdToken!,
            'credit_adjustments',
            [
              { field: 'distributor_id', value: col.distributor_id },
              { field: 'status', value: 'APPROVED' },
            ],
            300,
          ).catch(() => [] as CreditAdjustment[]),
        ]);

        const currentStatement = buildRetailerCompleteStatement({
          distributorId: col.distributor_id,
          retailerId: col.retailer_id,
          invoices,
          payments,
          allocations,
          adjustments: adjustments.filter((a) => a.retailer_id === col.retailer_id),
        });

        // Determine allocation policy from distributor review payload or fallback to agent's proposed allocations / OLDEST_FIRST
        const requestedPolicyRaw = String(req.body?.allocation_policy || '').trim().toUpperCase();
        const requestedManualRaw = Array.isArray(req.body?.allocations) ? req.body.allocations : null;
        const requestedManual = requestedManualRaw
          ? requestedManualRaw
              .map((item: unknown) => {
                const obj = (item || {}) as Record<string, unknown>;
                return {
                  invoice_id: String(obj.invoice_id || '').trim(),
                  amount: roundCurrency(obj.amount ?? obj.allocated_amount),
                };
              })
              .filter((x: { invoice_id: string; amount: number }) => SAFE_ID_REGEX.test(x.invoice_id) && x.amount > 0)
          : (col.proposed_allocations || [])
              .map((a) => ({
                invoice_id: String(a.invoice_id || '').trim(),
                amount: roundCurrency(a.amount),
              }))
              .filter((x) => SAFE_ID_REGEX.test(x.invoice_id) && x.amount > 0);

        let chosenPolicy: AllocationPolicy = 'OLDEST_FIRST';
        if (
          ['MANUAL', 'OLDEST_FIRST', 'DIRECT_INVOICE', 'UNALLOCATED'].includes(requestedPolicyRaw)
        ) {
          chosenPolicy = requestedPolicyRaw as AllocationPolicy;
        } else if (col.allocation_mode === 'GENERAL_UNALLOCATED' && requestedManual.length === 0) {
          chosenPolicy = currentStatement.summary.open_invoices.length > 0 ? 'OLDEST_FIRST' : 'UNALLOCATED';
        } else if (requestedManual.length > 0) {
          chosenPolicy = 'MANUAL';
        } else if (currentStatement.summary.open_invoices.length === 0) {
          chosenPolicy = 'UNALLOCATED';
        }

        let plan = planPaymentAllocations({
          amount: col.amount,
          policy: chosenPolicy,
          openInvoices: currentStatement.summary.open_invoices,
          targetInvoiceId: requestedManual[0]?.invoice_id,
          manualAllocations: requestedManual,
        });

        // If distributor didn't pass explicit manual overrides and agent's proposed invoices are stale/paid, gracefully fall back to OLDEST_FIRST
        if (!plan.ok && !requestedPolicyRaw && !requestedManualRaw) {
          plan = planPaymentAllocations({
            amount: col.amount,
            policy: currentStatement.summary.open_invoices.length > 0 ? 'OLDEST_FIRST' : 'UNALLOCATED',
            openInvoices: currentStatement.summary.open_invoices,
          });
        }
        if (!plan.ok) {
          res.status(400).json({ error: plan.error || 'Invalid bill-wise allocation for this collection.' });
          return;
        }

        const createdAllocations: PaymentAllocation[] = [];
        const receiptNumber = `RCP-${(col.collection_date || new Date().toISOString().slice(0, 10)).replace(/-/g, '')}-${collectionId.slice(-5).toUpperCase()}`;

        if (!existingPay) {
          const method: PaymentMethod = (
            ['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'OTHER'].includes(col.payment_mode)
              ? col.payment_mode
              : 'OTHER'
          ) as PaymentMethod;
          const primaryInvoiceId =
            plan.allocations.length === 1
              ? plan.allocations[0].invoice_id
              : plan.allocations.length > 1
                ? 'MULTI_INVOICE'
                : 'UNALLOCATED';

          const paymentPayload: Record<string, unknown> = {
            payment_id: ledgerPaymentId,
            invoice_id: primaryInvoiceId,
            distributor_id: col.distributor_id,
            retailer_id: col.retailer_id,
            amount: col.amount,
            method,
            reference_number: col.transaction_reference || `COL-${collectionId.slice(-8).toUpperCase()}`,
            status: 'VERIFIED',
            submitted_by: req.authUser!.uid,
            verified_by: req.authUser!.uid,
            payment_date: col.collection_date,
            collection_id: collectionId,
            agent_id: col.agent_id,
            ...(col.agent_name ? { agent_name: col.agent_name } : {}),
            allocation_status: plan.allocation_status,
            allocated_amount: plan.allocated_amount,
            unallocated_amount: plan.unallocated_amount,
            allocation_policy: plan.policy,
            is_advance: plan.is_advance,
            receipt_number: receiptNumber,
            invoice_allocations_summary: plan.invoice_allocations_summary,
            notes: `Verified field collection by ${col.agent_name || col.agent_id} on ${col.collection_date}.`.slice(0, 400),
          };

          await fsCommitSetDoc(
            fsCfg,
            req.rawIdToken!,
            'payments',
            ledgerPaymentId,
            paymentPayload,
            ['verified_at', 'created_at', 'updated_at'],
          );

          for (let idx = 0; idx < plan.allocations.length; idx++) {
            const line = plan.allocations[idx];
            const allocationId = `alloc_${ledgerPaymentId}_${idx + 1}`;
            const allocPayload: Record<string, unknown> = {
              allocation_id: allocationId,
              payment_id: ledgerPaymentId,
              collection_id: collectionId,
              distributor_id: col.distributor_id,
              retailer_id: col.retailer_id,
              invoice_id: line.invoice_id,
              invoice_number: line.invoice_number,
              allocated_amount: line.allocated_amount,
              allocation_policy: plan.policy,
              status: 'ACTIVE',
              created_by: req.authUser!.uid,
            };
            await fsCommitSetDoc(
              fsCfg,
              req.rawIdToken!,
              'payment_allocations',
              allocationId,
              allocPayload,
              ['created_at', 'updated_at'],
            );
            createdAllocations.push({
              ...(allocPayload as unknown as PaymentAllocation),
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            });
          }

          const nowIso = new Date().toISOString();
          await syncAffectedInvoicesAfterAllocation({
            fsCfg,
            idToken: req.rawIdToken!,
            distributorId: col.distributor_id,
            retailerId: col.retailer_id,
            affectedInvoiceIds: plan.allocations.map((a) => a.invoice_id),
            allInvoices: invoices,
            allPayments: [
              ...payments,
              {
                ...(paymentPayload as unknown as PaymentRecord),
                verified_at: nowIso,
                created_at: nowIso,
                updated_at: nowIso,
              },
            ],
            allAllocations: [...allocations, ...createdAllocations],
            allAdjustments: adjustments.filter((a) => a.retailer_id === col.retailer_id),
          });
        }

        await fsCommitUpdateDoc(
          fsCfg,
          req.rawIdToken!,
          'field_collections',
          collectionId,
          {
            status: 'VERIFIED',
            ledger_payment_id: ledgerPaymentId,
            verified_by: req.authUser!.uid,
          },
          ['verified_at', 'updated_at'],
        );

        await writeAuditLog(fsCfg, req.rawIdToken!, {
          action: 'FIELD_COLLECTION_VERIFIED',
          entityType: 'field_collections',
          entityId: collectionId,
          actorUid: req.authUser!.uid,
          actorEmail: req.authUser!.email,
          actorRole: profile.role,
          details: `Verified field collection ${collectionId} (₹${col.amount}, ${col.payment_mode}) -> payment ${ledgerPaymentId} (${plan.policy}: ${plan.invoice_allocations_summary}).`,
        });

        res.json({
          ok: true,
          status: 'VERIFIED',
          ledger_payment_id: ledgerPaymentId,
          receipt_number: receiptNumber,
          allocation_status: plan.allocation_status,
          allocated_amount: plan.allocated_amount,
          unallocated_amount: plan.unallocated_amount,
          allocations: createdAllocations,
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to review field collection.' });
      }
    },
  );

  // --- 11. Authenticated Proof File Viewer (Subscription Screenshots & Collection Receipts) ---
  app.get('/api/platform/proof-file', requireAuth, rateLimit(120, 60_000), async (req: AuthedRequest, res: Response) => {
    try {
      const profile = await resolveCallerProfile(fsCfg, req);
      if (!profile || profile.status !== 'active') {
        res.status(403).json({ error: 'Active account required.' });
        return;
      }
      const relPath = String(req.query.path || '').trim().replace(/^\/+/, '');
      if (!relPath || (!relPath.startsWith('subscription-proofs/') && !relPath.startsWith('collection-proofs/'))) {
        res.status(400).json({ error: 'Invalid proof path.' });
        return;
      }
      const parts = relPath.split('/');
      const pathDistributorId = parts[1] || '';

      if (profile.role === 'distributor' && profile.entity_id !== pathDistributorId) {
        res.status(403).json({ error: 'Access denied to another distributor proof file.' });
        return;
      }
      if (profile.role === 'field_agent') {
        if (!relPath.startsWith('collection-proofs/') || !profile.entity_id) {
          res.status(403).json({ error: 'Access denied.' });
          return;
        }
        const agent = await fsGetDoc<FieldAgent>(fsCfg, req.rawIdToken!, 'field_agents', profile.entity_id).catch(() => null);
        if (!agent || agent.distributor_id !== pathDistributorId) {
          res.status(403).json({ error: 'Access denied.' });
          return;
        }
      }
      if (profile.role !== 'admin' && profile.role !== 'distributor' && profile.role !== 'field_agent') {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }

      const localFile = safeResolveVaultFile(platformVaultDir, relPath);
      if (localFile && fs.existsSync(localFile)) {
        res.setHeader('Content-Type', extToMime(path.extname(localFile)));
        res.setHeader('Cache-Control', 'private, max-age=120');
        res.send(fs.readFileSync(localFile));
        return;
      }
      const remote = await downloadFromFirebaseStorage(storageBucket, relPath, req.rawIdToken!);
      if (remote) {
        res.setHeader('Content-Type', remote.contentType);
        res.setHeader('Cache-Control', 'private, max-age=120');
        res.send(remote.buffer);
        return;
      }
      res.status(404).json({ error: 'Proof file not found.' });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to retrieve proof file.' });
    }
  });
}
