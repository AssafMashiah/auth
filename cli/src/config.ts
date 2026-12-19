import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SignInError, UsageError, notSignedIn } from './errors.ts';
import type { Io } from './io.ts';

export interface Target {
  url: string;
  token: string;
}

/** A service this computer is signed in to. Without a token here, the keychain has it. */
export interface Env {
  url: string;
  token?: string;
}

export interface Config {
  current?: string;
  envs: Record<string, Env>;
}

const configPath = (io: Io) => join(io.env.XDG_CONFIG_HOME || join(io.home, '.config'), 'authctl', 'config.json');

export function readConfig(io: Io): Config {
  let text: string;
  try {
    text = readFileSync(configPath(io), 'utf8');
  } catch {
    return { envs: {} };
  }
  return JSON.parse(text) as Config;
}

/** Only the owner may read the file: it holds the tokens. */
export function writeConfig(io: Io, config: Config): void {
  const path = configPath(io);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Written beside the file first, so that a full disk never leaves half of one.
  writeFileSync(`${path}.new`, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(`${path}.new`, 0o600);
  renameSync(`${path}.new`, path);
}

/** The address without a path. Plain http would show the token to everybody on the way. */
export function serviceUrl(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new UsageError(`Not a URL: ${text}`);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new UsageError(`The service needs an https URL, not ${text}`);
  }
  return url.origin;
}

const account = (name: string, env: Env) => `${name} ${env.url}`;

export const tokenOf = (io: Io, name: string, env: Env): string | undefined => env.token ?? io.keychain?.get(account(name, env));

/** Keep a token in the keychain, or in the file where there is none. */
export function keep(io: Io, name: string, { url, token }: Target): void {
  const config = readConfig(io);
  const before = config.envs[name];
  if (before) io.keychain?.remove(account(name, before));
  const inKeychain = io.keychain?.set(account(name, { url }), token) ?? false;
  writeConfig(io, {
    current: config.current ?? name,
    envs: { ...config.envs, [name]: inKeychain ? { url } : { url, token } },
  });
}

export function forget(io: Io, name: string): void {
  const config = readConfig(io);
  const { [name]: gone, ...envs } = config.envs;
  if (gone) io.keychain?.remove(account(name, gone));
  writeConfig(io, { ...(config.current !== name && { current: config.current }), envs });
}

export const PROJECT_FILE = 'authctl.json';

/** The service and the project of an app. It holds no secret, so it is committed with the code. */
export interface ProjectFile {
  path: string;
  url: string;
  project: string;
}

/** Look for the file in this folder and the ones above it. */
export function projectFile(io: Io): ProjectFile | undefined {
  for (let folder = io.cwd; ; folder = dirname(folder)) {
    const path = join(folder, PROJECT_FILE);
    let text: string | undefined;
    try {
      text = readFileSync(path, 'utf8');
    } catch { /* Not here. */ }
    if (text !== undefined) {
      let content: { url?: unknown; project?: unknown } | null = null;
      try {
        content = JSON.parse(text);
      } catch { /* Told below. */ }
      if (typeof content?.url !== 'string' || typeof content.project !== 'string') {
        throw new UsageError(`${path} needs a "url" and a "project"`);
      }
      return { path, url: serviceUrl(content.url), project: content.project };
    }
    if (dirname(folder) === folder) return undefined;
  }
}

/**
 * Which service to call, and with what. A named environment comes first, then the variables, then the
 * service of the app in this folder. The file of an app only chooses among the services you signed in to:
 * it never decides where a token is sent.
 */
export function target(io: Io, envName?: string): Target & { name?: string } {
  const { AUTHCTL_TOKEN: token, AUTHCTL_URL: url } = io.env;
  if (!envName && token) {
    if (!url) throw new UsageError('AUTHCTL_TOKEN also needs AUTHCTL_URL');
    return { url: serviceUrl(url), token };
  }
  const config = readConfig(io);
  const file = envName ? undefined : projectFile(io);
  if (file) {
    const same = Object.keys(config.envs).filter((name) => serviceUrl(config.envs[name].url) === file.url);
    const own = same.includes(config.current ?? '') ? config.current! : same[0];
    if (!own) {
      throw new SignInError(`${file.path} names ${file.url}, and you are not signed in there. Run: authctl login --url ${file.url}`, 401);
    }
    return ready(io, own, config.envs[own]);
  }
  const name = envName ?? config.current;
  if (!name) throw notSignedIn('You are not signed in.');
  const found = config.envs[name];
  if (!found) throw notSignedIn(`You are not signed in to ${name}.`, name);
  return ready(io, name, found);
}

function ready(io: Io, name: string, env: Env): Target & { name: string } {
  const token = tokenOf(io, name, env);
  if (!token) throw notSignedIn(`The keychain has no token for ${name}.`, name);
  return { url: serviceUrl(env.url), token, name };
}
