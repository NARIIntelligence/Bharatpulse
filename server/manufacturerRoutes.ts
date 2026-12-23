import type { Express, Request, RequestHandler, Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import {
  fsCommitSetDoc,
  fsCommitUpdateDoc,
  fsDeleteDoc,
  fsGetDoc,
  fsRunQuery,
  type FsConfig,
} from './firestoreRest.ts';
import type {
  AnalyticsDataQuality,
  AnalyticsDailyProduct,
  AnalyticsDemand,
  AnalyticsDistribution,
  AnalyticsForecast,
  AnalyticsGeographic,
  AnalyticsMonthlyProduct,
  Invoice,
  InvoiceItem,
  Manufacturer,
  ManufacturerChatMessage,
  ManufacturerReport,
  ManufacturerReportJob,
  MetricDomainCode,
  ProductAliasMapping,
  ProductMasterItem,
  Retailer,
  SystemSetting,
  UserProfile,
} from '../src/types/domain.ts';
import { sanitizeId } from '../src/utils/invoiceLogic.ts';
import {
  DEFAULT_MIN_DISTINCT_RETAILERS,
  assertZeroPiiLeakage,
  buildStructured11SectionReportPayload,
  buildWarehouseRollupFromInvoices,
  detectPrivacyViolatingQuery,
  enforceBrandAuthorization,
  parseAnalystIntent,
} from '../src/utils/manufacturerIntelligence.ts';
import { evaluateMetricCatalog } from '../src/utils/metricCatalog.ts';
import {
  buildManufacturerCsvString,
  buildManufacturerExcelBuffer,
  buildManufacturerPdfBuffer,
} from '../src/utils/reportExporters.ts';

export interface AuthedManufacturerRequest extends Request {
  authUser?: {
    uid: string;
    email?: string;
    email_verified?: boolean;
  };
  rawIdToken?: string;
}

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function stripTimestamps<T extends object>(obj: T): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...(obj as Record<string, unknown>) };
  delete copy.created_at;
  delete copy.updated_at;
  return copy;
}

/**
 * Rebuilds the privacy-protected analytical warehouse strictly from verified production invoices.
 * Must be executed with an active Admin Firebase ID Token.
 */
export async function rebuildAnalyticalWarehouseOnBackend(
  fsCfg: FsConfig,
  idToken: string
): Promise<{
  ok: boolean;
  daily_count: number;
  monthly_count: number;
  geographic_count: number;
  distribution_count: number;
  demand_count: number;
  forecast_count: number;
  manufacturer_quality_count: number;
  uncertain_aliases_queued: number;
  synced_at: string;
}> {
  const [invoices, invoiceItems, retailers, manufacturers, productMaster, productAliases, settings] =
    await Promise.all([
      fsRunQuery<Invoice>(fsCfg, idToken, 'invoices', [], 500),
      fsRunQuery<InvoiceItem>(fsCfg, idToken, 'invoice_items', [], 1500),
      fsRunQuery<Retailer>(fsCfg, idToken, 'retailers', [], 500),
      fsRunQuery<Manufacturer>(fsCfg, idToken, 'manufacturers', [], 100),
      fsRunQuery<ProductMasterItem>(fsCfg, idToken, 'product_master', [], 500).catch(() => []),
      fsRunQuery<ProductAliasMapping>(fsCfg, idToken, 'product_aliases', [], 500).catch(() => []),
      fsGetDoc<SystemSetting>(fsCfg, idToken, 'system_settings', 'platform_config').catch(() => null),
    ]);

  const nowIso = new Date().toISOString();
  const minRetailers = settings?.privacy_min_retailers || DEFAULT_MIN_DISTINCT_RETAILERS;

  const rollup = buildWarehouseRollupFromInvoices({
    invoices,
    invoiceItems,
    retailers,
    manufacturers,
    productMaster,
    productAliases,
    minRetailersThreshold: minRetailers,
    nowIso,
  });

  // Helper to sync a materialized collection cleanly (upserts active IDs and deletes stale IDs)
  const syncMaterializedCollection = async <T extends object>(
    collectionName: string,
    idField: keyof T,
    docs: T[]
  ) => {
    const existing = await fsRunQuery<Record<string, unknown>>(fsCfg, idToken, collectionName, [], 600).catch(
      () => []
    );
    const activeIds = new Set(docs.map((d) => String(d[idField])));

    for (const oldDoc of existing) {
      const oldId = String(oldDoc[idField as string] || '');
      if (oldId && SAFE_ID_REGEX.test(oldId) && !activeIds.has(oldId)) {
        await fsDeleteDoc(fsCfg, idToken, collectionName, oldId).catch(() => {});
      }
    }

    for (const item of docs) {
      const docId = String(item[idField]);
      if (!SAFE_ID_REGEX.test(docId)) continue;
      await fsCommitSetDoc(fsCfg, idToken, collectionName, docId, stripTimestamps(item), ['updated_at']);
    }
  };

  await syncMaterializedCollection<AnalyticsDailyProduct>('analytics_daily_product', 'agg_id', rollup.dailyProducts);
  await syncMaterializedCollection<AnalyticsMonthlyProduct>(
    'analytics_monthly_product',
    'agg_id',
    rollup.monthlyProducts
  );
  await syncMaterializedCollection<AnalyticsGeographic>('analytics_geographic', 'geo_id', rollup.geographic);
  await syncMaterializedCollection<AnalyticsDistribution>(
    'analytics_distribution',
    'dist_agg_id',
    rollup.distribution
  );
  await syncMaterializedCollection<AnalyticsDemand>('analytics_demand', 'demand_id', rollup.demand);
  await syncMaterializedCollection<AnalyticsForecast>('analytics_forecasts', 'forecast_id', rollup.forecasts);
  await syncMaterializedCollection<AnalyticsDataQuality>('analytics_data_quality', 'quality_id', rollup.dataQuality);

  // Upsert uncertain aliases without overwriting Admin VERIFIED or REJECTED human decisions
  const existingAliasMap = new Map<string, ProductAliasMapping>();
  for (const al of productAliases) {
    existingAliasMap.set(al.alias_id, al);
  }

  let uncertainQueued = 0;
  for (const ua of rollup.uncertainAliases) {
    if (!SAFE_ID_REGEX.test(ua.alias_id)) continue;
    const prev = existingAliasMap.get(ua.alias_id);
    if (prev && (prev.review_status === 'VERIFIED' || prev.review_status === 'REJECTED')) {
      continue;
    }
    uncertainQueued += 1;
    if (prev) {
      await fsCommitUpdateDoc(
        fsCfg,
        idToken,
        'product_aliases',
        ua.alias_id,
        {
          sample_count: ua.sample_count,
          confidence: ua.confidence,
        },
        ['updated_at']
      ).catch(() => {});
    } else {
      await fsCommitSetDoc(
        fsCfg,
        idToken,
        'product_aliases',
        ua.alias_id,
        stripTimestamps(ua),
        ['created_at', 'updated_at']
      ).catch(() => {});
    }
  }

  return {
    ok: true,
    daily_count: rollup.dailyProducts.length,
    monthly_count: rollup.monthlyProducts.length,
    geographic_count: rollup.geographic.length,
    distribution_count: rollup.distribution.length,
    demand_count: rollup.demand.length,
    forecast_count: rollup.forecasts.length,
    manufacturer_quality_count: rollup.dataQuality.length,
    uncertain_aliases_queued: uncertainQueued,
    synced_at: nowIso,
  };
}

interface AuthorizedManufacturerContext {
  idToken: string;
  uid: string;
  email: string;
  userProfile: UserProfile;
  manufacturer: Manufacturer;
  minRetailers: number;
}

async function resolveAuthorizedManufacturerContext(
  fsCfg: FsConfig,
  req: AuthedManufacturerRequest
): Promise<{ ok: true; ctx: AuthorizedManufacturerContext } | { ok: false; status: number; error: string }> {
  const idToken = req.rawIdToken;
  const authUser = req.authUser;
  if (!idToken || !authUser) {
    return { ok: false, status: 401, error: 'Authentication required.' };
  }

  const userProfile = await fsGetDoc<UserProfile>(fsCfg, idToken, 'users', authUser.uid).catch(() => null);
  if (!userProfile) {
    return { ok: false, status: 403, error: 'User profile not found.' };
  }
  if (userProfile.status !== 'active') {
    return {
      ok: false,
      status: 403,
      error: `Account status is ${userProfile.status}. Contact your RetailPulse Administrator.`,
    };
  }

  let targetManufacturerId = '';
  if (userProfile.role === 'manufacturer') {
    targetManufacturerId = (userProfile.entity_id || '').trim();
    const requestedParam = String(
      req.query.manufacturer_id || (req.body && req.body.manufacturer_id) || ''
    ).trim();
    if (requestedParam && requestedParam !== targetManufacturerId) {
      return {
        ok: false,
        status: 403,
        error: 'Cross-manufacturer access violation: You are isolated to your assigned Manufacturer organization.',
      };
    }
  } else if (userProfile.role === 'admin') {
    targetManufacturerId = String(
      req.query.manufacturer_id || (req.body && req.body.manufacturer_id) || ''
    ).trim();
    if (!targetManufacturerId) {
      const allMfrs = await fsRunQuery<Manufacturer>(fsCfg, idToken, 'manufacturers', [], 20).catch(() => []);
      const firstActive = allMfrs.find((m) => m.status === 'active') || allMfrs[0];
      if (!firstActive) {
        return {
          ok: false,
          status: 404,
          error: 'No Manufacturer accounts exist yet. Create a Manufacturer organization in Admin Portal first.',
        };
      }
      targetManufacturerId = firstActive.manufacturer_id;
    }
  } else {
    return {
      ok: false,
      status: 403,
      error: 'Access denied: Manufacturer Market Intelligence is restricted to authorized Manufacturer accounts.',
    };
  }

  if (!SAFE_ID_REGEX.test(targetManufacturerId)) {
    return { ok: false, status: 400, error: 'Invalid or missing Manufacturer organization ID.' };
  }

  const [manufacturer, settings] = await Promise.all([
    fsGetDoc<Manufacturer>(fsCfg, idToken, 'manufacturers', targetManufacturerId).catch(() => null),
    fsGetDoc<SystemSetting>(fsCfg, idToken, 'system_settings', 'platform_config').catch(() => null),
  ]);

  if (!manufacturer) {
    return { ok: false, status: 404, error: `Manufacturer organization "${targetManufacturerId}" not found.` };
  }
  if (manufacturer.status !== 'active' && userProfile.role !== 'admin') {
    return {
      ok: false,
      status: 403,
      error: `Manufacturer organization "${manufacturer.name}" is currently ${manufacturer.status}.`,
    };
  }

  const minRetailers = Math.max(
    3,
    manufacturer.privacy_min_retailers || settings?.privacy_min_retailers || DEFAULT_MIN_DISTINCT_RETAILERS
  );

  return {
    ok: true,
    ctx: {
      idToken,
      uid: authUser.uid,
      email: authUser.email || userProfile.email,
      userProfile,
      manufacturer,
      minRetailers,
    },
  };
}

async function loadManufacturerScopedWarehouse(fsCfg: FsConfig, ctx: AuthorizedManufacturerContext) {
  const mfrFilter = [{ field: 'manufacturer_id', value: ctx.manufacturer.manufacturer_id }];
  const [monthlyProducts, geographic, distribution, demand, forecasts, dataQuality] = await Promise.all([
    fsRunQuery<AnalyticsMonthlyProduct>(fsCfg, ctx.idToken, 'analytics_monthly_product', mfrFilter, 400).catch(
      () => []
    ),
    fsRunQuery<AnalyticsGeographic>(fsCfg, ctx.idToken, 'analytics_geographic', mfrFilter, 400).catch(() => []),
    fsRunQuery<AnalyticsDistribution>(fsCfg, ctx.idToken, 'analytics_distribution', mfrFilter, 250).catch(() => []),
    fsRunQuery<AnalyticsDemand>(fsCfg, ctx.idToken, 'analytics_demand', mfrFilter, 400).catch(() => []),
    fsRunQuery<AnalyticsForecast>(fsCfg, ctx.idToken, 'analytics_forecasts', mfrFilter, 120).catch(() => []),
    fsGetDoc<AnalyticsDataQuality>(
      fsCfg,
      ctx.idToken,
      'analytics_data_quality',
      ctx.manufacturer.manufacturer_id
    ).catch(() => null),
  ]);

  return {
    monthlyProducts,
    geographic,
    distribution,
    demand,
    forecasts,
    dataQuality,
  };
}

export function registerManufacturerIntelligenceRoutes(
  app: Express,
  deps: {
    fsCfg: FsConfig;
    requireAuth: RequestHandler;
    rateLimit: (max: number, windowMs: number) => RequestHandler;
  }
): void {
  const { fsCfg, requireAuth, rateLimit } = deps;

  // --- A. Admin Analytical Warehouse Rebuild ---
  app.post(
    '/api/admin/warehouse/rebuild',
    rateLimit(15, 60_000),
    requireAuth,
    async (req: AuthedManufacturerRequest, res: Response) => {
      try {
        const idToken = req.rawIdToken!;
        const authUser = req.authUser!;
        const userProfile = await fsGetDoc<UserProfile>(fsCfg, idToken, 'users', authUser.uid);
        if (!userProfile || userProfile.role !== 'admin' || userProfile.status !== 'active') {
          res.status(403).json({ error: 'Only active administrators can rebuild the analytical warehouse.' });
          return;
        }

        const summary = await rebuildAnalyticalWarehouseOnBackend(fsCfg, idToken);

        const auditId = sanitizeId('aud');
        await fsCommitSetDoc(
          fsCfg,
          idToken,
          'audit_logs',
          auditId,
          {
            audit_id: auditId,
            action: 'WAREHOUSE_REBUILT',
            entity_type: 'analytics_warehouse',
            entity_id: 'global',
            actor_uid: authUser.uid,
            actor_email: authUser.email || userProfile.email,
            actor_role: 'admin',
            details: `Rebuilt sanitized warehouse: ${summary.monthly_count} monthly, ${summary.geographic_count} geographic, ${summary.uncertain_aliases_queued} uncertain aliases.`,
          },
          ['created_at']
        ).catch(() => {});

        res.json(summary);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Warehouse rebuild failed.',
        });
      }
    }
  );

  // --- B. Admin BigQuery Schema & NDJSON Warehouse Export ---
  app.get(
    '/api/admin/warehouse/bigquery-export',
    rateLimit(15, 60_000),
    requireAuth,
    async (req: AuthedManufacturerRequest, res: Response) => {
      try {
        const idToken = req.rawIdToken!;
        const authUser = req.authUser!;
        const userProfile = await fsGetDoc<UserProfile>(fsCfg, idToken, 'users', authUser.uid);
        if (!userProfile || userProfile.role !== 'admin' || userProfile.status !== 'active') {
          res.status(403).json({ error: 'Only active administrators can export BigQuery warehouse tables.' });
          return;
        }

        const [daily, monthly, geo, dist, demand, forecasts, quality] = await Promise.all([
          fsRunQuery<AnalyticsDailyProduct>(fsCfg, idToken, 'analytics_daily_product', [], 500).catch(() => []),
          fsRunQuery<AnalyticsMonthlyProduct>(fsCfg, idToken, 'analytics_monthly_product', [], 500).catch(() => []),
          fsRunQuery<AnalyticsGeographic>(fsCfg, idToken, 'analytics_geographic', [], 500).catch(() => []),
          fsRunQuery<AnalyticsDistribution>(fsCfg, idToken, 'analytics_distribution', [], 500).catch(() => []),
          fsRunQuery<AnalyticsDemand>(fsCfg, idToken, 'analytics_demand', [], 500).catch(() => []),
          fsRunQuery<AnalyticsForecast>(fsCfg, idToken, 'analytics_forecasts', [], 300).catch(() => []),
          fsRunQuery<AnalyticsDataQuality>(fsCfg, idToken, 'analytics_data_quality', [], 100).catch(() => []),
        ]);

        const bundle = {
          generated_at: new Date().toISOString(),
          bigquery_dataset: 'retailpulse_manufacturer_warehouse',
          privacy_guarantee: 'ZERO_RETAILER_PII_AGGREGATED_ONLY',
          bigquery_ddl: [
            'CREATE TABLE IF NOT EXISTS `retailpulse_manufacturer_warehouse.analytics_daily_product` (agg_id STRING, manufacturer_id STRING, brand STRING, category STRING, subcategory STRING, product_name STRING, date DATE, month STRING, state STRING, district STRING, total_sales_value NUMERIC, total_quantity FLOAT64, invoice_count INT64, distinct_retailer_count INT64, privacy_threshold_met BOOL, confidence_score FLOAT64) PARTITION BY date CLUSTER BY manufacturer_id, state, brand;',
            'CREATE TABLE IF NOT EXISTS `retailpulse_manufacturer_warehouse.analytics_geographic` (geo_id STRING, manufacturer_id STRING, brand STRING, category STRING, period_month STRING, state STRING, district STRING, city STRING, area_tier STRING, total_sales_value NUMERIC, total_quantity FLOAT64, invoice_count INT64, distinct_retailer_count INT64, active_outlet_coverage_pct FLOAT64, growth_pct FLOAT64, privacy_threshold_met BOOL) CLUSTER BY manufacturer_id, state, district;',
          ],
          tables_ndjson: {
            analytics_daily_product: daily.map((r) => JSON.stringify(r)).join('\n'),
            analytics_monthly_product: monthly.map((r) => JSON.stringify(r)).join('\n'),
            analytics_geographic: geo.map((r) => JSON.stringify(r)).join('\n'),
            analytics_distribution: dist.map((r) => JSON.stringify(r)).join('\n'),
            analytics_demand: demand.map((r) => JSON.stringify(r)).join('\n'),
            analytics_forecasts: forecasts.map((r) => JSON.stringify(r)).join('\n'),
            analytics_data_quality: quality.map((r) => JSON.stringify(r)).join('\n'),
          },
        };

        assertZeroPiiLeakage(bundle);
        res.json(bundle);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'BigQuery warehouse export failed.',
        });
      }
    }
  );

  // --- C. Manufacturer Executive Overview & Geographic Heatmap Feed ---
  app.get(
    '/api/manufacturer/overview',
    rateLimit(90, 60_000),
    requireAuth,
    async (req: AuthedManufacturerRequest, res: Response) => {
      try {
        const authCheck = await resolveAuthorizedManufacturerContext(fsCfg, req);
        if (!authCheck.ok) {
          res.status(authCheck.status).json({ error: authCheck.error });
          return;
        }
        const { ctx } = authCheck;

        const requestedBrand = req.query.brand ? String(req.query.brand).trim() : undefined;
        const requestedCategory = req.query.category ? String(req.query.category).trim() : undefined;
        const requestedState = req.query.state ? String(req.query.state).trim() : undefined;
        const requestedDistrict = req.query.district ? String(req.query.district).trim() : undefined;
        const dateFrom = req.query.date_from ? String(req.query.date_from).trim() : undefined;
        const dateTo = req.query.date_to ? String(req.query.date_to).trim() : undefined;

        const brandGuard = enforceBrandAuthorization({
          manufacturer: ctx.manufacturer,
          requestedBrand: requestedBrand && requestedBrand !== 'ALL' ? requestedBrand : undefined,
          requestedCategory: requestedCategory && requestedCategory !== 'ALL' ? requestedCategory : undefined,
        });
        if (!brandGuard.allowed) {
          res.status(403).json({ error: brandGuard.reason });
          return;
        }

        const wh = await loadManufacturerScopedWarehouse(fsCfg, ctx);
        const built = buildStructured11SectionReportPayload({
          manufacturer: ctx.manufacturer,
          queryPrompt: 'Executive Market Intelligence Overview',
          filters: {
            brand: requestedBrand,
            category: requestedCategory,
            state: requestedState,
            district: requestedDistrict,
            date_from: dateFrom,
            date_to: dateTo,
          },
          monthlyProducts: wh.monthlyProducts,
          geographic: wh.geographic,
          distribution: wh.distribution,
          demand: wh.demand,
          forecasts: wh.forecasts,
          dataQuality: wh.dataQuality,
          minRetailersThreshold: ctx.minRetailers,
        });

        // Sanitize forecasts for response (never contain PII, explicitly confidence-bounded)
        const safeForecasts = wh.forecasts.filter((fc) => {
          if (requestedBrand && requestedBrand !== 'ALL' && fc.brand.toLowerCase() !== requestedBrand.toLowerCase()) {
            return false;
          }
          if (
            requestedCategory &&
            requestedCategory !== 'ALL' &&
            fc.category.toLowerCase() !== requestedCategory.toLowerCase()
          ) {
            return false;
          }
          if (requestedState && requestedState !== 'ALL' && fc.state.toLowerCase() !== requestedState.toLowerCase()) {
            return false;
          }
          return true;
        });

        const responsePayload = {
          ok: true,
          manufacturer: {
            manufacturer_id: ctx.manufacturer.manufacturer_id,
            name: ctx.manufacturer.name,
            gstin: ctx.manufacturer.gstin || '',
            authorized_brands: brandGuard.authorizedBrands,
            product_categories: brandGuard.authorizedCategories,
            report_permissions: ctx.manufacturer.report_permissions || [],
            privacy_min_retailers: ctx.minRetailers,
            status: ctx.manufacturer.status,
          },
          date_period_label: built.datePeriodLabel,
          overview: built.payload,
          forecasts: safeForecasts,
          data_quality: wh.dataQuality || {
            quality_id: ctx.manufacturer.manufacturer_id,
            manufacturer_id: ctx.manufacturer.manufacturer_id,
            total_verified_invoices_in_scope: 0,
            total_classified_line_items: 0,
            unclassified_line_items_pending_review: 0,
            pincode_mapped_coverage_pct: 0,
            gstin_verified_outlet_pct: 0,
            avg_extraction_confidence: 0,
            privacy_min_retailers_threshold: ctx.minRetailers,
            suppressed_cells_count: 0,
            earliest_invoice_date: '',
            latest_invoice_date: '',
            data_freshness_status: 'NO_AUTHORIZED_DATA',
            last_warehouse_sync_at: '',
            updated_at: null,
          },
        };

        assertZeroPiiLeakage(responsePayload);
        res.json(responsePayload);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to load Manufacturer intelligence overview.',
        });
      }
    }
  );

  // --- D. 1,000-Metric Retail Intelligence Catalog Evaluator ---
  app.get(
    '/api/manufacturer/metrics',
    rateLimit(90, 60_000),
    requireAuth,
    async (req: AuthedManufacturerRequest, res: Response) => {
      try {
        const authCheck = await resolveAuthorizedManufacturerContext(fsCfg, req);
        if (!authCheck.ok) {
          res.status(authCheck.status).json({ error: authCheck.error });
          return;
        }
        const { ctx } = authCheck;
        const wh = await loadManufacturerScopedWarehouse(fsCfg, ctx);

        const domain = req.query.domain ? (String(req.query.domain).trim() as MetricDomainCode | 'ALL') : 'ALL';
        const search = req.query.search ? String(req.query.search).trim() : '';
        const offset = Math.max(0, Number.parseInt(String(req.query.offset || '0'), 10) || 0);
        const limit = Math.min(250, Math.max(10, Number.parseInt(String(req.query.limit || '100'), 10) || 100));

        const evaluated = evaluateMetricCatalog(
          {
            manufacturer: ctx.manufacturer,
            monthlyProducts: wh.monthlyProducts,
            geographic: wh.geographic,
            distribution: wh.distribution,
            demand: wh.demand,
            forecasts: wh.forecasts,
            dataQuality: wh.dataQuality,
            minRetailersThreshold: ctx.minRetailers,
          },
          { domain, search, offset, limit }
        );

        assertZeroPiiLeakage(evaluated);
        res.json({ ok: true, ...evaluated });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to evaluate 1,000-metric catalog.',
        });
      }
    }
  );

  // --- E. Manufacturer AI Market Analyst Chat History ---
  app.get(
    '/api/manufacturer/chat/history',
    rateLimit(90, 60_000),
    requireAuth,
    async (req: AuthedManufacturerRequest, res: Response) => {
      try {
        const authCheck = await resolveAuthorizedManufacturerContext(fsCfg, req);
        if (!authCheck.ok) {
          res.status(authCheck.status).json({ error: authCheck.error });
          return;
        }
        const { ctx } = authCheck;
        const rows = await fsRunQuery<ManufacturerChatMessage>(
          fsCfg,
          ctx.idToken,
          'manufacturer_chat_history',
          [{ field: 'manufacturer_id', value: ctx.manufacturer.manufacturer_id }],
          80
        ).catch(() => []);

        rows.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
        res.json({ ok: true, messages: rows });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to load chat history.',
        });
      }
    }
  );

  // --- F. Manufacturer AI Market Analyst Chatbot (Deterministic Warehouse + Server-Side Gemini Helium Narration) ---
  app.post(
    '/api/manufacturer/chat',
    rateLimit(35, 60_000),
    requireAuth,
    async (req: AuthedManufacturerRequest, res: Response) => {
      try {
        const authCheck = await resolveAuthorizedManufacturerContext(fsCfg, req);
        if (!authCheck.ok) {
          res.status(authCheck.status).json({ error: authCheck.error });
          return;
        }
        const { ctx } = authCheck;

        const prompt = String(req.body?.prompt || '').trim().slice(0, 1400);
        if (!prompt) {
          res.status(400).json({ error: 'Analyst prompt is required.' });
          return;
        }

        const rawSessionId = String(req.body?.session_id || '').trim();
        const sessionId = SAFE_ID_REGEX.test(rawSessionId) ? rawSessionId : sanitizeId('sess');
        const filters = (req.body?.filters || {}) as {
          brand?: string;
          category?: string;
          state?: string;
          district?: string;
          date_from?: string;
          date_to?: string;
        };
        const forceGenerateReport = Boolean(req.body?.generate_report);

        // 1. Deterministic PII & Confidential Document Guardrail
        const piiCheck = detectPrivacyViolatingQuery(prompt);
        const brandCheck = enforceBrandAuthorization({
          manufacturer: ctx.manufacturer,
          requestedBrand: filters.brand && filters.brand !== 'ALL' ? filters.brand : undefined,
          requestedCategory: filters.category && filters.category !== 'ALL' ? filters.category : undefined,
          prompt,
        });

        if (piiCheck.violated || !brandCheck.allowed) {
          const refusalText = piiCheck.violated
            ? piiCheck.reason || 'Query blocked by RetailPulse Privacy & Zero-PII Policy.'
            : brandCheck.reason || 'Query blocked by Cross-Manufacturer Brand Isolation Policy.';

          const auditId = sanitizeId('aud');
          await fsCommitSetDoc(
            fsCfg,
            ctx.idToken,
            'audit_logs',
            auditId,
            {
              audit_id: auditId,
              action: piiCheck.violated ? 'MANUFACTURER_PII_QUERY_BLOCKED' : 'MANUFACTURER_CROSS_BRAND_BLOCKED',
              entity_type: 'manufacturer',
              entity_id: ctx.manufacturer.manufacturer_id,
              actor_uid: ctx.uid,
              actor_email: ctx.email,
              actor_role: ctx.userProfile.role,
              details: `Blocked query: "${prompt.slice(0, 180)}" -> ${refusalText.slice(0, 260)}`,
            },
            ['created_at']
          ).catch(() => {});

          const userMsgId = sanitizeId('chat_u');
          const botMsgId = sanitizeId('chat_a');
          await fsCommitSetDoc(
            fsCfg,
            ctx.idToken,
            'manufacturer_chat_history',
            userMsgId,
            {
              chat_id: userMsgId,
              manufacturer_id: ctx.manufacturer.manufacturer_id,
              session_id: sessionId,
              role: 'user',
              prompt,
              response_text: prompt,
              created_by: ctx.uid,
            },
            ['created_at']
          ).catch(() => {});

          const blockedMsg: ManufacturerChatMessage = {
            chat_id: botMsgId,
            manufacturer_id: ctx.manufacturer.manufacturer_id,
            session_id: sessionId,
            role: 'assistant',
            prompt,
            response_text: refusalText,
            blocked_privacy_violation: true,
            ai_model_used: 'policy-guardrail',
            confidence_level: 'HIGH',
            data_coverage_note: 'Zero data returned — deterministic privacy & brand-isolation enforcement.',
            created_by: ctx.uid,
            created_at: new Date().toISOString(),
          };
          await fsCommitSetDoc(
            fsCfg,
            ctx.idToken,
            'manufacturer_chat_history',
            botMsgId,
            stripTimestamps(blockedMsg),
            ['created_at']
          ).catch(() => {});

          res.json({ ok: true, blocked: true, session_id: sessionId, message: blockedMsg });
          return;
        }

        // 2. Deterministic Warehouse Query Execution
        const wh = await loadManufacturerScopedWarehouse(fsCfg, ctx);
        const intent = parseAnalystIntent(prompt, ctx.manufacturer);

        const mergedFilters = {
          brand: filters.brand && filters.brand !== 'ALL' ? filters.brand : intent.target_brand,
          category: filters.category && filters.category !== 'ALL' ? filters.category : intent.target_category,
          state: filters.state && filters.state !== 'ALL' ? filters.state : intent.target_state,
          district: filters.district && filters.district !== 'ALL' ? filters.district : undefined,
          date_from: filters.date_from,
          date_to: filters.date_to,
        };

        const built = buildStructured11SectionReportPayload({
          manufacturer: ctx.manufacturer,
          queryPrompt: prompt,
          filters: mergedFilters,
          monthlyProducts: wh.monthlyProducts,
          geographic: wh.geographic,
          distribution: wh.distribution,
          demand: wh.demand,
          forecasts: wh.forecasts,
          dataQuality: wh.dataQuality,
          minRetailersThreshold: ctx.minRetailers,
        });

        const p = built.payload;

        // Build deterministic inline chart_spec & table_spec tailored to intent
        let chartSpec: ManufacturerChatMessage['chart_spec'] = {
          chart_type: 'NONE',
          title: 'Verified Warehouse Summary',
          x_label: 'Segment',
          y_label: 'Observed Secondary Sales (INR)',
          series: [],
        };
        let tableSpec: ManufacturerChatMessage['table_spec'] = {
          title: 'State Performance Summary',
          columns: ['State', 'Observed Sales', 'Units', 'Invoices', 'Active Outlets', 'Growth'],
          rows: p.state_rows.slice(0, 10).map((r) => [
            r.state,
            r.privacy_met && r.sales_inr !== null ? `₹${r.sales_inr.toLocaleString('en-IN')}` : 'Suppressed (< k)',
            r.privacy_met && r.units !== null ? r.units.toLocaleString('en-IN') : 'Suppressed',
            r.invoices,
            r.outlets_display,
            r.privacy_met && r.growth_pct !== null ? `${r.growth_pct > 0 ? '+' : ''}${r.growth_pct.toFixed(1)}%` : '—',
          ]),
        };

        if (intent.intent_type === 'MONTHLY_TREND') {
          const qualifiedMonths = p.monthly_rows.filter((m) => m.privacy_met && m.sales_inr !== null);
          chartSpec = {
            chart_type: qualifiedMonths.length > 0 ? 'LINE' : 'NONE',
            title: `Monthly Secondary Billing Trend (${built.datePeriodLabel})`,
            x_label: 'Month',
            y_label: 'Sales (INR)',
            series: qualifiedMonths.map((m) => ({
              label: m.month,
              value: m.sales_inr || 0,
              secondary_value: m.units || 0,
            })),
          };
          tableSpec = {
            title: 'Monthly Billing & MoM Trajectory',
            columns: ['Month', 'Observed Sales', 'Observed Units', 'Invoices', 'Active Outlets', 'MoM Growth'],
            rows: p.monthly_rows.map((m) => [
              m.month,
              m.privacy_met && m.sales_inr !== null ? `₹${m.sales_inr.toLocaleString('en-IN')}` : 'Suppressed (< k)',
              m.privacy_met && m.units !== null ? m.units.toLocaleString('en-IN') : 'Suppressed',
              m.invoices,
              m.outlets_display,
              m.privacy_met && m.mom_growth_pct !== null
                ? `${m.mom_growth_pct > 0 ? '+' : ''}${m.mom_growth_pct.toFixed(1)}%`
                : '—',
            ]),
          };
        } else if (intent.intent_type === 'PRODUCT_BREAKDOWN') {
          const qualifiedProds = p.product_rows.filter((pr) => pr.privacy_met && pr.sales_inr !== null).slice(0, 8);
          chartSpec = {
            chart_type: qualifiedProds.length > 0 ? 'BAR' : 'NONE',
            title: 'Authorized Brand & SKU Performance',
            x_label: 'Product / SKU',
            y_label: 'Sales (INR)',
            series: qualifiedProds.map((pr) => ({
              label: pr.product_name.slice(0, 26),
              value: pr.sales_inr || 0,
            })),
          };
          tableSpec = {
            title: 'Authorized SKU & Category Breakdown',
            columns: ['Brand', 'Category', 'Product / SKU', 'Observed Sales', 'Brand Share', 'Outlets'],
            rows: p.product_rows.slice(0, 12).map((pr) => [
              pr.brand,
              pr.category,
              pr.product_name,
              pr.privacy_met && pr.sales_inr !== null ? `₹${pr.sales_inr.toLocaleString('en-IN')}` : 'Suppressed',
              pr.privacy_met && pr.share_within_brand_pct !== null ? `${pr.share_within_brand_pct.toFixed(1)}%` : '—',
              pr.outlets_display,
            ]),
          };
        } else {
          // District comparison or geographic ranking
          const targetDistricts = intent.comparison_districts;
          const filteredDistrictRows =
            targetDistricts && targetDistricts.length > 0
              ? p.district_rows.filter((dr) =>
                  targetDistricts.some((td) => dr.district.toLowerCase().includes(td.toLowerCase()))
                )
              : p.district_rows;
          const rowsForDisplay = filteredDistrictRows.length > 0 ? filteredDistrictRows : p.district_rows;
          const qualifiedDist = rowsForDisplay.filter((d) => d.privacy_met && d.sales_inr !== null).slice(0, 8);

          chartSpec = {
            chart_type:
              qualifiedDist.length > 0
                ? intent.intent_type === 'DISTRICT_COMPARISON'
                  ? 'COMPARISON'
                  : 'BAR'
                : 'NONE',
            title: mergedFilters.state
              ? `District Secondary Billing — ${mergedFilters.state}`
              : 'Top Privacy-Qualified Districts by Observed Sales',
            x_label: 'District',
            y_label: 'Sales (INR)',
            series: qualifiedDist.map((d) => ({
              label: d.district,
              value: d.sales_inr || 0,
              secondary_value: d.units || 0,
            })),
          };
          tableSpec = {
            title: mergedFilters.state
              ? `District Performance Matrix — ${mergedFilters.state}`
              : 'District Geographic Intelligence Matrix',
            columns: ['Rank', 'State', 'District', 'Observed Sales', 'Invoices', 'Active Outlets', 'Outlet Coverage'],
            rows: rowsForDisplay.slice(0, 12).map((d) => [
              d.rank,
              d.state,
              d.district,
              d.privacy_met && d.sales_inr !== null ? `₹${d.sales_inr.toLocaleString('en-IN')}` : 'Suppressed (< k)',
              d.invoices,
              d.outlets_display,
              d.privacy_met && d.coverage_pct !== null ? `${d.coverage_pct.toFixed(1)}%` : 'Suppressed / NA',
            ]),
          };
        }

        // 3. Server-Side Gemini Helium Narration over Verified Deterministic JSON Facts Only
        let narrativeText = p.executive_summary;
        let aiModelUsed = 'deterministic-warehouse-engine';
        let aiWarning: string | undefined;

        const geminiKey = process.env.GEMINI_API_KEY?.trim();
        if (!geminiKey) {
          aiWarning =
            'GEMINI_API_KEY is not configured in Settings > Secrets. Displaying verified deterministic warehouse summary, table, and recommendations.';
        } else {
          try {
            const ai = new GoogleGenAI({
              apiKey: geminiKey,
              httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
            });

            const verifiedContextJson = JSON.stringify({
              manufacturer_name: ctx.manufacturer.name,
              authorized_brands: brandCheck.authorizedBrands,
              observation_window: built.datePeriodLabel,
              privacy_threshold_distinct_outlets: ctx.minRetailers,
              privacy_suppressed_territory_cells: p.privacy_suppressed_cells,
              total_observed_sales_inr: p.total_observed_sales,
              total_observed_units: p.total_observed_units,
              total_verified_invoices: p.total_observed_invoices,
              distinct_outlets_covered: p.distinct_retailers_covered,
              state_summary: p.state_rows.slice(0, 8),
              district_summary: p.district_rows.slice(0, 10),
              product_summary: p.product_rows.slice(0, 8),
              monthly_trends: p.monthly_rows.slice(0, 12),
              recommendations: p.recommendations,
              data_limitations: p.data_limitations,
            });

            const interaction = await ai.interactions.create({
              model: 'gemini-helium',
              system_instruction:
                'You are the Senior FMCG Retail Market Intelligence Analyst for RetailPulse AI in India. ' +
                'Answer the manufacturer question using ONLY the verified warehouse JSON facts provided. ' +
                'STRICT RULES: (1) NEVER invent or extrapolate numbers, sales, districts, or national market share; ' +
                'always refer to share as Observed RetailPulse Sample Share. ' +
                '(2) If total_verified_invoices is 0 or a territory has privacy_met=false, state honestly that observed sample is insufficient or k-anonymity suppressed (< 10 outlets). ' +
                '(3) Keep response concise (3 short paragraphs max): Executive Finding, Geographic/Product Evidence with exact INR/unit figures from JSON, and Recommended Action citing metric IDs.',
              input: `Manufacturer Analyst Question: ${prompt}\n\nVerified Warehouse Facts JSON:\n${verifiedContextJson}`,
              generation_config: { thinking_level: 'low' },
              store: false,
            });

            const outText = interaction.output_text?.trim();
            if (outText) {
              narrativeText = outText.slice(0, 10000);
              aiModelUsed = 'gemini-helium';
            }
          } catch (gemErr) {
            const msg = gemErr instanceof Error ? gemErr.message : String(gemErr);
            if (/429|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
              aiWarning =
                'Gemini API rate/quota limit (429) reached. Select a billing-enabled API key in Settings > Secrets for higher AI narrative quota. Verified deterministic warehouse metrics are shown below.';
            } else if (/403|400|PERMISSION_DENIED|API_KEY_INVALID/i.test(msg)) {
              aiWarning =
                'Gemini API key authorization error. Please verify your API key in Settings > Secrets. Verified deterministic warehouse metrics are shown below.';
            } else {
              aiWarning = `AI narrative generation unavailable (${msg.slice(0, 140)}). Verified deterministic warehouse metrics are shown below.`;
            }
          }
        }

        // Optionally persist a full 11-Section Consulting Report when requested
        let linkedReportId: string | undefined;
        if (forceGenerateReport || intent.wants_full_report) {
          const reportId = sanitizeId('mrep');
          const reportDoc: Omit<ManufacturerReport, 'created_at' | 'updated_at'> = {
            report_id: reportId,
            manufacturer_id: ctx.manufacturer.manufacturer_id,
            manufacturer_name: ctx.manufacturer.name,
            title: built.title,
            query_prompt: prompt,
            filters_applied: mergedFilters,
            date_period_label: built.datePeriodLabel,
            authorized_brands_scope: brandCheck.authorizedBrands,
            status: 'READY',
            report_payload: built.payload,
            created_by: ctx.uid,
            created_by_email: ctx.email,
          };
          assertZeroPiiLeakage(reportDoc.report_payload);
          await fsCommitSetDoc(
            fsCfg,
            ctx.idToken,
            'manufacturer_reports',
            reportId,
            reportDoc as unknown as Record<string, unknown>,
            ['created_at', 'updated_at']
          );
          linkedReportId = reportId;
        }

        const confidenceLevel: 'HIGH' | 'MEDIUM' | 'LOW' =
          p.total_observed_invoices >= 25 ? 'HIGH' : p.total_observed_invoices >= 10 ? 'MEDIUM' : 'LOW';

        const dataCoverageNote =
          p.total_observed_invoices === 0
            ? `0 verified production invoices currently match [${brandCheck.authorizedBrands.join(', ')}]. Upload distributor invoices or run Warehouse Rebuild in Admin.`
            : `Based on ${p.total_observed_invoices} verified distributor invoices (${built.datePeriodLabel}) · Privacy threshold >= ${ctx.minRetailers} distinct outlets (${p.privacy_suppressed_cells} cells suppressed).`;

        // Persist user + assistant messages to manufacturer_chat_history
        const userChatId = sanitizeId('chat_u');
        const assistantChatId = sanitizeId('chat_a');

        await fsCommitSetDoc(
          fsCfg,
          ctx.idToken,
          'manufacturer_chat_history',
          userChatId,
          {
            chat_id: userChatId,
            manufacturer_id: ctx.manufacturer.manufacturer_id,
            session_id: sessionId,
            role: 'user',
            prompt,
            response_text: prompt,
            created_by: ctx.uid,
          },
          ['created_at']
        ).catch(() => {});

        const assistantMsg: ManufacturerChatMessage = {
          chat_id: assistantChatId,
          manufacturer_id: ctx.manufacturer.manufacturer_id,
          session_id: sessionId,
          role: 'assistant',
          prompt,
          response_text: narrativeText,
          blocked_privacy_violation: false,
          chart_spec: chartSpec,
          table_spec: tableSpec,
          recommendations: p.recommendations,
          ...(linkedReportId ? { linked_report_id: linkedReportId } : {}),
          ai_model_used: aiModelUsed,
          confidence_level: confidenceLevel,
          data_coverage_note: dataCoverageNote,
          created_by: ctx.uid,
          created_at: new Date().toISOString(),
        };

        assertZeroPiiLeakage(assistantMsg);

        await fsCommitSetDoc(
          fsCfg,
          ctx.idToken,
          'manufacturer_chat_history',
          assistantChatId,
          stripTimestamps(assistantMsg),
          ['created_at']
        ).catch(() => {});

        res.json({
          ok: true,
          blocked: false,
          session_id: sessionId,
          message: assistantMsg,
          linked_report_id: linkedReportId || null,
          ai_warning: aiWarning || null,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Manufacturer AI Analyst query failed.',
        });
      }
    }
  );

  // --- G. Generate & Persist Full 11-Section Structured Consulting Report ---
  app.post(
    '/api/manufacturer/reports/generate',
    rateLimit(25, 60_000),
    requireAuth,
    async (req: AuthedManufacturerRequest, res: Response) => {
      try {
        const authCheck = await resolveAuthorizedManufacturerContext(fsCfg, req);
        if (!authCheck.ok) {
          res.status(authCheck.status).json({ error: authCheck.error });
          return;
        }
        const { ctx } = authCheck;

        const queryPrompt =
          String(req.body?.query_prompt || 'Comprehensive 11-Section Market & Distribution Consulting Report')
            .trim()
            .slice(0, 950);
        const customTitle = req.body?.title ? String(req.body.title).trim().slice(0, 220) : '';
        const filters = (req.body?.filters || {}) as {
          brand?: string;
          category?: string;
          state?: string;
          district?: string;
          date_from?: string;
          date_to?: string;
        };

        const piiCheck = detectPrivacyViolatingQuery(queryPrompt);
        if (piiCheck.violated) {
          res.status(403).json({ error: piiCheck.reason });
          return;
        }

        const brandGuard = enforceBrandAuthorization({
          manufacturer: ctx.manufacturer,
          requestedBrand: filters.brand && filters.brand !== 'ALL' ? filters.brand : undefined,
          requestedCategory: filters.category && filters.category !== 'ALL' ? filters.category : undefined,
          prompt: queryPrompt,
        });
        if (!brandGuard.allowed) {
          res.status(403).json({ error: brandGuard.reason });
          return;
        }

        const jobId = sanitizeId('rjob');
        await fsCommitSetDoc(
          fsCfg,
          ctx.idToken,
          'manufacturer_report_jobs',
          jobId,
          {
            job_id: jobId,
            manufacturer_id: ctx.manufacturer.manufacturer_id,
            query_prompt: queryPrompt,
            status: 'RUNNING',
            created_by: ctx.uid,
          } satisfies Omit<ManufacturerReportJob, 'created_at' | 'updated_at'>,
          ['created_at', 'updated_at']
        ).catch(() => {});

        const wh = await loadManufacturerScopedWarehouse(fsCfg, ctx);
        const built = buildStructured11SectionReportPayload({
          manufacturer: ctx.manufacturer,
          queryPrompt,
          filters,
          monthlyProducts: wh.monthlyProducts,
          geographic: wh.geographic,
          distribution: wh.distribution,
          demand: wh.demand,
          forecasts: wh.forecasts,
          dataQuality: wh.dataQuality,
          minRetailersThreshold: ctx.minRetailers,
        });

        assertZeroPiiLeakage(built.payload);

        const reportId = sanitizeId('mrep');
        const cleanFilters: Record<string, string> = {};
        for (const [k, v] of Object.entries(filters)) {
          if (typeof v === 'string' && v.trim() && v !== 'ALL') {
            cleanFilters[k] = v.trim();
          }
        }

        const reportRecord: ManufacturerReport = {
          report_id: reportId,
          manufacturer_id: ctx.manufacturer.manufacturer_id,
          manufacturer_name: ctx.manufacturer.name,
          title: customTitle || built.title,
          query_prompt: queryPrompt,
          filters_applied: cleanFilters,
          date_period_label: built.datePeriodLabel,
          authorized_brands_scope: brandGuard.authorizedBrands,
          status: 'READY',
          report_payload: built.payload,
          created_by: ctx.uid,
          created_by_email: ctx.email,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };

        await fsCommitSetDoc(
          fsCfg,
          ctx.idToken,
          'manufacturer_reports',
          reportId,
          stripTimestamps(reportRecord),
          ['created_at', 'updated_at']
        );

        await fsCommitUpdateDoc(
          fsCfg,
          ctx.idToken,
          'manufacturer_report_jobs',
          jobId,
          {
            report_id: reportId,
            status: 'COMPLETED',
          },
          ['updated_at']
        ).catch(() => {});

        res.status(201).json({ ok: true, report: reportRecord });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to generate 11-section consulting report.',
        });
      }
    }
  );

  // --- H. List Saved Manufacturer Consulting Reports ---
  app.get(
    '/api/manufacturer/reports',
    rateLimit(90, 60_000),
    requireAuth,
    async (req: AuthedManufacturerRequest, res: Response) => {
      try {
        const authCheck = await resolveAuthorizedManufacturerContext(fsCfg, req);
        if (!authCheck.ok) {
          res.status(authCheck.status).json({ error: authCheck.error });
          return;
        }
        const { ctx } = authCheck;
        const reports = await fsRunQuery<ManufacturerReport>(
          fsCfg,
          ctx.idToken,
          'manufacturer_reports',
          [{ field: 'manufacturer_id', value: ctx.manufacturer.manufacturer_id }],
          50
        ).catch(() => []);

        reports.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
        res.json({ ok: true, reports });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to list reports.',
        });
      }
    }
  );

  // --- I. Get Single Manufacturer Report ---
  app.get(
    '/api/manufacturer/reports/:reportId',
    rateLimit(90, 60_000),
    requireAuth,
    async (req: AuthedManufacturerRequest, res: Response) => {
      try {
        const authCheck = await resolveAuthorizedManufacturerContext(fsCfg, req);
        if (!authCheck.ok) {
          res.status(authCheck.status).json({ error: authCheck.error });
          return;
        }
        const { ctx } = authCheck;
        const reportId = String(req.params.reportId || '').trim();
        if (!SAFE_ID_REGEX.test(reportId)) {
          res.status(400).json({ error: 'Invalid reportId.' });
          return;
        }

        const report = await fsGetDoc<ManufacturerReport>(fsCfg, ctx.idToken, 'manufacturer_reports', reportId);
        if (!report || report.manufacturer_id !== ctx.manufacturer.manufacturer_id) {
          res.status(404).json({ error: 'Report not found in your authorized Manufacturer organization.' });
          return;
        }
        assertZeroPiiLeakage(report.report_payload);
        res.json({ ok: true, report });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to fetch report.',
        });
      }
    }
  );

  // --- J. Multi-Format Consulting Report Exports (PDF 1.4, 9-Sheet Excel .xlsx, Privacy-Screened CSV) ---
  app.get(
    '/api/manufacturer/reports/:reportId/export/:format',
    rateLimit(45, 60_000),
    requireAuth,
    async (req: AuthedManufacturerRequest, res: Response) => {
      try {
        const authCheck = await resolveAuthorizedManufacturerContext(fsCfg, req);
        if (!authCheck.ok) {
          res.status(authCheck.status).json({ error: authCheck.error });
          return;
        }
        const { ctx } = authCheck;
        const reportId = String(req.params.reportId || '').trim();
        const format = String(req.params.format || '').trim().toLowerCase();

        if (!SAFE_ID_REGEX.test(reportId)) {
          res.status(400).json({ error: 'Invalid reportId.' });
          return;
        }
        if (!['pdf', 'excel', 'xlsx', 'csv'].includes(format)) {
          res.status(400).json({ error: 'Unsupported export format. Allowed: pdf, excel, csv.' });
          return;
        }

        const perms = ctx.manufacturer.report_permissions || [];
        if (perms.length > 0 && ctx.userProfile.role !== 'admin') {
          if (format === 'pdf' && !perms.includes('EXPORT_PDF')) {
            res.status(403).json({ error: 'Your Manufacturer account does not have EXPORT_PDF permission.' });
            return;
          }
          if ((format === 'excel' || format === 'xlsx' || format === 'csv') && !perms.includes('EXPORT_EXCEL')) {
            res.status(403).json({ error: 'Your Manufacturer account does not have EXPORT_EXCEL permission.' });
            return;
          }
        }

        const report = await fsGetDoc<ManufacturerReport>(fsCfg, ctx.idToken, 'manufacturer_reports', reportId);
        if (!report || report.manufacturer_id !== ctx.manufacturer.manufacturer_id) {
          res.status(404).json({ error: 'Report not found in your authorized Manufacturer organization.' });
          return;
        }

        const safeSlug = report.manufacturer_name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 32);

        if (format === 'pdf') {
          const pdfBuffer = buildManufacturerPdfBuffer(report);
          res.setHeader('Content-Type', 'application/pdf');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="retailpulse-${safeSlug}-${report.report_id}.pdf"`
          );
          res.send(pdfBuffer);
          return;
        }

        if (format === 'excel' || format === 'xlsx') {
          const xlsxBuffer = buildManufacturerExcelBuffer(report);
          res.setHeader(
            'Content-Type',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          );
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="retailpulse-${safeSlug}-${report.report_id}.xlsx"`
          );
          res.send(xlsxBuffer);
          return;
        }

        const csvText = buildManufacturerCsvString(report);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="retailpulse-${safeSlug}-${report.report_id}.csv"`
        );
        res.send(csvText);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Report export failed.',
        });
      }
    }
  );
}
