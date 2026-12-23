import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import type { Invoice, InvoiceItem, Manufacturer, ManufacturerReport, Retailer } from '../types/domain';
import { evaluateMetricCatalog, getFullMetricCatalog } from './metricCatalog';
import {
  assertZeroPiiLeakage,
  buildStructured11SectionReportPayload,
  buildWarehouseRollupFromInvoices,
  classifyIndianGeography,
  classifyProductLineItem,
  detectPrivacyViolatingQuery,
  enforceBrandAuthorization,
} from './manufacturerIntelligence';
import {
  buildManufacturerCsvString,
  buildManufacturerExcelBuffer,
  buildManufacturerPdfBuffer,
} from './reportExporters';

const HUL_MANUFACTURER: Manufacturer = {
  manufacturer_id: 'mfr_hul',
  name: 'Hindustan Unilever Limited',
  gstin: '27AAACH1111K1Z2',
  authorized_brands: ['HUL', 'Clinic Plus', 'Sunsilk', 'Dove', 'Lifebuoy', 'Surf Excel'],
  product_categories: ['Shampoo', 'Soap', 'Detergent'],
  authorized_user_emails: ['insights@hul.example.com'],
  report_permissions: [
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
  ],
  privacy_min_retailers: 10,
  status: 'active',
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};

const ITC_MANUFACTURER: Manufacturer = {
  manufacturer_id: 'mfr_itc',
  name: 'ITC Limited',
  gstin: '19AAACI2222B1Z5',
  authorized_brands: ['ITC', 'Fiama', 'Vivel', 'Savlon', 'Aashirvaad', 'Sunfeast', 'Bingo'],
  product_categories: ['Personal Care', 'Soap', 'Food'],
  authorized_user_emails: ['strategy@itc.example.com'],
  report_permissions: ['SALES', 'GEOGRAPHIC', 'PRODUCT'],
  privacy_min_retailers: 10,
  status: 'active',
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};

test('1,000-Metric Retail Intelligence Catalog generates 1,000 unique metrics across 10 domains', () => {
  const catalog = getFullMetricCatalog();
  assert.equal(catalog.length, 1000);

  const uniqueIds = new Set(catalog.map((m) => m.metric_id));
  assert.equal(uniqueIds.size, 1000);

  const domainCounts = new Map<string, number>();
  for (const m of catalog) {
    domainCounts.set(m.domain, (domainCounts.get(m.domain) || 0) + 1);
  }
  assert.equal(domainCounts.size, 10);
  for (const [, count] of domainCounts) {
    assert.equal(count, 100);
  }

  // Test permission & k-anonymity suppression during metric evaluation (< 10 outlets -> PRIVACY_SUPPRESSED)
  const evalResult = evaluateMetricCatalog(
    {
      manufacturer: ITC_MANUFACTURER,
      monthlyProducts: [
        {
          agg_id: 'mp_1',
          manufacturer_id: 'mfr_itc',
          brand: 'Fiama',
          category: 'Soap',
          subcategory: 'Gel Bar',
          product_name: 'Fiama Gel Bar 125g',
          month: '2026-11',
          state: 'Uttar Pradesh',
          total_sales_value: 250000,
          total_quantity: 1200,
          invoice_count: 14,
          distinct_retailer_count: 6, // < 10 k-anonymity threshold!
          repeat_retailer_count: 3,
          distinct_distributor_count: 2,
          mom_growth_pct: 12.5,
          privacy_threshold_met: false,
          confidence_score: 0.95,
          updated_at: '2026-12-01T00:00:00.000Z',
        },
      ],
      geographic: [],
      distribution: [],
      demand: [],
      forecasts: [],
      dataQuality: null,
      minRetailersThreshold: 10,
    },
    { limit: 1000 }
  );
  assert.equal(evalResult.total_catalog_size, 1000);
  assert.equal(evalResult.filtered_count, 1000);
  assert.equal(evalResult.items.length, 250);
  const salesMetric = evalResult.items.find((m) => m.domain === 'SALES');
  assert.equal(salesMetric?.availability_status, 'PRIVACY_SUPPRESSED');
  assert.equal(salesMetric?.value, null);

  const predictiveEval = evaluateMetricCatalog(
    {
      manufacturer: ITC_MANUFACTURER,
      monthlyProducts: [],
      geographic: [],
      distribution: [],
      demand: [],
      forecasts: [],
      dataQuality: null,
      minRetailersThreshold: 10,
    },
    { domain: 'PREDICTIVE', limit: 20 }
  );
  assert.equal(predictiveEval.items[0]?.availability_status, 'PERMISSION_RESTRICTED');

  // Test 0 invoices -> INSUFFICIENT_DATA
  const emptyEval = evaluateMetricCatalog(
    {
      manufacturer: HUL_MANUFACTURER,
      monthlyProducts: [],
      geographic: [],
      distribution: [],
      demand: [],
      forecasts: [],
      dataQuality: null,
      minRetailersThreshold: 10,
    },
    { limit: 50 }
  );
  assert.equal(emptyEval.insufficient_data_count, 1000);
});

test('Cross-manufacturer brand isolation blocks HUL from ITC brands and ITC from HUL brands', () => {
  const hulAskingItc = enforceBrandAuthorization({
    manufacturer: HUL_MANUFACTURER,
    prompt: 'Show Fiama and Aashirvaad district sales in Uttar Pradesh',
  });
  assert.equal(hulAskingItc.allowed, false);

  const itcAskingHul = enforceBrandAuthorization({
    manufacturer: ITC_MANUFACTURER,
    requestedBrand: 'Clinic Plus',
  });
  assert.equal(itcAskingHul.allowed, false);

  const hulAskingAuthorized = enforceBrandAuthorization({
    manufacturer: HUL_MANUFACTURER,
    prompt: 'Compare Lucknow and Jhansi shampoo performance for Clinic Plus and Sunsilk',
  });
  assert.equal(hulAskingAuthorized.allowed, true);
});

test('Uncertain invoice product descriptions route to UNCERTAIN_REQUIRES_REVIEW and never guess brand', () => {
  const classified = classifyProductLineItem({
    rawProductName: 'Generic Herbal Shampoo Pouch 200ml',
    skuOrHsn: '33051090',
    manufacturers: [HUL_MANUFACTURER, ITC_MANUFACTURER],
  });
  assert.equal(classified.matched, false);
  assert.equal(classified.brand, null);
  assert.equal(classified.manufacturer_id, null);
  assert.equal(classified.review_status, 'UNCERTAIN_REQUIRES_REVIEW');
});

test('Deterministic PII & confidential document guardrails block prohibited manufacturer queries', () => {
  assert.equal(detectPrivacyViolatingQuery('Give me retailer mobile numbers in Lucknow').violated, true);
  assert.equal(detectPrivacyViolatingQuery('List buyer GSTIN and shop name of top stores').violated, true);
  assert.equal(detectPrivacyViolatingQuery('Download original invoice PDF bill').violated, true);
  assert.equal(detectPrivacyViolatingQuery('What is distributor purchase price and margin?').violated, true);
  assert.equal(
    detectPrivacyViolatingQuery('Which district in Uttar Pradesh has the highest shampoo sales?').violated,
    false
  );
});

test('Warehouse rollup enforces k-anonymity (<10 outlets suppressed, >=10 qualified) and builds 9-sheet Excel & PDF 1.4', () => {
  assert.equal(classifyIndianGeography({ pincode: '226001' }).district, 'Lucknow');
  assert.equal(classifyIndianGeography({ pincode: '284001' }).district, 'Jhansi');

  const retailers: Retailer[] = [];
  const invoices: Invoice[] = [];
  const items: InvoiceItem[] = [];

  // Create 12 distinct retailers in Lucknow (226001 -> privacy_met: true)
  for (let i = 1; i <= 12; i++) {
    const retId = `ret_lko_${i}`;
    retailers.push({
      retailer_id: retId,
      shop_name: `Private Kirana Store ${i}`,
      owner_email: `lko${i}@example.com`,
      mobile: `98765000${String(i).padStart(2, '0')}`,
      gstin: `09AAAAA10${String(i).padStart(2, '0')}A1Z5`,
      address: 'Hazratganj Market',
      pincode: '226001',
      status: 'active',
      created_at: '2026-11-15T10:00:00.000Z',
      updated_at: '2026-11-15T10:00:00.000Z',
    });
    const invId = `inv_lko_${i}`;
    invoices.push({
      invoice_id: invId,
      distributor_id: 'dist_up_1',
      retailer_id: retId,
      invoice_number: `LKO-2026-${i}`,
      invoice_date: '2026-11-15',
      invoice_amount: 11800,
      total_pending_amount: 0,
      payment_status: 'PAID',
      processing_status: 'VERIFIED',
      whatsapp_status: 'DELIVERED',
      distributor_visibility: true,
      original_file_name: 'bill.pdf',
      original_file_path: `permanent-invoices/dist_up_1/${invId}/original.pdf`,
      file_hash: 'a'.repeat(64),
      extraction_confidence: 0.96,
      is_duplicate: false,
      retry_count: 0,
      created_by: 'uid_dist_up_1',
      created_at: '2026-11-15T10:00:00.000Z',
      updated_at: '2026-11-15T10:00:00.000Z',
    });
    items.push({
      item_id: `it_lko_${i}`,
      invoice_id: invId,
      distributor_id: 'dist_up_1',
      retailer_id: retId,
      product_name: 'Clinic Plus Strong & Long Shampoo 340ml',
      sku_or_hsn: '330510',
      quantity: 40,
      unit_price: 250,
      discount: 0,
      taxable_value: 10000,
      cgst: 900,
      sgst: 900,
      igst: 0,
      created_at: '2026-11-15T10:00:00.000Z',
    });
  }

  // Create 4 distinct retailers in Jhansi (284001 -> <10 outlets -> privacy_met: false, suppressed!)
  for (let i = 1; i <= 4; i++) {
    const retId = `ret_jhs_${i}`;
    retailers.push({
      retailer_id: retId,
      shop_name: `Confidential Jhansi Shop ${i}`,
      owner_email: `jhs${i}@example.com`,
      mobile: `98111000${String(i).padStart(2, '0')}`,
      gstin: `09BBBBB20${String(i).padStart(2, '0')}B1Z2`,
      address: 'Sadar Bazar Jhansi',
      pincode: '284001',
      status: 'active',
      created_at: '2026-11-18T10:00:00.000Z',
      updated_at: '2026-11-18T10:00:00.000Z',
    });
    const invId = `inv_jhs_${i}`;
    invoices.push({
      invoice_id: invId,
      distributor_id: 'dist_up_2',
      retailer_id: retId,
      invoice_number: `JHS-2026-${i}`,
      invoice_date: '2026-11-18',
      invoice_amount: 5900,
      total_pending_amount: 0,
      payment_status: 'PAID',
      processing_status: 'COMPLETED',
      whatsapp_status: 'DELIVERED',
      distributor_visibility: true,
      original_file_name: 'bill.pdf',
      original_file_path: `permanent-invoices/dist_up_2/${invId}/original.pdf`,
      file_hash: 'b'.repeat(64),
      extraction_confidence: 0.94,
      is_duplicate: false,
      retry_count: 0,
      created_by: 'uid_dist_up_2',
      created_at: '2026-11-18T10:00:00.000Z',
      updated_at: '2026-11-18T10:00:00.000Z',
    });
    items.push(
      {
        item_id: `it_jhs_${i}`,
        invoice_id: invId,
        distributor_id: 'dist_up_2',
        retailer_id: retId,
        product_name: 'Dove Intense Repair Shampoo 180ml',
        sku_or_hsn: '330510',
        quantity: 20,
        unit_price: 250,
        discount: 0,
        taxable_value: 5000,
        cgst: 450,
        sgst: 450,
        igst: 0,
        created_at: '2026-11-18T10:00:00.000Z',
      },
      {
        item_id: `it_uncertain_${i}`,
        invoice_id: invId,
        distributor_id: 'dist_up_2',
        retailer_id: retId,
        product_name: 'Unbranded Local Shikakai Hair Wash 100ml',
        sku_or_hsn: '3305',
        quantity: 10,
        unit_price: 50,
        discount: 0,
        taxable_value: 500,
        cgst: 45,
        sgst: 45,
        igst: 0,
        created_at: '2026-11-18T10:00:00.000Z',
      }
    );
  }

  const rollup = buildWarehouseRollupFromInvoices({
    invoices,
    invoiceItems: items,
    retailers,
    manufacturers: [HUL_MANUFACTURER, ITC_MANUFACTURER],
    minRetailersThreshold: 10,
    nowIso: '2026-12-01T00:00:00.000Z',
  });

  // Uncertain line item queued for review, never assigned to HUL or ITC
  assert.equal(rollup.uncertainAliases.length, 1);
  assert.equal(rollup.uncertainAliases[0].review_status, 'UNCERTAIN_REQUIRES_REVIEW');

  // ITC has zero authorized lines from HUL invoices
  const itcGeo = rollup.geographic.filter((g) => g.manufacturer_id === 'mfr_itc');
  assert.equal(itcGeo.length, 0);

  // Build 11-Section Structured Report for HUL
  const built = buildStructured11SectionReportPayload({
    manufacturer: HUL_MANUFACTURER,
    queryPrompt: 'Compare Lucknow and Jhansi shampoo performance in Uttar Pradesh',
    monthlyProducts: rollup.monthlyProducts,
    geographic: rollup.geographic,
    distribution: rollup.distribution,
    demand: rollup.demand,
    forecasts: rollup.forecasts,
    dataQuality: rollup.dataQuality.find((q) => q.manufacturer_id === 'mfr_hul') || null,
    minRetailersThreshold: 10,
  });

  assert.equal(built.payload.sections.length, 11);
  assert.doesNotThrow(() => assertZeroPiiLeakage(built.payload));

  const lucknowRow = built.payload.district_rows.find((d) => d.district === 'Lucknow');
  assert.ok(lucknowRow);
  assert.equal(lucknowRow.privacy_met, true);
  assert.equal(lucknowRow.sales_inr, 141600); // 12 * 11,800

  // Jhansi has only 4 outlets -> suppressed!
  const suppressedRow = built.payload.district_rows.find((d) => !d.privacy_met);
  assert.ok(suppressedRow);
  assert.equal(suppressedRow.sales_inr, null);
  assert.match(suppressedRow.outlets_display, /Suppressed/);

  const reportDoc: ManufacturerReport = {
    report_id: 'rep_test_001',
    manufacturer_id: HUL_MANUFACTURER.manufacturer_id,
    manufacturer_name: HUL_MANUFACTURER.name,
    title: built.title,
    query_prompt: 'Compare Lucknow and Jhansi shampoo performance in Uttar Pradesh',
    filters_applied: { state: 'Uttar Pradesh', category: 'Shampoo' },
    date_period_label: built.datePeriodLabel,
    authorized_brands_scope: HUL_MANUFACTURER.authorized_brands || [],
    status: 'READY',
    report_payload: built.payload,
    created_by: 'uid_hul_analyst',
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
  };

  // Verify 9-Sheet Excel Workbook
  const xlsxBuf = buildManufacturerExcelBuffer(reportDoc);
  const parsedWb = XLSX.read(xlsxBuf, { type: 'buffer' });
  assert.deepEqual(parsedWb.SheetNames, [
    'Executive Summary',
    'State Summary',
    'District Analysis',
    'Product Analysis',
    'Monthly Trends',
    'Outlet Coverage',
    'Growth Analysis',
    'Recommendations',
    'Methodology',
  ]);

  // Verify PDF 1.4 Binary
  const pdfBuf = buildManufacturerPdfBuffer(reportDoc);
  const pdfText = pdfBuf.toString('utf8');
  assert.ok(pdfText.startsWith('%PDF-1.4'));
  assert.ok(pdfText.trimEnd().endsWith('%%EOF'));
  assert.ok(!pdfText.includes('Private Kirana Store'));
  assert.ok(!pdfText.includes('98765000'));

  // Verify CSV Export
  const csvStr = buildManufacturerCsvString(reportDoc);
  assert.ok(csvStr.includes('DISTRICT_ANALYSIS'));
  assert.ok(!csvStr.includes('Private Kirana Store'));
});
