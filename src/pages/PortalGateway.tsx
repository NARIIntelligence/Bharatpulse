import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  Cpu,
  FileCheck2,
  FileSpreadsheet,
  FileUp,
  History,
  Link2,
  Lock,
  MessageSquare,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { getPublicPortalConfig } from '../services/firestoreService';

interface DistributorFeature {
  index: string;
  title: string;
  description: string;
  icon: typeof FileUp;
}

const DISTRIBUTOR_FEATURES: DistributorFeature[] = [
  {
    index: '01',
    title: 'Easy Invoice PDF Upload',
    description:
      'Drag and drop single or batch distributor invoice PDFs directly from your desktop or mobile browser with instant checksum validation.',
    icon: FileUp,
  },
  {
    index: '02',
    title: 'Tally Invoice Support',
    description:
      'Built for Indian Tally Prime and ERP GST bills—supporting unmodified Tally PDF exports, invoice scans, and XML voucher formats.',
    icon: FileSpreadsheet,
  },
  {
    index: '03',
    title: 'Automatic Retailer Identification',
    description:
      'Reads buyer GSTIN, shop name, registered mobile number, and pincode directly from each bill to identify the exact retail outlet.',
    icon: UserCheck,
  },
  {
    index: '04',
    title: 'Automatic Retailer Registration',
    description:
      'New retail buyers encountered on verified GST bills are automatically onboarded into the retailer directory without duplicate accounts.',
    icon: UserPlus,
  },
  {
    index: '05',
    title: 'Distributor-Retailer Mapping',
    description:
      'Verifies seller GSTIN against your distributor profile and maintains clean many-to-many distributor-to-retailer supply links.',
    icon: Link2,
  },
  {
    index: '06',
    title: 'Automatic Invoice Processing',
    description:
      'Extracts invoice numbers, dates, HSN/SKU line items, CGST/SGST/IGST taxes, and totals automatically in the background.',
    icon: Cpu,
  },
  {
    index: '07',
    title: 'Original Invoice Preservation',
    description:
      'Archives every original distributor PDF byte-for-byte in a SHA-256 verified permanent vault for GST audit and compliance retention.',
    icon: Lock,
  },
  {
    index: '08',
    title: 'WhatsApp Invoice Delivery',
    description:
      'Delivers your actual original distributor PDF invoice directly to the retailer on WhatsApp with full delivery status tracking.',
    icon: MessageSquare,
  },
  {
    index: '09',
    title: 'Invoice Upload History',
    description:
      'Track every uploaded file, processing state, delivery audit trail, and search your distributor upload log from one clean console.',
    icon: History,
  },
];

const WORKFLOW_STEPS = [
  {
    step: '01',
    title: 'Upload Original Bill',
    detail: 'Drop Tally PDF invoices, GST bill photos, or Tally XML files into your distributor console.',
  },
  {
    step: '02',
    title: 'Verify & Extract GST Data',
    detail: 'Seller GSTIN, buyer GSTIN, line items, and tax totals are extracted and validated automatically.',
  },
  {
    step: '03',
    title: 'Auto-Register & Map Retailer',
    detail: 'Existing retailers are matched by GSTIN or verified mobile; new buyers are registered and mapped automatically.',
  },
  {
    step: '04',
    title: 'Archive & Deliver on WhatsApp',
    detail: 'The unmodified PDF is sealed in the permanent vault and sent straight to the retailer via WhatsApp.',
  },
];

export function DistributorHomepage() {
  const [registrationEnabled, setRegistrationEnabled] = useState(false);

  useEffect(() => {
    let mounted = true;
    getPublicPortalConfig()
      .then((cfg) => {
        if (mounted) {
          setRegistrationEnabled(Boolean(cfg.distributor_registration_enabled));
        }
      })
      .catch(() => {
        if (mounted) setRegistrationEnabled(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  return (
    <div className="min-h-screen bg-white text-slate-900 flex flex-col overflow-x-clip">
      {/* Strict 3-Zone Top Bar Contract (Distributor-Focused) */}
      <header className="border-b border-slate-200 bg-white sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4 sm:gap-8">
          <Link
            to="/"
            className="text-lg font-bold tracking-tight text-navy-900 font-display whitespace-nowrap shrink-0"
          >
            RetailPulse AI
          </Link>

          <nav
            aria-label="Distributor platform navigation"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600"
          >
            <a
              href="#features"
              className="hover:text-navy-900 transition-colors whitespace-nowrap shrink-0"
            >
              Capabilities
            </a>
            <a
              href="#workflow"
              className="hover:text-navy-900 transition-colors whitespace-nowrap shrink-0"
            >
              How It Works
            </a>
            <a
              href="#whatsapp"
              className="hover:text-navy-900 transition-colors whitespace-nowrap shrink-0"
            >
              WhatsApp Delivery
            </a>
            <a
              href="#security"
              className="hover:text-navy-900 transition-colors whitespace-nowrap shrink-0"
            >
              Vault Security
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <Link
              to="/distributor/login"
              className="px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap shrink-0"
            >
              Distributor Login
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero Section: Distributor-Only Focus */}
        <section className="max-w-7xl mx-auto px-4 sm:px-6 py-12 sm:py-16 lg:py-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            <div className="lg:col-span-7 flex flex-col justify-center">
              <p className="text-xs font-semibold text-navy-700 tracking-wide mb-3">
                Indian GST Billing · Tally Invoice Ready · Permanent Vault · WhatsApp Delivery
              </p>
              <h1 className="text-3xl sm:text-4xl lg:text-[2.75rem] font-bold tracking-tight text-slate-950 leading-[1.12] [text-wrap:balance]">
                RetailPulse AI – Automated Distributor Invoice Platform
              </h1>
              <p className="mt-5 text-base sm:text-lg text-slate-600 leading-relaxed max-w-2xl">
                Upload distributor invoices, automatically register retailers, deliver original bills
                through WhatsApp and power intelligent retail operations.
              </p>

              <div className="mt-8 flex flex-col sm:flex-row items-stretch sm:items-center gap-3.5">
                <Link
                  to="/distributor/login"
                  className="inline-flex items-center justify-center gap-2 px-6 py-3 text-sm font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap"
                >
                  Distributor Login
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </Link>

                {registrationEnabled && (
                  <Link
                    to="/distributor/login?mode=register"
                    className="inline-flex items-center justify-center gap-2 px-6 py-3 text-sm font-semibold text-navy-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
                  >
                    Register as Distributor
                  </Link>
                )}
              </div>

              <div className="mt-8 pt-6 border-t border-slate-200 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-x-5 gap-y-1.5 text-xs text-slate-500">
                <span>Byte-for-byte original PDF archival</span>
                <span aria-hidden="true" className="hidden sm:inline">
                  ·
                </span>
                <span>GSTIN-first retailer matching</span>
                <span aria-hidden="true" className="hidden sm:inline">
                  ·
                </span>
                <span>Role-isolated Firebase security</span>
              </div>
            </div>

            {/* Right Architectural Panel: Live Distributor Invoice Flow */}
            <div className="lg:col-span-5 flex">
              <div className="w-full rounded-xl bg-navy-900 text-white p-6 sm:p-8 flex flex-col justify-between border border-navy-800">
                <div>
                  <p className="text-xs font-medium text-navy-200">
                    Automated Distributor Pipeline
                  </p>
                  <h2 className="mt-1.5 text-lg font-bold tracking-tight text-white">
                    From Tally export to verified retailer WhatsApp delivery
                  </h2>
                </div>

                <ol className="mt-6 space-y-4">
                  {WORKFLOW_STEPS.map((item) => (
                    <li
                      key={item.step}
                      className="flex items-start gap-3.5 pb-4 border-b border-navy-800 last:border-b-0 last:pb-0"
                    >
                      <span className="font-mono text-xs font-semibold text-navy-200 pt-0.5 tabular-nums shrink-0">
                        {item.step}
                      </span>
                      <div>
                        <p className="text-sm font-semibold text-white">{item.title}</p>
                        <p className="mt-0.5 text-xs text-slate-300 leading-relaxed">
                          {item.detail}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>

                <div className="mt-6 pt-5 border-t border-navy-800 flex items-center justify-between text-xs text-navy-200">
                  <span className="inline-flex items-center gap-1.5">
                    <FileCheck2 className="w-4 h-4 shrink-0" />
                    SHA-256 Verified Original PDFs
                  </span>
                  <span className="font-mono">PDF · IMG · XML</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Core Distributor Features (All 9 Required Capabilities) */}
        <section id="features" className="border-t border-slate-200 bg-slate-50">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-14 sm:py-20">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold text-navy-700 tracking-wide">
                Distributor Capabilities
              </p>
              <h2 className="mt-2 text-2xl sm:text-3xl font-bold tracking-tight text-slate-950">
                Everything a distributor needs for paperless GST invoice operations
              </h2>
              <p className="mt-3 text-sm sm:text-base text-slate-600 leading-relaxed">
                Upload once from your billing desk and let RetailPulse AI handle retailer
                identification, account onboarding, permanent PDF storage, and WhatsApp dispatch.
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {DISTRIBUTOR_FEATURES.map((feature) => {
                const Icon = feature.icon;
                return (
                  <article
                    key={feature.index}
                    className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between"
                  >
                    <div>
                      <div className="flex items-center justify-between mb-4">
                        <div className="w-10 h-10 rounded-lg bg-navy-50 text-navy-900 flex items-center justify-center">
                          <Icon className="w-5 h-5" />
                        </div>
                        <span className="text-xs font-mono text-slate-400 tabular-nums">
                          {feature.index}
                        </span>
                      </div>
                      <h3 className="text-base font-bold text-slate-900">
                        {feature.index}. {feature.title}
                      </h3>
                      <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                        {feature.description}
                      </p>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        {/* Dedicated Operational Highlights: Workflow & WhatsApp Original PDF Delivery */}
        <section id="workflow" className="border-t border-slate-200 bg-white">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-14 sm:py-20">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-10 lg:gap-16 items-start">
              <div id="whatsapp">
                <p className="text-xs font-semibold text-navy-700 tracking-wide">
                  Original Bill Delivery
                </p>
                <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-950">
                  Real original Tally bills delivered on WhatsApp—never recreated summaries
                </h2>
                <p className="mt-3 text-sm sm:text-base text-slate-600 leading-relaxed">
                  Retailers receive the exact unmodified PDF uploaded by your billing team. Each
                  dispatch is logged with delivery status and guarded against duplicate sends.
                </p>
                <ul className="mt-6 space-y-3 text-sm text-slate-700">
                  <li className="flex items-start gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-navy-800 mt-0.5 shrink-0" />
                    <span>
                      Preserves company letterhead, GSTIN tax tables, batch numbers, and payment
                      terms byte-for-byte.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-navy-800 mt-0.5 shrink-0" />
                    <span>
                      Matches buyer GSTIN first and verified mobile second so invoices reach the
                      right shopkeeper.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-navy-800 mt-0.5 shrink-0" />
                    <span>
                      Full upload history lets your staff verify processing status and hide old
                      rows without deleting compliance records.
                    </span>
                  </li>
                </ul>
              </div>

              <div
                id="security"
                className="bg-slate-50 border border-slate-200 rounded-xl p-6 sm:p-8 space-y-5"
              >
                <p className="text-xs font-semibold text-navy-700 tracking-wide">
                  Permanent Vault &amp; Access Isolation
                </p>
                <h3 className="text-xl font-bold text-slate-950">
                  Built for secure, single-tenant distributor billing
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Every distributor workspace is strictly isolated by verified distributor identity.
                  Uploaded documents are hashed with SHA-256 and retained in permanent storage even
                  if cleared from your active upload view.
                </p>
                <div className="pt-2 flex flex-col sm:flex-row gap-3">
                  <Link
                    to="/distributor/login"
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap"
                  >
                    Distributor Login
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </Link>
                  {registrationEnabled && (
                    <Link
                      to="/distributor/login?mode=register"
                      className="inline-flex items-center justify-center px-5 py-2.5 text-sm font-semibold text-navy-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
                    >
                      Register as Distributor
                    </Link>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer (Distributor-Focused Homepage) */}
      <footer className="border-t border-slate-200 bg-slate-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <span>RetailPulse AI · Automated Distributor Invoice Platform</span>
          <div className="flex flex-wrap items-center justify-center gap-5">
            <a href="#features" className="hover:text-navy-900 transition-colors">
              Capabilities
            </a>
            <a href="#workflow" className="hover:text-navy-900 transition-colors">
              How It Works
            </a>
            <a href="#security" className="hover:text-navy-900 transition-colors">
              Vault Security
            </a>
            <Link to="/distributor/login" className="font-medium text-slate-700 hover:text-navy-900 transition-colors">
              Distributor Login
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}

// Preserve existing export symbol for backward compatibility
export const PortalGateway = DistributorHomepage;
