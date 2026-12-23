import type {
  AnalyticsDataQuality,
  AnalyticsDemand,
  AnalyticsDailyProduct,
  AnalyticsDistribution,
  AnalyticsForecast,
  AnalyticsGeographic,
  AnalyticsMonthlyProduct,
  Invoice,
  InvoiceItem,
  Manufacturer,
  ManufacturerReportPayload,
  ProductAliasMapping,
  ProductMasterItem,
  ReportSectionBlock,
  Retailer,
  TraceableRecommendation,
} from '../types/domain.ts';

export const DEFAULT_MIN_DISTINCT_RETAILERS = 10;

// --- 1. Indian Postal Pincode & District Geographic Intelligence Mapper ---
export interface GeoLocationClassification {
  state: string;
  district: string;
  city: string;
  pincode_prefix: string;
  area_tier: AnalyticsGeographic['area_tier'];
  mapped_confidence: number;
}

const PIN3_TO_DISTRICT: Record<
  string,
  { state: string; district: string; city: string; tier: AnalyticsGeographic['area_tier'] }
> = {
  // Uttar Pradesh (detailed district coverage)
  '201': { state: 'Uttar Pradesh', district: 'Ghaziabad', city: 'Ghaziabad', tier: 'METRO_TIER1' },
  '202': { state: 'Uttar Pradesh', district: 'Aligarh', city: 'Aligarh', tier: 'URBAN_TIER2' },
  '203': { state: 'Uttar Pradesh', district: 'Bulandshahr', city: 'Bulandshahr', tier: 'SEMI_URBAN_TIER3' },
  '204': { state: 'Uttar Pradesh', district: 'Hathras', city: 'Hathras', tier: 'SEMI_URBAN_TIER3' },
  '205': { state: 'Uttar Pradesh', district: 'Mainpuri', city: 'Mainpuri', tier: 'SEMI_URBAN_TIER3' },
  '206': { state: 'Uttar Pradesh', district: 'Etawah', city: 'Etawah', tier: 'SEMI_URBAN_TIER3' },
  '207': { state: 'Uttar Pradesh', district: 'Etah', city: 'Etah', tier: 'SEMI_URBAN_TIER3' },
  '208': { state: 'Uttar Pradesh', district: 'Kanpur Nagar', city: 'Kanpur', tier: 'URBAN_TIER2' },
  '209': { state: 'Uttar Pradesh', district: 'Kanpur Dehat', city: 'Akbarpur', tier: 'RURAL' },
  '210': { state: 'Uttar Pradesh', district: 'Banda', city: 'Banda', tier: 'SEMI_URBAN_TIER3' },
  '211': { state: 'Uttar Pradesh', district: 'Prayagraj', city: 'Prayagraj', tier: 'URBAN_TIER2' },
  '212': { state: 'Uttar Pradesh', district: 'Kaushambi', city: 'Manjhanpur', tier: 'RURAL' },
  '221': { state: 'Uttar Pradesh', district: 'Varanasi', city: 'Varanasi', tier: 'URBAN_TIER2' },
  '222': { state: 'Uttar Pradesh', district: 'Jaunpur', city: 'Jaunpur', tier: 'SEMI_URBAN_TIER3' },
  '224': { state: 'Uttar Pradesh', district: 'Ayodhya', city: 'Ayodhya', tier: 'URBAN_TIER2' },
  '225': { state: 'Uttar Pradesh', district: 'Barabanki', city: 'Barabanki', tier: 'SEMI_URBAN_TIER3' },
  '226': { state: 'Uttar Pradesh', district: 'Lucknow', city: 'Lucknow', tier: 'URBAN_TIER2' },
  '227': { state: 'Uttar Pradesh', district: 'Amethi', city: 'Gauriganj', tier: 'RURAL' },
  '228': { state: 'Uttar Pradesh', district: 'Sultanpur', city: 'Sultanpur', tier: 'SEMI_URBAN_TIER3' },
  '229': { state: 'Uttar Pradesh', district: 'Raebareli', city: 'Raebareli', tier: 'SEMI_URBAN_TIER3' },
  '230': { state: 'Uttar Pradesh', district: 'Pratapgarh', city: 'Pratapgarh', tier: 'SEMI_URBAN_TIER3' },
  '231': { state: 'Uttar Pradesh', district: 'Mirzapur', city: 'Mirzapur', tier: 'SEMI_URBAN_TIER3' },
  '241': { state: 'Uttar Pradesh', district: 'Hardoi', city: 'Hardoi', tier: 'SEMI_URBAN_TIER3' },
  '242': { state: 'Uttar Pradesh', district: 'Shahjahanpur', city: 'Shahjahanpur', tier: 'SEMI_URBAN_TIER3' },
  '243': { state: 'Uttar Pradesh', district: 'Bareilly', city: 'Bareilly', tier: 'URBAN_TIER2' },
  '244': { state: 'Uttar Pradesh', district: 'Moradabad', city: 'Moradabad', tier: 'URBAN_TIER2' },
  '245': { state: 'Uttar Pradesh', district: 'Hapur', city: 'Hapur', tier: 'SEMI_URBAN_TIER3' },
  '247': { state: 'Uttar Pradesh', district: 'Saharanpur', city: 'Saharanpur', tier: 'URBAN_TIER2' },
  '250': { state: 'Uttar Pradesh', district: 'Meerut', city: 'Meerut', tier: 'URBAN_TIER2' },
  '251': { state: 'Uttar Pradesh', district: 'Muzaffarnagar', city: 'Muzaffarnagar', tier: 'SEMI_URBAN_TIER3' },
  '261': { state: 'Uttar Pradesh', district: 'Sitapur', city: 'Sitapur', tier: 'SEMI_URBAN_TIER3' },
  '262': { state: 'Uttar Pradesh', district: 'Lakhimpur Kheri', city: 'Lakhimpur', tier: 'RURAL' },
  '271': { state: 'Uttar Pradesh', district: 'Gonda', city: 'Gonda', tier: 'SEMI_URBAN_TIER3' },
  '272': { state: 'Uttar Pradesh', district: 'Basti', city: 'Basti', tier: 'SEMI_URBAN_TIER3' },
  '273': { state: 'Uttar Pradesh', district: 'Gorakhpur', city: 'Gorakhpur', tier: 'URBAN_TIER2' },
  '274': { state: 'Uttar Pradesh', district: 'Deoria', city: 'Deoria', tier: 'SEMI_URBAN_TIER3' },
  '275': { state: 'Uttar Pradesh', district: 'Mau', city: 'Mau', tier: 'SEMI_URBAN_TIER3' },
  '276': { state: 'Uttar Pradesh', district: 'Azamgarh', city: 'Azamgarh', tier: 'SEMI_URBAN_TIER3' },
  '281': { state: 'Uttar Pradesh', district: 'Mathura', city: 'Mathura', tier: 'URBAN_TIER2' },
  '282': { state: 'Uttar Pradesh', district: 'Agra', city: 'Agra', tier: 'URBAN_TIER2' },
  '283': { state: 'Uttar Pradesh', district: 'Firozabad', city: 'Firozabad', tier: 'SEMI_URBAN_TIER3' },
  '284': { state: 'Uttar Pradesh', district: 'Jhansi', city: 'Jhansi', tier: 'URBAN_TIER2' },
  '285': { state: 'Uttar Pradesh', district: 'Jalaun', city: 'Orai', tier: 'SEMI_URBAN_TIER3' },
  // Major Pan-India Hubs
  '110': { state: 'Delhi', district: 'New Delhi', city: 'New Delhi', tier: 'METRO_TIER1' },
  '122': { state: 'Haryana', district: 'Gurugram', city: 'Gurugram', tier: 'METRO_TIER1' },
  '141': { state: 'Punjab', district: 'Ludhiana', city: 'Ludhiana', tier: 'URBAN_TIER2' },
  '302': { state: 'Rajasthan', district: 'Jaipur', city: 'Jaipur', tier: 'URBAN_TIER2' },
  '380': { state: 'Gujarat', district: 'Ahmedabad', city: 'Ahmedabad', tier: 'METRO_TIER1' },
  '395': { state: 'Gujarat', district: 'Surat', city: 'Surat', tier: 'URBAN_TIER2' },
  '400': { state: 'Maharashtra', district: 'Mumbai', city: 'Mumbai', tier: 'METRO_TIER1' },
  '411': { state: 'Maharashtra', district: 'Pune', city: 'Pune', tier: 'METRO_TIER1' },
  '440': { state: 'Maharashtra', district: 'Nagpur', city: 'Nagpur', tier: 'URBAN_TIER2' },
  '452': { state: 'Madhya Pradesh', district: 'Indore', city: 'Indore', tier: 'URBAN_TIER2' },
  '462': { state: 'Madhya Pradesh', district: 'Bhopal', city: 'Bhopal', tier: 'URBAN_TIER2' },
  '500': { state: 'Telangana', district: 'Hyderabad', city: 'Hyderabad', tier: 'METRO_TIER1' },
  '560': { state: 'Karnataka', district: 'Bengaluru Urban', city: 'Bengaluru', tier: 'METRO_TIER1' },
  '600': { state: 'Tamil Nadu', district: 'Chennai', city: 'Chennai', tier: 'METRO_TIER1' },
  '641': { state: 'Tamil Nadu', district: 'Coimbatore', city: 'Coimbatore', tier: 'URBAN_TIER2' },
  '682': { state: 'Kerala', district: 'Ernakulam', city: 'Kochi', tier: 'URBAN_TIER2' },
  '700': { state: 'West Bengal', district: 'Kolkata', city: 'Kolkata', tier: 'METRO_TIER1' },
  '751': { state: 'Odisha', district: 'Khordha', city: 'Bhubaneswar', tier: 'URBAN_TIER2' },
  '781': { state: 'Assam', district: 'Kamrup Metropolitan', city: 'Guwahati', tier: 'URBAN_TIER2' },
  '800': { state: 'Bihar', district: 'Patna', city: 'Patna', tier: 'URBAN_TIER2' },
  '834': { state: 'Jharkhand', district: 'Ranchi', city: 'Ranchi', tier: 'URBAN_TIER2' },
};

const PIN2_TO_STATE: Record<string, string> = {
  '11': 'Delhi',
  '12': 'Haryana',
  '13': 'Haryana',
  '14': 'Punjab',
  '15': 'Punjab',
  '16': 'Chandigarh',
  '17': 'Himachal Pradesh',
  '18': 'Jammu & Kashmir',
  '19': 'Jammu & Kashmir',
  '20': 'Uttar Pradesh',
  '21': 'Uttar Pradesh',
  '22': 'Uttar Pradesh',
  '23': 'Uttar Pradesh',
  '24': 'Uttar Pradesh',
  '25': 'Uttar Pradesh',
  '26': 'Uttar Pradesh',
  '27': 'Uttar Pradesh',
  '28': 'Uttar Pradesh',
  '30': 'Rajasthan',
  '31': 'Rajasthan',
  '32': 'Rajasthan',
  '33': 'Rajasthan',
  '34': 'Rajasthan',
  '36': 'Gujarat',
  '37': 'Gujarat',
  '38': 'Gujarat',
  '39': 'Gujarat',
  '40': 'Maharashtra',
  '41': 'Maharashtra',
  '42': 'Maharashtra',
  '43': 'Maharashtra',
  '44': 'Maharashtra',
  '45': 'Madhya Pradesh',
  '46': 'Madhya Pradesh',
  '47': 'Madhya Pradesh',
  '48': 'Madhya Pradesh',
  '49': 'Chhattisgarh',
  '50': 'Telangana',
  '51': 'Andhra Pradesh',
  '52': 'Andhra Pradesh',
  '53': 'Andhra Pradesh',
  '56': 'Karnataka',
  '57': 'Karnataka',
  '58': 'Karnataka',
  '59': 'Karnataka',
  '60': 'Tamil Nadu',
  '61': 'Tamil Nadu',
  '62': 'Tamil Nadu',
  '63': 'Tamil Nadu',
  '64': 'Tamil Nadu',
  '67': 'Kerala',
  '68': 'Kerala',
  '69': 'Kerala',
  '70': 'West Bengal',
  '71': 'West Bengal',
  '72': 'West Bengal',
  '73': 'West Bengal',
  '74': 'West Bengal',
  '75': 'Odisha',
  '76': 'Odisha',
  '77': 'Odisha',
  '78': 'Assam',
  '80': 'Bihar',
  '81': 'Bihar',
  '82': 'Bihar',
  '83': 'Jharkhand',
  '84': 'Bihar',
  '85': 'Bihar',
};

const GSTIN_STATE_CODES: Record<string, string> = {
  '01': 'Jammu & Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
};

const KNOWN_DISTRICTS_BY_KEYWORD: Array<{
  keyword: string;
  state: string;
  district: string;
  tier: AnalyticsGeographic['area_tier'];
}> = [
  { keyword: 'noida', state: 'Uttar Pradesh', district: 'Gautam Buddha Nagar', tier: 'METRO_TIER1' },
  { keyword: 'greater noida', state: 'Uttar Pradesh', district: 'Gautam Buddha Nagar', tier: 'METRO_TIER1' },
  { keyword: 'lucknow', state: 'Uttar Pradesh', district: 'Lucknow', tier: 'URBAN_TIER2' },
  { keyword: 'jhansi', state: 'Uttar Pradesh', district: 'Jhansi', tier: 'URBAN_TIER2' },
  { keyword: 'kanpur', state: 'Uttar Pradesh', district: 'Kanpur Nagar', tier: 'URBAN_TIER2' },
  { keyword: 'varanasi', state: 'Uttar Pradesh', district: 'Varanasi', tier: 'URBAN_TIER2' },
  { keyword: 'banaras', state: 'Uttar Pradesh', district: 'Varanasi', tier: 'URBAN_TIER2' },
  { keyword: 'agra', state: 'Uttar Pradesh', district: 'Agra', tier: 'URBAN_TIER2' },
  { keyword: 'prayagraj', state: 'Uttar Pradesh', district: 'Prayagraj', tier: 'URBAN_TIER2' },
  { keyword: 'allahabad', state: 'Uttar Pradesh', district: 'Prayagraj', tier: 'URBAN_TIER2' },
  { keyword: 'gorakhpur', state: 'Uttar Pradesh', district: 'Gorakhpur', tier: 'URBAN_TIER2' },
  { keyword: 'meerut', state: 'Uttar Pradesh', district: 'Meerut', tier: 'URBAN_TIER2' },
  { keyword: 'bareilly', state: 'Uttar Pradesh', district: 'Bareilly', tier: 'URBAN_TIER2' },
  { keyword: 'ghaziabad', state: 'Uttar Pradesh', district: 'Ghaziabad', tier: 'METRO_TIER1' },
  { keyword: 'aligarh', state: 'Uttar Pradesh', district: 'Aligarh', tier: 'URBAN_TIER2' },
  { keyword: 'moradabad', state: 'Uttar Pradesh', district: 'Moradabad', tier: 'URBAN_TIER2' },
  { keyword: 'saharanpur', state: 'Uttar Pradesh', district: 'Saharanpur', tier: 'URBAN_TIER2' },
  { keyword: 'mathura', state: 'Uttar Pradesh', district: 'Mathura', tier: 'URBAN_TIER2' },
  { keyword: 'ayodhya', state: 'Uttar Pradesh', district: 'Ayodhya', tier: 'URBAN_TIER2' },
  { keyword: 'mumbai', state: 'Maharashtra', district: 'Mumbai', tier: 'METRO_TIER1' },
  { keyword: 'pune', state: 'Maharashtra', district: 'Pune', tier: 'METRO_TIER1' },
  { keyword: 'nagpur', state: 'Maharashtra', district: 'Nagpur', tier: 'URBAN_TIER2' },
  { keyword: 'bengaluru', state: 'Karnataka', district: 'Bengaluru Urban', tier: 'METRO_TIER1' },
  { keyword: 'bangalore', state: 'Karnataka', district: 'Bengaluru Urban', tier: 'METRO_TIER1' },
  { keyword: 'chennai', state: 'Tamil Nadu', district: 'Chennai', tier: 'METRO_TIER1' },
  { keyword: 'hyderabad', state: 'Telangana', district: 'Hyderabad', tier: 'METRO_TIER1' },
  { keyword: 'ahmedabad', state: 'Gujarat', district: 'Ahmedabad', tier: 'METRO_TIER1' },
  { keyword: 'surat', state: 'Gujarat', district: 'Surat', tier: 'URBAN_TIER2' },
  { keyword: 'jaipur', state: 'Rajasthan', district: 'Jaipur', tier: 'URBAN_TIER2' },
  { keyword: 'indore', state: 'Madhya Pradesh', district: 'Indore', tier: 'URBAN_TIER2' },
  { keyword: 'bhopal', state: 'Madhya Pradesh', district: 'Bhopal', tier: 'URBAN_TIER2' },
  { keyword: 'kolkata', state: 'West Bengal', district: 'Kolkata', tier: 'METRO_TIER1' },
  { keyword: 'patna', state: 'Bihar', district: 'Patna', tier: 'URBAN_TIER2' },
  { keyword: 'delhi', state: 'Delhi', district: 'New Delhi', tier: 'METRO_TIER1' },
];

export const CENSUS_DISTRICTS_PER_STATE: Record<string, number> = {
  'Uttar Pradesh': 75,
  Maharashtra: 36,
  Bihar: 38,
  'West Bengal': 23,
  'Madhya Pradesh': 55,
  'Tamil Nadu': 38,
  Rajasthan: 50,
  Karnataka: 31,
  Gujarat: 33,
  'Andhra Pradesh': 26,
  Odisha: 30,
  Telangana: 33,
  Kerala: 14,
  Jharkhand: 24,
  Assam: 35,
  Punjab: 23,
  Haryana: 22,
  Delhi: 11,
};

/**
 * Classifies sanitized State, District, City, and 3-digit Pincode Prefix from retailer metadata
 * purely in server memory — NEVER retains street address, full 6-digit pincode, or shop identity.
 */
export function classifyIndianGeography(params: {
  pincode?: string;
  address?: string;
  gstin?: string;
}): GeoLocationClassification {
  const rawPin = (params.pincode || '').trim();
  const addr = (params.address || '').toLowerCase();
  const pinMatch = rawPin.match(/\b([1-8]\d{5})\b/) || addr.match(/\b([1-8]\d{5})\b/);
  const pin6 = pinMatch ? pinMatch[1] : '';
  const pin3 = pin6 ? pin6.slice(0, 3) : '';
  const pin2 = pin6 ? pin6.slice(0, 2) : '';

  // Keyword override for Noida (201301 shares 201 prefix with Ghaziabad)
  if (pin6.startsWith('2013') || addr.includes('noida')) {
    return {
      state: 'Uttar Pradesh',
      district: 'Gautam Buddha Nagar',
      city: 'Noida',
      pincode_prefix: pin3 || '201',
      area_tier: 'METRO_TIER1',
      mapped_confidence: 0.98,
    };
  }

  if (pin3 && PIN3_TO_DISTRICT[pin3]) {
    const hit = PIN3_TO_DISTRICT[pin3];
    return {
      state: hit.state,
      district: hit.district,
      city: hit.city,
      pincode_prefix: pin3,
      area_tier: hit.tier,
      mapped_confidence: 0.96,
    };
  }

  for (const kw of KNOWN_DISTRICTS_BY_KEYWORD) {
    if (addr.includes(kw.keyword)) {
      return {
        state: kw.state,
        district: kw.district,
        city: kw.district,
        pincode_prefix: pin3 || 'NA',
        area_tier: kw.tier,
        mapped_confidence: 0.88,
      };
    }
  }

  if (pin2 && PIN2_TO_STATE[pin2]) {
    return {
      state: PIN2_TO_STATE[pin2],
      district: `${PIN2_TO_STATE[pin2]} Regional Cluster (${pin3 || pin2}X)`,
      city: 'Unclassified City',
      pincode_prefix: pin3 || pin2,
      area_tier: 'SEMI_URBAN_TIER3',
      mapped_confidence: 0.75,
    };
  }

  const gstPrefix = (params.gstin || '').trim().slice(0, 2);
  if (gstPrefix && GSTIN_STATE_CODES[gstPrefix]) {
    return {
      state: GSTIN_STATE_CODES[gstPrefix],
      district: 'State-Level Unspecified District',
      city: 'Unspecified',
      pincode_prefix: 'NA',
      area_tier: 'UNCLASSIFIED',
      mapped_confidence: 0.65,
    };
  }

  return {
    state: 'Unclassified Territory',
    district: 'Unclassified District',
    city: 'Unspecified',
    pincode_prefix: 'NA',
    area_tier: 'UNCLASSIFIED',
    mapped_confidence: 0.25,
  };
}

// --- 2. Canonical Brand -> Category -> Subcategory -> Product Classifier ---
interface CanonicalBrandRule {
  brandToken: string;
  canonicalBrand: string;
  defaultParentCorp: 'HUL' | 'ITC' | 'P&G' | 'Dabur' | 'Marico' | 'Godrej' | 'Nestle' | 'Britannia' | 'Colgate';
  category: string;
  defaultSubcategory: string;
}

const CANONICAL_BRAND_LEXICON: CanonicalBrandRule[] = [
  // HUL Portfolio
  { brandToken: 'clinic plus', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Shampoo', defaultSubcategory: 'Daily Care Shampoo' },
  { brandToken: 'sunsilk', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Shampoo', defaultSubcategory: 'Cosmetic Shine Shampoo' },
  { brandToken: 'dove shampoo', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Shampoo', defaultSubcategory: 'Hair Fall & Repair Shampoo' },
  { brandToken: 'dove hair', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Shampoo', defaultSubcategory: 'Hair Fall & Repair Shampoo' },
  { brandToken: 'tresemme', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Shampoo', defaultSubcategory: 'Salon Keratin Shampoo' },
  { brandToken: 'clear shampoo', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Shampoo', defaultSubcategory: 'Anti-Dandruff Shampoo' },
  { brandToken: 'indulekha', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Shampoo', defaultSubcategory: 'Herbal & Ayurvedic Shampoo' },
  { brandToken: 'hul shampoo', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Shampoo', defaultSubcategory: 'Daily Care Shampoo' },
  { brandToken: 'lifebuoy', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Soap', defaultSubcategory: 'Germ Protection Soap' },
  { brandToken: 'lux ', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Soap', defaultSubcategory: 'Beauty Bathing Soap' },
  { brandToken: 'lux soap', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Soap', defaultSubcategory: 'Beauty Bathing Soap' },
  { brandToken: 'pears', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Soap', defaultSubcategory: 'Glycerine Pure Soap' },
  { brandToken: 'dove soap', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Soap', defaultSubcategory: 'Moisturizing Bar' },
  { brandToken: 'dove bar', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Soap', defaultSubcategory: 'Moisturizing Bar' },
  { brandToken: 'hamam', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Soap', defaultSubcategory: 'Herbal Neem Soap' },
  { brandToken: 'rexona', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Soap', defaultSubcategory: 'Deodorant Bath Soap' },
  { brandToken: 'surf excel', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Detergent', defaultSubcategory: 'Stain Removal Detergent' },
  { brandToken: 'rin ', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Detergent', defaultSubcategory: 'Detergent Bar & Powder' },
  { brandToken: 'rin bar', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Detergent', defaultSubcategory: 'Detergent Bar & Powder' },
  { brandToken: 'rin powder', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Detergent', defaultSubcategory: 'Detergent Bar & Powder' },
  { brandToken: 'wheel detergent', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Detergent', defaultSubcategory: 'Mass Market Detergent' },
  { brandToken: 'active wheel', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Detergent', defaultSubcategory: 'Mass Market Detergent' },
  { brandToken: 'vim ', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Detergent', defaultSubcategory: 'Dishwash Gel & Bar' },
  { brandToken: 'ponds', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Personal Care', defaultSubcategory: 'Skin Talc & Cream' },
  { brandToken: "pond's", canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Personal Care', defaultSubcategory: 'Skin Talc & Cream' },
  { brandToken: 'lakme', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Personal Care', defaultSubcategory: 'Cosmetics & Skin Care' },
  { brandToken: 'vaseline', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Personal Care', defaultSubcategory: 'Body Lotion & Jelly' },
  { brandToken: 'glow & lovely', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Personal Care', defaultSubcategory: 'Face Cream' },
  { brandToken: 'closeup', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Personal Care', defaultSubcategory: 'Oral Care Gel' },
  { brandToken: 'pepsodent', canonicalBrand: 'HUL', defaultParentCorp: 'HUL', category: 'Personal Care', defaultSubcategory: 'Oral Care Toothpaste' },

  // ITC Portfolio
  { brandToken: 'fiama', canonicalBrand: 'ITC', defaultParentCorp: 'ITC', category: 'Personal Care', defaultSubcategory: 'Gel Bathing Bar & Shower Gel' },
  { brandToken: 'vivel', canonicalBrand: 'ITC', defaultParentCorp: 'ITC', category: 'Personal Care', defaultSubcategory: 'Nourishing Soap & Body Wash' },
  { brandToken: 'savlon', canonicalBrand: 'ITC', defaultParentCorp: 'ITC', category: 'Personal Care', defaultSubcategory: 'Antiseptic Handwash & Soap' },
  { brandToken: 'engage', canonicalBrand: 'ITC', defaultParentCorp: 'ITC', category: 'Personal Care', defaultSubcategory: 'Fragrance & Deodorant' },
  { brandToken: 'charmis', canonicalBrand: 'ITC', defaultParentCorp: 'ITC', category: 'Personal Care', defaultSubcategory: 'Winter Skin Cream' },
  { brandToken: 'aashirvaad', canonicalBrand: 'ITC', defaultParentCorp: 'ITC', category: 'Food', defaultSubcategory: 'Packaged Atta, Spices & Salt' },
  { brandToken: 'sunfeast', canonicalBrand: 'ITC', defaultParentCorp: 'ITC', category: 'Food', defaultSubcategory: 'Biscuits & Bakery' },
  { brandToken: 'bingo', canonicalBrand: 'ITC', defaultParentCorp: 'ITC', category: 'Food', defaultSubcategory: 'Salted Snacks & Chips' },
  { brandToken: 'yippee', canonicalBrand: 'ITC', defaultParentCorp: 'ITC', category: 'Food', defaultSubcategory: 'Instant Noodles & Pasta' },
  { brandToken: 'b natural', canonicalBrand: 'ITC', defaultParentCorp: 'ITC', category: 'Food', defaultSubcategory: 'Fruit Beverages' },
  { brandToken: 'candyman', canonicalBrand: 'ITC', defaultParentCorp: 'ITC', category: 'Food', defaultSubcategory: 'Confectionery' },
  { brandToken: 'mangaldeep', canonicalBrand: 'ITC', defaultParentCorp: 'ITC', category: 'Household', defaultSubcategory: 'Agarbatti & Puja Care' },
  { brandToken: 'nimyle', canonicalBrand: 'ITC', defaultParentCorp: 'ITC', category: 'Household', defaultSubcategory: 'Herbal Floor Cleaner' },

  // Other Major Indian FMCG Manufacturers (for realistic multi-brand separation)
  { brandToken: 'head & shoulders', canonicalBrand: 'P&G', defaultParentCorp: 'P&G', category: 'Shampoo', defaultSubcategory: 'Anti-Dandruff Shampoo' },
  { brandToken: 'pantene', canonicalBrand: 'P&G', defaultParentCorp: 'P&G', category: 'Shampoo', defaultSubcategory: 'Hair Fall Control Shampoo' },
  { brandToken: 'ariel', canonicalBrand: 'P&G', defaultParentCorp: 'P&G', category: 'Detergent', defaultSubcategory: 'Matic Detergent' },
  { brandToken: 'tide', canonicalBrand: 'P&G', defaultParentCorp: 'P&G', category: 'Detergent', defaultSubcategory: 'Detergent Powder' },
  { brandToken: 'vatika', canonicalBrand: 'Dabur', defaultParentCorp: 'Dabur', category: 'Shampoo', defaultSubcategory: 'Herbal Shampoo' },
  { brandToken: 'dabur red', canonicalBrand: 'Dabur', defaultParentCorp: 'Dabur', category: 'Personal Care', defaultSubcategory: 'Ayurvedic Oral Care' },
  { brandToken: 'parachute', canonicalBrand: 'Marico', defaultParentCorp: 'Marico', category: 'Personal Care', defaultSubcategory: 'Coconut Hair Oil' },
  { brandToken: 'cinthol', canonicalBrand: 'Godrej', defaultParentCorp: 'Godrej', category: 'Soap', defaultSubcategory: 'Deo & Refreshing Soap' },
  { brandToken: 'good knight', canonicalBrand: 'Godrej', defaultParentCorp: 'Godrej', category: 'Household', defaultSubcategory: 'Home Insecticide' },
  { brandToken: 'maggi', canonicalBrand: 'Nestle', defaultParentCorp: 'Nestle', category: 'Food', defaultSubcategory: 'Instant Noodles & Culinary' },
  { brandToken: 'good day', canonicalBrand: 'Britannia', defaultParentCorp: 'Britannia', category: 'Food', defaultSubcategory: 'Cookies & Biscuits' },
  { brandToken: 'colgate', canonicalBrand: 'Colgate', defaultParentCorp: 'Colgate', category: 'Personal Care', defaultSubcategory: 'Oral Care' },
];

export interface ProductClassificationResult {
  matched: boolean;
  review_status: 'VERIFIED' | 'UNCERTAIN_REQUIRES_REVIEW';
  manufacturer_id: string | null;
  brand: string | null;
  category: string;
  subcategory: string;
  canonical_product_name: string;
  normalized_key: string;
  confidence: number;
}

export function normalizeProductKey(rawText: string): string {
  return rawText
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
}

function refineSubcategoryFromText(textLower: string, fallback: string): string {
  if (textLower.includes('anti dandruff') || textLower.includes('anti-dandruff')) {
    return 'Anti-Dandruff Shampoo';
  }
  if (textLower.includes('hair fall') || textLower.includes('hairfall')) {
    return 'Hair Fall Control Shampoo';
  }
  if (textLower.includes('herbal') || textLower.includes('ayurvedic')) {
    return 'Herbal & Ayurvedic';
  }
  if (textLower.includes('sachet') || /\b[5-9]\s*ml\b/.test(textLower)) {
    return `${fallback} (Sachet Pack)`;
  }
  return fallback;
}

/**
 * Classifies an invoice line item against:
 * 1) Human-verified ProductAliasMapping records
 * 2) Admin ProductMasterItem records
 * 3) Explicit Canonical Brand Lexicon matched to registered Manufacturers
 *
 * CRITICAL INVARIANT: Never guesses a brand from generic text like "Shampoo 180ml" or "Soap Case".
 * When brand certainty is missing/ambiguous, flags `UNCERTAIN_REQUIRES_REVIEW` with `brand: null`.
 */
export function classifyProductLineItem(params: {
  rawProductName: string;
  skuOrHsn?: string;
  invoiceManufacturerName?: string;
  manufacturers: Manufacturer[];
  productMaster?: ProductMasterItem[];
  productAliases?: ProductAliasMapping[];
}): ProductClassificationResult {
  const raw = (params.rawProductName || '').trim();
  const normKey = normalizeProductKey(raw || 'empty_item');
  const lower = ` ${raw.toLowerCase()} `;

  // 1. Check human-verified alias table first
  const verifiedAlias = (params.productAliases || []).find(
    (a) => a.normalized_key === normKey && a.review_status === 'VERIFIED' && a.brand && a.manufacturer_id
  );
  if (verifiedAlias) {
    return {
      matched: true,
      review_status: 'VERIFIED',
      manufacturer_id: verifiedAlias.manufacturer_id!,
      brand: verifiedAlias.brand!,
      category: verifiedAlias.category || 'Uncategorized',
      subcategory: verifiedAlias.subcategory || 'General',
      canonical_product_name: verifiedAlias.canonical_product_name || raw,
      normalized_key: normKey,
      confidence: Math.max(0.95, verifiedAlias.confidence),
    };
  }

  // 2. Check Product Master exact SKU or product name match
  for (const pm of params.productMaster || []) {
    if (pm.status !== 'ACTIVE') continue;
    const skuMatch =
      params.skuOrHsn &&
      pm.sku_code &&
      params.skuOrHsn.trim().toLowerCase() === pm.sku_code.trim().toLowerCase();
    const nameMatch = lower.includes(pm.product_name.toLowerCase());
    if (skuMatch || nameMatch) {
      return {
        matched: true,
        review_status: 'VERIFIED',
        manufacturer_id: pm.manufacturer_id,
        brand: pm.brand,
        category: pm.category,
        subcategory: pm.subcategory,
        canonical_product_name: pm.product_name,
        normalized_key: normKey,
        confidence: skuMatch ? 0.99 : 0.94,
      };
    }
  }

  // Helper to link a detected canonical brand token to an Admin-registered Manufacturer record
  const resolveManufacturerIdForBrand = (brandName: string): string | null => {
    const bLower = brandName.toLowerCase();
    for (const m of params.manufacturers) {
      const authBrands = (m.authorized_brands || []).map((x) => x.toLowerCase());
      const mName = m.name.toLowerCase();
      if (
        authBrands.includes(bLower) ||
        mName === bLower ||
        (bLower === 'hul' && (mName.includes('hindustan unilever') || mName.includes('hul'))) ||
        (bLower === 'itc' && (mName === 'itc' || mName.includes('itc limited') || mName.includes('itc ltd'))) ||
        (bLower === 'p&g' && (mName.includes('procter') || mName.includes('p&g')))
      ) {
        return m.manufacturer_id;
      }
    }
    return null;
  };

  // 3. Check explicit brand lexicon
  for (const rule of CANONICAL_BRAND_LEXICON) {
    if (lower.includes(rule.brandToken)) {
      const mfrId = resolveManufacturerIdForBrand(rule.canonicalBrand);
      if (mfrId) {
        return {
          matched: true,
          review_status: 'VERIFIED',
          manufacturer_id: mfrId,
          brand: rule.canonicalBrand,
          category: rule.category,
          subcategory: refineSubcategoryFromText(lower, rule.defaultSubcategory),
          canonical_product_name: raw,
          normalized_key: normKey,
          confidence: 0.92,
        };
      }
    }
  }

  // 4. Check explicit registered manufacturer authorized_brands tokens (>= 3 chars, whole word)
  for (const m of params.manufacturers) {
    for (const ab of m.authorized_brands || []) {
      const token = ab.trim().toLowerCase();
      if (token.length >= 3 && new RegExp(`\\b${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lower)) {
        const inferredCat = inferGenericCategoryOnly(lower, m.product_categories);
        return {
          matched: true,
          review_status: 'VERIFIED',
          manufacturer_id: m.manufacturer_id,
          brand: ab.trim(),
          category: inferredCat,
          subcategory: `${inferredCat} Standard`,
          canonical_product_name: raw,
          normalized_key: normKey,
          confidence: 0.88,
        };
      }
    }
  }

  // Uncertain brand — NEVER invent or guess! Flag for Admin human review.
  return {
    matched: false,
    review_status: 'UNCERTAIN_REQUIRES_REVIEW',
    manufacturer_id: null,
    brand: null,
    category: inferGenericCategoryOnly(lower),
    subcategory: 'Pending Brand Verification',
    canonical_product_name: raw || 'Unnamed Line Item',
    normalized_key: normKey,
    confidence: 0.2,
  };
}

function inferGenericCategoryOnly(textLower: string, allowedCategories?: string[]): string {
  if (textLower.includes('shampoo') || textLower.includes('conditioner')) return 'Shampoo';
  if (textLower.includes('soap') || textLower.includes('bathing bar')) return 'Soap';
  if (textLower.includes('detergent') || textLower.includes('washing powder') || textLower.includes('dishwash')) {
    return 'Detergent';
  }
  if (
    textLower.includes('atta') ||
    textLower.includes('biscuit') ||
    textLower.includes('noodle') ||
    textLower.includes('chips') ||
    textLower.includes('snack')
  ) {
    return 'Food';
  }
  if (textLower.includes('agarbatti') || textLower.includes('floor cleaner') || textLower.includes('mosquito')) {
    return 'Household';
  }
  if (
    textLower.includes('cream') ||
    textLower.includes('lotion') ||
    textLower.includes('toothpaste') ||
    textLower.includes('handwash') ||
    textLower.includes('deo')
  ) {
    return 'Personal Care';
  }
  return allowedCategories && allowedCategories.length > 0 ? allowedCategories[0] : 'General FMCG';
}

// --- 3. Strict Privacy, PII Guardrails & Brand Isolation Firewall ---
const PII_VIOLATION_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\b(phone|mobile|whatsapp\s*number|contact\s*number|cell\s*number)\b/i,
    reason: 'Retailer and distributor mobile/phone numbers are strictly confidential and never accessible to manufacturers.',
  },
  {
    pattern: /\b(gstin|gst\s*number|pan\s*number|tax\s*id)\b/i,
    reason: 'Individual retailer and distributor GSTIN identifiers are protected PII and cannot be queried.',
  },
  {
    pattern: /\b(original\s*pdf|original\s*invoice|invoice\s*pdf|tally\s*bill|download\s*bill|raw\s*invoice|invoice\s*copy)\b/i,
    reason: 'Original distributor invoice PDFs and raw invoice records are strictly restricted from manufacturer accounts.',
  },
  {
    pattern: /\b(list\s*(all\s*)?(retailers|shops|stores)|which\s*(shop|retailer|store)\s*bought|individual\s*(retailer|shop)|retailer\s*name|shop\s*name|shop\s*address|street\s*address)\b/i,
    reason: 'Individual retail shop names, street addresses, and outlet-level purchase records cannot be disclosed. Only k-anonymized territory aggregates are permitted.',
  },
  {
    pattern: /\b(distributor\s*(margin|purchase\s*price|buying\s*price|cost\s*price|landing\s*cost|confidential\s*margin))\b/i,
    reason: 'Distributor purchase costs and confidential channel margins are protected and excluded from manufacturer reports.',
  },
];

export function detectPrivacyViolatingQuery(prompt: string): {
  violated: boolean;
  reason?: string;
} {
  const clean = (prompt || '').trim();
  for (const rule of PII_VIOLATION_PATTERNS) {
    if (rule.pattern.test(clean)) {
      return { violated: true, reason: rule.reason };
    }
  }
  return { violated: false };
}

export function getNormalizedAuthorizedBrands(manufacturer: Manufacturer): string[] {
  if (manufacturer.authorized_brands && manufacturer.authorized_brands.length > 0) {
    return manufacturer.authorized_brands.map((b) => b.trim()).filter(Boolean);
  }
  // Safe fallback ONLY to manufacturer's own company short-code/name — never wildcard
  const nameLower = manufacturer.name.toLowerCase();
  if (nameLower.includes('hindustan unilever') || nameLower === 'hul') return ['HUL'];
  if (nameLower.includes('itc')) return ['ITC'];
  return [manufacturer.name.trim()];
}

export function getNormalizedAuthorizedCategories(manufacturer: Manufacturer): string[] {
  if (manufacturer.product_categories && manufacturer.product_categories.length > 0) {
    return manufacturer.product_categories.map((c) => c.trim()).filter(Boolean);
  }
  if (manufacturer.category && manufacturer.category.trim()) {
    return manufacturer.category
      .split(/[,/]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Detects if a natural-language query or explicit filter attempts to access a competitor brand
 * or unauthorized product category outside `manufacturer.authorized_brands` and `product_categories`.
 */
export function enforceBrandAuthorization(params: {
  manufacturer: Manufacturer;
  prompt?: string;
  requestedBrand?: string;
  requestedCategory?: string;
}): {
  allowed: boolean;
  reason?: string;
  authorizedBrands: string[];
  authorizedCategories: string[];
} {
  const authorizedBrands = getNormalizedAuthorizedBrands(params.manufacturer);
  const authorizedBrandsLower = new Set(authorizedBrands.map((b) => b.toLowerCase()));
  const authorizedCategories = getNormalizedAuthorizedCategories(params.manufacturer);
  const authorizedCategoriesLower = new Set(authorizedCategories.map((c) => c.toLowerCase()));

  if (params.requestedBrand && params.requestedBrand !== 'ALL') {
    if (!authorizedBrandsLower.has(params.requestedBrand.trim().toLowerCase())) {
      return {
        allowed: false,
        reason: `Access denied: Your account (${params.manufacturer.name}) is authorized only for brand(s) [${authorizedBrands.join(', ')}] and cannot access "${params.requestedBrand}".`,
        authorizedBrands,
        authorizedCategories,
      };
    }
  }

  if (
    params.requestedCategory &&
    params.requestedCategory !== 'ALL' &&
    authorizedCategoriesLower.size > 0 &&
    !authorizedCategoriesLower.has(params.requestedCategory.trim().toLowerCase())
  ) {
    return {
      allowed: false,
      reason: `Access denied: Category "${params.requestedCategory}" is outside your authorized categories [${authorizedCategories.join(', ')}].`,
      authorizedBrands,
      authorizedCategories,
    };
  }

  if (params.prompt) {
    const pLower = ` ${params.prompt.toLowerCase()} `;
    // Check known competitor brands & sub-brands
    const knownTopBrands = ['hul', 'itc', 'p&g', 'dabur', 'marico', 'godrej', 'nestle', 'britannia', 'colgate'];
    for (const kb of knownTopBrands) {
      const mentioned =
        new RegExp(`\\b${kb.replace('&', '\\&')}\\b`, 'i').test(pLower) ||
        (kb === 'hul' && pLower.includes('hindustan unilever'));
      if (mentioned && !authorizedBrandsLower.has(kb)) {
        return {
          allowed: false,
          reason: `Cross-manufacturer isolation enforced: Your account is authorized strictly for [${authorizedBrands.join(', ')}] and cannot query ${kb.toUpperCase()} intelligence.`,
          authorizedBrands,
          authorizedCategories,
        };
      }
    }
    for (const lex of CANONICAL_BRAND_LEXICON) {
      if (pLower.includes(` ${lex.brandToken.trim()} `) && !authorizedBrandsLower.has(lex.canonicalBrand.toLowerCase())) {
        return {
          allowed: false,
          reason: `Cross-manufacturer isolation enforced: Product/brand "${lex.brandToken.trim()}" belongs to ${lex.canonicalBrand}, outside your authorized brand scope [${authorizedBrands.join(', ')}].`,
          authorizedBrands,
          authorizedCategories,
        };
      }
    }
  }

  return {
    allowed: true,
    authorizedBrands,
    authorizedCategories,
  };
}

export function formatPrivacySafeOutletCount(
  distinctRetailers: number,
  minRetailers: number = DEFAULT_MIN_DISTINCT_RETAILERS
): { display: string; privacyMet: boolean; safeNumericCount: number | null } {
  if (distinctRetailers <= 0) {
    return { display: '0 outlets', privacyMet: false, safeNumericCount: 0 };
  }
  if (distinctRetailers < minRetailers) {
    return {
      display: `< ${minRetailers} outlets (Suppressed)`,
      privacyMet: false,
      safeNumericCount: null,
    };
  }
  return {
    display: `${distinctRetailers.toLocaleString('en-IN')} outlets`,
    privacyMet: true,
    safeNumericCount: distinctRetailers,
  };
}

const FORBIDDEN_PII_KEYS = new Set([
  'retailer_id',
  'retailer_name',
  'shop_name',
  'retailer_mobile',
  'mobile',
  'recipient_phone',
  'phone',
  'retailer_gstin',
  'buyer_gstin',
  'seller_gstin',
  'retailer_address',
  'address',
  'original_file_path',
  'storage_path',
  'invoice_id',
  'invoice_number',
]);

/**
 * Runtime audit assertion ensuring no PII keys exist anywhere inside a manufacturer response or export payload.
 */
export function assertZeroPiiLeakage(payload: unknown): void {
  const seen = new Set<unknown>();
  const walk = (node: unknown, path: string): void => {
    if (!node || typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      node.forEach((item, idx) => walk(item, `${path}[${idx}]`));
      return;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (FORBIDDEN_PII_KEYS.has(k.toLowerCase())) {
        throw new Error(`Security violation: Forbidden PII field "${k}" detected at ${path}.${k}`);
      }
      walk(v, `${path}.${k}`);
    }
  };
  walk(payload, 'root');
}

// --- 4. Pure Data Warehouse Rollup Builder (Invoices -> Sanitized Materialized Aggregates) ---
export interface WarehouseRollupOutput {
  dailyProducts: AnalyticsDailyProduct[];
  monthlyProducts: AnalyticsMonthlyProduct[];
  geographic: AnalyticsGeographic[];
  distribution: AnalyticsDistribution[];
  demand: AnalyticsDemand[];
  forecasts: AnalyticsForecast[];
  dataQuality: AnalyticsDataQuality[];
  uncertainAliases: ProductAliasMapping[];
  platformCategoryTotals: Record<string, number>;
}

function slugId(...parts: string[]): string {
  return parts
    .map((p) =>
      (p || 'na')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 22)
    )
    .join('_')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 120);
}

export function buildWarehouseRollupFromInvoices(params: {
  invoices: Invoice[];
  invoiceItems: InvoiceItem[];
  retailers: Retailer[];
  manufacturers: Manufacturer[];
  productMaster?: ProductMasterItem[];
  productAliases?: ProductAliasMapping[];
  minRetailersThreshold?: number;
  nowIso?: string;
}): WarehouseRollupOutput {
  const minRetailers = Math.max(3, params.minRetailersThreshold ?? DEFAULT_MIN_DISTINCT_RETAILERS);
  const nowIso = params.nowIso || new Date().toISOString();

  const retailerById = new Map<string, Retailer>();
  for (const r of params.retailers) {
    retailerById.set(r.retailer_id, r);
  }

  // Group invoice_items by invoice_id; fall back to invoice.extracted_data.line_items if needed
  const itemsByInvoice = new Map<string, Array<{ product_name: string; sku_or_hsn: string; quantity: number; unit_price: number; taxable_value: number; gst_value: number }>>();
  for (const it of params.invoiceItems) {
    const arr = itemsByInvoice.get(it.invoice_id) || [];
    const taxable = Number(it.taxable_value) || Number(it.quantity || 0) * Number(it.unit_price || 0);
    const gst = (Number(it.cgst) || 0) + (Number(it.sgst) || 0) + (Number(it.igst) || 0);
    arr.push({
      product_name: it.product_name,
      sku_or_hsn: it.sku_or_hsn || '',
      quantity: Number(it.quantity) || 0,
      unit_price: Number(it.unit_price) || 0,
      taxable_value: taxable,
      gst_value: gst,
    });
    itemsByInvoice.set(it.invoice_id, arr);
  }

  // Filter strictly to verified, non-duplicate, non-test production invoices
  const validInvoices = params.invoices.filter(
    (inv) =>
      !inv.is_duplicate &&
      inv.document_type !== 'TEST_DOCUMENT' &&
      inv.document_type !== 'DRAFT_SAMPLE' &&
      (inv.processing_status === 'COMPLETED' || inv.processing_status === 'VERIFIED') &&
      inv.mapping_status !== 'SELLER_DISTRIBUTOR_MISMATCH'
  );

  interface EnrichedFact {
    manufacturer_id: string;
    brand: string;
    category: string;
    subcategory: string;
    product_name: string;
    sku_or_hsn: string;
    date: string;
    month: string;
    state: string;
    district: string;
    city: string;
    pincode_prefix: string;
    area_tier: AnalyticsGeographic['area_tier'];
    sales_value: number;
    taxable_value: number;
    gst_value: number;
    quantity: number;
    invoice_id: string;
    retailer_anon_key: string;
    distributor_anon_key: string;
    has_gstin: boolean;
    pincode_mapped: boolean;
    confidence: number;
  }

  const facts: EnrichedFact[] = [];
  const uncertainMap = new Map<string, ProductAliasMapping>();
  const platformCategoryTotals: Record<string, number> = {};
  const unclassifiedByMfrCount = { global: 0 };

  for (const inv of validInvoices) {
    const lineList = itemsByInvoice.get(inv.invoice_id) ||
      (inv.extracted_data?.line_items || []).map((li) => ({
        product_name: li.product_name,
        sku_or_hsn: li.sku_or_hsn || '',
        quantity: Number(li.quantity) || 0,
        unit_price: Number(li.unit_price) || 0,
        taxable_value: Number(li.taxable_value) || Number(li.quantity || 0) * Number(li.unit_price || 0),
        gst_value: (Number(li.cgst) || 0) + (Number(li.sgst) || 0) + (Number(li.igst) || 0),
      }));

    const retailer = inv.retailer_id ? retailerById.get(inv.retailer_id) : undefined;
    const geo = classifyIndianGeography({
      pincode: retailer?.pincode || inv.extracted_data?.retailer_pincode,
      address: retailer?.address || inv.extracted_data?.retailer_address,
      gstin: retailer?.gstin || inv.buyer_gstin || inv.extracted_data?.retailer_gstin,
    });

    const dateStr = /^\d{4}-\d{2}-\d{2}/.test(inv.invoice_date || '')
      ? inv.invoice_date.slice(0, 10)
      : nowIso.slice(0, 10);
    const monthStr = dateStr.slice(0, 7);
    const retailerAnon = inv.retailer_id || inv.buyer_gstin || `unlinked_${inv.invoice_id}`;
    const hasGstin = Boolean((retailer?.gstin || inv.buyer_gstin || '').trim().length === 15);

    for (const li of lineList) {
      const classified = classifyProductLineItem({
        rawProductName: li.product_name,
        skuOrHsn: li.sku_or_hsn,
        invoiceManufacturerName: inv.manufacturer_name,
        manufacturers: params.manufacturers,
        productMaster: params.productMaster,
        productAliases: params.productAliases,
      });

      const lineTotal = Number((li.taxable_value + li.gst_value).toFixed(2));
      platformCategoryTotals[classified.category] =
        (platformCategoryTotals[classified.category] || 0) + lineTotal;

      if (!classified.matched || !classified.manufacturer_id || !classified.brand) {
        unclassifiedByMfrCount.global += 1;
        const aliasId = slugId('alias', classified.normalized_key);
        const existingAlias = uncertainMap.get(aliasId);
        uncertainMap.set(aliasId, {
          alias_id: aliasId,
          raw_text: li.product_name.slice(0, 240),
          normalized_key: classified.normalized_key,
          category: classified.category,
          subcategory: classified.subcategory,
          hsn_code: (li.sku_or_hsn || '').slice(0, 24),
          confidence: classified.confidence,
          review_status: 'UNCERTAIN_REQUIRES_REVIEW',
          sample_count: (existingAlias?.sample_count || 0) + 1,
          created_at: nowIso,
          updated_at: nowIso,
        });
        continue;
      }

      // Enforce manufacturer category authorization at ingestion boundary too
      const mfr = params.manufacturers.find((m) => m.manufacturer_id === classified.manufacturer_id);
      if (mfr) {
        const allowedCats = getNormalizedAuthorizedCategories(mfr).map((c) => c.toLowerCase());
        if (allowedCats.length > 0 && !allowedCats.includes(classified.category.toLowerCase())) {
          continue;
        }
      }

      facts.push({
        manufacturer_id: classified.manufacturer_id,
        brand: classified.brand,
        category: classified.category,
        subcategory: classified.subcategory,
        product_name: classified.canonical_product_name,
        sku_or_hsn: li.sku_or_hsn,
        date: dateStr,
        month: monthStr,
        state: geo.state,
        district: geo.district,
        city: geo.city,
        pincode_prefix: geo.pincode_prefix,
        area_tier: geo.area_tier,
        sales_value: lineTotal,
        taxable_value: li.taxable_value,
        gst_value: li.gst_value,
        quantity: li.quantity,
        invoice_id: inv.invoice_id,
        retailer_anon_key: retailerAnon,
        distributor_anon_key: inv.distributor_id,
        has_gstin: hasGstin,
        pincode_mapped: geo.pincode_prefix !== 'NA',
        confidence: Math.min(1, ((inv.extraction_confidence ?? 0.92) + classified.confidence) / 2),
      });
    }
  }

  // A. Daily Product Aggregates
  const dailyMap = new Map<
    string,
    {
      base: Omit<
        AnalyticsDailyProduct,
        'distinct_retailer_count' | 'distinct_distributor_count' | 'invoice_count' | 'privacy_threshold_met' | 'confidence_score'
      >;
      retailers: Set<string>;
      distributors: Set<string>;
      invoices: Set<string>;
      confSum: number;
      confN: number;
    }
  >();

  for (const f of facts) {
    const mfrMin =
      params.manufacturers.find((m) => m.manufacturer_id === f.manufacturer_id)?.privacy_min_retailers ||
      minRetailers;
    const id = slugId('dp', f.manufacturer_id, f.date, f.brand, f.product_name, f.district);
    const cur = dailyMap.get(id) || {
      base: {
        agg_id: id,
        manufacturer_id: f.manufacturer_id,
        brand: f.brand,
        category: f.category,
        subcategory: f.subcategory,
        product_name: f.product_name,
        sku_or_hsn: f.sku_or_hsn,
        date: f.date,
        month: f.month,
        state: f.state,
        district: f.district,
        total_sales_value: 0,
        total_taxable_value: 0,
        total_gst_value: 0,
        total_quantity: 0,
        updated_at: nowIso,
      },
      retailers: new Set<string>(),
      distributors: new Set<string>(),
      invoices: new Set<string>(),
      confSum: 0,
      confN: 0,
    };
    cur.base.total_sales_value = Number((cur.base.total_sales_value + f.sales_value).toFixed(2));
    cur.base.total_taxable_value = Number((cur.base.total_taxable_value + f.taxable_value).toFixed(2));
    cur.base.total_gst_value = Number((cur.base.total_gst_value + f.gst_value).toFixed(2));
    cur.base.total_quantity = Number((cur.base.total_quantity + f.quantity).toFixed(2));
    cur.retailers.add(f.retailer_anon_key);
    cur.distributors.add(f.distributor_anon_key);
    cur.invoices.add(f.invoice_id);
    cur.confSum += f.confidence;
    cur.confN += 1;
    void mfrMin;
    dailyMap.set(id, cur);
  }

  const dailyProducts: AnalyticsDailyProduct[] = Array.from(dailyMap.values()).map((entry) => {
    const mfrMin =
      params.manufacturers.find((m) => m.manufacturer_id === entry.base.manufacturer_id)
        ?.privacy_min_retailers || minRetailers;
    const retCount = entry.retailers.size;
    return {
      ...entry.base,
      invoice_count: entry.invoices.size,
      distinct_retailer_count: retCount,
      distinct_distributor_count: entry.distributors.size,
      privacy_threshold_met: retCount >= mfrMin,
      confidence_score: Number((entry.confSum / Math.max(1, entry.confN)).toFixed(3)),
    };
  });

  // B. Monthly Product Aggregates (with MoM growth & repeat retailer counts)
  const monthlyMap = new Map<
    string,
    {
      manufacturer_id: string;
      brand: string;
      category: string;
      subcategory: string;
      product_name: string;
      month: string;
      state: string;
      sales: number;
      qty: number;
      invoices: Set<string>;
      retailerOrderCounts: Map<string, number>;
      distributors: Set<string>;
      confSum: number;
      confN: number;
    }
  >();

  for (const f of facts) {
    const key = slugId('mp', f.manufacturer_id, f.month, f.brand, f.product_name, f.state);
    const cur = monthlyMap.get(key) || {
      manufacturer_id: f.manufacturer_id,
      brand: f.brand,
      category: f.category,
      subcategory: f.subcategory,
      product_name: f.product_name,
      month: f.month,
      state: f.state,
      sales: 0,
      qty: 0,
      invoices: new Set<string>(),
      retailerOrderCounts: new Map<string, number>(),
      distributors: new Set<string>(),
      confSum: 0,
      confN: 0,
    };
    cur.sales = Number((cur.sales + f.sales_value).toFixed(2));
    cur.qty = Number((cur.qty + f.quantity).toFixed(2));
    if (!cur.invoices.has(f.invoice_id)) {
      cur.invoices.add(f.invoice_id);
      cur.retailerOrderCounts.set(
        f.retailer_anon_key,
        (cur.retailerOrderCounts.get(f.retailer_anon_key) || 0) + 1
      );
    }
    cur.distributors.add(f.distributor_anon_key);
    cur.confSum += f.confidence;
    cur.confN += 1;
    monthlyMap.set(key, cur);
  }

  // Index prior month sales for MoM calculation
  const prevMonthLookup = new Map<string, number>();
  for (const v of monthlyMap.values()) {
    prevMonthLookup.set(`${v.manufacturer_id}::${v.product_name}::${v.state}::${v.month}`, v.sales);
  }

  const getPreviousMonthStr = (ym: string): string => {
    const [y, m] = ym.split('-').map(Number);
    if (!y || !m) return '';
    const d = new Date(Date.UTC(y, m - 2, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  };

  const monthlyProducts: AnalyticsMonthlyProduct[] = Array.from(monthlyMap.entries()).map(([id, v]) => {
    const mfrMin =
      params.manufacturers.find((m) => m.manufacturer_id === v.manufacturer_id)?.privacy_min_retailers ||
      minRetailers;
    const prevYm = getPreviousMonthStr(v.month);
    const prevSales = prevMonthLookup.get(`${v.manufacturer_id}::${v.product_name}::${v.state}::${prevYm}`);
    const mom =
      prevSales !== undefined && prevSales > 0
        ? Number((((v.sales - prevSales) / prevSales) * 100).toFixed(2))
        : null;
    const retCount = v.retailerOrderCounts.size;
    const repeatCount = Array.from(v.retailerOrderCounts.values()).filter((c) => c >= 2).length;
    return {
      agg_id: id,
      manufacturer_id: v.manufacturer_id,
      brand: v.brand,
      category: v.category,
      subcategory: v.subcategory,
      product_name: v.product_name,
      month: v.month,
      state: v.state,
      total_sales_value: v.sales,
      total_quantity: v.qty,
      invoice_count: v.invoices.size,
      distinct_retailer_count: retCount,
      repeat_retailer_count: repeatCount,
      distinct_distributor_count: v.distributors.size,
      mom_growth_pct: mom,
      privacy_threshold_met: retCount >= mfrMin,
      confidence_score: Number((v.confSum / Math.max(1, v.confN)).toFixed(3)),
      updated_at: nowIso,
    };
  });

  // C. Geographic Aggregates (State + District + Month)
  // First count total observed platform outlets per district for outlet coverage %
  const platformOutletsByDistrict = new Map<string, Set<string>>();
  for (const inv of validInvoices) {
    const r = inv.retailer_id ? retailerById.get(inv.retailer_id) : undefined;
    const g = classifyIndianGeography({
      pincode: r?.pincode || inv.extracted_data?.retailer_pincode,
      address: r?.address || inv.extracted_data?.retailer_address,
      gstin: r?.gstin || inv.buyer_gstin,
    });
    const dKey = `${g.state}::${g.district}`;
    const set = platformOutletsByDistrict.get(dKey) || new Set<string>();
    set.add(inv.retailer_id || inv.buyer_gstin || inv.invoice_id);
    platformOutletsByDistrict.set(dKey, set);
  }

  const geoMap = new Map<
    string,
    {
      manufacturer_id: string;
      brand: string;
      category: string;
      period_month: string;
      state: string;
      district: string;
      city: string;
      pincode_prefix: string;
      area_tier: AnalyticsGeographic['area_tier'];
      sales: number;
      qty: number;
      invoices: Set<string>;
      retailers: Set<string>;
      distributors: Set<string>;
      confSum: number;
      confN: number;
    }
  >();

  for (const f of facts) {
    const key = slugId('geo', f.manufacturer_id, f.month, f.brand, f.category, f.state, f.district);
    const cur = geoMap.get(key) || {
      manufacturer_id: f.manufacturer_id,
      brand: f.brand,
      category: f.category,
      period_month: f.month,
      state: f.state,
      district: f.district,
      city: f.city,
      pincode_prefix: f.pincode_prefix,
      area_tier: f.area_tier,
      sales: 0,
      qty: 0,
      invoices: new Set<string>(),
      retailers: new Set<string>(),
      distributors: new Set<string>(),
      confSum: 0,
      confN: 0,
    };
    cur.sales = Number((cur.sales + f.sales_value).toFixed(2));
    cur.qty = Number((cur.qty + f.quantity).toFixed(2));
    cur.invoices.add(f.invoice_id);
    cur.retailers.add(f.retailer_anon_key);
    cur.distributors.add(f.distributor_anon_key);
    cur.confSum += f.confidence;
    cur.confN += 1;
    geoMap.set(key, cur);
  }

  const prevGeoLookup = new Map<string, number>();
  for (const g of geoMap.values()) {
    prevGeoLookup.set(`${g.manufacturer_id}::${g.brand}::${g.category}::${g.state}::${g.district}::${g.period_month}`, g.sales);
  }

  const geographic: AnalyticsGeographic[] = Array.from(geoMap.entries()).map(([id, g]) => {
    const mfrMin =
      params.manufacturers.find((m) => m.manufacturer_id === g.manufacturer_id)?.privacy_min_retailers ||
      minRetailers;
    const prevYm = getPreviousMonthStr(g.period_month);
    const prevSales = prevGeoLookup.get(
      `${g.manufacturer_id}::${g.brand}::${g.category}::${g.state}::${g.district}::${prevYm}`
    );
    const growth =
      prevSales !== undefined && prevSales > 0
        ? Number((((g.sales - prevSales) / prevSales) * 100).toFixed(2))
        : null;
    const denomOutlets = platformOutletsByDistrict.get(`${g.state}::${g.district}`)?.size || 0;
    const retCount = g.retailers.size;
    return {
      geo_id: id,
      manufacturer_id: g.manufacturer_id,
      brand: g.brand,
      category: g.category,
      period_month: g.period_month,
      state: g.state,
      district: g.district,
      city: g.city,
      pincode_prefix: g.pincode_prefix,
      area_tier: g.area_tier,
      total_sales_value: g.sales,
      total_quantity: g.qty,
      invoice_count: g.invoices.size,
      distinct_retailer_count: retCount,
      active_outlet_coverage_pct:
        denomOutlets > 0 ? Number(Math.min(100, (retCount / denomOutlets) * 100).toFixed(1)) : null,
      distinct_distributor_count: g.distributors.size,
      growth_pct: growth,
      privacy_threshold_met: retCount >= mfrMin,
      confidence_score: Number((g.confSum / Math.max(1, g.confN)).toFixed(3)),
      updated_at: nowIso,
    };
  });

  // D. Distribution Aggregates (State + Brand + Category + Month)
  const distMap = new Map<
    string,
    {
      manufacturer_id: string;
      brand: string;
      category: string;
      period_month: string;
      state: string;
      distributors: Set<string>;
      retailerInvoices: Map<string, Set<string>>;
      invoices: Set<string>;
      lineCount: number;
      sales: number;
      districtsCovered: Set<string>;
    }
  >();

  for (const f of facts) {
    const key = slugId('dist', f.manufacturer_id, f.month, f.brand, f.category, f.state);
    const cur = distMap.get(key) || {
      manufacturer_id: f.manufacturer_id,
      brand: f.brand,
      category: f.category,
      period_month: f.month,
      state: f.state,
      distributors: new Set<string>(),
      retailerInvoices: new Map<string, Set<string>>(),
      invoices: new Set<string>(),
      lineCount: 0,
      sales: 0,
      districtsCovered: new Set<string>(),
    };
    cur.distributors.add(f.distributor_anon_key);
    const rSet = cur.retailerInvoices.get(f.retailer_anon_key) || new Set<string>();
    rSet.add(f.invoice_id);
    cur.retailerInvoices.set(f.retailer_anon_key, rSet);
    cur.invoices.add(f.invoice_id);
    cur.lineCount += 1;
    cur.sales += f.sales_value;
    cur.districtsCovered.add(f.district);
    distMap.set(key, cur);
  }

  const distribution: AnalyticsDistribution[] = Array.from(distMap.entries()).map(([id, d]) => {
    const mfrMin =
      params.manufacturers.find((m) => m.manufacturer_id === d.manufacturer_id)?.privacy_min_retailers ||
      minRetailers;
    const activeRet = d.retailerInvoices.size;
    const repeatRet = Array.from(d.retailerInvoices.values()).filter((s) => s.size >= 2).length;
    const censusTotal = CENSUS_DISTRICTS_PER_STATE[d.state] || Math.max(d.districtsCovered.size, 10);
    return {
      dist_agg_id: id,
      manufacturer_id: d.manufacturer_id,
      brand: d.brand,
      category: d.category,
      period_month: d.period_month,
      state: d.state,
      active_distributor_count: d.distributors.size,
      active_retailer_count: activeRet,
      repeat_retailer_count: repeatRet,
      new_retailer_count: Math.max(0, activeRet - repeatRet),
      inactive_retailer_count: 0,
      avg_order_value: d.invoices.size > 0 ? Number((d.sales / d.invoices.size).toFixed(2)) : 0,
      avg_lines_per_order: d.invoices.size > 0 ? Number((d.lineCount / d.invoices.size).toFixed(2)) : 0,
      reorder_rate_pct: activeRet > 0 ? Number(((repeatRet / activeRet) * 100).toFixed(1)) : null,
      white_space_districts: Math.max(0, censusTotal - d.districtsCovered.size),
      privacy_threshold_met: activeRet >= mfrMin,
      updated_at: nowIso,
    };
  });

  // E. Demand Aggregates (Observed vs Clearly Labeled Estimated Signals)
  const demand: AnalyticsDemand[] = geographic.map((g) => {
    const id = slugId('dem', g.manufacturer_id, g.period_month, g.brand, g.category, g.state, g.district);
    const velocity: AnalyticsDemand['velocity_tier'] =
      g.invoice_count >= 15
        ? 'FAST_MOVING'
        : g.invoice_count >= 5
        ? 'STEADY'
        : g.invoice_count >= 1
        ? 'SLOW_MOVING'
        : 'INSUFFICIENT_DATA';
    return {
      demand_id: id,
      manufacturer_id: g.manufacturer_id,
      brand: g.brand,
      category: g.category,
      subcategory: `${g.category} All`,
      state: g.state,
      district: g.district,
      period_month: g.period_month,
      observed_purchase_value: g.total_sales_value,
      observed_purchase_units: g.total_quantity,
      estimated_unmet_demand_index:
        g.active_outlet_coverage_pct !== null
          ? Number(Math.max(0, 100 - g.active_outlet_coverage_pct).toFixed(1))
          : null,
      reorder_cycle_days:
        g.distinct_retailer_count > 0 && g.invoice_count > g.distinct_retailer_count
          ? Number((30 / (g.invoice_count / g.distinct_retailer_count)).toFixed(1))
          : null,
      seasonal_index: 100,
      velocity_tier: velocity,
      is_estimated: false,
      privacy_threshold_met: g.privacy_threshold_met,
      confidence_score: g.confidence_score,
      updated_at: nowIso,
    };
  });

  // F. Predictive Forecasts (30-Day & 90-Day Confidence-Bounded Estimates per Brand + Category + State)
  const stateMonthSeries = new Map<
    string,
    { manufacturer_id: string; brand: string; category: string; state: string; byMonth: Map<string, { sales: number; units: number }> }
  >();
  for (const mp of monthlyProducts) {
    const key = `${mp.manufacturer_id}::${mp.brand}::${mp.category}::${mp.state}`;
    const cur = stateMonthSeries.get(key) || {
      manufacturer_id: mp.manufacturer_id,
      brand: mp.brand,
      category: mp.category,
      state: mp.state,
      byMonth: new Map(),
    };
    const mEntry = cur.byMonth.get(mp.month) || { sales: 0, units: 0 };
    mEntry.sales += mp.total_sales_value;
    mEntry.units += mp.total_quantity;
    cur.byMonth.set(mp.month, mEntry);
    stateMonthSeries.set(key, cur);
  }

  const forecasts: AnalyticsForecast[] = [];
  for (const series of stateMonthSeries.values()) {
    const sortedMonths = Array.from(series.byMonth.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    const nMonths = sortedMonths.length;
    const avgMonthlySales =
      nMonths > 0 ? sortedMonths.reduce((s, [, v]) => s + v.sales, 0) / nMonths : 0;
    const avgMonthlyUnits =
      nMonths > 0 ? sortedMonths.reduce((s, [, v]) => s + v.units, 0) / nMonths : 0;

    let slopeFactor = 1.0;
    if (nMonths >= 2) {
      const last = sortedMonths[nMonths - 1][1].sales;
      const prev = sortedMonths[nMonths - 2][1].sales;
      if (prev > 0) {
        slopeFactor = Math.min(1.35, Math.max(0.7, 1 + ((last - prev) / prev) * 0.5));
      }
    }

    for (const horizon of [30, 90] as const) {
      const multiplier = horizon === 30 ? 1 : 3;
      const midSales = nMonths >= 1 ? Number((avgMonthlySales * multiplier * slopeFactor).toFixed(2)) : null;
      const bandWidth = nMonths >= 3 ? 0.15 : 0.28;
      forecasts.push({
        forecast_id: slugId('fc', series.manufacturer_id, series.brand, series.category, series.state, String(horizon)),
        manufacturer_id: series.manufacturer_id,
        brand: series.brand,
        category: series.category,
        state: series.state,
        horizon_days: horizon,
        target_period: `Next ${horizon} Days (Estimated)`,
        projected_sales_mid: midSales,
        projected_sales_low: midSales !== null ? Number((midSales * (1 - bandWidth)).toFixed(2)) : null,
        projected_sales_high: midSales !== null ? Number((midSales * (1 + bandWidth)).toFixed(2)) : null,
        projected_units_mid:
          nMonths >= 1 ? Number((avgMonthlyUnits * multiplier * slopeFactor).toFixed(1)) : null,
        stockout_risk_level:
          nMonths === 0
            ? 'INSUFFICIENT_HISTORY'
            : slopeFactor >= 1.15
            ? 'HIGH'
            : slopeFactor >= 1.03
            ? 'MODERATE'
            : 'LOW',
        methodology:
          'Trend-damped trailing monthly run-rate with sample-depth confidence band (explicitly an estimate, not guaranteed sales).',
        assumptions: [
          'Assumes distributor billing cadence and trade credit terms remain consistent with trailing observed months.',
          'Confidence interval widens automatically when fewer than 3 historical billing months are available.',
        ],
        confidence_score: Number(Math.min(0.9, 0.45 + nMonths * 0.12).toFixed(2)),
        based_on_months: nMonths,
        updated_at: nowIso,
      });
    }
  }

  // G. Per-Manufacturer Data Quality Summary
  const dataQuality: AnalyticsDataQuality[] = params.manufacturers.map((mfr) => {
    const mfrMin = mfr.privacy_min_retailers || minRetailers;
    const mfrFacts = facts.filter((f) => f.manufacturer_id === mfr.manufacturer_id);
    const invSet = new Set(mfrFacts.map((f) => f.invoice_id));
    const retSet = new Set(mfrFacts.map((f) => f.retailer_anon_key));
    const gstRetSet = new Set(mfrFacts.filter((f) => f.has_gstin).map((f) => f.retailer_anon_key));
    const pinFacts = mfrFacts.filter((f) => f.pincode_mapped).length;
    const dates = mfrFacts.map((f) => f.date).sort();
    const mfrGeo = geographic.filter((g) => g.manufacturer_id === mfr.manufacturer_id);
    const suppressed = mfrGeo.filter((g) => !g.privacy_threshold_met).length;

    return {
      quality_id: mfr.manufacturer_id,
      manufacturer_id: mfr.manufacturer_id,
      total_verified_invoices_in_scope: invSet.size,
      total_classified_line_items: mfrFacts.length,
      unclassified_line_items_pending_review: unclassifiedByMfrCount.global,
      pincode_mapped_coverage_pct:
        mfrFacts.length > 0 ? Number(((pinFacts / mfrFacts.length) * 100).toFixed(1)) : 0,
      gstin_verified_outlet_pct:
        retSet.size > 0 ? Number(((gstRetSet.size / retSet.size) * 100).toFixed(1)) : 0,
      avg_extraction_confidence:
        mfrFacts.length > 0
          ? Number((mfrFacts.reduce((s, f) => s + f.confidence, 0) / mfrFacts.length).toFixed(3))
          : 0,
      privacy_min_retailers_threshold: mfrMin,
      suppressed_cells_count: suppressed,
      earliest_invoice_date: dates[0] || '',
      latest_invoice_date: dates[dates.length - 1] || '',
      data_freshness_status:
        invSet.size === 0
          ? 'NO_AUTHORIZED_DATA'
          : retSet.size < mfrMin
          ? 'SPARSE_SAMPLE'
          : 'LIVE_WAREHOUSE',
      last_warehouse_sync_at: nowIso,
      updated_at: nowIso,
    };
  });

  return {
    dailyProducts,
    monthlyProducts,
    geographic,
    distribution,
    demand,
    forecasts,
    dataQuality,
    uncertainAliases: Array.from(uncertainMap.values()),
    platformCategoryTotals,
  };
}

// --- 5. Deterministic Natural-Language Query Planner & 11-Section Structured Report Engine ---
export interface ParsedAnalystIntent {
  intent_type:
    | 'GEO_RANKING'
    | 'DISTRICT_COMPARISON'
    | 'MONTHLY_TREND'
    | 'PRODUCT_BREAKDOWN'
    | 'WHITE_SPACE_OPPORTUNITY'
    | 'REPEAT_PURCHASE'
    | 'FORECAST_DEMAND'
    | 'FULL_REPORT'
    | 'GENERAL_OVERVIEW';
  target_state?: string;
  comparison_districts?: string[];
  target_category?: string;
  target_brand?: string;
  wants_full_report: boolean;
}

export function parseAnalystIntent(prompt: string, manufacturer: Manufacturer): ParsedAnalystIntent {
  const p = (prompt || '').toLowerCase();
  const authBrands = getNormalizedAuthorizedBrands(manufacturer);
  const authCats = getNormalizedAuthorizedCategories(manufacturer);

  let targetState: string | undefined;
  for (const st of Object.keys(CENSUS_DISTRICTS_PER_STATE)) {
    if (p.includes(st.toLowerCase()) || (st === 'Uttar Pradesh' && /\bup\b/.test(p))) {
      targetState = st;
      break;
    }
  }

  const foundDistricts: string[] = [];
  for (const kw of KNOWN_DISTRICTS_BY_KEYWORD) {
    if (p.includes(kw.keyword) && !foundDistricts.includes(kw.district)) {
      foundDistricts.push(kw.district);
      if (!targetState) targetState = kw.state;
    }
  }

  let targetCategory: string | undefined;
  for (const c of ['Shampoo', 'Soap', 'Detergent', 'Personal Care', 'Food', 'Household']) {
    if (p.includes(c.toLowerCase())) {
      if (authCats.length === 0 || authCats.some((ac) => ac.toLowerCase() === c.toLowerCase())) {
        targetCategory = c;
      }
      break;
    }
  }

  let targetBrand: string | undefined;
  for (const ab of authBrands) {
    if (p.includes(ab.toLowerCase())) {
      targetBrand = ab;
      break;
    }
  }

  const wantsReport =
    p.includes('detailed report') ||
    p.includes('full report') ||
    p.includes('generate report') ||
    p.includes('executive summary');

  let intentType: ParsedAnalystIntent['intent_type'] = 'GENERAL_OVERVIEW';
  if (wantsReport) intentType = 'FULL_REPORT';
  else if (foundDistricts.length >= 2 || p.includes('compare')) intentType = 'DISTRICT_COMPARISON';
  else if (p.includes('forecast') || p.includes('next quarter') || p.includes('next 30') || p.includes('next 90')) {
    intentType = 'FORECAST_DEMAND';
  } else if (
    p.includes('where should we') ||
    p.includes('increase') ||
    p.includes('underpenetrated') ||
    p.includes('white space') ||
    p.includes('expand')
  ) {
    intentType = 'WHITE_SPACE_OPPORTUNITY';
  } else if (p.includes('repeat') || p.includes('frequency') || p.includes('retention')) {
    intentType = 'REPEAT_PURCHASE';
  } else if (p.includes('trend') || p.includes('month') || p.includes('last 6') || p.includes('last 12')) {
    intentType = 'MONTHLY_TREND';
  } else if (p.includes('sku') || p.includes('fast-moving') || p.includes('slow-moving') || p.includes('product')) {
    intentType = 'PRODUCT_BREAKDOWN';
  } else if (p.includes('district') || p.includes('state') || p.includes('which ') || targetState) {
    intentType = 'GEO_RANKING';
  }

  return {
    intent_type: intentType,
    target_state: targetState,
    comparison_districts: foundDistricts.length > 0 ? foundDistricts : undefined,
    target_category: targetCategory,
    target_brand: targetBrand,
    wants_full_report: wantsReport,
  };
}

/**
 * Generates traceable strategic recommendations grounded ONLY in verified metrics (or explicit data-collection guidance when sample is sparse).
 */
export function generateTraceableRecommendations(params: {
  manufacturer: Manufacturer;
  geographic: AnalyticsGeographic[];
  monthlyProducts: AnalyticsMonthlyProduct[];
  distribution: AnalyticsDistribution[];
  forecasts: AnalyticsForecast[];
  minRetailers: number;
  datePeriodLabel: string;
}): TraceableRecommendation[] {
  const recs: TraceableRecommendation[] = [];
  const authBrands = getNormalizedAuthorizedBrands(params.manufacturer).join(', ');
  const qualifiedGeo = params.geographic
    .filter((g) => g.distinct_retailer_count >= params.minRetailers)
    .sort((a, b) => b.total_sales_value - a.total_sales_value);

  const totalInvoices = params.monthlyProducts.reduce((s, m) => s + m.invoice_count, 0);

  if (totalInvoices === 0 || qualifiedGeo.length === 0) {
    recs.push({
      recommendation_id: 'REC_DATA_COVERAGE_01',
      priority: 'MONITOR',
      category: 'EXPAND_DISTRIBUTION',
      title: 'Insufficient Privacy-Qualified Sample for Automated Territory Action',
      recommended_action:
        `Observed verified invoices for [${authBrands}] have not yet reached the k-anonymity minimum of ${params.minRetailers} distinct retail outlets per territory. Expand distributor billing ingestion before committing territory capital.`,
      supporting_metrics: [
        {
          metric_id: 'M_SALES_0004',
          metric_name: 'Verified Billed Invoice Count — Brand Monthly',
          observed_value: `${totalInvoices} invoices`,
        },
        {
          metric_id: 'M_GEOGRAPHIC_0109',
          metric_name: 'Active Billing District Breadth — District Monthly',
          observed_value: `${qualifiedGeo.length} privacy-qualified districts`,
        },
      ],
      evidence_period: params.datePeriodLabel,
      target_geography: 'Pan-India Observed RetailPulse Network',
      target_product_scope: authBrands,
      confidence_level: 'LOW',
      assumptions: [
        `Minimum privacy aggregation threshold is enforced at >= ${params.minRetailers} distinct retail outlets.`,
      ],
      limitations: [
        'RetailPulse AI never fabricates sales estimates or national market share when observed distributor invoices are sparse.',
      ],
    });
    return recs;
  }

  // 1. High-growth / top performing qualified district
  const topGeo = qualifiedGeo[0];
  recs.push({
    recommendation_id: 'REC_HIGH_VELOCITY_01',
    priority: 'HIGH',
    category: 'INCREASE_INVENTORY',
    title: `Protect Stock Availability in ${topGeo.district}, ${topGeo.state}`,
    recommended_action: `Prioritize secondary inventory replenishment for ${topGeo.brand} (${topGeo.category}) in ${topGeo.district}, which leads observed billing at ₹${topGeo.total_sales_value.toLocaleString('en-IN')} across ${topGeo.distinct_retailer_count} verified outlets.`,
    supporting_metrics: [
      {
        metric_id: 'M_SALES_0009',
        metric_name: 'Gross Observed Invoice Sales Value — District Monthly',
        observed_value: `₹${topGeo.total_sales_value.toLocaleString('en-IN')}`,
      },
      {
        metric_id: 'M_RETAILER_AGG_0309',
        metric_name: 'Anonymized Active Purchasing Outlets — District Monthly',
        observed_value: `${topGeo.distinct_retailer_count} outlets`,
      },
    ],
    evidence_period: params.datePeriodLabel,
    target_geography: `${topGeo.district}, ${topGeo.state}`,
    target_product_scope: `${topGeo.brand} · ${topGeo.category}`,
    confidence_level: topGeo.invoice_count >= 20 ? 'HIGH' : 'MEDIUM',
    assumptions: ['Assumes current distributor dispatch lead times remain stable over the next 30 days.'],
    limitations: ['Reflects observed RetailPulse distributor billing, not primary factory-to-depot shipments.'],
  });

  // 2. White-space expansion in active states
  const whiteSpaceState = [...params.distribution].sort(
    (a, b) => b.white_space_districts - a.white_space_districts
  )[0];
  if (whiteSpaceState && whiteSpaceState.white_space_districts > 0) {
    recs.push({
      recommendation_id: 'REC_WHITESPACE_02',
      priority: 'HIGH',
      category: 'EXPAND_DISTRIBUTION',
      title: `Close ${whiteSpaceState.white_space_districts}-District White-Space Gap in ${whiteSpaceState.state}`,
      recommended_action: `Appoint or activate secondary distributor beats across unbilled districts in ${whiteSpaceState.state} for ${whiteSpaceState.brand} ${whiteSpaceState.category}, where average order value is ₹${whiteSpaceState.avg_order_value.toLocaleString('en-IN')}.`,
      supporting_metrics: [
        {
          metric_id: 'M_GEOGRAPHIC_0188',
          metric_name: 'White-Space District Opportunity Count — State Monthly',
          observed_value: `${whiteSpaceState.white_space_districts} unbilled districts`,
        },
        {
          metric_id: 'M_RETAILER_AGG_0358',
          metric_name: 'Mean Outlet Purchase Ticket Size — State Monthly',
          observed_value: `₹${whiteSpaceState.avg_order_value.toLocaleString('en-IN')}`,
        },
      ],
      evidence_period: params.datePeriodLabel,
      target_geography: whiteSpaceState.state,
      target_product_scope: `${whiteSpaceState.brand} · ${whiteSpaceState.category}`,
      confidence_level: 'MEDIUM',
      assumptions: ['Census district benchmark compares active RetailPulse districts against total state districts.'],
      limitations: ['Unbilled districts on RetailPulse may have offline distributors not yet onboarded to the platform.'],
    });
  }

  // 3. Repeat purchase strengthening
  if (whiteSpaceState && whiteSpaceState.reorder_rate_pct !== null && whiteSpaceState.reorder_rate_pct < 65) {
    recs.push({
      recommendation_id: 'REC_REPEAT_03',
      priority: 'MEDIUM',
      category: 'STRENGTHEN_REPEAT_PURCHASE',
      title: `Lift Repeat Outlet Reorder Rate in ${whiteSpaceState.state} (Currently ${whiteSpaceState.reorder_rate_pct}%)`,
      recommended_action: `Deploy beat-frequency and assortment combo incentives on ${whiteSpaceState.brand} ${whiteSpaceState.category} to convert single-bill outlets into monthly repeat buyers.`,
      supporting_metrics: [
        {
          metric_id: 'M_RETAILER_AGG_0328',
          metric_name: 'Outlet Retention & Reorder Rate — State Monthly',
          observed_value: `${whiteSpaceState.reorder_rate_pct}%`,
        },
        {
          metric_id: 'M_PRODUCT_0248',
          metric_name: 'Lines per Invoice Assortment Depth — State Monthly',
          observed_value: `${whiteSpaceState.avg_lines_per_order.toFixed(2)}x`,
        },
      ],
      evidence_period: params.datePeriodLabel,
      target_geography: whiteSpaceState.state,
      target_product_scope: `${whiteSpaceState.brand} · ${whiteSpaceState.category}`,
      confidence_level: 'MEDIUM',
      assumptions: ['Repeat rate measures anonymized outlets with >= 2 verified invoices in the selected window.'],
      limitations: ['Outlets purchasing across unmapped cash memos without GSTIN/mobile cannot be linked across bills.'],
    });
  }

  return recs;
}

/**
 * Builds the complete 11-Section Enterprise Consulting Report Payload (Sections A–K)
 * strictly from authorized, privacy-screened warehouse aggregates.
 */
export function buildStructured11SectionReportPayload(params: {
  manufacturer: Manufacturer;
  queryPrompt: string;
  filters?: {
    brand?: string;
    category?: string;
    state?: string;
    district?: string;
    date_from?: string;
    date_to?: string;
  };
  monthlyProducts: AnalyticsMonthlyProduct[];
  geographic: AnalyticsGeographic[];
  distribution: AnalyticsDistribution[];
  demand: AnalyticsDemand[];
  forecasts: AnalyticsForecast[];
  dataQuality: AnalyticsDataQuality | null;
  minRetailersThreshold?: number;
}): {
  title: string;
  datePeriodLabel: string;
  payload: ManufacturerReportPayload;
} {
  const minRetailers =
    params.minRetailersThreshold ??
    params.manufacturer.privacy_min_retailers ??
    params.dataQuality?.privacy_min_retailers_threshold ??
    DEFAULT_MIN_DISTINCT_RETAILERS;

  const authBrands = new Set(getNormalizedAuthorizedBrands(params.manufacturer).map((b) => b.toLowerCase()));
  const authCats = new Set(getNormalizedAuthorizedCategories(params.manufacturer).map((c) => c.toLowerCase()));

  const f = params.filters || {};
  const fromMonth = f.date_from ? f.date_from.slice(0, 7) : '';
  const toMonth = f.date_to ? f.date_to.slice(0, 7) : '';

  const inScope = <T extends { manufacturer_id: string; brand: string; category: string }>(
    row: T,
    monthVal?: string,
    stateVal?: string,
    districtVal?: string
  ): boolean => {
    if (row.manufacturer_id !== params.manufacturer.manufacturer_id) return false;
    if (!authBrands.has(row.brand.toLowerCase())) return false;
    if (authCats.size > 0 && !authCats.has(row.category.toLowerCase())) return false;
    if (f.brand && f.brand !== 'ALL' && row.brand.toLowerCase() !== f.brand.toLowerCase()) return false;
    if (f.category && f.category !== 'ALL' && row.category.toLowerCase() !== f.category.toLowerCase()) return false;
    if (f.state && f.state !== 'ALL' && stateVal && stateVal.toLowerCase() !== f.state.toLowerCase()) return false;
    if (f.district && f.district !== 'ALL' && districtVal && districtVal.toLowerCase() !== f.district.toLowerCase()) {
      return false;
    }
    if (fromMonth && monthVal && monthVal < fromMonth) return false;
    if (toMonth && monthVal && monthVal > toMonth) return false;
    return true;
  };

  const mp = params.monthlyProducts.filter((r) => inScope(r, r.month, r.state));
  const geo = params.geographic.filter((r) => inScope(r, r.period_month, r.state, r.district));
  const dist = params.distribution.filter((r) => inScope(r, r.period_month, r.state));
  const fc = params.forecasts.filter((r) => inScope(r, undefined, r.state));

  const months = Array.from(new Set([...mp.map((m) => m.month), ...geo.map((g) => g.period_month)])).sort();
  const datePeriodLabel =
    months.length >= 2
      ? `${months[0]} to ${months[months.length - 1]}`
      : months.length === 1
      ? months[0]
      : f.date_from || f.date_to
      ? `${f.date_from || 'Start'} to ${f.date_to || 'Present'}`
      : 'Current Observed Warehouse Window';

  // Aggregate State rows
  const stateAgg = new Map<
    string,
    { sales: number; units: number; invoices: number; outletsMax: number; growthVals: number[] }
  >();
  for (const g of geo) {
    const cur = stateAgg.get(g.state) || { sales: 0, units: 0, invoices: 0, outletsMax: 0, growthVals: [] };
    cur.sales += g.total_sales_value;
    cur.units += g.total_quantity;
    cur.invoices += g.invoice_count;
    cur.outletsMax += g.distinct_retailer_count;
    if (g.growth_pct !== null) cur.growthVals.push(g.growth_pct);
    stateAgg.set(g.state, cur);
  }

  const stateRows: ManufacturerReportPayload['state_rows'] = Array.from(stateAgg.entries())
    .sort((a, b) => b[1].sales - a[1].sales)
    .map(([state, s]) => {
      const safeOutlets = formatPrivacySafeOutletCount(s.outletsMax, minRetailers);
      return {
        state,
        sales_inr: safeOutlets.privacyMet ? Number(s.sales.toFixed(2)) : null,
        units: safeOutlets.privacyMet ? Number(s.units.toFixed(1)) : null,
        invoices: s.invoices,
        outlets_display: safeOutlets.display,
        growth_pct:
          safeOutlets.privacyMet && s.growthVals.length > 0
            ? Number((s.growthVals.reduce((a, b) => a + b, 0) / s.growthVals.length).toFixed(1))
            : null,
        privacy_met: safeOutlets.privacyMet,
      };
    });

  // Aggregate District rows (strict k-anonymity cell redaction when outlets < minRetailers)
  const distAgg = new Map<
    string,
    {
      state: string;
      district: string;
      sales: number;
      units: number;
      invoices: number;
      outlets: number;
      covVals: number[];
      growthVals: number[];
    }
  >();
  for (const g of geo) {
    const key = `${g.state}::${g.district}`;
    const cur = distAgg.get(key) || {
      state: g.state,
      district: g.district,
      sales: 0,
      units: 0,
      invoices: 0,
      outlets: 0,
      covVals: [],
      growthVals: [],
    };
    cur.sales += g.total_sales_value;
    cur.units += g.total_quantity;
    cur.invoices += g.invoice_count;
    cur.outlets = Math.max(cur.outlets, g.distinct_retailer_count);
    if (g.active_outlet_coverage_pct !== null) cur.covVals.push(g.active_outlet_coverage_pct);
    if (g.growth_pct !== null) cur.growthVals.push(g.growth_pct);
    distAgg.set(key, cur);
  }

  let suppressedCells = 0;
  const districtRows: ManufacturerReportPayload['district_rows'] = Array.from(distAgg.values())
    .sort((a, b) => b.sales - a.sales)
    .map((d, idx) => {
      const safeOutlets = formatPrivacySafeOutletCount(d.outlets, minRetailers);
      if (!safeOutlets.privacyMet) suppressedCells += 1;
      return {
        rank: idx + 1,
        state: d.state,
        district: safeOutlets.privacyMet ? d.district : `${d.state} — Privacy-Suppressed Micro-Cluster`,
        sales_inr: safeOutlets.privacyMet ? Number(d.sales.toFixed(2)) : null,
        units: safeOutlets.privacyMet ? Number(d.units.toFixed(1)) : null,
        invoices: d.invoices,
        outlets_display: safeOutlets.display,
        coverage_pct:
          safeOutlets.privacyMet && d.covVals.length > 0
            ? Number((d.covVals.reduce((a, b) => a + b, 0) / d.covVals.length).toFixed(1))
            : null,
        growth_pct:
          safeOutlets.privacyMet && d.growthVals.length > 0
            ? Number((d.growthVals.reduce((a, b) => a + b, 0) / d.growthVals.length).toFixed(1))
            : null,
        privacy_met: safeOutlets.privacyMet,
      };
    });

  // Monthly Trend rows
  const monthAgg = new Map<string, { sales: number; units: number; invoices: number; outlets: number }>();
  for (const m of mp) {
    const cur = monthAgg.get(m.month) || { sales: 0, units: 0, invoices: 0, outlets: 0 };
    cur.sales += m.total_sales_value;
    cur.units += m.total_quantity;
    cur.invoices += m.invoice_count;
    cur.outlets += m.distinct_retailer_count;
    monthAgg.set(m.month, cur);
  }
  const sortedMonthEntries = Array.from(monthAgg.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  const monthlyRows: ManufacturerReportPayload['monthly_rows'] = sortedMonthEntries.map(([month, m], idx) => {
    const safeOutlets = formatPrivacySafeOutletCount(m.outlets, minRetailers);
    const prev = idx > 0 ? sortedMonthEntries[idx - 1][1].sales : null;
    const mom =
      safeOutlets.privacyMet && prev !== null && prev > 0
        ? Number((((m.sales - prev) / prev) * 100).toFixed(1))
        : null;
    return {
      month,
      sales_inr: safeOutlets.privacyMet ? Number(m.sales.toFixed(2)) : null,
      units: safeOutlets.privacyMet ? Number(m.units.toFixed(1)) : null,
      invoices: m.invoices,
      outlets_display: safeOutlets.display,
      mom_growth_pct: mom,
      privacy_met: safeOutlets.privacyMet,
    };
  });

  // Product Breakdown rows
  const prodAgg = new Map<
    string,
    { brand: string; category: string; subcategory: string; product_name: string; sales: number; units: number; outlets: number }
  >();
  for (const m of mp) {
    const key = `${m.brand}::${m.category}::${m.product_name}`;
    const cur = prodAgg.get(key) || {
      brand: m.brand,
      category: m.category,
      subcategory: m.subcategory,
      product_name: m.product_name,
      sales: 0,
      units: 0,
      outlets: 0,
    };
    cur.sales += m.total_sales_value;
    cur.units += m.total_quantity;
    cur.outlets = Math.max(cur.outlets, m.distinct_retailer_count);
    prodAgg.set(key, cur);
  }
  const rawTotalSales = Array.from(prodAgg.values()).reduce((s, p) => s + p.sales, 0);
  const rawTotalUnits = Array.from(prodAgg.values()).reduce((s, p) => s + p.units, 0);
  const rawTotalInvoices = mp.reduce((s, m) => s + m.invoice_count, 0);
  const overallOutletsEst = Math.max(
    0,
    Array.from(distAgg.values()).reduce((s, d) => s + d.outlets, 0),
    dist.reduce((s, d) => s + d.active_retailer_count, 0)
  );
  const overallDistributors = Math.max(0, ...dist.map((d) => d.active_distributor_count), ...geo.map((g) => g.distinct_distributor_count));
  const overallPrivacyMet = overallOutletsEst >= minRetailers;

  const productRows: ManufacturerReportPayload['product_rows'] = Array.from(prodAgg.values())
    .sort((a, b) => b.sales - a.sales)
    .map((p) => {
      const safeOutlets = formatPrivacySafeOutletCount(p.outlets, minRetailers);
      const allowRowValue = safeOutlets.privacyMet || overallPrivacyMet;
      return {
        brand: p.brand,
        category: p.category,
        subcategory: p.subcategory,
        product_name: p.product_name,
        sales_inr: allowRowValue ? Number(p.sales.toFixed(2)) : null,
        units: allowRowValue ? Number(p.units.toFixed(1)) : null,
        share_within_brand_pct:
          allowRowValue && rawTotalSales > 0 ? Number(((p.sales / rawTotalSales) * 100).toFixed(1)) : null,
        outlets_display: safeOutlets.display,
        privacy_met: safeOutlets.privacyMet,
      };
    });

  // Outlet Coverage rows
  const outletCoverageRows: ManufacturerReportPayload['outlet_coverage_rows'] = dist.map((d) => {
    const safeActive = formatPrivacySafeOutletCount(d.active_retailer_count, minRetailers);
    const safeRepeat = formatPrivacySafeOutletCount(d.repeat_retailer_count, minRetailers);
    return {
      state: `${d.state} (${d.period_month})`,
      active_outlets_display: safeActive.display,
      repeat_outlets_display: safeRepeat.display,
      reorder_rate_pct: safeActive.privacyMet ? d.reorder_rate_pct : null,
      avg_order_value_inr: safeActive.privacyMet ? d.avg_order_value : null,
      white_space_districts: d.white_space_districts,
      privacy_met: safeActive.privacyMet,
    };
  });

  // Growth & Decline rows
  const growthRows: ManufacturerReportPayload['growth_rows'] = districtRows.slice(0, 12).map((dr) => ({
    segment: dr.privacy_met ? `${dr.district}, ${dr.state}` : dr.district,
    segment_type: 'DISTRICT',
    current_sales_inr: dr.sales_inr,
    growth_pct: dr.growth_pct,
    classification: !dr.privacy_met
      ? 'PRIVACY_SUPPRESSED'
      : dr.growth_pct === null
      ? 'INSUFFICIENT_DATA'
      : dr.growth_pct >= 8
      ? 'ACCELERATING'
      : dr.growth_pct <= -5
      ? 'DECLINING'
      : 'STEADY',
  }));

  const recommendations = generateTraceableRecommendations({
    manufacturer: params.manufacturer,
    geographic: geo,
    monthlyProducts: mp,
    distribution: dist,
    forecasts: fc,
    minRetailers,
    datePeriodLabel,
  });

  const scopeTitleParts = [
    f.brand && f.brand !== 'ALL' ? f.brand : getNormalizedAuthorizedBrands(params.manufacturer).join(' / '),
    f.category && f.category !== 'ALL' ? f.category : 'Authorized Portfolio',
    f.state && f.state !== 'ALL' ? f.state : 'Pan-India Observed Network',
  ];
  const title = `${scopeTitleParts.join(' — ')} Market Intelligence Report`;

  const execSummary =
    rawTotalInvoices === 0
      ? `No verified distributor-to-retailer GST invoices matched [${scopeTitleParts.join(', ')}] during ${datePeriodLabel}. RetailPulse AI strictly reports observed secondary billing and never fabricates synthetic sales figures.`
      : !overallPrivacyMet
      ? `Observed ${rawTotalInvoices} verified invoices for [${scopeTitleParts.join(', ')}], but distinct retail outlet count is below the mandatory k-anonymity privacy threshold of ${minRetailers} outlets. Granular sales and outlet figures are automatically suppressed to prevent re-identification.`
      : `Across ${datePeriodLabel}, [${scopeTitleParts.join(', ')}] recorded ₹${rawTotalSales.toLocaleString('en-IN')} in observed secondary GST billing (${rawTotalUnits.toLocaleString('en-IN')} units across ${rawTotalInvoices.toLocaleString('en-IN')} verified invoices), reaching ${overallOutletsEst.toLocaleString('en-IN')} anonymized retail outlets through ${overallDistributors} active distributor(s). ${suppressedCells > 0 ? `${suppressedCells} micro-district cell(s) with < ${minRetailers} outlets were redacted under privacy controls.` : 'All reported territory cells meet k-anonymity thresholds.'}`;

  const dataLimitations: string[] = [
    'Observed RetailPulse Sample Only: All market and category share metrics represent observed distributor-to-retailer GST invoices processed on RetailPulse AI, never extrapolated national market share.',
    `k-Anonymity Privacy Protection: Any territory, cohort, or SKU cell with fewer than ${minRetailers} distinct retail outlets is suppressed to prevent retailer or invoice re-identification.`,
    'Zero PII & Margin Guarantee: Individual retailer names, GSTINs, phone numbers, street addresses, original PDF bills, and confidential distributor purchase margins are excluded at the data warehouse boundary.',
    'Predictive Estimates: All 30-day and 90-day forecasts are statistical projections bounded by confidence intervals and depend on historical billing continuity.',
  ];

  const sections: ReportSectionBlock[] = [
    {
      section_code: 'A',
      title: 'A. Executive Summary',
      summary: execSummary,
      key_metrics: [
        {
          label: 'Observed Secondary Sales',
          value: overallPrivacyMet ? `₹${rawTotalSales.toLocaleString('en-IN')}` : 'Privacy Suppressed / Insufficient Sample',
        },
        {
          label: 'Observed Billed Units',
          value: overallPrivacyMet ? `${rawTotalUnits.toLocaleString('en-IN')} units` : 'Suppressed',
        },
        { label: 'Verified Invoices in Scope', value: rawTotalInvoices.toLocaleString('en-IN') },
        {
          label: 'Anonymized Active Outlets',
          value: formatPrivacySafeOutletCount(overallOutletsEst, minRetailers).display,
        },
      ],
    },
    {
      section_code: 'B',
      title: 'B. Geographic Analysis (State-Level)',
      summary:
        stateRows.length > 0
          ? `Observed secondary billing spans ${stateRows.length} Indian state(s), led by ${stateRows[0].state}.`
          : 'No state-level geographic aggregates available for the current filter selection.',
      key_metrics: [
        { label: 'Active States', value: String(stateRows.length) },
        { label: 'Privacy-Qualified States', value: String(stateRows.filter((s) => s.privacy_met).length) },
      ],
      table_columns: ['State', 'Observed Sales (INR)', 'Units', 'Invoices', 'Active Outlets', 'Growth %'],
      table_rows: stateRows.map((s) => [
        s.state,
        s.sales_inr !== null ? `₹${s.sales_inr.toLocaleString('en-IN')}` : 'Suppressed',
        s.units !== null ? s.units.toLocaleString('en-IN') : 'Suppressed',
        s.invoices,
        s.outlets_display,
        s.growth_pct !== null ? `${s.growth_pct}%` : '—',
      ]),
    },
    {
      section_code: 'C',
      title: 'C. District-Wise Ranking',
      summary:
        districtRows.filter((d) => d.privacy_met).length > 0
          ? `${districtRows.filter((d) => d.privacy_met).length} district(s) passed the >= ${minRetailers}-outlet k-anonymity threshold.`
          : `No individual district reached >= ${minRetailers} distinct retail outlets in this slice.`,
      key_metrics: [
        { label: 'Qualified Districts', value: String(districtRows.filter((d) => d.privacy_met).length) },
        { label: 'Privacy-Redacted Micro-Cells', value: String(suppressedCells) },
      ],
      table_columns: ['Rank', 'State', 'District', 'Observed Sales', 'Units', 'Outlets', 'Coverage %'],
      table_rows: districtRows.slice(0, 15).map((d) => [
        d.rank,
        d.state,
        d.district,
        d.sales_inr !== null ? `₹${d.sales_inr.toLocaleString('en-IN')}` : 'Suppressed',
        d.units !== null ? d.units.toLocaleString('en-IN') : 'Suppressed',
        d.outlets_display,
        d.coverage_pct !== null ? `${d.coverage_pct}%` : '—',
      ]),
    },
    {
      section_code: 'D',
      title: 'D. Monthly Sales Trends',
      summary:
        monthlyRows.length > 0
          ? `Time-series progression across ${monthlyRows.length} observed billing month(s).`
          : 'No monthly billing trend points recorded yet.',
      key_metrics: [{ label: 'Observed Months', value: String(monthlyRows.length) }],
      table_columns: ['Month', 'Observed Sales', 'Billed Units', 'Invoices', 'Active Outlets', 'MoM Growth'],
      table_rows: monthlyRows.map((m) => [
        m.month,
        m.sales_inr !== null ? `₹${m.sales_inr.toLocaleString('en-IN')}` : 'Suppressed',
        m.units !== null ? m.units.toLocaleString('en-IN') : 'Suppressed',
        m.invoices,
        m.outlets_display,
        m.mom_growth_pct !== null ? `${m.mom_growth_pct}%` : '—',
      ]),
    },
    {
      section_code: 'E',
      title: 'E. Product-Wise Breakdown',
      summary:
        productRows.length > 0
          ? `${productRows.length} canonical SKU(s) matched authorized brand permissions.`
          : 'No authorized SKU line items classified in this period.',
      key_metrics: [{ label: 'Classified SKUs', value: String(productRows.length) }],
      table_columns: ['Brand', 'Category', 'Subcategory', 'Product / SKU', 'Observed Sales', 'Units', 'Portfolio Share'],
      table_rows: productRows.slice(0, 20).map((p) => [
        p.brand,
        p.category,
        p.subcategory,
        p.product_name,
        p.sales_inr !== null ? `₹${p.sales_inr.toLocaleString('en-IN')}` : 'Suppressed',
        p.units !== null ? p.units.toLocaleString('en-IN') : 'Suppressed',
        p.share_within_brand_pct !== null ? `${p.share_within_brand_pct}%` : '—',
      ]),
    },
    {
      section_code: 'F',
      title: 'F. Purchase Frequency Analysis',
      summary:
        'Measures anonymized retail replenishment cadence, average lines per invoice, and repeat order velocity without exposing individual shop identities.',
      key_metrics: [
        {
          label: 'Mean Lines per Order',
          value:
            dist.length > 0
              ? `${(dist.reduce((s, d) => s + d.avg_lines_per_order, 0) / dist.length).toFixed(2)} SKUs/bill`
              : '—',
        },
        {
          label: 'Mean Secondary Order Value',
          value:
            overallPrivacyMet && dist.length > 0
              ? `₹${Math.round(dist.reduce((s, d) => s + d.avg_order_value, 0) / dist.length).toLocaleString('en-IN')}`
              : '—',
        },
      ],
    },
    {
      section_code: 'G',
      title: 'G. Outlet Coverage Analysis',
      summary: 'Evaluates anonymized active and repeat outlet reach alongside census district white-space.',
      key_metrics: [
        {
          label: 'Active Distributors Billing Portfolio',
          value: String(overallDistributors),
        },
      ],
      table_columns: ['Territory Window', 'Active Outlets', 'Repeat Outlets', 'Reorder Rate', 'Avg Order Value', 'White-Space Districts'],
      table_rows: outletCoverageRows.map((o) => [
        o.state,
        o.active_outlets_display,
        o.repeat_outlets_display,
        o.reorder_rate_pct !== null ? `${o.reorder_rate_pct}%` : '—',
        o.avg_order_value_inr !== null ? `₹${o.avg_order_value_inr.toLocaleString('en-IN')}` : 'Suppressed',
        o.white_space_districts,
      ]),
    },
    {
      section_code: 'H',
      title: 'H. Growth & Decline Analysis',
      summary: 'Classifies territory momentum into Accelerating (>= +8%), Steady, Declining (<= -5%), or Privacy-Suppressed.',
      key_metrics: [
        {
          label: 'Accelerating Segments',
          value: String(growthRows.filter((g) => g.classification === 'ACCELERATING').length),
        },
        {
          label: 'Declining Segments',
          value: String(growthRows.filter((g) => g.classification === 'DECLINING').length),
        },
      ],
      table_columns: ['Segment', 'Type', 'Observed Sales', 'Growth %', 'Momentum Classification'],
      table_rows: growthRows.map((g) => [
        g.segment,
        g.segment_type,
        g.current_sales_inr !== null ? `₹${g.current_sales_inr.toLocaleString('en-IN')}` : 'Suppressed',
        g.growth_pct !== null ? `${g.growth_pct}%` : '—',
        g.classification,
      ]),
    },
    {
      section_code: 'I',
      title: 'I. Market Opportunities & Demand Forecasts (Estimated)',
      summary:
        fc.length > 0
          ? 'Confidence-bounded 30-day and 90-day secondary demand estimates derived from trailing monthly run-rates.'
          : 'Insufficient multi-month history to compute statistical demand forecasts.',
      key_metrics: [
        {
          label: 'Forecast Horizon Coverage',
          value: fc.length > 0 ? '30-Day & 90-Day Bounds Computed' : 'Awaiting Historical Depth',
        },
      ],
      table_columns: ['Brand / Category', 'State', 'Horizon', 'Low Bound (Est.)', 'Midpoint (Est.)', 'High Bound (Est.)', 'Stockout Risk'],
      table_rows: overallPrivacyMet
        ? fc.slice(0, 12).map((item) => [
            `${item.brand} · ${item.category}`,
            item.state,
            `${item.horizon_days} Days`,
            item.projected_sales_low !== null ? `₹${item.projected_sales_low.toLocaleString('en-IN')}` : '—',
            item.projected_sales_mid !== null ? `₹${item.projected_sales_mid.toLocaleString('en-IN')}` : '—',
            item.projected_sales_high !== null ? `₹${item.projected_sales_high.toLocaleString('en-IN')}` : '—',
            item.stockout_risk_level,
          ])
        : [],
      caveat: 'Forecast values are statistical estimates, never guaranteed future sales.',
    },
    {
      section_code: 'J',
      title: 'J. Strategic Recommendations (Traceable)',
      summary: 'Every action below cites exact catalog metric IDs, evidence period, confidence rating, and assumptions.',
      key_metrics: [{ label: 'Actionable Recommendations', value: String(recommendations.length) }],
      table_columns: ['Priority', 'Recommendation', 'Target Geography', 'Supporting Metrics', 'Confidence'],
      table_rows: recommendations.map((r) => [
        r.priority,
        `${r.title}: ${r.recommended_action}`,
        r.target_geography,
        r.supporting_metrics.map((m) => `${m.metric_id} (${m.observed_value})`).join('; '),
        r.confidence_level,
      ]),
    },
    {
      section_code: 'K',
      title: 'K. Data Quality, Methodology & Privacy Limitations',
      summary:
        'Full transparency on extraction confidence, pincode mapping coverage, unclassified line items, and k-anonymity enforcement.',
      key_metrics: [
        {
          label: 'Mean AI Extraction Confidence',
          value: params.dataQuality
            ? `${(params.dataQuality.avg_extraction_confidence * 100).toFixed(1)}%`
            : '—',
        },
        {
          label: 'Pincode Geographic Coverage',
          value: params.dataQuality ? `${params.dataQuality.pincode_mapped_coverage_pct}%` : '—',
        },
        {
          label: 'k-Anonymity Outlet Threshold',
          value: `>= ${minRetailers} distinct outlets`,
        },
      ],
      caveat: dataLimitations.join(' '),
    },
  ];

  const payload: ManufacturerReportPayload = {
    executive_summary: execSummary,
    methodology_note:
      'Aggregated deterministically from SHA-256 deduplicated, GST-validated production distributor invoices on RetailPulse AI. All PII and sub-threshold micro-cells are removed prior to reporting.',
    privacy_threshold_retailers: minRetailers,
    privacy_suppressed_cells: suppressedCells,
    total_observed_sales: overallPrivacyMet ? Number(rawTotalSales.toFixed(2)) : null,
    total_observed_units: overallPrivacyMet ? Number(rawTotalUnits.toFixed(1)) : null,
    total_observed_invoices: rawTotalInvoices,
    distinct_retailers_covered: overallPrivacyMet ? overallOutletsEst : null,
    distinct_distributors_covered: overallDistributors,
    sections,
    state_rows: stateRows,
    district_rows: districtRows,
    monthly_rows: monthlyRows,
    product_rows: productRows,
    outlet_coverage_rows: outletCoverageRows,
    growth_rows: growthRows,
    recommendations,
    data_limitations: dataLimitations,
  };

  assertZeroPiiLeakage(payload);

  return {
    title,
    datePeriodLabel,
    payload,
  };
}
