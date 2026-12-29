import { useEffect } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from '@/components/ProtectedRoute';
import { useAuthStore } from '@/contexts/authStore';
import { DashboardLayout } from '@/layouts/DashboardLayout';
import { AgentsPage } from '@/pages/AgentsPage';
import { ChatRagPage } from '@/pages/ChatRagPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { DiagramsPage } from '@/pages/DiagramsPage';
import { DocumentsPage } from '@/pages/DocumentsPage';
import { ForgotPasswordPage } from '@/pages/ForgotPasswordPage';
import { GalleryPage } from '@/pages/GalleryPage';
import { LoginPage } from '@/pages/LoginPage';
import { PdfStudioPage } from '@/pages/PdfStudioPage';
import { PluginsPage } from '@/pages/PluginsPage';
import { RegisterPage } from '@/pages/RegisterPage';
import { ResetPasswordPage } from '@/pages/ResetPasswordPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { UnauthorizedPage } from '@/pages/UnauthorizedPage';
import { VerifyEmailPage } from '@/pages/VerifyEmailPage';
import { VoiceAssistantPage } from '@/pages/VoiceAssistantPage';
import { WorkflowsPage } from '@/pages/WorkflowsPage';
import { isAccessTokenExpiringSoon, refreshAccessTokenSingleFlight } from '@/services/apiClient';
import { refreshSession } from '@/services/authService';

export function App() {
  const { setSession, clearSession } = useAuthStore();

  useEffect(() => {
    refreshSession()
      .then((data) => setSession(data))
      .catch(() => clearSession());
  }, [setSession, clearSession]);

  // Proactively keep the short-lived in-memory access token fresh while tab is open
  // or immediately when returning from sleep/background so chat streams never hit 401.
  useEffect(() => {
    const checkAndRefresh = () => {
      const token = useAuthStore.getState().accessToken;
      if (token && isAccessTokenExpiringSoon(token, 120)) {
        void refreshAccessTokenSingleFlight();
      }
    };
    const timer = window.setInterval(checkAndRefresh, 60_000);
    document.addEventListener('visibilitychange', checkAndRefresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', checkAndRefresh);
    };
  }, []);

  return (
    <BrowserRouter>
      <Routes>
        {/* Public Auth Routes */}
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route path="/unauthorized" element={<UnauthorizedPage />} />

        {/* Protected Routes */}
        <Route element={<ProtectedRoute />}>
          <Route element={<DashboardLayout />}>
            <Route path="/" element={<DashboardPage />} />
            <Route element={<ProtectedRoute requiredPermission="document:read" />}>
              <Route path="/knowledge" element={<DocumentsPage />} />
            </Route>
            <Route path="/chat" element={<ChatRagPage />} />
            <Route path="/gallery" element={<GalleryPage />} />
            <Route path="/diagrams" element={<DiagramsPage />} />
            <Route path="/pdf" element={<PdfStudioPage />} />
            <Route path="/voice" element={<VoiceAssistantPage />} />
            <Route element={<ProtectedRoute requiredPermission="agent:execute" />}>
              <Route path="/agents" element={<AgentsPage />} />
            </Route>
            <Route element={<ProtectedRoute requiredPermission="workflow:execute" />}>
              <Route path="/workflows" element={<WorkflowsPage />} />
            </Route>
            <Route element={<ProtectedRoute requiredPermission="agent:execute" />}>
              <Route path="/plugins" element={<PluginsPage />} />
            </Route>
            <Route path="/settings" element={<SettingsPage />} />
          </Route>
        </Route>
      </Routes>
    </BrowserRouter>
  );
}

export default App;
