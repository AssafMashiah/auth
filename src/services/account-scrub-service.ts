import { drizzle } from 'drizzle-orm/d1';
import { and, eq, or, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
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

/** What takes the place of an address that is taken out. */
const ADDRESS_GONE = 'the address';

/** What takes the place of the rest of the identity of an account. */
const IDENTITY_GONE = 'the identity of the account';

/**
 * The fields of a row of the audit log that hold an address.
 *
 * These are the fields the service writes an address in. A reason, a message or any other free
 * text is not one of them: an address a person typed in a reason says nothing about whose account
 * it is, and the service may not take another account's rows for it.
 */
const ADDRESS_FIELDS = ['email', 'previousEmail', 'newEmail'] as const;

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
 * The rows of the audit log are looked at whether they were written down under the account or not:
 * the service writes rows without saying whose they are, and an address in one of them is still the
 * address of the account.
 *
 * The addresses the service looks for come from two places only: the address of the account, and
 * the known address fields of the account's own rows. Free text is not one of them.
 *
 * What is left on purpose: the address of the network a call came from and the client it came
 * from. The ticket does not name them, and a record of where a call came from is worth keeping.
 */
export class AccountScrubService {
  /**
   * Take what belongs to an account out of the service.
   *
   * The statements go as one unit: the batch of D1 is a transaction, so the scrub is either done
   * or not done at all. A scrub that breaks half way would leave the account half scrubbed.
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
    const remember = (value: string | null | undefined) => {
      if (!value || !value.trim()) return;
      identity.add(value.trim());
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

    // The addresses the service may look for: the address of the account, and the addresses in the
    // known address fields of the account's own rows. Free text is never a source.
    const addresses = new Set<string>();
    const rememberAddress = (value: string | null | undefined) => {
      if (!value || !value.trim()) return;
      addresses.add(value.trim().toLowerCase());
    };

    rememberAddress(user.email);
    for (const row of rows) {
      const parsed = this.parse(row.eventData);
      if (!parsed || typeof parsed !== 'object') continue;
      for (const field of ADDRESS_FIELDS) {
        const value = (parsed as Record<string, unknown>)[field];
        if (typeof value === 'string') rememberAddress(value);
      }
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

    // The links the account was sent.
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

    // The rows of the audit log that hold the address of the account and were not written down
    // under it. The pattern is a guess: a sign in an address may mean any letter. The check that
    // follows is the exact one.
    const others = addresses.size === 0
      ? []
      : await db
          .select()
          .from(auditLogs)
          .where(
            and(
              eq(auditLogs.projectId, project.id),
              or(...[...addresses].map(address => sql`${auditLogs.eventData} LIKE ${'%' + address + '%'}`))
            )
          )
          .all();

    // The statements of the scrub.
    const statements: BatchItem<'sqlite'>[] = [];
    let auditRows = 0;

    const seen = new Set<string>();
    for (const row of [...rows, ...others]) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      const parsed = this.parse(row.eventData);
      if (parsed === undefined) continue;
      // The rows of the account are written down again: the name of the account may be in them.
      // The rows of other accounts are only touched when they hold the address of this one.
      if (row.userId !== user.id && !this.holdsAddress(parsed, addresses)) continue;
      const scrubbed = JSON.stringify(this.scrubValue(parsed, identity, addresses));
      if (scrubbed === row.eventData) continue;
      statements.push(db.update(auditLogs).set({ eventData: scrubbed }).where(eq(auditLogs.id, row.id)));
      auditRows += 1;
    }

    // The attempts keep the fact that they happened, and lose the address.
    statements.push(
      db.update(authAttempts)
        .set({ email: null })
        .where(and(eq(authAttempts.projectId, project.id), eq(authAttempts.userId, user.id)))
    );

    // The grant at Apple goes: the subject of the member and the token of the grant with it.
    statements.push(
      db.delete(appleGrants)
        .where(and(eq(appleGrants.projectId, project.id), eq(appleGrants.userId, user.id)))
    );

    // The ways in and the links of the account go with it.
    statements.push(
      db.delete(providerIdentities)
        .where(and(eq(providerIdentities.projectId, project.id), eq(providerIdentities.userId, user.id)))
    );
    statements.push(
      db.delete(oneTimeTokens)
        .where(and(eq(oneTimeTokens.projectId, project.id), eq(oneTimeTokens.userId, user.id)))
    );
    statements.push(
      db.delete(passwordResetTokens)
        .where(and(eq(passwordResetTokens.projectId, project.id), eq(passwordResetTokens.userId, user.id)))
    );

    // The sessions keep their record, and lose the name of the device.
    statements.push(
      db.update(refreshTokens)
        .set({ deviceName: null })
        .where(and(eq(refreshTokens.projectId, project.id), eq(refreshTokens.userId, user.id)))
    );

    // The rows that hold the address of the account go too, whoever they were written for. The
    // address is matched without regard to the case of the letters.
    if (addresses.size > 0) {
      const list = sql.join([...addresses].map(address => sql`${address}`), sql`, `);
      statements.push(
        db.update(authAttempts)
          .set({ email: null })
          .where(and(eq(authAttempts.projectId, project.id), sql`lower(${authAttempts.email}) IN (${list})`))
      );
      statements.push(
        db.delete(oneTimeTokens)
          .where(and(eq(oneTimeTokens.projectId, project.id), sql`lower(${oneTimeTokens.email}) IN (${list})`))
      );
      statements.push(
        db.delete(passwordResetTokens)
          .where(and(eq(passwordResetTokens.projectId, project.id), sql`lower(${passwordResetTokens.email}) IN (${list})`))
      );
    }

    if (statements.length > 0) {
      // One unit: the batch of D1 is a transaction, so the scrub is done or not done at all.
      await db.batch(statements as [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]);
    }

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
   * Whether a value that was written down holds one of the addresses.
   */
  private holdsAddress(value: unknown, addresses: Set<string>): boolean {
    if (typeof value === 'string') {
      const lower = value.toLowerCase();
      for (const address of addresses) {
        if (lower.includes(address)) return true;
      }
      return false;
    }
    if (Array.isArray(value)) {
      return value.some(item => this.holdsAddress(item, addresses));
    }
    if (value && typeof value === 'object') {
      return Object.values(value).some(item => this.holdsAddress(item, addresses));
    }
    return false;
  }

  /**
   * Take the identity of an account and the addresses of it out of a value that was written down.
   *
   * The pass is over the values and not over a list of keys: the address of the account is taken
   * out wherever it was written, and so is the name, the phone, the avatar and the connected
   * identity of the account. The address of another account is left alone: it is not this account.
   */
  private scrubValue(value: unknown, identity: Set<string>, addresses: Set<string>): unknown {
    if (typeof value === 'string') {
      const withoutAddresses = this.takeAddressesOut(value, addresses);
      return identity.has(withoutAddresses.trim()) ? IDENTITY_GONE : withoutAddresses;
    }
    if (Array.isArray(value)) {
      return value.map(item => this.scrubValue(item, identity, addresses));
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        out[key] = this.scrubValue(item, identity, addresses);
      }
      return out;
    }
    return value;
  }

  /**
   * Take the addresses out of the words of a value, whatever the case of the letters.
   */
  private takeAddressesOut(text: string, addresses: Set<string>): string {
    let out = text;
    for (const address of addresses) {
      if (!address) continue;
      let at = out.toLowerCase().indexOf(address);
      while (at !== -1) {
        out = out.slice(0, at) + ADDRESS_GONE + out.slice(at + address.length);
        at = out.toLowerCase().indexOf(address, at + ADDRESS_GONE.length);
      }
    }
    return out;
  }
}

// Export singleton instance
export const accountScrubService = new AccountScrubService();
