import React, { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { DistributorHomepage } from './pages/PortalGateway';
import { AdminLoginPage } from './pages/auth/AdminLoginPage';
import { DistributorLoginPage } from './pages/auth/DistributorLoginPage';
import { RetailerLoginPage } from './pages/auth/RetailerLoginPage';
import { ManufacturerLoginPage } from './pages/auth/ManufacturerLoginPage';
import { FieldAgentLoginPage } from './pages/auth/FieldAgentLoginPage';
import { AdminPortal } from './pages/AdminPortal';
import { DistributorPortal } from './pages/DistributorPortal';
import { RetailerPortal } from './pages/RetailerPortal';
import { ManufacturerPortal } from './pages/ManufacturerPortal';
import { FieldAgentPortal } from './pages/FieldAgentPortal';
import { SecureInvoiceViewer } from './pages/SecureInvoiceViewer';
import { verifyPortalRoleOnBackend } from './services/apiClient';
import { evaluatePortalAccess } from './utils/portalAuth';
import type { UserRole } from './types/domain';

function RoleProtectedRoute({
  allowedRole,
  loginPath,
  children,
}: {
  allowedRole: UserRole;
  loginPath: string;
  children: React.ReactNode;
}) {
  const { profile, authReady, loadingProfile } = useAuth();
  const [verifiedKey, setVerifiedKey] = useState<string | null>(null);
  const [backendDenied, setBackendDenied] = useState(false);

  const expectedKey = profile ? `${profile.uid}:${allowedRole}` : null;

  useEffect(() => {
    if (!authReady || loadingProfile || !profile) {
      setVerifiedKey(null);
      setBackendDenied(false);
      return;
    }

    const localDecision = evaluatePortalAccess({
      userRole: profile.role,
      expectedRole: allowedRole,
      accountStatus: profile.status,
      email: profile.email,
    });

    if (!localDecision.allowed) {
      setBackendDenied(true);
      return;
    }

    if (verifiedKey === expectedKey) {
      return;
    }

    let cancelled = false;
    setBackendDenied(false);
    verifyPortalRoleOnBackend(allowedRole)
      .then((res) => {
        if (cancelled) return;
        if (res.ok) {
          setVerifiedKey(expectedKey);
          setBackendDenied(false);
        } else {
          setBackendDenied(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBackendDenied(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [authReady, loadingProfile, profile, allowedRole, expectedKey, verifiedKey]);

  if (!authReady || loadingProfile) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <p className="text-sm text-slate-600">Verifying authenticated portal session...</p>
      </div>
    );
  }

  if (!profile || profile.role !== allowedRole || profile.status !== 'active' || backendDenied) {
    return <Navigate to={loginPath} replace />;
  }

  if (verifiedKey !== expectedKey) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <p className="text-sm text-slate-600">Confirming server-side role authorization...</p>
      </div>
    );
  }

  return <>{children}</>;
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            {/* Public Distributor-Focused Homepage */}
            <Route path="/" element={<DistributorHomepage />} />

            {/* Independent Admin Portal */}
            <Route path="/admin/login" element={<AdminLoginPage />} />
            <Route
              path="/admin/*"
              element={
                <RoleProtectedRoute allowedRole="admin" loginPath="/admin/login">
                  <AdminPortal />
                </RoleProtectedRoute>
              }
            />

            {/* Independent Distributor Portal */}
            <Route path="/distributor/login" element={<DistributorLoginPage />} />
            <Route
              path="/distributor/*"
              element={
                <RoleProtectedRoute allowedRole="distributor" loginPath="/distributor/login">
                  <DistributorPortal />
                </RoleProtectedRoute>
              }
            />

            {/* Independent Retailer Portal */}
            <Route path="/retailer/login" element={<RetailerLoginPage />} />
            <Route
              path="/retailer/*"
              element={
                <RoleProtectedRoute allowedRole="retailer" loginPath="/retailer/login">
                  <RetailerPortal />
                </RoleProtectedRoute>
              }
            />

            {/* Independent Manufacturer Market Intelligence Portal */}
            <Route path="/manufacturer/login" element={<ManufacturerLoginPage />} />
            <Route
              path="/manufacturer/*"
              element={
                <RoleProtectedRoute allowedRole="manufacturer" loginPath="/manufacturer/login">
                  <ManufacturerPortal />
                </RoleProtectedRoute>
              }
            />

            {/* Independent Field Agent Collection Portal */}
            <Route path="/field-agent/login" element={<FieldAgentLoginPage />} />
            <Route
              path="/field-agent/dashboard"
              element={
                <RoleProtectedRoute allowedRole="field_agent" loginPath="/field-agent/login">
                  <FieldAgentPortal />
                </RoleProtectedRoute>
              }
            />
            <Route
              path="/field-agent"
              element={
                <RoleProtectedRoute allowedRole="field_agent" loginPath="/field-agent/login">
                  <Navigate to="/field-agent/dashboard" replace />
                </RoleProtectedRoute>
              }
            />
            <Route
              path="/field-agent/*"
              element={
                <RoleProtectedRoute allowedRole="field_agent" loginPath="/field-agent/login">
                  <Navigate to="/field-agent/dashboard" replace />
                </RoleProtectedRoute>
              }
            />

            {/* Secure WhatsApp Invoice Link Viewer */}
            <Route path="/invoice/:invoiceId" element={<SecureInvoiceViewer />} />

            {/* Fallback */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </ErrorBoundary>
  );
}
