import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router';
import { AuthProvider, RequireAuth } from './auth';
import { Layout } from './components/Layout';
import { AuthPage } from './pages/AuthPage';
import { DomainsPage } from './pages/DomainsPage';
import { EmbedPreviewPage } from './pages/EmbedPreviewPage';
import { FormEditorPage } from './pages/FormEditorPage';
import { FormsPage } from './pages/FormsPage';
import { ResponsesPage } from './pages/ResponsesPage';
import { WebhooksPage } from './pages/WebhooksPage';

/** Old per-form responses URL → the Responses page filtered to that form. */
function LegacySubmissionsRedirect() {
  const { id = '' } = useParams();
  return <Navigate to={`/responses?form=${encodeURIComponent(id)}`} replace />;
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<AuthPage mode="login" />} />
          <Route path="/register" element={<AuthPage mode="register" />} />
          <Route path="/preview/:key" element={<EmbedPreviewPage />} />
          <Route
            element={
              <RequireAuth>
                <Layout />
              </RequireAuth>
            }
          >
            <Route path="/forms" element={<FormsPage />} />
            <Route path="/forms/:id" element={<FormEditorPage />} />
            <Route path="/forms/:id/submissions" element={<LegacySubmissionsRedirect />} />
            <Route path="/responses" element={<ResponsesPage />} />
            <Route path="/webhooks" element={<WebhooksPage />} />
            <Route path="/domains" element={<DomainsPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/forms" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
