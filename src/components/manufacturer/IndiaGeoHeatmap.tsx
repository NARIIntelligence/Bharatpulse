import React from 'react';
import type { ManufacturerReportPayload } from '../../types/domain';
import { formatINR } from '../../utils/invoiceLogic';

interface IndiaGeoHeatmapProps {
  stateRows: ManufacturerReportPayload['state_rows'];
  districtRows: ManufacturerReportPayload['district_rows'];
  selectedState: string;
  selectedDistrict: string;
  minRetailersThreshold: number;
  onSelectState: (state: string) => void;
  onSelectDistrict: (district: string) => void;
}

interface StateTileMeta {
  code: string;
  name: string;
  col: number;
  row: number;
}

const INDIA_STATE_TILES: StateTileMeta[] = [
  { code: 'JK', name: 'Jammu and Kashmir', col: 2, row: 0 },
  { code: 'HP', name: 'Himachal Pradesh', col: 2, row: 1 },
  { code: 'PB', name: 'Punjab', col: 1, row: 1 },
  { code: 'UK', name: 'Uttarakhand', col: 3, row: 1 },
  { code: 'HR', name: 'Haryana', col: 1, row: 2 },
  { code: 'DL', name: 'Delhi', col: 2, row: 2 },
  { code: 'UP', name: 'Uttar Pradesh', col: 3, row: 2 },
  { code: 'BR', name: 'Bihar', col: 4, row: 2 },
  { code: 'AS', name: 'Assam', col: 5, row: 2 },
  { code: 'RJ', name: 'Rajasthan', col: 1, row: 3 },
  { code: 'MP', name: 'Madhya Pradesh', col: 2, row: 3 },
  { code: 'CG', name: 'Chhattisgarh', col: 3, row: 3 },
  { code: 'JH', name: 'Jharkhand', col: 4, row: 3 },
  { code: 'WB', name: 'West Bengal', col: 5, row: 3 },
  { code: 'GJ', name: 'Gujarat', col: 0, row: 4 },
  { code: 'MH', name: 'Maharashtra', col: 1, row: 4 },
  { code: 'TG', name: 'Telangana', col: 2, row: 4 },
  { code: 'OD', name: 'Odisha', col: 4, row: 4 },
  { code: 'KA', name: 'Karnataka', col: 1, row: 5 },
  { code: 'AP', name: 'Andhra Pradesh', col: 2, row: 5 },
  { code: 'KL', name: 'Kerala', col: 1, row: 6 },
  { code: 'TN', name: 'Tamil Nadu', col: 2, row: 6 },
];

const UP_KEY_DISTRICTS: string[] = [
  'Saharanpur',
  'Meerut',
  'Ghaziabad',
  'Moradabad',
  'Bareilly',
  'Aligarh',
  'Mathura',
  'Agra',
  'Lucknow',
  'Kanpur Nagar',
  'Jhansi',
  'Ayodhya',
  'Prayagraj',
  'Gorakhpur',
  'Varanasi',
];

export function IndiaGeoHeatmap({
  stateRows,
  districtRows,
  selectedState,
  selectedDistrict,
  minRetailersThreshold,
  onSelectState,
  onSelectDistrict,
}: IndiaGeoHeatmapProps) {
  const stateMap = new Map<string, ManufacturerReportPayload['state_rows'][number]>();
  for (const r of stateRows) {
    stateMap.set(r.state.toLowerCase(), r);
  }

  const maxStateSales = Math.max(
    1,
    ...stateRows.map((r) => (r.privacy_met && r.sales_inr !== null ? r.sales_inr : 0))
  );

  const activeStateForDistricts =
    selectedState && selectedState !== 'ALL' ? selectedState : 'Uttar Pradesh';

  const relevantDistricts = districtRows.filter(
    (d) => d.state.toLowerCase() === activeStateForDistricts.toLowerCase()
  );

  const districtLookup = new Map<string, ManufacturerReportPayload['district_rows'][number]>();
  for (const d of relevantDistricts) {
    districtLookup.set(d.district.toLowerCase(), d);
  }

  const districtDisplayNames =
    activeStateForDistricts.toLowerCase() === 'uttar pradesh'
      ? Array.from(
          new Set([
            ...UP_KEY_DISTRICTS,
            ...relevantDistricts.map((d) => d.district),
          ])
        )
      : relevantDistricts.map((d) => d.district);

  const maxDistrictSales = Math.max(
    1,
    ...relevantDistricts.map((d) => (d.privacy_met && d.sales_inr !== null ? d.sales_inr : 0))
  );

  const getIntensityClasses = (
    hasRecord: boolean,
    privacyMet: boolean,
    salesInr: number | null,
    maxSales: number,
    isSelected: boolean
  ) => {
    const ring = isSelected ? 'ring-2 ring-navy-900 ring-offset-1' : '';
    if (!hasRecord) {
      return `bg-slate-50 text-slate-400 border-slate-200 hover:border-slate-300 ${ring}`;
    }
    if (!privacyMet || salesInr === null) {
      return `bg-amber-50/70 text-amber-900 border-amber-200 hover:border-amber-300 ${ring}`;
    }
    const ratio = salesInr / maxSales;
    if (ratio >= 0.7) {
      return `bg-navy-900 text-white border-navy-900 hover:bg-navy-800 ${ring}`;
    }
    if (ratio >= 0.35) {
      return `bg-navy-700 text-white border-navy-700 hover:bg-navy-800 ${ring}`;
    }
    if (ratio > 0) {
      return `bg-navy-100 text-navy-950 border-navy-300 hover:bg-navy-200 ${ring}`;
    }
    return `bg-slate-50 text-slate-500 border-slate-200 ${ring}`;
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
      {/* Left: Pan-India State Cartogram Heatmap */}
      <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Pan-India State Secondary Sales Cartogram
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Select any state tile to filter district-level coverage · Privacy gate &ge;{' '}
              <span className="font-mono tabular-nums">{minRetailersThreshold}</span> outlets
            </p>
          </div>
          {selectedState && selectedState !== 'ALL' && (
            <button
              type="button"
              onClick={() => {
                onSelectState('ALL');
                onSelectDistrict('ALL');
              }}
              className="text-xs font-semibold text-navy-700 hover:underline whitespace-nowrap"
            >
              Reset State Filter
            </button>
          )}
        </div>

        <div
          className="grid grid-cols-6 gap-2"
          role="group"
          aria-label="Indian States Secondary Sales Heatmap"
        >
          {Array.from({ length: 7 * 6 }).map((_, cellIdx) => {
            const row = Math.floor(cellIdx / 6);
            const col = cellIdx % 6;
            const tile = INDIA_STATE_TILES.find((t) => t.row === row && t.col === col);
            if (!tile) {
              return <div key={`empty-${row}-${col}`} className="hidden sm:block h-16" aria-hidden="true" />;
            }

            const rec = stateMap.get(tile.name.toLowerCase());
            const isSelected = selectedState.toLowerCase() === tile.name.toLowerCase();
            const classes = getIntensityClasses(
              Boolean(rec && rec.invoices > 0),
              Boolean(rec?.privacy_met),
              rec?.sales_inr ?? null,
              maxStateSales,
              isSelected
            );

            return (
              <button
                key={tile.code}
                type="button"
                onClick={() => {
                  onSelectState(isSelected ? 'ALL' : tile.name);
                  onSelectDistrict('ALL');
                }}
                aria-label={`${tile.name}: ${
                  !rec || rec.invoices === 0
                    ? 'No observed invoices'
                    : rec.privacy_met && rec.sales_inr !== null
                      ? formatINR(rec.sales_inr)
                      : `Suppressed (< ${minRetailersThreshold} outlets)`
                }`}
                className={`h-16 p-2 rounded-lg border text-left transition-colors flex flex-col justify-between focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-700 ${classes}`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-bold font-mono">{tile.code}</span>
                  {rec && rec.invoices > 0 && (
                    <span className="text-[10px] font-mono tabular-nums opacity-80">
                      {rec.invoices} inv
                    </span>
                  )}
                </div>
                <div className="truncate text-[11px] font-medium tabular-nums">
                  {!rec || rec.invoices === 0
                    ? 'No sample'
                    : rec.privacy_met && rec.sales_inr !== null
                      ? formatINR(rec.sales_inr)
                      : `< ${minRetailersThreshold} outlets`}
                </div>
              </button>
            );
          })}
        </div>

        {/* Clean Unboxed Legend */}
        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-4 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-navy-900 inline-block" aria-hidden="true" />
            High Volume
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-navy-700 inline-block" aria-hidden="true" />
            Moderate Volume
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-navy-100 border border-navy-300 inline-block" aria-hidden="true" />
            Emerging Sample
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-amber-50 border border-amber-300 inline-block" aria-hidden="true" />
            k-Anonymity Suppressed (&lt; {minRetailersThreshold} outlets)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-slate-50 border border-slate-200 inline-block" aria-hidden="true" />
            No Observed Bills
          </span>
        </div>
      </div>

      {/* Right: State -> District Drill-Down Grid (Defaulting to Uttar Pradesh Hub Grid) */}
      <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex items-baseline justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              {activeStateForDistricts} — District Coverage Grid
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Observed distributor-to-retailer secondary billing by postal district
            </p>
          </div>
          {selectedDistrict && selectedDistrict !== 'ALL' && (
            <button
              type="button"
              onClick={() => onSelectDistrict('ALL')}
              className="text-xs font-semibold text-navy-700 hover:underline whitespace-nowrap"
            >
              Clear District
            </button>
          )}
        </div>

        {districtDisplayNames.length === 0 ? (
          <div className="py-12 text-center space-y-1">
            <p className="text-xs font-semibold text-slate-700">
              No observed district billing in {activeStateForDistricts}
            </p>
            <p className="text-xs text-slate-500">
              Select another state tile or upload verified GST invoices with buyer pincodes.
            </p>
          </div>
        ) : (
          <div
            className="grid grid-cols-2 sm:grid-cols-3 gap-2.5"
            role="group"
            aria-label={`${activeStateForDistricts} District Heatmap`}
          >
            {districtDisplayNames.map((distName) => {
              const rec = districtLookup.get(distName.toLowerCase());
              const isSelected = selectedDistrict.toLowerCase() === distName.toLowerCase();
              const classes = getIntensityClasses(
                Boolean(rec && rec.invoices > 0),
                Boolean(rec?.privacy_met),
                rec?.sales_inr ?? null,
                maxDistrictSales,
                isSelected
              );

              return (
                <button
                  key={distName}
                  type="button"
                  onClick={() => {
                    onSelectState(activeStateForDistricts);
                    onSelectDistrict(isSelected ? 'ALL' : distName);
                  }}
                  className={`p-2.5 rounded-lg border text-left transition-colors space-y-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-700 ${classes}`}
                >
                  <div className="text-xs font-semibold truncate">{distName}</div>
                  <div className="text-xs font-mono tabular-nums font-semibold">
                    {!rec || rec.invoices === 0
                      ? '₹0 (0 inv)'
                      : rec.privacy_met && rec.sales_inr !== null
                        ? formatINR(rec.sales_inr)
                        : 'Suppressed'}
                  </div>
                  <div className="text-[11px] opacity-80 truncate tabular-nums">
                    {!rec || rec.invoices === 0
                      ? '0 outlets'
                      : `${rec.outlets_display} · ${rec.invoices} inv`}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
