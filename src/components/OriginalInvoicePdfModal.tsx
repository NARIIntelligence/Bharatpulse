import { useState } from 'react';
import { FileText, X } from 'lucide-react';
import { formatINR } from '../utils/invoiceLogic';
import { PdfDocumentViewer, type LoadedDocumentSummary } from './PdfDocumentViewer';

export interface OriginalInvoiceViewerTarget {
  invoiceId: string;
  invoiceNumber: string;
  fileName?: string;
  retailerName?: string;
  invoiceDate?: string;
  dueDate?: string | null;
  invoiceAmount?: number;
  paidAmount?: number;
  remainingDue?: number;
}

interface OriginalInvoicePdfModalProps {
  target: OriginalInvoiceViewerTarget | null;
  onClose: () => void;
}

export function OriginalInvoicePdfModal({ target, onClose }: OriginalInvoicePdfModalProps) {
  const [loadedMeta, setLoadedMeta] = useState<LoadedDocumentSummary | null>(null);

  if (!target) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-6">
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-5xl max-h-[94vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex items-start sm:items-center justify-between gap-3 bg-white">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <FileText className="w-4 h-4 text-navy-900 shrink-0" />
              <h2 className="text-base font-bold font-mono text-slate-950 truncate">
                {target.invoiceNumber || target.invoiceId}
              </h2>
              <span className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                Original Distributor Upload
              </span>
              {loadedMeta && loadedMeta.numPages > 1 && (
                <span className="text-[11px] font-mono text-slate-600 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded">
                  {loadedMeta.numPages} pages
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-1 truncate">
              {target.retailerName ? `${target.retailerName} · ` : ''}
              {target.invoiceDate ? `Dated ${target.invoiceDate}` : ''}
              {target.dueDate ? ` · Due ${target.dueDate}` : ''}
              {typeof target.invoiceAmount === 'number'
                ? ` · Bill ${formatINR(target.invoiceAmount)}`
                : ''}
              {typeof target.remainingDue === 'number'
                ? ` · Remaining ${formatINR(target.remainingDue)}`
                : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close invoice viewer"
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-auto p-3 sm:p-4 bg-slate-50">
          <PdfDocumentViewer
            key={target.invoiceId}
            invoiceId={target.invoiceId}
            invoiceNumber={target.invoiceNumber}
            fallbackFileName={target.fileName}
            mode="authenticated"
            showDownloadButton
            onMetadataLoaded={setLoadedMeta}
          />
        </div>
      </div>
    </div>
  );
}
