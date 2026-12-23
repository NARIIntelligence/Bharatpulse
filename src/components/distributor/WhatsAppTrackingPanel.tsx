import React, { useMemo, useState } from 'react';
import { FileText, RefreshCw, Search } from 'lucide-react';
import type { WhatsAppLog } from '../../types/domain';
import { formatFirestoreTimestamp } from '../../services/firestoreService';
import { syncZohoWebhookEvents } from '../../services/apiClient';
import { computeWhatsAppTrackingSummary } from '../../utils/platformUpgrade';

interface Props {
  logs: WhatsAppLog[];
  title?: string;
  showDistributorColumn?: boolean;
  onRetry?: (log: WhatsAppLog) => Promise<void> | void;
  loading?: boolean;
}

const STATUS_BADGE: Record<string, string> = {
  QUEUED: 'bg-slate-100 text-slate-700 border-slate-200',
  DOCUMENT_PREPARED: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  SENT: 'bg-blue-50 text-blue-800 border-blue-200',
  DELIVERED: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  READ: 'bg-teal-50 text-teal-800 border-teal-200',
  RETRY_PENDING: 'bg-amber-50 text-amber-800 border-amber-200',
  DOCUMENT_MISSING: 'bg-rose-50 text-rose-800 border-rose-200',
  DELIVERY_BLOCKED: 'bg-amber-50 text-amber-800 border-amber-200',
  FAILED: 'bg-red-50 text-red-800 border-red-200',
  PROCESS_FAILED: 'bg-red-50 text-red-800 border-red-200',
  BLOCKED_UNVERIFIED_RECIPIENT: 'bg-orange-50 text-orange-800 border-orange-200',
  SKIPPED_TEST_DOCUMENT: 'bg-slate-100 text-slate-600 border-slate-200',
};

const STATUS_LABEL: Record<string, string> = {
  QUEUED: 'Queued',
  DOCUMENT_PREPARED: 'Document Prepared',
  SENT: 'Sent',
  DELIVERED: 'Delivered',
  READ: 'Read',
  RETRY_PENDING: 'Retry Pending',
  DOCUMENT_MISSING: 'Document Missing',
  DELIVERY_BLOCKED: 'Delivery Blocked',
  FAILED: 'Failed',
  PROCESS_FAILED: 'Process Failed',
  BLOCKED_UNVERIFIED_RECIPIENT: 'Blocked — No Mobile',
  SKIPPED_TEST_DOCUMENT: 'Skipped — Test Doc',
};

export function WhatsAppTrackingPanel({
  logs,
  title = 'WhatsApp Delivery Tracking',
  showDistributorColumn = false,
  onRetry,
  loading = false,
}: Props) {
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [syncingCallbacks, setSyncingCallbacks] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  const summary = useMemo(() => computeWhatsAppTrackingSummary(logs), [logs]);

  const filtered = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return logs.filter((log) => {
      if (statusFilter !== 'ALL') {
        if (statusFilter === 'FAILED') {
          if (
            ![
              'FAILED',
              'PROCESS_FAILED',
              'BLOCKED_UNVERIFIED_RECIPIENT',
              'DELIVERY_BLOCKED',
            ].includes(log.status)
          ) {
            return false;
          }
        } else if (log.status !== statusFilter) {
          return false;
        }
      }
      if (q) {
        const hay = `${log.invoice_number || ''} ${log.invoice_id} ${log.retailer_name || ''} ${log.recipient_phone} ${log.provider_message_id || ''} ${log.zoho_message_id || ''} ${log.document_name || ''} ${log.distributor_id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (dateFrom || dateTo) {
        const ts = typeof log.created_at === 'string' ? log.created_at.slice(0, 10) : '';
        if (dateFrom && ts && ts < dateFrom) return false;
        if (dateTo && ts && ts > dateTo) return false;
      }
      return true;
    });
  }, [logs, searchTerm, statusFilter, dateFrom, dateTo]);

  const handleRetryClick = async (log: WhatsAppLog) => {
    if (!onRetry) return;
    setRetryingId(log.log_id);
    try {
      await onRetry(log);
    } finally {
      setRetryingId(null);
    }
  };

  const handleSyncCallbacks = async () => {
    setSyncingCallbacks(true);
    setSyncMessage(null);
    try {
      const res = await syncZohoWebhookEvents();
      setSyncMessage(res.message);
    } catch (err) {
      setSyncMessage(err instanceof Error ? err.message : 'Unable to sync Zoho callbacks.');
    } finally {
      setSyncingCallbacks(false);
    }
  };

  const kpis = [
    { label: 'Total Messages', value: summary.total, cls: 'text-slate-900' },
    { label: 'Queued', value: summary.queued, cls: 'text-slate-700' },
    { label: 'Doc Prepared', value: summary.documentPrepared, cls: 'text-indigo-700' },
    { label: 'Sent', value: summary.sent, cls: 'text-blue-700' },
    { label: 'Delivered', value: summary.delivered, cls: 'text-emerald-700' },
    { label: 'Read', value: summary.read, cls: 'text-teal-700' },
    { label: 'Failed', value: summary.failed, cls: 'text-red-700' },
    { label: 'Doc Missing', value: summary.documentMissing, cls: 'text-rose-700' },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold text-slate-900">{title}</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Live Zoho CPaaS original-PDF delivery tracking. Delivered and Read update strictly from real provider callbacks
            (Delivery Rate: <span className="font-semibold text-slate-700">{summary.deliveryRatePct}%</span>).
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleSyncCallbacks()}
          disabled={syncingCallbacks}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncingCallbacks ? 'animate-spin' : ''}`} />
          Sync Zoho Callbacks
        </button>
      </div>

      {syncMessage && (
        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700">
          {syncMessage}
        </div>
      )}

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
        {kpis.map((k) => (
          <div key={k.label} className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-500 truncate">{k.label}</div>
            <div className={`text-2xl font-bold mt-1 tabular-nums ${k.cls}`}>{k.value}</div>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search invoice, retailer, mobile, PDF..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
        >
          <option value="ALL">All Statuses</option>
          <option value="QUEUED">Queued</option>
          <option value="DOCUMENT_PREPARED">Document Prepared</option>
          <option value="SENT">Sent</option>
          <option value="DELIVERED">Delivered</option>
          <option value="READ">Read</option>
          <option value="DOCUMENT_MISSING">Document Missing</option>
          <option value="RETRY_PENDING">Retry Pending</option>
          <option value="FAILED">Failed / Blocked</option>
        </select>
        <input
          type="date"
          value={dateFrom}
          onChange={(e) => setDateFrom(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
          aria-label="From date"
        />
        <input
          type="date"
          value={dateTo}
          onChange={(e) => setDateTo(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
          aria-label="To date"
        />
      </div>

      {/* Invoice-wise Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-3.5 py-3 whitespace-nowrap">Invoice / Msg ID</th>
                {showDistributorColumn && <th className="px-3.5 py-3 whitespace-nowrap">Distributor</th>}
                <th className="px-3.5 py-3 whitespace-nowrap">Retailer</th>
                <th className="px-3.5 py-3 whitespace-nowrap">Original PDF</th>
                <th className="px-3.5 py-3 whitespace-nowrap">WhatsApp #</th>
                <th className="px-3.5 py-3 whitespace-nowrap">Status</th>
                <th className="px-3.5 py-3 whitespace-nowrap">Sent</th>
                <th className="px-3.5 py-3 whitespace-nowrap">Delivered</th>
                <th className="px-3.5 py-3 whitespace-nowrap">Read</th>
                <th className="px-3.5 py-3 whitespace-nowrap">Failure Reason</th>
                {onRetry && <th className="px-3.5 py-3 whitespace-nowrap">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={showDistributorColumn ? 11 : 10} className="px-4 py-10 text-center text-slate-500">
                    Loading live WhatsApp logs...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={showDistributorColumn ? 11 : 10} className="px-4 py-10 text-center text-slate-500">
                    No WhatsApp delivery records match your filters.
                  </td>
                </tr>
              ) : (
                filtered.map((log) => {
                  const providerId = log.provider_message_id || log.zoho_message_id || '';
                  const failureText = log.failure_reason || log.error_message || '';
                  return (
                    <tr key={log.log_id} className="hover:bg-slate-50">
                      <td className="px-3.5 py-3 font-semibold text-slate-900 whitespace-nowrap">
                        <div className="font-mono">{log.invoice_number || log.invoice_id}</div>
                        {providerId && (
                          <div className="text-[10px] font-mono text-slate-400">
                            {providerId.slice(0, 22)}
                          </div>
                        )}
                      </td>
                      {showDistributorColumn && (
                        <td className="px-3.5 py-3 text-slate-600 whitespace-nowrap">
                          {log.distributor_id}
                        </td>
                      )}
                      <td className="px-3.5 py-3 text-slate-800 whitespace-nowrap">
                        <div>{log.retailer_name || log.retailer_id || '—'}</div>
                        {log.invoice_amount != null && (
                          <div className="text-[10px] text-slate-500 tabular-nums">
                            ₹{Number(log.invoice_amount).toLocaleString('en-IN')}
                          </div>
                        )}
                      </td>
                      <td className="px-3.5 py-3 text-slate-700 whitespace-nowrap">
                        {log.document_name ? (
                          <span className="inline-flex items-center gap-1 font-mono text-[11px]">
                            <FileText className="w-3 h-3 text-slate-400" />
                            {log.document_name.slice(0, 28)}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                        {log.message_type && (
                          <div className="text-[10px] text-slate-400">
                            {log.message_type.replace(/_/g, ' ')}
                          </div>
                        )}
                      </td>
                      <td className="px-3.5 py-3 font-mono text-slate-700 whitespace-nowrap">
                        {log.recipient_phone || '—'}
                      </td>
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                            STATUS_BADGE[log.status] || 'bg-slate-100 text-slate-700 border-slate-200'
                          }`}
                        >
                          {STATUS_LABEL[log.status] || log.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="px-3.5 py-3 text-slate-600 whitespace-nowrap">
                        {formatFirestoreTimestamp(log.sent_at || (log.status === 'SENT' ? log.updated_at : null))}
                      </td>
                      <td className="px-3.5 py-3 text-slate-600 whitespace-nowrap">
                        {formatFirestoreTimestamp(log.delivered_at)}
                      </td>
                      <td className="px-3.5 py-3 text-slate-600 whitespace-nowrap">
                        {formatFirestoreTimestamp(log.read_at)}
                      </td>
                      <td className="px-3.5 py-3 text-red-700 max-w-[220px] truncate" title={failureText}>
                        {failureText || '—'}
                      </td>
                      {onRetry && (
                        <td className="px-3.5 py-3 whitespace-nowrap">
                          {['FAILED', 'PROCESS_FAILED', 'RETRY_PENDING', 'DOCUMENT_MISSING'].includes(
                            log.status
                          ) ? (
                            <button
                              type="button"
                              disabled={retryingId === log.log_id}
                              onClick={() => handleRetryClick(log)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-100 disabled:opacity-50"
                            >
                              <RefreshCw className={`w-3 h-3 ${retryingId === log.log_id ? 'animate-spin' : ''}`} />
                              Retry
                            </button>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
