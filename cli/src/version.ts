import { readFileSync } from 'node:fs';

/** package.json is one folder up, in the repository and in the npm package. */
export const version = (): string => JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
