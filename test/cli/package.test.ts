import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildCli, formula } from '../../scripts/build-cli.mjs';

const root = join(import.meta.dirname, '../..');
const own = JSON.parse(readFileSync(join(root, 'cli/package.json'), 'utf8'));

describe('the npm package of authctl', () => {
  let dir: string;
  let tarball: string;
  let files: string[];
  let installed: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'authctl-package-'));
    buildCli(join(dir, 'build'));
    const [packed] = JSON.parse(execFileSync('npm', ['pack', join(dir, 'build'), '--json', '--pack-destination', dir], { encoding: 'utf8' }));
    tarball = join(dir, packed.filename);
    files = packed.files.map((file: { path: string }) => file.path);
    // Node refuses TypeScript inside node_modules, so the package runs from there as it does after an install.
    installed = join(dir, 'app/node_modules/authctl');
    mkdirSync(installed, { recursive: true });
    execFileSync('tar', ['-xzf', tarball, '-C', installed, '--strip-components=1']);
  }, 60_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const authctl = (...args: string[]) => execFileSync(process.execPath, [join(installed, 'dist/main.js'), ...args],
    { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, AUTHCTL_KEYCHAIN: '0' }, cwd: dir });

  it('runs from node_modules', () => {
    expect(authctl('--version')).toBe(`${own.version}\n`);
    expect(authctl('--help')).toContain('skill add');
  });

  it('brings the skill', () => {
    authctl('skill', 'add', '--dir', 'skills');
    for (const name of ['SKILL.md', 'assets/auth-server.ts', 'references/server-apps.md']) {
      expect(readFileSync(join(dir, 'skills/auth-service', name), 'utf8')).toBe(readFileSync(join(root, 'skills/auth-service', name), 'utf8'));
    }
  });

  it('holds what the command needs and nothing else', () => {
    for (const name of files) expect(name).toMatch(/^(package\.json|README\.md|LICENSE|dist\/[\w/-]+\.js|skills\/auth-service\/[\w./-]+\.(md|ts))$/);
    expect(files.filter((name) => /(^|\/)\._/.test(name))).toEqual([]);
    expect(files).toContain('README.md');
    expect(files).toContain('LICENSE');
  });

  it('can be published, and needs nothing from npm', () => {
    const published = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
    expect(published).toMatchObject({ name: 'authctl', version: own.version, license: 'MIT', bin: { authctl: 'dist/main.js' }, engines: own.engines });
    expect(published.private).toBeUndefined();
    expect(published.dependencies ?? {}).toEqual({});
    expect(published.scripts).toBeUndefined();
    // The folder in the repository is for a clone. Nobody can publish its TypeScript by mistake.
    expect(own.private).toBe(true);
    expect(existsSync(join(root, 'cli', own.bin.authctl))).toBe(true);
  });

  it('has a Homebrew formula for the same file', () => {
    const text = formula(tarball, 'https://example.com/authctl-9.9.9.tgz');
    const sum = execFileSync('shasum', ['-a', '256', tarball], { encoding: 'utf8' }).split(' ')[0];
    expect(text).toContain('class Authctl < Formula');
    expect(text).toContain('url "https://example.com/authctl-9.9.9.tgz"');
    expect(text).toContain(`sha256 "${sum}"`);
    expect(text).toContain('depends_on "node"');
    expect(text).toContain('license "MIT"');
  });
});
