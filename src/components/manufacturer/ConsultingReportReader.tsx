import React from 'react';
import { Download, FileSpreadsheet, FileText, X } from 'lucide-react';
import type { ManufacturerReport, ManufacturerReportPermission } from '../../types/domain';
import { formatINR } from '../../utils/invoiceLogic';

interface ConsultingReportReaderProps {
  report: ManufacturerReport;
  permissions: ManufacturerReportPermission[];
  exportingFormat: string | null;
  onExport: (reportId: string, format: 'pdf' | 'excel' | 'csv') => void;
  onClose?: () => void;
}

export function ConsultingReportReader({
  report,
  permissions,
  exportingFormat,
  onExport,
  onClose,
}: ConsultingReportReaderProps) {
  const p = report.report_payload;
  const canExportPdf = permissions.length === 0 || permissions.includes('EXPORT_PDF');
  const canExportExcel = permissions.length === 0 || permissions.includes('EXPORT_EXCEL');

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      {/* Executive Header */}
      <div className="p-6 border-b border-slate-200 bg-slate-50/70 flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
        <div className="space-y-1.5 max-w-3xl">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="font-mono text-navy-800 font-semibold">{report.report_id}</span>
            <span aria-hidden="true">·</span>
            <span>{report.manufacturer_name}</span>
            <span aria-hidden="true">·</span>
            <span>{report.date_period_label}</span>
            <span aria-hidden="true">·</span>
            <span>k-Anonymity &ge; {p.privacy_threshold_retailers} outlets</span>
          </div>
          <h2 className="text-lg font-bold text-slate-950">{report.title}</h2>
          <p className="text-xs text-slate-600">
            Authorized Scope: {report.authorized_brands_scope.join(', ') || 'Authorized Portfolio'} · Query:{' '}
            <span className="italic">&ldquo;{report.query_prompt}&rdquo;</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={!canExportPdf || exportingFormat !== null}
            onClick={() => onExport(report.report_id, 'pdf')}
            title={!canExportPdf ? 'EXPORT_PDF permission required' : 'Download 11-Section Executive PDF'}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50 whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5" />
            {exportingFormat === `${report.report_id}:pdf` ? 'Building PDF...' : 'Download PDF'}
          </button>

          <button
            type="button"
            disabled={!canExportExcel || exportingFormat !== null}
            onClick={() => onExport(report.report_id, 'excel')}
            title={!canExportExcel ? 'EXPORT_EXCEL permission required' : 'Download 9-Sheet Excel Workbook'}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-navy-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            {exportingFormat === `${report.report_id}:excel` ? 'Building XLSX...' : 'Download 9-Sheet Excel'}
          </button>

          <button
            type="button"
            disabled={!canExportExcel || exportingFormat !== null}
            onClick={() => onExport(report.report_id, 'csv')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            {exportingFormat === `${report.report_id}:csv` ? 'Exporting...' : 'CSV'}
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close consulting report reader"
              className="p-2 text-slate-500 hover:text-slate-900 rounded-lg border border-slate-200 bg-white"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Top KPI Summary Strip */}
      <div className="grid grid-cols-2 md:grid-cols-5 divide-y md:divide-y-0 md:divide-x divide-slate-200 border-b border-slate-200 bg-white">
        <div className="p-4">
          <p className="text-xs text-slate-500">Observed Secondary Sales</p>
          <p className="text-base font-bold text-slate-950 font-mono tabular-nums mt-1">
            {p.total_observed_sales !== null ? formatINR(p.total_observed_sales) : 'Suppressed (< k)'}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500">Observed Billed Units</p>
          <p className="text-base font-bold text-slate-950 font-mono tabular-nums mt-1">
            {p.total_observed_units !== null ? p.total_observed_units.toLocaleString('en-IN') : 'Suppressed'}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500">Verified GST Invoices</p>
          <p className="text-base font-bold text-slate-950 font-mono tabular-nums mt-1">
            {p.total_observed_invoices.toLocaleString('en-IN')}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500">Active Retail Outlets</p>
          <p className="text-base font-bold text-slate-950 font-mono tabular-nums mt-1">
            {p.distinct_retailers_covered !== null
              ? p.distinct_retailers_covered.toLocaleString('en-IN')
              : `< ${p.privacy_threshold_retailers} (Suppressed)`}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500">Suppressed Territory Cells</p>
          <p className="text-base font-bold text-slate-950 font-mono tabular-nums mt-1">
            {p.privacy_suppressed_cells}
          </p>
        </div>
      </div>

      {/* All 11 Structured Consulting Sections (A through K) */}
      <div className="p-6 space-y-8">
        {p.sections.map((sec) => (
          <section key={sec.section_code} className="space-y-3 pb-6 border-b border-slate-100 last:border-b-0 last:pb-0">
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-slate-950">
                Section {sec.section_code}. {sec.title}
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">{sec.summary}</p>
            </div>

            {sec.key_metrics && sec.key_metrics.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                {sec.key_metrics.map((km, idx) => (
                  <div key={`${sec.section_code}-km-${idx}`} className="p-3 rounded-lg bg-slate-50 border border-slate-200/80">
                    <p className="text-[11px] text-slate-500">{km.label}</p>
                    <p className="text-sm font-bold text-slate-900 font-mono tabular-nums mt-0.5">
                      {km.value}
                    </p>
                    {km.note && <p className="text-[11px] text-slate-500 mt-0.5">{km.note}</p>}
                  </div>
                ))}
              </div>
            )}

            {sec.table_columns && sec.table_rows && sec.table_rows.length > 0 && (
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      {sec.table_columns.map((col, cIdx) => (
                        <th key={cIdx} className="py-2.5 px-3 font-semibold whitespace-nowrap">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sec.table_rows.map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-slate-50/70">
                        {row.map((cell, cellIdx) => (
                          <td
                            key={cellIdx}
                            className={`py-2 px-3 tabular-nums ${
                              cellIdx === 0 ? 'font-medium text-slate-900' : 'text-slate-700'
                            }`}
                          >
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {sec.caveat && (
              <p className="text-[11px] text-slate-500 italic">Note: {sec.caveat}</p>
            )}
          </section>
        ))}

        {/* Traceable Recommendations Appendix */}
        {p.recommendations && p.recommendations.length > 0 && (
          <section className="space-y-3 pt-2">
            <h3 className="text-sm font-bold text-slate-950">
              Traceable Decision Matrix &amp; Metric Citations
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {p.recommendations.map((rec) => (
                <div
                  key={rec.recommendation_id}
                  className="p-4 rounded-xl border border-slate-200 bg-white space-y-2"
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                    <span className="font-semibold text-navy-800">{rec.priority} Priority</span>
                    <span>
                      {rec.target_geography} · Confidence: {rec.confidence_level}
                    </span>
                  </div>
                  <h4 className="text-sm font-bold text-slate-900">{rec.title}</h4>
                  <p className="text-xs text-slate-600 leading-relaxed">{rec.recommended_action}</p>
                  <div className="pt-2 border-t border-slate-100 space-y-1">
                    <p className="text-[11px] font-semibold text-slate-700">Supporting Warehouse Evidence:</p>
                    {rec.supporting_metrics.map((sm) => (
                      <p key={sm.metric_id} className="text-[11px] text-slate-600 font-mono tabular-nums">
                        [{sm.metric_id}] {sm.metric_name}: {sm.observed_value}
                      </p>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
