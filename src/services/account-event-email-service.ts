import type { AccountEventTemplateType, Env } from '../types';
import { describeFailure, withoutAddresses } from '../utils/helpers';
import { auditService } from './audit-service';
import { emailService } from './email-service';
import { projectService } from './project-service';
import { userService } from './user-service';

/** The four notices the service sends when an account event happens. */
const ACCOUNT_EVENT_TEMPLATES: AccountEventTemplateType[] = [
  'address_changed',
  'password_changed',
  'sessions_ended',
  'account_deleted',
];

/** How many times the service tries before it gives up on a notice. */
const MAX_ATTEMPTS = 3;

/**
 * The data of a notice never carries a password, a token or the member's history.
 * The four notices carry no placeholder at all, so anything here is a mistake.
 */
const FORBIDDEN_DATA_KEY = /(password|token|secret|hash|history)/i;

export interface AccountEventEmailInput {
  /** The project the account belongs to. */
  projectId: string;
  /** The account the notice is about. */
  userId: string;
  /** The address the notice goes to. */
  to: string;
  /** Which of the four notices this is. */
  template: AccountEventTemplateType;
  /** What the notice says; the four notices need none. */
  data?: Record<string, string>;
  /**
   * Whether the address the notice goes to was confirmed, when it is not the address the account
   * has now.
   *
   * The flag of the account answers for the address the account has now. The notice to an address
   * the account has left is another question, and the caller is the one that answers it.
   */
  addressConfirmed?: boolean;
}

export interface AccountEventEmailResult {
  /** True when the notice went out. */
  sent: boolean;
  /** How many tries were made. */
  attempts: number;
  /** Why it did not go out, in words. */
  error?: string;
}

/**
 * Account Event Email Service - sends the notice of an account event and writes down every attempt.
 *
 * The notice goes out through the project's own template, so a project decides what its members read. A notice
 * that fails is tried again at once, and every try is written down, so a failure is never silent. A notice that
 * fails does not fail the account action that caused it: the account flow carries on either way.
 *
 * A notice that is refused is written down as well, so a member who was not told leaves a trace. So is a guard
 * that breaks before the notice goes out.
 *
 * The record keeps the template, the try and the outcome. It never keeps the address, a token or a password.
 */
export class AccountEventEmailService {
  /**
   * Send the notice of one account event.
   *
   * @param env - Environment bindings
   * @param input - The account, the address, the notice and what it says
   * @returns What happened; never throws into the account flow
   */
  async sendAccountEventEmail(
    env: Env,
    input: AccountEventEmailInput
  ): Promise<AccountEventEmailResult> {
    let attempts = 0;
    try {
      // A call that carries nothing to send is refused here, before anything is dereferenced: the
      // account flow never learns about it.
      if (!input || typeof input !== 'object') {
        const reason = 'The notice has no account to go to';
        await this.record(env, input, 'failure', { template: null, reason });
        return { sent: false, attempts: 0, error: reason };
      }

      const refusal = await this.refusal(env, input);
      if (refusal) {
        // The member was not told. That is written down, so it is not quiet.
        await this.record(env, input, 'warning', { template: this.templateOf(input), reason: refusal });
        return { sent: false, attempts: 0, error: refusal };
      }

      const data = input.data ?? {};
      let lastError: string | undefined;

      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        attempts = attempt;
        try {
          await emailService.sendProjectTemplate(
            env,
            input.to,
            input.projectId,
            input.template,
            data
          );
        } catch (error) {
          lastError = this.say(error);
          await this.record(env, input, 'failure', {
            template: input.template, attempt, error: lastError,
          });
          continue;
        }
        await this.record(env, input, 'success', { template: input.template, attempt });
        return { sent: true, attempts: attempt };
      }

      return { sent: false, attempts, error: lastError };
    } catch (error) {
      // The guard itself broke: the notice was not sent, and the record says so. The account flow carries on.
      const reason = this.say(error);
      await this.record(env, input, 'failure', { template: this.templateOf(input), reason });
      return { sent: false, attempts, error: reason };
    }
  }

  /**
   * The reasons the notice is not sent at all. Each one is a refusal, not a failure: nothing was tried.
   *
   * @returns The reason, or null when the notice may go out
   */
  private async refusal(env: Env, input: AccountEventEmailInput): Promise<string | null> {
    if (!ACCOUNT_EVENT_TEMPLATES.includes(input.template)) {
      return `The template ${input.template} is not one of the four account event notices`;
    }
    if (!input.to || !input.to.trim()) {
      return 'The address the notice goes to is empty';
    }
    const forbidden = Object.keys(input.data ?? {}).find((key) => FORBIDDEN_DATA_KEY.test(key));
    if (forbidden) {
      return `The data of the notice carries ${forbidden}, which never goes into a notice`;
    }

    const project = await projectService.getProject(env, input.projectId);
    if (!project) return 'The project of the account is not there';

    // A gone account is not there any more: the service does not tell it apart from one that never was.
    const user = await userService.getUserById(env, project.userTableName, input.userId);
    if (!user) return 'The account is gone, or it was never there';

    // The notice may go to an address the account has left: the flag of the account does not
    // answer for that address, and the caller does.
    if (input.addressConfirmed !== undefined) {
      if (!input.addressConfirmed) return 'The address the notice goes to is not confirmed';
    } else if (!user.emailVerified) {
      return 'The address of the account is not confirmed';
    }

    return null;
  }

  /**
   * The notice that was asked for, or nothing when the call carried none.
   *
   * The record holds the template and what happened, never the address. A call that carried no template
   * at all must not throw while the failure is being written down.
   */
  private templateOf(input: AccountEventEmailInput | null | undefined): string | null {
    const template = input?.template;
    return typeof template === 'string' ? template : null;
  }

  /**
   * Write one line down: a try, a refusal or a broken guard. The record holds the template and what happened,
   * never the address.
   */
  private async record(
    env: Env,
    input: AccountEventEmailInput | null | undefined,
    eventStatus: 'success' | 'failure' | 'warning',
    eventData: Record<string, any>
  ): Promise<void> {
    try {
      // The project and the account of a call that carried none are not known: the row is written
      // without them, because the columns are nullable and the row is wanted.
      await auditService.logEvent(env, {
        projectId: input?.projectId || undefined,
        eventType: 'account_event_email',
        eventStatus,
        userId: input?.userId || undefined,
        eventData,
      });
    } catch (auditError) {
      // The record is wanted, but the account flow matters more.
      console.error('The account event notice could not be written down:', auditError);
    }
  }

  /**
   * The words of a failure, without the address: the record never keeps an address.
   *
   * The words are taken the way the service takes them everywhere else, so a failure that has no
   * primitive conversion of its own cannot throw while it is written down: a failure that throws
   * takes the tries that were never made with it, and may leave the account flow with an
   * exception it did not expect.
   */
  private say(error: unknown): string {
    return withoutAddresses(describeFailure(error));
  }
}

// Export singleton instance
export const accountEventEmailService = new AccountEventEmailService();
