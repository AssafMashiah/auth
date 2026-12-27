import { z } from 'zod';
import { ValidationError } from './errors';

// ============================================================
// PROJECT VALIDATION
// ============================================================

/** The address of a web app as a browser sends it: scheme, host and port. Plain http only on this computer. */
const webOrigin = z.string().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return url.origin === value && !value.includes('*') && (url.protocol === 'https:' || (url.protocol === 'http:' && local));
}, 'Each web origin is a full address without a path, such as https://app.example.com');

const webOrigins = z.array(webOrigin).max(50).describe('Web addresses whose pages may call the sign-in routes of the project');

export const createProjectSchema = z.object({
  name: z.string()
    .min(3, 'Name must be at least 3 characters')
    .max(50, 'Name must be at most 50 characters')
    .regex(/^[a-zA-Z0-9_ -]+$/, 'Name can only contain alphanumeric characters, hyphens, underscores, and spaces'),
  description: z.string().optional(),
  environment: z.enum(['development', 'staging', 'production']).default('production'),
  jwtExpirySeconds: z.number().int().min(60).max(86400).default(3600),
  refreshTokenExpirySeconds: z.number().int().min(3600).max(2592000).default(604800),
  // Site URL for generating email callback links (email confirmation, password reset, etc.)
  // Should include protocol (e.g., 'https://example.com')
  siteUrl: z.string()
    .url('Site URL must be a valid URL with protocol (e.g., https://example.com)')
    .optional(),
  // Allowed redirect URLs for additional security (similar to Supabase's allowlist)
  redirectUrls: z.array(
    z.string().url('Each redirect URL must be a valid URL')
  ).optional(),
  webOrigins: webOrigins.optional(),
  tenantId: z.string().min(1).optional().describe('The customer to make it for. Only an admin of the service may say'),
});

// ============================================================
// TENANT VALIDATION
// ============================================================

const tenantName = z.string().trim().min(2).max(50)
  .regex(/^[a-zA-Z0-9_ -]*[a-zA-Z0-9][a-zA-Z0-9_ -]*$/, 'Name can only contain alphanumeric characters, hyphens, underscores, and spaces');
const maxProjects = z.number().int().min(0).max(1000);

export const createTenantSchema = z.object({ name: tenantName, maxProjects: maxProjects.optional() });

export const updateTenantSchema = z.object({
  name: tenantName.optional(),
  enabled: z.boolean().optional(),
  maxProjects: maxProjects.optional(),
});

export const updateProjectSchema = z.object({
  name: z.string()
    .min(3)
    .max(50)
    .regex(/^[a-zA-Z0-9_ -]+$/, 'Name can only contain alphanumeric characters, hyphens, underscores, and spaces')
    .optional(),
  description: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
  jwtExpirySeconds: z.number().int().min(60).max(86400).optional(),
  refreshTokenExpirySeconds: z.number().int().min(3600).max(2592000).optional(),
  // Site URL for generating email callback links
  siteUrl: z.string()
    .url('Site URL must be a valid URL with protocol')
    .nullable()
    .optional(),
  // Allowed redirect URLs
  redirectUrls: z.array(
    z.string().url('Each redirect URL must be a valid URL')
  ).nullable().optional(),
  webOrigins: webOrigins.nullable().optional(),
});

// ============================================================
// OAUTH PROVIDER VALIDATION
// ============================================================

export const createOAuthProviderSchema = z.object({
  providerName: z.enum(["google", "github", "microsoft", "apple", "custom"]),
  // This schema is also used for configure/upsert: default only on INSERT.
  enabled: z.boolean().optional(),
  clientId: z.string().min(1, "Client ID is required"),
  clientSecret: z.string().min(1, "Client Secret is required"),
  authorizationUrl: z.string().url().optional(),
  tokenUrl: z.string().url().optional(),
  userInfoUrl: z.string().url().optional(),
  scopes: z.array(z.string()).optional(),
  additionalConfig: z.record(z.string(), z.any()).optional(),
});

export const updateOAuthProviderSchema = z.object({
  enabled: z.boolean().optional(),
  clientId: z.string().min(1).optional(),
  clientSecret: z.string().min(1).optional(),
  authorizationUrl: z.string().url().optional(),
  tokenUrl: z.string().url().optional(),
  userInfoUrl: z.string().url().optional(),
  scopes: z.array(z.string()).optional(),
  additionalConfig: z.record(z.string(), z.any()).optional(),
});

// ============================================================
// AUTH VALIDATION
// ============================================================

export const registerSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z.string()
    .min(8, 'Password must be at least 8 characters')
    .max(72, 'Password must be at most 72 characters')
    .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number'),
  displayName: z.string().min(1).max(100).optional(),
  deviceName: z.string().min(1).max(120).optional(),
  firstName: z.string().trim().max(100).optional(),
  lastName: z.string().trim().max(100).optional(),
}).transform(({ firstName, lastName, ...data }) => {
  const name = [firstName, lastName].filter(Boolean).join(' ');
  if (!data.displayName && name) data.displayName = Array.from(name).slice(0, 100).join('').trimEnd();
  return data;
});

export const loginSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z.string().min(1, 'Password is required'),
  deviceName: z.string().min(1).max(120).optional(),
});

export const refreshTokenSchema = z.object({
  refreshToken: z.string().min(1, 'Refresh token is required'),
});

export const forgotPasswordSchema = z.object({
  email: z.string().email('Invalid email address'),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(1, 'Reset token is required'),
  newPassword: z.string()
    .min(8, 'Password must be at least 8 characters')
    .max(72, 'Password must be at most 72 characters')
    .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number'),
});

// ============================================================
// ADMIN VALIDATION
// ============================================================

export const adminLoginSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z.string().min(1, 'Password is required'),
});

export const createAdminUserSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z.string()
    .min(12, 'Admin password must be at least 12 characters')
    .max(72, 'Password must be at most 72 characters'),
  displayName: z.string().min(1, 'Display name is required'),
  role: z.enum(['super_admin', 'admin', 'viewer']).default('admin'),
});

export const completeAdminBootstrapSchema = z.object({
  token: z.string().min(1, 'Bootstrap token is required'),
  email: z.string().email('Invalid email address'),
  password: z.string()
    .min(12, 'Admin password must be at least 12 characters')
    .max(72, 'Password must be at most 72 characters'),
  displayName: z.string().min(1, 'Display name is required'),
});

export const updateAdminUserSchema = z.object({
  email: z.string().email('Invalid email address').optional(),
  displayName: z.string().min(1).optional(),
  role: z.enum(['super_admin', 'admin', 'viewer']).optional(),
  enabled: z.boolean().optional(),
});

export const createApiTokenSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  scope: z.enum(['read', 'write']),
  projectId: z.string().min(1).optional(),
  expiresInDays: z.number().int().min(1).max(365).default(90),
});

/** Both are 32 random or hashed bytes as base64url, which is 43 characters. */
const base64url32 = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Not a valid value');

export const approveCliSchema = createApiTokenSchema.extend({ challenge: base64url32 });

export const redeemCliCodeSchema = z.object({ code: base64url32, verifier: base64url32 });

// ============================================================
// RATE LIMIT VALIDATION
// ============================================================

export const createRateLimitRuleSchema = z.object({
  ruleType: z.enum(['per_ip', 'per_email', 'per_project']),
  windowSeconds: z.number().int().min(1).max(3600),
  maxAttempts: z.number().int().min(1).max(1000),
  action: z.enum(['block', 'delay', 'captcha']).default('block'),
  blockDurationSeconds: z.number().int().min(60).max(86400).default(300),
  enabled: z.boolean().default(true),
});

// ============================================================
// SUPABASE IMPORT VALIDATION
// ============================================================

export const validateSupabaseCredentialsSchema = z.object({
  supabaseUrl: z.string().url('Invalid Supabase URL'),
  supabaseServiceKey: z.string().min(1, 'Service key is required'),
});

export const importFromSupabaseSchema = z.object({
  supabaseUrl: z.string().url('Invalid Supabase URL'),
  supabaseServiceKey: z.string().min(1, 'Service key is required'),
  options: z.object({
    batchSize: z.number().int().min(1).max(1000).default(100).optional(),
    skipExisting: z.boolean().default(true).optional(),
    preserveIds: z.boolean().default(false).optional(),
    importMetadata: z.boolean().default(true).optional(),
    preserveOAuth: z.boolean().default(true).optional(),
  }).optional(),
});

export const getImportPreviewSchema = z.object({
  supabaseUrl: z.string().url('Invalid Supabase URL'),
  supabaseServiceKey: z.string().min(1, 'Service key is required'),
  limit: z.number().int().min(1).max(20).default(5).optional(),
});

// ============================================================
// HELPER FUNCTIONS
// ============================================================

/**
 * Validate data against a schema
 * @param schema - Zod schema
 * @param data - Data to validate
 * @returns Validated data
 * @throws ValidationError if validation fails
 */
export function validate<T>(schema: z.ZodSchema<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const errors = result.error.issues.map(
      (e) => `${e.path.join(".")}: ${e.message}`,
    );
    throw new ValidationError(`Validation failed: ${errors.join(', ')}`);
  }
  return result.data;
}

/**
 * Validate email format
 * @param email - Email to validate
 * @returns True if valid
 */
export function isValidEmail(email: string): boolean {
  return z.string().email().safeParse(email).success;
}

/**
 * Sanitize project name for table creation
 * @param name - Project name
 * @returns Sanitized name safe for SQL identifiers
 */
export function sanitizeProjectName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
}
export const googleSignInSchema = z.object({
  idToken: z.string().min(20).max(10000),
  deviceName: z.string().min(1).max(120).optional(),
});

export const appleSignInSchema = z.object({
  identityToken: z.string().min(20).max(10000),
  /**
   * The raw nonce the client made for this attempt. The token carries its SHA-256 hash;
   * the service hashes this value the same way and compares them.
   */
  nonce: z.string().min(16).max(200),
  authorizationCode: z.string().max(2000).optional(),
  deviceName: z.string().min(1).max(120).optional(),
  fullName: z
    .object({ givenName: z.string().max(200).optional().nullable(), familyName: z.string().max(200).optional().nullable() })
    .optional()
    .nullable(),
});

// ============================================================
// ACCOUNT VALIDATION
// ============================================================

const accountPassword = z.string()
  .min(8, 'Password must be at least 8 characters')
  .max(72, 'Password must be at most 72 characters')
  .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
  .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
  .regex(/[0-9]/, 'Password must contain at least one number');

/** Set a first password, or change the one there is. */
export const setPasswordSchema = z.object({
  newPassword: accountPassword,
  /** Required when the account already has a password. */
  currentPassword: z.string().min(1).max(200).optional(),
  /** The session that stays signed in; every other session ends. */
  keepSessionToken: z.string().min(1).max(500).optional(),
});

/** Ask for a new sign-in address. */
export const changeEmailSchema = z.object({
  newEmail: z.string().email('Invalid email address'),
});

/** Remove a way in from the account. */
/** Connect Google to the signed-in account: the code and the link state of the authorization. */
export const linkGoogleSchema = z.object({
  code: z.string().min(1).max(2000),
  state: z.string().min(1).max(200),
  redirect_uri: z.string().min(1).max(2000),
});

export const disconnectProviderSchema = z.object({
  provider: z.enum(['google', 'apple']),
});

/** Delete the account. */
export const deleteAccountSchema = z.object({
  /** The password, when the account has one. */
  password: z.string().min(1).max(200).optional(),
});

/**
 * The status of an account, as the console asks for it.
 *
 * The reason is the words of the owner. An empty reason is a reason: the console sends one when the
 * box is left blank, and it is recorded as it is and never refused.
 */
export const serviceUserStatusSchema = z.object({
  status: z.enum(['active', 'suspended']),
  reason: z.string(),
});
