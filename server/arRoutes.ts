import type { Express, Request, RequestHandler, Response } from 'express';
import crypto from 'node:crypto';
import {
  fsCommitSetDoc,
  fsCommitUpdateDoc,
  fsGetDoc,
  fsRunQuery,
  type FsConfig,
} from './firestoreRest.ts';
import type {
  AllocationPolicy,
  CreditAdjustment,
  DistributorRetailerMapping,
  FieldAgent,
  FieldAgentRetailerAssignment,
  FieldCollection,
  Invoice,
  PaymentAllocation,
  PaymentMethod,
  PaymentRecord,
  Retailer,
  UserProfile,
} from '../src/types/domain.ts';
import {
  buildRetailerCompleteStatement,
  computeDistributorARKpis,
  computeUpdatedInvoicePaymentFields,
  planPaymentAllocations,
  roundCurrency,
  type RetailerARSummary,
} from '../src/utils/accountsReceivable.ts';
import { syncInvoiceCollectionAssignmentsAfterPayment } from './territoryCollectionRoutes.ts';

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
const ALLOWED_METHODS = new Set<PaymentMethod>([
  'CASH',
  'UPI',
  'NEFT',
  'RTGS',
  'IMPS',
  'BANK_TRANSFER',
  'CHEQUE',
  'GATEWAY',
  'OTHER',
]);
const ALLOWED_POLICIES = new Set<AllocationPolicy>([
  'MANUAL',
  'OLDEST_FIRST',
  'DIRECT_INVOICE',
  'UNALLOCATED',
  'ADJUSTMENT_REALLOCATION',
]);

async function resolveCallerProfile(fsCfg: FsConfig, req: AuthedRequest): Promise<UserProfile | null> {
  if (!req.authUser || !req.rawIdToken) return null;
  const profile = await fsGetDoc<UserProfile>(fsCfg, req.rawIdToken, 'users', req.authUser.uid).catch(() => null);
  if (profile) return profile;
  if (req.authUser.email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL && req.authUser.email_verified) {
    return {
      uid: req.authUser.uid,
      email: req.authUser.email,
      display_name: 'Platform Admin',
      role: 'admin',
      status: 'active',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
  }
  return null;
}

function resolveTargetDistributorId(profile: UserProfile, queryOrBodyDistId: unknown): string | null {
  if (profile.role === 'distributor') {
    return profile.entity_id || null;
  }
  if (profile.role === 'admin') {
    const requested = String(queryOrBodyDistId || '').trim();
    return requested && SAFE_ID_REGEX.test(requested) ? requested : null;
  }
  return null;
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
  const auditId = `aud_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  await fsCommitSetDoc(
    fsCfg,
    idToken,
    'audit_logs',
    auditId,
    {
      audit_id: auditId,
      action: params.action,
      entity_type: params.entityType,
      entity_id: params.entityId,
      actor_uid: params.actorUid,
      ...(params.actorEmail ? { actor_email: params.actorEmail } : {}),
      actor_role: params.actorRole,
      details: params.details.slice(0, 580),
    },
    ['created_at'],
  ).catch(() => {});
}

export async function syncAffectedInvoicesAfterAllocation(params: {
  fsCfg: FsConfig;
  idToken: string;
  distributorId: string;
  retailerId: string;
  affectedInvoiceIds: string[];
  allInvoices: Invoice[];
  allPayments: PaymentRecord[];
  allAllocations: PaymentAllocation[];
  allAdjustments: CreditAdjustment[];
}): Promise<void> {
  const {
    fsCfg,
    idToken,
    distributorId,
    retailerId,
    affectedInvoiceIds,
    allInvoices,
    allPayments,
    allAllocations,
    allAdjustments,
  } = params;

  if (affectedInvoiceIds.length === 0) return;

  const updatedStatement = buildRetailerCompleteStatement({
    distributorId,
    retailerId,
    invoices: allInvoices,
    payments: allPayments,
    allocations: allAllocations,
    adjustments: allAdjustments,
  });

  const rowById = new Map(updatedStatement.invoices.map((r) => [r.invoice_id, r]));
  const invById = new Map(allInvoices.map((i) => [i.invoice_id, i]));

  const syncedForTasks: Array<{ invoice_id: string; paid_amount: number; remaining_balance: number }> = [];

  for (const invId of new Set(affectedInvoiceIds)) {
    const inv = invById.get(invId);
    const row = rowById.get(invId);
    if (!inv || !row) continue;

    const nextFields = computeUpdatedInvoicePaymentFields({
      invoice: inv,
      totalPaidAgainstInvoice: row.paid_amount,
      approvedAdjustmentsAmount: row.credit_adjustments_amount,
    });

    syncedForTasks.push({
      invoice_id: invId,
      paid_amount: row.paid_amount,
      remaining_balance: row.remaining_balance,
    });

    await fsCommitUpdateDoc(
      fsCfg,
      idToken,
      'invoices',
      invId,
      {
        payment_status: nextFields.payment_status,
        verified_payments_applied: nextFields.verified_payments_applied,
        approved_adjustments_applied: nextFields.approved_adjustments_applied,
        total_pending_amount: nextFields.total_pending_amount,
        balance_status: nextFields.balance_status,
        reconciliation_required: false,
      },
      ['updated_at'],
    ).catch((err) => {
      console.warn(`[AR] Failed to sync invoice ${invId} payment status:`, err instanceof Error ? err.message : err);
    });
  }

  if (syncedForTasks.length > 0) {
    await syncInvoiceCollectionAssignmentsAfterPayment({
      fsCfg,
      idToken,
      distributorId,
      affectedInvoices: syncedForTasks,
    }).catch(() => {});
  }
}

export function registerAccountsReceivableRoutes(params: {
  app: Express;
  fsCfg: FsConfig;
  requireAuth: RequestHandler;
  rateLimit: (max: number, windowMs: number) => RequestHandler;
}): void {
  const { app, fsCfg, requireAuth, rateLimit } = params;

  // --- 1. Distributor Retailer Outstanding & Payments Overview ---
  app.get(
    '/api/distributor/ar/overview',
    rateLimit(90, 60_000),
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.status !== 'active' || (profile.role !== 'distributor' && profile.role !== 'admin')) {
          res.status(403).json({ error: 'Distributor or Admin authorization required.' });
          return;
        }
        const distributorId = resolveTargetDistributorId(profile, req.query.distributor_id);
        if (!distributorId) {
          res.status(400).json({ error: 'Valid distributor_id is required.' });
          return;
        }

        const [
          mappings,
          invoices,
          payments,
          allocations,
          adjustments,
          collections,
          agents,
          assignments,
        ] = await Promise.all([
          fsRunQuery<DistributorRetailerMapping>(
            fsCfg,
            req.rawIdToken!,
            'distributor_retailer_mapping',
            [{ field: 'distributor_id', value: distributorId }],
            500,
          ).catch(() => [] as DistributorRetailerMapping[]),
          fsRunQuery<Invoice>(
            fsCfg,
            req.rawIdToken!,
            'invoices',
            [{ field: 'distributor_id', value: distributorId }],
            1000,
          ).catch(() => [] as Invoice[]),
          fsRunQuery<PaymentRecord>(
            fsCfg,
            req.rawIdToken!,
            'payments',
            [{ field: 'distributor_id', value: distributorId }],
            1000,
          ).catch(() => [] as PaymentRecord[]),
          fsRunQuery<PaymentAllocation>(
            fsCfg,
            req.rawIdToken!,
            'payment_allocations',
            [{ field: 'distributor_id', value: distributorId }],
            1000,
          ).catch(() => [] as PaymentAllocation[]),
          fsRunQuery<CreditAdjustment>(
            fsCfg,
            req.rawIdToken!,
            'credit_adjustments',
            [
              { field: 'distributor_id', value: distributorId },
              { field: 'status', value: 'APPROVED' },
            ],
            500,
          ).catch(() => [] as CreditAdjustment[]),
          fsRunQuery<FieldCollection>(
            fsCfg,
            req.rawIdToken!,
            'field_collections',
            [{ field: 'distributor_id', value: distributorId }],
            500,
          ).catch(() => [] as FieldCollection[]),
          fsRunQuery<FieldAgent>(
            fsCfg,
            req.rawIdToken!,
            'field_agents',
            [{ field: 'distributor_id', value: distributorId }],
            200,
          ).catch(() => [] as FieldAgent[]),
          fsRunQuery<FieldAgentRetailerAssignment>(
            fsCfg,
            req.rawIdToken!,
            'field_agent_retailer_assignments',
            [
              { field: 'distributorId', value: distributorId },
              { field: 'status', value: 'ACTIVE' },
            ],
            500,
          ).catch(() => [] as FieldAgentRetailerAssignment[]),
        ]);

        // Collect every retailer_id mapped or referenced in invoices/payments/collections for this distributor
        const retailerIds = new Set<string>();
        const mappingByRetailer = new Map<string, DistributorRetailerMapping>();
        for (const m of mappings) {
          if (m.relationship_status === 'INACTIVE') continue;
          if (m.retailer_id) {
            retailerIds.add(m.retailer_id);
            mappingByRetailer.set(m.retailer_id, m);
          }
        }
        for (const inv of invoices) {
          if (inv.retailer_id && SAFE_ID_REGEX.test(inv.retailer_id)) {
            retailerIds.add(inv.retailer_id);
          }
        }
        for (const p of payments) {
          if (p.retailer_id && SAFE_ID_REGEX.test(p.retailer_id)) {
            retailerIds.add(p.retailer_id);
          }
        }

        const agentById = new Map(agents.map((a) => [a.agent_id, a]));
        const assignmentByRetailer = new Map<string, FieldAgentRetailerAssignment>();
        for (const asgn of assignments) {
          assignmentByRetailer.set(asgn.retailerId, asgn);
        }

        // Load retailer master docs cleanly in parallel batches
        const retailerIdList = Array.from(retailerIds);
        const retailerDocs = new Map<string, Retailer>();
        const chunkSize = 25;
        for (let i = 0; i < retailerIdList.length; i += chunkSize) {
          const chunk = retailerIdList.slice(i, i + chunkSize);
          const fetched = await Promise.all(
            chunk.map((rid) => fsGetDoc<Retailer>(fsCfg, req.rawIdToken!, 'retailers', rid).catch(() => null)),
          );
          for (const doc of fetched) {
            if (doc && doc.retailer_id) {
              retailerDocs.set(doc.retailer_id, doc);
            }
          }
        }

        const asOfDate = new Date().toISOString().slice(0, 10);
        const retailerSummaries: RetailerARSummary[] = [];

        for (const rid of retailerIdList) {
          const retailer = retailerDocs.get(rid) || null;
          const mapping = mappingByRetailer.get(rid) || null;
          const activeAssign = assignmentByRetailer.get(rid);
          const assignedAgent = activeAssign ? agentById.get(activeAssign.fieldAgentId) || null : null;

          const stmt = buildRetailerCompleteStatement({
            distributorId,
            retailerId: rid,
            retailer,
            mapping,
            assignedAgent,
            invoices,
            payments,
            allocations,
            adjustments,
            fieldCollections: collections,
            asOfDate,
          });
          retailerSummaries.push(stmt.summary);
        }

        // Sort: Overdue first, then highest outstanding descending, then alphabetical
        retailerSummaries.sort((a, b) => {
          if (a.overdue_amount !== b.overdue_amount) return b.overdue_amount - a.overdue_amount;
          if (a.total_outstanding !== b.total_outstanding) return b.total_outstanding - a.total_outstanding;
          return a.shop_name.localeCompare(b.shop_name);
        });

        const kpis = computeDistributorARKpis({
          distributorId,
          retailerSummaries,
          payments,
          fieldCollections: collections,
          asOfDate,
        });

        res.json({
          distributor_id: distributorId,
          as_of_date: asOfDate,
          kpis,
          retailers: retailerSummaries,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to load accounts receivable overview.',
        });
      }
    },
  );

  // --- 2. Retailer Complete Account Statement (Distributor / Admin) ---
  app.get(
    '/api/distributor/ar/retailers/:retailerId/statement',
    rateLimit(90, 60_000),
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.status !== 'active' || (profile.role !== 'distributor' && profile.role !== 'admin')) {
          res.status(403).json({ error: 'Distributor or Admin authorization required.' });
          return;
        }
        const distributorId = resolveTargetDistributorId(profile, req.query.distributor_id);
        const retailerId = String(req.params.retailerId || '').trim();
        if (!distributorId || !SAFE_ID_REGEX.test(retailerId)) {
          res.status(400).json({ error: 'Valid distributor_id and retailerId are required.' });
          return;
        }

        const [
          retailer,
          mapping,
          invoices,
          payments,
          allocations,
          adjustments,
          collections,
          assignment,
        ] = await Promise.all([
          fsGetDoc<Retailer>(fsCfg, req.rawIdToken!, 'retailers', retailerId).catch(() => null),
          fsGetDoc<DistributorRetailerMapping>(
            fsCfg,
            req.rawIdToken!,
            'distributor_retailer_mapping',
            `${distributorId}__${retailerId}`,
          ).catch(() => null),
          fsRunQuery<Invoice>(
            fsCfg,
            req.rawIdToken!,
            'invoices',
            [
              { field: 'distributor_id', value: distributorId },
              { field: 'retailer_id', value: retailerId },
            ],
            500,
          ).catch(() => [] as Invoice[]),
          fsRunQuery<PaymentRecord>(
            fsCfg,
            req.rawIdToken!,
            'payments',
            [
              { field: 'distributor_id', value: distributorId },
              { field: 'retailer_id', value: retailerId },
            ],
            500,
          ).catch(() => [] as PaymentRecord[]),
          fsRunQuery<PaymentAllocation>(
            fsCfg,
            req.rawIdToken!,
            'payment_allocations',
            [
              { field: 'distributor_id', value: distributorId },
              { field: 'retailer_id', value: retailerId },
            ],
            500,
          ).catch(() => [] as PaymentAllocation[]),
          fsRunQuery<CreditAdjustment>(
            fsCfg,
            req.rawIdToken!,
            'credit_adjustments',
            [
              { field: 'distributor_id', value: distributorId },
              { field: 'status', value: 'APPROVED' },
            ],
            300,
          ).catch(() => [] as CreditAdjustment[]),
          fsRunQuery<FieldCollection>(
            fsCfg,
            req.rawIdToken!,
            'field_collections',
            [
              { field: 'distributor_id', value: distributorId },
              { field: 'retailer_id', value: retailerId },
            ],
            200,
          ).catch(() => [] as FieldCollection[]),
          fsGetDoc<FieldAgentRetailerAssignment>(
            fsCfg,
            req.rawIdToken!,
            'field_agent_retailer_assignments',
            `${distributorId}__${retailerId}`,
          ).catch(() => null),
        ]);

        let assignedAgent: FieldAgent | null = null;
        if (assignment && assignment.status === 'ACTIVE' && assignment.fieldAgentId) {
          assignedAgent = await fsGetDoc<FieldAgent>(
            fsCfg,
            req.rawIdToken!,
            'field_agents',
            assignment.fieldAgentId,
          ).catch(() => null);
        }

        const asOfDate = new Date().toISOString().slice(0, 10);
        const statement = buildRetailerCompleteStatement({
          distributorId,
          retailerId,
          retailer,
          mapping,
          assignedAgent,
          invoices,
          payments,
          allocations,
          adjustments: adjustments.filter((a) => a.retailer_id === retailerId),
          fieldCollections: collections,
          asOfDate,
        });

        res.json({
          distributor_id: distributorId,
          as_of_date: asOfDate,
          ...statement,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to load retailer account statement.',
        });
      }
    },
  );

  // --- 3. Distributor / Admin Direct Bill-Wise Payment Recording ---
  app.post(
    '/api/distributor/ar/payments/record',
    rateLimit(60, 60_000),
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.status !== 'active' || (profile.role !== 'distributor' && profile.role !== 'admin')) {
          res.status(403).json({ error: 'Distributor or Admin authorization required.' });
          return;
        }
        const distributorId = resolveTargetDistributorId(profile, req.body?.distributor_id);
        const retailerId = String(req.body?.retailer_id || '').trim();
        const amount = roundCurrency(req.body?.amount);
        const method = String(req.body?.method || 'UPI').trim().toUpperCase() as PaymentMethod;
        const referenceNumber = String(req.body?.reference_number || '').trim().slice(0, 120);
        const paymentDate = String(req.body?.payment_date || new Date().toISOString().slice(0, 10)).trim().slice(0, 32);
        const notes = String(req.body?.notes || '').trim().slice(0, 400);
        const rawPolicy = String(req.body?.allocation_policy || 'OLDEST_FIRST').trim().toUpperCase() as AllocationPolicy;
        const targetInvoiceId = String(req.body?.invoice_id || '').trim();
        const rawManual = Array.isArray(req.body?.allocations) ? req.body.allocations : [];

        if (!distributorId || !SAFE_ID_REGEX.test(retailerId)) {
          res.status(400).json({ error: 'Valid distributor_id and retailer_id are required.' });
          return;
        }
        if (amount <= 0 || amount > 1_000_000_000) {
          res.status(400).json({ error: 'Payment amount must be greater than zero.' });
          return;
        }
        if (!ALLOWED_METHODS.has(method)) {
          res.status(400).json({ error: 'Invalid payment method.' });
          return;
        }
        if (!ALLOWED_POLICIES.has(rawPolicy)) {
          res.status(400).json({ error: 'Invalid allocation policy.' });
          return;
        }

        const effectiveRef =
          referenceNumber.length >= 3
            ? referenceNumber
            : `${method}-${Date.now().toString(36).toUpperCase()}`;

        const [invoices, payments, allocations, adjustments] = await Promise.all([
          fsRunQuery<Invoice>(
            fsCfg,
            req.rawIdToken!,
            'invoices',
            [
              { field: 'distributor_id', value: distributorId },
              { field: 'retailer_id', value: retailerId },
            ],
            500,
          ),
          fsRunQuery<PaymentRecord>(
            fsCfg,
            req.rawIdToken!,
            'payments',
            [
              { field: 'distributor_id', value: distributorId },
              { field: 'retailer_id', value: retailerId },
            ],
            500,
          ),
          fsRunQuery<PaymentAllocation>(
            fsCfg,
            req.rawIdToken!,
            'payment_allocations',
            [
              { field: 'distributor_id', value: distributorId },
              { field: 'retailer_id', value: retailerId },
            ],
            500,
          ),
          fsRunQuery<CreditAdjustment>(
            fsCfg,
            req.rawIdToken!,
            'credit_adjustments',
            [
              { field: 'distributor_id', value: distributorId },
              { field: 'status', value: 'APPROVED' },
            ],
            300,
          ).catch(() => [] as CreditAdjustment[]),
        ]);

        const currentStatement = buildRetailerCompleteStatement({
          distributorId,
          retailerId,
          invoices,
          payments,
          allocations,
          adjustments: adjustments.filter((a) => a.retailer_id === retailerId),
        });

        const manualAllocations = rawManual
          .map((item: unknown) => {
            const obj = (item || {}) as Record<string, unknown>;
            return {
              invoice_id: String(obj.invoice_id || '').trim(),
              amount: roundCurrency(obj.amount ?? obj.allocated_amount),
            };
          })
          .filter((x: { invoice_id: string; amount: number }) => SAFE_ID_REGEX.test(x.invoice_id) && x.amount > 0);

        const plan = planPaymentAllocations({
          amount,
          policy: rawPolicy,
          openInvoices: currentStatement.summary.open_invoices,
          targetInvoiceId: SAFE_ID_REGEX.test(targetInvoiceId) ? targetInvoiceId : undefined,
          manualAllocations,
        });

        if (!plan.ok) {
          res.status(400).json({ error: plan.error || 'Unable to plan payment allocation.' });
          return;
        }

        const paymentId = `pay_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
        const receiptNumber = `RCP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${paymentId.slice(-5).toUpperCase()}`;
        const primaryInvoiceId =
          plan.allocations.length === 1
            ? plan.allocations[0].invoice_id
            : plan.allocations.length > 1
              ? 'MULTI_INVOICE'
              : 'UNALLOCATED';

        const paymentDoc: Record<string, unknown> = {
          payment_id: paymentId,
          invoice_id: primaryInvoiceId,
          distributor_id: distributorId,
          retailer_id: retailerId,
          amount,
          method,
          reference_number: effectiveRef,
          status: 'VERIFIED',
          submitted_by: req.authUser!.uid,
          verified_by: req.authUser!.uid,
          payment_date: paymentDate,
          allocation_status: plan.allocation_status,
          allocated_amount: plan.allocated_amount,
          unallocated_amount: plan.unallocated_amount,
          allocation_policy: plan.policy,
          is_advance: plan.is_advance,
          receipt_number: receiptNumber,
          invoice_allocations_summary: plan.invoice_allocations_summary,
          ...(notes ? { notes } : {}),
        };

        await fsCommitSetDoc(fsCfg, req.rawIdToken!, 'payments', paymentId, paymentDoc, [
          'verified_at',
          'created_at',
          'updated_at',
        ]);

        const createdAllocations: PaymentAllocation[] = [];
        for (let idx = 0; idx < plan.allocations.length; idx++) {
          const line = plan.allocations[idx];
          const allocationId = `alloc_${paymentId}_${idx + 1}`;
          const allocDoc: Record<string, unknown> = {
            allocation_id: allocationId,
            payment_id: paymentId,
            distributor_id: distributorId,
            retailer_id: retailerId,
            invoice_id: line.invoice_id,
            invoice_number: line.invoice_number,
            allocated_amount: line.allocated_amount,
            allocation_policy: plan.policy,
            status: 'ACTIVE',
            created_by: req.authUser!.uid,
            ...(notes ? { notes } : {}),
          };
          await fsCommitSetDoc(fsCfg, req.rawIdToken!, 'payment_allocations', allocationId, allocDoc, [
            'created_at',
            'updated_at',
          ]);
          createdAllocations.push({
            ...(allocDoc as unknown as PaymentAllocation),
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          });
        }

        const nowIso = new Date().toISOString();
        const nextPayments: PaymentRecord[] = [
          ...payments,
          {
            ...(paymentDoc as unknown as PaymentRecord),
            verified_at: nowIso,
            created_at: nowIso,
            updated_at: nowIso,
          },
        ];
        const nextAllocations: PaymentAllocation[] = [...allocations, ...createdAllocations];

        await syncAffectedInvoicesAfterAllocation({
          fsCfg,
          idToken: req.rawIdToken!,
          distributorId,
          retailerId,
          affectedInvoiceIds: plan.allocations.map((a) => a.invoice_id),
          allInvoices: invoices,
          allPayments: nextPayments,
          allAllocations: nextAllocations,
          allAdjustments: adjustments.filter((a) => a.retailer_id === retailerId),
        });

        await writeAuditLog(fsCfg, req.rawIdToken!, {
          action: 'DISTRIBUTOR_PAYMENT_RECORDED',
          entityType: 'payments',
          entityId: paymentId,
          actorUid: req.authUser!.uid,
          actorEmail: req.authUser!.email,
          actorRole: profile.role,
          details: `Recorded ₹${amount.toFixed(2)} (${method}, ref ${effectiveRef}) for retailer ${retailerId}. Policy: ${plan.policy}. Summary: ${plan.invoice_allocations_summary}`,
        });

        res.json({
          ok: true,
          payment_id: paymentId,
          receipt_number: receiptNumber,
          allocation_status: plan.allocation_status,
          allocated_amount: plan.allocated_amount,
          unallocated_amount: plan.unallocated_amount,
          allocations: createdAllocations,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to record payment.',
        });
      }
    },
  );

  // --- 4. Allocate Unallocated Balance of an Existing Verified Payment ---
  app.post(
    '/api/distributor/ar/payments/:paymentId/allocate',
    rateLimit(60, 60_000),
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.status !== 'active' || (profile.role !== 'distributor' && profile.role !== 'admin')) {
          res.status(403).json({ error: 'Distributor or Admin authorization required.' });
          return;
        }
        const paymentId = String(req.params.paymentId || '').trim();
        if (!SAFE_ID_REGEX.test(paymentId)) {
          res.status(400).json({ error: 'Invalid payment ID.' });
          return;
        }

        const payment = await fsGetDoc<PaymentRecord>(fsCfg, req.rawIdToken!, 'payments', paymentId);
        if (!payment) {
          res.status(404).json({ error: 'Payment record not found.' });
          return;
        }
        if (profile.role === 'distributor' && payment.distributor_id !== profile.entity_id) {
          res.status(403).json({ error: 'Cannot allocate a payment belonging to another distributor.' });
          return;
        }
        if (payment.status !== 'VERIFIED') {
          res.status(400).json({ error: 'Only VERIFIED payments can be allocated to invoices.' });
          return;
        }

        const distributorId = payment.distributor_id;
        const retailerId = payment.retailer_id;

        const [invoices, payments, allocations, adjustments] = await Promise.all([
          fsRunQuery<Invoice>(
            fsCfg,
            req.rawIdToken!,
            'invoices',
            [
              { field: 'distributor_id', value: distributorId },
              { field: 'retailer_id', value: retailerId },
            ],
            500,
          ),
          fsRunQuery<PaymentRecord>(
            fsCfg,
            req.rawIdToken!,
            'payments',
            [
              { field: 'distributor_id', value: distributorId },
              { field: 'retailer_id', value: retailerId },
            ],
            500,
          ),
          fsRunQuery<PaymentAllocation>(
            fsCfg,
            req.rawIdToken!,
            'payment_allocations',
            [
              { field: 'distributor_id', value: distributorId },
              { field: 'retailer_id', value: retailerId },
            ],
            500,
          ),
          fsRunQuery<CreditAdjustment>(
            fsCfg,
            req.rawIdToken!,
            'credit_adjustments',
            [
              { field: 'distributor_id', value: distributorId },
              { field: 'status', value: 'APPROVED' },
            ],
            300,
          ).catch(() => [] as CreditAdjustment[]),
        ]);

        const currentStatement = buildRetailerCompleteStatement({
          distributorId,
          retailerId,
          invoices,
          payments,
          allocations,
          adjustments: adjustments.filter((a) => a.retailer_id === retailerId),
        });

        const payBreakdown = currentStatement.payments.find((p) => p.payment_id === paymentId);
        const availableUnallocated = roundCurrency(payBreakdown?.unallocated_amount ?? 0);
        if (availableUnallocated <= 0.01) {
          res.status(400).json({ error: 'This payment has no remaining unallocated balance.' });
          return;
        }

        const rawPolicy = String(req.body?.allocation_policy || 'OLDEST_FIRST').trim().toUpperCase() as AllocationPolicy;
        if (!ALLOWED_POLICIES.has(rawPolicy) || rawPolicy === 'UNALLOCATED') {
          res.status(400).json({ error: 'Select OLDEST_FIRST, MANUAL, or DIRECT_INVOICE policy.' });
          return;
        }

        const rawManual = Array.isArray(req.body?.allocations) ? req.body.allocations : [];
        const manualAllocations = rawManual
          .map((item: unknown) => {
            const obj = (item || {}) as Record<string, unknown>;
            return {
              invoice_id: String(obj.invoice_id || '').trim(),
              amount: roundCurrency(obj.amount ?? obj.allocated_amount),
            };
          })
          .filter((x: { invoice_id: string; amount: number }) => SAFE_ID_REGEX.test(x.invoice_id) && x.amount > 0);

        const targetInvoiceId = String(req.body?.invoice_id || '').trim();
        const plan = planPaymentAllocations({
          amount: availableUnallocated,
          policy: rawPolicy,
          openInvoices: currentStatement.summary.open_invoices,
          targetInvoiceId: SAFE_ID_REGEX.test(targetInvoiceId) ? targetInvoiceId : undefined,
          manualAllocations,
        });

        if (!plan.ok || plan.allocations.length === 0) {
          res.status(400).json({ error: plan.error || 'No open invoices available to allocate this credit.' });
          return;
        }

        const existingPaymentAllocs = allocations.filter(
          (a) => a.payment_id === paymentId && a.status === 'ACTIVE',
        );
        const startIndex = existingPaymentAllocs.length + 1;

        const createdAllocations: PaymentAllocation[] = [];
        for (let idx = 0; idx < plan.allocations.length; idx++) {
          const line = plan.allocations[idx];
          const allocationId = `alloc_${paymentId}_${startIndex + idx}_${crypto.randomBytes(2).toString('hex')}`;
          const allocDoc: Record<string, unknown> = {
            allocation_id: allocationId,
            payment_id: paymentId,
            ...(payment.collection_id ? { collection_id: payment.collection_id } : {}),
            distributor_id: distributorId,
            retailer_id: retailerId,
            invoice_id: line.invoice_id,
            invoice_number: line.invoice_number,
            allocated_amount: line.allocated_amount,
            allocation_policy: plan.policy,
            status: 'ACTIVE',
            created_by: req.authUser!.uid,
          };
          await fsCommitSetDoc(fsCfg, req.rawIdToken!, 'payment_allocations', allocationId, allocDoc, [
            'created_at',
            'updated_at',
          ]);
          createdAllocations.push({
            ...(allocDoc as unknown as PaymentAllocation),
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          });
        }

        const totalAllocatedNow = roundCurrency(
          (payBreakdown?.allocated_amount ?? 0) + plan.allocated_amount,
        );
        const remainingUnallocatedNow = Math.max(0, roundCurrency(payment.amount - totalAllocatedNow));
        const nextStatus =
          remainingUnallocatedNow <= 0.01
            ? 'ALLOCATED'
            : totalAllocatedNow > 0.01
              ? 'PARTIALLY_ALLOCATED'
              : 'UNALLOCATED';

        const allAllocsForPayment = [...existingPaymentAllocs, ...createdAllocations];
        const summaryParts = allAllocsForPayment
          .slice(0, 6)
          .map((a) => `${a.invoice_number || a.invoice_id}: ₹${roundCurrency(a.allocated_amount).toFixed(2)}`);
        if (allAllocsForPayment.length > 6) {
          summaryParts.push(`+${allAllocsForPayment.length - 6} more`);
        }
        if (remainingUnallocatedNow > 0.01) {
          summaryParts.push(`Advance: ₹${remainingUnallocatedNow.toFixed(2)}`);
        }

        const nextPrimaryInvoiceId =
          allAllocsForPayment.length === 1 ? allAllocsForPayment[0].invoice_id : 'MULTI_INVOICE';

        await fsCommitUpdateDoc(
          fsCfg,
          req.rawIdToken!,
          'payments',
          paymentId,
          {
            invoice_id: nextPrimaryInvoiceId,
            allocation_status: nextStatus,
            allocated_amount: totalAllocatedNow,
            unallocated_amount: remainingUnallocatedNow,
            allocation_policy: plan.policy,
            is_advance: remainingUnallocatedNow > 0.01,
            invoice_allocations_summary: summaryParts.join(', ').slice(0, 400),
          },
          ['updated_at'],
        );

        await syncAffectedInvoicesAfterAllocation({
          fsCfg,
          idToken: req.rawIdToken!,
          distributorId,
          retailerId,
          affectedInvoiceIds: plan.allocations.map((a) => a.invoice_id),
          allInvoices: invoices,
          allPayments: payments,
          allAllocations: [...allocations, ...createdAllocations],
          allAdjustments: adjustments.filter((a) => a.retailer_id === retailerId),
        });

        await writeAuditLog(fsCfg, req.rawIdToken!, {
          action: 'PAYMENT_CREDIT_ALLOCATED',
          entityType: 'payments',
          entityId: paymentId,
          actorUid: req.authUser!.uid,
          actorEmail: req.authUser!.email,
          actorRole: profile.role,
          details: `Allocated ₹${plan.allocated_amount.toFixed(2)} from payment ${paymentId} (${plan.policy}). Remaining unallocated: ₹${remainingUnallocatedNow.toFixed(2)}.`,
        });

        res.json({
          ok: true,
          payment_id: paymentId,
          allocation_status: nextStatus,
          allocated_amount: totalAllocatedNow,
          unallocated_amount: remainingUnallocatedNow,
          new_allocations: createdAllocations,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to allocate payment credit.',
        });
      }
    },
  );
}
