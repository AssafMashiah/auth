import type { AdminUser, EmailProvider, OAuthProvider, Project, Tenant } from '../types';
import { BadRequestError } from './errors';

/**
 * What the admin API answers: the rows of the service without their secrets.
 *
 * The answers are read by people in a terminal, by scripts and by agents, so a secret is never part of
 * one. The only way to a project's JWT secret is the reveal route.
 */

export function projectView(project: Project): Omit<Project, 'jwtSecret'> {
  const { jwtSecret: _secret, ...view } = project;
  return view;
}

/** The tenant as its own admins see it. Nothing for an admin of the service. */
export function tenantView(tenant: Tenant | null | undefined): Pick<Tenant, 'id' | 'name' | 'maxProjects'> | null {
  return tenant ? { id: tenant.id, name: tenant.name, maxProjects: tenant.maxProjects } : null;
}

export function oauthProviderView(
  provider: OAuthProvider,
): Omit<OAuthProvider, 'clientSecret'> & { hasClientSecret: boolean } {
  const { clientSecret, ...view } = provider;
  return { ...view, hasClientSecret: Boolean(clientSecret) };
}

export function adminUserView(
  admin: AdminUser,
): Omit<AdminUser, 'passwordHash' | 'mfaSecret' | 'googleSub'> & { googleLinked: boolean } {
  const { passwordHash: _hash, mfaSecret: _secret, googleSub, ...view } = admin;
  return { ...view, googleLinked: Boolean(googleSub) };
}

/** Stands for a stored secret in an answer. Sent back in an update, it means "leave it as it is". */
export const SECRET_MASK = '********';

/** The settings of an email provider that are secrets: apiKey, secretKey, apiToken, password and the like. */
const SECRET_SETTING = /key|secret|token|password/i;

export function emailProviderView(provider: EmailProvider): EmailProvider {
  const config = Object.fromEntries(
    Object.entries(provider.config ?? {}).map(([name, value]) => [
      name,
      SECRET_SETTING.test(name) && value ? SECRET_MASK : value,
    ]),
  );
  return { ...provider, config };
}

/**
 * The settings to store: a masked secret is replaced by the one that is stored already.
 * @throws When there is no stored secret to put back, so that the mask never becomes the secret
 */
export function restoreMaskedSecrets(
  config: Record<string, any>,
  stored: Record<string, any> = {},
): Record<string, any> {
  return Object.fromEntries(
    Object.entries(config).map(([name, value]) => {
      if (value !== SECRET_MASK || !SECRET_SETTING.test(name)) return [name, value];
      if (!stored[name]) throw new BadRequestError(`Enter a value for ${name}`);
      return [name, stored[name]];
    }),
  );
}
