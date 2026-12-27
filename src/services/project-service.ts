import { drizzle } from 'drizzle-orm/d1';
import { and, eq, or } from 'drizzle-orm';
import { projects, rateLimitRules } from '../db/schema';
import type { Env, CreateProjectData, Project } from '../types';
import { generateJWTSecret } from '../utils/crypto';
import { generateProjectIdFromName, generateUserTableName, sanitizeTableName } from '../utils/helpers';
import { NotFoundError, ConflictError } from '../utils/errors';
import { auditService } from './audit-service';

/** The columns that hold a list, stored as a JSON array. */
const LISTS = ['redirectUrls', 'webOrigins'] as const;

/** A stored project with its lists as arrays. A list that cannot be read counts as empty. */
function withLists(row: object): Project {
  const project = { ...row } as any;
  for (const name of LISTS) {
    if (typeof project[name] !== 'string') continue;
    try {
      project[name] = project[name] ? JSON.parse(project[name]) : null;
    } catch {
      project[name] = null;
    }
  }
  return project as Project;
}

/**
 * Project Service - Manages projects and dynamic user tables
 */
export class ProjectService {
  /**
   * Create a new project with its own user table
   * @param env - Environment bindings
   * @param data - Project data
   * @param adminUserId - Admin user creating the project
   * @returns Created project
   */
  async createProject(
    env: Env,
    data: CreateProjectData,
    adminUserId?: string
  ): Promise<Project> {
    const db = drizzle(env.DB);

    // Generate project ID from project name
    // Converts "Test Project" → "test_project", "My-Cool App!" → "my_cool_app"
    const projectId = generateProjectIdFromName(data.name);

    // The name and the id are each unique in the whole service, whatever the environment
    const existing = await db
      .select()
      .from(projects)
      .where(or(eq(projects.name, data.name), eq(projects.id, projectId)))
      .get();

    if (existing) {
      throw new ConflictError('This project name is taken. Choose another one');
    }

    // Generate JWT secret
    const jwtSecret = generateJWTSecret();

    // Insert project (without user_table_name initially)
    // Note: Using explicit ID instead of SQL-based random generation
    const projectData = {
      id: projectId,
      name: data.name,
      description: data.description || null,
      environment: data.environment || 'production',
      jwtSecret,
      jwtAlgorithm: 'HS256',
      jwtExpirySeconds: data.jwtExpirySeconds || 3600,
      refreshTokenExpirySeconds: data.refreshTokenExpirySeconds || 604800,
      siteUrl: data.siteUrl || null,
      redirectUrls: data.redirectUrls?.length ? JSON.stringify(data.redirectUrls) : null,
      webOrigins: data.webOrigins?.length ? JSON.stringify(data.webOrigins) : null,
      enabled: true,
      userTableName: '', // Will update after creating table
      createdBy: adminUserId || null,
      tenantId: data.tenantId ?? null,
    };

    // Insert project (without user_table_name initially).
    // D1 does not reliably support Drizzle's .returning() clause, so we run
    // the INSERT and then SELECT the row back by id. The INSERT itself
    // commits; only the RETURNING projection is unsafe.
    await db.insert(projects).values(projectData);

    const result = await db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId))
      .get();

    if (!result) {
      throw new Error('Failed to create project');
    }

    const project = withLists(result);

    // Generate user table name
    const userTableName = generateUserTableName(project.id);

    try {
      // Create dedicated user table for this project
      await this.createProjectUserTable(env.DB, project.id, userTableName);

      // Update project with user table name.
      // D1 does not reliably support .returning(); we don't need the result
      // here, so the UPDATE runs without the projection.
      await db
        .update(projects)
        .set({ userTableName })
        .where(eq(projects.id, project.id));

      // Create default rate limit rules
      await this.createDefaultRateLimits(env, project.id);

      // Log audit event
      await auditService.logEvent(env, {
        projectId: project.id,
        eventType: 'project_created',
        eventStatus: 'success',
        adminUserId,
        eventData: { userTableName, name: project.name },
      });

      return (await this.getProject(env, project.id))!;
    } catch (error) {
      // Rollback: Delete project if user table creation failed
      await db.delete(projects).where(eq(projects.id, project.id));
      throw error;
    }
  }

  /**
   * Create user table for a project
   * @param db - D1 database
   * @param projectId - Project ID
   * @param tableName - Table name
   */
  async createProjectUserTable(
    db: D1Database,
    projectId: string,
    tableName: string
  ): Promise<void> {
    const safeName = sanitizeTableName(tableName);

    // Create the user table - single line to avoid parsing issues
    // The provider identity (oauth_provider, oauth_provider_user_id, oauth_raw_user_data) is no
    // longer here: it lives in the shared provider_identities table, so one account may hold
    // several ways in. The three columns stay in the DDL for now - dropping a column safely on
    // D1 is a separate, checked step. Nothing writes or reads them; the account deletion flow
    // empties them, and scripts/repairs/provider-identities-backfill.sql copies what is in them
    // into the new table.
    const createTableSQL = `CREATE TABLE IF NOT EXISTS ${safeName} (id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))), email TEXT UNIQUE NOT NULL, email_verified INTEGER DEFAULT 0, phone TEXT, phone_verified INTEGER DEFAULT 0, password_hash TEXT, oauth_provider TEXT, oauth_provider_user_id TEXT, oauth_raw_user_data TEXT, display_name TEXT, avatar_url TEXT, metadata TEXT, status TEXT DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleted')), created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, last_login_at TEXT, UNIQUE(oauth_provider, oauth_provider_user_id));`;

    await db.exec(createTableSQL);

    // Create partial unique index for phone (only when phone is not null)
    await db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_${safeName}_phone_unique ON ${safeName}(phone) WHERE phone IS NOT NULL;`);

    // Create regular indexes and trigger
    await db.exec(`CREATE INDEX IF NOT EXISTS idx_${safeName}_email ON ${safeName}(email);`);
    await db.exec(`CREATE INDEX IF NOT EXISTS idx_${safeName}_oauth ON ${safeName}(oauth_provider, oauth_provider_user_id) WHERE oauth_provider IS NOT NULL;`);
    await db.exec(`CREATE INDEX IF NOT EXISTS idx_${safeName}_status ON ${safeName}(status);`);
    await db.exec(`CREATE INDEX IF NOT EXISTS idx_${safeName}_created_at ON ${safeName}(created_at);`);

    // Create trigger for auto-updating timestamps
    const triggerSQL = `CREATE TRIGGER IF NOT EXISTS update_${safeName}_timestamp AFTER UPDATE ON ${safeName} FOR EACH ROW BEGIN UPDATE ${safeName} SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;`;
    await db.exec(triggerSQL);
  }

  /**
   * Create default rate limit rules for a project
   * @param env - Environment bindings
   * @param projectId - Project ID
   */
  async createDefaultRateLimits(env: Env, projectId: string): Promise<void> {
    const db = drizzle(env.DB);

    const defaultRules = [
      {
        projectId,
        ruleType: 'per_ip' as const,
        windowSeconds: 60,
        maxAttempts: 5,
        action: 'block' as const,
        blockDurationSeconds: 300,
        enabled: true,
      },
      {
        projectId,
        ruleType: 'per_email' as const,
        windowSeconds: 300,
        maxAttempts: 3,
        action: 'block' as const,
        blockDurationSeconds: 900,
        enabled: true,
      },
    ];

    for (const rule of defaultRules) {
      await db.insert(rateLimitRules).values(rule);
    }
  }

  /**
   * Get project by ID
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @returns Project or null
   */
  async getProject(env: Env, projectId: string): Promise<Project | null> {
    const db = drizzle(env.DB);

    const project = await db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId))
      .get();

    if (!project) return null;

    return withLists(project);
  }

  /**
   * Whether a web address may call the sign-in routes of this project. Asked on every browser request from
   * an address that the Worker does not know, so it reads one column of one row.
   */
  async allowsOrigin(env: Env, projectId: string, origin: string): Promise<boolean> {
    const row = await env.DB.prepare('SELECT web_origins FROM projects WHERE id = ?').bind(projectId).first<{ web_origins: string | null }>();
    return (withLists({ webOrigins: row?.web_origins ?? null }).webOrigins as unknown as string[] | null)?.includes(origin) ?? false;
  }

  /**
   * Get project by name and environment
   * @param env - Environment bindings
   * @param name - Project name
   * @param environment - Environment
   * @returns Project or null
   */
  async getProjectByName(
    env: Env,
    name: string,
    environment: string = 'production'
  ): Promise<Project | null> {
    const db = drizzle(env.DB);

    const project = await db
      .select()
      .from(projects)
      .where(
        and(
          eq(projects.name, name),
          eq(projects.environment, environment as any)
        )
      )
      .get();

    if (!project) return null;

    return withLists(project);
  }

  /**
   * List all projects
   * @param env - Environment bindings
   * @param filters - Optional filters
   * @returns List of projects
   */
  async listProjects(
    env: Env,
    filters?: {
      environment?: string;
      enabled?: boolean;
      search?: string;
      tenantId?: string;
    }
  ): Promise<Project[]> {
    const db = drizzle(env.DB);

    const results = await db
      .select()
      .from(projects)
      .where(filters?.tenantId ? eq(projects.tenantId, filters.tenantId) : undefined)
      .all();

    let filtered = results.map(withLists);

    if (filters?.environment) {
      filtered = filtered.filter(p => p.environment === filters.environment);
    }

    if (filters?.enabled !== undefined) {
      filtered = filtered.filter(p => p.enabled === filters.enabled);
    }

    if (filters?.search) {
      const search = filters.search.toLowerCase();
      filtered = filtered.filter(
        p => p.name.toLowerCase().includes(search) ||
          p.description?.toLowerCase().includes(search)
      );
    }

    return filtered;
  }

  /**
   * Update project
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param data - Update data
   * @param adminUserId - Admin user ID
   * @returns Updated project
   */
  async updateProject(
    env: Env,
    projectId: string,
    data: Partial<Project>,
    adminUserId?: string
  ): Promise<Project> {
    const db = drizzle(env.DB);

    const existing = await this.getProject(env, projectId);
    if (!existing) {
      throw new NotFoundError('Project not found');
    }

    // The lists are stored as JSON
    const updateData: any = { ...data };
    for (const name of LISTS) {
      if (Array.isArray(updateData[name])) updateData[name] = JSON.stringify(updateData[name]);
    }

    // Update project.
    // D1 does not reliably support Drizzle's .returning() clause, so we run
    // the UPDATE and then SELECT the row back by id.
    await db
      .update(projects)
      .set(updateData)
      .where(eq(projects.id, projectId));

    const updated = await db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId))
      .get();

    if (!updated) {
      throw new NotFoundError('Project not found');
    }

    // Log audit event. A rotated secret is named but never written down.
    const changes = data.jwtSecret === undefined ? data : { ...data, jwtSecret: '[rotated]' };
    await auditService.logEvent(env, {
      projectId,
      eventType: 'project_updated',
      eventStatus: 'success',
      adminUserId,
      eventData: { changes },
    });

    return withLists(updated);
  }

  /**
   * Delete project and its user table
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param adminUserId - Admin user ID
   */
  async deleteProject(
    env: Env,
    projectId: string,
    adminUserId?: string
  ): Promise<void> {
    const db = drizzle(env.DB);

    const project = await this.getProject(env, projectId);
    if (!project) {
      throw new NotFoundError('Project not found');
    }

    // Drop user table
    if (project.userTableName) {
      const safeName = sanitizeTableName(project.userTableName);
      await env.DB.exec(`DROP TABLE IF EXISTS ${safeName};`);
    }

    // Delete project (cascade will delete related records)
    await db.delete(projects).where(eq(projects.id, projectId));

    // Log audit event
    await auditService.logEvent(env, {
      eventType: 'project_deleted',
      eventStatus: 'success',
      adminUserId,
      eventData: { projectId, name: project.name },
    });
  }

  /**
   * Rotate JWT secret for a project
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param adminUserId - Admin user ID
   * @returns New JWT secret
   */
  async rotateJWTSecret(
    env: Env,
    projectId: string,
    adminUserId?: string
  ): Promise<string> {
    const newSecret = generateJWTSecret();

    await this.updateProject(
      env,
      projectId,
      { jwtSecret: newSecret },
      adminUserId
    );

    return newSecret;
  }
}

// Export singleton instance
export const projectService = new ProjectService();