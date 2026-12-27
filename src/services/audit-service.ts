import { drizzle } from 'drizzle-orm/d1';
import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { auditLogs, projects } from '../db/schema';
import type { Env, CreateAuditLogData, AuditLog } from '../types';
import { getTimestamp } from '../utils/helpers';

/**
 * Audit Service - Handles security and admin action logging
 */
export class AuditService {
  /**
   * Log an audit event
   * @param env - Environment bindings
   * @param data - Audit log data
   */
  async logEvent(env: Env, data: CreateAuditLogData): Promise<void> {
    const db = drizzle(env.DB);

    await db.insert(auditLogs).values({
      projectId: data.projectId || null,
      eventType: data.eventType,
      eventStatus: data.eventStatus || 'success',
      userId: data.userId || null,
      adminUserId: data.adminUserId || null,
      ipAddress: data.ipAddress || null,
      userAgent: data.userAgent || null,
      eventData: data.eventData ? JSON.stringify(data.eventData) : null,
    });
  }

  /**
   * Get audit logs with filters
   * @param env - Environment bindings
   * @param filters - Filter options
   * @returns List of audit logs
   */
  async getAuditLogs(
    env: Env,
    filters?: {
      projectId?: string;
      /** Only what happened in the projects of this tenant. */
      tenantId?: string;
      eventType?: string;
      adminUserId?: string;
      userId?: string;
      startDate?: string;
      endDate?: string;
      limit?: number;
      offset?: number;
    }
  ): Promise<AuditLog[]> {
    const db = drizzle(env.DB);

    // The database filters, so that a call costs the rows it answers with and not the whole log.
    const rows = await db
      .select()
      .from(auditLogs)
      .where(and(
        filters?.projectId ? eq(auditLogs.projectId, filters.projectId) : undefined,
        filters?.tenantId
          ? inArray(auditLogs.projectId, db.select({ id: projects.id }).from(projects).where(eq(projects.tenantId, filters.tenantId)))
          : undefined,
        filters?.eventType ? eq(auditLogs.eventType, filters.eventType as typeof auditLogs.$inferSelect.eventType) : undefined,
        filters?.adminUserId ? eq(auditLogs.adminUserId, filters.adminUserId) : undefined,
        filters?.userId ? eq(auditLogs.userId, filters.userId) : undefined,
        filters?.startDate ? gte(auditLogs.createdAt, filters.startDate) : undefined,
        filters?.endDate ? lte(auditLogs.createdAt, filters.endDate) : undefined,
      ))
      // Times are whole seconds. The row id puts entries of the same second in order.
      .orderBy(desc(auditLogs.createdAt), desc(sql`rowid`))
      .limit(Math.max(filters?.limit || 50, 1))
      .offset(Math.max(filters?.offset || 0, 0))
      .all();

    return rows as unknown as AuditLog[];
  }

  /**
   * Get audit logs for a specific project
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param limit - Max results
   * @returns List of audit logs
   */
  async getProjectAuditLogs(
    env: Env,
    projectId: string,
    limit: number = 50
  ): Promise<AuditLog[]> {
    return this.getAuditLogs(env, { projectId, limit });
  }

  /**
   * Get recent audit logs
   * @param env - Environment bindings
   * @param limit - Max results
   * @returns List of audit logs
   */
  async getRecentLogs(env: Env, limit: number = 100): Promise<AuditLog[]> {
    return this.getAuditLogs(env, { limit });
  }

  /**
   * Count audit logs matching filters
   * @param env - Environment bindings
   * @param filters - Filter options
   * @returns Count
   */
  async countAuditLogs(
    env: Env,
    filters?: {
      projectId?: string;
      eventType?: string;
      startDate?: string;
      endDate?: string;
    }
  ): Promise<number> {
    const logs = await this.getAuditLogs(env, { ...filters, limit: 10000 });
    return logs.length;
  }
}

// Export singleton instance
export const auditService = new AuditService();