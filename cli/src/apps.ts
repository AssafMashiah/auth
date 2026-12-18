import { basename, join } from 'node:path';
import { jsonObject, readIfThere } from './files.ts';

export interface Framework {
  name: string;
  title: string;
  /** Where the dev server answers. */
  port: number;
  /** What a variable needs in front to reach the code in the browser or on the phone. */
  prefix: string;
  envFile: string;
  /** Runs in a browser, which needs the web origin. A native app and a server do not. */
  kind: 'web' | 'native' | 'server';
  /** The package that gives it away. */
  dependency?: string;
}

/** The first one that fits wins, so the more specific ones come first. */
export const FRAMEWORKS: Framework[] = [
  { name: 'next', title: 'Next.js', port: 3000, prefix: 'NEXT_PUBLIC_', envFile: '.env.local', kind: 'web', dependency: 'next' },
  { name: 'expo', title: 'Expo', port: 8081, prefix: 'EXPO_PUBLIC_', envFile: '.env.local', kind: 'native', dependency: 'expo' },
  { name: 'vite', title: 'Vite', port: 5173, prefix: 'VITE_', envFile: '.env.local', kind: 'web', dependency: 'vite' },
  { name: 'hono', title: 'Hono', port: 3000, prefix: '', envFile: '.env', kind: 'server', dependency: 'hono' },
  { name: 'node', title: 'Node', port: 3000, prefix: '', envFile: '.env', kind: 'server' },
];

/** What kind of app is in the folder. Nothing when there is no package.json to tell. */
export function detect(cwd: string): Framework | undefined {
  const path = join(cwd, 'package.json');
  if (readIfThere(path) === undefined) return undefined;
  const { dependencies, devDependencies } = jsonObject(path);
  const has = { ...devDependencies, ...dependencies };
  return FRAMEWORKS.find(({ dependency }) => !dependency || dependency in has);
}

/** The address scheme of an Expo app, when app.json has one. */
export function scheme(cwd: string): string | undefined {
  const value = jsonObject(join(cwd, 'app.json')).expo?.scheme;
  return typeof value === 'string' ? value : undefined;
}

/** A project name the service takes, from the name of the folder. */
export const suggestedName = (cwd: string) => basename(cwd).replace(/[^a-zA-Z0-9_ -]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);

/** The file with these variables set. Lines that are there for other things stay as they are. */
export function withVariables(text: string, variables: Record<string, string>): string {
  let result = text;
  for (const [name, value] of Object.entries(variables)) {
    const line = new RegExp(`^${name}=.*$`, 'm');
    if (line.test(result)) result = result.replace(line, () => `${name}=${value}`);
    else result = `${result}${result && !result.endsWith('\n') ? '\n' : ''}${name}=${value}\n`;
  }
  return result;
}
