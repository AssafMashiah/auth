import type { AdminUser, EmailTemplateType, Env } from '../types';
import { AppError, BadRequestError, NotFoundError } from '../utils/errors';
import { emailService } from './email-service';
import { projectService } from './project-service';

const TYPES = [
  'welcome', 'confirmation', 'password_reset', 'magic_link', 'email_change', 'otp', 'invite',
  'followup_member', 'followup_other',
  'email_changed', 'address_changed', 'password_changed', 'sessions_ended', 'account_deleted',
] as const satisfies readonly EmailTemplateType[];

const isType = (value: string): value is EmailTemplateType => (TYPES as readonly string[]).includes(value);

/**
 * Send a template of a project with made-up values.
 *
 * It goes to the admin who asks and to nobody else, so that a token cannot mail strangers.
 */
export async function sendTestEmail(env: Env, admin: Pick<AdminUser, 'email'>, projectId: string, type: string) {
  if (!isType(type)) throw new BadRequestError(`The type is one of ${TYPES.join(', ')}`);
  const project = await projectService.getProject(env, projectId);
  if (!project) throw new NotFoundError('Project not found');

  const to = admin.email;
  // The link of a test signs nobody in. It only shows where the links of the project lead.
  const link = new URL('/?test-email', project.siteUrl || 'https://example.com').toString();
  try {
    // The sign-in emails go out the way a real one does, with the same sender.
    if (type === 'confirmation') await emailService.sendConfirmationEmail(env, to, project.name, link, project.id);
    else if (type === 'password_reset') await emailService.sendPasswordResetEmail(env, to, link, project.name, project.id);
    else {
      await emailService.sendProjectTemplate(env, to, project.id, type, {
        app_name: project.name,
        project_name: project.name,
        action_url: link,
        confirmation_url: link,
        reset_url: link,
        new_email: 'new-address@example.com',
        otp: '123456',
        name: 'there',
        extra_data: '',
      });
    }
  } catch (error) {
    throw new AppError(502, `The email was not sent: ${error instanceof Error ? error.message : String(error)}`, 'EMAIL_SEND_FAILED');
  }
  return { to, type };
}
