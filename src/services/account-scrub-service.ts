import { drizzle } from 'drizzle-orm/d1';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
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
import { isValidEmail } from '../utils/validation';

/** What takes the place of an address that is taken out. */
const ADDRESS_GONE = 'the address';

/**
 * The characters of a name of an address, found out from the rule of the service.
 *
 * The rule is the rule the sign-up and the sign-in use: z.string().email(). It is asked about
 * every printable character of ASCII, and a character belongs to the name when the rule accepts
 * an address that holds it there.
 *
 * The matcher keeps no list of its own, so the two cannot drift apart: a character the rule
 * starts to accept is a character of a name the next time the service starts.
 */
const charactersOf = (addressWith: (character: string) => string): Set<string> => {
  const characters = new Set<string>();
  for (let code = 0x21; code < 0x7f; code++) {
    const character = String.fromCharCode(code);
    if (isValidEmail(addressWith(character))) characters.add(character);
  }
  return characters;
};

/**
 * The characters of the name before the sign of an address.
 */
const LOCAL_CHARACTERS = charactersOf(character => `a${character}a@example.com`);

/**
 * The characters of the name after the sign of an address.
 *
 * The two parts of an address do not hold the same characters: the rule accepts an apostrophe in
 * the name before the sign and none in the name after it.
 */
const DOMAIN_CHARACTERS = charactersOf(character => `member@a${character}b.example.com`);

/**
 * A pattern of the characters of a name.
 *
 * The dot is not one of them: it separates the names. The letters and the digits of every script
 * are in it: the rule of the service is written in ASCII, but an address in a row of the service
 * may hold a letter of another script, and such an address is a name too - it is not cut in half.
 */
const namePattern = (characters: Set<string>): string => {
  const escaped = [...characters]
    .filter(character => character !== '.')
    .sort()
    .map(character => character.replace(/[\\\]^-]/, '\\$&'))
    .join('');
  return `[${escaped}\\p{L}\\p{N}]`;
};

/** The characters of the name before the sign, as a pattern. */
const LOCAL_NAME = namePattern(LOCAL_CHARACTERS);

/** The characters of the name after the sign, as a pattern. */
const DOMAIN_NAME = namePattern(DOMAIN_CHARACTERS);

/**
 * The address-shaped tokens of a text.
 *
 * A token is a whole address: a name, a sign and a domain of dot-separated names. Only a token
 * that is the address of the account is taken out of a row: a token that only holds the address
 * inside it is another address, and a record about another address is not mangled.
 *
 * The punctuation of a sentence cannot be part of an address, so it is not part of the token: the
 * address at the end of a sentence is a whole token, with or without a mark.
 */
const ADDRESS_TOKENS = new RegExp(
  `(?:${LOCAL_NAME}+\\.)*${LOCAL_NAME}+@${DOMAIN_NAME}+(?:\\.${DOMAIN_NAME}+)*`,
  'gu'
);

/**
 * The address-shaped tokens of a text.
 *
 * @param text - The text to read
 * @returns Every token of the text that is shaped like an address
 */
export function addressTokensOf(text: string): string[] {
  return text.match(ADDRESS_TOKENS) ?? [];
}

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
  /**
   * True when the address of the account is still in a row the scrub looked at.
   *
   * A scrub that did not find the address is not a scrub that was done: the row may still hold the
   * address of the account, and the record of the deletion must say so.
   */
  addressLeftBehind: boolean;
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
 * The rows of another account are never touched: the scrub may not rewrite a row that belongs to a
 * live account, whatever that row holds.
 *
 * The addresses the service looks for come from two places only: the address of the account, and
 * the known address fields of the account's own rows. Free text is not one of them.
 *
 * The rows are found without a pattern built out of the address: D1 refuses a LIKE pattern of more
 * than 50 bytes. The rows of the project that may hold an address are picked by a fixed sign, and
 * the address is matched in JavaScript, where the case of the letters is folded the way a person
 * writes it and not the way SQLite folds ASCII.
 *
 * The shape of an address is the shape the rule of the service accepts: the matcher asks that rule
 * which characters the name before the sign and the name after it may hold, so the two cannot
 * drift apart.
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

    // The rows of the audit log of the project that may hold the address of the account and
    // were not written down under it.
    //
    // The predicate is fixed and small: D1 refuses a LIKE pattern of more than 50 bytes, so no
    // pattern may be built out of the address (and a sign or a percent in an address is not a
    // wildcard any more). A sign in an address may mean any letter: the rows are picked by that,
    // and the check that follows is the exact one.
    //
    // The rows of another account are not in the shortlist: the scrub may never touch a row that
    // belongs to a live account.
    const others = addresses.size === 0
      ? []
      : await db
          .select()
          .from(auditLogs)
          .where(
            and(
              eq(auditLogs.projectId, project.id),
              isNull(auditLogs.userId),
              sql`${auditLogs.eventData} LIKE ${'%@%'}`
            )
          )
          .all();

    // The statements of the scrub.
    const statements: BatchItem<'sqlite'>[] = [];
    let auditRows = 0;

    const seen = new Set<string>();
    // The address of the account that is still in a row the scrub looked at: a scrub that did not
    // find the address is not a scrub that was done.
    let addressLeftBehind = false;

    for (const row of [...rows, ...others]) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      const parsed = this.parse(row.eventData);
      // The text that is left in the row: the row as it is when the scrub does not touch it.
      let left = row.eventData ?? '';
      // The rows of another account are not ours: the scrub may never touch them, whatever they
      // hold.
      const ofAnotherAccount = row.userId !== null && row.userId !== user.id;
      // The rows of the account are written down again: the name of the account may be in them.
      // The rows that were not written under it are only touched when they hold the address.
      const mayBeTouched = !ofAnotherAccount
        && (row.userId === user.id || this.holdsAddress(parsed, addresses));
      if (parsed !== undefined && mayBeTouched) {
        const scrubbed = JSON.stringify(this.scrubValue(parsed, identity, addresses));
        if (scrubbed !== row.eventData) {
          statements.push(db.update(auditLogs).set({ eventData: scrubbed }).where(eq(auditLogs.id, row.id)));
          auditRows += 1;
          left = scrubbed;
        }
      }
      // The address of the account that is still in the row. The row is only looked at here, and
      // a row the scrub did not touch is looked at as well: the scrub takes whole addresses out,
      // and an address it does not find is left alone on purpose.
      if (this.holdsTheAddress(left, addresses)) addressLeftBehind = true;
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

    // The rows that hold the address of the account go too, whoever they were written for: the
    // service writes rows without saying whose they are, and an address in one of them is still
    // the address of the account.
    //
    // The rows that were written under the account are matched by the account. The rows that were
    // not are matched here, in JavaScript: SQLite folds the case of ASCII letters only, and an
    // address with a letter outside ASCII has a case that SQLite does not know.
    if (addresses.size > 0) {
      const unattributedAttempts = await db
        .select({ id: authAttempts.id, email: authAttempts.email })
        .from(authAttempts)
        .where(
          and(
            eq(authAttempts.projectId, project.id),
            isNull(authAttempts.userId),
            isNotNull(authAttempts.email)
          )
        )
        .all();
      const unattributedLinks = await db
        .select({ id: oneTimeTokens.id, email: oneTimeTokens.email })
        .from(oneTimeTokens)
        .where(
          and(
            eq(oneTimeTokens.projectId, project.id),
            isNull(oneTimeTokens.userId),
            isNotNull(oneTimeTokens.email)
          )
        )
        .all();
      const unattributedResets = await db
        .select({ id: passwordResetTokens.id, email: passwordResetTokens.email })
        .from(passwordResetTokens)
        .where(
          and(
            eq(passwordResetTokens.projectId, project.id),
            isNull(passwordResetTokens.userId),
            isNotNull(passwordResetTokens.email)
          )
        )
        .all();

      // The attempts keep the fact that they happened, and lose the address.
      for (const row of unattributedAttempts) {
        if (this.matchesAddress(row.email, addresses)) {
          statements.push(
            db.update(authAttempts).set({ email: null }).where(eq(authAttempts.id, row.id))
          );
          continue;
        }
        // The attempt of another address keeps its address, and the address of the account may be
        // inside it: the scrub did not find it.
        if (this.holdsTheAddress(row.email ?? '', addresses)) addressLeftBehind = true;
      }

      // The links of the address go whole: the payload of a link is not rewritten, the row goes.
      for (const row of unattributedLinks) {
        if (this.matchesAddress(row.email, addresses)) {
          statements.push(db.delete(oneTimeTokens).where(eq(oneTimeTokens.id, row.id)));
          continue;
        }
        if (this.holdsTheAddress(row.email ?? '', addresses)) addressLeftBehind = true;
      }
      for (const row of unattributedResets) {
        if (this.matchesAddress(row.email, addresses)) {
          statements.push(db.delete(passwordResetTokens).where(eq(passwordResetTokens.id, row.id)));
          continue;
        }
        if (this.holdsTheAddress(row.email ?? '', addresses)) addressLeftBehind = true;
      }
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
      addressLeftBehind,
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
   * Whether an address of a row is one of the addresses of the account.
   *
   * The comparison is in JavaScript, so the case of the letters is folded the way a language
   * folds it. SQLite folds ASCII only, and an address with a letter outside ASCII has a case that
   * SQLite does not know.
   */
  private matchesAddress(email: string | null, addresses: Set<string>): boolean {
    if (!email) return false;
    return addresses.has(email.trim().toLowerCase());
  }

  /**
   * Whether a text still holds one of the addresses of the account.
   *
   * The words are folded the way a language folds them, so the address is found in any case. The
   * address is looked for as it is written in the text and not as a whole token: the address of the
   * account may be inside a longer token, and that is exactly what the scrub may have missed.
   */
  private holdsTheAddress(text: string, addresses: Set<string>): boolean {
    const lower = text.toLowerCase();
    for (const address of addresses) {
      if (lower.includes(address)) return true;
    }
    return false;
  }

  /**
   * Whether a value that was written down holds one of the addresses.
   *
   * Only a whole token that is the address of the account counts: a token that only holds the
   * address inside it is another address.
   */
  private holdsAddress(value: unknown, addresses: Set<string>): boolean {
    if (typeof value === 'string') {
      return addressTokensOf(value).some(token => addresses.has(token.toLowerCase()));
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
   *
   * Only a whole token that is the address of the account is taken out: a token that only holds
   * the address inside it is another address, and a record about another address is not mangled.
   */
  private takeAddressesOut(text: string, addresses: Set<string>): string {
    return text.replace(
      ADDRESS_TOKENS,
      token => (addresses.has(token.toLowerCase()) ? ADDRESS_GONE : token)
    );
  }
}

// Export singleton instance
export const accountScrubService = new AccountScrubService();
