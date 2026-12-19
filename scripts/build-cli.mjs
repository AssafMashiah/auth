/**
 * Builds the npm package of authctl: JavaScript in place of TypeScript, with the skill next to it.
 *
 *   node scripts/build-cli.mjs                       writes cli/dist, ready for `npm publish ./cli/dist`
 *   node scripts/build-cli.mjs --formula FILE URL    prints the Homebrew formula for a package that is at URL
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'cli');
// macOS keeps a ._ companion next to every file on an external drive.
const real = (path) => !basename(path).startsWith('._');

/** @param {string} out The folder to write. What is in it is replaced. */
export function buildCli(out) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(cli, 'tsconfig.build.json'), '--outDir', join(out, 'dist')], { stdio: 'inherit' });
  cpSync(join(root, 'skills/auth-service'), join(out, 'skills/auth-service'), { recursive: true, filter: real });
  for (const name of ['README.md', 'LICENSE']) if (existsSync(join(cli, name))) cpSync(join(cli, name), join(out, name));

  // The folder in the repository is private, because it runs from TypeScript. This one is for npm.
  const { private: _private, ...own } = JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8'));
  writeFileSync(join(out, 'package.json'), `${JSON.stringify({ ...own, bin: { authctl: 'dist/main.js' }, files: ['dist', 'skills'] }, null, 2)}\n`);
}

/** @param {string} tarball @param {string} url Where the same file can be downloaded. */
export function formula(tarball, url) {
  const { description, homepage, license } = JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8'));
  return `class Authctl < Formula
  desc "${description}"
  homepage "${homepage}"
  url "${url}"
  sha256 "${createHash('sha256').update(readFileSync(tarball)).digest('hex')}"
  license "${license}"

  depends_on "node"

  def install
    system "npm", "install", *std_npm_args
    bin.install_symlink libexec.glob("bin/*")
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/authctl --version")
  end
end
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [flag, tarball, url] = process.argv.slice(2);
  if (flag === '--formula' && tarball && url) process.stdout.write(formula(tarball, url));
  else if (flag) throw new Error('Usage: build-cli.mjs [--formula FILE URL]');
  else buildCli(join(cli, 'dist'));
}
