import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  FileWarning,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import {
  adminRepairInvoiceStorage,
  fetchAdminDocumentMonitoring,
  syncZohoWebhookEvents,
  type AdminDocumentMonitoringResponse,
} from '../../services/apiClient';
import {
  OriginalInvoicePdfModal,
  type OriginalInvoiceViewerTarget,
} from '../OriginalInvoicePdfModal';
import { WhatsAppStatusText } from '../StatusText';
import { formatINR } from '../../utils/invoiceLogic';
import { formatFirestoreTimestamp } from '../../services/firestoreService';

type MonitorSection = 'pdfs' | 'missing' | 'access' | 'denied' | 'whatsapp';

export function AdminDocumentMonitorPanel() {
  const [data, setData] = useState<AdminDocumentMonitoringResponse | null>(null);
  const [section, setSection] = useState<MonitorSection>('pdfs');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [repairingId, setRepairingId] = useState<string | null>(null);
  const [syncingWa, setSyncingWa] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewingInvoice, setViewingInvoice] = useState<OriginalInvoiceViewerTarget | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminDocumentMonitoring();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load document monitoring data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleRepairStorage = async (invoiceId?: string) => {
    setRepairingId(invoiceId || 'ALL');
    setNotice(null);
    setError(null);
    try {
      const res = await adminRepairInvoiceStorage(invoiceId);
      setNotice(
        `Storage scan complete: ${res.verified} verified, ${res.restored} restored from legacy path, ${res.missing} missing, ${res.corrupted} corrupted.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Storage verification failed.');
    } finally {
      setRepairingId(null);
    }
  };

  const handleSyncCallbacks = async () => {
    setSyncingWa(true);
    setNotice(null);
    setError(null);
    try {
      const res = await syncZohoWebhookEvents();
      setNotice(res.message);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sync Zoho callbacks.');
    } finally {
      setSyncingWa(false);
    }
  };

  const q = search.trim().toLowerCase();
  const filteredPdfs = (data?.invoices_pdf_status || []).filter((r) => {
    if (!q) return true;
    return `${r.invoice_number} ${r.invoice_id} ${r.distributor_name} ${r.retailer_name} ${r.original_file_name} ${r.storage_status}`
      .toLowerCase()
      .includes(q);
  });

  const filteredMissing = (data?.missing_pdf_invoices || []).filter((r) => {
    if (!q) return true;
    return `${r.invoice_number} ${r.invoice_id} ${r.distributor_name} ${r.retailer_name}`
      .toLowerCase()
      .includes(q);
  });

  const filteredAccess = (
    section === 'denied' ? data?.failed_pdf_access_attempts || [] : data?.document_access_history || []
  ).filter((e) => {
    if (!q) return true;
    return `${e.invoice_id} ${e.actor_role} ${e.actor_email || e.actor_uid} ${e.outcome} ${e.reason}`
      .toLowerCase()
      .includes(q);
  });

  const filteredWa = (data?.whatsapp_document_deliveries || []).filter((l) => {
    if (!q) return true;
    return `${l.invoice_number || ''} ${l.invoice_id} ${l.retailer_name || ''} ${l.recipient_phone} ${l.document_name || ''} ${l.status} ${l.failure_reason || l.error_message || ''}`
      .toLowerCase()
      .includes(q);
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            Original Invoice PDFs, Access Audit &amp; WhatsApp Delivery Monitor
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Track permanent original PDF integrity, distributor-hidden preserved documents, field agent &amp; retailer access logs, denied attempts, and WhatsApp PDF delivery failures.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={syncingWa}
            onClick={() => void handleSyncCallbacks()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingWa ? 'animate-spin' : ''}`} />
            Sync Zoho Callbacks ({data?.summary.pending_webhook_callbacks ?? 0})
          </button>
          <button
            type="button"
            disabled={repairingId !== null}
            onClick={() => void handleRepairStorage()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-60"
          >
            {repairingId === 'ALL' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Wrench className="w-3.5 h-3.5" />
            )}
            Verify &amp; Repair Storage
          </button>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">{error}</div>
      )}
      {notice && (
        <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
          {notice}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
        {[
          { label: 'Total Invoices', value: data?.summary.total_invoices ?? 0, cls: 'text-slate-900' },
          { label: 'Original PDF Ready', value: data?.summary.verified_pdfs ?? 0, cls: 'text-emerald-700' },
          { label: 'Missing / Corrupt', value: data?.summary.missing_or_corrupt_pdfs ?? 0, cls: 'text-rose-700' },
          { label: 'Hidden & Preserved', value: data?.summary.hidden_by_distributor_preserved ?? 0, cls: 'text-amber-700' },
          { label: 'PDF Access Logs', value: data?.summary.total_access_events ?? 0, cls: 'text-indigo-700' },
          { label: 'Denied Attempts', value: data?.summary.denied_access_attempts ?? 0, cls: 'text-red-700' },
          { label: 'WA Sent/Delivered', value: data?.summary.whatsapp_sent_or_delivered ?? 0, cls: 'text-emerald-700' },
          { label: 'WA Failed/Missing', value: data?.summary.whatsapp_failed_or_missing ?? 0, cls: 'text-rose-700' },
        ].map((kpi) => (
          <div key={kpi.label} className="bg-white border border-slate-200 rounded-xl p-3">
            <div className="text-[11px] font-medium text-slate-500 truncate">{kpi.label}</div>
            <div className={`text-xl font-bold mt-1 tabular-nums ${kpi.cls}`}>{kpi.value}</div>
          </div>
        ))}
      </div>

      {/* Section Tabs + Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl p-3">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: 'pdfs', label: `All Original PDFs (${data?.invoices_pdf_status.length ?? 0})` },
              { id: 'missing', label: `Missing PDFs (${data?.missing_pdf_invoices.length ?? 0})` },
              { id: 'access', label: `Access History (${data?.document_access_history.length ?? 0})` },
              { id: 'denied', label: `Denied Access (${data?.failed_pdf_access_attempts.length ?? 0})` },
              { id: 'whatsapp', label: `WhatsApp PDF Logs (${data?.whatsapp_document_deliveries.length ?? 0})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSection(t.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                section === t.id
                  ? 'bg-navy-900 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter invoice, retailer, actor, status..."
          className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg sm:w-64"
        />
      </div>

      {/* Table Content */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          {loading ? (
            <div className="p-10 text-center text-xs text-slate-500">
              Loading original PDF &amp; delivery audit records...
            </div>
          ) : section === 'pdfs' || section === 'missing' ? (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                <tr>
                  <th className="px-3.5 py-3">Invoice</th>
                  <th className="px-3.5 py-3">Distributor</th>
                  <th className="px-3.5 py-3">Retailer Mapping</th>
                  <th className="px-3.5 py-3 text-right">Amount</th>
                  <th className="px-3.5 py-3">Original PDF Status</th>
                  <th className="px-3.5 py-3">WhatsApp</th>
                  <th className="px-3.5 py-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(section === 'missing' ? filteredMissing : filteredPdfs).length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                      {section === 'missing'
                        ? 'No missing or corrupted original PDFs detected.'
                        : 'No invoices match your filter.'}
                    </td>
                  </tr>
                ) : (
                  (section === 'missing' ? filteredMissing : filteredPdfs).map((row) => (
                    <tr key={row.invoice_id} className="hover:bg-slate-50">
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <div className="font-mono font-semibold text-slate-900">{row.invoice_number}</div>
                        <div className="text-[10px] text-slate-500">
                          {row.invoice_date || '—'}
                          {row.due_date ? ` · Due ${row.due_date}` : ''}
                        </div>
                        {row.distributor_hidden && (
                          <span className="inline-block mt-0.5 text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                            Hidden by Distributor (Preserved)
                          </span>
                        )}
                      </td>
                      <td className="px-3.5 py-3 text-slate-700 whitespace-nowrap">
                        <div>{row.distributor_name}</div>
                        <div className="text-[10px] font-mono text-slate-400">{row.distributor_id}</div>
                      </td>
                      <td className="px-3.5 py-3 text-slate-800 whitespace-nowrap">
                        <div className="font-medium">{row.retailer_name}</div>
                        <div className="text-[10px] font-mono text-slate-400">
                          {row.retailer_id || 'UNMAPPED'}
                          {row.retailer_mobile ? ` · ${row.retailer_mobile}` : ''}
                        </div>
                      </td>
                      <td className="px-3.5 py-3 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                        {formatINR(row.invoice_amount)}
                      </td>
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {row.pdf_available ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          ) : (
                            <FileWarning className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                          )}
                          <span
                            className={`font-semibold ${
                              row.pdf_available ? 'text-emerald-700' : 'text-rose-700'
                            }`}
                          >
                            {row.availability_label}
                          </span>
                        </div>
                        <div className="text-[10px] font-mono text-slate-400 truncate max-w-[200px]">
                          {row.original_file_name || row.original_file_path || 'No file path'}
                        </div>
                      </td>
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <WhatsAppStatusText status={row.whatsapp_status} />
                      </td>
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setViewingInvoice({
                                invoiceId: row.invoice_id,
                                invoiceNumber: row.invoice_number,
                                retailerName: row.retailer_name,
                                invoiceDate: row.invoice_date,
                                dueDate: row.due_date,
                                invoiceAmount: row.invoice_amount,
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-navy-900 bg-slate-100 border border-slate-200 rounded hover:bg-slate-200"
                          >
                            <Eye className="w-3 h-3" />
                            View PDF
                          </button>
                          {!row.pdf_available && (
                            <button
                              type="button"
                              disabled={repairingId === row.invoice_id}
                              onClick={() => void handleRepairStorage(row.invoice_id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-amber-900 bg-amber-50 border border-amber-200 rounded hover:bg-amber-100 disabled:opacity-50"
                            >
                              <Wrench className="w-3 h-3" />
                              Repair
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          ) : section === 'access' || section === 'denied' ? (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                <tr>
                  <th className="px-3.5 py-3">Timestamp</th>
                  <th className="px-3.5 py-3">Invoice ID</th>
                  <th className="px-3.5 py-3">Actor</th>
                  <th className="px-3.5 py-3">Action</th>
                  <th className="px-3.5 py-3">Outcome</th>
                  <th className="px-3.5 py-3">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredAccess.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                      {section === 'denied'
                        ? 'No failed or denied PDF access attempts recorded.'
                        : 'No document access history recorded yet.'}
                    </td>
                  </tr>
                ) : (
                  filteredAccess.map((evt) => (
                    <tr key={evt.access_id} className="hover:bg-slate-50">
                      <td className="px-3.5 py-3 text-slate-500 whitespace-nowrap">
                        {formatFirestoreTimestamp(evt.created_at)}
                      </td>
                      <td className="px-3.5 py-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                        {evt.invoice_id}
                      </td>
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <span className="font-semibold text-slate-800 uppercase text-[10px]">
                          {evt.actor_role}
                        </span>
                        <div className="text-[10px] font-mono text-slate-400">
                          {evt.actor_email || evt.actor_uid}
                        </div>
                      </td>
                      <td className="px-3.5 py-3 text-slate-700 whitespace-nowrap">
                        {evt.action.replace(/_/g, ' ')}
                      </td>
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-semibold ${
                            evt.outcome === 'GRANTED'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : evt.outcome === 'DENIED'
                                ? 'bg-red-50 text-red-800 border-red-200'
                                : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {evt.outcome === 'DENIED' && <ShieldAlert className="w-3 h-3" />}
                          {evt.outcome === 'MISSING_DOCUMENT' && <AlertTriangle className="w-3 h-3" />}
                          {evt.outcome}
                        </span>
                      </td>
                      <td className="px-3.5 py-3 text-slate-600 max-w-md">{evt.reason}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                <tr>
                  <th className="px-3.5 py-3">Invoice</th>
                  <th className="px-3.5 py-3">Recipient</th>
                  <th className="px-3.5 py-3">Document</th>
                  <th className="px-3.5 py-3">Status</th>
                  <th className="px-3.5 py-3">Sent / Delivered / Read</th>
                  <th className="px-3.5 py-3">Failure Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredWa.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                      No WhatsApp document delivery logs recorded yet.
                    </td>
                  </tr>
                ) : (
                  filteredWa.map((l) => (
                    <tr key={l.log_id} className="hover:bg-slate-50">
                      <td className="px-3.5 py-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                        <div>{l.invoice_number || l.invoice_id}</div>
                        <div className="text-[10px] text-slate-400">{l.provider_message_id || l.zoho_message_id || '—'}</div>
                      </td>
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <div className="font-mono text-slate-800">{l.recipient_phone || '—'}</div>
                        <div className="text-[10px] text-slate-500">{l.retailer_name || l.retailer_id}</div>
                      </td>
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <div className="font-mono text-[11px] text-slate-800">{l.document_name || '—'}</div>
                        <div className="text-[10px] text-slate-400">{l.message_type || 'INVOICE_ORIGINAL_PDF'}</div>
                      </td>
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <WhatsAppStatusText status={l.status} />
                      </td>
                      <td className="px-3.5 py-3 text-[11px] text-slate-600 whitespace-nowrap">
                        <div>S: {formatFirestoreTimestamp(l.sent_at)}</div>
                        <div>D: {formatFirestoreTimestamp(l.delivered_at)}</div>
                        <div>R: {formatFirestoreTimestamp(l.read_at)}</div>
                      </td>
                      <td className="px-3.5 py-3 text-red-700 max-w-xs truncate" title={l.failure_reason || l.error_message || ''}>
                        {l.failure_reason || l.error_message || '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <OriginalInvoicePdfModal target={viewingInvoice} onClose={() => setViewingInvoice(null)} />
    </div>
  );
}
