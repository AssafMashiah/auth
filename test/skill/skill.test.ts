import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMMANDS } from '../../cli/src/commands/index.ts';
import { GLOBAL_FLAGS } from '../../cli/src/command.ts';
import { ROUTE_TOOLS, ROUTES_WITHOUT_TOOL } from '../../src/mcp/tools';

const ROOT = join(import.meta.dirname, '../../skills/auth-service');
const files = (readdirSync(ROOT, { recursive: true }) as string[]).filter((name) => /\.(md|ts)$/.test(name) && !name.includes('._'));
const read = (name: string) => readFileSync(join(ROOT, name), 'utf8');
const pages = files.filter((name) => name.endsWith('.md'));

/** Every authctl command in the text, from code blocks and from the sentences. */
function commandsIn(text: string): string[] {
  const blocks = [...text.matchAll(/```(?:bash|text)\n([\s\S]*?)```/g)].flatMap(([, block]) => block.replace(/\\\n\s*/g, ' ').split('\n'));
  const inline = [...text.replace(/```[\s\S]*?```/g, '').matchAll(/`([^`]+)`/g)].map(([, code]) => code);
  return [...blocks, ...inline].map((line) => line.trim()).filter((line) => line.startsWith('authctl '));
}

describe('The skill', () => {
  it('has a name and a description that an agent can load', () => {
    const [, head] = /^---\n([\s\S]*?)\n---\n/.exec(read('SKILL.md'))!;
    expect(head).toMatch(/^name: auth-service$/m);
    const description = /^description: (.+)$/m.exec(head)![1];
    expect(description.length).toBeGreaterThan(100);
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(description).not.toMatch(/[<>]|: /);
    expect(read('SKILL.md').split('\n').length).toBeLessThan(250);
  });

  it('names only files that it has', () => {
    for (const page of pages) {
      for (const [, name] of read(page).matchAll(/\b((?:assets|references)\/[\w.-]+)/g)) expect(existsSync(join(ROOT, name)), `${page}: ${name}`).toBe(true);
    }
    for (const name of files.filter((each) => each !== 'SKILL.md')) expect(read('SKILL.md'), name).toContain(name);
  });

  it('shows only commands and flags that authctl has', () => {
    const lines = pages.flatMap((page) => commandsIn(read(page)));
    expect(lines.length).toBeGreaterThan(15);
    for (const line of lines) {
      const words = line.split(' < ')[0].replace(/'[^']*'|"[^"]*"/g, 'X').split(/\s+/).slice(1);
      const command = COMMANDS.find(({ name, aliases }) => [name, ...(aliases ?? [])].some((each) => `${words.join(' ')} `.startsWith(`${each} `)));
      if (words[0].startsWith('--')) continue;
      expect(command, line).toBeDefined();
      for (const flag of words.filter((word) => word.startsWith('--'))) {
        expect({ ...command!.flags, ...GLOBAL_FLAGS }, line).toHaveProperty([flag.slice(2).split('=')[0]]);
      }
    }
  });

  it('installs authctl from npm', () => {
    expect(read('SKILL.md')).toMatch(/^npm install -g authctl$/m);
  });

  it('has the agent install authctl, not the person', () => {
    expect(read('SKILL.md')).not.toMatch(/ask (?:the person|them) to install/i);
  });

  it('gives the address of the service at the first login', () => {
    const logins = commandsIn(read('SKILL.md')).filter((line) => line.startsWith('authctl login'));
    expect(logins.length).toBeGreaterThan(0);
    expect(logins[0]).toContain('--url');
  });

  it('calls only routes that the service has', () => {
    const known = [...ROUTE_TOOLS, ...ROUTES_WITHOUT_TOOL].map(({ method, path }) => `${method} ${path.replace('/api/auth/:projectId', '').replace(/:\w+/g, '*')}`);
    for (const name of files) {
      for (const [, method, path] of read(name).matchAll(/\b(GET|POST|PUT|PATCH|DELETE)`? `?(\/(?:me|login|register|refresh|logout|google|apple|forgot|reset|confirm|account|oauth)[\w/:{}-]*)/g)) {
        expect(known, `${name}: ${method} ${path}`).toContain(`${method} ${path.replace(/:\w+|\{\w+\}/g, '*')}`);
      }
    }
  });

  it('carries nothing that belongs to one deployment', () => {
    for (const name of files) expect(read(name), name).not.toMatch(/buildingis|sharpthought|calisthenics|aat_[a-z0-9]{8}/i);
  });
});
