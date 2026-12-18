import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { UsageError, notSignedIn } from './errors.ts';
import type { Io } from './io.ts';

export interface Target {
  url: string;
  token: string;
}

export interface Config {
  current?: string;
  envs: Record<string, Target>;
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

/** Which service to call, and with what. A named environment wins over the variables. */
export function target(io: Io, envName?: string): Target & { name?: string } {
  const { AUTHCTL_TOKEN: token, AUTHCTL_URL: url } = io.env;
  if (!envName && token) {
    if (!url) throw new UsageError('AUTHCTL_TOKEN also needs AUTHCTL_URL');
    return { url: serviceUrl(url), token };
  }
  const config = readConfig(io);
  const name = envName ?? config.current;
  if (!name) throw notSignedIn('You are not signed in.');
  const found = config.envs[name];
  if (!found) throw notSignedIn(`You are not signed in to ${name}.`, name);
  return { ...found, url: serviceUrl(found.url), name };
}
