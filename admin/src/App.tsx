import { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { api } from './lib/api';
import { mayOnService } from "./lib/session";
import type { Theme } from './lib/shell';
import { pendingCliLogin } from './lib/cli-login';

import { FeedbackProvider } from './components/feedback';
import Shell from './components/Shell';

// Pages
import Login from './pages/Login';
import BootstrapSetup from './pages/BootstrapSetup';
import CliLogin from './pages/CliLogin';
import Projects from './pages/Projects';
import ProjectDetail from './pages/ProjectDetail';
import AdminUsers from './pages/AdminUsers';
import AuditLogs from './pages/AuditLogs';
import ApiDocs from './pages/ApiDocs';
import ApiTokens from './pages/ApiTokens';
import Settings from './pages/Settings';
import Tenants from './pages/Tenants';

function AppRoutes() {
  const navigate = useNavigate();
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    // Back from Google: who was signed in before says nothing about now. The login page finds out.
    const params = new URLSearchParams(window.location.search);
    if (window.location.pathname === '/admin/login' && (params.has('signed_in') || params.has('error'))) {
      localStorage.removeItem('admin_user');
    }
    return !!api.getSessionToken();
  });
  const [theme, setTheme] = useState<Theme>("system");

  const applyTheme = (currentTheme: Theme) => {
    const prefersDark = window.matchMedia(
      "(prefers-color-scheme: dark)",
    ).matches;
    const useDark =
      currentTheme === "dark" || (currentTheme === "system" && prefersDark);
    document.documentElement.classList.toggle("dark", useDark);
  };

  // Initial theme load
  useEffect(() => {
    const loadTheme = async () => {
      // Signed out, or a role that the API does not show the settings to: like the device.
      if (!isAuthenticated || !mayOnService("admin")) {
        applyTheme("system");
        setTheme("system");
        return;
      }

      try {
        const res = await api.getSettings();
        if (res.success && res.data) {
          const settings = res.data as { theme: Theme };
          setTheme(settings.theme);
          applyTheme(settings.theme);
        } else {
          applyTheme("system");
        }
      } catch (err: any) {
        // Only log if not a session error (handled globally)
        if (err.message !== 'Session expired' && err.message !== 'Invalid session' && err.message !== 'No admin session') {
          console.error("Failed to load theme settings:", err);
        }
        applyTheme("system");
      }
    };

    loadTheme();
  }, [isAuthenticated]);

  // Listen for system theme changes when in system mode
  useEffect(() => {
    if (theme !== "system") return;

    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = () => applyTheme("system");

    if (media.addEventListener) {
      media.addEventListener("change", handler);
      return () => media.removeEventListener("change", handler);
    } else {
      // Fallback for older browsers
      media.addListener(handler);
      return () => media.removeListener(handler);
    }
  }, [theme]);

  // Register session expiration handler
  useEffect(() => {
    api.setSessionExpiredHandler(() => {
      localStorage.removeItem('admin_user');
      setIsAuthenticated(false);
      navigate('/login', { replace: true });
    });
  }, [navigate]);

  return (
    <Routes>
      <Route path="/setup" element={<BootstrapSetup />} />
      <Route path="/cli" element={<CliLogin />} />
      <Route
        path="/login"
        element={
          isAuthenticated ? (
            <Navigate to={pendingCliLogin() ?? '/dashboard'} replace />
          ) : (
            <Login onLogin={() => setIsAuthenticated(true)} />
          )
        }
      />
      <Route
        path="/dashboard"
        element={
          isAuthenticated ? (
            <Shell
              onLogout={() => setIsAuthenticated(false)}
              onThemeChange={(newTheme) => {
                setTheme(newTheme);
                applyTheme(newTheme);
              }}
            />
          ) : (
            <Navigate to="/login" replace />
          )
        }
      >
        <Route index element={<Navigate to="/dashboard/projects" replace />} />
        <Route path="projects" element={<Projects />} />
        <Route path="projects/:id/:tab?" element={<ProjectDetail />} />
        <Route path="tenants" element={<Tenants />} />
        <Route path="admin-users" element={<AdminUsers />} />
        <Route path="audit-logs" element={<AuditLogs />} />
        <Route path="api-tokens" element={<ApiTokens />} />
        <Route path="api-docs" element={<ApiDocs />} />
        <Route path="settings/:tab?" element={<Settings />} />
      </Route>
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  );
}

function App() {
  return (
    <BrowserRouter basename="/admin">
      <FeedbackProvider>
        <AppRoutes />
      </FeedbackProvider>
    </BrowserRouter>
  );
}

export default App;
