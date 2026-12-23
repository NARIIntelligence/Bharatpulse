import type { ExtractedInvoiceData, ExtractedLineItem } from '../types/domain.ts';

export interface TallyXmlParseResult {
  ok: boolean;
  extracted?: ExtractedInvoiceData;
  missingRequiredFields: string[];
  error?: string;
}

function extractTag(xml: string, tagName: string): string {
  const re = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const match = xml.match(re);
  return match ? decodeXmlEntities(match[1].trim()) : '';
}

function extractAllBlocks(xml: string, tagName: string): string[] {
  const re = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'gi');
  const blocks: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    blocks.push(match[1]);
  }
  return blocks;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseTallyDate(raw: string): string {
  const clean = raw.trim();
  if (/^\d{8}$/.test(clean)) {
    return `${clean.slice(0, 4)}-${clean.slice(4, 6)}-${clean.slice(6, 8)}`;
  }
  return clean;
}

function parseNumeric(raw: string): number {
  const cleaned = raw.replace(/[^0-9.\-]/g, '');
  const val = Number.parseFloat(cleaned);
  return Number.isFinite(val) ? Math.abs(val) : 0;
}

/**
 * Parses authentic Tally ERP 9 / TallyPrime XML Sales Voucher exports.
 * Never fabricates missing required fields.
 */
export function parseTallyXml(xmlContent: string): TallyXmlParseResult {
  if (!xmlContent || !xmlContent.includes('<VOUCHER')) {
    return {
      ok: false,
      missingRequiredFields: ['VOUCHER'],
      error: 'File does not contain a valid Tally <VOUCHER> XML structure.',
    };
  }

  const voucherBlocks = extractAllBlocks(xmlContent, 'VOUCHER');
  const voucher = voucherBlocks[0] || xmlContent;

  const invoiceNumber = extractTag(voucher, 'VOUCHERNUMBER');
  const invoiceDate = parseTallyDate(extractTag(voucher, 'DATE'));
  const retailerName =
    extractTag(voucher, 'PARTYLEDGERNAME') ||
    extractTag(voucher, 'PARTYNAME') ||
    extractTag(voucher, 'BASICBUYERNAME');
  const retailerGstin = extractTag(voucher, 'PARTYGSTIN') || extractTag(voucher, 'CONSIGNEEGSTIN');
  const distributorName =
    extractTag(xmlContent, 'SVCURRENTCOMPANY') || extractTag(xmlContent, 'COMPANYNAME');
  const distributorGstin = extractTag(voucher, 'CMPGSTIN') || extractTag(xmlContent, 'CMPGSTIN');
  const retailerMobile = extractTag(voucher, 'PARTYMOBILE') || extractTag(voucher, 'LEDGERMOBILE');
  const retailerAddress = extractAllBlocks(voucher, 'ADDRESS').map(decodeXmlEntities).join(', ');
  const paymentTerms = extractTag(voucher, 'BASICDUEDATEOFPYMT') || extractTag(voucher, 'NARRATION');

  // Parse inventory line items
  const inventoryBlocks = extractAllBlocks(voucher, 'ALLINVENTORYENTRIES\\.LIST');
  const lineItems: ExtractedLineItem[] = inventoryBlocks
    .map((block) => {
      const productName = extractTag(block, 'STOCKITEMNAME');
      const skuOrHsn = extractTag(block, 'HSNCODE') || extractTag(block, 'GSTHSNCODE');
      const qtyRaw = extractTag(block, 'ACTUALQTY') || extractTag(block, 'BILLEDQTY');
      const rateRaw = extractTag(block, 'RATE');
      const discountRaw = extractTag(block, 'DISCOUNT');
      const amountRaw = extractTag(block, 'AMOUNT');

      const quantity = parseNumeric(qtyRaw) || 1;
      const unitPrice = parseNumeric(rateRaw);
      const taxableValue = parseNumeric(amountRaw) || quantity * unitPrice;
      const discount = parseNumeric(discountRaw);

      return {
        product_name: productName,
        sku_or_hsn: skuOrHsn,
        quantity,
        unit_price: unitPrice,
        discount,
        taxable_value: taxableValue,
        cgst: 0,
        sgst: 0,
        igst: 0,
      };
    })
    .filter((item) => item.product_name.length > 0);

  // Parse tax and total ledgers
  const ledgerBlocks = [
    ...extractAllBlocks(voucher, 'LEDGERENTRIES\\.LIST'),
    ...extractAllBlocks(voucher, 'ALLLEDGERENTRIES\\.LIST'),
  ];

  let cgst = 0;
  let sgst = 0;
  let igst = 0;
  let totalAmount = 0;

  for (const block of ledgerBlocks) {
    const ledgerName = extractTag(block, 'LEDGERNAME').toLowerCase();
    const amt = parseNumeric(extractTag(block, 'AMOUNT'));
    if (ledgerName.includes('cgst')) {
      cgst += amt;
    } else if (ledgerName.includes('sgst') || ledgerName.includes('utgst')) {
      sgst += amt;
    } else if (ledgerName.includes('igst')) {
      igst += amt;
    } else if (retailerName && ledgerName === retailerName.toLowerCase()) {
      totalAmount = Math.max(totalAmount, amt);
    }
  }

  const taxableValue = lineItems.reduce((sum, item) => sum + item.taxable_value, 0);
  if (totalAmount === 0 && taxableValue > 0) {
    totalAmount = Number((taxableValue + cgst + sgst + igst).toFixed(2));
  }

  const missingRequiredFields: string[] = [];
  if (!invoiceNumber) missingRequiredFields.push('VOUCHERNUMBER');
  if (!invoiceDate) missingRequiredFields.push('DATE');
  if (!retailerName) missingRequiredFields.push('PARTYLEDGERNAME');
  if (totalAmount <= 0) missingRequiredFields.push('TOTAL_AMOUNT');

  if (missingRequiredFields.length > 0) {
    return {
      ok: false,
      missingRequiredFields,
      error: `Tally XML is missing required fields: ${missingRequiredFields.join(', ')}.`,
    };
  }

  return {
    ok: true,
    missingRequiredFields: [],
    extracted: {
      invoice_number: invoiceNumber,
      invoice_date: invoiceDate,
      distributor_name: distributorName,
      distributor_gstin: distributorGstin,
      manufacturer_name: '',
      manufacturer_gstin: '',
      retailer_name: retailerName,
      retailer_gstin: retailerGstin,
      retailer_mobile: retailerMobile,
      retailer_address: retailerAddress,
      taxable_value: Number(taxableValue.toFixed(2)),
      cgst: Number(cgst.toFixed(2)),
      sgst: Number(sgst.toFixed(2)),
      igst: Number(igst.toFixed(2)),
      total_invoice_amount: Number(totalAmount.toFixed(2)),
      payment_terms: paymentTerms,
      due_date: '',
      confidence_score: 0.98,
      source_format: 'TALLY_XML',
      line_items: lineItems,
    },
  };
}
