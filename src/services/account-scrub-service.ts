import { drizzle } from 'drizzle-orm/d1';
import { and, eq, inArray } from 'drizzle-orm';
import {
  appleGrants,
  auditLogs,
  authAttempts,
  oneTimeTokens,
  passwordResetTokens,
  providerIdentities,
  refreshTokens,
} from '../db/schema';
import type { Env, Project, User } from '../types';

/** The address of a member, in whatever words it was written down in. */
const ADDRESS_SHAPED = /[^\s@]+@[^\s@]+/g;

/** The same shape, without the global flag, for asking whether a value holds an address. */
const HOLDS_AN_ADDRESS = /[^\s@]+@[^\s@]+/;

/** What takes the place of an address that is taken out. */
const ADDRESS_GONE = 'the address';

/** What takes the place of the rest of the identity of an account. */
const IDENTITY_GONE = 'the identity of the account';

/**
 * What was taken out of the service.
 */
export interface ScrubReport {
  /** How many rows of the audit log were written down again without the address. */
  auditRows: number;
  /** How many rows of the grant at Apple went. */
  appleGrants: number;
  /** How many ways in of the account went. */
  waysIn: number;
  /** How many links the account was sent went. */
  links: number;
}

/**
 * Account Scrub Service - takes what belongs to a member out of the service when the account goes.
 *
 * The account is gone, and what is left of it must not say who it was: no name, no address and no
 * connected identity, in any table of this service. The record that the account existed stays: the
 * row of the account with its status, and the rows of the audit log without the address.
 *
 * What is left on purpose: the address of the network a call came from and the client it came
 * from. The ticket does not name them, and a record of where a call came from is worth keeping.
 *
 * The pass over the rows of the audit log is over the values and not over a list of keys: an
 * address is taken out wherever it was written down, so a key nobody thought of cannot leak.
 */
export class AccountScrubService {
  /**
   * Take what belongs to an account out of the service.
   *
   * @param env - Environment bindings
   * @param project - The project of the account
   * @param user - The account, as it was before it went
   * @returns What was taken out
   */
  async scrubAccount(env: Env, project: Project, user: User): Promise<ScrubReport> {
    const db = drizzle(env.DB);

    // The identity of the account, as it was before it went.
    const identity = new Set<string>();
    const addresses = new Set<string>();
    const remember = (value: string | null | undefined) => {
      if (!value || !value.trim()) return;
      const trimmed = value.trim();
      identity.add(trimmed);
      if (HOLDS_AN_ADDRESS.test(trimmed)) addresses.add(trimmed);
    };

    remember(user.email);
    remember(user.displayName);
    remember(user.phone);
    remember(user.avatarUrl);

    // The rows the account left behind in the audit log.
    const rows = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.projectId, project.id), eq(auditLogs.userId, user.id)))
      .all();

    // Every address the account ever wrote down, including the ones it changed away from.
    for (const row of rows) {
      const parsed = this.parse(row.eventData);
      if (parsed === undefined) continue;
      this.collectAddresses(parsed, addresses);
    }

    // The connected identities of the account: the ways in and the grant at Apple.
    const waysIn = await db
      .select()
      .from(providerIdentities)
      .where(and(eq(providerIdentities.projectId, project.id), eq(providerIdentities.userId, user.id)))
      .all();
    for (const way of waysIn) {
      remember(way.providerUserId);
      remember(way.email);
    }

    const grants = await db
      .select()
      .from(appleGrants)
      .where(and(eq(appleGrants.projectId, project.id), eq(appleGrants.userId, user.id)))
      .all();
    for (const grant of grants) {
      remember(grant.providerSub);
    }

    // The rows of the audit log are written down again without the address.
    let auditRows = 0;
    for (const row of rows) {
      const parsed = this.parse(row.eventData);
      if (parsed === undefined) continue;
      const scrubbed = JSON.stringify(this.scrubValue(parsed, identity));
      if (scrubbed === row.eventData) continue;
      await db.update(auditLogs).set({ eventData: scrubbed }).where(eq(auditLogs.id, row.id));
      auditRows += 1;
    }

    // The attempts keep the fact that they happened, and lose the address.
    await db
      .update(authAttempts)
      .set({ email: null })
      .where(and(eq(authAttempts.projectId, project.id), eq(authAttempts.userId, user.id)));
    if (addresses.size > 0) {
      await db
        .update(authAttempts)
        .set({ email: null })
        .where(and(eq(authAttempts.projectId, project.id), inArray(authAttempts.email, [...addresses])));
    }

    // The grant at Apple goes: the subject of the member and the token of the grant with it.
    await db
      .delete(appleGrants)
      .where(and(eq(appleGrants.projectId, project.id), eq(appleGrants.userId, user.id)));

    // The ways in and the links of the account go with it.
    const links = await db
      .select({ id: oneTimeTokens.id })
      .from(oneTimeTokens)
      .where(and(eq(oneTimeTokens.projectId, project.id), eq(oneTimeTokens.userId, user.id)))
      .all();
    const resets = await db
      .select({ id: passwordResetTokens.id })
      .from(passwordResetTokens)
      .where(and(eq(passwordResetTokens.projectId, project.id), eq(passwordResetTokens.userId, user.id)))
      .all();

    await db
      .delete(providerIdentities)
      .where(and(eq(providerIdentities.projectId, project.id), eq(providerIdentities.userId, user.id)));
    await db
      .delete(oneTimeTokens)
      .where(and(eq(oneTimeTokens.projectId, project.id), eq(oneTimeTokens.userId, user.id)));
    await db
      .delete(passwordResetTokens)
      .where(and(eq(passwordResetTokens.projectId, project.id), eq(passwordResetTokens.userId, user.id)));
    if (addresses.size > 0) {
      const list = [...addresses];
      await db
        .delete(oneTimeTokens)
        .where(and(eq(oneTimeTokens.projectId, project.id), inArray(oneTimeTokens.email, list)));
      await db
        .delete(passwordResetTokens)
        .where(and(eq(passwordResetTokens.projectId, project.id), inArray(passwordResetTokens.email, list)));
    }

    // The sessions keep their record, and lose the name of the device.
    await db
      .update(refreshTokens)
      .set({ deviceName: null })
      .where(and(eq(refreshTokens.projectId, project.id), eq(refreshTokens.userId, user.id)));

    return {
      auditRows,
      appleGrants: grants.length,
      waysIn: waysIn.length,
      links: links.length + resets.length,
    };
  }

  /**
   * The value that was written down, when it can be read.
   */
  private parse(text: string | null): unknown {
    if (!text) return undefined;
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  }

  /**
   * Every address in a value that was written down.
   */
  private collectAddresses(value: unknown, addresses: Set<string>): void {
    if (typeof value === 'string') {
      for (const address of value.match(ADDRESS_SHAPED) ?? []) {
        addresses.add(address.trim());
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) this.collectAddresses(item, addresses);
      return;
    }
    if (value && typeof value === 'object') {
      for (const item of Object.values(value)) this.collectAddresses(item, addresses);
    }
  }

  /**
   * Take the identity of an account out of a value that was written down.
   *
   * The pass is over the values and not over a list of keys: an address is taken out wherever it
   * was written, and so is the name, the phone, the avatar and the connected identity of the
   * account.
   */
  private scrubValue(value: unknown, identity: Set<string>): unknown {
    if (typeof value === 'string') {
      const withoutAddresses = value.replace(ADDRESS_SHAPED, ADDRESS_GONE);
      return identity.has(withoutAddresses.trim()) ? IDENTITY_GONE : withoutAddresses;
    }
    if (Array.isArray(value)) {
      return value.map(item => this.scrubValue(item, identity));
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        out[key] = this.scrubValue(item, identity);
      }
      return out;
    }
    return value;
  }
}

// Export singleton instance
export const accountScrubService = new AccountScrubService();
