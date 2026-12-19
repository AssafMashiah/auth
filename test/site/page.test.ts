import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COMMANDS } from '../../cli/src/commands/index';
import { buildSite } from '../../scripts/build-site.mjs';
import { ROUTE_TOOLS } from '../../src/mcp/tools';
import { contrast, theme } from '../helpers/contrast';

const root = fileURLToPath(new URL('../../', import.meta.url));
const repository = 'https://github.com/AssafMashiah/auth';
let out: string;
let html: string;

/** Every value of an attribute on the page. */
const values = (name: string) => [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, 'g'))].map((match) => match[1]);

beforeAll(() => {
  out = join(mkdtempSync(join(tmpdir(), 'auth-site-')), 'dist');
  mkdirSync(out);
  writeFileSync(join(out, 'old.txt'), 'from an earlier build');
  buildSite(out);
  html = readFileSync(join(out, 'index.html'), 'utf8');
});

afterAll(() => rmSync(join(out, '..'), { recursive: true, force: true }));

describe('build:site', () => {
  it('takes the logo and the pictures from the product', () => {
    const same = (built: string, source: string) =>
      expect(readFileSync(join(out, built)).equals(readFileSync(join(root, source))), built).toBe(true);
    same('icon.svg', 'admin/public/icon.svg');
    same('images/project-light.png', 'docs/images/project-light.png');
  });

  it('leaves out what does not belong on the web', () => {
    const files = readdirSync(out, { recursive: true }).map(String);
    expect(files.filter((file) => /(^|\/)\./.test(file))).toEqual([]);
    expect(files).not.toContain('old.txt');
  });
});

describe('the public page', () => {
  it('has a title, a description and one main heading', () => {
    expect(html).toMatch(/<html lang="en"/);
    expect(html).toMatch(/<title>[^<]{10,70}<\/title>/);
    expect(html).toMatch(/<meta name="description" content="[^"]{50,170}"/);
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
  });

  it('links only to files and sections that exist', () => {
    const ids = values('id');
    expect(new Set(ids).size).toBe(ids.length);
    const links = [...values('href'), ...values('src'), ...values('srcset')];
    expect(links.length).toBeGreaterThan(10);
    for (const link of links.filter((each) => !each.startsWith('https://'))) {
      if (link.startsWith('#')) expect(ids, link).toContain(link.slice(1));
      else {
        // GitHub Pages serves the page from /auth/, so a path from the root would miss.
        expect(link.startsWith('/'), link).toBe(false);
        expect(existsSync(join(out, link)), link).toBe(true);
      }
    }
  });

  it('links only to files of the repository that exist', () => {
    const paths = values('href').filter((href) => href.startsWith(`${repository}/blob/main/`));
    expect(paths.length).toBeGreaterThan(2);
    for (const path of paths) expect(existsSync(join(root, path.slice(`${repository}/blob/main/`.length))), path).toBe(true);
  });

  it('loads nothing from another address', () => {
    const loaded = [...values('src'), ...values('srcset'), ...[...html.matchAll(/<link rel="(?!canonical)[^>]*href="([^"]*)"/g)].map((match) => match[1])];
    for (const each of loaded) expect(each).not.toMatch(/^(https?:)?\/\//);
    const css = readFileSync(join(out, 'style.css'), 'utf8');
    expect(css).not.toMatch(/@import|url\(/);
    for (const script of ['demo.js', 'tokens.js', 'ribbon.js']) {
      expect(readFileSync(join(out, script), 'utf8')).not.toMatch(/\bfetch\(|XMLHttpRequest|sendBeacon|https?:\/\//);
    }
  });

  it('describes every picture and keeps its room', () => {
    const pictures = html.match(/<img\b[^>]*>/g) ?? [];
    expect(pictures.length).toBeGreaterThan(1);
    for (const picture of pictures) expect(picture).toMatch(/(?=.*\salt=")(?=.*\swidth="\d+")(?=.*\sheight="\d+")/s);
  });

  it('keeps the live service to itself', () => {
    expect(html).not.toContain('buildingis');
  });

  it('shows how to install the command line and the skill', () => {
    for (const step of ['git clone https://github.com/AssafMashiah/auth.git', 'npm install -g ./auth/cli', 'authctl login --url', 'authctl skill add']) {
      expect(html).toContain(step);
    }
  });

  it('names only commands and flags that authctl has', () => {
    const lines = [...html.matchAll(/<code>(?:<b>\$ )?(authctl [^<]+)/g)].flatMap((match) => match[1].split('\n'));
    expect(lines.length).toBeGreaterThan(3);
    for (const line of lines) {
      const command = COMMANDS.find(({ name }) => `${line} `.startsWith(`authctl ${name} `));
      expect(command, line).toBeDefined();
      for (const [, flag] of line.matchAll(/ --([\w-]+)/g)) expect(Object.keys(command!.flags ?? {}), line).toContain(flag);
    }
  });

  it('says that an import from Supabase leaves the passwords behind', () => {
    expect(html).toMatch(/Supabase[\s\S]{0,200}Passwords stay behind/);
  });

  it('claims no way to sign in that the service lacks', () => {
    const paths = ROUTE_TOOLS.map((tool) => tool.path).join(' ');
    // When one of these gets a route, this test says that the page may mention it.
    expect(paths).not.toMatch(/magic|otp|mfa|passkey|saml/i);
    expect(html).not.toMatch(/magic link|one-time code/i);
  });

  it('follows the writing style', () => {
    const text = html.replace(/<(script|style|pre|code)\b[\s\S]*?<\/\1>/g, '').replace(/<[^>]*>/g, ' ');
    expect(text).not.toMatch(/[—–!]|&[mn]dash;| -- /);
  });
});

describe('llms.txt', () => {
  const raw = 'https://raw.githubusercontent.com/AssafMashiah/auth/main/';
  let text: string;
  beforeAll(() => { text = readFileSync(join(out, 'llms.txt'), 'utf8'); });

  it('has a title, a summary and sections of links', () => {
    expect(text).toMatch(/^# .+\n\n> .+\n/);
    expect(text.match(/^# /gm)).toHaveLength(1);
    expect(text.match(/^## /gm)!.length).toBeGreaterThan(1);
  });

  it('links to plain text that exists', () => {
    const links = [...text.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1]);
    for (const path of ['docs/llms.md', 'skills/auth-service/SKILL.md', 'cli/README.md', 'docs/MCP.md']) expect(links).toContain(raw + path);
    const page = 'https://assafmashiah.github.io/auth/';
    for (const link of links) {
      const file = link.startsWith(raw) ? join(root, link.slice(raw.length)) : join(out, link.slice(page.length));
      expect(link.startsWith(raw) || link.startsWith(page), link).toBe(true);
      expect(existsSync(file), link).toBe(true);
    }
  });

  it('comes with the whole API reference, as it is in the repository', () => {
    expect(readFileSync(join(out, 'llms-full.txt'), 'utf8')).toBe(readFileSync(join(root, 'docs/llms.md'), 'utf8'));
  });

  it('is linked from the page', () => expect(values('href')).toContain('llms.txt'));
});

describe('the colours of the page', () => {
  const colours = theme(readFileSync(join(root, 'site/style.css'), 'utf8'), ':root');

  it.each([
    ['page', ['ink', 'muted', 'indigo', 'ok']],
    ['tint', ['ink', 'muted', 'indigo', 'ok']],
    ['night', ['on-night', 'on-night-soft', 'on-night-link']],
    ['indigo', ['page']],
  ])('has readable text on %s (WCAG AA)', (surface, texts) => {
    for (const text of texts) expect(contrast(colours[text], colours[surface]), text).toBeGreaterThanOrEqual(4.5);
  });

  it('shows the dot of the logo clearly on white', () => {
    expect(contrast(colours.dot, colours.page)).toBeGreaterThanOrEqual(3);
  });
});

describe('the deploy of the page', () => {
  const workflow = readFileSync(join(root, '.github/workflows/site.yml'), 'utf8');

  it('runs when anything on the page changes', () => {
    for (const path of ['site/**', 'scripts/build-site.mjs', 'admin/public/icon.svg', 'docs/images/**', 'docs/llms.md']) {
      expect(workflow).toContain(`- ${path}`);
    }
    expect(workflow).toMatch(/branches: \[main\]/);
  });

  it('may publish the page and change nothing in the repository', () => {
    expect(workflow).toMatch(/contents: read/);
    expect(workflow).toMatch(/pages: write/);
    expect(workflow).not.toMatch(/contents: write/);
  });
});
