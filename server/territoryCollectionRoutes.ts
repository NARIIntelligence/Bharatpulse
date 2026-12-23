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
  UserProfile,
} from '../src/types/domain.ts';
import {
  buildRetailerCompleteStatement,
  getInvoiceBillableAmount,
  roundCurrency,
} from '../src/utils/accountsReceivable.ts';
import type {
  DocumentStorageStatus,
  InvoiceARStatus,
  RetailerInvoiceDiagnostics,
} from '../src/types/domain.ts';
import { diagnoseRetailerInvoicesForAgent } from '../src/utils/invoicePdfWorkflow.ts';
import {
  buildActiveInvoiceAssignmentId,
  buildCollectionControlCentreReport,
  detectTerritoryOverlap,
  evaluateInvoiceCollectionEligibility,
  formatTerritoryLabel,
  matchRetailerToTerritory,
  normalizePinCodes,
  planInvoiceCollectionAssignment,
  resolveInvoiceDueDateAndAge,
} from '../src/utils/territoryCollectionEngine.ts';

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

function resolveTargetDistributorId(profile: UserProfile, rawDistributorId: unknown): string | null {
  if (profile.role === 'distributor') {
    return profile.entity_id || null;
  }
  if (profile.role === 'admin') {
    const requested = String(rawDistributorId || '').trim();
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

async function writeInvoiceEvent(
  fsCfg: FsConfig,
  idToken: string,
  params: {
    invoiceId: string;
    distributorId: string;
    stage: string;
    status: string;
    message: string;
    actorUid: string;
    actorRole: UserProfile['role'];
  },
): Promise<void> {
  const eventId = `evt_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  await fsCommitSetDoc(
    fsCfg,
    idToken,
    'invoice_events',
    eventId,
    {
      event_id: eventId,
      invoice_id: params.invoiceId,
      distributor_id: params.distributorId,
      stage: params.stage,
      status: params.status,
      message: params.message.slice(0, 480),
      actor_uid: params.actorUid,
      actor_role: params.actorRole,
    },
    ['created_at'],
  ).catch(() => {});
}

async function persistInvoiceAssignmentPlan(params: {
  fsCfg: FsConfig;
  idToken: string;
  plan: ReturnType<typeof planInvoiceCollectionAssignment>;
}): Promise<void> {
  const { fsCfg, idToken, plan } = params;
  if (plan.skippedNoChange) return;

  if (plan.historySnapshot) {
    const h = plan.historySnapshot;
    await fsCommitSetDoc(
      fsCfg,
      idToken,
      'invoice_collection_assignments',
      h.assignmentId,
      {
        assignmentId: h.assignmentId,
        distributorId: h.distributorId,
        invoiceId: h.invoiceId,
        retailerId: h.retailerId,
        fieldAgentId: h.fieldAgentId,
        ...(h.territoryId ? { territoryId: h.territoryId } : {}),
        assignmentSource: h.assignmentSource,
        assignedBy: h.assignedBy,
        status: h.status,
        outstandingAtAssignment: h.outstandingAtAssignment,
        ...(h.previousFieldAgentId ? { previousFieldAgentId: h.previousFieldAgentId } : {}),
        reassignedAt: h.reassignedAt,
      },
      ['assignedAt', 'updatedAt'],
    );
  }

  const a = plan.activeRecord;
  if (plan.isUpdate) {
    await fsCommitUpdateDoc(
      fsCfg,
      idToken,
      'invoice_collection_assignments',
      plan.activeDocId,
      {
        fieldAgentId: a.fieldAgentId,
        ...(a.territoryId ? { territoryId: a.territoryId } : {}),
        assignmentSource: a.assignmentSource,
        assignedBy: a.assignedBy,
        status: a.status,
        outstandingAtAssignment: a.outstandingAtAssignment,
        ...(a.previousFieldAgentId ? { previousFieldAgentId: a.previousFieldAgentId } : {}),
        ...(a.reassignedAt ? { reassignedAt: a.reassignedAt } : {}),
      },
      ['updatedAt'],
    );
  } else {
    await fsCommitSetDoc(
      fsCfg,
      idToken,
      'invoice_collection_assignments',
      plan.activeDocId,
      {
        assignmentId: a.assignmentId,
        distributorId: a.distributorId,
        invoiceId: a.invoiceId,
        retailerId: a.retailerId,
        fieldAgentId: a.fieldAgentId,
        ...(a.territoryId ? { territoryId: a.territoryId } : {}),
        assignmentSource: a.assignmentSource,
        assignedBy: a.assignedBy,
        status: a.status,
        outstandingAtAssignment: a.outstandingAtAssignment,
        ...(a.previousFieldAgentId ? { previousFieldAgentId: a.previousFieldAgentId } : {}),
        ...(a.reassignedAt ? { reassignedAt: a.reassignedAt } : {}),
      },
      ['assignedAt', 'updatedAt'],
    );
  }
}

/**
 * Pipeline Hook (Modules 3 & 4):
 * Runs automatically right after invoice Stage 9 commit in server.ts.
 * 1. Ensures retailer has a distributor-scoped agent assignment via territory matching (only when unambiguous).
 * 2. Evaluates invoice eligibility (blocks duplicates, test docs, unmapped, invalid, or zero balance).
 * 3. Creates or preserves the invoice_collection_assignments task for the assigned active field agent.
 */
export async function autoAssignRetailerAndInvoiceAfterProcessing(params: {
  fsCfg: FsConfig;
  idToken: string;
  actorUid: string;
  actorEmail?: string;
  actorRole: UserProfile['role'];
  distributorId: string;
  retailer: Retailer | null;
  invoice: Invoice;
}): Promise<{
  retailerAssigned: boolean;
  invoiceAssigned: boolean;
  assignedAgentId: string | null;
  matchStatus: string;
  reason: string;
}> {
  const { fsCfg, idToken, actorUid, actorEmail, actorRole, distributorId, retailer, invoice } = params;

  if (!retailer || !retailer.retailer_id) {
    return {
      retailerAssigned: false,
      invoiceAssigned: false,
      assignedAgentId: null,
      matchStatus: 'NO_RETAILER',
      reason: 'Invoice is not yet mapped to a retailer.',
    };
  }

  const [agents, territories, existingRetAssign, existingInvAssign] = await Promise.all([
    fsRunQuery<FieldAgent>(
      fsCfg,
      idToken,
      'field_agents',
      [{ field: 'distributor_id', value: distributorId }],
      200,
    ).catch(() => [] as FieldAgent[]),
    fsRunQuery<DistributorAgentTerritory>(
      fsCfg,
      idToken,
      'distributor_agent_territories',
      [{ field: 'distributorId', value: distributorId }],
      300,
    ).catch(() => [] as DistributorAgentTerritory[]),
    fsGetDoc<FieldAgentRetailerAssignment>(
      fsCfg,
      idToken,
      'field_agent_retailer_assignments',
      `${distributorId}__${retailer.retailer_id}`,
    ).catch(() => null),
    fsGetDoc<InvoiceCollectionAssignment>(
      fsCfg,
      idToken,
      'invoice_collection_assignments',
      buildActiveInvoiceAssignmentId(distributorId, invoice.invoice_id),
    ).catch(() => null),
  ]);

  const activeAgentIds = new Set(
    agents.filter((a) => a.status === 'active').map((a) => a.agent_id),
  );

  let activeAgentId: string | null = null;
  let territoryId: string | null = null;
  let retailerAssigned = false;
  let matchStatus = 'EXISTING_ASSIGNMENT';

  if (existingRetAssign && existingRetAssign.status === 'ACTIVE' && activeAgentIds.has(existingRetAssign.fieldAgentId)) {
    activeAgentId = existingRetAssign.fieldAgentId;
    territoryId = existingRetAssign.territoryId || null;
  } else {
    const match = matchRetailerToTerritory({
      distributorId,
      retailer,
      territories,
      activeAgentIds,
    });
    matchStatus = match.status;

    if (match.status === 'MATCHED' && match.matchedAgentId) {
      activeAgentId = match.matchedAgentId;
      territoryId = match.matchedTerritoryId;
      const retAssignId = `${distributorId}__${retailer.retailer_id}`;
      const baseData: Record<string, unknown> = {
        assignmentId: retAssignId,
        distributorId,
        fieldAgentId: match.matchedAgentId,
        retailerId: retailer.retailer_id,
        assignedBy: actorUid,
        assignmentSource: 'AUTO_TERRITORY',
        ...(match.matchedTerritoryId ? { territoryId: match.matchedTerritoryId } : {}),
        ...(match.matchedTerritoryLabel ? { territoryLabel: match.matchedTerritoryLabel.slice(0, 200) } : {}),
        status: 'ACTIVE',
      };

      if (existingRetAssign) {
        await fsCommitUpdateDoc(
          fsCfg,
          idToken,
          'field_agent_retailer_assignments',
          retAssignId,
          {
            fieldAgentId: match.matchedAgentId,
            assignedBy: actorUid,
            assignmentSource: 'AUTO_TERRITORY',
            ...(match.matchedTerritoryId ? { territoryId: match.matchedTerritoryId } : {}),
            ...(match.matchedTerritoryLabel ? { territoryLabel: match.matchedTerritoryLabel.slice(0, 200) } : {}),
            status: 'ACTIVE',
            ...(existingRetAssign.fieldAgentId && existingRetAssign.fieldAgentId !== match.matchedAgentId
              ? { previousFieldAgentId: existingRetAssign.fieldAgentId }
              : {}),
          },
          ['updatedAt'],
        );
      } else {
        await fsCommitSetDoc(
          fsCfg,
          idToken,
          'field_agent_retailer_assignments',
          retAssignId,
          baseData,
          ['assignedAt', 'updatedAt'],
        );
      }

      retailerAssigned = true;
      await writeAuditLog(fsCfg, idToken, {
        action: 'AUTO_TERRITORY_RETAILER_ASSIGNED',
        entityType: 'field_agent_retailer_assignments',
        entityId: retAssignId,
        actorUid,
        actorEmail,
        actorRole,
        details: `Auto-assigned retailer ${retailer.shop_name} (${retailer.retailer_id}) to agent ${match.matchedAgentId} via ${match.tier} (${match.matchedTerritoryLabel || 'territory'}).`,
      });
    } else {
      await writeInvoiceEvent(fsCfg, idToken, {
        invoiceId: invoice.invoice_id,
        distributorId,
        stage: 'TERRITORY_ASSIGNMENT',
        status: match.status,
        message: match.reason,
        actorUid,
        actorRole,
      });
      return {
        retailerAssigned: false,
        invoiceAssigned: false,
        assignedAgentId: null,
        matchStatus: match.status,
        reason: match.reason,
      };
    }
  }

  const remainingBalance = roundCurrency(
    typeof invoice.total_pending_amount === 'number' && invoice.total_pending_amount > 0
      ? Math.min(invoice.total_pending_amount, getInvoiceBillableAmount(invoice))
      : getInvoiceBillableAmount(invoice),
  );

  const eligibility = evaluateInvoiceCollectionEligibility({
    invoice,
    remainingBalance,
  });

  if (!eligibility.eligible || !activeAgentId) {
    await writeInvoiceEvent(fsCfg, idToken, {
      invoiceId: invoice.invoice_id,
      distributorId,
      stage: 'COLLECTION_TASK_ASSIGNMENT',
      status: 'SKIPPED',
      message: eligibility.reason,
      actorUid,
      actorRole,
    });
    return {
      retailerAssigned,
      invoiceAssigned: false,
      assignedAgentId: activeAgentId,
      matchStatus,
      reason: eligibility.reason,
    };
  }

  const plan = planInvoiceCollectionAssignment({
    distributorId,
    invoiceId: invoice.invoice_id,
    retailerId: retailer.retailer_id,
    fieldAgentId: activeAgentId,
    territoryId,
    assignmentSource: 'AUTO_PIPELINE',
    assignedBy: actorUid,
    outstandingAtAssignment: eligibility.remainingBalance,
    existing: existingInvAssign,
  });

  await persistInvoiceAssignmentPlan({ fsCfg, idToken, plan });

  if (!plan.skippedNoChange) {
    await writeInvoiceEvent(fsCfg, idToken, {
      invoiceId: invoice.invoice_id,
      distributorId,
      stage: 'COLLECTION_TASK_ASSIGNMENT',
      status: 'ASSIGNED',
      message: `Invoice ${invoice.invoice_number || invoice.invoice_id} (₹${eligibility.remainingBalance.toFixed(2)}) assigned to field agent ${activeAgentId}.`,
      actorUid,
      actorRole,
    });
  }

  return {
    retailerAssigned,
    invoiceAssigned: !plan.skippedNoChange,
    assignedAgentId: activeAgentId,
    matchStatus,
    reason: 'Invoice collection task synced.',
  };
}

/**
 * Syncs invoice_collection_assignments statuses to COLLECTED or PARTIALLY_COLLECTED
 * immediately whenever a distributor approves a field collection or records/allocates a payment.
 */
export async function syncInvoiceCollectionAssignmentsAfterPayment(params: {
  fsCfg: FsConfig;
  idToken: string;
  distributorId: string;
  affectedInvoices: Array<{
    invoice_id: string;
    paid_amount: number;
    remaining_balance: number;
  }>;
}): Promise<void> {
  const { fsCfg, idToken, distributorId, affectedInvoices } = params;
  if (affectedInvoices.length === 0) return;

  for (const item of affectedInvoices) {
    const docId = buildActiveInvoiceAssignmentId(distributorId, item.invoice_id);
    const existing = await fsGetDoc<InvoiceCollectionAssignment>(
      fsCfg,
      idToken,
      'invoice_collection_assignments',
      docId,
    ).catch(() => null);
    if (!existing) continue;

    const nextStatus: InvoiceCollectionStatus =
      item.remaining_balance <= 0.01
        ? 'COLLECTED'
        : item.paid_amount > 0.01
          ? 'PARTIALLY_COLLECTED'
          : existing.status;

    if (nextStatus === existing.status) continue;

    await fsCommitUpdateDoc(
      fsCfg,
      idToken,
      'invoice_collection_assignments',
      docId,
      { status: nextStatus },
      ['updatedAt'],
    ).catch((err) => {
      console.warn(
        `[CollectionSync] Failed to update invoice_collection_assignments/${docId}:`,
        err instanceof Error ? err.message : err,
      );
    });
  }
}

async function loadRetailersInChunks(
  fsCfg: FsConfig,
  idToken: string,
  retailerIds: string[],
): Promise<Retailer[]> {
  const uniqueIds = Array.from(new Set(retailerIds.filter((id) => SAFE_ID_REGEX.test(id))));
  const results: Retailer[] = [];
  const chunkSize = 25;
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize);
    const docs = await Promise.all(
      chunk.map((rid) => fsGetDoc<Retailer>(fsCfg, idToken, 'retailers', rid).catch(() => null)),
    );
    for (const d of docs) {
      if (d && d.retailer_id) results.push(d);
    }
  }
  return results;
}

export function registerTerritoryCollectionRoutes(params: {
  app: Express;
  fsCfg: FsConfig;
  requireAuth: RequestHandler;
  rateLimit: (max: number, windowMs: number) => RequestHandler;
}): void {
  const { app, fsCfg, requireAuth, rateLimit } = params;

  // --- 1. List Distributor Agent Territories ---
  app.get(
    '/api/distributor/territories',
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

        const [territories, agents] = await Promise.all([
          fsRunQuery<DistributorAgentTerritory>(
            fsCfg,
            req.rawIdToken!,
            'distributor_agent_territories',
            [{ field: 'distributorId', value: distributorId }],
            300,
          ).catch(() => [] as DistributorAgentTerritory[]),
          fsRunQuery<FieldAgent>(
            fsCfg,
            req.rawIdToken!,
            'field_agents',
            [{ field: 'distributor_id', value: distributorId }],
            200,
          ).catch(() => [] as FieldAgent[]),
        ]);

        const agentById = new Map(agents.map((a) => [a.agent_id, a]));
        const enriched = territories.map((t) => ({
          ...t,
          agent_name: agentById.get(t.fieldAgentId)?.name || t.fieldAgentId,
          agent_status: agentById.get(t.fieldAgentId)?.status || 'inactive',
          label: formatTerritoryLabel(t),
        }));

        res.json({
          ok: true,
          distributor_id: distributorId,
          territories: enriched,
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load territories.' });
      }
    },
  );

  // --- 2. Create Distributor Agent Territory (with Overlap Conflict Guard) ---
  app.post(
    '/api/distributor/territories',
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
        const fieldAgentId = String(req.body?.field_agent_id || req.body?.fieldAgentId || '').trim();
        const district = String(req.body?.district || '').trim().slice(0, 120);
        const city = String(req.body?.city || '').trim().slice(0, 120);
        const area = String(req.body?.area || '').trim().slice(0, 160);
        const pinCodes = normalizePinCodes(req.body?.pin_codes ?? req.body?.pinCodes);
        const territoryName = String(req.body?.territory_name || req.body?.territoryName || '').trim().slice(0, 160);
        const allowSharedCoverage = Boolean(req.body?.allow_shared_coverage ?? req.body?.allowSharedCoverage);

        if (!distributorId || !SAFE_ID_REGEX.test(fieldAgentId)) {
          res.status(400).json({ error: 'Valid distributor and field agent are required.' });
          return;
        }
        if (district.length < 2) {
          res.status(400).json({ error: 'District name is required (at least 2 characters).' });
          return;
        }

        const agent = await fsGetDoc<FieldAgent>(fsCfg, req.rawIdToken!, 'field_agents', fieldAgentId).catch(() => null);
        if (!agent || agent.distributor_id !== distributorId) {
          res.status(404).json({ error: 'Field agent not found under your distributor account.' });
          return;
        }

        const existingTerritories = await fsRunQuery<DistributorAgentTerritory>(
          fsCfg,
          req.rawIdToken!,
          'distributor_agent_territories',
          [{ field: 'distributorId', value: distributorId }],
          300,
        ).catch(() => [] as DistributorAgentTerritory[]);

        const conflicts = detectTerritoryOverlap({
          distributorId,
          candidate: {
            fieldAgentId,
            district,
            city: city || undefined,
            area: area || undefined,
            pinCodes,
            allowSharedCoverage,
          },
          existingTerritories,
        });

        if (conflicts.length > 0) {
          res.status(409).json({
            error: conflicts[0].reason,
            code: 'TERRITORY_OVERLAP_CONFLICT',
            conflicts,
          });
          return;
        }

        const territoryId = `ter_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
        const docPayload: Record<string, unknown> = {
          territoryId,
          distributorId,
          fieldAgentId,
          district,
          ...(city ? { city } : {}),
          ...(area ? { area } : {}),
          pinCodes,
          ...(territoryName ? { territoryName } : {}),
          allowSharedCoverage,
          status: 'ACTIVE',
          createdBy: req.authUser!.uid,
        };

        await fsCommitSetDoc(
          fsCfg,
          req.rawIdToken!,
          'distributor_agent_territories',
          territoryId,
          docPayload,
          ['createdAt', 'updatedAt'],
        );

        await writeAuditLog(fsCfg, req.rawIdToken!, {
          action: 'TERRITORY_CREATED',
          entityType: 'distributor_agent_territories',
          entityId: territoryId,
          actorUid: req.authUser!.uid,
          actorEmail: req.authUser!.email,
          actorRole: profile.role,
          details: `Created territory "${territoryName || district}" (PINs: ${pinCodes.join(', ') || 'none'}) for agent ${agent.name}.`,
        });

        res.json({
          ok: true,
          territory: {
            ...docPayload,
            agent_name: agent.name,
            label: formatTerritoryLabel(docPayload as unknown as DistributorAgentTerritory),
          },
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create territory.' });
      }
    },
  );

  // --- 3. Update / Toggle Distributor Agent Territory ---
  app.patch(
    '/api/distributor/territories/:territoryId',
    rateLimit(60, 60_000),
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.status !== 'active' || (profile.role !== 'distributor' && profile.role !== 'admin')) {
          res.status(403).json({ error: 'Distributor or Admin authorization required.' });
          return;
        }
        const territoryId = String(req.params.territoryId || '').trim();
        if (!SAFE_ID_REGEX.test(territoryId)) {
          res.status(400).json({ error: 'Invalid territory ID.' });
          return;
        }

        const existing = await fsGetDoc<DistributorAgentTerritory>(
          fsCfg,
          req.rawIdToken!,
          'distributor_agent_territories',
          territoryId,
        );
        if (!existing) {
          res.status(404).json({ error: 'Territory not found.' });
          return;
        }
        if (profile.role === 'distributor' && existing.distributorId !== profile.entity_id) {
          res.status(403).json({ error: 'Cannot modify a territory belonging to another distributor.' });
          return;
        }

        const nextAgentId = String(req.body?.field_agent_id ?? req.body?.fieldAgentId ?? existing.fieldAgentId).trim();
        const nextDistrict = String(req.body?.district ?? existing.district).trim().slice(0, 120);
        const nextCity =
          req.body?.city !== undefined ? String(req.body.city || '').trim().slice(0, 120) : (existing.city || '');
        const nextArea =
          req.body?.area !== undefined ? String(req.body.area || '').trim().slice(0, 160) : (existing.area || '');
        const nextPins =
          req.body?.pin_codes !== undefined || req.body?.pinCodes !== undefined
            ? normalizePinCodes(req.body?.pin_codes ?? req.body?.pinCodes)
            : normalizePinCodes(existing.pinCodes);
        const nextName =
          req.body?.territory_name !== undefined || req.body?.territoryName !== undefined
            ? String(req.body?.territory_name ?? req.body?.territoryName ?? '').trim().slice(0, 160)
            : (existing.territoryName || '');
        const nextStatus =
          String(req.body?.status ?? existing.status).toUpperCase() === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
        const nextAllowShared =
          req.body?.allow_shared_coverage !== undefined || req.body?.allowSharedCoverage !== undefined
            ? Boolean(req.body?.allow_shared_coverage ?? req.body?.allowSharedCoverage)
            : Boolean(existing.allowSharedCoverage);

        if (!SAFE_ID_REGEX.test(nextAgentId) || nextDistrict.length < 2) {
          res.status(400).json({ error: 'Valid field agent and district are required.' });
          return;
        }

        const agent = await fsGetDoc<FieldAgent>(fsCfg, req.rawIdToken!, 'field_agents', nextAgentId).catch(() => null);
        if (!agent || agent.distributor_id !== existing.distributorId) {
          res.status(404).json({ error: 'Target field agent does not belong to this distributor.' });
          return;
        }

        if (nextStatus === 'ACTIVE') {
          const allTerritories = await fsRunQuery<DistributorAgentTerritory>(
            fsCfg,
            req.rawIdToken!,
            'distributor_agent_territories',
            [{ field: 'distributorId', value: existing.distributorId }],
            300,
          ).catch(() => [] as DistributorAgentTerritory[]);

          const conflicts = detectTerritoryOverlap({
            distributorId: existing.distributorId,
            candidate: {
              territoryId,
              fieldAgentId: nextAgentId,
              district: nextDistrict,
              city: nextCity || undefined,
              area: nextArea || undefined,
              pinCodes: nextPins,
              allowSharedCoverage: nextAllowShared,
            },
            existingTerritories: allTerritories,
          });

          if (conflicts.length > 0) {
            res.status(409).json({
              error: conflicts[0].reason,
              code: 'TERRITORY_OVERLAP_CONFLICT',
              conflicts,
            });
            return;
          }
        }

        await fsCommitUpdateDoc(
          fsCfg,
          req.rawIdToken!,
          'distributor_agent_territories',
          territoryId,
          {
            fieldAgentId: nextAgentId,
            district: nextDistrict,
            city: nextCity,
            area: nextArea,
            pinCodes: nextPins,
            territoryName: nextName,
            allowSharedCoverage: nextAllowShared,
            status: nextStatus,
          },
          ['updatedAt'],
        );

        await writeAuditLog(fsCfg, req.rawIdToken!, {
          action: 'TERRITORY_UPDATED',
          entityType: 'distributor_agent_territories',
          entityId: territoryId,
          actorUid: req.authUser!.uid,
          actorEmail: req.authUser!.email,
          actorRole: profile.role,
          details: `Updated territory ${territoryId} -> agent ${agent.name}, district ${nextDistrict}, PINs [${nextPins.join(', ')}], status ${nextStatus}.`,
        });

        res.json({ ok: true, territory_id: territoryId, status: nextStatus });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update territory.' });
      }
    },
  );

  // --- 4. Run Auto-Assign by Territory for Unassigned Retailers & Eligible Open Invoices ---
  app.post(
    '/api/distributor/territories/auto-assign',
    rateLimit(20, 60_000),
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.status !== 'active' || (profile.role !== 'distributor' && profile.role !== 'admin')) {
          res.status(403).json({ error: 'Distributor or Admin authorization required.' });
          return;
        }
        const distributorId = resolveTargetDistributorId(profile, req.body?.distributor_id);
        if (!distributorId) {
          res.status(400).json({ error: 'Valid distributor_id is required.' });
          return;
        }

        const [
          mappings,
          agents,
          territories,
          retailerAssignments,
          invoiceAssignments,
          invoices,
          payments,
          allocations,
          adjustments,
        ] = await Promise.all([
          fsRunQuery<DistributorRetailerMapping>(
            fsCfg,
            req.rawIdToken!,
            'distributor_retailer_mapping',
            [{ field: 'distributor_id', value: distributorId }],
            500,
          ).catch(() => [] as DistributorRetailerMapping[]),
          fsRunQuery<FieldAgent>(
            fsCfg,
            req.rawIdToken!,
            'field_agents',
            [{ field: 'distributor_id', value: distributorId }],
            200,
          ).catch(() => [] as FieldAgent[]),
          fsRunQuery<DistributorAgentTerritory>(
            fsCfg,
            req.rawIdToken!,
            'distributor_agent_territories',
            [{ field: 'distributorId', value: distributorId }],
            300,
          ).catch(() => [] as DistributorAgentTerritory[]),
          fsRunQuery<FieldAgentRetailerAssignment>(
            fsCfg,
            req.rawIdToken!,
            'field_agent_retailer_assignments',
            [{ field: 'distributorId', value: distributorId }],
            500,
          ).catch(() => [] as FieldAgentRetailerAssignment[]),
          fsRunQuery<InvoiceCollectionAssignment>(
            fsCfg,
            req.rawIdToken!,
            'invoice_collection_assignments',
            [{ field: 'distributorId', value: distributorId }],
            1000,
          ).catch(() => [] as InvoiceCollectionAssignment[]),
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
            300,
          ).catch(() => [] as CreditAdjustment[]),
        ]);

        const activeAgentIds = new Set(agents.filter((a) => a.status === 'active').map((a) => a.agent_id));
        const activeRetAssignByRetailer = new Map<string, FieldAgentRetailerAssignment>();
        const allRetAssignByRetailer = new Map<string, FieldAgentRetailerAssignment>();
        for (const a of retailerAssignments) {
          if (a.assignmentId === `${distributorId}__${a.retailerId}`) {
            allRetAssignByRetailer.set(a.retailerId, a);
            if (a.status === 'ACTIVE' && activeAgentIds.has(a.fieldAgentId)) {
              activeRetAssignByRetailer.set(a.retailerId, a);
            }
          }
        }

        const invAssignByInvoice = new Map<string, InvoiceCollectionAssignment>();
        for (const ia of invoiceAssignments) {
          if (ia.assignmentId === buildActiveInvoiceAssignmentId(distributorId, ia.invoiceId)) {
            invAssignByInvoice.set(ia.invoiceId, ia);
          }
        }

        const retailerIds = new Set<string>();
        for (const m of mappings) {
          if (m.relationship_status !== 'INACTIVE' && m.retailer_id) retailerIds.add(m.retailer_id);
        }
        for (const inv of invoices) {
          if (inv.retailer_id && !inv.is_duplicate && inv.document_type !== 'TEST_DOCUMENT') {
            retailerIds.add(inv.retailer_id);
          }
        }

        const retailers = await loadRetailersInChunks(fsCfg, req.rawIdToken!, Array.from(retailerIds));
        const retailerById = new Map(retailers.map((r) => [r.retailer_id, r]));

        let retailersAutoAssigned = 0;
        let retailersStillUnassigned = 0;
        let invoicesAssigned = 0;
        const details: Array<{ retailer_id: string; shop_name: string; outcome: string; agent_id?: string }> = [];

        for (const rid of retailerIds) {
          const retailer = retailerById.get(rid) || null;
          let activeAssign = activeRetAssignByRetailer.get(rid) || null;

          if (!activeAssign) {
            const match = matchRetailerToTerritory({
              distributorId,
              retailer,
              territories,
              activeAgentIds,
            });
            if (match.status === 'MATCHED' && match.matchedAgentId) {
              const retAssignId = `${distributorId}__${rid}`;
              const priorDoc = allRetAssignByRetailer.get(rid);
              if (priorDoc) {
                await fsCommitUpdateDoc(
                  fsCfg,
                  req.rawIdToken!,
                  'field_agent_retailer_assignments',
                  retAssignId,
                  {
                    fieldAgentId: match.matchedAgentId,
                    assignedBy: req.authUser!.uid,
                    assignmentSource: 'AUTO_TERRITORY',
                    ...(match.matchedTerritoryId ? { territoryId: match.matchedTerritoryId } : {}),
                    ...(match.matchedTerritoryLabel ? { territoryLabel: match.matchedTerritoryLabel.slice(0, 200) } : {}),
                    status: 'ACTIVE',
                  },
                  ['updatedAt'],
                );
              } else {
                await fsCommitSetDoc(
                  fsCfg,
                  req.rawIdToken!,
                  'field_agent_retailer_assignments',
                  retAssignId,
                  {
                    assignmentId: retAssignId,
                    distributorId,
                    fieldAgentId: match.matchedAgentId,
                    retailerId: rid,
                    assignedBy: req.authUser!.uid,
                    assignmentSource: 'AUTO_TERRITORY',
                    ...(match.matchedTerritoryId ? { territoryId: match.matchedTerritoryId } : {}),
                    ...(match.matchedTerritoryLabel ? { territoryLabel: match.matchedTerritoryLabel.slice(0, 200) } : {}),
                    status: 'ACTIVE',
                  },
                  ['assignedAt', 'updatedAt'],
                );
              }

              activeAssign = {
                assignmentId: retAssignId,
                distributorId,
                fieldAgentId: match.matchedAgentId,
                retailerId: rid,
                assignedBy: req.authUser!.uid,
                assignmentSource: 'AUTO_TERRITORY',
                territoryId: match.matchedTerritoryId || undefined,
                territoryLabel: match.matchedTerritoryLabel || undefined,
                assignedAt: new Date().toISOString(),
                status: 'ACTIVE',
                updatedAt: new Date().toISOString(),
              };
              activeRetAssignByRetailer.set(rid, activeAssign);
              retailersAutoAssigned += 1;
              details.push({
                retailer_id: rid,
                shop_name: retailer?.shop_name || rid,
                outcome: `AUTO_ASSIGNED (${match.tier})`,
                agent_id: match.matchedAgentId,
              });
            } else {
              retailersStillUnassigned += 1;
              details.push({
                retailer_id: rid,
                shop_name: retailer?.shop_name || rid,
                outcome: match.status,
              });
              continue;
            }
          }

          // Now assign any eligible open invoices for this retailer that don't yet have an active task
          const stmt = buildRetailerCompleteStatement({
            distributorId,
            retailerId: rid,
            retailer,
            invoices,
            payments,
            allocations,
            adjustments,
          });
          const balanceByInv = new Map(stmt.invoices.map((r) => [r.invoice_id, r.remaining_balance]));

          for (const inv of invoices) {
            if (inv.retailer_id !== rid) continue;
            const remaining = balanceByInv.get(inv.invoice_id) ?? 0;
            const elig = evaluateInvoiceCollectionEligibility({ invoice: inv, remainingBalance: remaining });
            if (!elig.eligible) continue;

            const existingInvTask = invAssignByInvoice.get(inv.invoice_id) || null;
            if (existingInvTask && existingInvTask.status !== 'REASSIGNED' && existingInvTask.status !== 'CLOSED') {
              continue;
            }

            const plan = planInvoiceCollectionAssignment({
              distributorId,
              invoiceId: inv.invoice_id,
              retailerId: rid,
              fieldAgentId: activeAssign.fieldAgentId,
              territoryId: activeAssign.territoryId || null,
              assignmentSource: 'AUTO_TERRITORY',
              assignedBy: req.authUser!.uid,
              outstandingAtAssignment: elig.remainingBalance,
              existing: existingInvTask,
            });
            await persistInvoiceAssignmentPlan({ fsCfg, idToken: req.rawIdToken!, plan });
            if (!plan.skippedNoChange) {
              invoicesAssigned += 1;
            }
          }
        }

        await writeAuditLog(fsCfg, req.rawIdToken!, {
          action: 'TERRITORY_AUTO_ASSIGN_RUN',
          entityType: 'distributor_agent_territories',
          entityId: distributorId,
          actorUid: req.authUser!.uid,
          actorEmail: req.authUser!.email,
          actorRole: profile.role,
          details: `Auto-assigned ${retailersAutoAssigned} retailers and ${invoicesAssigned} eligible open invoices (${retailersStillUnassigned} remain unassigned).`,
        });

        res.json({
          ok: true,
          retailers_auto_assigned: retailersAutoAssigned,
          retailers_still_unassigned: retailersStillUnassigned,
          invoices_assigned: invoicesAssigned,
          details: details.slice(0, 100),
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Auto-assignment failed.' });
      }
    },
  );

  // --- 5. Assign or Reassign Invoice Collection Task(s) (Preserves Reassignment History) ---
  app.post(
    '/api/distributor/invoice-assignments/assign',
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
        const fieldAgentId = String(req.body?.field_agent_id || req.body?.fieldAgentId || '').trim();
        const rawIds: string[] = Array.isArray(req.body?.invoice_ids)
          ? req.body.invoice_ids.map((x: unknown) => String(x || '').trim())
          : req.body?.invoice_id
            ? [String(req.body.invoice_id).trim()]
            : [];
        const invoiceIds = Array.from(new Set(rawIds.filter((id) => SAFE_ID_REGEX.test(id)))).slice(0, 50);

        if (!distributorId || !SAFE_ID_REGEX.test(fieldAgentId) || invoiceIds.length === 0) {
          res.status(400).json({ error: 'Valid distributor, field agent, and at least one invoice ID are required.' });
          return;
        }

        const agent = await fsGetDoc<FieldAgent>(fsCfg, req.rawIdToken!, 'field_agents', fieldAgentId).catch(() => null);
        if (!agent || agent.distributor_id !== distributorId || agent.status !== 'active') {
          res.status(400).json({ error: 'Selected field agent must be active and belong to your distributor account.' });
          return;
        }

        const [allInvoices, allPayments, allAllocations, allAdjustments] = await Promise.all([
          fsRunQuery<Invoice>(fsCfg, req.rawIdToken!, 'invoices', [{ field: 'distributor_id', value: distributorId }], 1000).catch(() => [] as Invoice[]),
          fsRunQuery<PaymentRecord>(fsCfg, req.rawIdToken!, 'payments', [{ field: 'distributor_id', value: distributorId }], 1000).catch(() => [] as PaymentRecord[]),
          fsRunQuery<PaymentAllocation>(fsCfg, req.rawIdToken!, 'payment_allocations', [{ field: 'distributor_id', value: distributorId }], 1000).catch(() => [] as PaymentAllocation[]),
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

        const invoiceById = new Map(allInvoices.map((i) => [i.invoice_id, i]));
        let assignedCount = 0;
        const skipped: Array<{ invoice_id: string; reason: string }> = [];

        for (const invId of invoiceIds) {
          const inv = invoiceById.get(invId);
          if (!inv || inv.distributor_id !== distributorId) {
            skipped.push({ invoice_id: invId, reason: 'Invoice not found under your distributor account.' });
            continue;
          }
          if (!inv.retailer_id) {
            skipped.push({ invoice_id: invId, reason: 'Invoice has no mapped retailer.' });
            continue;
          }

          const stmt = buildRetailerCompleteStatement({
            distributorId,
            retailerId: inv.retailer_id,
            invoices: allInvoices,
            payments: allPayments,
            allocations: allAllocations,
            adjustments: allAdjustments,
          });
          const row = stmt.invoices.find((r) => r.invoice_id === invId);
          const remaining = row ? row.remaining_balance : 0;

          const elig = evaluateInvoiceCollectionEligibility({ invoice: inv, remainingBalance: remaining });
          if (!elig.eligible) {
            skipped.push({ invoice_id: invId, reason: elig.reason });
            continue;
          }

          const existingTask = await fsGetDoc<InvoiceCollectionAssignment>(
            fsCfg,
            req.rawIdToken!,
            'invoice_collection_assignments',
            buildActiveInvoiceAssignmentId(distributorId, invId),
          ).catch(() => null);

          const plan = planInvoiceCollectionAssignment({
            distributorId,
            invoiceId: invId,
            retailerId: inv.retailer_id,
            fieldAgentId,
            assignmentSource: 'MANUAL',
            assignedBy: req.authUser!.uid,
            outstandingAtAssignment: elig.remainingBalance,
            existing: existingTask,
          });

          await persistInvoiceAssignmentPlan({ fsCfg, idToken: req.rawIdToken!, plan });
          if (!plan.skippedNoChange) {
            assignedCount += 1;
            await writeInvoiceEvent(fsCfg, req.rawIdToken!, {
              invoiceId: invId,
              distributorId,
              stage: 'COLLECTION_TASK_ASSIGNMENT',
              status: plan.historySnapshot ? 'REASSIGNED' : 'ASSIGNED',
              message: `Invoice ${inv.invoice_number || invId} ${plan.historySnapshot ? 'reassigned' : 'assigned'} to field agent ${agent.name}.`,
              actorUid: req.authUser!.uid,
              actorRole: profile.role,
            });
          }
        }

        await writeAuditLog(fsCfg, req.rawIdToken!, {
          action: 'INVOICE_COLLECTION_ASSIGNED',
          entityType: 'invoice_collection_assignments',
          entityId: invoiceIds[0],
          actorUid: req.authUser!.uid,
          actorEmail: req.authUser!.email,
          actorRole: profile.role,
          details: `Assigned/reassigned ${assignedCount} invoice(s) to agent ${agent.name} (${skipped.length} skipped).`,
        });

        res.json({
          ok: true,
          assigned_count: assignedCount,
          skipped,
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to assign invoice(s).' });
      }
    },
  );

  // --- 6. Distributor Collection Control Centre (Modules 8 & 9) ---
  app.get(
    '/api/distributor/collection-control-centre',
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
          agents,
          territories,
          retailerAssignments,
          invoiceAssignments,
          invoices,
          payments,
          allocations,
          adjustments,
          collections,
        ] = await Promise.all([
          fsRunQuery<DistributorRetailerMapping>(
            fsCfg,
            req.rawIdToken!,
            'distributor_retailer_mapping',
            [{ field: 'distributor_id', value: distributorId }],
            500,
          ).catch(() => [] as DistributorRetailerMapping[]),
          fsRunQuery<FieldAgent>(
            fsCfg,
            req.rawIdToken!,
            'field_agents',
            [{ field: 'distributor_id', value: distributorId }],
            200,
          ).catch(() => [] as FieldAgent[]),
          fsRunQuery<DistributorAgentTerritory>(
            fsCfg,
            req.rawIdToken!,
            'distributor_agent_territories',
            [{ field: 'distributorId', value: distributorId }],
            300,
          ).catch(() => [] as DistributorAgentTerritory[]),
          fsRunQuery<FieldAgentRetailerAssignment>(
            fsCfg,
            req.rawIdToken!,
            'field_agent_retailer_assignments',
            [{ field: 'distributorId', value: distributorId }],
            500,
          ).catch(() => [] as FieldAgentRetailerAssignment[]),
          fsRunQuery<InvoiceCollectionAssignment>(
            fsCfg,
            req.rawIdToken!,
            'invoice_collection_assignments',
            [{ field: 'distributorId', value: distributorId }],
            1000,
          ).catch(() => [] as InvoiceCollectionAssignment[]),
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
            300,
          ).catch(() => [] as CreditAdjustment[]),
          fsRunQuery<FieldCollection>(
            fsCfg,
            req.rawIdToken!,
            'field_collections',
            [{ field: 'distributor_id', value: distributorId }],
            500,
          ).catch(() => [] as FieldCollection[]),
        ]);

        const retailerIds: string[] = [];
        for (const m of mappings) {
          if (m.relationship_status !== 'INACTIVE' && m.retailer_id) retailerIds.push(m.retailer_id);
        }
        for (const inv of invoices) {
          if (inv.retailer_id && !inv.is_duplicate && inv.document_type !== 'TEST_DOCUMENT') {
            retailerIds.push(inv.retailer_id);
          }
        }
        const retailers = await loadRetailersInChunks(fsCfg, req.rawIdToken!, retailerIds);

        const asOfDate = new Date().toISOString().slice(0, 10);
        const report = buildCollectionControlCentreReport({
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
          referenceDateIso: asOfDate,
        });

        res.json({
          ok: true,
          distributor_id: distributorId,
          as_of_date: asOfDate,
          ...report,
          territories: territories.map((t) => ({
            ...t,
            label: formatTerritoryLabel(t),
          })),
          collections,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to load collection control centre.',
        });
      }
    },
  );

  // --- 7. Field Agent Mobile Collection Task Dashboard (Modules 5 & 6) ---
  app.get(
    '/api/field-agent/collection-dashboard',
    rateLimit(90, 60_000),
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      try {
        const profile = await resolveCallerProfile(fsCfg, req);
        if (!profile || profile.status !== 'active' || profile.role !== 'field_agent' || !profile.entity_id) {
          res.status(403).json({ error: 'Active Field Agent account required.' });
          return;
        }

        const agent = await fsGetDoc<FieldAgent>(fsCfg, req.rawIdToken!, 'field_agents', profile.entity_id).catch(() => null);
        if (!agent || agent.status !== 'active') {
          res.status(403).json({ error: 'Field agent profile is inactive or not found.' });
          return;
        }

        const distributorId = agent.distributor_id;
        let invoiceQueryError: string | null = null;
        const [
          retAssignments,
          invAssignments,
          territories,
          collections,
          invoices,
          payments,
          allocations,
          adjustments,
        ] = await Promise.all([
          fsRunQuery<FieldAgentRetailerAssignment>(
            fsCfg,
            req.rawIdToken!,
            'field_agent_retailer_assignments',
            [
              { field: 'fieldAgentId', value: agent.agent_id },
              { field: 'status', value: 'ACTIVE' },
            ],
            500,
          ).catch(() => [] as FieldAgentRetailerAssignment[]),
          fsRunQuery<InvoiceCollectionAssignment>(
            fsCfg,
            req.rawIdToken!,
            'invoice_collection_assignments',
            [{ field: 'fieldAgentId', value: agent.agent_id }],
            500,
          ).catch(() => [] as InvoiceCollectionAssignment[]),
          fsRunQuery<DistributorAgentTerritory>(
            fsCfg,
            req.rawIdToken!,
            'distributor_agent_territories',
            [{ field: 'fieldAgentId', value: agent.agent_id }],
            100,
          ).catch(() => [] as DistributorAgentTerritory[]),
          fsRunQuery<FieldCollection>(
            fsCfg,
            req.rawIdToken!,
            'field_collections',
            [{ field: 'agent_id', value: agent.agent_id }],
            500,
          ).catch(() => [] as FieldCollection[]),
          fsRunQuery<Invoice>(
            fsCfg,
            req.rawIdToken!,
            'invoices',
            [{ field: 'distributor_id', value: distributorId }],
            1000,
          ).catch((invErr) => {
            invoiceQueryError =
              invErr instanceof Error ? invErr.message.slice(0, 260) : 'Failed to query distributor invoices.';
            console.error(
              `[RetailPulse FieldAgent Dashboard] invoices query failed for distributor ${distributorId}:`,
              invoiceQueryError,
            );
            return [] as Invoice[];
          }),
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
            300,
          ).catch(() => [] as CreditAdjustment[]),
        ]);

        // Strict distributor isolation
        const scopedRetAssignments = retAssignments.filter((a) => a.distributorId === distributorId);
        const scopedInvAssignments = invAssignments.filter(
          (a) => a.distributorId === distributorId && a.status !== 'REASSIGNED' && a.status !== 'CLOSED',
        );
        const assignedRetailerIds = new Set<string>([
          ...scopedRetAssignments.map((a) => a.retailerId),
          ...scopedInvAssignments.map((a) => a.retailerId),
        ]);

        const retailers = await loadRetailersInChunks(fsCfg, req.rawIdToken!, Array.from(assignedRetailerIds));
        const retailerById = new Map(retailers.map((r) => [r.retailer_id, r]));
        const invAssignByInvoice = new Map(scopedInvAssignments.map((a) => [a.invoiceId, a]));
        const retAssignByRetailer = new Map(scopedRetAssignments.map((a) => [a.retailerId, a]));

        // Resolve merged retailer aliases per assigned retailer
        const aliasMap = new Map<string, string[]>();
        await Promise.all(
          Array.from(assignedRetailerIds).map(async (rid) => {
            const aliases = await fsRunQuery<Retailer>(
              fsCfg,
              req.rawIdToken!,
              'retailers',
              [{ field: 'merged_into_retailer_id', value: rid }],
              50,
            ).catch(() => [] as Retailer[]);
            if (aliases.length > 0) {
              aliasMap.set(
                rid,
                aliases.map((a) => a.retailer_id).filter(Boolean),
              );
            }
          }),
        );

        const pendingByInvoice = new Map<string, number>();
        for (const col of collections) {
          if (col.status !== 'PENDING_RECONCILIATION') continue;
          for (const pa of col.proposed_allocations || []) {
            if (!pa.invoice_id) continue;
            pendingByInvoice.set(
              pa.invoice_id,
              roundCurrency((pendingByInvoice.get(pa.invoice_id) || 0) + (Number(pa.amount) || 0)),
            );
          }
        }

        const asOfDate = new Date().toISOString().slice(0, 10);
        const tasks: Array<{
          invoice_id: string;
          invoice_number: string;
          invoice_date: string;
          due_date: string | null;
          age_days: number;
          retailer_id: string;
          retailer_name: string;
          retailer_mobile: string;
          retailer_address: string;
          retailer_district: string;
          original_amount: number;
          paid_amount: number;
          remaining_due: number;
          pending_submission_amount: number;
          collection_status: InvoiceCollectionStatus;
          payment_status: InvoiceARStatus;
          is_overdue: boolean;
          assigned_at: string;
          original_file_name: string;
          content_type: string;
          file_size: number;
          file_hash: string;
          storage_status: DocumentStorageStatus;
          pdf_available: boolean;
          distributor_hidden: boolean;
        }> = [];

        const retailerCards: Array<{
          retailer_id: string;
          shop_name: string;
          mobile: string;
          address: string;
          district: string;
          pincode: string;
          total_outstanding: number;
          overdue_amount: number;
          open_invoices_count: number;
          last_visit_status: string | null;
          last_visit_at: string | null;
          territory_label: string | null;
          invoice_diagnostics: RetailerInvoiceDiagnostics;
        }> = [];

        const invoiceById = new Map(invoices.map((i) => [i.invoice_id, i]));

        for (const rid of assignedRetailerIds) {
          const retailer = retailerById.get(rid) || null;
          const retAssign = retAssignByRetailer.get(rid) || null;
          const aliasRetailerIds = aliasMap.get(rid) || [];
          const stmt = buildRetailerCompleteStatement({
            distributorId,
            retailerId: rid,
            aliasRetailerIds,
            retailer,
            assignedAgent: { agent_id: agent.agent_id, name: agent.name },
            invoices,
            payments,
            allocations,
            adjustments,
            fieldCollections: collections,
            asOfDate,
          });

          const diagnostics = diagnoseRetailerInvoicesForAgent({
            distributorId,
            retailerId: rid,
            aliasRetailerIds,
            allDistributorInvoices: invoices,
            openInvoicesCount: stmt.summary.open_invoices.length,
            paidInvoicesCount: stmt.invoices.filter((i) => i.ar_status === 'PAID').length,
            queryError: invoiceQueryError,
          });

          retailerCards.push({
            retailer_id: rid,
            shop_name: retailer?.shop_name || stmt.summary.shop_name,
            mobile: retailer?.mobile || '',
            address: retailer?.address || '',
            district: retailer?.district || '',
            pincode: retailer?.pincode || '',
            total_outstanding: stmt.summary.total_outstanding,
            overdue_amount: stmt.summary.overdue_amount,
            open_invoices_count: stmt.summary.open_invoices.length,
            last_visit_status: retAssign?.lastVisitStatus || null,
            last_visit_at: retAssign?.lastVisitAt || null,
            territory_label: retAssign?.territoryLabel || null,
            invoice_diagnostics: diagnostics,
          });

          for (const invRow of stmt.invoices) {
            if (invRow.remaining_balance <= 0.01) continue;
            const explicitTask = invAssignByInvoice.get(invRow.invoice_id) || null;
            // Include invoice if explicitly assigned to this agent OR if retailer is assigned to this agent
            if (!explicitTask && !retAssign) continue;

            const rawInv = invoiceById.get(invRow.invoice_id);
            const { dueDate, ageDays } = rawInv
              ? resolveInvoiceDueDateAndAge(rawInv, asOfDate)
              : { dueDate: invRow.due_date, ageDays: 0 };

            const colStatus: InvoiceCollectionStatus = explicitTask
              ? invRow.paid_amount > 0.01 && explicitTask.status === 'ASSIGNED'
                ? 'PARTIALLY_COLLECTED'
                : explicitTask.status
              : invRow.paid_amount > 0.01
                ? 'PARTIALLY_COLLECTED'
                : 'ASSIGNED';

            const storageStatusNormalized: DocumentStorageStatus =
              invRow.storage_status === 'VERIFIED' ||
              invRow.storage_status === 'PENDING' ||
              invRow.storage_status === 'MISSING' ||
              invRow.storage_status === 'CORRUPTED'
                ? invRow.storage_status
                : 'PENDING';

            tasks.push({
              invoice_id: invRow.invoice_id,
              invoice_number: invRow.invoice_number,
              invoice_date: invRow.invoice_date || '',
              due_date: dueDate,
              age_days: ageDays,
              retailer_id: rid,
              retailer_name: retailer?.shop_name || stmt.summary.shop_name,
              retailer_mobile: retailer?.mobile || '',
              retailer_address: retailer?.address || '',
              retailer_district: retailer?.district || '',
              original_amount: invRow.original_amount,
              paid_amount: invRow.paid_amount,
              remaining_due: invRow.remaining_balance,
              pending_submission_amount: pendingByInvoice.get(invRow.invoice_id) || 0,
              collection_status: colStatus,
              payment_status: invRow.ar_status,
              is_overdue: invRow.is_overdue,
              assigned_at: String(explicitTask?.assignedAt || retAssign?.assignedAt || ''),
              original_file_name: invRow.original_file_name || '',
              content_type: invRow.content_type || '',
              file_size: invRow.file_size || 0,
              file_hash: invRow.file_hash || '',
              storage_status: storageStatusNormalized,
              pdf_available: Boolean(invRow.pdf_available),
              distributor_hidden: Boolean(invRow.distributor_hidden),
            });
          }
        }

        // Prioritize overdue invoices first, then highest remaining due
        tasks.sort((a, b) => {
          if (a.is_overdue !== b.is_overdue) return a.is_overdue ? -1 : 1;
          return b.remaining_due - a.remaining_due;
        });

        const totalAssignedForCollection = roundCurrency(tasks.reduce((s, t) => s + t.remaining_due, 0));
        const amountSubmitted = roundCurrency(collections.reduce((s, c) => s + (Number(c.amount) || 0), 0));
        const amountAwaitingApproval = roundCurrency(
          collections
            .filter((c) => c.status === 'PENDING_RECONCILIATION' || c.status === 'CORRECTION_REQUESTED')
            .reduce((s, c) => s + (Number(c.amount) || 0), 0),
        );
        const amountApproved = roundCurrency(
          collections
            .filter((c) => c.status === 'VERIFIED')
            .reduce((s, c) => s + (Number(c.amount) || 0), 0),
        );
        const amountRejected = roundCurrency(
          collections
            .filter((c) => c.status === 'REJECTED')
            .reduce((s, c) => s + (Number(c.amount) || 0), 0),
        );
        const visitedCount = scopedRetAssignments.filter((a) => Boolean(a.lastVisitAt || a.lastVisitStatus)).length;

        res.json({
          ok: true,
          as_of_date: asOfDate,
          invoice_query_error: invoiceQueryError,
          agent: {
            agent_id: agent.agent_id,
            name: agent.name,
            distributor_id: agent.distributor_id,
            distributor_name: agent.distributor_name || agent.distributor_id,
            territories: territories
              .filter((t) => t.status === 'ACTIVE')
              .map((t) => formatTerritoryLabel(t)),
          },
          summary: {
            total_assigned_for_collection: totalAssignedForCollection,
            amount_submitted: amountSubmitted,
            amount_awaiting_approval: amountAwaitingApproval,
            amount_approved: amountApproved,
            amount_rejected: amountRejected,
            remaining_outstanding: totalAssignedForCollection,
            assigned_retailers_count: retailerCards.length,
            visited_count: visitedCount,
            pending_visits_count: Math.max(0, retailerCards.length - visitedCount),
            tasks_count: tasks.length,
          },
          tasks,
          retailers: retailerCards,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to load field agent collection dashboard.',
        });
      }
    },
  );
}
