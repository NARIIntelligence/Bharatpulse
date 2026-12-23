import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  Layers,
  LogOut,
  MapPin,
  Menu,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  downloadManufacturerReportExport,
  fetchManufacturerChatHistory,
  fetchManufacturerMetrics,
  fetchManufacturerOverview,
  fetchSingleManufacturerReport,
  generateManufacturerConsultingReport,
  listManufacturerConsultingReports,
  sendManufacturerAnalystPrompt,
  type ManufacturerMetricsResponse,
  type ManufacturerOverviewResponse,
  type ManufacturerScopeFilters,
} from '../services/apiClient';
import type {
  ManufacturerChatMessage,
  ManufacturerReport,
  MetricDomainCode,
} from '../types/domain';
import { formatINR } from '../utils/invoiceLogic';
import { sanitizeId } from '../utils/invoiceLogic';
import { IndiaGeoHeatmap } from '../components/manufacturer/IndiaGeoHeatmap';
import { ConsultingReportReader } from '../components/manufacturer/ConsultingReportReader';

type ManufacturerTab = 'analyst' | 'overview' | 'geographic' | 'metrics' | 'reports';

const METRIC_DOMAINS: Array<{ code: MetricDomainCode | 'ALL'; label: string }> = [
  { code: 'ALL', label: 'All 1,000' },
  { code: 'SALES', label: 'Sales' },
  { code: 'GEOGRAPHIC', label: 'Geographic' },
  { code: 'PRODUCT', label: 'Product' },
  { code: 'RETAILER_AGG', label: 'Outlet Cohorts' },
  { code: 'DISTRIBUTOR_AGG', label: 'Distribution' },
  { code: 'DEMAND', label: 'Demand' },
  { code: 'COMPETITIVE', label: 'Category Share' },
  { code: 'FINANCIAL', label: 'Financial' },
  { code: 'PREDICTIVE', label: 'Predictive' },
  { code: 'RECOMMENDATIONS', label: 'Decisions' },
];

const SUGGESTED_ANALYST_PROMPTS: string[] = [
  'Which district in Uttar Pradesh has the highest sales for my authorized brands?',
  'Compare Lucknow and Jhansi secondary billing and outlet coverage.',
  'Show monthly secondary sales trend and MoM growth trajectory.',
  'Which authorized SKUs and categories contribute the highest observed sample share?',
  'Where should we expand distributor coverage based on high velocity and white-space districts?',
  'Generate a detailed 11-section consulting report for our authorized portfolio.',
];

function InlineAnalystChart({
  chartSpec,
}: {
  chartSpec: NonNullable<ManufacturerChatMessage['chart_spec']>;
}) {
  if (chartSpec.chart_type === 'NONE' || !chartSpec.series || chartSpec.series.length === 0) {
    return null;
  }

  const maxVal = Math.max(1, ...chartSpec.series.map((s) => s.value));

  if (chartSpec.chart_type === 'LINE' && chartSpec.series.length >= 2) {
    const width = 560;
    const height = 170;
    const padX = 36;
    const padY = 24;
    const innerW = width - padX * 2;
    const innerH = height - padY * 2;

    const points = chartSpec.series.map((pt, idx) => {
      const x = padX + (idx / Math.max(1, chartSpec.series.length - 1)) * innerW;
      const y = padY + innerH - (pt.value / maxVal) * innerH;
      return { ...pt, x, y };
    });

    const polyline = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

    return (
      <div className="border border-slate-200 rounded-lg p-4 bg-white space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h4 className="text-xs font-bold text-slate-900">{chartSpec.title}</h4>
          <span className="text-[11px] text-slate-500">{chartSpec.y_label}</span>
        </div>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-40 overflow-visible"
          role="img"
          aria-label={chartSpec.title}
        >
          <line
            x1={padX}
            y1={padY + innerH}
            x2={width - padX}
            y2={padY + innerH}
            stroke="#cbd5e1"
            strokeWidth="1"
          />
          <polyline
            fill="none"
            stroke="#0f172a"
            strokeWidth="2.2"
            points={polyline}
          />
          {points.map((pt, i) => (
            <g key={i}>
              <circle cx={pt.x} cy={pt.y} r="3.5" fill="#0f172a" />
              <text
                x={pt.x}
                y={height - 4}
                textAnchor="middle"
                className="fill-slate-500 text-[10px] font-mono"
              >
                {pt.label.slice(0, 10)}
              </text>
            </g>
          ))}
        </svg>
      </div>
    );
  }

  return (
    <div className="border border-slate-200 rounded-lg p-4 bg-white space-y-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <h4 className="text-xs font-bold text-slate-900">{chartSpec.title}</h4>
        <span className="text-[11px] text-slate-500">{chartSpec.y_label}</span>
      </div>
      <div className="space-y-2">
        {chartSpec.series.map((item, idx) => {
          const widthPct = Math.max(3, Math.round((item.value / maxVal) * 100));
          return (
            <div key={idx} className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-800 truncate max-w-[65%]">{item.label}</span>
                <span className="font-mono tabular-nums font-semibold text-slate-900">
                  {formatINR(item.value)}
                </span>
              </div>
              <div className="h-2 w-full bg-slate-100 rounded-sm overflow-hidden">
                <div
                  className="h-full bg-navy-900 rounded-sm"
                  style={{ width: `${widthPct}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ManufacturerPortal() {
  const { profile, logout } = useAuth();
  const [activeTab, setActiveTab] = useState<ManufacturerTab>('analyst');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Global Scope Filters
  const [brandFilter, setBrandFilter] = useState('ALL');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [stateFilter, setStateFilter] = useState('ALL');
  const [districtFilter, setDistrictFilter] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // Warehouse Overview State
  const [overviewData, setOverviewData] = useState<ManufacturerOverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // AI Analyst Chat State
  const [sessionId] = useState(() => sanitizeId('sess'));
  const [chatMessages, setChatMessages] = useState<ManufacturerChatMessage[]>([]);
  const [promptInput, setPromptInput] = useState('');
  const [sendingPrompt, setSendingPrompt] = useState(false);
  const [aiWarning, setAiWarning] = useState<string | null>(null);

  // 1,000-Metric Catalog State
  const [metricDomain, setMetricDomain] = useState<MetricDomainCode | 'ALL'>('ALL');
  const [metricSearch, setMetricSearch] = useState('');
  const [metricOffset, setMetricOffset] = useState(0);
  const metricLimit = 50;
  const [metricsData, setMetricsData] = useState<ManufacturerMetricsResponse | null>(null);
  const [loadingMetrics, setLoadingMetrics] = useState(false);

  // Reports State
  const [reports, setReports] = useState<ManufacturerReport[]>([]);
  const [selectedReport, setSelectedReport] = useState<ManufacturerReport | null>(null);
  const [generatingReport, setGeneratingReport] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<string | null>(null);

  const currentFilters = useCallback(
    (): ManufacturerScopeFilters => ({
      brand: brandFilter !== 'ALL' ? brandFilter : undefined,
      category: categoryFilter !== 'ALL' ? categoryFilter : undefined,
      state: stateFilter !== 'ALL' ? stateFilter : undefined,
      district: districtFilter !== 'ALL' ? districtFilter : undefined,
      date_from: dateFrom || undefined,
      date_to: dateTo || undefined,
    }),
    [brandFilter, categoryFilter, stateFilter, districtFilter, dateFrom, dateTo]
  );

  const loadWorkspace = useCallback(async () => {
    setLoadingOverview(true);
    setError(null);
    try {
      const [ov, history, savedReports] = await Promise.all([
        fetchManufacturerOverview(currentFilters()),
        fetchManufacturerChatHistory().catch(() => []),
        listManufacturerConsultingReports().catch(() => []),
      ]);
      setOverviewData(ov);
      setChatMessages(history);
      setReports(savedReports);
      if (savedReports.length > 0 && !selectedReport) {
        setSelectedReport(savedReports[0]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Manufacturer Market Intelligence workspace.');
    } finally {
      setLoadingOverview(false);
    }
  }, [currentFilters, selectedReport]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const loadMetricsCatalog = useCallback(async () => {
    setLoadingMetrics(true);
    try {
      const res = await fetchManufacturerMetrics({
        domain: metricDomain,
        search: metricSearch,
        offset: metricOffset,
        limit: metricLimit,
      });
      setMetricsData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to evaluate 1,000-metric catalog.');
    } finally {
      setLoadingMetrics(false);
    }
  }, [metricDomain, metricSearch, metricOffset]);

  useEffect(() => {
    if (activeTab === 'metrics' || !metricsData) {
      void loadMetricsCatalog();
    }
  }, [activeTab, loadMetricsCatalog, metricsData]);

  const handleSendPrompt = async (customPrompt?: string, alsoGenerateReport = false) => {
    const text = (customPrompt ?? promptInput).trim();
    if (!text || sendingPrompt) return;

    setSendingPrompt(true);
    setError(null);
    setAiWarning(null);
    if (!customPrompt) setPromptInput('');

    const optimisticUserMsg: ManufacturerChatMessage = {
      chat_id: sanitizeId('local_u'),
      manufacturer_id: overviewData?.manufacturer.manufacturer_id || '',
      session_id: sessionId,
      role: 'user',
      prompt: text,
      response_text: text,
      created_by: profile?.uid || '',
      created_at: new Date().toISOString(),
    };
    setChatMessages((prev) => [...prev, optimisticUserMsg]);

    try {
      const resp = await sendManufacturerAnalystPrompt({
        prompt: text,
        session_id: sessionId,
        filters: currentFilters(),
        generate_report: alsoGenerateReport,
      });

      setChatMessages((prev) => [...prev, resp.message]);
      if (resp.ai_warning) {
        setAiWarning(resp.ai_warning);
      }

      if (resp.linked_report_id) {
        const freshReports = await listManufacturerConsultingReports().catch(() => []);
        setReports(freshReports);
        const found =
          freshReports.find((r) => r.report_id === resp.linked_report_id) ||
          (await fetchSingleManufacturerReport(resp.linked_report_id).catch(() => null));
        if (found) {
          setSelectedReport(found);
          setNotice(`11-Section Consulting Report (${found.report_id}) generated and saved to your Report Library.`);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analyst query failed.');
    } finally {
      setSendingPrompt(false);
    }
  };

  const handleGenerateFullReport = async () => {
    if (generatingReport) return;
    setGeneratingReport(true);
    setError(null);
    setNotice(null);
    try {
      const created = await generateManufacturerConsultingReport({
        query_prompt:
          promptInput.trim() ||
          'Comprehensive 11-Section Indian Offline Retail Distribution & Brand Intelligence Report',
        filters: currentFilters(),
      });
      const freshReports = await listManufacturerConsultingReports().catch(() => [created]);
      setReports(freshReports);
      setSelectedReport(created);
      setActiveTab('reports');
      setNotice(`Generated 11-Section Consulting Report "${created.title}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate consulting report.');
    } finally {
      setGeneratingReport(false);
    }
  };

  const handleExportReport = async (reportId: string, format: 'pdf' | 'excel' | 'csv') => {
    setExportingFormat(`${reportId}:${format}`);
    setError(null);
    try {
      await downloadManufacturerReportExport(reportId, format);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()}.`);
    } finally {
      setExportingFormat(null);
    }
  };

  const mfr = overviewData?.manufacturer;
  const ov = overviewData?.overview;
  const dq = overviewData?.data_quality;
  const availableStates = Array.from(
    new Set((ov?.state_rows || []).map((s) => s.state).filter(Boolean))
  ).sort();
  const availableDistricts = Array.from(
    new Set(
      (ov?.district_rows || [])
        .filter((d) => stateFilter === 'ALL' || d.state.toLowerCase() === stateFilter.toLowerCase())
        .map((d) => d.district)
        .filter(Boolean)
    )
  ).sort();

  const navItems: Array<{
    id: ManufacturerTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    meta?: string;
  }> = [
    { id: 'analyst', label: 'AI Market Analyst', icon: MessageSquare },
    { id: 'overview', label: 'Executive Overview', icon: BarChart3 },
    { id: 'geographic', label: 'Geographic Heatmap', icon: MapPin },
    { id: 'metrics', label: '1,000-Metric Catalog', icon: Layers, meta: '1,000' },
    {
      id: 'reports',
      label: 'Report Library',
      icon: BookOpen,
      meta: reports.length > 0 ? String(reports.length) : undefined,
    },
  ];

  const activeNavLabel = navItems.find((n) => n.id === activeTab)?.label || 'Intelligence';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop 256px Enterprise Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col bg-white border-r border-slate-200 shrink-0">
        <div className="h-16 px-5 border-b border-slate-200 flex items-center justify-between">
          <div>
            <p className="text-sm font-bold text-navy-900 font-display">RetailPulse AI</p>
            <p className="text-[11px] text-slate-500">Manufacturer Intelligence</p>
          </div>
        </div>

        {mfr && (
          <div className="px-5 py-4 border-b border-slate-100 space-y-1 bg-slate-50/60">
            <p className="text-xs font-bold text-slate-900 truncate" title={mfr.name}>
              {mfr.name}
            </p>
            <p className="text-[11px] text-slate-500 truncate">
              Brands: {mfr.authorized_brands.join(', ') || 'Pending Admin Assignment'}
            </p>
            <p className="text-[11px] text-slate-500 font-mono tabular-nums">
              k-Anonymity &ge; {mfr.privacy_min_retailers} outlets
            </p>
          </div>
        )}

        <nav className="flex-1 p-3 space-y-1" aria-label="Manufacturer Intelligence Navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-navy-900 text-white'
                    : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
                }`}
              >
                <span className="inline-flex items-center gap-2.5 whitespace-nowrap">
                  <Icon className="w-4 h-4 shrink-0" />
                  {item.label}
                </span>
                {item.meta && (
                  <span
                    className={`text-[11px] font-mono tabular-nums ${
                      active ? 'text-slate-200' : 'text-slate-400'
                    }`}
                  >
                    {item.meta}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-3">
          <div className="text-[11px] text-slate-500 leading-relaxed">
            <p className="font-semibold text-slate-700 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-navy-800 shrink-0" />
              Zero-PII Isolation Active
            </p>
            <p className="mt-0.5">
              Raw bills, PDFs, retailer mobile numbers, and GSTINs are cryptographically excluded.
            </p>
          </div>
          <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
            <span className="text-xs text-slate-600 truncate" title={profile?.email}>
              {profile?.email}
            </span>
            <button
              type="button"
              onClick={logout}
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 hover:text-red-700 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Slide-Over Navigation */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-64 max-w-[80vw] bg-white h-full border-r border-slate-200 flex flex-col z-50">
            <div className="h-14 px-4 border-b border-slate-200 flex items-center justify-between">
              <span className="text-sm font-bold text-navy-900">RetailPulse AI</span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation menu"
                className="p-1.5 text-slate-500 hover:text-slate-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-xs font-semibold ${
                      active ? 'bg-navy-900 text-white' : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Icon className="w-4 h-4" />
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-200">
              <button
                type="button"
                onClick={logout}
                className="w-full py-2 px-3 text-xs font-semibold text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Sign Out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Workspace */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Contextual SaaS Top Header */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 text-slate-600 hover:text-slate-900 rounded-lg border border-slate-200"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs text-slate-500 truncate">
                <span>Manufacturer Intelligence</span>
                <span aria-hidden="true">/</span>
                <span className="font-semibold text-slate-900">{activeNavLabel}</span>
                {overviewData?.date_period_label && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="hidden sm:inline">{overviewData.date_period_label}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => void loadWorkspace()}
              disabled={loadingOverview}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingOverview ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => void handleGenerateFullReport()}
              disabled={generatingReport}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50 whitespace-nowrap"
            >
              <FileText className="w-3.5 h-3.5" />
              {generatingReport ? 'Generating Report...' : 'Generate 11-Section Report'}
            </button>
          </div>
        </header>

        {/* Global Scope Filter Bar */}
        <div className="bg-white border-b border-slate-200 px-4 sm:px-6 py-3">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2.5 items-end">
            <div>
              <label htmlFor="mfr-brand-filter" className="block text-[11px] font-medium text-slate-600 mb-1">
                Authorized Brand
              </label>
              <select
                id="mfr-brand-filter"
                value={brandFilter}
                onChange={(e) => setBrandFilter(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
              >
                <option value="ALL">All Authorized Brands</option>
                {(mfr?.authorized_brands || []).map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="mfr-cat-filter" className="block text-[11px] font-medium text-slate-600 mb-1">
                Product Category
              </label>
              <select
                id="mfr-cat-filter"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
              >
                <option value="ALL">All Categories</option>
                {(mfr?.product_categories || []).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="mfr-state-filter" className="block text-[11px] font-medium text-slate-600 mb-1">
                State
              </label>
              <select
                id="mfr-state-filter"
                value={stateFilter}
                onChange={(e) => {
                  setStateFilter(e.target.value);
                  setDistrictFilter('ALL');
                }}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
              >
                <option value="ALL">All India States</option>
                {availableStates.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="mfr-dist-filter" className="block text-[11px] font-medium text-slate-600 mb-1">
                District
              </label>
              <select
                id="mfr-dist-filter"
                value={districtFilter}
                onChange={(e) => setDistrictFilter(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
              >
                <option value="ALL">All Districts</option>
                {availableDistricts.map((dt) => (
                  <option key={dt} value={dt}>
                    {dt}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="mfr-date-from" className="block text-[11px] font-medium text-slate-600 mb-1">
                From Month
              </label>
              <input
                id="mfr-date-from"
                type="month"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg font-mono"
              />
            </div>

            <div>
              <label htmlFor="mfr-date-to" className="block text-[11px] font-medium text-slate-600 mb-1">
                To Month
              </label>
              <input
                id="mfr-date-to"
                type="month"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg font-mono"
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setBrandFilter('ALL');
                  setCategoryFilter('ALL');
                  setStateFilter('ALL');
                  setDistrictFilter('ALL');
                  setDateFrom('');
                  setDateTo('');
                }}
                className="w-full py-1.5 px-3 text-xs font-semibold text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 whitespace-nowrap"
              >
                Reset Scope
              </button>
            </div>
          </div>
        </div>

        {/* Workspace Body */}
        <main className="flex-1 p-4 sm:p-6 space-y-6 max-w-[1440px] w-full mx-auto">
          {error && (
            <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-start justify-between gap-3">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={() => setError(null)}
                className="text-red-700 font-semibold hover:underline"
              >
                Dismiss
              </button>
            </div>
          )}

          {notice && (
            <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 flex items-center justify-between gap-3">
              <span>{notice}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-emerald-800 font-semibold hover:underline"
              >
                Dismiss
              </button>
            </div>
          )}

          {aiWarning && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start justify-between gap-3">
              <span>{aiWarning}</span>
              <button
                type="button"
                onClick={() => setAiWarning(null)}
                className="text-amber-900 font-semibold hover:underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* TAB 1: AI MARKET ANALYST */}
          {activeTab === 'analyst' && (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
              <div className="xl:col-span-8 bg-white border border-slate-200 rounded-xl flex flex-col min-h-[620px]">
                <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h1 className="text-sm font-bold text-slate-950">
                      AI Market &amp; Distribution Analyst
                    </h1>
                    <p className="text-xs text-slate-500">
                      Answers strictly from verified RetailPulse warehouse aggregates for{' '}
                      <span className="font-semibold text-slate-700">
                        {mfr?.authorized_brands.join(', ') || 'your authorized brands'}
                      </span>
                    </p>
                  </div>
                  <span className="text-xs text-slate-500 font-mono tabular-nums">
                    {ov?.total_observed_invoices ?? 0} verified bills in scope
                  </span>
                </div>

                {/* Chat Conversation Stream */}
                <div className="flex-1 p-4 sm:p-5 space-y-5 overflow-y-auto max-h-[620px]">
                  {chatMessages.length === 0 ? (
                    <div className="py-8 space-y-5">
                      <div className="max-w-xl space-y-1.5">
                        <h2 className="text-base font-bold text-slate-900">
                          Ask natural-language market, district, SKU, or distribution questions
                        </h2>
                        <p className="text-xs text-slate-600 leading-relaxed">
                          Every response executes deterministic warehouse rollups first, enforces your brand isolation and k-anonymity threshold (&ge; {mfr?.privacy_min_retailers ?? 10} distinct outlets), and returns structured charts, tables, and Metric ID citations.
                        </p>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                        {SUGGESTED_ANALYST_PROMPTS.map((q) => (
                          <button
                            key={q}
                            type="button"
                            onClick={() => void handleSendPrompt(q)}
                            disabled={sendingPrompt}
                            className="p-3 text-left text-xs font-medium text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors"
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    chatMessages.map((msg) => (
                      <div
                        key={msg.chat_id}
                        className={`space-y-3 ${
                          msg.role === 'user' ? 'flex justify-end' : ''
                        }`}
                      >
                        {msg.role === 'user' ? (
                          <div className="max-w-2xl bg-navy-900 text-white rounded-xl px-4 py-3 text-xs leading-relaxed">
                            {msg.response_text || msg.prompt}
                          </div>
                        ) : (
                          <div
                            className={`rounded-xl border p-4 space-y-4 ${
                              msg.blocked_privacy_violation
                                ? 'bg-red-50/70 border-red-200'
                                : 'bg-slate-50/70 border-slate-200'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 border-b border-slate-200/70 pb-2">
                              <span>
                                {msg.blocked_privacy_violation
                                  ? 'Blocked by Privacy / Brand Isolation Policy'
                                  : 'RetailPulse Verified Warehouse Analyst'}
                                {msg.confidence_level ? ` · Confidence: ${msg.confidence_level}` : ''}
                              </span>
                              {msg.linked_report_id && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const found =
                                      reports.find((r) => r.report_id === msg.linked_report_id) ||
                                      (await fetchSingleManufacturerReport(msg.linked_report_id!).catch(
                                        () => null
                                      ));
                                    if (found) {
                                      setSelectedReport(found);
                                      setActiveTab('reports');
                                    }
                                  }}
                                  className="font-semibold text-navy-800 hover:underline"
                                >
                                  Open Full 11-Section Report ({msg.linked_report_id})
                                </button>
                              )}
                            </div>

                            <div className="text-xs text-slate-800 leading-relaxed whitespace-pre-line">
                              {msg.response_text}
                            </div>

                            {msg.chart_spec && msg.chart_spec.chart_type !== 'NONE' && (
                              <InlineAnalystChart chartSpec={msg.chart_spec} />
                            )}

                            {msg.table_spec && msg.table_spec.rows.length > 0 && (
                              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                                <div className="px-3 py-2 border-b border-slate-200 bg-slate-50">
                                  <h4 className="text-xs font-bold text-slate-900">
                                    {msg.table_spec.title}
                                  </h4>
                                </div>
                                <div className="overflow-x-auto">
                                  <table className="w-full text-left text-xs">
                                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                                      <tr>
                                        {msg.table_spec.columns.map((col, idx) => (
                                          <th key={idx} className="py-2 px-3 font-semibold whitespace-nowrap">
                                            {col}
                                          </th>
                                        ))}
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                      {msg.table_spec.rows.map((r, rIdx) => (
                                        <tr key={rIdx}>
                                          {r.map((c, cIdx) => (
                                            <td key={cIdx} className="py-2 px-3 tabular-nums text-slate-700">
                                              {c}
                                            </td>
                                          ))}
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            )}

                            {msg.recommendations && msg.recommendations.length > 0 && (
                              <div className="space-y-2">
                                <p className="text-xs font-bold text-slate-900">
                                  Traceable Recommendations:
                                </p>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                  {msg.recommendations.slice(0, 2).map((rec) => (
                                    <div
                                      key={rec.recommendation_id}
                                      className="p-3 bg-white border border-slate-200 rounded-lg space-y-1"
                                    >
                                      <p className="text-xs font-bold text-slate-900">{rec.title}</p>
                                      <p className="text-[11px] text-slate-600 leading-relaxed">
                                        {rec.recommended_action}
                                      </p>
                                      <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                                        Evidence:{' '}
                                        {rec.supporting_metrics
                                          .map((m) => `${m.metric_id} (${m.observed_value})`)
                                          .join(' · ')}
                                      </p>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {msg.data_coverage_note && (
                              <p className="text-[11px] text-slate-500 pt-1 border-t border-slate-200/60">
                                {msg.data_coverage_note}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>

                {/* Prompt Composer */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSendPrompt();
                  }}
                  className="p-4 border-t border-slate-200 bg-white space-y-2.5"
                >
                  <div className="flex items-center gap-2">
                    <label htmlFor="analyst-prompt-input" className="sr-only">
                      Ask the RetailPulse Manufacturer AI Analyst
                    </label>
                    <input
                      id="analyst-prompt-input"
                      type="text"
                      value={promptInput}
                      onChange={(e) => setPromptInput(e.target.value)}
                      placeholder="Ask about district performance, SKU velocity, monthly growth, or distribution gaps..."
                      disabled={sendingPrompt}
                      className="flex-1 px-3.5 py-2.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy-700"
                    />
                    <button
                      type="submit"
                      disabled={sendingPrompt || !promptInput.trim()}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {sendingPrompt ? 'Analyzing...' : 'Ask Analyst'}
                    </button>
                  </div>
                </form>
              </div>

              {/* Right Column: Live Scope Snapshot & Quick Prompts */}
              <div className="xl:col-span-4 space-y-5">
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <h2 className="text-sm font-bold text-slate-900">
                    Authorized Warehouse Snapshot
                  </h2>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80">
                      <p className="text-[11px] text-slate-500">Observed Secondary Sales</p>
                      <p className="text-sm font-bold text-slate-950 font-mono tabular-nums mt-0.5">
                        {ov?.total_observed_sales !== null && ov?.total_observed_sales !== undefined
                          ? formatINR(ov.total_observed_sales)
                          : 'Suppressed (< k)'}
                      </p>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80">
                      <p className="text-[11px] text-slate-500">Verified GST Invoices</p>
                      <p className="text-sm font-bold text-slate-950 font-mono tabular-nums mt-0.5">
                        {(ov?.total_observed_invoices ?? 0).toLocaleString('en-IN')}
                      </p>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80">
                      <p className="text-[11px] text-slate-500">Active Retail Outlets</p>
                      <p className="text-sm font-bold text-slate-950 font-mono tabular-nums mt-0.5">
                        {ov?.distinct_retailers_covered !== null &&
                        ov?.distinct_retailers_covered !== undefined
                          ? ov.distinct_retailers_covered.toLocaleString('en-IN')
                          : `< ${mfr?.privacy_min_retailers ?? 10}`}
                      </p>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80">
                      <p className="text-[11px] text-slate-500">Pincode Geo-Coverage</p>
                      <p className="text-sm font-bold text-slate-950 font-mono tabular-nums mt-0.5">
                        {dq ? `${dq.pincode_mapped_coverage_pct.toFixed(1)}%` : '0.0%'}
                      </p>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 space-y-1.5">
                    <p className="text-xs font-semibold text-slate-800">Quick Intelligence Queries</p>
                    {SUGGESTED_ANALYST_PROMPTS.slice(0, 4).map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => void handleSendPrompt(q)}
                        disabled={sendingPrompt}
                        className="w-full text-left text-xs text-navy-800 hover:underline py-1 block"
                      >
                        &rarr; {q}
                      </button>
                    ))}
                  </div>
                </div>

                {reports.length > 0 && (
                  <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-bold text-slate-900">Recent Consulting Reports</h2>
                      <button
                        type="button"
                        onClick={() => setActiveTab('reports')}
                        className="text-xs font-semibold text-navy-700 hover:underline"
                      >
                        View All
                      </button>
                    </div>
                    <div className="space-y-2">
                      {reports.slice(0, 3).map((rep) => (
                        <div
                          key={rep.report_id}
                          className="p-3 rounded-lg border border-slate-200 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 truncate">{rep.title}</p>
                            <p className="text-[11px] text-slate-500 font-mono">{rep.date_period_label}</p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedReport(rep);
                                setActiveTab('reports');
                              }}
                              className="px-2.5 py-1 text-xs font-semibold text-navy-800 bg-slate-100 rounded hover:bg-slate-200"
                            >
                              Open
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleExportReport(rep.report_id, 'pdf')}
                              aria-label={`Download PDF for ${rep.title}`}
                              className="p-1.5 text-slate-600 hover:text-navy-900 border border-slate-200 rounded"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: EXECUTIVE OVERVIEW */}
          {activeTab === 'overview' && (
            <div className="space-y-6">
              {/* 5-Column KPI Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Observed Secondary Sales</p>
                  <p className="text-xl font-bold text-slate-950 font-mono tabular-nums mt-1">
                    {ov?.total_observed_sales !== null && ov?.total_observed_sales !== undefined
                      ? formatINR(ov.total_observed_sales)
                      : 'Suppressed (< k)'}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">Observed RetailPulse Sample</p>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Observed Billed Units</p>
                  <p className="text-xl font-bold text-slate-950 font-mono tabular-nums mt-1">
                    {ov?.total_observed_units !== null && ov?.total_observed_units !== undefined
                      ? ov.total_observed_units.toLocaleString('en-IN')
                      : 'Suppressed'}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">Verified line-item quantity</p>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Verified GST Invoices</p>
                  <p className="text-xl font-bold text-slate-950 font-mono tabular-nums mt-1">
                    {(ov?.total_observed_invoices ?? 0).toLocaleString('en-IN')}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">Excludes drafts &amp; duplicates</p>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Active Retail Outlets</p>
                  <p className="text-xl font-bold text-slate-950 font-mono tabular-nums mt-1">
                    {ov?.distinct_retailers_covered !== null &&
                    ov?.distinct_retailers_covered !== undefined
                      ? ov.distinct_retailers_covered.toLocaleString('en-IN')
                      : `< ${mfr?.privacy_min_retailers ?? 10}`}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Across {ov?.distinct_distributors_covered ?? 0} distributors
                  </p>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Suppressed Territory Cells</p>
                  <p className="text-xl font-bold text-slate-950 font-mono tabular-nums mt-1">
                    {ov?.privacy_suppressed_cells ?? 0}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Protected (&lt; {mfr?.privacy_min_retailers ?? 10} outlets)
                  </p>
                </div>
              </div>

              {/* Executive Narrative & Monthly Trajectory */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex items-baseline justify-between">
                    <h2 className="text-sm font-bold text-slate-900">
                      Monthly Secondary Billing Trajectory
                    </h2>
                    <span className="text-xs text-slate-500 font-mono">
                      {overviewData?.date_period_label}
                    </span>
                  </div>

                  {!ov || ov.monthly_rows.length === 0 ? (
                    <div className="py-12 text-center space-y-1">
                      <p className="text-xs font-semibold text-slate-700">
                        No verified monthly warehouse records in current scope
                      </p>
                      <p className="text-xs text-slate-500">
                        Once distributor GST invoices for your authorized brands are verified, monthly trajectories appear here.
                      </p>
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="py-2.5 px-3 font-semibold">Month</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Observed Sales</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Units</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Invoices</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Active Outlets</th>
                            <th className="py-2.5 px-3 font-semibold text-right">MoM Growth</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {ov.monthly_rows.map((m) => (
                            <tr key={m.month} className="hover:bg-slate-50/70">
                              <td className="py-2.5 px-3 font-mono font-semibold text-slate-900">
                                {m.month}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900">
                                {m.privacy_met && m.sales_inr !== null
                                  ? formatINR(m.sales_inr)
                                  : 'Suppressed (< k)'}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                                {m.privacy_met && m.units !== null
                                  ? m.units.toLocaleString('en-IN')
                                  : 'Suppressed'}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                                {m.invoices}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                                {m.outlets_display}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                                {m.privacy_met && m.mom_growth_pct !== null
                                  ? `${m.mom_growth_pct > 0 ? '+' : ''}${m.mom_growth_pct.toFixed(1)}%`
                                  : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Data Quality & Methodology Transparency */}
                <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <h2 className="text-sm font-bold text-slate-900">
                    Data Governance &amp; Sample Quality
                  </h2>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    {ov?.executive_summary ||
                      'All figures represent Observed RetailPulse Sample Share from verified distributor GST invoices and never claim unverified national census market share.'}
                  </p>
                  <div className="divide-y divide-slate-100 border-t border-slate-100 text-xs">
                    <div className="py-2 flex items-center justify-between">
                      <span className="text-slate-600">Warehouse Freshness</span>
                      <span className="font-mono font-semibold text-slate-900">
                        {dq?.data_freshness_status || 'NO_AUTHORIZED_DATA'}
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between">
                      <span className="text-slate-600">Classified Brand Line Items</span>
                      <span className="font-mono tabular-nums text-slate-900">
                        {dq?.total_classified_line_items ?? 0}
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between">
                      <span className="text-slate-600">GSTIN-Verified Outlet Ratio</span>
                      <span className="font-mono tabular-nums text-slate-900">
                        {dq ? `${dq.gstin_verified_outlet_pct.toFixed(1)}%` : '0.0%'}
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between">
                      <span className="text-slate-600">Postal Pincode Mapped Ratio</span>
                      <span className="font-mono tabular-nums text-slate-900">
                        {dq ? `${dq.pincode_mapped_coverage_pct.toFixed(1)}%` : '0.0%'}
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between">
                      <span className="text-slate-600">Uncertain Lines Held for Review</span>
                      <span className="font-mono tabular-nums text-slate-900">
                        {dq?.unclassified_line_items_pending_review ?? 0}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Authorized SKU / Product Table & 30/90-Day Confidence-Bounded Forecasts */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="p-4 border-b border-slate-200">
                    <h2 className="text-sm font-bold text-slate-900">
                      Authorized Brand, Category &amp; SKU Performance
                    </h2>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="py-2.5 px-4 font-semibold">Brand</th>
                          <th className="py-2.5 px-4 font-semibold">Category</th>
                          <th className="py-2.5 px-4 font-semibold">Product / SKU</th>
                          <th className="py-2.5 px-4 font-semibold text-right">Observed Sales</th>
                          <th className="py-2.5 px-4 font-semibold text-right">Portfolio Share</th>
                          <th className="py-2.5 px-4 font-semibold text-right">Outlets</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {!ov || ov.product_rows.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="py-8 px-4 text-center text-slate-500">
                              No verified SKU records match the active filter scope.
                            </td>
                          </tr>
                        ) : (
                          ov.product_rows.slice(0, 15).map((pr, idx) => (
                            <tr key={idx} className="hover:bg-slate-50/70">
                              <td className="py-2.5 px-4 font-semibold text-slate-900">{pr.brand}</td>
                              <td className="py-2.5 px-4 text-slate-600">{pr.category}</td>
                              <td className="py-2.5 px-4 text-slate-800">{pr.product_name}</td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900">
                                {pr.privacy_met && pr.sales_inr !== null
                                  ? formatINR(pr.sales_inr)
                                  : 'Suppressed'}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                                {pr.privacy_met && pr.share_within_brand_pct !== null
                                  ? `${pr.share_within_brand_pct.toFixed(1)}%`
                                  : '—'}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                                {pr.outlets_display}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="p-4 border-b border-slate-200">
                    <h2 className="text-sm font-bold text-slate-900">
                      30-Day &amp; 90-Day Confidence-Bounded Estimates
                    </h2>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="py-2.5 px-3 font-semibold">Brand · State</th>
                          <th className="py-2.5 px-3 font-semibold">Horizon</th>
                          <th className="py-2.5 px-3 font-semibold text-right">Mid Estimate</th>
                          <th className="py-2.5 px-3 font-semibold text-right">Confidence Band</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {!overviewData || overviewData.forecasts.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="py-8 px-4 text-center text-slate-500">
                              Forecasts require at least 2 months of privacy-qualified historical billing.
                            </td>
                          </tr>
                        ) : (
                          overviewData.forecasts.slice(0, 10).map((fc) => (
                            <tr key={fc.forecast_id} className="hover:bg-slate-50/70">
                              <td className="py-2.5 px-3">
                                <p className="font-semibold text-slate-900">{fc.brand}</p>
                                <p className="text-[11px] text-slate-500">
                                  {fc.category} · {fc.state}
                                </p>
                              </td>
                              <td className="py-2.5 px-3 font-mono tabular-nums text-slate-700">
                                {fc.horizon_days}d
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                                {fc.projected_sales_mid !== null
                                  ? formatINR(fc.projected_sales_mid)
                                  : 'Insufficient History'}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                                {fc.projected_sales_low !== null && fc.projected_sales_high !== null
                                  ? `${formatINR(fc.projected_sales_low)} – ${formatINR(
                                      fc.projected_sales_high
                                    )}`
                                  : fc.stockout_risk_level}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: GEOGRAPHIC HEATMAP */}
          {activeTab === 'geographic' && (
            <div className="space-y-6">
              <IndiaGeoHeatmap
                stateRows={ov?.state_rows || []}
                districtRows={ov?.district_rows || []}
                selectedState={stateFilter}
                selectedDistrict={districtFilter}
                minRetailersThreshold={mfr?.privacy_min_retailers ?? 10}
                onSelectState={(st) => setStateFilter(st)}
                onSelectDistrict={(dt) => setDistrictFilter(dt)}
              />

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-4 border-b border-slate-200 flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      Ranked District Secondary Sales &amp; Outlet Density Matrix
                    </h2>
                    <p className="text-xs text-slate-500">
                      Territories below {mfr?.privacy_min_retailers ?? 10} distinct outlets are automatically masked to protect individual retailer privacy.
                    </p>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-4 font-semibold">Rank</th>
                        <th className="py-2.5 px-4 font-semibold">State</th>
                        <th className="py-2.5 px-4 font-semibold">District</th>
                        <th className="py-2.5 px-4 font-semibold text-right">Observed Sales</th>
                        <th className="py-2.5 px-4 font-semibold text-right">Units</th>
                        <th className="py-2.5 px-4 font-semibold text-right">Invoices</th>
                        <th className="py-2.5 px-4 font-semibold text-right">Active Outlets</th>
                        <th className="py-2.5 px-4 font-semibold text-right">Sample Coverage</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {!ov || ov.district_rows.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="py-10 px-4 text-center text-slate-500">
                            No district geographic records available for the selected scope.
                          </td>
                        </tr>
                      ) : (
                        ov.district_rows.map((d) => (
                          <tr key={`${d.state}-${d.district}`} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600">
                              #{d.rank}
                            </td>
                            <td className="py-2.5 px-4 text-slate-800">{d.state}</td>
                            <td className="py-2.5 px-4 font-semibold text-slate-900">{d.district}</td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900">
                              {d.privacy_met && d.sales_inr !== null
                                ? formatINR(d.sales_inr)
                                : `Suppressed (< ${mfr?.privacy_min_retailers ?? 10})`}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                              {d.privacy_met && d.units !== null
                                ? d.units.toLocaleString('en-IN')
                                : 'Suppressed'}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                              {d.invoices}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                              {d.outlets_display}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                              {d.privacy_met && d.coverage_pct !== null
                                ? `${d.coverage_pct.toFixed(1)}%`
                                : '—'}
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

          {/* TAB 4: 1,000-METRIC RETAIL INTELLIGENCE CATALOG */}
          {activeTab === 'metrics' && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                  <div>
                    <h1 className="text-sm font-bold text-slate-950">
                      1,000-Metric Offline Retail Intelligence Catalog
                    </h1>
                    <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                      Total Catalog: {metricsData?.total_catalog_size ?? 1000} · Available:{' '}
                      {metricsData?.available_count ?? 0} · Privacy Suppressed:{' '}
                      {metricsData?.privacy_suppressed_count ?? 0} · Insufficient Sample:{' '}
                      {metricsData?.insufficient_data_count ?? 0} · Restricted:{' '}
                      {metricsData?.permission_restricted_count ?? 0}
                    </p>
                  </div>

                  <div className="relative w-full md:w-72">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      aria-label="Search 1,000 metrics by ID, name, or formula"
                      value={metricSearch}
                      onChange={(e) => {
                        setMetricSearch(e.target.value);
                        setMetricOffset(0);
                      }}
                      placeholder="Search metric ID, name, formula..."
                      className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>

                {/* Interactive Segmented Domain Filter */}
                <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  {METRIC_DOMAINS.map((dom) => {
                    const active = metricDomain === dom.code;
                    return (
                      <button
                        key={dom.code}
                        type="button"
                        onClick={() => {
                          setMetricDomain(dom.code);
                          setMetricOffset(0);
                        }}
                        className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-white text-slate-950 shadow-xs font-semibold'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {dom.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-4 font-semibold">Metric ID</th>
                        <th className="py-2.5 px-4 font-semibold">Metric Name &amp; Formula</th>
                        <th className="py-2.5 px-4 font-semibold">Domain · Level · Window</th>
                        <th className="py-2.5 px-4 font-semibold text-right">Evaluated Value</th>
                        <th className="py-2.5 px-4 font-semibold text-right">Governance Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {loadingMetrics ? (
                        <tr>
                          <td colSpan={5} className="py-10 px-4 text-center text-slate-500">
                            Evaluating 1,000-metric catalog against verified warehouse...
                          </td>
                        </tr>
                      ) : !metricsData || metricsData.items.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-10 px-4 text-center text-slate-500">
                            No metrics matched your search filter.
                          </td>
                        </tr>
                      ) : (
                        metricsData.items.map((m) => (
                          <tr key={m.metric_id} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-4 font-mono font-semibold text-navy-900 whitespace-nowrap">
                              {m.metric_id}
                            </td>
                            <td className="py-2.5 px-4 max-w-md">
                              <p className="font-semibold text-slate-900">{m.name}</p>
                              <p className="text-[11px] text-slate-500 font-mono truncate" title={m.formula}>
                                {m.formula}
                              </p>
                            </td>
                            <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                              {m.domain_label} · {m.aggregation_level} · {m.time_period}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-950 whitespace-nowrap">
                              {m.formatted_value}
                            </td>
                            <td className="py-2.5 px-4 text-right text-slate-600 whitespace-nowrap">
                              {m.availability_status === 'AVAILABLE'
                                ? `Available (${m.confidence_indicator})`
                                : m.availability_status === 'PRIVACY_SUPPRESSED'
                                  ? 'Privacy Suppressed (< k)'
                                  : m.availability_status === 'PERMISSION_RESTRICTED'
                                    ? 'Permission Restricted'
                                    : 'Insufficient Sample'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pagination Bar */}
                {metricsData && metricsData.filtered_count > 0 && (
                  <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
                    <span className="font-mono tabular-nums">
                      Showing {metricOffset + 1}–
                      {Math.min(metricOffset + metricLimit, metricsData.filtered_count)} of{' '}
                      {metricsData.filtered_count} metrics
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={metricOffset === 0}
                        onClick={() => setMetricOffset(Math.max(0, metricOffset - metricLimit))}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={metricOffset + metricLimit >= metricsData.filtered_count}
                        onClick={() => setMetricOffset(metricOffset + metricLimit)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40"
                      >
                        Next
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 5: 11-SECTION CONSULTING REPORT LIBRARY & EXPORTS */}
          {activeTab === 'reports' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="text-sm font-bold text-slate-950">
                      Saved 11-Section Consulting Reports ({reports.length})
                    </h1>
                    <p className="text-xs text-slate-500">
                      Export executive PDF reports, 9-sheet Excel workbooks (.xlsx), or privacy-screened CSV extracts.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleGenerateFullReport()}
                    disabled={generatingReport}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    {generatingReport ? 'Building Report...' : 'New Report from Current Scope'}
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-4 font-semibold">Report ID</th>
                        <th className="py-2.5 px-4 font-semibold">Consulting Title</th>
                        <th className="py-2.5 px-4 font-semibold">Period</th>
                        <th className="py-2.5 px-4 font-semibold text-right">Invoices</th>
                        <th className="py-2.5 px-4 font-semibold text-right">Exports &amp; Reader</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {reports.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-10 px-4 text-center text-slate-500">
                            No saved consulting reports yet. Click &ldquo;Generate 11-Section Report&rdquo; to compile your first report.
                          </td>
                        </tr>
                      ) : (
                        reports.map((rep) => {
                          const isCurrent = selectedReport?.report_id === rep.report_id;
                          return (
                            <tr
                              key={rep.report_id}
                              className={isCurrent ? 'bg-navy-50/50' : 'hover:bg-slate-50/70'}
                            >
                              <td className="py-2.5 px-4 font-mono text-slate-700 whitespace-nowrap">
                                {rep.report_id}
                              </td>
                              <td className="py-2.5 px-4 font-semibold text-slate-900">
                                {rep.title}
                              </td>
                              <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                                {rep.date_period_label}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                                {rep.report_payload.total_observed_invoices}
                              </td>
                              <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-2">
                                <button
                                  type="button"
                                  onClick={() => setSelectedReport(rep)}
                                  className="text-navy-800 font-semibold hover:underline"
                                >
                                  Read A–K
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleExportReport(rep.report_id, 'pdf')}
                                  className="inline-flex items-center gap-1 text-slate-700 hover:text-navy-900 font-medium"
                                >
                                  <FileText className="w-3.5 h-3.5" />
                                  PDF
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleExportReport(rep.report_id, 'excel')}
                                  className="inline-flex items-center gap-1 text-slate-700 hover:text-navy-900 font-medium"
                                >
                                  <FileSpreadsheet className="w-3.5 h-3.5" />
                                  Excel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleExportReport(rep.report_id, 'csv')}
                                  className="inline-flex items-center gap-1 text-slate-700 hover:text-navy-900 font-medium"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                  CSV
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

              {selectedReport && (
                <ConsultingReportReader
                  report={selectedReport}
                  permissions={mfr?.report_permissions || []}
                  exportingFormat={exportingFormat}
                  onExport={(id, fmt) => void handleExportReport(id, fmt)}
                />
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
