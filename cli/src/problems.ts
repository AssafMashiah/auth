import { seg } from './api.ts';
import type { Context } from './command.ts';
import { CliError } from './errors.ts';

export interface Problem {
  name: string;
  problem: string;
  /** What to run. */
  fix: string;
  /** It may be fine: the service does not say. */
  unsure?: boolean;
}

/** The answer, or nothing when this token may not ask. */
const ifAllowed = <T>(answer: Promise<{ data: T }>): Promise<T | undefined> =>
  answer.then(({ data }) => data, (error) => {
    if (error instanceof CliError && error.status === 403) return undefined;
    throw error;
  });

/** The web origins of an app. An address with another scheme belongs to a native app, which needs none. */
export function originsOf(urls: Array<string | null | undefined>): string[] {
  const parsed = urls.flatMap((url) => (url && URL.canParse(url) ? [new URL(url)] : []));
  return [...new Set(parsed.filter((url) => /^https?:$/.test(url.protocol)).map((url) => url.origin))];
}

/** Ask the service as a browser on that address would. Nothing when there is no answer. */
export async function mayCall(context: Context, projectId: string, origin: string): Promise<boolean | undefined> {
  const response = await context.io.fetch(`${context.api.url}/api/auth/${seg(projectId)}/login`, {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
  }).catch(() => undefined);
  return response && response.headers.get('access-control-allow-origin') === origin;
}

/** Look at a project from the side of an app: what it has, and what still stands in the way of a sign-in. */
export async function inspect(context: Context, id: string) {
  const { api } = context;
  const [{ data: project }, providers, email] = await Promise.all([
    api.get(`/projects/${seg(id)}`),
    ifAllowed(api.get<any[]>(`/projects/${seg(id)}/oauth`)),
    ifAllowed(api.get<any[]>('/email-providers')),
  ]);
  const redirectUrls: string[] = project.redirectUrls ?? [];
  const update = `authctl projects update ${project.id}`;

  const problems: Problem[] = [];
  if (!project.enabled) {
    problems.push({ name: 'project', problem: 'The project is disabled. Nobody can sign in.', fix: `${update} --enable` });
  }
  if (!project.siteUrl) {
    problems.push({ name: 'site', problem: 'No site URL. The links in emails have no app to go to.', fix: `${update} --site-url URL` });
  }
  if (redirectUrls.length === 0) {
    problems.push({
      name: 'redirect', problem: 'No redirect URL. A sign-in with a provider cannot return to the app.', fix: `${update} --add-redirect-url URL`,
    });
  }
  if (email && !email.some((p) => p.enabled && (p.isDefault || p.isFallback))) {
    problems.push({
      name: 'email',
      problem: 'No default email provider. Emails only go out if the service has one built in.',
      fix: `authctl test email --project ${project.id}`,
      unsure: true,
    });
  }
  const origins = originsOf([project.siteUrl, ...redirectUrls]).filter((origin) => origin !== api.url);
  const allowed = await Promise.all(origins.map((origin) => mayCall(context, project.id, origin)));
  origins.forEach((origin, at) => {
    if (allowed[at] !== false) return;
    problems.push({ name: 'web origin', problem: `${origin} may not call the service from a browser.`, fix: `${update} --add-web-origin ${origin}` });
  });
  return { project, providers, problems };
}
