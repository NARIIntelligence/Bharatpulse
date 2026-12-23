import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  Plus,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  deleteManufacturer,
  deleteProductMasterItem,
  listProductAliases,
  listProductMaster,
  reviewProductAlias,
  saveManufacturer,
  saveProductMasterItem,
} from '../../services/firestoreService';
import {
  adminDownloadBigQueryExport,
  adminRebuildAnalyticalWarehouse,
  type WarehouseRebuildSummary,
} from '../../services/apiClient';
import type {
  AccountStatus,
  Manufacturer,
  ManufacturerReportPermission,
  ProductAliasMapping,
  ProductMasterItem,
  UserProfile,
} from '../../types/domain';

interface AdminManufacturerControlProps {
  manufacturers: Manufacturer[];
  actor: UserProfile;
  onReloadAll: () => Promise<void>;
  onError: (msg: string | null) => void;
  onNotice: (msg: string | null) => void;
}

const ALL_REPORT_PERMISSIONS: Array<{ code: ManufacturerReportPermission; label: string }> = [
  { code: 'SALES', label: 'Sales Performance' },
  { code: 'GEOGRAPHIC', label: 'Geographic Heatmaps' },
  { code: 'PRODUCT', label: 'Product & SKU Mix' },
  { code: 'RETAILER_AGG', label: 'Outlet Cohort Aggregates' },
  { code: 'DISTRIBUTOR_AGG', label: 'Distribution Coverage' },
  { code: 'DEMAND', label: 'Demand & Velocity' },
  { code: 'COMPETITIVE', label: 'Category Sample Share' },
  { code: 'FINANCIAL', label: 'Financial & Basket' },
  { code: 'PREDICTIVE', label: '30/90-Day Forecasts' },
  { code: 'RECOMMENDATIONS', label: 'AI Recommendations' },
  { code: 'EXPORT_PDF', label: 'Export PDF Reports' },
  { code: 'EXPORT_EXCEL', label: 'Export Excel & CSV' },
];

const DEFAULT_PERMS: ManufacturerReportPermission[] = ALL_REPORT_PERMISSIONS.map((p) => p.code);

export function AdminManufacturerControl({
  manufacturers,
  actor,
  onReloadAll,
  onError,
  onNotice,
}: AdminManufacturerControlProps) {
  const [subView, setSubView] = useState<'tenants' | 'aliases' | 'catalog'>('tenants');

  // Warehouse operations state
  const [rebuilding, setRebuilding] = useState(false);
  const [exportingBq, setExportingBq] = useState(false);
  const [lastRebuild, setLastRebuild] = useState<WarehouseRebuildSummary | null>(null);

  // Manufacturer Tenant Form
  const [mfgForm, setMfgForm] = useState<{
    manufacturer_id?: string;
    name: string;
    gstin: string;
    category: string;
    brandsText: string;
    categoriesText: string;
    emailsText: string;
    report_permissions: ManufacturerReportPermission[];
    privacy_min_retailers: number;
    status: AccountStatus;
  }>({
    name: '',
    gstin: '',
    category: 'FMCG',
    brandsText: '',
    categoriesText: '',
    emailsText: '',
    report_permissions: DEFAULT_PERMS,
    privacy_min_retailers: 10,
    status: 'active',
  });
  const [savingMfg, setSavingMfg] = useState(false);

  // Product Master & Uncertain Aliases
  const [productMaster, setProductMaster] = useState<ProductMasterItem[]>([]);
  const [aliases, setAliases] = useState<ProductAliasMapping[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(false);

  // Alias Review Drafts keyed by alias_id
  const [aliasDrafts, setAliasDrafts] = useState<
    Record<
      string,
      {
        manufacturer_id: string;
        brand: string;
        category: string;
        subcategory: string;
        canonical_product_name: string;
      }
    >
  >({});

  // Product Master Form
  const [skuForm, setSkuForm] = useState({
    manufacturer_id: '',
    brand: '',
    category: '',
    subcategory: 'General',
    product_name: '',
    sku_code: '',
    hsn_code: '',
    pack_size: '',
    mrp: '',
  });

  const loadCatalogAndAliases = useCallback(async () => {
    setLoadingCatalog(true);
    try {
      const [skus, al] = await Promise.all([
        listProductMaster().catch(() => []),
        listProductAliases().catch(() => []),
      ]);
      setProductMaster(skus);
      setAliases(al);
    } finally {
      setLoadingCatalog(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalogAndAliases();
  }, [loadCatalogAndAliases]);

  const applyPresetTemplate = (preset: 'HUL' | 'ITC') => {
    if (preset === 'HUL') {
      setMfgForm({
        manufacturer_id: undefined,
        name: 'Hindustan Unilever Limited (HUL)',
        gstin: '27AAACH1004N1Z1',
        category: 'FMCG Personal Care & Home Care',
        brandsText: 'HUL, Clinic Plus, Sunsilk, Dove, Lifebuoy, Lux, Surf Excel, Wheel, Rin, Pond\'s, Lakme, Brooke Bond',
        categoriesText: 'Shampoo, Soap, Detergent, Skin Care, Tea',
        emailsText: mfgForm.emailsText,
        report_permissions: DEFAULT_PERMS,
        privacy_min_retailers: 10,
        status: 'active',
      });
    } else {
      setMfgForm({
        manufacturer_id: undefined,
        name: 'ITC Limited',
        gstin: '19AAACI5950L1Z7',
        category: 'FMCG Foods & Personal Care',
        brandsText: 'ITC, Fiama, Vivel, Savlon, Aashirvaad, Sunfeast, Bingo, YiPPee!, Classmate, Mangaldeep',
        categoriesText: 'Personal Wash, Atta & Staples, Biscuits, Snacks, Noodles, Stationery',
        emailsText: mfgForm.emailsText,
        report_permissions: DEFAULT_PERMS,
        privacy_min_retailers: 10,
        status: 'active',
      });
    }
  };

  const resetMfgForm = () => {
    setMfgForm({
      manufacturer_id: undefined,
      name: '',
      gstin: '',
      category: 'FMCG',
      brandsText: '',
      categoriesText: '',
      emailsText: '',
      report_permissions: DEFAULT_PERMS,
      privacy_min_retailers: 10,
      status: 'active',
    });
  };

  const handleSaveManufacturerForm = async (e: React.FormEvent) => {
    e.preventDefault();
    onError(null);
    onNotice(null);
    setSavingMfg(true);
    try {
      const brands = mfgForm.brandsText
        .split(/[,\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const categories = mfgForm.categoriesText
        .split(/[,\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const emails = mfgForm.emailsText
        .split(/[,\n;]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);

      if (brands.length === 0) {
        onError('Specify at least one authorized brand to enforce cross-manufacturer isolation.');
        setSavingMfg(false);
        return;
      }

      await saveManufacturer(
        {
          manufacturer_id: mfgForm.manufacturer_id,
          name: mfgForm.name,
          gstin: mfgForm.gstin,
          category: mfgForm.category,
          authorized_brands: brands,
          product_categories: categories,
          authorized_user_emails: emails,
          report_permissions: mfgForm.report_permissions,
          privacy_min_retailers: mfgForm.privacy_min_retailers,
          status: mfgForm.status,
        },
        actor
      );
      onNotice(
        `Manufacturer "${mfgForm.name}" saved with ${brands.length} authorized brand(s) and ${emails.length} portal user binding(s).`
      );
      resetMfgForm();
      await onReloadAll();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save Manufacturer tenant.');
    } finally {
      setSavingMfg(false);
    }
  };

  const handleRebuildWarehouse = async () => {
    setRebuilding(true);
    onError(null);
    onNotice(null);
    try {
      const summary = await adminRebuildAnalyticalWarehouse();
      setLastRebuild(summary);
      await loadCatalogAndAliases();
      onNotice(
        `Analytical Warehouse rebuilt: ${summary.monthly_count} monthly rollups, ${summary.geographic_count} geographic cells, ${summary.forecast_count} forecasts, ${summary.uncertain_aliases_queued} uncertain aliases queued for human review.`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Analytical warehouse rebuild failed.');
    } finally {
      setRebuilding(false);
    }
  };

  const handleExportBigQuery = async () => {
    setExportingBq(true);
    onError(null);
    try {
      await adminDownloadBigQueryExport();
      onNotice('Exported sanitized BigQuery DDL & NDJSON warehouse bundle.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'BigQuery export failed.');
    } finally {
      setExportingBq(false);
    }
  };

  const togglePermission = (perm: ManufacturerReportPermission) => {
    setMfgForm((prev) => {
      const exists = prev.report_permissions.includes(perm);
      return {
        ...prev,
        report_permissions: exists
          ? prev.report_permissions.filter((p) => p !== perm)
          : [...prev.report_permissions, perm],
      };
    });
  };

  const handleSaveSku = async (e: React.FormEvent) => {
    e.preventDefault();
    onError(null);
    if (!skuForm.manufacturer_id || !skuForm.brand || !skuForm.category || !skuForm.product_name) {
      onError('Select Manufacturer and enter Brand, Category, and Canonical Product Name.');
      return;
    }
    try {
      await saveProductMasterItem(
        {
          manufacturer_id: skuForm.manufacturer_id,
          brand: skuForm.brand,
          category: skuForm.category,
          subcategory: skuForm.subcategory || 'General',
          product_name: skuForm.product_name,
          sku_code: skuForm.sku_code,
          hsn_code: skuForm.hsn_code,
          pack_size: skuForm.pack_size,
          mrp: skuForm.mrp ? Number(skuForm.mrp) : undefined,
        },
        actor
      );
      setSkuForm({
        ...skuForm,
        product_name: '',
        sku_code: '',
        hsn_code: '',
        pack_size: '',
        mrp: '',
      });
      await loadCatalogAndAliases();
      onNotice('Added canonical SKU to Product Master catalog.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save SKU.');
    }
  };

  const uncertainAliases = aliases.filter((a) => a.review_status === 'UNCERTAIN_REQUIRES_REVIEW');

  return (
    <div className="space-y-6">
      {/* Analytical Warehouse Operations Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-navy-900" />
            <h2 className="text-sm font-bold text-slate-950">
              Manufacturer Analytical Warehouse &amp; Privacy Governance
            </h2>
          </div>
          <p className="text-xs text-slate-600">
            Materializes zero-PII daily, monthly, district, distribution, demand, and 30/90-day forecast tables from verified distributor GST invoices.
          </p>
          {lastRebuild && (
            <p className="text-[11px] font-mono text-slate-500 tabular-nums">
              Last Sync: {lastRebuild.synced_at} · Daily: {lastRebuild.daily_count} · Monthly:{' '}
              {lastRebuild.monthly_count} · Geo: {lastRebuild.geographic_count} · Forecasts:{' '}
              {lastRebuild.forecast_count}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleRebuildWarehouse()}
            disabled={rebuilding}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${rebuilding ? 'animate-spin' : ''}`} />
            {rebuilding ? 'Rebuilding Warehouse...' : 'Rebuild Analytical Warehouse'}
          </button>

          <button
            type="button"
            onClick={() => void handleExportBigQuery()}
            disabled={exportingBq}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-navy-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            {exportingBq ? 'Exporting...' : 'Export BigQuery NDJSON'}
          </button>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
        <button
          type="button"
          onClick={() => setSubView('tenants')}
          className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
            subView === 'tenants' ? 'bg-white text-slate-950 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Manufacturer Accounts ({manufacturers.length})
        </button>
        <button
          type="button"
          onClick={() => setSubView('aliases')}
          className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
            subView === 'aliases' ? 'bg-white text-slate-950 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Uncertain Brand Alias Review ({uncertainAliases.length})
        </button>
        <button
          type="button"
          onClick={() => setSubView('catalog')}
          className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
            subView === 'catalog' ? 'bg-white text-slate-950 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Product Master SKUs ({productMaster.length})
        </button>
      </div>

      {/* SUBVIEW 1: MANUFACTURER TENANTS & PERMISSIONS */}
      {subView === 'tenants' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          <form
            onSubmit={handleSaveManufacturerForm}
            className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4 h-fit"
          >
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <h3 className="text-sm font-bold text-slate-900">
                {mfgForm.manufacturer_id ? 'Edit Manufacturer Organization' : 'Provision Manufacturer Portal Account'}
              </h3>
              {mfgForm.manufacturer_id && (
                <button
                  type="button"
                  onClick={resetMfgForm}
                  className="text-xs font-semibold text-slate-600 hover:underline"
                >
                  Cancel Edit
                </button>
              )}
            </div>

            {!mfgForm.manufacturer_id && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-slate-500">Quick Enterprise Preset:</span>
                <button
                  type="button"
                  onClick={() => applyPresetTemplate('HUL')}
                  className="px-2.5 py-1 font-semibold text-navy-900 bg-navy-50 border border-navy-200 rounded-md hover:bg-navy-100"
                >
                  Prefill HUL Portfolio
                </button>
                <button
                  type="button"
                  onClick={() => applyPresetTemplate('ITC')}
                  className="px-2.5 py-1 font-semibold text-navy-900 bg-navy-50 border border-navy-200 rounded-md hover:bg-navy-100"
                >
                  Prefill ITC Portfolio
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Company Name
                </label>
                <input
                  required
                  value={mfgForm.name}
                  onChange={(e) => setMfgForm({ ...mfgForm, name: e.target.value })}
                  placeholder="Hindustan Unilever Limited"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  GSTIN / Business ID
                </label>
                <input
                  maxLength={15}
                  value={mfgForm.gstin}
                  onChange={(e) => setMfgForm({ ...mfgForm, gstin: e.target.value.toUpperCase() })}
                  placeholder="27AAACH1004N1Z1"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Account Status
                </label>
                <select
                  value={mfgForm.status}
                  onChange={(e) => setMfgForm({ ...mfgForm, status: e.target.value as AccountStatus })}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                >
                  <option value="active">Active</option>
                  <option value="suspended">Suspended</option>
                  <option value="disabled">Disabled</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Authorized Brands (comma-separated, strictly isolated)
              </label>
              <textarea
                rows={2}
                required
                value={mfgForm.brandsText}
                onChange={(e) => setMfgForm({ ...mfgForm, brandsText: e.target.value })}
                placeholder="HUL, Clinic Plus, Sunsilk, Dove, Lifebuoy, Surf Excel"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Authorized Product Categories (comma-separated)
              </label>
              <input
                value={mfgForm.categoriesText}
                onChange={(e) => setMfgForm({ ...mfgForm, categoriesText: e.target.value })}
                placeholder="Shampoo, Soap, Detergent, Skin Care, Tea"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Authorized Portal Login Emails (comma-separated, synced to /manufacturer/login)
              </label>
              <textarea
                rows={2}
                value={mfgForm.emailsText}
                onChange={(e) => setMfgForm({ ...mfgForm, emailsText: e.target.value })}
                placeholder="insights@hul.co.in, category.head@hul.co.in"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Minimum Distinct Retail Outlets for k-Anonymity (default 10)
              </label>
              <input
                type="number"
                min={3}
                max={1000}
                value={mfgForm.privacy_min_retailers}
                onChange={(e) =>
                  setMfgForm({
                    ...mfgForm,
                    privacy_min_retailers: Math.max(3, Number(e.target.value) || 10),
                  })
                }
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono tabular-nums"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-700">Report &amp; Export Permissions</span>
                <button
                  type="button"
                  onClick={() => setMfgForm({ ...mfgForm, report_permissions: DEFAULT_PERMS })}
                  className="text-[11px] font-semibold text-navy-700 hover:underline"
                >
                  Select All
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5 p-3 rounded-lg bg-slate-50 border border-slate-200">
                {ALL_REPORT_PERMISSIONS.map((perm) => (
                  <label key={perm.code} className="inline-flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={mfgForm.report_permissions.includes(perm.code)}
                      onChange={() => togglePermission(perm.code)}
                      className="rounded border-slate-300 text-navy-900"
                    />
                    <span className="truncate">{perm.label}</span>
                  </label>
                ))}
              </div>
            </div>

            <button
              type="submit"
              disabled={savingMfg}
              className="w-full py-2.5 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50"
            >
              {savingMfg
                ? 'Saving & Syncing Role Bindings...'
                : mfgForm.manufacturer_id
                  ? 'Update Manufacturer & Permissions'
                  : 'Create Manufacturer Portal Account'}
            </button>
          </form>

          {/* Directory Table */}
          <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden h-fit">
            <div className="p-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                Provisioned Manufacturer Organizations ({manufacturers.length})
              </h3>
              <span className="text-xs text-slate-500 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-navy-800" />
                Strict Brand &amp; Zero-PII Isolation
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Manufacturer</th>
                    <th className="py-3 px-4 font-semibold">Authorized Brands &amp; Categories</th>
                    <th className="py-3 px-4 font-semibold">Portal Users</th>
                    <th className="py-3 px-4 font-semibold text-right">k-Gate</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                    <th className="py-3 px-4 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {manufacturers.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 px-4 text-center text-slate-500">
                        No Manufacturer organizations provisioned yet. Use the form or HUL/ITC preset to create one.
                      </td>
                    </tr>
                  ) : (
                    manufacturers.map((m) => (
                      <tr key={m.manufacturer_id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <p className="font-semibold text-slate-900">{m.name}</p>
                          <p className="text-[11px] font-mono text-slate-500">
                            {m.manufacturer_id} {m.gstin ? `· ${m.gstin}` : ''}
                          </p>
                        </td>
                        <td className="py-3 px-4 max-w-xs">
                          <p className="text-slate-800 font-medium truncate">
                            {(m.authorized_brands || []).join(', ') || 'No brands assigned'}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {(m.product_categories || []).join(', ') || m.category || '—'}
                          </p>
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-600">
                          {(m.authorized_user_emails || []).length > 0
                            ? `${m.authorized_user_emails!.length} user(s)`
                            : '0 users'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                          &ge; {m.privacy_min_retailers ?? 10}
                        </td>
                        <td className="py-3 px-4 capitalize text-slate-700">{m.status}</td>
                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() =>
                              setMfgForm({
                                manufacturer_id: m.manufacturer_id,
                                name: m.name,
                                gstin: m.gstin || '',
                                category: m.category || 'FMCG',
                                brandsText: (m.authorized_brands || []).join(', '),
                                categoriesText: (m.product_categories || []).join(', '),
                                emailsText: (m.authorized_user_emails || []).join(', '),
                                report_permissions:
                                  m.report_permissions && m.report_permissions.length > 0
                                    ? m.report_permissions
                                    : DEFAULT_PERMS,
                                privacy_min_retailers: m.privacy_min_retailers ?? 10,
                                status: m.status,
                              })
                            }
                            className="text-navy-700 font-semibold hover:underline"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await deleteManufacturer(m.manufacturer_id, actor);
                              await onReloadAll();
                            }}
                            className="text-red-700 font-semibold hover:underline"
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUBVIEW 2: UNCERTAIN BRAND ALIAS HUMAN REVIEW QUEUE */}
      {subView === 'aliases' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Uncertain Invoice Line-Item Alias Review Queue ({uncertainAliases.length} Pending)
              </h3>
              <p className="text-xs text-slate-500">
                Ambiguous distributor invoice descriptions are quarantined from Manufacturer reports until verified here, preventing brand misattribution.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadCatalogAndAliases()}
              className="px-3 py-1.5 text-xs font-semibold text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              Refresh Queue
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-4 font-semibold">Raw Invoice Line Text</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Occurrences</th>
                  <th className="py-2.5 px-4 font-semibold">Assign Manufacturer</th>
                  <th className="py-2.5 px-4 font-semibold">Canonical Brand</th>
                  <th className="py-2.5 px-4 font-semibold">Category</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Decision</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loadingCatalog ? (
                  <tr>
                    <td colSpan={6} className="py-8 px-4 text-center text-slate-500">
                      Loading product alias queue...
                    </td>
                  </tr>
                ) : uncertainAliases.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 px-4 text-center text-slate-500">
                      Zero uncertain brand aliases pending review. Run &ldquo;Rebuild Analytical Warehouse&rdquo; after new distributor invoices arrive.
                    </td>
                  </tr>
                ) : (
                  uncertainAliases.map((al) => {
                    const draft = aliasDrafts[al.alias_id] || {
                      manufacturer_id: al.manufacturer_id || manufacturers[0]?.manufacturer_id || '',
                      brand: al.brand || '',
                      category: al.category || 'FMCG',
                      subcategory: al.subcategory || 'General',
                      canonical_product_name: al.canonical_product_name || al.raw_text,
                    };

                    return (
                      <tr key={al.alias_id}>
                        <td className="py-2.5 px-4 font-mono text-slate-900">{al.raw_text}</td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                          {al.sample_count}
                        </td>
                        <td className="py-2.5 px-4">
                          <select
                            aria-label={`Manufacturer for ${al.raw_text}`}
                            value={draft.manufacturer_id}
                            onChange={(e) =>
                              setAliasDrafts({
                                ...aliasDrafts,
                                [al.alias_id]: { ...draft, manufacturer_id: e.target.value },
                              })
                            }
                            className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                          >
                            <option value="">Select Manufacturer</option>
                            {manufacturers.map((m) => (
                              <option key={m.manufacturer_id} value={m.manufacturer_id}>
                                {m.name}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="py-2.5 px-4">
                          <input
                            aria-label={`Brand for ${al.raw_text}`}
                            value={draft.brand}
                            onChange={(e) =>
                              setAliasDrafts({
                                ...aliasDrafts,
                                [al.alias_id]: { ...draft, brand: e.target.value },
                              })
                            }
                            placeholder="e.g. Clinic Plus"
                            className="px-2 py-1 text-xs border border-slate-300 rounded w-32"
                          />
                        </td>
                        <td className="py-2.5 px-4">
                          <input
                            aria-label={`Category for ${al.raw_text}`}
                            value={draft.category}
                            onChange={(e) =>
                              setAliasDrafts({
                                ...aliasDrafts,
                                [al.alias_id]: { ...draft, category: e.target.value },
                              })
                            }
                            placeholder="e.g. Shampoo"
                            className="px-2 py-1 text-xs border border-slate-300 rounded w-28"
                          />
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={async () => {
                              if (!draft.manufacturer_id || !draft.brand) {
                                onError('Select a Manufacturer and enter a Canonical Brand before verifying.');
                                return;
                              }
                              await reviewProductAlias(
                                {
                                  alias_id: al.alias_id,
                                  review_status: 'VERIFIED',
                                  manufacturer_id: draft.manufacturer_id,
                                  brand: draft.brand,
                                  category: draft.category,
                                  subcategory: draft.subcategory,
                                  canonical_product_name: draft.canonical_product_name,
                                },
                                actor
                              );
                              await loadCatalogAndAliases();
                              onNotice(`Verified alias "${al.raw_text}" -> ${draft.brand}. Rebuild Warehouse to include in reports.`);
                            }}
                            className="inline-flex items-center gap-1 text-emerald-800 font-semibold hover:underline"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Verify
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await reviewProductAlias(
                                { alias_id: al.alias_id, review_status: 'REJECTED' },
                                actor
                              );
                              await loadCatalogAndAliases();
                              onNotice(`Rejected alias "${al.raw_text}".`);
                            }}
                            className="inline-flex items-center gap-1 text-red-700 font-semibold hover:underline"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Reject
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUBVIEW 3: PRODUCT MASTER SKU CATALOG */}
      {subView === 'catalog' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleSaveSku}
            className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-3 h-fit"
          >
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <Plus className="w-4 h-4 text-navy-800" />
              Add Canonical Product Master SKU
            </h3>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Manufacturer</label>
              <select
                required
                value={skuForm.manufacturer_id}
                onChange={(e) => setSkuForm({ ...skuForm, manufacturer_id: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Select Manufacturer</option>
                {manufacturers.map((m) => (
                  <option key={m.manufacturer_id} value={m.manufacturer_id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Brand</label>
                <input
                  required
                  value={skuForm.brand}
                  onChange={(e) => setSkuForm({ ...skuForm, brand: e.target.value })}
                  placeholder="Clinic Plus"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                <input
                  required
                  value={skuForm.category}
                  onChange={(e) => setSkuForm({ ...skuForm, category: e.target.value })}
                  placeholder="Shampoo"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Canonical Product / SKU Name
              </label>
              <input
                required
                value={skuForm.product_name}
                onChange={(e) => setSkuForm({ ...skuForm, product_name: e.target.value })}
                placeholder="Clinic Plus Strong & Long Shampoo 175ml"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">HSN Code</label>
                <input
                  value={skuForm.hsn_code}
                  onChange={(e) => setSkuForm({ ...skuForm, hsn_code: e.target.value })}
                  placeholder="330510"
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Pack Size</label>
                <input
                  value={skuForm.pack_size}
                  onChange={(e) => setSkuForm({ ...skuForm, pack_size: e.target.value })}
                  placeholder="175 ml"
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">MRP (INR)</label>
                <input
                  type="number"
                  min={0}
                  value={skuForm.mrp}
                  onChange={(e) => setSkuForm({ ...skuForm, mrp: e.target.value })}
                  placeholder="145"
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg font-mono"
                />
              </div>
            </div>

            <button
              type="submit"
              className="w-full py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800"
            >
              Save Product Master SKU
            </button>
          </form>

          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden h-fit">
            <div className="p-4 border-b border-slate-200">
              <h3 className="text-sm font-bold text-slate-900">
                Product Master Catalog ({productMaster.length})
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="py-2.5 px-4 font-semibold">Brand · Category</th>
                    <th className="py-2.5 px-4 font-semibold">Canonical Product Name</th>
                    <th className="py-2.5 px-4 font-semibold">HSN / Pack</th>
                    <th className="py-2.5 px-4 font-semibold text-right">MRP</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {productMaster.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 px-4 text-center text-slate-500">
                        Product Master catalog is empty. Built-in Indian FMCG brand lexicon classifies standard HUL, ITC, P&amp;G, Dabur, Marico, Godrej, Parle, Britannia, and Nestle items automatically; add custom SKUs here to extend exact matching.
                      </td>
                    </tr>
                  ) : (
                    productMaster.map((sku) => (
                      <tr key={sku.product_id}>
                        <td className="py-2.5 px-4">
                          <span className="font-semibold text-slate-900">{sku.brand}</span>
                          <span className="text-slate-500"> · {sku.category}</span>
                        </td>
                        <td className="py-2.5 px-4 text-slate-800">{sku.product_name}</td>
                        <td className="py-2.5 px-4 font-mono text-slate-600">
                          {sku.hsn_code || '—'} {sku.pack_size ? `· ${sku.pack_size}` : ''}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                          {sku.mrp !== undefined ? `₹${sku.mrp}` : '—'}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          <button
                            type="button"
                            onClick={async () => {
                              await deleteProductMasterItem(sku.product_id, actor);
                              await loadCatalogAndAliases();
                            }}
                            className="text-red-700 font-semibold hover:underline"
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
