import { drizzle } from 'drizzle-orm/d1';
import { count, eq } from 'drizzle-orm';
import { adminUsers, projects, tenants } from '../db/schema';
import type { AdminUser, Env, Project, Tenant } from '../types';
import { AuthorizationError, ConflictError, NotFoundError } from '../utils/errors';
import { generateProjectIdFromName } from '../utils/helpers';
import { auditService } from './audit-service';
import { projectService } from './project-service';

/**
 * Tenants: the customers of the service.
 *
 * An admin of a tenant runs the projects of that tenant and knows of no others. An admin without a
 * tenant belongs to the service itself. src/middleware/admin-auth.ts holds each call to this.
 */
export class TenantService {
  async get(env: Env, id: string): Promise<Tenant | null> {
    const row = await drizzle(env.DB).select().from(tenants).where(eq(tenants.id, id)).get();
    return (row as Tenant | undefined) ?? null;
  }

  /** Every tenant, with how many projects and admins it has. */
  async list(env: Env): Promise<Array<Tenant & { projects: number; admins: number }>> {
    const db = drizzle(env.DB);
    const rows = (await db.select().from(tenants).orderBy(tenants.name).all()) as Tenant[];
    const projectCounts = await db.select({ id: projects.tenantId, n: count() }).from(projects).groupBy(projects.tenantId).all();
    const adminCounts = await db.select({ id: adminUsers.tenantId, n: count() }).from(adminUsers).groupBy(adminUsers.tenantId).all();
    const of = (counts: Array<{ id: string | null; n: number }>, id: string) => counts.find((each) => each.id === id)?.n ?? 0;
    return rows.map((row) => ({ ...row, projects: of(projectCounts, row.id), admins: of(adminCounts, row.id) }));
  }

  async create(env: Env, data: { name: string; maxProjects?: number }, adminUserId: string): Promise<Tenant> {
    const id = generateProjectIdFromName(data.name);
    if (await this.get(env, id)) throw new ConflictError('A tenant with this name already exists');
    await drizzle(env.DB).insert(tenants).values({ id, ...data });
    await this.record(env, adminUserId, 'tenant_created', id, data);
    return (await this.get(env, id))!;
  }

  async update(
    env: Env,
    id: string,
    data: { name?: string; enabled?: boolean; maxProjects?: number },
    adminUserId: string,
  ): Promise<Tenant> {
    if (!(await this.get(env, id))) throw new NotFoundError('Tenant not found');
    await drizzle(env.DB).update(tenants).set(data).where(eq(tenants.id, id));
    await this.record(env, adminUserId, 'tenant_updated', id, data);
    return (await this.get(env, id))!;
  }

  /**
   * The project, when this admin may know of it.
   * @throws The same for a project of somebody else as for one that is not there
   */
  async reachableProject(env: Env, admin: AdminUser, projectId: string): Promise<Project> {
    const project = await projectService.getProject(env, projectId);
    if (!project || (admin.tenantId && project.tenantId !== admin.tenantId)) throw new NotFoundError('Project not found');
    return project;
  }

  /**
   * The tenant that a new project goes to, or nothing for the service itself.
   * @param asked - The tenant that the call names. Only an admin of the service may name one
   */
  async forNewProject(env: Env, admin: AdminUser, asked?: string): Promise<string | undefined> {
    if (!admin.tenantId) {
      if (asked && !(await this.get(env, asked))) throw new NotFoundError('Tenant not found');
      return asked;
    }
    if (asked && asked !== admin.tenantId) throw new AuthorizationError('You can only make projects for yourself');

    const tenant = (await this.get(env, admin.tenantId))!;
    const [{ n }] = await drizzle(env.DB).select({ n: count() }).from(projects).where(eq(projects.tenantId, tenant.id)).all();
    if (n >= tenant.maxProjects) {
      throw new AuthorizationError(`Your plan has ${tenant.maxProjects} projects, and all of them are in use`);
    }
    return tenant.id;
  }

  private record(env: Env, adminUserId: string, action: string, tenantId: string, changes: object): Promise<void> {
    return auditService.logEvent(env, { eventType: 'admin_action', adminUserId, eventData: { action, tenantId, changes } });
  }
}

export const tenantService = new TenantService();
