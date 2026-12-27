// API client for auth service
import type { ApiToken, NewApiToken } from './api-tokens';
import type { Tenant } from './ui-logic';

const API_BASE = '/api';

interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
  /** How many there are in all, where the answer is one page of a list. */
  total?: number;
}

class ApiClient {
  private onSessionExpired?: () => void;

  // Admin identity metadata is not bearer material; the HttpOnly session
  // cookie is the only credential.
  getSessionToken(): string | null {
    return localStorage.getItem('admin_user');
  }

  setSessionExpiredHandler(handler: () => void) {
    this.onSessionExpired = handler;
  }

  private handleAuthError() {
    if (this.onSessionExpired) {
      this.onSessionExpired();
    }
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<ApiResponse<T>> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    };

    const csrfToken = document.cookie.match(/(?:^|;\s*)admin_csrf=([^;]+)/)?.[1];
    if (csrfToken && !['GET', 'HEAD'].includes((options.method || 'GET').toUpperCase())) {
      headers['X-CSRF-Token'] = decodeURIComponent(csrfToken);
    }

    const response = await fetch(`${API_BASE}${endpoint}`, {
      ...options,
      headers,
      credentials: 'same-origin',
    });

    const data = await response.json();

    if (!response.ok) {
      // Sign out when the session is gone. A 403 for a missing role keeps the session: the admin is
      // signed in and may do other things.
      if (response.status === 401 || data.error === 'Invalid CSRF token') {
        this.handleAuthError();
      }
      throw new Error(data.error || 'Request failed');
    }

    return data;
  }

  // Admin Auth
  async getLoginOptions() {
    return this.request<{ google: boolean; password: boolean }>('/admin/login-options');
  }

  async whoami() {
    return this.request<{ admin: any }>('/admin/whoami');
  }

  /** Let the CLI in. The answer is a one-time code that the CLI trades for its token. */
  async approveCli(request: { name: string; scope: 'read' | 'write'; projectId?: string; expiresInDays: number; challenge: string }) {
    return this.request<{ code: string }>('/admin/cli/approve', { method: 'POST', body: JSON.stringify(request) });
  }

  async login(email: string, password: string) {
    return this.request<{ admin: any; csrfToken?: string }>(
      '/admin/login',
      {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      }
    );
  }

  async logout() {
    try {
      await this.request('/admin/logout', { method: 'POST' });
    } catch (error) {
      // Ignore errors during logout (session may already be invalid)
      console.log('Logout request failed, clearing session anyway');
    }
  }

  // API tokens
  async getApiTokens() {
    return this.request<ApiToken[]>('/admin/tokens');
  }

  async createApiToken(data: NewApiToken) {
    return this.request<ApiToken & { token: string }>('/admin/tokens', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async revokeApiToken(id: string) {
    return this.request<void>(`/admin/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  // Projects
  async getProjects(filters?: { environment?: string; enabled?: boolean }) {
    const params = new URLSearchParams();
    if (filters?.environment) params.append('environment', filters.environment);
    if (filters?.enabled !== undefined) params.append('enabled', String(filters.enabled));

    const query = params.toString();
    return this.request<any[]>(`/admin/projects${query ? `?${query}` : ''}`);
  }

  async getProject(id: string) {
    return this.request<any>(`/admin/projects/${id}`);
  }

  async createProject(data: {
    name: string;
    description?: string;
    environment?: string;
    environments?: string[];
    siteUrl?: string;
    redirectUrls?: string[];
    tenantId?: string;
  }) {
    return this.request<any>('/admin/projects', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateProject(id: string, data: Partial<{
    name: string;
    description: string;
    jwtExpirySeconds: number;
    enabled: boolean;
    siteUrl: string | null;
    redirectUrls: string[] | null;
    webOrigins: string[] | null;
  }>) {
    return this.request<any>(`/admin/projects/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async revealJwtSecret(id: string) {
    return this.request<{ jwtSecret: string }>(`/admin/projects/${id}/jwt-secret/reveal`, {
      method: 'POST',
    });
  }

  async deleteProject(id: string) {
    return this.request<void>(`/admin/projects/${id}`, {
      method: 'DELETE',
    });
  }

  // Users
  async getProjectUsers(projectId: string, filters?: {
    limit?: number;
    offset?: number;
    search?: string;
  }) {
    const params = new URLSearchParams();
    if (filters?.limit) params.append('limit', String(filters.limit));
    if (filters?.offset) params.append('offset', String(filters.offset));
    if (filters?.search) params.append('search', filters.search);

    const query = params.toString();
    return this.request<any[]>(`/admin/projects/${projectId}/users${query ? `?${query}` : ''}`);
  }

  async getProjectUser(projectId: string, userId: string) {
    return this.request<any>(`/admin/projects/${projectId}/users/${userId}`);
  }

  async createProjectUser(projectId: string, data: {
    email: string;
    password: string;
    firstName?: string;
    lastName?: string;
  }) {
    return this.request<any>(`/admin/projects/${projectId}/users`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async deleteProjectUser(projectId: string, userId: string) {
    return this.request<void>(`/admin/projects/${projectId}/users/${userId}`, {
      method: 'DELETE',
    });
  }

  async updateProjectUser(projectId: string, userId: string, data: {
    email?: string;
    displayName?: string;
    status?: string;
    emailVerified?: boolean;
    password?: string;
  }) {
    return this.request<any>(`/admin/projects/${projectId}/users/${userId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async resendVerificationEmail(projectId: string, userId: string) {
    return this.request<{ message: string }>(`/admin/projects/${projectId}/users/${userId}/resend-verification`, {
      method: 'POST',
    });
  }

  // OAuth
  async getOAuthProviders(projectId: string) {
    return this.request<any[]>(`/admin/projects/${projectId}/oauth`);
  }

  async configureOAuth(projectId: string, data: {
    providerName: string;
    clientId: string;
    clientSecret: string;
    enabled: boolean;
  }) {
    return this.request<any>(`/admin/projects/${projectId}/oauth`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateOAuthProvider(projectId: string, providerId: string, data: Partial<any>) {
    return this.request<any>(`/admin/projects/${projectId}/oauth/${providerId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteOAuthProvider(projectId: string, providerId: string) {
    return this.request<void>(`/admin/projects/${projectId}/oauth/${providerId}`, {
      method: 'DELETE',
    });
  }

  // Admin Users
  async getAdminUsers() {
    return this.request<any[]>('/admin/users');
  }

  async createAdminUser(data: {
    email: string;
    password?: string;
    displayName: string;
    role: string;
    tenantId?: string;
  }) {
    return this.request<any>('/admin/users', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async getTenants() {
    return this.request<Tenant[]>('/admin/tenants');
  }

  async createTenant(data: { name: string; maxProjects: number }) {
    return this.request<Tenant>('/admin/tenants', { method: 'POST', body: JSON.stringify(data) });
  }

  async updateTenant(id: string, data: Partial<Pick<Tenant, 'name' | 'enabled' | 'maxProjects'>>) {
    return this.request<Tenant>(`/admin/tenants/${id}`, { method: 'PUT', body: JSON.stringify(data) });
  }

  async updateAdminUser(id: string, data: Partial<any>) {
    return this.request<any>(`/admin/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async changeAdminPassword(id: string, data: any) {
    return this.request<any>(`/admin/users/${id}/change-password`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async deleteAdminUser(id: string) {
    return this.request<void>(`/admin/users/${id}`, {
      method: 'DELETE',
    });
  }

  // Audit Logs
  async getAuditLogs(filters?: {
    projectId?: string;
    eventType?: string;
    limit?: number;
    offset?: number;
  }) {
    const params = new URLSearchParams();
    if (filters?.projectId) params.append('projectId', filters.projectId);
    if (filters?.eventType) params.append('eventType', filters.eventType);
    if (filters?.limit) params.append('limit', String(filters.limit));
    if (filters?.offset) params.append('offset', String(filters.offset));

    const query = params.toString();
    return this.request<any[]>(`/admin/audit-logs${query ? `?${query}` : ''}`);
  }

  // Supabase Import
  async validateSupabaseConnection(projectId: string, supabaseUrl: string, supabaseServiceKey: string) {
    return this.request<{ userCount?: number }>(`/admin/projects/${projectId}/import-supabase/validate`, {
      method: 'POST',
      body: JSON.stringify({ supabaseUrl, supabaseServiceKey }),
    });
  }

  async getSupabaseImportPreview(projectId: string, supabaseUrl: string, supabaseServiceKey: string, limit?: number) {
    return this.request<{
      totalCount: number;
      sampleUsers: Array<{
        email: string;
        displayName: string | null;
        hasPassword: boolean;
        hasOAuth: boolean;
        createdAt: string;
      }>;
    }>(`/admin/projects/${projectId}/import-supabase/preview`, {
      method: 'POST',
      body: JSON.stringify({ supabaseUrl, supabaseServiceKey, limit }),
    });
  }

  async importFromSupabase(projectId: string, data: {
    supabaseUrl: string;
    supabaseServiceKey: string;
    options?: {
      batchSize?: number;
      skipExisting?: boolean;
      preserveIds?: boolean;
      importMetadata?: boolean;
      preserveOAuth?: boolean;
    };
  }) {
    return this.request<{
      totalUsers: number;
      imported: number;
      failed: number;
      skipped: number;
      errors: Array<{
        email: string;
        reason: string;
      }>;
    }>(`/admin/projects/${projectId}/import-supabase`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // Settings
  async getSettings() {
    return this.request('/admin/settings');
  }

  async updateSettings(data: any) {
    return this.request('/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  // Email Providers
  async getEmailProviders() {
    return this.request('/admin/email-providers');
  }

  async createEmailProvider(data: any) {
    return this.request('/admin/email-providers', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateEmailProvider(id: string, data: any) {
    return this.request(`/admin/email-providers/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteEmailProvider(id: string) {
    return this.request(`/admin/email-providers/${id}`, {
      method: 'DELETE',
    });
  }

  // Email Templates
  async getEmailTemplates() {
    return this.request('/admin/email-templates');
  }

  async getProjectEmailTemplates(projectId: string) {
    return this.request(`/admin/projects/${projectId}/email-templates`);
  }

  async updateEmailTemplate(type: string, data: any) {
    return this.request(`/admin/email-templates/${type}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async updateProjectEmailTemplate(projectId: string, type: string, data: any) {
    return this.request(`/admin/projects/${projectId}/email-templates/${type}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteProjectEmailTemplate(projectId: string, id: string) {
    return this.request(`/admin/projects/${projectId}/email-templates/${id}`, {
      method: 'DELETE',
    });
  }
}

export const api = new ApiClient();