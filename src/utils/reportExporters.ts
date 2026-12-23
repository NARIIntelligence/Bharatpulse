import * as XLSX from 'xlsx';
import type { ManufacturerReport } from '../types/domain.ts';
import { assertZeroPiiLeakage } from './manufacturerIntelligence.ts';

function fmtInrExport(val: number | null | undefined, privacyMet = true): string {
  if (!privacyMet) return 'Suppressed (< k-Anonymity)';
  if (val === null || val === undefined) return 'Insufficient Data';
  return `INR ${val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtUnitsExport(val: number | null | undefined, privacyMet = true): string {
  if (!privacyMet) return 'Suppressed (< k-Anonymity)';
  if (val === null || val === undefined) return 'Insufficient Data';
  return `${val.toLocaleString('en-IN', { maximumFractionDigits: 1 })} units`;
}

function fmtPctExport(val: number | null | undefined, privacyMet = true): string {
  if (!privacyMet) return 'Suppressed';
  if (val === null || val === undefined) return 'Insufficient Prior Period';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(1)}%`;
}

/**
 * Generates the 9-sheet Enterprise Excel (.xlsx) Workbook for a Manufacturer Intelligence Report.
 * Sheets:
 * 1. Executive Summary
 * 2. State Summary
 * 3. District Analysis
 * 4. Product Analysis
 * 5. Monthly Trends
 * 6. Outlet Coverage
 * 7. Growth Analysis
 * 8. Recommendations
 * 9. Methodology
 */
export function buildManufacturerExcelBuffer(report: ManufacturerReport): Buffer {
  assertZeroPiiLeakage(report.report_payload);
  const p = report.report_payload;
  const wb = XLSX.utils.book_new();

  // 1. Executive Summary
  const execAoa: Array<Array<string | number>> = [
    ['RETAILPULSE AI — MANUFACTURER MARKET INTELLIGENCE REPORT'],
    ['Report ID', report.report_id],
    ['Manufacturer', report.manufacturer_name],
    ['Manufacturer ID', report.manufacturer_id],
    ['Report Title', report.title],
    ['Analyst Query', report.query_prompt],
    ['Authorized Brand Scope', report.authorized_brands_scope.join(', ')],
    ['Observation Window', report.date_period_label],
    ['Privacy Threshold (k-Anonymity)', `>= ${p.privacy_threshold_retailers} distinct retail outlets`],
    ['Privacy-Suppressed Territory Cells', p.privacy_suppressed_cells],
    [],
    ['EXECUTIVE KPI SNAPSHOT', 'VALUE'],
    [
      'Total Observed Secondary Billing Value',
      p.total_observed_sales !== null
        ? fmtInrExport(p.total_observed_sales, true)
        : 'Privacy Suppressed / Insufficient Sample',
    ],
    [
      'Total Observed Units Billed',
      p.total_observed_units !== null
        ? fmtUnitsExport(p.total_observed_units, true)
        : 'Privacy Suppressed / Insufficient Sample',
    ],
    ['Total Verified Production Invoices in Scope', p.total_observed_invoices],
    [
      'Anonymized Active Retail Outlets Covered',
      p.distinct_retailers_covered !== null
        ? `${p.distinct_retailers_covered} outlets`
        : `< ${p.privacy_threshold_retailers} outlets (Suppressed)`,
    ],
    ['Active Anonymized Distributors Covered', p.distinct_distributors_covered],
    [],
    ['EXECUTIVE NARRATIVE'],
    [p.executive_summary],
    [],
    ['11-SECTION CONSULTING BRIEF SUMMARY'],
    ['Section', 'Title', 'Summary', 'Caveat / Boundary'],
    ...p.sections.map((sec) => [sec.section_code, sec.title, sec.summary, sec.caveat || 'Verified Warehouse Aggregate']),
  ];
  const wsExec = XLSX.utils.aoa_to_sheet(execAoa);
  wsExec['!cols'] = [{ wch: 36 }, { wch: 42 }, { wch: 68 }, { wch: 44 }];
  XLSX.utils.book_append_sheet(wb, wsExec, 'Executive Summary');

  // 2. State Summary
  const stateAoa: Array<Array<string | number>> = [
    ['State / UT', 'Observed Secondary Sales (INR)', 'Observed Units', 'Verified Invoices', 'Active Outlets (Privacy-Screened)', 'Avg Growth %', 'Privacy Status'],
    ...(p.state_rows.length > 0
      ? p.state_rows.map((r) => [
          r.state,
          r.privacy_met && r.sales_inr !== null ? r.sales_inr : 'Suppressed',
          r.privacy_met && r.units !== null ? r.units : 'Suppressed',
          r.invoices,
          r.outlets_display,
          fmtPctExport(r.growth_pct, r.privacy_met),
          r.privacy_met ? 'QUALIFIED' : 'PRIVACY_SUPPRESSED',
        ])
      : [['No verified state billing records in selected scope', '', '', 0, '0 outlets', 'NA', 'INSUFFICIENT_DATA']]),
  ];
  const wsState = XLSX.utils.aoa_to_sheet(stateAoa);
  wsState['!cols'] = [{ wch: 24 }, { wch: 28 }, { wch: 18 }, { wch: 18 }, { wch: 30 }, { wch: 18 }, { wch: 22 }];
  XLSX.utils.book_append_sheet(wb, wsState, 'State Summary');

  // 3. District Analysis
  const distAoa: Array<Array<string | number>> = [
    ['Rank', 'State', 'District', 'Observed Secondary Sales (INR)', 'Observed Units', 'Verified Invoices', 'Active Outlets', 'Platform District Outlet Share %', 'MoM Growth %', 'Privacy Status'],
    ...(p.district_rows.length > 0
      ? p.district_rows.map((r) => [
          r.rank,
          r.state,
          r.district,
          r.privacy_met && r.sales_inr !== null ? r.sales_inr : 'Suppressed',
          r.privacy_met && r.units !== null ? r.units : 'Suppressed',
          r.invoices,
          r.outlets_display,
          r.privacy_met && r.coverage_pct !== null ? `${r.coverage_pct.toFixed(1)}%` : 'Suppressed / NA',
          fmtPctExport(r.growth_pct, r.privacy_met),
          r.privacy_met ? 'QUALIFIED' : 'PRIVACY_SUPPRESSED',
        ])
      : [[1, 'NA', 'No district billing records in scope', 'NA', 'NA', 0, '0 outlets', 'NA', 'NA', 'INSUFFICIENT_DATA']]),
  ];
  const wsDist = XLSX.utils.aoa_to_sheet(distAoa);
  wsDist['!cols'] = [
    { wch: 8 },
    { wch: 20 },
    { wch: 26 },
    { wch: 28 },
    { wch: 16 },
    { wch: 18 },
    { wch: 28 },
    { wch: 28 },
    { wch: 16 },
    { wch: 22 },
  ];
  XLSX.utils.book_append_sheet(wb, wsDist, 'District Analysis');

  // 4. Product Analysis
  const prodAoa: Array<Array<string | number>> = [
    ['Brand', 'Category', 'Subcategory', 'Canonical Product / SKU', 'Observed Secondary Sales (INR)', 'Observed Units', 'Share Within Authorized Portfolio %', 'Active Outlets', 'Privacy Status'],
    ...(p.product_rows.length > 0
      ? p.product_rows.map((r) => [
          r.brand,
          r.category,
          r.subcategory,
          r.product_name,
          r.privacy_met && r.sales_inr !== null ? r.sales_inr : 'Suppressed',
          r.privacy_met && r.units !== null ? r.units : 'Suppressed',
          r.privacy_met && r.share_within_brand_pct !== null ? `${r.share_within_brand_pct.toFixed(1)}%` : 'Suppressed',
          r.outlets_display,
          r.privacy_met ? 'QUALIFIED' : 'PRIVACY_SUPPRESSED',
        ])
      : [['NA', 'NA', 'NA', 'No authorized SKU records in scope', 'NA', 'NA', 'NA', '0 outlets', 'INSUFFICIENT_DATA']]),
  ];
  const wsProd = XLSX.utils.aoa_to_sheet(prodAoa);
  wsProd['!cols'] = [
    { wch: 18 },
    { wch: 18 },
    { wch: 20 },
    { wch: 36 },
    { wch: 28 },
    { wch: 16 },
    { wch: 30 },
    { wch: 28 },
    { wch: 22 },
  ];
  XLSX.utils.book_append_sheet(wb, wsProd, 'Product Analysis');

  // 5. Monthly Trends
  const monthAoa: Array<Array<string | number>> = [
    ['Billing Month', 'Observed Secondary Sales (INR)', 'Observed Units', 'Verified Invoices', 'Active Outlets', 'MoM Growth %', 'Privacy Status'],
    ...(p.monthly_rows.length > 0
      ? p.monthly_rows.map((r) => [
          r.month,
          r.privacy_met && r.sales_inr !== null ? r.sales_inr : 'Suppressed',
          r.privacy_met && r.units !== null ? r.units : 'Suppressed',
          r.invoices,
          r.outlets_display,
          fmtPctExport(r.mom_growth_pct, r.privacy_met),
          r.privacy_met ? 'QUALIFIED' : 'PRIVACY_SUPPRESSED',
        ])
      : [['NA', 'NA', 'NA', 0, '0 outlets', 'NA', 'INSUFFICIENT_DATA']]),
  ];
  const wsMonth = XLSX.utils.aoa_to_sheet(monthAoa);
  wsMonth['!cols'] = [{ wch: 18 }, { wch: 28 }, { wch: 18 }, { wch: 18 }, { wch: 28 }, { wch: 18 }, { wch: 22 }];
  XLSX.utils.book_append_sheet(wb, wsMonth, 'Monthly Trends');

  // 6. Outlet Coverage
  const covAoa: Array<Array<string | number>> = [
    ['State', 'Active Purchasing Outlets', 'Repeat Purchasing Outlets', 'Outlet Reorder Rate %', 'Avg Order Value (INR)', 'Unbilled White-Space Districts', 'Privacy Status'],
    ...(p.outlet_coverage_rows.length > 0
      ? p.outlet_coverage_rows.map((r) => [
          r.state,
          r.active_outlets_display,
          r.repeat_outlets_display,
          r.privacy_met && r.reorder_rate_pct !== null ? `${r.reorder_rate_pct.toFixed(1)}%` : 'Suppressed / NA',
          r.privacy_met && r.avg_order_value_inr !== null ? r.avg_order_value_inr : 'Suppressed',
          r.white_space_districts,
          r.privacy_met ? 'QUALIFIED' : 'PRIVACY_SUPPRESSED',
        ])
      : [['NA', '0 outlets', '0 outlets', 'NA', 'NA', 0, 'INSUFFICIENT_DATA']]),
  ];
  const wsCov = XLSX.utils.aoa_to_sheet(covAoa);
  wsCov['!cols'] = [{ wch: 22 }, { wch: 28 }, { wch: 28 }, { wch: 22 }, { wch: 24 }, { wch: 28 }, { wch: 22 }];
  XLSX.utils.book_append_sheet(wb, wsCov, 'Outlet Coverage');

  // 7. Growth Analysis
  const growthAoa: Array<Array<string | number>> = [
    ['Segment', 'Segment Type', 'Observed Sales (INR)', 'Growth Rate %', 'Momentum Classification'],
    ...(p.growth_rows.length > 0
      ? p.growth_rows.map((r) => [
          r.segment,
          r.segment_type,
          r.current_sales_inr !== null ? r.current_sales_inr : 'Suppressed',
          r.growth_pct !== null ? `${r.growth_pct > 0 ? '+' : ''}${r.growth_pct.toFixed(1)}%` : 'Insufficient History',
          r.classification,
        ])
      : [['No growth segments available', 'MONTH', 'NA', 'NA', 'INSUFFICIENT_DATA']]),
  ];
  const wsGrowth = XLSX.utils.aoa_to_sheet(growthAoa);
  wsGrowth['!cols'] = [{ wch: 34 }, { wch: 18 }, { wch: 24 }, { wch: 22 }, { wch: 24 }];
  XLSX.utils.book_append_sheet(wb, wsGrowth, 'Growth Analysis');

  // 8. Recommendations
  const recAoa: Array<Array<string | number>> = [
    ['Recommendation ID', 'Priority', 'Action Category', 'Title', 'Recommended Action', 'Target Geography', 'Product Scope', 'Supporting Metric Citations', 'Confidence', 'Limitations'],
    ...p.recommendations.map((rec) => [
      rec.recommendation_id,
      rec.priority,
      rec.category,
      rec.title,
      rec.recommended_action,
      rec.target_geography,
      rec.target_product_scope,
      rec.supporting_metrics.map((m) => `${m.metric_id} (${m.observed_value})`).join('; '),
      rec.confidence_level,
      rec.limitations.join(' | '),
    ]),
  ];
  const wsRec = XLSX.utils.aoa_to_sheet(recAoa);
  wsRec['!cols'] = [
    { wch: 22 },
    { wch: 12 },
    { wch: 26 },
    { wch: 38 },
    { wch: 56 },
    { wch: 24 },
    { wch: 24 },
    { wch: 44 },
    { wch: 14 },
    { wch: 48 },
  ];
  XLSX.utils.book_append_sheet(wb, wsRec, 'Recommendations');

  // 9. Methodology
  const methAoa: Array<Array<string | number>> = [
    ['RETAILPULSE AI — METHODOLOGY, DATA GOVERNANCE & PRIVACY BOUNDARIES'],
    [],
    ['1. Data Source & Boundary', p.methodology_note],
    ['2. Privacy & k-Anonymity Enforcement', `Every geographic, product, and cohort aggregate requires at least ${p.privacy_threshold_retailers} distinct verified retail outlets. Cells below threshold are suppressed.`],
    ['3. Zero-PII Guarantee', 'Original distributor PDFs, retailer mobile numbers, retailer GSTINs, shop names, street addresses, invoice numbers, and distributor margins are excluded at the warehouse boundary.'],
    ['4. Market Share Definition', 'Any share percentages represent Observed RetailPulse Platform Sample Share within verified distributor invoices, never extrapolated national market share.'],
    ['5. Uncertain Brand Governance', 'Ambiguous invoice descriptions are isolated in the Admin Uncertain Alias Human-Review Queue and excluded from manufacturer analytics until verified.'],
    [],
    ['DATA LIMITATIONS & CAVEATS'],
    ...p.data_limitations.map((lim, idx) => [`Limitation ${idx + 1}`, lim]),
  ];
  const wsMeth = XLSX.utils.aoa_to_sheet(methAoa);
  wsMeth['!cols'] = [{ wch: 38 }, { wch: 96 }];
  XLSX.utils.book_append_sheet(wb, wsMeth, 'Methodology');

  const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out);
}

/**
 * Generates a privacy-screened aggregated CSV export string for a Manufacturer Intelligence Report.
 */
export function buildManufacturerCsvString(report: ManufacturerReport): string {
  assertZeroPiiLeakage(report.report_payload);
  const p = report.report_payload;

  const esc = (v: string | number | null | undefined): string => {
    const raw = v === null || v === undefined ? '' : String(v);
    if (/[",\n\r]/.test(raw)) {
      return `"${raw.replace(/"/g, '""')}"`;
    }
    return raw;
  };

  const rows: string[] = [];
  rows.push(
    [
      'record_type',
      'manufacturer_id',
      'manufacturer_name',
      'observation_window',
      'dimension_1',
      'dimension_2',
      'dimension_3',
      'observed_sales_inr',
      'observed_units',
      'verified_invoices',
      'outlets_display',
      'growth_or_share_pct',
      'privacy_status',
      'notes',
    ].join(',')
  );

  for (const st of p.state_rows) {
    rows.push(
      [
        'STATE_SUMMARY',
        report.manufacturer_id,
        report.manufacturer_name,
        report.date_period_label,
        st.state,
        'ALL_DISTRICTS',
        report.authorized_brands_scope.join('|'),
        st.privacy_met && st.sales_inr !== null ? st.sales_inr : 'SUPPRESSED',
        st.privacy_met && st.units !== null ? st.units : 'SUPPRESSED',
        st.invoices,
        st.outlets_display,
        st.privacy_met && st.growth_pct !== null ? st.growth_pct : '',
        st.privacy_met ? 'QUALIFIED' : 'PRIVACY_SUPPRESSED',
        'Observed RetailPulse distributor billing sample',
      ]
        .map(esc)
        .join(',')
    );
  }

  for (const d of p.district_rows) {
    rows.push(
      [
        'DISTRICT_ANALYSIS',
        report.manufacturer_id,
        report.manufacturer_name,
        report.date_period_label,
        d.state,
        d.district,
        `Rank_${d.rank}`,
        d.privacy_met && d.sales_inr !== null ? d.sales_inr : 'SUPPRESSED',
        d.privacy_met && d.units !== null ? d.units : 'SUPPRESSED',
        d.invoices,
        d.outlets_display,
        d.privacy_met && d.growth_pct !== null ? d.growth_pct : '',
        d.privacy_met ? 'QUALIFIED' : 'PRIVACY_SUPPRESSED',
        d.privacy_met && d.coverage_pct !== null ? `OutletCoverage=${d.coverage_pct}%` : 'k-Anonymity Enforced',
      ]
        .map(esc)
        .join(',')
    );
  }

  for (const pr of p.product_rows) {
    rows.push(
      [
        'PRODUCT_ANALYSIS',
        report.manufacturer_id,
        report.manufacturer_name,
        report.date_period_label,
        pr.brand,
        pr.category,
        pr.product_name,
        pr.privacy_met && pr.sales_inr !== null ? pr.sales_inr : 'SUPPRESSED',
        pr.privacy_met && pr.units !== null ? pr.units : 'SUPPRESSED',
        '',
        pr.outlets_display,
        pr.privacy_met && pr.share_within_brand_pct !== null ? pr.share_within_brand_pct : '',
        pr.privacy_met ? 'QUALIFIED' : 'PRIVACY_SUPPRESSED',
        `Subcategory=${pr.subcategory}`,
      ]
        .map(esc)
        .join(',')
    );
  }

  for (const m of p.monthly_rows) {
    rows.push(
      [
        'MONTHLY_TREND',
        report.manufacturer_id,
        report.manufacturer_name,
        report.date_period_label,
        m.month,
        'ALL_STATES',
        report.authorized_brands_scope.join('|'),
        m.privacy_met && m.sales_inr !== null ? m.sales_inr : 'SUPPRESSED',
        m.privacy_met && m.units !== null ? m.units : 'SUPPRESSED',
        m.invoices,
        m.outlets_display,
        m.privacy_met && m.mom_growth_pct !== null ? m.mom_growth_pct : '',
        m.privacy_met ? 'QUALIFIED' : 'PRIVACY_SUPPRESSED',
        'Monthly verified billing rollup',
      ]
        .map(esc)
        .join(',')
    );
  }

  for (const rec of p.recommendations) {
    rows.push(
      [
        'RECOMMENDATION',
        report.manufacturer_id,
        report.manufacturer_name,
        report.date_period_label,
        rec.priority,
        rec.category,
        rec.target_geography,
        '',
        '',
        '',
        '',
        '',
        rec.confidence_level,
        `${rec.title}: ${rec.recommended_action} [${rec.supporting_metrics.map((sm) => sm.metric_id).join('; ')}]`,
      ]
        .map(esc)
        .join(',')
    );
  }

  return rows.join('\n') + '\n';
}

// --- Pure Multi-Page PDF 1.4 Consulting Report Binary Generator ---

function normalizePdfWinAnsi(text: string): string {
  return (text || '')
    .replace(/₹/g, 'INR ')
    .replace(/[—–]/g, '-')
    .replace(/[•·]/g, ' | ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/≥/g, '>=')
    .replace(/≤/g, '<=')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapePdfLiteral(text: string): string {
  return normalizePdfWinAnsi(text)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapTextLines(text: string, maxChars: number): string[] {
  const clean = normalizePdfWinAnsi(text);
  if (!clean) return [''];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    if (!current) {
      current = w.slice(0, maxChars);
    } else if (current.length + 1 + w.length <= maxChars) {
      current += ' ' + w;
    } else {
      lines.push(current);
      current = w.slice(0, maxChars);
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Generates a valid multi-page `%PDF-1.4` Executive Consulting Report binary buffer
 * with Type1 Helvetica/Helvetica-Bold fonts, accurate xref byte offsets, and zero PII.
 */
export function buildManufacturerPdfBuffer(report: ManufacturerReport): Buffer {
  assertZeroPiiLeakage(report.report_payload);
  const p = report.report_payload;

  const PAGE_W = 595; // A4 points
  const PAGE_H = 842;
  const MARGIN_X = 42;
  const BOTTOM_Y = 54;

  const pages: string[][] = [];
  let currentCommands: string[] = [];
  let cursorY = PAGE_H - 52;

  const startNewPage = (isFirstPage = false) => {
    if (!isFirstPage && currentCommands.length > 0) {
      pages.push(currentCommands);
    }
    currentCommands = [];

    if (isFirstPage) {
      // Deep navy consulting title banner on page 1
      currentCommands.push('0.06 0.09 0.16 rg');
      currentCommands.push(`0 ${PAGE_H - 96} ${PAGE_W} 96 re f`);
      currentCommands.push('1 1 1 rg');
      currentCommands.push(
        `BT /F2 15 Tf ${MARGIN_X} ${PAGE_H - 38} Td (${escapePdfLiteral(
          'RETAILPULSE AI - MANUFACTURER MARKET INTELLIGENCE'
        )}) Tj ET`
      );
      currentCommands.push(
        `BT /F1 9.5 Tf ${MARGIN_X} ${PAGE_H - 56} Td (${escapePdfLiteral(
          `${report.manufacturer_name} (${report.manufacturer_id}) | Scope: ${report.authorized_brands_scope.join(', ')}`
        )}) Tj ET`
      );
      currentCommands.push(
        `BT /F1 8.5 Tf ${MARGIN_X} ${PAGE_H - 73} Td (${escapePdfLiteral(
          `Window: ${report.date_period_label} | Privacy Gate: >= ${p.privacy_threshold_retailers} Distinct Outlets | Report ID: ${report.report_id}`
        )}) Tj ET`
      );
      currentCommands.push('0.08 0.11 0.18 rg');
      cursorY = PAGE_H - 118;
    } else {
      // Running header on continuation pages
      currentCommands.push('0.35 0.40 0.48 rg');
      currentCommands.push(
        `BT /F1 8 Tf ${MARGIN_X} ${PAGE_H - 30} Td (${escapePdfLiteral(
          `RetailPulse AI Consulting Report | ${report.manufacturer_name} | ${report.date_period_label}`
        )}) Tj ET`
      );
      currentCommands.push('0.85 0.88 0.92 RG 0.6 w');
      currentCommands.push(`${MARGIN_X} ${PAGE_H - 36} m ${PAGE_W - MARGIN_X} ${PAGE_H - 36} l S`);
      currentCommands.push('0.08 0.11 0.18 rg');
      cursorY = PAGE_H - 56;
    }
  };

  const ensureSpace = (neededPts: number) => {
    if (cursorY - neededPts < BOTTOM_Y) {
      startNewPage(false);
    }
  };

  const writeHeading = (label: string, size = 11.5) => {
    ensureSpace(size + 16);
    currentCommands.push('0.06 0.09 0.16 rg');
    currentCommands.push(`BT /F2 ${size} Tf ${MARGIN_X} ${cursorY.toFixed(1)} Td (${escapePdfLiteral(label)}) Tj ET`);
    cursorY -= size + 5;
    currentCommands.push('0.82 0.86 0.91 RG 0.6 w');
    currentCommands.push(`${MARGIN_X} ${cursorY.toFixed(1)} m ${PAGE_W - MARGIN_X} ${cursorY.toFixed(1)} l S`);
    cursorY -= 11;
  };

  const writeParagraph = (text: string, fontSize = 9.2, bold = false, maxChars = 94) => {
    const lines = wrapTextLines(text, maxChars);
    const fontKey = bold ? '/F2' : '/F1';
    for (const line of lines) {
      ensureSpace(fontSize + 5);
      currentCommands.push('0.14 0.18 0.24 rg');
      currentCommands.push(
        `BT ${fontKey} ${fontSize} Tf ${MARGIN_X} ${cursorY.toFixed(1)} Td (${escapePdfLiteral(line)}) Tj ET`
      );
      cursorY -= fontSize + 4;
    }
  };

  const writeMonoRow = (text: string) => {
    ensureSpace(13);
    currentCommands.push('0.16 0.20 0.28 rg');
    currentCommands.push(
      `BT /F1 8.4 Tf ${MARGIN_X + 4} ${cursorY.toFixed(1)} Td (${escapePdfLiteral(text.slice(0, 104))}) Tj ET`
    );
    cursorY -= 12;
  };

  startNewPage(true);

  // Title & Query Scope
  writeHeading(report.title, 13);
  writeParagraph(`Analyst Query: ${report.query_prompt}`, 9.2, true);
  cursorY -= 4;

  // Executive KPI Strip
  writeHeading('Executive Verified Warehouse Snapshot', 11);
  writeMonoRow(
    `Observed Secondary Sales: ${fmtInrExport(
      p.total_observed_sales,
      p.total_observed_sales !== null
    )}   |   Observed Units: ${fmtUnitsExport(p.total_observed_units, p.total_observed_units !== null)}`
  );
  writeMonoRow(
    `Verified Production Invoices: ${p.total_observed_invoices}   |   Active Outlets: ${
      p.distinct_retailers_covered !== null
        ? `${p.distinct_retailers_covered} outlets`
        : `< ${p.privacy_threshold_retailers} outlets (Suppressed)`
    }   |   Active Distributors: ${p.distinct_distributors_covered}`
  );
  writeMonoRow(
    `k-Anonymity Suppressed Territory Cells: ${p.privacy_suppressed_cells} (Minimum ${p.privacy_threshold_retailers} distinct retail outlets required)`
  );
  cursorY -= 6;

  // All 11 Consulting Sections (A through K)
  for (const sec of p.sections) {
    writeHeading(`Section ${sec.section_code}. ${sec.title}`, 10.8);
    writeParagraph(sec.summary, 9.0, false, 95);
    if (sec.key_metrics && sec.key_metrics.length > 0) {
      const kpiLine = sec.key_metrics.map((km) => `${km.label}: ${km.value}`).join('   |   ');
      writeParagraph(kpiLine, 8.6, true, 96);
    }
    if (sec.table_columns && sec.table_rows && sec.table_rows.length > 0) {
      writeMonoRow(sec.table_columns.join(' | '));
      for (const r of sec.table_rows.slice(0, 8)) {
        writeMonoRow(r.map((cell) => String(cell)).join(' | '));
      }
    }
    if (sec.caveat) {
      writeParagraph(`Boundary Note: ${sec.caveat}`, 8.2, false, 98);
    }
    cursorY -= 6;
  }

  // Traceable Recommendations Appendix
  writeHeading('Traceable Action Plan & Metric Citations', 11);
  for (const rec of p.recommendations) {
    writeParagraph(`[${rec.priority}] ${rec.recommendation_id} - ${rec.title}`, 9.2, true, 94);
    writeParagraph(rec.recommended_action, 8.8, false, 95);
    writeParagraph(
      `Geography: ${rec.target_geography} | Scope: ${rec.target_product_scope} | Confidence: ${rec.confidence_level}`,
      8.4,
      false,
      96
    );
    writeParagraph(
      `Citations: ${rec.supporting_metrics.map((m) => `${m.metric_id}=${m.observed_value}`).join(', ')}`,
      8.4,
      false,
      96
    );
    cursorY -= 4;
  }

  // Push final page
  if (currentCommands.length > 0) {
    pages.push(currentCommands);
  }

  // Add page numbers footer on every page
  const totalPages = pages.length;
  pages.forEach((cmds, idx) => {
    cmds.push('0.45 0.50 0.58 rg');
    cmds.push(
      `BT /F1 8 Tf ${MARGIN_X} 26 Td (${escapePdfLiteral(
        `Confidential Aggregated Intelligence - Zero Retailer PII | Page ${idx + 1} of ${totalPages}`
      )}) Tj ET`
    );
  });

  // Assemble PDF 1.4 object graph:
  // 1: Catalog
  // 2: Pages
  // 3: Font /F1 (Helvetica)
  // 4: Font /F2 (Helvetica-Bold)
  // For each page i (0..N-1):
  //   pageObjId = 5 + i * 2
  //   contentObjId = 6 + i * 2
  const objects: Map<number, string> = new Map();
  const pageObjIds: number[] = [];

  objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>');
  objects.set(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objects.set(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');

  pages.forEach((cmds, idx) => {
    const pageObjId = 5 + idx * 2;
    const contentObjId = 6 + idx * 2;
    pageObjIds.push(pageObjId);

    const streamBody = cmds.join('\n') + '\n';
    const byteLen = Buffer.byteLength(streamBody, 'utf8');
    objects.set(contentObjId, `<< /Length ${byteLen} >>\nstream\n${streamBody}endstream`);
    objects.set(
      pageObjId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId} 0 R >>`
    );
  });

  objects.set(
    2,
    `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>`
  );

  const maxObjId = 4 + pages.length * 2;
  const chunks: Buffer[] = [];
  const offsets: number[] = new Array(maxObjId + 1).fill(0);
  let byteCursor = 0;

  const pushStr = (s: string) => {
    const b = Buffer.from(s, 'utf8');
    chunks.push(b);
    byteCursor += b.length;
  };

  pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  for (let id = 1; id <= maxObjId; id++) {
    offsets[id] = byteCursor;
    const body = objects.get(id) || '<< >>';
    pushStr(`${id} 0 obj\n${body}\nendobj\n`);
  }

  const xrefStart = byteCursor;
  pushStr(`xref\n0 ${maxObjId + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (let id = 1; id <= maxObjId; id++) {
    pushStr(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }

  pushStr(`trailer\n<< /Size ${maxObjId + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);
  return Buffer.concat(chunks);
}
