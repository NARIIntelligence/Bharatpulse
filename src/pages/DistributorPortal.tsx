import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  Download,
  Eye,
  EyeOff,
  FileText,
  FileUp,
  IndianRupee,
  LayoutDashboard,
  LogOut,
  MapPin,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Search,
  Store,
  Trash2,
  Upload,
  UserCheck,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  hideDistributorInvoice,
  listDistributors,
  listDistributorInvoices,
  subscribeDistributorFieldAgentAssignments,
  subscribeDistributorFieldAgents,
  subscribeDistributorInvoiceAssignments,
  subscribeDistributorRetailerMappings,
  subscribeDistributorSubscription,
  subscribeDistributorTerritories,
  subscribeDistributorWhatsAppLogs,
  subscribeFieldCollections,
  subscribeSubscriptionPayments,
} from '../services/firestoreService';
import {
  downloadAuthorizedInvoicePdf,
  ensureDistributorTrialOnBackend,
  fetchDistributorMappedRetailers,
  InvoiceUploadError,
  reconcilePendingUploadRecord,
  reuploadOriginalInvoiceDocument,
  uploadDistributorInvoiceToStorage,
  type MappedRetailerSummaryItem,
} from '../services/apiClient';
import {
  OriginalInvoicePdfModal,
  type OriginalInvoiceViewerTarget,
} from '../components/OriginalInvoicePdfModal';
import type {
  Distributor,
  DistributorAgentTerritory,
  DistributorSubscription,
  FieldAgent,
  FieldAgentRetailerAssignment,
  FieldCollection,
  Invoice,
  InvoiceCollectionAssignment,
  SubscriptionPayment,
  WhatsAppLog,
} from '../types/domain';
import { evaluateSubscriptionState } from '../utils/platformUpgrade';
import { WhatsAppTrackingPanel } from '../components/distributor/WhatsAppTrackingPanel';
import { FieldAgentsPanel } from '../components/distributor/FieldAgentsPanel';
import { FieldCollectionsPanel } from '../components/distributor/FieldCollectionsPanel';
import { SubscriptionBillingPanel } from '../components/distributor/SubscriptionBillingPanel';
import { MyRetailersPanel } from '../components/distributor/MyRetailersPanel';
import { FieldAgentAssignmentsPanel } from '../components/distributor/FieldAgentAssignmentsPanel';
import { RetailerOutstandingPanel } from '../components/distributor/RetailerOutstandingPanel';
import { TerritoryManagementPanel } from '../components/distributor/TerritoryManagementPanel';
import { CollectionControlCentrePanel } from '../components/distributor/CollectionControlCentrePanel';
import { formatTimestamp, filterDistributorVisibleInvoices } from '../utils/invoiceLogic';
import { MAPPING_OUTCOME_LABELS } from '../utils/retailerMapping';
import {
  CORE_ACCEPT_ATTRIBUTE,
  loadPendingUploadRecoveries,
  removePendingUploadRecovery,
  savePendingUploadRecovery,
  validateUploadFile,
  type PendingUploadRecovery,
} from '../utils/uploadHelpers';

type QueueItemStatus = 'pending' | 'uploading' | 'completed' | 'failed';

interface UploadQueueItem {
  id: string;
  file: File;
  status: QueueItemStatus;
  progress: number;
  stageLabel: string;
  error?: string;
  invoiceId?: string;
  storagePath?: string;
  fileHash?: string;
  storageSucceeded?: boolean;
  queueWarning?: string;
}

function makeQueueId(file: File, index: number): string {
  return `${file.name}-${file.size}-${file.lastModified}-${index}-${Date.now()}`;
}

export function DistributorPortal() {
  const { profile, logout } = useAuth();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [distributor, setDistributor] = useState<Distributor | null>(null);
  const [allOwnInvoices, setAllOwnInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successBanner, setSuccessBanner] = useState<string | null>(null);

  const [queueItems, setQueueItems] = useState<UploadQueueItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [pendingRecoveries, setPendingRecoveries] = useState<PendingUploadRecovery[]>([]);
  const [recoveringId, setRecoveringId] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [hidingId, setHidingId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<
    | 'invoices'
    | 'controlCentre'
    | 'retailers'
    | 'outstanding'
    | 'territories'
    | 'whatsapp'
    | 'agents'
    | 'assignments'
    | 'collections'
    | 'subscription'
  >('invoices');
  const [statementRetailerId, setStatementRetailerId] = useState<string | null>(null);
  const [arRefreshToken, setArRefreshToken] = useState(0);
  const [mappedRetailers, setMappedRetailers] = useState<MappedRetailerSummaryItem[]>([]);
  const [mappedRetailersError, setMappedRetailersError] = useState<string | null>(null);
  const [retailersLoading, setRetailersLoading] = useState(false);
  const [assignments, setAssignments] = useState<FieldAgentRetailerAssignment[]>([]);
  const [territories, setTerritories] = useState<DistributorAgentTerritory[]>([]);
  const [invoiceAssignments, setInvoiceAssignments] = useState<InvoiceCollectionAssignment[]>([]);
  const [waLogs, setWaLogs] = useState<WhatsAppLog[]>([]);
  const [subscription, setSubscription] = useState<DistributorSubscription | null>(null);
  const [subPayments, setSubPayments] = useState<SubscriptionPayment[]>([]);
  const [fieldAgents, setFieldAgents] = useState<FieldAgent[]>([]);
  const [fieldCollections, setFieldCollections] = useState<FieldCollection[]>([]);
  const [viewingInvoice, setViewingInvoice] = useState<OriginalInvoiceViewerTarget | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const handleDownloadOriginal = async (inv: Invoice) => {
    setDownloadingId(inv.invoice_id);
    setError(null);
    try {
      await downloadAuthorizedInvoicePdf(
        inv.invoice_id,
        inv.original_file_name || `${inv.invoice_number || inv.invoice_id}.pdf`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to download the original invoice PDF.'
      );
    } finally {
      setDownloadingId(null);
    }
  };

  const refreshMappedRetailers = useCallback(async () => {
    if (!profile?.entity_id) return;
    setRetailersLoading(true);
    try {
      const mappedRes = await fetchDistributorMappedRetailers();
      setMappedRetailers(mappedRes.items || []);
      setMappedRetailersError(null);
    } catch (err) {
      setMappedRetailersError(
        err instanceof Error ? err.message : 'Unable to load mapped retailers.',
      );
    } finally {
      setRetailersLoading(false);
    }
  }, [profile?.entity_id]);

  useEffect(() => {
    const distId = profile?.entity_id;
    if (!distId) return;
    ensureDistributorTrialOnBackend(distId).catch(() => {});
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRetailerRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        void refreshMappedRetailers();
      }, 250);
    };

    const u1 = subscribeDistributorWhatsAppLogs(distId, setWaLogs, () => {});
    const u2 = subscribeDistributorSubscription(distId, setSubscription, () => {});
    const u3 = subscribeSubscriptionPayments(distId, setSubPayments, () => {});
    const u4 = subscribeDistributorFieldAgents(distId, setFieldAgents, () => {});
    const u5 = subscribeFieldCollections(distId, setFieldCollections, () => {});
    const u6 = subscribeDistributorRetailerMappings(
      distId,
      () => scheduleRetailerRefresh(),
      (err) => setMappedRetailersError(err.message),
    );
    const u7 = subscribeDistributorFieldAgentAssignments(
      distId,
      (rows) => {
        setAssignments(rows);
        scheduleRetailerRefresh();
      },
      (err) => setMappedRetailersError(err.message),
    );
    const u8 = subscribeDistributorTerritories(distId, setTerritories, () => {});
    const u9 = subscribeDistributorInvoiceAssignments(distId, setInvoiceAssignments, () => {});
    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      u1();
      u2();
      u3();
      u4();
      u5();
      u6();
      u7();
      u8();
      u9();
    };
  }, [profile?.entity_id, refreshMappedRetailers]);

  const evaluatedSub = useMemo(
    () =>
      evaluateSubscriptionState({
        subscription,
        pendingPayments: subPayments,
      }),
    [subscription, subPayments],
  );

  const refreshRecoveries = useCallback(() => {
    if (!profile?.entity_id) return;
    setPendingRecoveries(loadPendingUploadRecoveries(profile.entity_id));
  }, [profile?.entity_id]);

  const loadData = useCallback(async () => {
    if (!profile?.entity_id) return;
    setLoading(true);
    setError(null);
    setMappedRetailersError(null);
    try {
      const [distsRes, invsRes, mappedRes] = await Promise.allSettled([
        listDistributors(profile.entity_id),
        listDistributorInvoices(profile.entity_id),
        fetchDistributorMappedRetailers(),
      ]);

      if (distsRes.status === 'fulfilled') {
        setDistributor(distsRes.value[0] || null);
      } else {
        setError(
          distsRes.reason instanceof Error
            ? distsRes.reason.message
            : 'Unable to load distributor profile.',
        );
      }

      if (invsRes.status === 'fulfilled') {
        setAllOwnInvoices(invsRes.value);
      } else {
        setError(
          invsRes.reason instanceof Error
            ? invsRes.reason.message
            : 'Unable to load upload history.',
        );
      }

      if (mappedRes.status === 'fulfilled') {
        setMappedRetailers(mappedRes.value.items || []);
        setMappedRetailersError(null);
      } else {
        setMappedRetailersError(
          mappedRes.reason instanceof Error
            ? mappedRes.reason.message
            : 'Unable to load mapped retailers.',
        );
      }
    } finally {
      setLoading(false);
    }
  }, [profile?.entity_id]);

  useEffect(() => {
    loadData();
    refreshRecoveries();
  }, [loadData, refreshRecoveries]);

  // Only show uploads where distributor_visibility === true
  const visibleUploads = useMemo(() => {
    if (!profile?.entity_id) return [];
    return filterDistributorVisibleInvoices(allOwnInvoices, profile.entity_id);
  }, [allOwnInvoices, profile?.entity_id]);

  const filteredUploads = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return visibleUploads;
    return visibleUploads.filter((inv) => {
      const fileName = (inv.original_file_name || inv.invoice_id).toLowerCase();
      return fileName.includes(q) || inv.invoice_id.toLowerCase().includes(q);
    });
  }, [visibleUploads, searchTerm]);

  const updateQueueItem = useCallback((id: string, patch: Partial<UploadQueueItem>) => {
    setQueueItems((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    const newItems: UploadQueueItem[] = files.map((file, idx) => {
      const validation = validateUploadFile(file);
      if (!validation.ok) {
        return {
          id: makeQueueId(file, idx),
          file,
          status: 'failed',
          progress: 0,
          stageLabel: 'Upload failed.',
          error: validation.error || 'Invalid file.',
        };
      }
      return {
        id: makeQueueId(file, idx),
        file,
        status: 'pending',
        progress: 0,
        stageLabel: 'Ready to upload',
      };
    });

    // Keep any previously failed retryable items; replace completed items only when user picks fresh files
    setQueueItems((prev) => [
      ...prev.filter((item) => item.status === 'pending' || item.status === 'failed'),
      ...newItems,
    ]);
    setSuccessBanner(null);
    setError(null);

    // Allow selecting the same file again after fixing/clearing
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const removeQueueItem = (id: string) => {
    setQueueItems((prev) => prev.filter((item) => item.id !== id));
  };

  const uploadSingleItem = useCallback(
    async (item: UploadQueueItem): Promise<boolean> => {
      if (!profile?.entity_id) {
        updateQueueItem(item.id, {
          status: 'failed',
          stageLabel: 'Upload failed.',
          error: 'Distributor account profile is not loaded. Refresh or sign in again.',
        });
        return false;
      }

      const preCheck = validateUploadFile(item.file);
      if (!preCheck.ok) {
        updateQueueItem(item.id, {
          status: 'failed',
          progress: 0,
          stageLabel: 'Upload failed.',
          error: preCheck.error || 'Invalid file.',
        });
        return false;
      }

      updateQueueItem(item.id, {
        status: 'uploading',
        progress: item.storageSucceeded ? 88 : 1,
        stageLabel: item.storageSucceeded ? 'Saving invoice record...' : 'Uploading...',
        error: undefined,
      });

      try {
        const res = await uploadDistributorInvoiceToStorage({
          file: item.file,
          distributorId: profile.entity_id,
          distributorName: distributor?.name || profile.display_name || '',
          existingInvoiceId: item.invoiceId,
          existingStoragePath: item.storagePath,
          existingFileHash: item.fileHash,
          skipStorageIfAlreadyUploaded: Boolean(item.storageSucceeded),
          onProgress: (upd) => {
            updateQueueItem(item.id, {
              progress: upd.progress,
              stageLabel: upd.label,
              invoiceId: upd.invoiceId || item.invoiceId,
              storagePath: upd.storagePath || item.storagePath,
            });
          },
        });

        updateQueueItem(item.id, {
          status: 'completed',
          progress: 100,
          stageLabel: 'Upload completed.',
          invoiceId: res.invoice_id,
          storagePath: res.original_file_path,
          fileHash: res.file_hash,
          storageSucceeded: true,
          queueWarning: res.queue_warning,
          error: undefined,
        });
        refreshRecoveries();
        return true;
      } catch (err) {
        if (err instanceof InvoiceUploadError) {
          updateQueueItem(item.id, {
            status: 'failed',
            progress: err.storageSucceeded ? 85 : 0,
            stageLabel: 'Upload failed.',
            error: err.message,
            invoiceId: err.invoiceId || item.invoiceId,
            storagePath: err.storagePath || item.storagePath,
            storageSucceeded: err.storageSucceeded,
          });
        } else {
          updateQueueItem(item.id, {
            status: 'failed',
            progress: item.storageSucceeded ? 85 : 0,
            stageLabel: 'Upload failed.',
            error: err instanceof Error ? err.message : 'Upload failed.',
          });
        }
        refreshRecoveries();
        return false;
      }
    },
    [distributor?.name, profile?.display_name, profile?.entity_id, refreshRecoveries, updateQueueItem]
  );

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const candidates = queueItems.filter(
      (item) => item.status === 'pending' || (item.status === 'failed' && validateUploadFile(item.file).ok)
    );
    if (candidates.length === 0) {
      setError('Select a valid invoice PDF or image to upload.');
      return;
    }

    setUploading(true);
    setError(null);
    setSuccessBanner(null);

    let uploadedCount = 0;
    let failedCount = 0;

    for (const item of candidates) {
      const ok = await uploadSingleItem(item);
      if (ok) {
        uploadedCount += 1;
      } else {
        failedCount += 1;
      }
    }

    setUploading(false);

    if (uploadedCount > 0) {
      setSuccessBanner(
        uploadedCount === 1
          ? 'Upload completed. Invoice saved to Firebase Storage and Firestore.'
          : `${uploadedCount} invoices uploaded successfully.`
      );
      await loadData();
    }
    if (failedCount > 0) {
      setError(
        `${failedCount} file${failedCount === 1 ? '' : 's'} failed to upload. Review the error below and click Retry Upload.`
      );
    }
  };

  const handleRetryItem = async (item: UploadQueueItem) => {
    if (uploading) return;
    setUploading(true);
    setError(null);
    setSuccessBanner(null);
    const ok = await uploadSingleItem(item);
    setUploading(false);
    if (ok) {
      setSuccessBanner('Upload completed. Invoice saved to Firebase Storage and Firestore.');
      await loadData();
    }
  };

  const handleRecoverPendingRecord = async (entry: PendingUploadRecovery) => {
    setRecoveringId(entry.invoice_id);
    setError(null);
    setSuccessBanner(null);
    try {
      await reconcilePendingUploadRecord(entry);
      refreshRecoveries();
      setSuccessBanner(`Recovered uploaded invoice "${entry.original_file_name}" into your history.`);
      await loadData();
    } catch (err) {
      const errText =
        err instanceof Error ? err.message : 'Failed to recover pending upload.';
      savePendingUploadRecovery({ ...entry, last_error: errText });
      refreshRecoveries();
      setError(`Recovery failed for ${entry.original_file_name}: ${errText}`);
    } finally {
      setRecoveringId(null);
    }
  };

  const handleDismissPendingRecord = (invoiceId: string) => {
    removePendingUploadRecovery(invoiceId);
    refreshRecoveries();
  };

  const handleHide = async (inv: Invoice) => {
    if (!profile) return;
    setHidingId(inv.invoice_id);
    setError(null);
    try {
      await hideDistributorInvoice(inv, profile);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to hide upload.');
    } finally {
      setHidingId(null);
    }
  };

  const handleReuploadOriginal = async (inv: Invoice, file: File) => {
    setError(null);
    setSuccessBanner(null);
    try {
      await reuploadOriginalInvoiceDocument({
        invoiceId: inv.invoice_id,
        distributorId: inv.distributor_id,
        file,
      });
      setSuccessBanner(
        `Original PDF restored for ${inv.original_file_name || inv.invoice_id} in permanent vault.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to re-upload original PDF.');
    }
  };

  const actionableCount = useMemo(
    () =>
      queueItems.filter(
        (item) => item.status === 'pending' || (item.status === 'failed' && validateUploadFile(item.file).ok)
      ).length,
    [queueItems]
  );

  const missingDistributorAccount =
    !loading && (!profile?.entity_id || !distributor || distributor.status !== 'active');

  if (!profile) return null;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Clean Top Bar */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <span className="text-base font-bold font-display text-navy-900 block truncate">
              RetailPulse AI
            </span>
            <span className="text-xs text-slate-500 block truncate">
              Distributor Upload Portal · {distributor?.name || profile.display_name}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                loadData();
                refreshRecoveries();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
            <button
              type="button"
              onClick={logout}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl w-full mx-auto p-4 sm:p-6 space-y-6 flex-1">
        {/* Clean Distributor Module Tabs */}
        <nav className="flex items-center gap-1 border-b border-slate-200 overflow-x-auto bg-white px-3 pt-2 rounded-t-xl">
          {[
            { id: 'invoices', label: 'Invoices & Upload', icon: FileUp },
            { id: 'controlCentre', label: `Collection Control (${invoiceAssignments.filter((a) => a.status !== 'REASSIGNED').length})`, icon: LayoutDashboard },
            { id: 'retailers', label: `My Retailers (${mappedRetailers.length})`, icon: Store },
            { id: 'outstanding', label: 'Outstanding & Payments', icon: IndianRupee },
            { id: 'territories', label: `Territories (${territories.filter((t) => t.status === 'ACTIVE').length})`, icon: MapPin },
            { id: 'whatsapp', label: `WhatsApp Tracking (${waLogs.length})`, icon: MessageSquare },
            { id: 'agents', label: `Field Agents (${fieldAgents.length})`, icon: Users },
            { id: 'assignments', label: 'Agent Assignments', icon: UserCheck },
            { id: 'collections', label: `Field Collections (${fieldCollections.length})`, icon: IndianRupee },
            { id: 'subscription', label: 'Subscription & Billing', icon: CreditCard },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  if (tab.id !== 'outstanding') setStatementRetailerId(null);
                  setActiveTab(tab.id as typeof activeTab);
                }}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors whitespace-nowrap ${
                  active
                    ? 'border-navy-900 text-navy-900'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {tab.label}
              </button>
            );
          })}
        </nav>

        {/* Subscription Status Banner */}
        {evaluatedSub.showRenewalBanner && activeTab !== 'subscription' && (
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-950">
            <span>
              <strong>{evaluatedSub.badgeLabel}</strong> — All invoice history, retailers, and
              field agent data remain intact.
              {!evaluatedSub.isUploadAllowed ? ' New uploads paused until renewed.' : ''}
            </span>
            <button
              type="button"
              onClick={() => setActiveTab('subscription')}
              className="px-3 py-1.5 font-semibold bg-amber-900 text-white rounded-lg hover:bg-amber-800 whitespace-nowrap self-start sm:self-auto"
            >
              Renew Subscription (₹1,999)
            </button>
          </div>
        )}

        {activeTab === 'controlCentre' && (
          <CollectionControlCentrePanel
            agents={fieldAgents}
            liveCollections={fieldCollections}
            onOpenRetailerStatement={(rid) => {
              setStatementRetailerId(rid);
              setActiveTab('outstanding');
            }}
            onDataMutated={() => {
              setArRefreshToken((n) => n + 1);
              void refreshMappedRetailers();
            }}
          />
        )}

        {activeTab === 'territories' && (
          <TerritoryManagementPanel
            agents={fieldAgents}
            territories={territories}
            onChanged={() => {
              setArRefreshToken((n) => n + 1);
              void refreshMappedRetailers();
            }}
          />
        )}

        {activeTab === 'retailers' && (
          <MyRetailersPanel
            items={mappedRetailers}
            agents={fieldAgents}
            loading={loading || retailersLoading}
            error={mappedRetailersError}
            onRefresh={loadData}
            onOpenStatement={(rid) => {
              setStatementRetailerId(rid);
              setActiveTab('outstanding');
            }}
          />
        )}

        {activeTab === 'outstanding' && (
          <RetailerOutstandingPanel
            distributorId={profile?.entity_id || undefined}
            distributorName={distributor?.name}
            initialRetailerId={statementRetailerId}
            refreshToken={arRefreshToken}
            onClearInitialRetailer={() => setStatementRetailerId(null)}
          />
        )}

        {activeTab === 'whatsapp' && <WhatsAppTrackingPanel logs={waLogs} />}
        {activeTab === 'agents' && profile && (
          <FieldAgentsPanel agents={fieldAgents} collections={fieldCollections} actor={profile} />
        )}
        {activeTab === 'assignments' && (
          <FieldAgentAssignmentsPanel
            agents={fieldAgents}
            retailers={mappedRetailers}
            assignments={assignments}
            collections={fieldCollections}
            onRefresh={loadData}
          />
        )}
        {activeTab === 'collections' && (
          <FieldCollectionsPanel
            collections={fieldCollections}
            onVerified={() => {
              setArRefreshToken((n) => n + 1);
              void refreshMappedRetailers();
            }}
          />
        )}
        {activeTab === 'subscription' && (
          <SubscriptionBillingPanel subscription={subscription} payments={subPayments} />
        )}

        {activeTab === 'invoices' && (
          <div className="space-y-6">
        {missingDistributorAccount && (
          <div
            role="alert"
            className="p-4 rounded-xl bg-red-50 border border-red-300 text-xs text-red-950 flex items-start gap-2.5"
          >
            <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-bold">Distributor account record is missing or inactive</p>
              <p className="break-words">
                Your login (<span className="font-mono">{profile.email}</span>) is linked to distributor ID{' '}
                <span className="font-mono font-semibold">{profile.entity_id || '(empty)'}</span>, which{' '}
                {!distributor ? 'does not exist in Firestore' : `has status "${distributor.status}"`}. Uploads are paused so files are not stranded. Ask the Admin to open the Admin Portal and click{' '}
                <span className="font-semibold">Restore</span> or <span className="font-semibold">Re-link</span> in the Distributor Account Repair banner, then click Refresh.
              </p>
            </div>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="p-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-start gap-2.5"
          >
            <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
        )}

        {successBanner && (
          <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900 flex items-center gap-2.5 font-semibold">
            <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
            <span>{successBanner}</span>
          </div>
        )}

        {/* Preserved Firebase Storage Upload Recovery Panel (Shown Only If Firestore Write Previously Failed) */}
        {pendingRecoveries.length > 0 && (
          <section className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-xs font-bold text-amber-950">
                  Uploaded Files Pending Record Recovery ({pendingRecoveries.length})
                </h2>
                <p className="text-xs text-amber-900 mt-0.5">
                  These PDFs reached Firebase Storage, but their Firestore invoice record needs reconciliation. No data was lost.
                </p>
              </div>
            </div>
            <div className="divide-y divide-amber-200/70 bg-white/80 rounded-lg border border-amber-200">
              {pendingRecoveries.map((entry) => (
                <div
                  key={entry.invoice_id}
                  className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 truncate">{entry.original_file_name}</p>
                    <p className="font-mono text-[11px] text-slate-500 break-all">
                      {entry.original_file_path}
                    </p>
                    {entry.last_error && (
                      <p className="text-[11px] text-red-700 mt-0.5 break-words">{entry.last_error}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={recoveringId === entry.invoice_id || missingDistributorAccount}
                      onClick={() => handleRecoverPendingRecord(entry)}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-amber-950 bg-amber-100 border border-amber-300 rounded-lg hover:bg-amber-200 disabled:opacity-50 whitespace-nowrap"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      {recoveringId === entry.invoice_id ? 'Recovering...' : 'Recover Record'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDismissPendingRecord(entry.invoice_id)}
                      title="Dismiss stale recovery item"
                      className="p-1.5 text-slate-400 hover:text-red-700 rounded-lg hover:bg-red-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Simple Upload-Only Invoice Card */}
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div>
            <h1 className="text-lg font-bold text-slate-950">Upload Invoice</h1>
            <p className="text-xs text-slate-600 mt-1">
              Select your invoice PDF or image and click Upload. No manual data entry is required.
            </p>
          </div>

          <form onSubmit={handleUploadSubmit} className="space-y-4">
            <div className="border-2 border-dashed border-slate-300 rounded-xl p-8 text-center bg-slate-50 space-y-3">
              <FileUp className="w-9 h-9 text-navy-800 mx-auto" />
              <div>
                <label
                  htmlFor="distributor-invoice-input"
                  className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-navy-900 bg-white border border-slate-300 rounded-lg ${
                    uploading || missingDistributorAccount
                      ? 'opacity-50 cursor-not-allowed'
                      : 'hover:bg-slate-100 cursor-pointer'
                  }`}
                >
                  Select Invoice PDF or Image
                </label>
                <input
                  ref={fileInputRef}
                  id="distributor-invoice-input"
                  type="file"
                  multiple
                  accept={CORE_ACCEPT_ATTRIBUTE}
                  onChange={handleFileChange}
                  disabled={uploading || missingDistributorAccount}
                  className="sr-only"
                />
              </div>
              <p className="text-xs text-slate-500">
                Supports PDF, JPG, PNG, WebP, or Tally XML bills (up to 15 MB per file).
              </p>
            </div>

            {queueItems.length > 0 && (
              <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                {queueItems.map((item) => {
                  const canRetry = item.status === 'failed' && validateUploadFile(item.file).ok;
                  return (
                    <div key={item.id} className="px-4 py-3 space-y-2 text-xs">
                      <div className="flex items-start sm:items-center justify-between gap-3">
                        <div className="min-w-0 flex items-center gap-2">
                          <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="font-medium text-slate-900 truncate">{item.file.name}</span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono text-slate-500">
                            {(item.file.size / 1024).toFixed(1)} KB
                          </span>
                          {item.status !== 'uploading' && (
                            <button
                              type="button"
                              onClick={() => removeQueueItem(item.id)}
                              title="Remove from queue"
                              className="p-1 text-slate-400 hover:text-red-600 rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Progress Bar (0%–100%) */}
                      {(item.status === 'uploading' || item.status === 'completed' || item.progress > 0) && (
                        <div className="space-y-1">
                          <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className={`h-full transition-all duration-200 ${
                                item.status === 'completed'
                                  ? 'bg-emerald-600'
                                  : item.status === 'failed'
                                  ? 'bg-red-500'
                                  : 'bg-navy-900'
                              }`}
                              style={{ width: `${Math.min(100, Math.max(0, item.progress))}%` }}
                            />
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span
                              className={
                                item.status === 'completed'
                                  ? 'font-semibold text-emerald-700'
                                  : item.status === 'failed'
                                  ? 'font-semibold text-red-700'
                                  : 'text-slate-600'
                              }
                            >
                              {item.stageLabel}
                            </span>
                            <span className="font-mono text-slate-500">{item.progress}%</span>
                          </div>
                        </div>
                      )}

                      {item.status === 'completed' && item.queueWarning && (
                        <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
                          File saved in Firebase Storage &amp; Firestore. Processing trigger note: {item.queueWarning}
                        </p>
                      )}

                      {item.status === 'failed' && item.error && (
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-red-50 border border-red-200 rounded-md px-3 py-2">
                          <span className="text-[11px] text-red-900 break-words">{item.error}</span>
                          {canRetry && (
                            <button
                              type="button"
                              disabled={uploading}
                              onClick={() => handleRetryItem(item)}
                              className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold text-red-900 bg-white border border-red-300 rounded-md hover:bg-red-100 disabled:opacity-50 whitespace-nowrap shrink-0"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Retry Upload
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
              <p className="text-xs text-slate-500">
                Uploaded bills are stored permanently for compliance.
              </p>
              <button
                type="submit"
                disabled={uploading || actionableCount === 0 || missingDistributorAccount}
                className="inline-flex items-center justify-center gap-2 px-6 py-2.5 text-sm font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50 whitespace-nowrap"
              >
                <Upload className="w-4 h-4" />
                {uploading
                  ? 'Uploading...'
                  : actionableCount > 1
                  ? `Upload ${actionableCount} Invoices`
                  : 'Upload Invoice'}
              </button>
            </div>
          </form>
        </section>

        {/* Recent Uploaded Invoices / Basic Upload History */}
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Recent Uploaded Invoices ({visibleUploads.length})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Basic upload history for your distributor account.
              </p>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search file name..."
                className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-navy-700"
              />
            </div>
          </div>

          {loading ? (
            <div className="p-8 text-xs text-slate-500">Loading upload history...</div>
          ) : filteredUploads.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <FileText className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="text-sm font-semibold text-slate-900">No uploaded invoices yet</p>
              <p className="text-xs text-slate-500">
                Select an invoice PDF or image above and click Upload Invoice to begin.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Invoice File</th>
                    <th className="py-3 px-4 font-semibold">Retailer &amp; ID</th>
                    <th className="py-3 px-4 font-semibold">Mapping Status</th>
                    <th className="py-3 px-4 font-semibold">Upload Date &amp; Time</th>
                    <th className="py-3 px-4 font-semibold">Upload Status</th>
                    <th className="py-3 px-4 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredUploads.map((inv) => {
                    const outcomeLabel = inv.mapping_outcome
                      ? MAPPING_OUTCOME_LABELS[inv.mapping_outcome]
                      : inv.mapping_status === 'AUTO_REGISTERED_AND_MAPPED'
                      ? MAPPING_OUTCOME_LABELS.NEW_RETAILER_CREATED_AND_MAPPED
                      : inv.mapping_status === 'MAPPED'
                      ? MAPPING_OUTCOME_LABELS.EXISTING_RETAILER_MAPPED
                      : inv.mapping_status === 'UNMATCHED_EXCEPTION' || inv.mapping_status === 'SELLER_DISTRIBUTOR_MISMATCH'
                      ? MAPPING_OUTCOME_LABELS.IDENTITY_VERIFICATION_REQUIRED
                      : 'Processing...';
                    const isException =
                      inv.mapping_outcome === 'IDENTITY_VERIFICATION_REQUIRED' ||
                      inv.mapping_status === 'UNMATCHED_EXCEPTION' ||
                      inv.mapping_status === 'SELLER_DISTRIBUTOR_MISMATCH';
                    return (
                    <tr key={inv.invoice_id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <p className="font-medium text-slate-900 truncate max-w-xs">
                          {inv.original_file_name || inv.invoice_id}
                        </p>
                        <p className="font-mono text-[11px] text-slate-400">
                          Ref: {inv.invoice_id}
                        </p>
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-900">{inv.retailer_name || 'Pending extraction'}</p>
                        <p className="font-mono text-[10px] text-slate-500">{inv.retailer_id || '—'}</p>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-block text-[10px] font-semibold px-2 py-0.5 rounded border whitespace-nowrap ${
                            isException
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : inv.retailer_id
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : 'bg-slate-100 text-slate-600 border-slate-200'
                          }`}
                        >
                          {outcomeLabel}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap">
                        {formatTimestamp(inv.created_at)}
                      </td>
                      <td className="py-3 px-4">
                        {inv.document_storage_status === 'MISSING' ||
                        inv.document_storage_status === 'CORRUPTED' ? (
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 whitespace-nowrap">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            Re-upload Required
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 whitespace-nowrap">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            Uploaded
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                          {inv.document_storage_status !== 'MISSING' &&
                            inv.document_storage_status !== 'CORRUPTED' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setViewingInvoice({
                                      invoiceId: inv.invoice_id,
                                      invoiceNumber: inv.invoice_number || inv.invoice_id,
                                      fileName: inv.original_file_name,
                                      retailerName: inv.retailer_name || undefined,
                                      invoiceDate: inv.invoice_date || undefined,
                                      dueDate: inv.due_date || undefined,
                                      invoiceAmount:
                                        typeof inv.invoice_amount === 'number'
                                          ? inv.invoice_amount
                                          : undefined,
                                    })
                                  }
                                  title="View original uploaded invoice PDF"
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-navy-900 bg-slate-100 border border-slate-200 rounded-md hover:bg-slate-200 whitespace-nowrap"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  View PDF
                                </button>
                                <button
                                  type="button"
                                  disabled={downloadingId === inv.invoice_id}
                                  onClick={() => void handleDownloadOriginal(inv)}
                                  title="Download exact original uploaded invoice PDF"
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-navy-900 rounded-md hover:bg-navy-800 disabled:opacity-50 whitespace-nowrap"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                  {downloadingId === inv.invoice_id ? 'Downloading...' : 'Download'}
                                </button>
                              </>
                            )}
                          {(inv.document_storage_status === 'MISSING' ||
                            inv.document_storage_status === 'CORRUPTED') && (
                            <label className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-amber-950 bg-amber-100 border border-amber-300 rounded-md hover:bg-amber-200 cursor-pointer whitespace-nowrap">
                              <Upload className="w-3.5 h-3.5" />
                              Re-upload PDF
                              <input
                                type="file"
                                accept="application/pdf,.pdf"
                                className="hidden"
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  e.target.value = '';
                                  if (f) void handleReuploadOriginal(inv, f);
                                }}
                              />
                            </label>
                          )}
                          <button
                            type="button"
                            disabled={hidingId === inv.invoice_id}
                            onClick={() => handleHide(inv)}
                            title="Remove from your list (permanent record remains retained)"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-slate-100 rounded-md hover:bg-red-50 hover:text-red-700 disabled:opacity-50 whitespace-nowrap"
                          >
                            <EyeOff className="w-3.5 h-3.5" />
                            {hidingId === inv.invoice_id ? 'Hiding...' : 'Hide'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
          </div>
        )}
      </main>

      <OriginalInvoicePdfModal
        target={viewingInvoice}
        onClose={() => setViewingInvoice(null)}
      />
    </div>
  );
}
