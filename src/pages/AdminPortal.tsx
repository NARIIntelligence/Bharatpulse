import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Building2,
  Cpu,
  CreditCard,
  Eye,
  FileSpreadsheet,
  FileText,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Settings,
  ShieldAlert,
  Store,
  TrendingUp,
  Truck,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  adminSendOrRetryWhatsApp,
  adminVerifyPaymentStatus,
  deleteDistributorAccount,
  deleteRetailerAccount,
  exportInvoicesToExcel,
  getPlatformSettings,
  listAdminInvoices,
  listAllInvoiceItems,
  listAllUsers,
  listAuditLogs,
  listCreditAdjustments,
  listDistributorRetailerMappings,
  listDistributors,
  listManufacturers,
  listPayments,
  listRecentExtractionLogs,
  listRecentInvoiceEvents,
  listRecentProcessingJobs,
  listRetailers,
  listWhatsAppLogs,
  saveCreditAdjustment,
  saveDistributor,
  savePlatformSettings,
  saveRetailer,
  subscribeAllFieldAgents,
  subscribeAllSubscriptions,
  subscribeAllWhatsAppLogs,
  subscribeFieldCollections,
  subscribeSubscriptionPayments,
  updateUserStatusOrRole,
  voidCreditAdjustment,
} from '../services/firestoreService';
import {
  adminProcessPendingInvoices,
  adminRepairInvoiceStorage,
  adminReprocessInvoice,
  fetchExtractionStatus,
  fetchWhatsAppConfigStatus,
  type ExtractionStatusResponse,
  type WhatsAppConfigStatus,
} from '../services/apiClient';
import type {
  AccountStatus,
  AdjustmentType,
  AuditLog,
  CreditAdjustment,
  Distributor,
  DistributorRetailerMapping,
  DistributorSubscription,
  FieldAgent,
  FieldCollection,
  Invoice,
  InvoiceEvent,
  InvoiceExtractionLog,
  InvoiceItem,
  InvoiceProcessingJob,
  Manufacturer,
  PaymentRecord,
  Retailer,
  SubscriptionPayment,
  SystemSetting,
  UserProfile,
  UserRole,
  WhatsAppLog,
} from '../types/domain';
import { formatINR, formatTimestamp } from '../utils/invoiceLogic';
import { computeAdminMasterMetrics } from '../utils/platformUpgrade';
import {
  PaymentStatusText,
  ProcessingStatusText,
  VisibilityStatusText,
  WhatsAppStatusText,
} from '../components/StatusText';
import { InvoiceDetailModal } from '../components/InvoiceDetailModal';
import {
  AIProcessingMonitorView,
  DistributorIntelligenceView,
  PaymentIntelligenceView,
  RetailerIntelligenceView,
} from '../components/admin/AdminIntelligenceViews';
import { AdminManufacturerControl } from '../components/admin/AdminManufacturerControl';
import { AdminSubscriptionPanel } from '../components/admin/AdminSubscriptionPanel';
import { AdminFieldOpsPanel } from '../components/admin/AdminFieldOpsPanel';
import { AdminFinancialReportsPanel } from '../components/admin/AdminFinancialReportsPanel';
import { WhatsAppTrackingPanel } from '../components/distributor/WhatsAppTrackingPanel';
import { RetailerDetailsModal } from '../components/admin/RetailerDetailsModal';
import { AdminDocumentMonitorPanel } from '../components/admin/AdminDocumentMonitorPanel';

type AdminTab =
  | 'overview'
  | 'subscriptions'
  | 'field_ops'
  | 'financial_reports'
  | 'invoices'
  | 'document_monitor'
  | 'retailer_intel'
  | 'distributor_intel'
  | 'payments'
  | 'ai_monitor'
  | 'fraud'
  | 'whatsapp'
  | 'distributors'
  | 'retailers'
  | 'manufacturers'
  | 'users'
  | 'audit'
  | 'settings';

export function AdminPortal() {
  const { profile, logout } = useAuth();
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [invoiceItems, setInvoiceItems] = useState<InvoiceItem[]>([]);
  const [invoiceEvents, setInvoiceEvents] = useState<InvoiceEvent[]>([]);
  const [creditAdjustments, setCreditAdjustments] = useState<CreditAdjustment[]>([]);
  const [mappings, setMappings] = useState<DistributorRetailerMapping[]>([]);
  const [distributors, setDistributors] = useState<Distributor[]>([]);
  const [retailers, setRetailers] = useState<Retailer[]>([]);
  const [manufacturers, setManufacturers] = useState<Manufacturer[]>([]);
  const [whatsappLogs, setWhatsappLogs] = useState<WhatsAppLog[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [settings, setSettings] = useState<SystemSetting | null>(null);
  const [waConfig, setWaConfig] = useState<WhatsAppConfigStatus | null>(null);
  const [processingJobs, setProcessingJobs] = useState<InvoiceProcessingJob[]>([]);
  const [extractionLogs, setExtractionLogs] = useState<InvoiceExtractionLog[]>([]);
  const [extractionStatus, setExtractionStatus] = useState<ExtractionStatusResponse | null>(null);
  const [subscriptions, setSubscriptions] = useState<DistributorSubscription[]>([]);
  const [subscriptionPayments, setSubscriptionPayments] = useState<SubscriptionPayment[]>([]);
  const [fieldAgents, setFieldAgents] = useState<FieldAgent[]>([]);
  const [fieldCollections, setFieldCollections] = useState<FieldCollection[]>([]);

  const [loading, setLoading] = useState(true);
  const [autoSweepRunning, setAutoSweepRunning] = useState(false);
  const autoSweepTriggeredRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);

  // Invoice filters
  const [searchTerm, setSearchTerm] = useState('');
  const [filterDistributor, setFilterDistributor] = useState('');
  const [filterManufacturer, setFilterManufacturer] = useState('');
  const [filterStatus, setFilterStatus] = useState('ALL');
  const [filterHiddenOnly, setFilterHiddenOnly] = useState(false);
  const [filterDateFrom, setFilterDateFrom] = useState('');
  const [filterDateTo, setFilterDateTo] = useState('');

  // Distributor form state
  const [distForm, setDistForm] = useState<{
    distributor_id?: string;
    name: string;
    gstin: string;
    owner_email: string;
    phone: string;
    address: string;
    status: AccountStatus;
  }>({ name: '', gstin: '', owner_email: '', phone: '', address: '', status: 'active' });

  // Retailer form & details state
  const [selectedRetailerId, setSelectedRetailerId] = useState<string | null>(null);
  const [retailerSearch, setRetailerSearch] = useState('');
  const [retailerFilter, setRetailerFilter] = useState<'ALL' | 'PROVISIONAL' | 'MULTI_DIST' | 'VERIFIED'>('ALL');
  const [retForm, setRetForm] = useState<{
    retailer_id?: string;
    shop_name: string;
    gstin: string;
    owner_email: string;
    mobile: string;
    address: string;
    city: string;
    district: string;
    state: string;
    pincode: string;
    registration_status: 'AUTO_REGISTERED' | 'PROVISIONAL' | 'VERIFIED' | 'UNVERIFIED';
    assigned_distributor_id: string;
    opening_balance: string;
    opening_balance_verified: boolean;
    status: AccountStatus;
  }>({
    shop_name: '',
    gstin: '',
    owner_email: '',
    mobile: '',
    address: '',
    city: '',
    district: '',
    state: '',
    pincode: '',
    registration_status: 'VERIFIED',
    assigned_distributor_id: '',
    opening_balance: '',
    opening_balance_verified: false,
    status: 'active',
  });

  // Settings form state
  const [settingsForm, setSettingsForm] = useState({
    zoho_agent_alias: '52ca8721cdd52c64',
    whatsapp_from_number: '',
    whatsapp_template_key: '',
    whatsapp_template_body:
      'Dear {{retailer_name}},\n\nA new invoice has been generated for your shop.\nDistributor: {{distributor_name}}\nInvoice Number: {{invoice_number}}\nInvoice Amount: ₹{{invoice_amount}}\nInvoice Date: {{invoice_date}}\n\nView Original Invoice: {{invoice_link}}\nPay Now: {{payment_link}}\n\nRegards,\nRetailPulse AI',
    auto_send_on_verify: true,
    block_duplicate_whatsapp: true,
    retention_days: 2555,
    privacy_min_retailers: 10,
    distributor_registration_enabled: false,
    payment_instructions:
      'Complete payment via UPI, NEFT, or RTGS to the distributor account shown on your original Tally invoice, then submit the UTR reference number in the Retailer Portal for verified settlement.',
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [
        invs,
        itemsList,
        eventsList,
        adjsList,
        mappingList,
        dists,
        rets,
        mfgs,
        wa,
        pays,
        audits,
        usrList,
        cfg,
        zohoHealth,
        jobsList,
        extLogsList,
        extStatus,
      ] = await Promise.all([
        listAdminInvoices(300),
        listAllInvoiceItems(500).catch(() => [] as InvoiceItem[]),
        listRecentInvoiceEvents(200).catch(() => [] as InvoiceEvent[]),
        listCreditAdjustments({ role: 'admin' }).catch(() => [] as CreditAdjustment[]),
        listDistributorRetailerMappings({ role: 'admin' }).catch(
          () => [] as DistributorRetailerMapping[]
        ),
        listDistributors(),
        listRetailers(),
        listManufacturers(false),
        listWhatsAppLogs({ role: 'admin' }),
        listPayments({ role: 'admin' }),
        listAuditLogs(200),
        listAllUsers(200),
        getPlatformSettings(),
        fetchWhatsAppConfigStatus().catch(() => null),
        listRecentProcessingJobs(120).catch(() => [] as InvoiceProcessingJob[]),
        listRecentExtractionLogs(120).catch(() => [] as InvoiceExtractionLog[]),
        fetchExtractionStatus().catch(() => null),
      ]);
      setInvoices(invs);
      setInvoiceItems(itemsList);
      setInvoiceEvents(eventsList);
      setCreditAdjustments(adjsList);
      setMappings(mappingList);
      setDistributors(dists);
      setRetailers(rets);
      setManufacturers(mfgs);
      setWhatsappLogs(wa);
      setPayments(pays);
      setAuditLogs(audits);
      setUsers(usrList);
      setSettings(cfg);
      setWaConfig(zohoHealth);
      setProcessingJobs(jobsList);
      setExtractionLogs(extLogsList);
      setExtractionStatus(extStatus);

      if (cfg) {
        setSettingsForm({
          zoho_agent_alias: cfg.zoho_agent_alias || '52ca8721cdd52c64',
          whatsapp_from_number: cfg.whatsapp_from_number || '',
          whatsapp_template_key: cfg.whatsapp_template_key || '',
          whatsapp_template_body: cfg.whatsapp_template_body || settingsForm.whatsapp_template_body,
          auto_send_on_verify: cfg.auto_send_on_verify !== false,
          block_duplicate_whatsapp: cfg.block_duplicate_whatsapp !== false,
          retention_days: cfg.retention_days || 2555,
          privacy_min_retailers: cfg.privacy_min_retailers || 10,
          distributor_registration_enabled: Boolean(cfg.distributor_registration_enabled),
          payment_instructions: cfg.payment_instructions || settingsForm.payment_instructions,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load platform data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Real-time listeners for Subscriptions, Field Ops, Collections, and WhatsApp Delivery Tracking
  useEffect(() => {
    if (!profile || profile.role !== 'admin') return;
    const unsubs = [
      subscribeAllSubscriptions((rows) => setSubscriptions(rows)),
      subscribeSubscriptionPayments(null, (rows) => setSubscriptionPayments(rows)),
      subscribeAllFieldAgents((rows) => setFieldAgents(rows)),
      subscribeFieldCollections(null, (rows) => setFieldCollections(rows)),
      subscribeAllWhatsAppLogs((rows) => setWhatsappLogs(rows)),
    ];
    return () => {
      unsubs.forEach((u) => u());
    };
  }, [profile]);

  const handleRunPendingSweep = useCallback(
    async (isAuto = false) => {
      if (autoSweepRunning) return;
      setAutoSweepRunning(true);
      if (!isAuto) {
        setError(null);
        setNotice(null);
      }
      try {
        const res = await adminProcessPendingInvoices();
        const count = res.results.length;
        if (count > 0) {
          const summary = res.results
            .map(
              (r) =>
                `${r.invoiceNumber || r.invoiceId}: ${r.processingStatus || (r.ok ? 'OK' : 'ERROR')}${
                  r.invoiceAmount !== null && r.invoiceAmount !== undefined
                    ? ` (${formatINR(r.invoiceAmount)})`
                    : ''
                }${r.whatsappStatus ? ` · WA ${r.whatsappStatus}` : ''}`
            )
            .join(' | ');
          setNotice(
            `${isAuto ? 'Auto-processed' : 'Processed'} ${count} pending invoice${
              count === 1 ? '' : 's'
            } — ${summary}`
          );
          await loadAll();
        } else if (!isAuto) {
          setNotice('All uploaded invoices are already processed. No pending invoices found.');
        }
      } catch (err) {
        if (!isAuto) {
          setError(err instanceof Error ? err.message : 'Automatic processing sweep failed.');
        }
      } finally {
        setAutoSweepRunning(false);
      }
    },
    [autoSweepRunning, loadAll]
  );

  // Automatic backend sweep on Admin load when unprocessed / ₹0 / PENDING-* invoices exist (respects quota cooldowns)
  useEffect(() => {
    if (loading || autoSweepTriggeredRef.current || invoices.length === 0) return;
    const now = Date.now();
    const hasPending = invoices.some((i) => {
      if (i.next_retry_at) {
        const retryAtMs = Date.parse(i.next_retry_at);
        if (!Number.isNaN(retryAtMs) && retryAtMs > now) return false;
      }
      if (i.processing_status === 'NEEDS_RETRY' && !i.next_retry_at) return false;
      return (
        i.processing_status === 'UPLOADED' ||
        i.processing_status === 'PROCESSING' ||
        i.processing_status === 'EXTRACTION_FAILED' ||
        (i.processing_status === 'NEEDS_RETRY') ||
        ((i.invoice_amount === null || i.invoice_amount === undefined || i.invoice_amount === 0 || i.invoice_number.startsWith('PENDING-')) &&
          i.processing_status !== 'FAILED' &&
          i.processing_status !== 'NEEDS_REVIEW')
      );
    });
    if (hasPending) {
      autoSweepTriggeredRef.current = true;
      void handleRunPendingSweep(true);
    }
  }, [loading, invoices, handleRunPendingSweep]);

  // All 12 Requested Admin KPIs
  const stats = useMemo(() => {
    const totalInvoiceValue = invoices.reduce((s, i) => {
      if (i.invoice_amount === null || i.invoice_amount === undefined) return s;
      return s + (Number.isFinite(Number(i.invoice_amount)) ? Number(i.invoice_amount) : 0);
    }, 0);
    const paidInvoices = invoices.filter((i) => i.payment_status === 'PAID').length;
    const unpaidInvoices = invoices.filter(
      (i) => i.payment_status !== 'PAID' && i.payment_status !== 'PENDING_EXTRACTION'
    ).length;
    const hiddenInvoices = invoices.filter((i) => !i.distributor_visibility).length;
    const aiFailures = invoices.filter(
      (i) =>
        i.processing_status === 'FAILED' ||
        i.processing_status === 'EXTRACTION_FAILED' ||
        i.processing_status === 'NEEDS_REVIEW'
    ).length;
    const waTotal = whatsappLogs.length;
    const waSuccess = whatsappLogs.filter(
      (l) => l.status === 'QUEUED' || l.status === 'SENT' || l.status === 'DELIVERED'
    ).length;
    const waFailed = whatsappLogs.filter(
      (l) =>
        l.status === 'FAILED' ||
        l.status === 'PROCESS_FAILED' ||
        l.status === 'BLOCKED_UNVERIFIED_RECIPIENT'
    ).length;

    return {
      totalDistributors: distributors.length,
      totalRetailers: retailers.length,
      totalManufacturers: manufacturers.length,
      totalInvoices: invoices.length,
      totalInvoiceValue,
      waTotal,
      waSuccess,
      waFailed,
      paidInvoices,
      unpaidInvoices,
      hiddenInvoices,
      aiFailures,
    };
  }, [invoices, distributors, retailers, manufacturers, whatsappLogs]);

  const masterMetrics = useMemo(
    () =>
      computeAdminMasterMetrics({
        distributors,
        subscriptions,
        subscriptionPayments,
        fieldAgents,
        fieldCollections,
        whatsAppLogs: whatsappLogs,
        annualPrice: settings?.annual_subscription_price,
      }),
    [distributors, subscriptions, subscriptionPayments, fieldAgents, fieldCollections, whatsappLogs, settings?.annual_subscription_price],
  );

  const filteredInvoices = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return invoices.filter((inv) => {
      if (filterDistributor && inv.distributor_id !== filterDistributor) return false;
      if (filterManufacturer && inv.manufacturer_id !== filterManufacturer) return false;
      if (filterStatus !== 'ALL') {
        if (filterStatus === 'RETAILER_UNMATCHED') {
          if (inv.retailer_id) return false;
        } else if (filterStatus === 'WHATSAPP_FAILED') {
          if (
            inv.whatsapp_status !== 'FAILED' &&
            inv.whatsapp_status !== 'PROCESS_FAILED' &&
            inv.whatsapp_status !== 'BLOCKED_UNVERIFIED_RECIPIENT'
          )
            return false;
        } else if (filterStatus === 'WHATSAPP_SENT') {
          if (inv.whatsapp_status !== 'SENT' && inv.whatsapp_status !== 'QUEUED') return false;
        } else if (filterStatus === 'WHATSAPP_DELIVERED') {
          if (inv.whatsapp_status !== 'DELIVERED') return false;
        } else if (filterStatus === 'COMPLETED') {
          if (inv.processing_status !== 'COMPLETED' && inv.processing_status !== 'VERIFIED') return false;
        } else if (filterStatus === 'PROCESSING') {
          if (inv.processing_status !== 'PROCESSING' && inv.processing_status !== 'UPLOADED') return false;
        } else if (inv.processing_status !== filterStatus) {
          return false;
        }
      }
      if (filterHiddenOnly && inv.distributor_visibility) return false;
      if (filterDateFrom && inv.invoice_date < filterDateFrom) return false;
      if (filterDateTo && inv.invoice_date > filterDateTo) return false;
      if (!q) return true;
      return (
        inv.invoice_number.toLowerCase().includes(q) ||
        (inv.retailer_name || '').toLowerCase().includes(q) ||
        (inv.distributor_name || '').toLowerCase().includes(q) ||
        (inv.manufacturer_name || '').toLowerCase().includes(q) ||
        inv.invoice_date.toLowerCase().includes(q)
      );
    });
  }, [
    invoices,
    searchTerm,
    filterDistributor,
    filterManufacturer,
    filterStatus,
    filterHiddenOnly,
    filterDateFrom,
    filterDateTo,
  ]);

  const alertInvoices = useMemo(
    () =>
      invoices.filter(
        (inv) =>
          (inv.duplicate_flags?.length || 0) > 0 ||
          (inv.fraud_alerts?.length || 0) > 0 ||
          (inv.validation_errors?.length || 0) > 0 ||
          !inv.distributor_visibility
      ),
    [invoices]
  );

  const orphanedDistributorUsers = useMemo(
    () =>
      users
        .filter(
          (u) =>
            u.role === 'distributor' &&
            (!u.entity_id || !distributors.some((d) => d.distributor_id === u.entity_id))
        )
        .map((u) => {
          const matchingDist = distributors.find(
            (d) => d.owner_email.trim().toLowerCase() === u.email.trim().toLowerCase()
          );
          return { user: u, matchingDist };
        }),
    [users, distributors]
  );

  // Handlers
  const handleRestoreMissingDistributor = async (targetUser: UserProfile) => {
    if (!profile || !targetUser.entity_id) return;
    setError(null);
    setNotice(null);
    try {
      await saveDistributor(
        {
          distributor_id: targetUser.entity_id,
          name: targetUser.display_name || targetUser.email.split('@')[0] || 'Distributor',
          gstin: '',
          owner_email: targetUser.email,
          status: 'active',
        },
        profile
      );
      setNotice(
        `Restored distributor record "${targetUser.entity_id}" for ${targetUser.email}. Pending uploads and historical invoices are now linked.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to restore distributor record.');
    }
  };

  const handleRelinkDistributorUser = async (targetUser: UserProfile, targetDist: Distributor) => {
    if (!profile) return;
    setError(null);
    setNotice(null);
    try {
      await updateUserStatusOrRole(
        targetUser.uid,
        { entity_id: targetDist.distributor_id, status: targetDist.status },
        profile
      );
      setNotice(
        `Re-linked ${targetUser.email} to "${targetDist.name}" (${targetDist.distributor_id}). Ask the distributor to sign out and sign back in.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to re-link distributor user.');
    }
  };

  const handleSaveDistributor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setError(null);
    setNotice(null);
    try {
      await saveDistributor(distForm, profile);
      setNotice(
        `Distributor "${distForm.name}" saved. Account email ${distForm.owner_email} is bound for /distributor/login.`
      );
      setDistForm({ name: '', gstin: '', owner_email: '', phone: '', address: '', status: 'active' });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save distributor.');
    }
  };

  const handleSaveRetailer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setError(null);
    setNotice(null);
    try {
      const parsedOpening =
        retForm.opening_balance.trim() !== '' && Number.isFinite(Number(retForm.opening_balance))
          ? Number(retForm.opening_balance)
          : undefined;
      await saveRetailer(
        {
          retailer_id: retForm.retailer_id,
          shop_name: retForm.shop_name,
          gstin: retForm.gstin,
          owner_email: retForm.owner_email,
          mobile: retForm.mobile,
          address: retForm.address,
          city: retForm.city || null,
          district: retForm.district || null,
          state: retForm.state || null,
          pincode: retForm.pincode,
          registration_status: retForm.registration_status,
          assigned_distributor_id: retForm.assigned_distributor_id,
          opening_balance: parsedOpening,
          opening_balance_verified: retForm.opening_balance_verified,
          status: retForm.status,
        },
        profile
      );
      setNotice(
        `Retailer "${retForm.shop_name}" saved. Account email ${retForm.owner_email || '(none)'} updated.`
      );
      setRetForm({
        shop_name: '',
        gstin: '',
        owner_email: '',
        mobile: '',
        address: '',
        city: '',
        district: '',
        state: '',
        pincode: '',
        registration_status: 'VERIFIED',
        assigned_distributor_id: '',
        opening_balance: '',
        opening_balance_verified: false,
        status: 'active',
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save retailer.');
    }
  };

  const handleRetryWhatsApp = async (log: WhatsAppLog) => {
    if (!profile) return;
    const inv = invoices.find((i) => i.invoice_id === log.invoice_id);
    if (!inv) {
      setError('Matching invoice record not found for retry.');
      return;
    }
    const ret: Retailer =
      retailers.find((r) => r.retailer_id === (log.retailer_id || inv.retailer_id)) || {
        retailer_id: inv.retailer_id || 'unmatched',
        shop_name: inv.retailer_name || 'Unmatched Retailer',
        owner_email: '',
        mobile: '',
        mobile_verified: false,
        status: 'active',
        created_at: '',
        updated_at: '',
      };
    setError(null);
    setNotice(null);
    try {
      const res = await adminSendOrRetryWhatsApp({
        invoice: inv,
        retailer: ret,
        existingLog: log,
        settings,
        actor: profile,
      });
      setNotice(
        res.ok
          ? `Retry dispatched via Zoho CPaaS for ${inv.invoice_number} (${res.status}).`
          : `Retry ${res.status}: ${res.error}`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retry failed.');
    }
  };

  const handleVerifyPayment = async (pay: PaymentRecord, approve: boolean) => {
    if (!profile) return;
    const inv = invoices.find((i) => i.invoice_id === pay.invoice_id);
    if (!inv) return;
    try {
      await adminVerifyPaymentStatus({
        invoice: inv,
        payment: pay,
        newInvoiceStatus: approve ? 'PAID' : 'UNPAID',
        actor: profile,
      });
      setNotice(`Payment ${pay.reference_number} marked ${approve ? 'VERIFIED (Invoice Paid)' : 'REJECTED'}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment verification error.');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setError(null);
    setNotice(null);
    try {
      await savePlatformSettings(settingsForm, profile);
      setNotice('Platform notification rules, template settings, and payment instructions saved.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save settings.');
    }
  };

  const handleSaveAdjustment = async (input: {
    retailer_id: string;
    invoice_id?: string;
    type: AdjustmentType;
    amount: number;
    reference_number: string;
    reason: string;
  }) => {
    if (!profile) return;
    setError(null);
    setNotice(null);
    try {
      await saveCreditAdjustment(input, profile);
      setNotice(`Approved ${input.type} (${input.reference_number}) recorded.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record credit adjustment.');
    }
  };

  const handleVoidAdjustment = async (adjustmentId: string) => {
    if (!profile) return;
    setError(null);
    setNotice(null);
    try {
      await voidCreditAdjustment(adjustmentId, profile);
      setNotice(`Credit adjustment ${adjustmentId} voided.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to void credit adjustment.');
    }
  };

  const handleReprocessInvoice = async (invoiceId: string) => {
    setError(null);
    setNotice(null);
    try {
      const res = await adminReprocessInvoice(invoiceId);
      setNotice(
        `Reprocessed invoice ${invoiceId}: ${res.processingStatus} (${res.pipelineStage}).`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI reprocessing failed.');
    }
  };

  const handleRepairStorageSweep = async () => {
    setError(null);
    setNotice(null);
    try {
      const res = await adminRepairInvoiceStorage();
      setNotice(
        `Storage audit finished: ${res.verified}/${res.scanned} verified, ${res.restored} copied to permanent-invoices/, ${res.missing} missing, ${res.corrupted} corrupted.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Storage verification sweep failed.');
    }
  };

  if (!profile) return null;

  const navItems: Array<{
    id: AdminTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number;
  }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'subscriptions', label: 'Subscriptions & UPI', icon: CreditCard, count: masterMetrics.pendingUpiVerifications || undefined },
    { id: 'field_ops', label: 'Field Ops & Cash', icon: Users, count: masterMetrics.pendingReconciliations || undefined },
    { id: 'financial_reports', label: 'Financial Reports', icon: FileSpreadsheet },
    { id: 'whatsapp', label: 'WhatsApp Tracking', icon: MessageSquare, count: masterMetrics.failedWhatsAppMessages || undefined },
    { id: 'document_monitor', label: 'Original PDFs & Audit', icon: FileText },
    { id: 'invoices', label: 'Invoice Intelligence', icon: FileText, count: invoices.length },
    { id: 'retailer_intel', label: 'Retailer Intelligence', icon: TrendingUp, count: retailers.length },
    { id: 'distributor_intel', label: 'Distributor Intelligence', icon: BarChart3, count: distributors.length },
    { id: 'payments', label: 'Payment Intelligence', icon: CreditCard, count: payments.filter((p) => p.status === 'SUBMITTED').length || undefined },
    { id: 'ai_monitor', label: 'AI Processing Monitor', icon: Cpu, count: stats.aiFailures || undefined },
    { id: 'fraud', label: 'Fraud & Alerts', icon: ShieldAlert, count: alertInvoices.length },
    { id: 'distributors', label: 'Distributors', icon: Truck, count: distributors.length },
    { id: 'retailers', label: 'Retailers', icon: Store, count: retailers.length },
    { id: 'manufacturers', label: 'Manufacturers', icon: Building2, count: manufacturers.length },
    { id: 'users', label: 'User Permissions', icon: Users },
    { id: 'audit', label: 'Audit & History', icon: History },
    { id: 'settings', label: 'Zoho & Settings', icon: Settings },
  ];

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Admin Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 bg-navy-950 text-white flex flex-col transition-transform lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-16 px-5 flex items-center justify-between border-b border-white/10">
          <div>
            <span className="text-base font-bold font-display tracking-tight block">RetailPulse AI</span>
            <span className="text-xs text-slate-400">Admin Control Portal</span>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close sidebar"
            className="lg:hidden p-1.5 text-slate-300 hover:text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-0.5 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  active ? 'bg-white/15 text-white' : 'text-slate-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="w-4 h-4 shrink-0" />
                  {item.label}
                </span>
                {item.count !== undefined && (
                  <span className="font-mono text-[11px] text-slate-400">{item.count}</span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-white/10 space-y-3">
          <div className="text-xs">
            <p className="font-semibold text-white truncate">{profile.display_name}</p>
            <p className="text-slate-400 truncate font-mono">{profile.email}</p>
          </div>
          <button
            type="button"
            onClick={logout}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-slate-200 bg-white/10 rounded-lg hover:bg-white/15"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 text-slate-600 hover:text-slate-900"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="text-base font-bold text-slate-900 truncate">
              {navItems.find((n) => n.id === activeTab)?.label}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleRunPendingSweep(false)}
              disabled={autoSweepRunning}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-navy-900 bg-navy-50 border border-navy-200 rounded-lg hover:bg-navy-100 disabled:opacity-50 whitespace-nowrap"
            >
              <Cpu className="w-3.5 h-3.5" />
              {autoSweepRunning ? 'Processing...' : 'Run Auto-Processor'}
            </button>
            <button
              type="button"
              onClick={loadAll}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => exportInvoicesToExcel(filteredInvoices)}
              disabled={filteredInvoices.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50 whitespace-nowrap"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Export Excel
            </button>
          </div>
        </header>

        <main className="p-4 sm:p-6 max-w-7xl w-full mx-auto space-y-6">
          {error && (
            <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
              {error}
            </div>
          )}
          {notice && (
            <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
              {notice}
            </div>
          )}
          {orphanedDistributorUsers.length > 0 && (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 space-y-3 text-xs text-amber-950">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">
                    Distributor Account Repair Needed ({orphanedDistributorUsers.length})
                  </p>
                  <p className="text-amber-900 mt-0.5">
                    These distributor logins point to a distributor ID that does not exist in Firestore, which blocks their invoice uploads.
                  </p>
                </div>
              </div>
              <div className="divide-y divide-amber-200/80 bg-white/80 border border-amber-200 rounded-lg">
                {orphanedDistributorUsers.map(({ user: u, matchingDist }) => (
                  <div
                    key={u.uid}
                    className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 truncate">{u.email}</p>
                      <p className="text-[11px] text-slate-600 font-mono break-all">
                        Missing entity_id: {u.entity_id || '(empty)'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {u.entity_id && (
                        <button
                          type="button"
                          onClick={() => void handleRestoreMissingDistributor(u)}
                          className="px-3 py-1.5 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 whitespace-nowrap"
                        >
                          Restore {u.entity_id}
                        </button>
                      )}
                      {matchingDist && (
                        <button
                          type="button"
                          onClick={() => void handleRelinkDistributorUser(u, matchingDist)}
                          className="px-3 py-1.5 text-xs font-semibold text-amber-950 bg-amber-100 border border-amber-300 rounded-lg hover:bg-amber-200 whitespace-nowrap"
                        >
                          Re-link to {matchingDist.name} ({matchingDist.distributor_id})
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* OVERVIEW TAB: 13 Master Platform Upgrade KPIs + Existing Invoice Operations */}
          {activeTab === 'overview' && (
            <>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Platform Master KPIs — Subscriptions, Field Ops & WhatsApp
                  </h2>
                  <button
                    type="button"
                    onClick={() => setActiveTab('financial_reports')}
                    className="text-xs font-semibold text-navy-700 hover:underline"
                  >
                    Open Financial Reports
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                  {[
                    { label: 'Total Distributors', value: String(masterMetrics.totalDistributors) },
                    { label: 'Active Distributors', value: String(masterMetrics.activeDistributors), tone: 'text-emerald-700' },
                    { label: 'Free Trial Distributors', value: String(masterMetrics.freeTrialDistributors), tone: 'text-blue-700' },
                    { label: 'Paid Distributors', value: String(masterMetrics.paidSubscribers), tone: 'text-emerald-700' },
                    { label: 'Expired / Grace', value: String(masterMetrics.expiredSubscriptions), tone: masterMetrics.expiredSubscriptions > 0 ? 'text-red-700' : 'text-slate-900' },
                    { label: 'Subscription Revenue', value: formatINR(masterMetrics.totalSubscriptionRevenue), tone: 'text-emerald-700' },
                    { label: 'Pending UPI Verifications', value: String(masterMetrics.pendingUpiVerifications), tone: masterMetrics.pendingUpiVerifications > 0 ? 'text-amber-700' : 'text-slate-900' },
                    { label: 'Total Field Agents', value: String(masterMetrics.totalFieldAgents) },
                    { label: 'Total Cash Collections', value: formatINR(masterMetrics.totalCashCollections) },
                    { label: 'Pending Reconciliations', value: String(masterMetrics.pendingReconciliations), tone: masterMetrics.pendingReconciliations > 0 ? 'text-amber-700' : 'text-slate-900' },
                    { label: 'Total WhatsApp Messages', value: String(masterMetrics.totalWhatsAppMessages) },
                    { label: 'WhatsApp Delivered %', value: `${masterMetrics.whatsAppDeliveredPct.toFixed(1)}%`, tone: 'text-emerald-700' },
                    { label: 'Failed WhatsApp Messages', value: String(masterMetrics.failedWhatsAppMessages), tone: masterMetrics.failedWhatsAppMessages > 0 ? 'text-red-700' : 'text-slate-900' },
                  ].map((kpi) => (
                    <div key={kpi.label} className="bg-white border border-slate-200 rounded-xl p-3.5">
                      <p className="text-[11px] text-slate-500">{kpi.label}</p>
                      <p className={`mt-1 text-lg font-bold font-mono tabular-nums ${kpi.tone || 'text-slate-950'}`}>
                        {kpi.value}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Invoice & Ecosystem Summary
                </h2>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    { label: 'Total Retailers', value: String(stats.totalRetailers) },
                    { label: 'Total Manufacturers', value: String(stats.totalManufacturers) },
                    { label: 'Total Invoices Received', value: String(stats.totalInvoices) },
                    { label: 'Total Invoice Value', value: formatINR(stats.totalInvoiceValue) },
                    { label: 'Paid Invoices', value: String(stats.paidInvoices), tone: 'text-emerald-700' },
                    { label: 'Unpaid Invoices', value: String(stats.unpaidInvoices), tone: 'text-amber-700' },
                    { label: 'Hidden by Distributors', value: String(stats.hiddenInvoices), tone: 'text-amber-700' },
                    { label: 'AI Extraction / Review Alerts', value: String(stats.aiFailures), tone: 'text-red-700' },
                  ].map((kpi) => (
                    <div key={kpi.label} className="bg-white border border-slate-200 rounded-xl p-3.5">
                      <p className="text-[11px] text-slate-500">{kpi.label}</p>
                      <p className={`mt-1 text-lg font-bold font-mono tabular-nums ${kpi.tone || 'text-slate-950'}`}>
                        {kpi.value}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                    <h2 className="text-sm font-bold text-slate-900">Recent Invoices (All Distributors)</h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab('invoices')}
                      className="text-xs font-semibold text-navy-700 hover:underline"
                    >
                      View All
                    </button>
                  </div>
                  {loading ? (
                    <div className="p-6 text-xs text-slate-500">Loading...</div>
                  ) : invoices.length === 0 ? (
                    <div className="p-6 text-xs text-slate-500">
                      No invoices uploaded yet. Provision a Distributor and Retailer account first, then upload an invoice from /distributor/login.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {invoices.slice(0, 6).map((inv) => (
                        <button
                          key={inv.invoice_id}
                          type="button"
                          onClick={() => setSelectedInvoice(inv)}
                          className="w-full text-left px-4 py-3 hover:bg-slate-50 flex items-center justify-between gap-4 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="font-mono font-semibold text-slate-900 truncate">
                              {inv.invoice_number}
                            </p>
                            <p className="text-slate-500 truncate">
                              {inv.distributor_name || inv.distributor_id} → {inv.retailer_name || 'Unmatched'}
                            </p>
                          </div>
                          <div className="text-right shrink-0">
                            <p className="font-mono font-semibold text-slate-900 tabular-nums">
                              {formatINR(inv.invoice_amount)}
                            </p>
                            <ProcessingStatusText status={inv.processing_status} />
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                    <h2 className="text-sm font-bold text-slate-900">Duplicate, Fraud & Hidden Bill Alerts</h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab('fraud')}
                      className="text-xs font-semibold text-navy-700 hover:underline"
                    >
                      Review Queue
                    </button>
                  </div>
                  {alertInvoices.length === 0 ? (
                    <div className="p-6 text-xs text-slate-500">
                      No duplicate, fraud, or distributor-hidden invoice alerts currently flagged.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {alertInvoices.slice(0, 6).map((inv) => (
                        <button
                          key={inv.invoice_id}
                          type="button"
                          onClick={() => setSelectedInvoice(inv)}
                          className="w-full text-left px-4 py-3 hover:bg-slate-50 flex items-start justify-between gap-3 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="font-mono font-semibold text-slate-900">{inv.invoice_number}</p>
                            <p className="text-amber-800 truncate mt-0.5">
                              {!inv.distributor_visibility
                                ? 'Hidden by distributor (retained permanently)'
                                : inv.fraud_alerts?.[0] || inv.validation_errors?.[0] || 'Flagged for review'}
                            </p>
                          </div>
                          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}

          {/* ALL INVOICES TAB */}
          {activeTab === 'invoices' && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="p-4 border-b border-slate-200 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                  <div className="relative lg:col-span-2">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder="Search invoice #, retailer, distributor, manufacturer..."
                      className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                    />
                  </div>
                  <select
                    value={filterDistributor}
                    onChange={(e) => setFilterDistributor(e.target.value)}
                    className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
                  >
                    <option value="">All Distributors</option>
                    {distributors.map((d) => (
                      <option key={d.distributor_id} value={d.distributor_id}>{d.name}</option>
                    ))}
                  </select>
                  <select
                    value={filterManufacturer}
                    onChange={(e) => setFilterManufacturer(e.target.value)}
                    className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
                  >
                    <option value="">All Manufacturers</option>
                    {manufacturers.map((m) => (
                      <option key={m.manufacturer_id} value={m.manufacturer_id}>{m.name}</option>
                    ))}
                  </select>
                  <select
                    value={filterStatus}
                    onChange={(e) => setFilterStatus(e.target.value)}
                    className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="PROCESSING">Processing</option>
                    <option value="COMPLETED">Completed</option>
                    <option value="NEEDS_RETRY">Needs Retry (Quota)</option>
                    <option value="EXTRACTION_FAILED">Extraction Failed</option>
                    <option value="RETAILER_UNMATCHED">Retailer Unmatched</option>
                    <option value="WHATSAPP_FAILED">WhatsApp Failed</option>
                    <option value="WHATSAPP_SENT">WhatsApp Sent</option>
                    <option value="WHATSAPP_DELIVERED">Delivered</option>
                    <option value="NEEDS_REVIEW">Needs Review</option>
                    <option value="FAILED">Terminal Failed</option>
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-xs">
                  <label className="inline-flex items-center gap-2 text-slate-700">
                    <span>From:</span>
                    <input
                      type="date"
                      value={filterDateFrom}
                      onChange={(e) => setFilterDateFrom(e.target.value)}
                      className="px-2 py-1 border border-slate-200 rounded"
                    />
                  </label>
                  <label className="inline-flex items-center gap-2 text-slate-700">
                    <span>To:</span>
                    <input
                      type="date"
                      value={filterDateTo}
                      onChange={(e) => setFilterDateTo(e.target.value)}
                      className="px-2 py-1 border border-slate-200 rounded"
                    />
                  </label>
                  <label className="inline-flex items-center gap-2 text-slate-700 font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={filterHiddenOnly}
                      onChange={(e) => setFilterHiddenOnly(e.target.checked)}
                    />
                    Show Hidden-by-Distributor Only
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleRepairStorageSweep()}
                    className="ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-navy-900 bg-navy-50 border border-navy-200 rounded-lg hover:bg-navy-100"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    Verify & Repair Storage
                  </button>
                </div>
              </div>

              {filteredInvoices.length === 0 ? (
                <div className="p-8 text-xs text-slate-500">No invoices match the current filter criteria.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="py-3 px-4 font-semibold whitespace-nowrap">Invoice Number</th>
                        <th className="py-3 px-4 font-semibold whitespace-nowrap">Invoice Date</th>
                        <th className="py-3 px-4 font-semibold whitespace-nowrap">Distributor</th>
                        <th className="py-3 px-4 font-semibold whitespace-nowrap">Retailer</th>
                        <th className="py-3 px-4 font-semibold whitespace-nowrap">Manufacturer</th>
                        <th className="py-3 px-4 font-semibold text-right whitespace-nowrap">Invoice Amount</th>
                        <th className="py-3 px-4 font-semibold text-right whitespace-nowrap">Pending Amount</th>
                        <th className="py-3 px-4 font-semibold whitespace-nowrap">AI Status</th>
                        <th className="py-3 px-4 font-semibold whitespace-nowrap">WhatsApp Status</th>
                        <th className="py-3 px-4 font-semibold whitespace-nowrap">Payment Status</th>
                        <th className="py-3 px-4 font-semibold whitespace-nowrap">Visibility</th>
                        <th className="py-3 px-4 font-semibold text-right whitespace-nowrap">Inspect</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredInvoices.map((inv) => (
                        <tr key={inv.invoice_id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                            <div>{inv.invoice_number}</div>
                            {inv.document_type === 'TEST_DOCUMENT' && (
                              <span className="block font-sans text-[10px] font-bold uppercase tracking-wide text-amber-700 mt-0.5">
                                TEST / SAMPLE
                              </span>
                            )}
                            {inv.extraction_provider && (
                              <span className="block font-sans text-[10px] font-normal text-slate-400">
                                {inv.extraction_provider}{inv.extraction_model ? ` · ${inv.extraction_model}` : ''}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap">
                            {inv.invoice_date}
                          </td>
                          <td className="py-3 px-4 text-slate-900 whitespace-nowrap">
                            <div>{inv.distributor_name || inv.distributor_id}</div>
                            {(inv.seller_gstin || inv.extracted_data?.distributor_gstin) && (
                              <span className="block font-mono text-[10px] text-slate-400">
                                {inv.seller_gstin || inv.extracted_data?.distributor_gstin}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                            <div>{inv.retailer_name || 'Unmatched'}</div>
                            {(inv.buyer_gstin || inv.extracted_data?.retailer_gstin) && (
                              <span className="block font-mono text-[10px] text-slate-400">
                                {inv.buyer_gstin || inv.extracted_data?.retailer_gstin}
                              </span>
                            )}
                            {(inv.mapping_status === 'SELLER_DISTRIBUTOR_MISMATCH' ||
                              inv.mapping_status === 'UNMATCHED_EXCEPTION') && (
                              <span className="block text-[10px] font-semibold text-red-700">
                                {inv.mapping_status}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                            {inv.manufacturer_name || inv.extracted_data?.manufacturer_name || '—'}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                            {inv.invoice_amount !== null && inv.invoice_amount !== undefined
                              ? formatINR(inv.invoice_amount)
                              : '—'}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                            {inv.document_type === 'TEST_DOCUMENT' ? (
                              <span className="text-[11px] font-sans font-medium text-slate-500">
                                Sample Only
                              </span>
                            ) : inv.invoice_amount === null || inv.invoice_amount === undefined ? (
                              <span className="text-slate-400">—</span>
                            ) : inv.balance_status === 'NOT_RECONCILED' ||
                              inv.reconciliation_required ||
                              inv.total_pending_amount === null ||
                              inv.total_pending_amount === undefined ? (
                              <span className="text-[11px] font-sans font-semibold text-amber-700">
                                NOT_RECONCILED
                              </span>
                            ) : (
                              <span className="font-semibold text-slate-900">
                                {formatINR(inv.total_pending_amount)}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <ProcessingStatusText status={inv.processing_status} />
                            {(inv.document_storage_status === 'MISSING' ||
                              inv.document_storage_status === 'CORRUPTED') && (
                              <span className="block text-[10px] font-semibold text-red-700 mt-0.5">
                                STORAGE {inv.document_storage_status}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <WhatsAppStatusText status={inv.whatsapp_status} />
                            {inv.whatsapp_document_status === 'BLOCKED' && (
                              <span className="block text-[10px] font-semibold text-red-700 mt-0.5">
                                PDF BLOCKED
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4"><PaymentStatusText status={inv.payment_status} /></td>
                          <td className="py-3 px-4"><VisibilityStatusText visible={inv.distributor_visibility} /></td>
                          <td className="py-3 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => setSelectedInvoice(inv)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-navy-900 bg-navy-50 rounded-md hover:bg-navy-100 whitespace-nowrap"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              Inspect
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* FRAUD & DUPLICATES TAB */}
          {activeTab === 'fraud' && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="p-4 border-b border-slate-200">
                <h2 className="text-sm font-bold text-slate-900">
                  Duplicate Detection, Tax Mismatches & Distributor Hiding Monitor
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Identical invoice numbers are flagged for manual review rather than assumed fraudulent. Inspect original PDFs and SHA-256 hashes below.
                </p>
              </div>
              {alertInvoices.length === 0 ? (
                <div className="p-8 text-xs text-slate-500">Zero flagged invoices.</div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {alertInvoices.map((inv) => (
                    <div key={inv.invoice_id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="space-y-1 text-xs">
                        <div className="flex items-center gap-3">
                          <span className="font-mono font-bold text-slate-900">{inv.invoice_number}</span>
                          <span className="text-slate-500">{inv.distributor_name || inv.distributor_id}</span>
                          <span className="font-mono text-slate-500">SHA-256: {inv.file_hash.slice(0, 14)}…</span>
                        </div>
                        {!inv.distributor_visibility && (
                          <p className="text-amber-800 font-medium">
                            Hidden by distributor on {formatTimestamp(inv.hidden_at)} — original bill retained permanently.
                          </p>
                        )}
                        {(inv.fraud_alerts || []).map((al, i) => (
                          <p key={i} className="text-red-700">{al}</p>
                        ))}
                        {(inv.validation_errors || []).map((ve, i) => (
                          <p key={i} className="text-amber-800">{ve}</p>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedInvoice(inv)}
                        className="px-3.5 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 whitespace-nowrap shrink-0"
                      >
                        Review & Resolve
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* SUBSCRIPTIONS & UPI VERIFICATION TAB */}
          {activeTab === 'subscriptions' && (
            <AdminSubscriptionPanel
              distributors={distributors}
              subscriptions={subscriptions}
              subscriptionPayments={subscriptionPayments}
              settings={settings}
              actor={profile}
              onSettingsSaved={() => void loadAll()}
            />
          )}

          {/* FIELD OPS & CASH COLLECTIONS TAB */}
          {activeTab === 'field_ops' && (
            <AdminFieldOpsPanel
              distributors={distributors}
              agents={fieldAgents}
              collections={fieldCollections}
              actor={profile}
            />
          )}

          {/* FINANCIAL REPORTS TAB */}
          {activeTab === 'financial_reports' && (
            <AdminFinancialReportsPanel
              distributors={distributors}
              subscriptions={subscriptions}
              subscriptionPayments={subscriptionPayments}
              fieldAgents={fieldAgents}
              fieldCollections={fieldCollections}
              whatsAppLogs={whatsappLogs}
              annualPrice={settings?.annual_subscription_price}
            />
          )}

          {/* WHATSAPP DELIVERY TRACKING TAB (ALL DISTRIBUTORS) */}
          {activeTab === 'whatsapp' && (
            <WhatsAppTrackingPanel
              logs={whatsappLogs}
              title="All-Distributor WhatsApp Delivery Performance"
              showDistributorColumn
              onRetry={handleRetryWhatsApp}
              loading={loading}
            />
          )}

          {/* ORIGINAL PDF AVAILABILITY, ACCESS AUDIT & WHATSAPP DOCUMENT MONITOR */}
          {activeTab === 'document_monitor' && <AdminDocumentMonitorPanel />}

          {/* B. RETAILER INTELLIGENCE TAB */}
          {activeTab === 'retailer_intel' && (
            <RetailerIntelligenceView
              retailers={retailers}
              invoices={invoices}
              invoiceItems={invoiceItems}
              payments={payments}
              adjustments={creditAdjustments}
              mappings={mappings}
              onSaveAdjustment={handleSaveAdjustment}
            />
          )}

          {/* C. DISTRIBUTOR INTELLIGENCE TAB */}
          {activeTab === 'distributor_intel' && (
            <DistributorIntelligenceView
              distributors={distributors}
              invoices={invoices}
            />
          )}

          {/* D. PAYMENT INTELLIGENCE TAB (Ageing + UTR Verification + Credit Notes) */}
          {activeTab === 'payments' && (
            <PaymentIntelligenceView
              retailers={retailers}
              invoices={invoices}
              payments={payments}
              adjustments={creditAdjustments}
              onVerifyPayment={handleVerifyPayment}
              onSaveAdjustment={handleSaveAdjustment}
              onVoidAdjustment={handleVoidAdjustment}
            />
          )}

          {/* E. AI PROCESSING MONITOR TAB */}
          {activeTab === 'ai_monitor' && (
            <AIProcessingMonitorView
              invoices={invoices}
              events={invoiceEvents}
              processingJobs={processingJobs}
              extractionLogs={extractionLogs}
              extractionStatus={extractionStatus}
              onInspectInvoice={setSelectedInvoice}
              onReprocessInvoice={handleReprocessInvoice}
            />
          )}

          {/* DISTRIBUTORS CRUD TAB */}
          {activeTab === 'distributors' && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <form
                onSubmit={handleSaveDistributor}
                className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 h-fit"
              >
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Plus className="w-4 h-4 text-navy-700" />
                  {distForm.distributor_id ? 'Edit Distributor' : 'Add Distributor Account'}
                </h2>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Company Name</label>
                  <input
                    required
                    value={distForm.name}
                    onChange={(e) => setDistForm({ ...distForm, name: e.target.value })}
                    placeholder="ABC Distributors Pvt Ltd"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">GSTIN (15-Char)</label>
                  <input
                    required
                    maxLength={15}
                    value={distForm.gstin}
                    onChange={(e) => setDistForm({ ...distForm, gstin: e.target.value.toUpperCase() })}
                    placeholder="27AAECA1234F1Z2"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Login Email (Google / Auth)</label>
                  <input
                    type="email"
                    required
                    value={distForm.owner_email}
                    onChange={(e) => setDistForm({ ...distForm, owner_email: e.target.value })}
                    placeholder="distributor@company.com"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                  <input
                    value={distForm.phone}
                    onChange={(e) => setDistForm({ ...distForm, phone: e.target.value })}
                    placeholder="+919876543210"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Address</label>
                  <input
                    value={distForm.address}
                    onChange={(e) => setDistForm({ ...distForm, address: e.target.value })}
                    placeholder="Industrial Area, Mumbai"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Status</label>
                  <select
                    value={distForm.status}
                    onChange={(e) => setDistForm({ ...distForm, status: e.target.value as AccountStatus })}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  >
                    <option value="active">Active</option>
                    <option value="disabled">Disabled</option>
                  </select>
                </div>
                <div className="flex gap-2 pt-2">
                  <button
                    type="submit"
                    className="flex-1 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800"
                  >
                    {distForm.distributor_id ? 'Update Account' : 'Create Distributor'}
                  </button>
                  {distForm.distributor_id && (
                    <button
                      type="button"
                      onClick={() =>
                        setDistForm({ name: '', gstin: '', owner_email: '', phone: '', address: '', status: 'active' })
                      }
                      className="px-3 py-2 text-xs border border-slate-300 rounded-lg"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </form>

              <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-4 border-b border-slate-200">
                  <h2 className="text-sm font-bold text-slate-900">Registered Distributors ({distributors.length})</h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="py-3 px-4 font-semibold">Distributor</th>
                        <th className="py-3 px-4 font-semibold">GSTIN</th>
                        <th className="py-3 px-4 font-semibold">Login Email</th>
                        <th className="py-3 px-4 font-semibold">Status</th>
                        <th className="py-3 px-4 font-semibold text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {distributors.map((d) => (
                        <tr key={d.distributor_id}>
                          <td className="py-3 px-4 font-semibold text-slate-900">{d.name}</td>
                          <td className="py-3 px-4 font-mono text-slate-600">{d.gstin}</td>
                          <td className="py-3 px-4 font-mono text-slate-600">{d.owner_email}</td>
                          <td className="py-3 px-4">
                            <span className={d.status === 'active' ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                              {d.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() =>
                                setDistForm({
                                  distributor_id: d.distributor_id,
                                  name: d.name,
                                  gstin: d.gstin,
                                  owner_email: d.owner_email,
                                  phone: d.phone || '',
                                  address: d.address || '',
                                  status: d.status,
                                })
                              }
                              className="text-navy-700 font-semibold hover:underline"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await deleteDistributorAccount(d.distributor_id, profile);
                                await loadAll();
                              }}
                              className="text-red-700 font-semibold hover:underline"
                            >
                              Delete
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* RETAILERS MANAGEMENT TAB (Multi-Distributor Mapped View + Audited Merge) */}
          {activeTab === 'retailers' && (() => {
            const distNameMap = new Map(distributors.map((d) => [d.distributor_id, d.name]));
            const mappingsByRet = new Map<string, DistributorRetailerMapping[]>();
            for (const m of mappings) {
              if (m.relationship_status === 'INACTIVE') continue;
              const arr = mappingsByRet.get(m.retailer_id) || [];
              arr.push(m);
              mappingsByRet.set(m.retailer_id, arr);
            }
            const rq = retailerSearch.trim().toLowerCase();
            const enrichedRetailers = retailers
              .map((r) => {
                const retMappings = mappingsByRet.get(r.retailer_id) || [];
                const connectedNames = retMappings.map(
                  (m) => m.distributor_name || distNameMap.get(m.distributor_id) || m.distributor_id,
                );
                if (connectedNames.length === 0 && r.assigned_distributor_id) {
                  connectedNames.push(distNameMap.get(r.assigned_distributor_id) || r.assigned_distributor_id);
                }
                const firstDate =
                  retMappings.map((m) => m.first_invoice_date).filter(Boolean).sort()[0] || '—';
                const lastDate =
                  retMappings.map((m) => m.last_invoice_date).filter(Boolean).sort().pop() || '—';
                const verStatus = r.merged_into_retailer_id
                  ? 'MERGED'
                  : r.registration_status || (r.is_provisional ? 'PROVISIONAL' : 'VERIFIED');
                return {
                  r,
                  retMappings,
                  connectedCount: Math.max(retMappings.length, r.assigned_distributor_id ? 1 : 0),
                  connectedNames: Array.from(new Set(connectedNames)),
                  firstDate,
                  lastDate,
                  verStatus,
                };
              })
              .filter((row) => {
                if (retailerFilter === 'PROVISIONAL' && row.verStatus !== 'PROVISIONAL') return false;
                if (retailerFilter === 'VERIFIED' && row.verStatus !== 'VERIFIED') return false;
                if (retailerFilter === 'MULTI_DIST' && row.connectedCount < 2) return false;
                if (!rq) return true;
                return (
                  row.r.retailer_id.toLowerCase().includes(rq) ||
                  row.r.shop_name.toLowerCase().includes(rq) ||
                  (row.r.gstin || '').toLowerCase().includes(rq) ||
                  (row.r.mobile || '').toLowerCase().includes(rq) ||
                  (row.r.city || '').toLowerCase().includes(rq) ||
                  (row.r.district || '').toLowerCase().includes(rq)
                );
              });

            return (
              <div className="space-y-6">
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                  <form
                    onSubmit={handleSaveRetailer}
                    className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 h-fit"
                  >
                    <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <Plus className="w-4 h-4 text-navy-700" />
                      {retForm.retailer_id ? `Edit ${retForm.retailer_id}` : 'Add Retailer Account'}
                    </h2>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Shop / Retailer Name</label>
                      <input
                        required
                        value={retForm.shop_name}
                        onChange={(e) => setRetForm({ ...retForm, shop_name: e.target.value })}
                        placeholder="Sharma General Store"
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Mobile (+91)</label>
                        <input
                          required={!retForm.retailer_id}
                          value={retForm.mobile}
                          onChange={(e) => setRetForm({ ...retForm, mobile: e.target.value })}
                          placeholder="+919876543210"
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">GSTIN</label>
                        <input
                          maxLength={15}
                          value={retForm.gstin}
                          onChange={(e) => setRetForm({ ...retForm, gstin: e.target.value.toUpperCase() })}
                          placeholder="09ABCDE1234F1Z5"
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Login Email</label>
                      <input
                        type="email"
                        required={!retForm.retailer_id}
                        value={retForm.owner_email}
                        onChange={(e) => setRetForm({ ...retForm, owner_email: e.target.value })}
                        placeholder="retailer@shop.com"
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">City</label>
                        <input
                          value={retForm.city}
                          onChange={(e) => setRetForm({ ...retForm, city: e.target.value })}
                          placeholder="Jhansi"
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">District</label>
                        <input
                          value={retForm.district}
                          onChange={(e) => setRetForm({ ...retForm, district: e.target.value })}
                          placeholder="Jhansi"
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">State</label>
                        <input
                          value={retForm.state}
                          onChange={(e) => setRetForm({ ...retForm, state: e.target.value })}
                          placeholder="Uttar Pradesh"
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">PIN Code</label>
                        <input
                          maxLength={6}
                          value={retForm.pincode}
                          onChange={(e) => setRetForm({ ...retForm, pincode: e.target.value.replace(/\D/g, '') })}
                          placeholder="284001"
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Address</label>
                      <input
                        value={retForm.address}
                        onChange={(e) => setRetForm({ ...retForm, address: e.target.value })}
                        placeholder="Shop 14, Main Market"
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Verification</label>
                        <select
                          value={retForm.registration_status}
                          onChange={(e) =>
                            setRetForm({
                              ...retForm,
                              registration_status: e.target.value as typeof retForm.registration_status,
                            })
                          }
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                        >
                          <option value="PROVISIONAL">Provisional</option>
                          <option value="AUTO_REGISTERED">Auto-Registered</option>
                          <option value="VERIFIED">Verified</option>
                          <option value="UNVERIFIED">Unverified</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Status</label>
                        <select
                          value={retForm.status}
                          onChange={(e) => setRetForm({ ...retForm, status: e.target.value as AccountStatus })}
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                        >
                          <option value="active">Active</option>
                          <option value="disabled">Disabled</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Primary Distributor</label>
                      <select
                        value={retForm.assigned_distributor_id}
                        onChange={(e) => setRetForm({ ...retForm, assigned_distributor_id: e.target.value })}
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                      >
                        <option value="">-- Unassigned --</option>
                        {distributors.map((d) => (
                          <option key={d.distributor_id} value={d.distributor_id}>{d.name}</option>
                        ))}
                      </select>
                    </div>
                    <div className="border-t border-slate-100 pt-2 space-y-2">
                      <label className="block text-xs font-medium text-slate-700">
                        Opening Balance (INR — Optional)
                      </label>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={retForm.opening_balance}
                        onChange={(e) => setRetForm({ ...retForm, opening_balance: e.target.value })}
                        placeholder="Leave blank if unknown"
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                      />
                      <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={retForm.opening_balance_verified}
                          onChange={(e) =>
                            setRetForm({ ...retForm, opening_balance_verified: e.target.checked })
                          }
                        />
                        Opening balance reconciled &amp; verified
                      </label>
                    </div>
                    <div className="flex gap-2 pt-2">
                      <button
                        type="submit"
                        className="flex-1 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800"
                      >
                        {retForm.retailer_id ? 'Update Retailer' : 'Create Retailer'}
                      </button>
                      {retForm.retailer_id && (
                        <button
                          type="button"
                          onClick={() =>
                            setRetForm({
                              shop_name: '',
                              gstin: '',
                              owner_email: '',
                              mobile: '',
                              address: '',
                              city: '',
                              district: '',
                              state: '',
                              pincode: '',
                              registration_status: 'VERIFIED',
                              assigned_distributor_id: '',
                              opening_balance: '',
                              opening_balance_verified: false,
                              status: 'active',
                            })
                          }
                          className="px-3 py-2 text-xs border border-slate-300 rounded-lg"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </form>

                  <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
                    <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <h2 className="text-sm font-bold text-slate-900">
                        Registered Retailers ({enrichedRetailers.length})
                      </h2>
                      <div className="flex flex-wrap gap-2">
                        <input
                          value={retailerSearch}
                          onChange={(e) => setRetailerSearch(e.target.value)}
                          placeholder="Search ID, name, GSTIN, city..."
                          className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                        />
                        <select
                          value={retailerFilter}
                          onChange={(e) => setRetailerFilter(e.target.value as typeof retailerFilter)}
                          className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg"
                        >
                          <option value="ALL">All Statuses</option>
                          <option value="PROVISIONAL">Provisional Only</option>
                          <option value="VERIFIED">Verified Only</option>
                          <option value="MULTI_DIST">Multi-Distributor (2+)</option>
                        </select>
                      </div>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="py-3 px-3 font-semibold">Retailer ID &amp; Name</th>
                            <th className="py-3 px-3 font-semibold">GSTIN / Mobile</th>
                            <th className="py-3 px-3 font-semibold">City / District</th>
                            <th className="py-3 px-3 font-semibold">Distributors</th>
                            <th className="py-3 px-3 font-semibold">First / Last Bill</th>
                            <th className="py-3 px-3 font-semibold">Verification</th>
                            <th className="py-3 px-3 font-semibold text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {enrichedRetailers.map(({ r, connectedCount, connectedNames, firstDate, lastDate, verStatus }) => (
                            <tr key={r.retailer_id} className={r.merged_into_retailer_id ? 'opacity-60 bg-slate-50' : ''}>
                              <td className="py-3 px-3">
                                <p className="font-semibold text-slate-900">{r.shop_name}</p>
                                <p className="font-mono text-[10px] text-slate-500">{r.retailer_id}</p>
                              </td>
                              <td className="py-3 px-3 font-mono text-[11px] text-slate-700">
                                <div>{r.gstin || '—'}</div>
                                <div className="text-slate-500">{r.mobile || 'No mobile'}</div>
                              </td>
                              <td className="py-3 px-3 text-slate-700">
                                {[r.city, r.district].filter(Boolean).join(', ') || '—'}
                              </td>
                              <td className="py-3 px-3">
                                <span className="font-mono font-bold text-navy-900">{connectedCount}</span>
                                <p className="text-[10px] text-slate-500 max-w-[160px] truncate" title={connectedNames.join(', ')}>
                                  {connectedNames.join(', ') || '—'}
                                </p>
                              </td>
                              <td className="py-3 px-3 font-mono text-[10px] text-slate-600 whitespace-nowrap">
                                <div>1st: {firstDate}</div>
                                <div>Last: {lastDate}</div>
                              </td>
                              <td className="py-3 px-3">
                                <span
                                  className={`text-[10px] font-semibold px-2 py-0.5 rounded border whitespace-nowrap ${
                                    verStatus === 'VERIFIED'
                                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                      : verStatus === 'MERGED'
                                      ? 'bg-slate-200 text-slate-700 border-slate-300'
                                      : 'bg-amber-50 text-amber-800 border-amber-200'
                                  }`}
                                >
                                  {verStatus}
                                </span>
                              </td>
                              <td className="py-3 px-3 text-right space-x-2 whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => setSelectedRetailerId(r.retailer_id)}
                                  className="text-emerald-700 font-semibold hover:underline"
                                >
                                  Details
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRetForm({
                                      retailer_id: r.retailer_id,
                                      shop_name: r.shop_name,
                                      gstin: r.gstin || '',
                                      owner_email: r.owner_email,
                                      mobile: r.mobile,
                                      address: r.address || '',
                                      city: r.city || '',
                                      district: r.district || '',
                                      state: r.state || '',
                                      pincode: r.pincode || '',
                                      registration_status:
                                        r.registration_status || (r.is_provisional ? 'PROVISIONAL' : 'VERIFIED'),
                                      assigned_distributor_id: r.assigned_distributor_id || '',
                                      opening_balance:
                                        r.opening_balance !== undefined && r.opening_balance !== null
                                          ? String(r.opening_balance)
                                          : '',
                                      opening_balance_verified: Boolean(r.opening_balance_verified),
                                      status: r.status,
                                    })
                                  }
                                  className="text-navy-700 font-semibold hover:underline"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await deleteRetailerAccount(r.retailer_id, profile);
                                    await loadAll();
                                  }}
                                  className="text-red-700 font-semibold hover:underline"
                                >
                                  Delete
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>

                {selectedRetailerId && (
                  <RetailerDetailsModal
                    retailerId={selectedRetailerId}
                    allRetailers={retailers}
                    onClose={() => setSelectedRetailerId(null)}
                    onMerged={(msg) => {
                      setNotice(msg);
                      void loadAll();
                    }}
                  />
                )}
              </div>
            );
          })()}

          {/* MANUFACTURERS & ANALYTICAL WAREHOUSE CONTROL TAB */}
          {activeTab === 'manufacturers' && profile && (
            <AdminManufacturerControl
              manufacturers={manufacturers}
              actor={profile}
              onReloadAll={loadAll}
              onError={setError}
              onNotice={setNotice}
            />
          )}

          {/* USER PERMISSIONS TAB */}
          {activeTab === 'users' && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="p-4 border-b border-slate-200">
                <h2 className="text-sm font-bold text-slate-900">Authenticated User Roles & Permissions</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="py-3 px-4 font-semibold">User</th>
                      <th className="py-3 px-4 font-semibold">Email</th>
                      <th className="py-3 px-4 font-semibold">Role</th>
                      <th className="py-3 px-4 font-semibold">Entity ID</th>
                      <th className="py-3 px-4 font-semibold">Status</th>
                      <th className="py-3 px-4 font-semibold text-right">Controls</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {users.map((u) => (
                      <tr key={u.uid}>
                        <td className="py-3 px-4 font-semibold text-slate-900">{u.display_name}</td>
                        <td className="py-3 px-4 font-mono text-slate-600">{u.email}</td>
                        <td className="py-3 px-4">
                          <select
                            disabled={u.uid === profile.uid}
                            value={u.role}
                            onChange={async (e) => {
                              await updateUserStatusOrRole(
                                u.uid,
                                { role: e.target.value as UserRole },
                                profile
                              );
                              await loadAll();
                            }}
                            className="px-2 py-1 text-xs border border-slate-300 rounded bg-white disabled:opacity-50"
                          >
                            <option value="admin">admin</option>
                            <option value="distributor">distributor</option>
                            <option value="retailer">retailer</option>
                            <option value="manufacturer">manufacturer</option>
                          </select>
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-500">{u.entity_id || '—'}</td>
                        <td className="py-3 px-4 font-semibold">
                          <span className={u.status === 'active' ? 'text-emerald-700' : 'text-red-700'}>
                            {u.status}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          {u.uid !== profile.uid && (
                            <button
                              type="button"
                              onClick={async () => {
                                await updateUserStatusOrRole(
                                  u.uid,
                                  { status: u.status === 'active' ? 'disabled' : 'active' },
                                  profile
                                );
                                await loadAll();
                              }}
                              className="px-2.5 py-1 text-xs font-semibold border border-slate-300 rounded hover:bg-slate-50"
                            >
                              {u.status === 'active' ? 'Disable' : 'Re-Enable'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* AUDIT & DELETION HISTORY TAB */}
          {activeTab === 'audit' && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="p-4 border-b border-slate-200">
                <h2 className="text-sm font-bold text-slate-900">Immutable Audit & Deletion/Hiding History</h2>
              </div>
              {auditLogs.length === 0 ? (
                <div className="p-8 text-xs text-slate-500">No audit entries recorded yet.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="py-3 px-4 font-semibold">Timestamp</th>
                        <th className="py-3 px-4 font-semibold">Action</th>
                        <th className="py-3 px-4 font-semibold">Actor</th>
                        <th className="py-3 px-4 font-semibold">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {auditLogs.map((log) => (
                        <tr key={log.audit_id}>
                          <td className="py-3 px-4 font-mono text-slate-500 whitespace-nowrap">
                            {formatTimestamp(log.created_at)}
                          </td>
                          <td className="py-3 px-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                            {log.action}
                          </td>
                          <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                            {log.actor_email || log.actor_uid} ({log.actor_role})
                          </td>
                          <td className="py-3 px-4 text-slate-600">{log.details}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ZOHO & PLATFORM SETTINGS TAB */}
          {activeTab === 'settings' && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 h-fit">
                <h2 className="text-sm font-bold text-slate-900">Server Secret Readiness</h2>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Private API keys (`ZOHO_API_KEY`, `GEMINI_API_KEY`) are stored strictly in server environment secrets / Google Cloud Secret Manager and never exposed to browsers or Firestore.
                </p>
                <div className="space-y-2 text-xs border-t border-slate-100 pt-3">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Zoho Endpoint</span>
                    <span className="font-mono text-slate-900">cpaas.zoho.in/v1.1/whatsapp</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">ZOHO_API_KEY</span>
                    <span className={waConfig?.has_api_key ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                      {waConfig?.has_api_key ? 'Configured on Server' : 'Pending in Secrets'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">WHATSAPP_FROM_NUMBER</span>
                    <span className={waConfig?.has_from_number ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                      {waConfig?.has_from_number ? waConfig.from_number_masked : 'Set via Env or Form'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">WHATSAPP_TEMPLATE_KEY</span>
                    <span className={waConfig?.has_template_key ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                      {waConfig?.has_template_key ? 'Configured on Server' : 'Set via Env or Form'}
                    </span>
                  </div>
                </div>
              </div>

              <form
                onSubmit={handleSaveSettings}
                className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-6 space-y-4"
              >
                <h2 className="text-sm font-bold text-slate-900">
                  Zoho CPaaS Template, Notification Rules & Retention Policy
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Zoho Agent Alias</label>
                    <input
                      value={settingsForm.zoho_agent_alias}
                      onChange={(e) => setSettingsForm({ ...settingsForm, zoho_agent_alias: e.target.value })}
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Approved Sender Number</label>
                    <input
                      value={settingsForm.whatsapp_from_number}
                      onChange={(e) => setSettingsForm({ ...settingsForm, whatsapp_from_number: e.target.value })}
                      placeholder="+91XXXXXXXXXX"
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Approved Zoho Template Key</label>
                    <input
                      value={settingsForm.whatsapp_template_key}
                      onChange={(e) => setSettingsForm({ ...settingsForm, whatsapp_template_key: e.target.value })}
                      placeholder="Enter your Zoho-approved template_key"
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Retention Period (Days)</label>
                    <input
                      type="number"
                      min={30}
                      max={3650}
                      value={settingsForm.retention_days}
                      onChange={(e) => setSettingsForm({ ...settingsForm, retention_days: Number(e.target.value) })}
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Global Manufacturer k-Anonymity Privacy Threshold (Minimum Distinct Retail Outlets)
                    </label>
                    <input
                      type="number"
                      min={3}
                      max={1000}
                      value={settingsForm.privacy_min_retailers}
                      onChange={(e) =>
                        setSettingsForm({
                          ...settingsForm,
                          privacy_min_retailers: Math.max(3, Number(e.target.value) || 10),
                        })
                      }
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    WhatsApp Template Reference Body
                  </label>
                  <textarea
                    rows={5}
                    value={settingsForm.whatsapp_template_body}
                    onChange={(e) => setSettingsForm({ ...settingsForm, whatsapp_template_body: e.target.value })}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Retailer Payment Instructions
                  </label>
                  <textarea
                    rows={3}
                    value={settingsForm.payment_instructions}
                    onChange={(e) => setSettingsForm({ ...settingsForm, payment_instructions: e.target.value })}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>

                <div className="flex flex-wrap gap-6 text-xs">
                  <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settingsForm.auto_send_on_verify}
                      onChange={(e) => setSettingsForm({ ...settingsForm, auto_send_on_verify: e.target.checked })}
                    />
                    Auto-send WhatsApp immediately when AI processing is COMPLETED / VERIFIED
                  </label>
                  <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settingsForm.block_duplicate_whatsapp}
                      onChange={(e) =>
                        setSettingsForm({ ...settingsForm, block_duplicate_whatsapp: e.target.checked })
                      }
                    />
                    Enforce idempotent duplicate notification blocking
                  </label>
                  <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settingsForm.distributor_registration_enabled}
                      onChange={(e) =>
                        setSettingsForm({
                          ...settingsForm,
                          distributor_registration_enabled: e.target.checked,
                        })
                      }
                    />
                    Enable public &ldquo;Register as Distributor&rdquo; CTA on the homepage and distributor login
                  </label>
                </div>

                <div className="pt-2">
                  <button
                    type="submit"
                    className="px-5 py-2.5 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800"
                  >
                    Save Platform Settings
                  </button>
                </div>
              </form>
            </div>
          )}
        </main>
      </div>

      {selectedInvoice && (
        <InvoiceDetailModal
          invoice={selectedInvoice}
          actor={profile}
          retailers={retailers}
          manufacturers={manufacturers}
          platformSettings={settings}
          onClose={() => setSelectedInvoice(null)}
          onUpdated={loadAll}
        />
      )}
    </div>
  );
}
