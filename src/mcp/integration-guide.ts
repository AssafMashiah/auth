import { z } from 'zod';
import { ROUTE_TOOLS, ROUTES_WITHOUT_TOOL } from './tools';

const APP_ROUTE = '/api/auth/:projectId';

/**
 * What an agent needs to connect an app to one project.
 *
 * The routes come from the same lists as the tools, so a new route is in the guide as soon as it exists.
 */
export function integrationGuide(input: {
  origin: string;
  clientOrigins: string;
  project: any;
  /** Nothing when the caller may not read them. */
  providers: any[] | null;
}) {
  const { origin, project, providers } = input;
  const redirectUrls: string[] = project.redirectUrls ?? [];

  return {
    project: {
      id: project.id,
      name: project.name,
      enabled: project.enabled,
      environment: project.environment,
      siteUrl: project.siteUrl ?? null,
      redirectUrls,
      webOrigins: project.webOrigins ?? [],
      accessTokenSeconds: project.jwtExpirySeconds,
      refreshTokenSeconds: project.refreshTokenExpirySeconds,
    },
    baseUrl: `${origin}/api/auth/${project.id}`,
    providers: providers?.map(provider => ({
      name: provider.providerName,
      enabled: provider.enabled,
      clientId: provider.clientId,
      hasClientSecret: provider.hasClientSecret,
    })) ?? null,
    missing: whatIsMissing(input, redirectUrls),
    pages: {
      note: 'Emails link to these pages of siteUrl. The app has to have them.',
      confirmEmail: '/confirm-email?token=... calls GET /confirm-email',
      resetPassword: '/reset-password?token=... asks for a password and calls POST /reset-password',
      confirmEmailChange: '/confirm-email-change?token=... calls GET /account/email/confirm',
    },
    rules: [
      'Every answer is JSON: { success, data } or { success: false, error, code }.',
      'Send the access token as "Authorization: Bearer ...". When it expires, call POST /refresh and keep both new tokens.',
      'Send passwords from the browser or the phone, not through the server of the app. Failed sign-ins are limited by address, and behind a server everybody shares one.',
      'A backend checks an access token with GET /me. The token carries no role, so roles belong to the app.',
      'Never put an API token (aat_...) or a service token in the code of the app or in a browser.',
    ],
    routes: appRoutes(),
  };
}

function whatIsMissing(
  { project, providers, clientOrigins }: Parameters<typeof integrationGuide>[0],
  redirectUrls: string[],
): string[] {
  const missing: string[] = [];
  if (project.enabled === false) missing.push('The project is switched off.');
  if (!project.siteUrl) {
    missing.push('siteUrl is not set, so emails may have no page to link to. Set it with update_project.');
  } else if (![...clientOrigins.split(',').map(each => each.trim()), ...(project.webOrigins ?? [])].includes(new URL(project.siteUrl).origin)) {
    missing.push(
      `${new URL(project.siteUrl).origin} is not in webOrigins, so a browser on that site cannot call the service. ` +
      'Add it with update_project, together with the ones that are there. Native apps and backends do not need it.',
    );
  }
  if (providers && !providers.some(provider => provider.enabled)) {
    missing.push('No sign-in provider is switched on. Address and password work without one. Add one with set_oauth_provider.');
  }
  if (providers?.some(provider => provider.enabled) && redirectUrls.length === 0) {
    missing.push('redirectUrls is empty, so every provider sign-in through the browser is refused. Set it with update_project.');
  }
  return missing;
}

function appRoutes() {
  const offered = ROUTE_TOOLS.filter(tool => tool.path.startsWith(APP_ROUTE)).map(tool => {
    const inPath = [...tool.path.matchAll(/:(\w+)/g)].map(([, name]) => name);
    const elsewhere = [...inPath, 'accessToken'].filter(name => name in tool.input.shape);
    const fields = tool.input.omit(Object.fromEntries(elsewhere.map(name => [name, true])) as any);
    const { $schema: _schema, ...schema } = z.toJSONSchema(fields, { io: 'input' });
    const hasFields = Object.keys(fields.shape).length > 0;
    return {
      method: tool.method,
      path: tool.path.slice(APP_ROUTE.length),
      purpose: tool.description,
      credential: 'accessToken' in tool.input.shape ? 'access token of the member' : 'none',
      tryWith: tool.name,
      ...(hasFields && { [tool.method === 'GET' ? 'query' : 'body']: schema }),
    };
  });
  const others = ROUTES_WITHOUT_TOOL.filter(route => route.forApps).map(route => ({
    method: route.method,
    path: route.path.slice(APP_ROUTE.length),
    ...route.forApps,
  }));
  return [...offered, ...others];
}
