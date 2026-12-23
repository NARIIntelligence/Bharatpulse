import { useCallback, useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Layers,
  Loader2,
  Maximize2,
  RefreshCw,
  ShieldCheck,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  fetchAuthorizedInvoiceDocument,
  type AuthorizedInvoiceBinary,
} from '../services/apiClient';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface LoadedDocumentSummary {
  fileName: string;
  contentType: string;
  sizeBytes: number;
  sha256Hash: string;
  hashVerified: boolean;
  numPages: number;
}

interface PdfDocumentViewerProps {
  invoiceId: string;
  invoiceNumber?: string;
  fallbackFileName?: string;
  mode?: 'authenticated' | 'public_url';
  publicUrl?: string;
  compact?: boolean;
  showDownloadButton?: boolean;
  onMetadataLoaded?: (summary: LoadedDocumentSummary) => void;
}

interface RenderedPageProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  containerWidth: number;
  fitWidth: boolean;
}

function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  scale,
  containerWidth,
  fitWidth,
}: RenderedPageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rendering, setRendering] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    (async () => {
      setRendering(true);
      setPageError(null);
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        let effectiveScale = scale;
        if (fitWidth && containerWidth > 80) {
          const available = Math.max(260, containerWidth - 32);
          effectiveScale = Math.min(2.5, Math.max(0.45, (available / baseViewport.width) * scale));
        }

        const viewport = page.getViewport({ scale: effectiveScale });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('Browser canvas 2D context unavailable.');
        }

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, viewport.width, viewport.height);

        renderTask = page.render({
          canvasContext: ctx,
          viewport,
          canvas,
        });
        await renderTask.promise;
        if (!cancelled) setRendering(false);
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes('rendering cancelled')) return;
        setPageError(msg || `Unable to render page ${pageNumber}.`);
        setRendering(false);
      }
    })();

    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // ignore cancel error
        }
      }
    };
  }, [pdfDoc, pageNumber, scale, containerWidth, fitWidth]);

  return (
    <div className="relative bg-white border border-slate-200 shadow-sm rounded-md overflow-hidden mx-auto w-fit max-w-full">
      {rendering && (
        <div className="absolute inset-0 bg-white/80 flex items-center justify-center z-10 min-h-[160px]">
          <Loader2 className="w-5 h-5 animate-spin text-navy-900" />
        </div>
      )}
      {pageError ? (
        <div className="p-6 text-xs text-red-700 bg-red-50 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>
            Page {pageNumber}: {pageError}
          </span>
        </div>
      ) : (
        <canvas
          ref={canvasRef}
          data-testid={`pdf-page-canvas-${pageNumber}`}
          className="block max-w-full h-auto"
        />
      )}
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function PdfDocumentViewer({
  invoiceId,
  invoiceNumber,
  fallbackFileName,
  mode = 'authenticated',
  publicUrl,
  compact = false,
  showDownloadButton = true,
  onMetadataLoaded,
}: PdfDocumentViewerProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(800);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const [binary, setBinary] = useState<AuthorizedInvoiceBinary | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [viewAllPages, setViewAllPages] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [fitWidth, setFitWidth] = useState(true);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const updateWidth = () => {
      const next = el.clientWidth;
      if (next > 0) setContainerWidth(next);
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    let createdBlobUrl: string | null = null;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;

    setLoading(true);
    setError(null);
    setBinary(null);
    setPdfDoc(null);
    setNumPages(0);
    setCurrentPage(1);

    (async () => {
      try {
        const fetched = await fetchAuthorizedInvoiceDocument({
          invoiceId,
          mode,
          publicUrl,
          action: 'VIEW',
          fallbackFileName: fallbackFileName || `${invoiceNumber || invoiceId}.pdf`,
          signal: controller.signal,
        });
        if (!active) return;

        setBinary(fetched);

        // Create a dedicated copy for the download/new-tab Blob because PDF.js transfers its ArrayBuffer
        const blobCopy = new Uint8Array(fetched.bytes.byteLength);
        blobCopy.set(fetched.bytes);
        const blob = new Blob([blobCopy], { type: fetched.contentType || 'application/pdf' });
        createdBlobUrl = URL.createObjectURL(blob);
        setBlobUrl(createdBlobUrl);

        if (fetched.contentType.startsWith('image/')) {
          setNumPages(1);
          onMetadataLoaded?.({
            fileName: fetched.fileName,
            contentType: fetched.contentType,
            sizeBytes: fetched.sizeBytes,
            sha256Hash: fetched.sha256Hash,
            hashVerified: fetched.hashVerified,
            numPages: 1,
          });
          setLoading(false);
          return;
        }

        if (fetched.contentType !== 'application/pdf') {
          throw new Error(
            `Unsupported original document format (${fetched.contentType}). Use Download Original Invoice to inspect this file.`
          );
        }

        // Pass an isolated copy of bytes to PDF.js worker
        const pdfCopy = new Uint8Array(fetched.bytes.byteLength);
        pdfCopy.set(fetched.bytes);
        const loadingTask = pdfjsLib.getDocument({
          data: pdfCopy,
          useWorkerFetch: false,
        });
        const doc = await loadingTask.promise;
        if (!active) {
          void loadingTask.destroy();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setCurrentPage(1);
        onMetadataLoaded?.({
          fileName: fetched.fileName,
          contentType: fetched.contentType,
          sizeBytes: fetched.sizeBytes,
          sha256Hash: fetched.sha256Hash,
          hashVerified: fetched.hashVerified,
          numPages: doc.numPages,
        });
        setLoading(false);
      } catch (err) {
        if (!active) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to authorize and render the original invoice PDF.'
        );
        setLoading(false);
      }
    })();

    return () => {
      active = false;
      controller.abort();
      if (loadedDoc) {
        const cleanupFn = (loadedDoc as unknown as { destroy?: () => Promise<void> }).destroy;
        if (typeof cleanupFn === 'function') {
          void cleanupFn.call(loadedDoc);
        }
      }
      if (createdBlobUrl) {
        URL.revokeObjectURL(createdBlobUrl);
      }
    };
  }, [invoiceId, invoiceNumber, fallbackFileName, mode, publicUrl, attempt]);

  const handleRetry = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  const handleDownloadExact = useCallback(() => {
    if (!binary || !blobUrl) return;
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = binary.fileName || fallbackFileName || `${invoiceNumber || invoiceId}.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }, [binary, blobUrl, fallbackFileName, invoiceNumber, invoiceId]);

  const handleZoomOut = () => {
    setZoom((z) => Math.max(0.5, Math.round((z - 0.15) * 100) / 100));
  };

  const handleZoomIn = () => {
    setZoom((z) => Math.min(2.5, Math.round((z + 0.15) * 100) / 100));
  };

  const handleFitWidth = () => {
    setFitWidth(true);
    setZoom(1);
  };

  const isImage = Boolean(binary?.contentType?.startsWith('image/'));
  const pageList = Array.from({ length: numPages }, (_, idx) => idx + 1);

  return (
    <div className="flex flex-col w-full border border-slate-200 rounded-xl overflow-hidden bg-slate-100">
      {/* Viewer Toolbar */}
      <div className="px-3 sm:px-4 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5 flex-wrap">
          {!isImage && numPages > 0 && (
            <>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={viewAllPages || currentPage <= 1}
                aria-label="Previous page"
                className="p-1.5 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 font-mono text-slate-700 whitespace-nowrap" data-testid="pdf-page-indicator">
                {viewAllPages ? `${numPages} pages` : `Page ${currentPage} / ${numPages}`}
              </span>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.min(numPages, p + 1))}
                disabled={viewAllPages || currentPage >= numPages}
                aria-label="Next page"
                className="p-1.5 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
              {numPages > 1 && (
                <button
                  type="button"
                  onClick={() => setViewAllPages((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-md border font-medium whitespace-nowrap ${
                    viewAllPages
                      ? 'bg-navy-900 text-white border-navy-900'
                      : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  {viewAllPages ? 'Single Page' : 'All Pages'}
                </button>
              )}
              <span className="hidden sm:inline text-slate-300 mx-1">|</span>
            </>
          )}

          {/* Zoom Controls */}
          <button
            type="button"
            onClick={handleZoomOut}
            disabled={loading || !!error}
            aria-label="Zoom out"
            className="p-1.5 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="px-1.5 font-mono text-slate-700 tabular-nums whitespace-nowrap" data-testid="pdf-zoom-indicator">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={handleZoomIn}
            disabled={loading || !!error}
            aria-label="Zoom in"
            className="p-1.5 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleFitWidth}
            disabled={loading || !!error}
            title="Fit to width"
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
          >
            <Maximize2 className="w-3 h-3" />
            <span className="hidden sm:inline">Fit</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={handleRetry}
            disabled={loading}
            title="Reload original PDF with fresh authorization"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Retry
          </button>
          {showDownloadButton && binary && blobUrl && (
            <>
              <button
                type="button"
                onClick={handleDownloadExact}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold bg-navy-900 text-white hover:bg-navy-800 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Download Original
              </button>
              <a
                href={blobUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">New Tab</span>
              </a>
            </>
          )}
        </div>
      </div>

      {/* Integrity & File Info Strip */}
      {binary && !error && (
        <div className="px-3 sm:px-4 py-1.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600">
          <span className="inline-flex items-center gap-1 font-medium text-emerald-700 truncate max-w-xs sm:max-w-md">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
            {binary.fileName}
          </span>
          <span>{formatBytes(binary.sizeBytes)}</span>
          <span className="font-mono uppercase">{binary.contentType}</span>
          {binary.sha256Hash && (
            <span className="font-mono" title={binary.sha256Hash}>
              SHA-256: {binary.sha256Hash.slice(0, 14)}…{binary.hashVerified ? ' ✓' : ''}
            </span>
          )}
        </div>
      )}

      {/* Document Viewport */}
      <div
        ref={viewportRef}
        className={`w-full overflow-auto p-3 sm:p-4 ${
          compact ? 'min-h-[360px] max-h-[540px]' : 'min-h-[420px] max-h-[72vh]'
        }`}
      >
        {loading && (
          <div className="h-full min-h-[320px] flex flex-col items-center justify-center gap-2.5 text-slate-600 text-sm">
            <Loader2 className="w-6 h-6 animate-spin text-navy-900" />
            <span className="font-medium">Authorizing and rendering original invoice document...</span>
            <span className="text-xs text-slate-500">Verifying PDF signature and SHA-256 integrity</span>
          </div>
        )}

        {!loading && error && (
          <div className="max-w-lg mx-auto my-8 bg-white border border-red-200 rounded-xl p-5 space-y-3 text-left shadow-xs">
            <div className="flex items-center gap-2 text-red-700 font-semibold text-sm">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              Unable to Load Original Invoice PDF
            </div>
            <p className="text-xs text-slate-700 leading-relaxed">{error}</p>
            <p className="text-[11px] text-slate-500">
              RetailPulse never substitutes or regenerates an invoice PDF. Click Retry to refresh your authorization token, or verify that the original file exists in permanent storage.
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleRetry}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-navy-900 text-white hover:bg-navy-800"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry Loading PDF
              </button>
              {binary && blobUrl && (
                <button
                  type="button"
                  onClick={handleDownloadExact}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border border-slate-300 text-slate-700 hover:bg-slate-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download Raw File
                </button>
              )}
            </div>
          </div>
        )}

        {!loading && !error && isImage && blobUrl && (
          <div className="flex justify-center">
            <img
              src={blobUrl}
              alt={`Original invoice ${invoiceNumber || invoiceId}`}
              style={{ width: `${Math.round(zoom * 100)}%` }}
              className="max-w-none bg-white border border-slate-200 rounded-lg shadow-xs object-contain"
            />
          </div>
        )}

        {!loading && !error && !isImage && pdfDoc && (
          <div className="space-y-4">
            {(viewAllPages ? pageList : [currentPage]).map((pg) => (
              <div key={pg} className="space-y-1">
                {viewAllPages && numPages > 1 && (
                  <p className="text-center text-[11px] font-mono text-slate-500">
                    Page {pg} of {numPages}
                  </p>
                )}
                <PdfPageCanvas
                  pdfDoc={pdfDoc}
                  pageNumber={pg}
                  scale={zoom}
                  containerWidth={containerWidth}
                  fitWidth={fitWidth}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
