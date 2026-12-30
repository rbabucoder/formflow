import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router';
import { AuthProvider, homePath, RequireAuth, RequirePermission, RequirePlatformAdmin, useAuth } from './auth';
import { Layout } from './components/Layout';
import { AccountPage } from './pages/AccountPage';
import { AdminPage } from './pages/AdminPage';
import { ForgotPasswordPage, InvitePage, LoginPage, NoCompanyPage, RegisterPage, ResetPasswordPage, VerifyEmailPage } from './pages/AuthPage';
import { CompanyPage } from './pages/CompanyPage';
import { EmbedPreviewPage } from './pages/EmbedPreviewPage';
import { LogsPage } from './pages/LogsPage';
import { FormEditorPage } from './pages/FormEditorPage';
import { FormsPage } from './pages/FormsPage';
import { ResponsesPage } from './pages/ResponsesPage';
import { RolesPage } from './pages/RolesPage';
import { TeamPage } from './pages/TeamPage';
import { WebhooksPage } from './pages/WebhooksPage';
import { DashboardPage } from './pages/DashboardPage';
import { LeadsPage } from './pages/LeadsPage';
import { CustomersPage, FollowUpsPage, FormAnalyticsPage, ReportsPage } from './pages/CrmPages';

/** Old per-form responses URL → the Responses page filtered to that form. */
function LegacySubmissionsRedirect() {
  const { id = '' } = useParams();
  return <Navigate to={`/responses?form=${encodeURIComponent(id)}`} replace />;
}

function Home() {
  const { me, loading } = useAuth();
  if (loading) return <div className="page-center muted">Loading…</div>;
  return <Navigate to={homePath(me)} replace />;
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password/:token" element={<ResetPasswordPage />} />
          <Route path="/verify-email/:token" element={<VerifyEmailPage />} />
          <Route path="/invite/:token" element={<InvitePage />} />
          <Route path="/preview/:key" element={<EmbedPreviewPage />} />
          <Route
            path="/no-company"
            element={
              <RequireAuth>
                <NoCompanyPage />
              </RequireAuth>
            }
          />
          <Route
            element={
              <RequireAuth>
                <Layout />
              </RequireAuth>
            }
          >
            <Route path="/dashboard" element={<RequirePermission permission="analytics.view"><DashboardPage /></RequirePermission>} />
            <Route path="/leads" element={<RequirePermission permission="responses.view"><LeadsPage /></RequirePermission>} />
            <Route path="/follow-ups" element={<RequirePermission permission="responses.view"><FollowUpsPage /></RequirePermission>} />
            <Route path="/customers" element={<RequirePermission permission="responses.view"><CustomersPage /></RequirePermission>} />
            <Route path="/analytics/forms" element={<RequirePermission permission="analytics.view"><FormAnalyticsPage /></RequirePermission>} />
            <Route path="/reports" element={<RequirePermission permission="analytics.view"><ReportsPage /></RequirePermission>} />
            <Route path="/forms" element={<RequirePermission permission="forms.view"><FormsPage /></RequirePermission>} />
            <Route path="/forms/:id" element={<RequirePermission permission="forms.view"><FormEditorPage /></RequirePermission>} />
            <Route path="/forms/:id/submissions" element={<LegacySubmissionsRedirect />} />
            <Route path="/responses" element={<RequirePermission permission="responses.view"><ResponsesPage /></RequirePermission>} />
            <Route path="/webhooks" element={<RequirePermission permission="webhooks.view"><WebhooksPage /></RequirePermission>} />
            <Route path="/team" element={<RequirePermission permission="team.view"><TeamPage /></RequirePermission>} />
            <Route path="/roles" element={<RequirePermission permission="team.view"><RolesPage /></RequirePermission>} />
            <Route path="/company" element={<CompanyPage />} />
            <Route path="/account" element={<AccountPage />} />
            <Route path="/admin" element={<RequirePlatformAdmin><AdminPage /></RequirePlatformAdmin>} />
            <Route path="/admin/logs" element={<RequirePlatformAdmin><LogsPage /></RequirePlatformAdmin>} />
          </Route>
          <Route path="*" element={<Home />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
