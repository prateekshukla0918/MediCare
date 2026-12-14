import React, { lazy, Suspense } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { SocketProvider } from './context/SocketContext';
import { Navbar, WorkspaceSidebar } from './components/layout/Navbar';
import { Footer } from './components/layout/Footer';

import { UserRole } from './types';

const LandingPage = lazy(() => import('./pages/public/LandingPage').then((module) => ({ default: module.LandingPage })));
const FindDoctorsPage = lazy(() => import('./pages/public/FindDoctorsPage').then((module) => ({ default: module.FindDoctorsPage })));
const DoctorProfilePage = lazy(() => import('./pages/public/DoctorProfilePage').then((module) => ({ default: module.DoctorProfilePage })));
const AuthPage = lazy(() => import('./pages/public/AuthPage').then((module) => ({ default: module.AuthPage })));
const HowItWorksPage = lazy(() => import('./pages/public/HowItWorksPage').then((module) => ({ default: module.HowItWorksPage })));
const AboutPage = lazy(() => import('./pages/public/AboutPage').then((module) => ({ default: module.AboutPage })));
const PatientDashboard = lazy(() => import('./pages/patient/PatientDashboard').then((module) => ({ default: module.PatientDashboard })));
const MyAppointmentsPage = lazy(() => import('./pages/patient/MyAppointmentsPage').then((module) => ({ default: module.MyAppointmentsPage })));
const MedicalRecordsPage = lazy(() => import('./pages/patient/MedicalRecordsPage').then((module) => ({ default: module.MedicalRecordsPage })));
const PrescriptionsPage = lazy(() => import('./pages/patient/PrescriptionsPage').then((module) => ({ default: module.PrescriptionsPage })));
const FollowUpsPage = lazy(() => import('./pages/patient/FollowUpsPage').then((module) => ({ default: module.FollowUpsPage })));
const PatientProfilePage = lazy(() => import('./pages/patient/PatientProfilePage').then((module) => ({ default: module.PatientProfilePage })));
const DoctorDashboard = lazy(() => import('./pages/doctor/DoctorDashboard').then((module) => ({ default: module.DoctorDashboard })));
const AppointmentCalendarPage = lazy(() => import('./pages/doctor/AppointmentCalendarPage').then((module) => ({ default: module.AppointmentCalendarPage })));
const PatientListPage = lazy(() => import('./pages/doctor/PatientListPage').then((module) => ({ default: module.PatientListPage })));
const PatientDetailsPage = lazy(() => import('./pages/doctor/PatientDetailsPage').then((module) => ({ default: module.PatientDetailsPage })));
const DoctorPrescriptionsPage = lazy(() => import('./pages/doctor/DoctorPrescriptionsPage').then((module) => ({ default: module.DoctorPrescriptionsPage })));
const AvailabilitySettingsPage = lazy(() => import('./pages/doctor/AvailabilitySettingsPage').then((module) => ({ default: module.AvailabilitySettingsPage })));
const DoctorProfileSettingsPage = lazy(() => import('./pages/doctor/DoctorProfilePage').then((module) => ({ default: module.DoctorProfilePage })));
const ConsultationRoomPage = lazy(() => import('./pages/consultation/ConsultationRoomPage').then((module) => ({ default: module.ConsultationRoomPage })));
const AdminOverviewPage = lazy(() => import('./pages/admin/AdminOverviewPage').then((module) => ({ default: module.AdminOverviewPage })));
const DoctorVerificationPage = lazy(() => import('./pages/admin/DoctorVerificationPage').then((module) => ({ default: module.DoctorVerificationPage })));
const UserManagementPage = lazy(() => import('./pages/admin/UserManagementPage').then((module) => ({ default: module.UserManagementPage })));
const AppointmentManagementPage = lazy(() => import('./pages/admin/AppointmentManagementPage').then((module) => ({ default: module.AppointmentManagementPage })));
const PlatformAnalyticsPage = lazy(() => import('./pages/admin/PlatformAnalyticsPage').then((module) => ({ default: module.PlatformAnalyticsPage })));
const AuditLogsPage = lazy(() => import('./pages/admin/AuditLogsPage').then((module) => ({ default: module.AuditLogsPage })));

function PageLoading() {
  return <div role="status" className="page-loading"><span className="skeleton" aria-hidden />Loading page…</div>;
}

// Role Guard Component
const ProtectedRoute: React.FC<{ children: React.ReactNode; allowedRoles?: UserRole[] }> = ({
  children,
  allowedRoles,
}) => {
  const { user, isLoading } = useAuth();

  if (isLoading) return <PageLoading />;

  if (!user) {
    return <Navigate to="/auth?mode=login" replace />;
  }

  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
};

function SiteLayout({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const workspace = /^\/(patient|doctor|admin)\//.test(pathname);
  const consultation = pathname.startsWith('/consultation/');
  return (
    <div className="site-frame">
      <a href="#main-content" className="skip-link">Skip to content</a>
      <Navbar workspace={workspace || consultation} />
      <div className={workspace && user ? 'workspace-shell' : 'site-body'}>
        {workspace && user && <WorkspaceSidebar role={user.role} />}
        <main className={workspace ? 'workspace-main' : 'site-main'} id="main-content" tabIndex={-1}>{children}</main>
      </div>
      {!workspace && !consultation && <Footer />}
    </div>
  );
}

export const App: React.FC = () => {
  return (
    <AuthProvider>
      <SocketProvider>
        <Router>
          <SiteLayout>
              <Suspense fallback={<PageLoading />}>
              <Routes>
                {/* Public */}
                <Route path="/" element={<LandingPage />} />
                <Route path="/doctors" element={<FindDoctorsPage />} />
                <Route path="/doctors/:id" element={<DoctorProfilePage />} />
                <Route path="/auth" element={<AuthPage />} />
                <Route path="/how-it-works" element={<HowItWorksPage />} />
                <Route path="/about" element={<AboutPage />} />

                {/* Patient Routes */}
                <Route
                  path="/patient/dashboard"
                  element={
                    <ProtectedRoute allowedRoles={['PATIENT', 'ADMIN']}>
                      <PatientDashboard />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/patient/appointments"
                  element={
                    <ProtectedRoute allowedRoles={['PATIENT', 'ADMIN']}>
                      <MyAppointmentsPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/patient/records"
                  element={
                    <ProtectedRoute allowedRoles={['PATIENT', 'ADMIN']}>
                      <MedicalRecordsPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/patient/prescriptions"
                  element={
                    <ProtectedRoute allowedRoles={['PATIENT', 'ADMIN']}>
                      <PrescriptionsPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/patient/follow-ups"
                  element={
                    <ProtectedRoute allowedRoles={['PATIENT', 'ADMIN']}>
                      <FollowUpsPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/patient/profile"
                  element={
                    <ProtectedRoute allowedRoles={['PATIENT', 'ADMIN']}>
                      <PatientProfilePage />
                    </ProtectedRoute>
                  }
                />

                {/* Doctor Routes */}
                <Route
                  path="/doctor/dashboard"
                  element={
                    <ProtectedRoute allowedRoles={['DOCTOR', 'ADMIN']}>
                      <DoctorDashboard />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/doctor/calendar"
                  element={
                    <ProtectedRoute allowedRoles={['DOCTOR', 'ADMIN']}>
                      <AppointmentCalendarPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/doctor/patients"
                  element={
                    <ProtectedRoute allowedRoles={['DOCTOR', 'ADMIN']}>
                      <PatientListPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/doctor/patients/:id"
                  element={
                    <ProtectedRoute allowedRoles={['DOCTOR', 'ADMIN']}>
                      <PatientDetailsPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/doctor/prescriptions"
                  element={
                    <ProtectedRoute allowedRoles={['DOCTOR', 'ADMIN']}>
                      <DoctorPrescriptionsPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/doctor/availability"
                  element={
                    <ProtectedRoute allowedRoles={['DOCTOR', 'ADMIN']}>
                      <AvailabilitySettingsPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/doctor/profile"
                  element={
                    <ProtectedRoute allowedRoles={['DOCTOR', 'ADMIN']}>
                      <DoctorProfileSettingsPage />
                    </ProtectedRoute>
                  }
                />

                {/* Shared Telemedicine Consultation Room */}
                <Route
                  path="/consultation/:appointmentId"
                  element={
                    <ProtectedRoute allowedRoles={['PATIENT', 'DOCTOR', 'ADMIN']}>
                      <ConsultationRoomPage />
                    </ProtectedRoute>
                  }
                />

                {/* Admin Routes */}
                <Route
                  path="/admin/overview"
                  element={
                    <ProtectedRoute allowedRoles={['ADMIN']}>
                      <AdminOverviewPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/admin/verification"
                  element={
                    <ProtectedRoute allowedRoles={['ADMIN']}>
                      <DoctorVerificationPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/admin/users"
                  element={
                    <ProtectedRoute allowedRoles={['ADMIN']}>
                      <UserManagementPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/admin/appointments"
                  element={
                    <ProtectedRoute allowedRoles={['ADMIN']}>
                      <AppointmentManagementPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/admin/analytics"
                  element={
                    <ProtectedRoute allowedRoles={['ADMIN']}>
                      <PlatformAnalyticsPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/admin/audit-logs"
                  element={
                    <ProtectedRoute allowedRoles={['ADMIN']}>
                      <AuditLogsPage />
                    </ProtectedRoute>
                  }
                />

                {/* Fallback */}
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </SiteLayout>
        </Router>
      </SocketProvider>
    </AuthProvider>
  );
};

export default App;
