// Builds the public page into admin/dist/site, next to the admin, where the Worker serves it from. The logo, the pictures and the API reference come from the
// product, so there is one copy of each in the repository.
import { cpSync, readdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

/** macOS keeps a ._ companion next to every file on an external drive. They stay off the web. */
const visible = (path) => !basename(path).startsWith('.');

export function buildSite(out = join(root, 'admin/dist/site')) {
  rmSync(out, { recursive: true, force: true });
  const copy = (from, to) => cpSync(join(root, from), join(out, to), { recursive: true, filter: visible });
  for (const name of readdirSync(join(root, 'site'))) {
    if (visible(name)) copy(`site/${name}`, name);
  }
  copy('admin/public/icon.svg', 'icon.svg');
  copy('docs/images', 'images');
  // llms.txt points agents at the documentation. This is the long one, next to it.
  copy('docs/llms.md', 'llms-full.txt');
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(`Built ${buildSite()}`);
