import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cliFixture, type CliFixture } from '../helpers/cli';

describe('authctl skill', () => {
  let f: CliFixture;
  beforeEach(async () => { f = await cliFixture(); });
  afterEach(() => f.close());

  const ours = readFileSync(join(import.meta.dirname, '../../skills/auth-service/SKILL.md'), 'utf8');

  it('installs for every app of this user, without a sign-in', async () => {
    const result = await f.cli(['skill', 'add', '--json']);
    expect(result.err).toBe('');
    const path = join(f.home, '.claude/skills/auth-service');
    expect(result.json).toMatchObject({ path });
    expect(readFileSync(join(path, 'SKILL.md'), 'utf8')).toBe(ours);
    expect(existsSync(join(path, 'assets/auth-server.ts'))).toBe(true);
    expect((await f.cli(['skill', 'add', '--json'])).json.changed).toEqual([]);
    expect(f.calls).toEqual([]);
  });

  it('installs into this app, or into the folder of another agent', async () => {
    await f.cli(['skill', 'add', '--here']);
    expect(existsSync(join(f.app, '.claude/skills/auth-service/SKILL.md'))).toBe(true);
    await f.cli(['skill', 'add', '--dir', 'agents/skills']);
    expect(existsSync(join(f.app, 'agents/skills/auth-service/SKILL.md'))).toBe(true);
    expect((await f.cli(['skill', 'add', '--here', '--dir', 'x'])).code).toBe(2);
  });

  it('brings an older copy up to date, and shows it first with --dry-run', async () => {
    const path = join(f.home, '.claude/skills/auth-service');
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'SKILL.md'), 'old');
    const dry = await f.cli(['skill', 'add', '--dry-run', '--json']);
    expect(dry.json).toMatchObject({ dryRun: true });
    expect(dry.json.changed).toContain('SKILL.md');
    expect(readFileSync(join(path, 'SKILL.md'), 'utf8')).toBe('old');
    await f.cli(['skill', 'add']);
    expect(readFileSync(join(path, 'SKILL.md'), 'utf8')).toBe(ours);
  });

  it('removes its own files and keeps the ones of somebody else', async () => {
    const path = join(f.home, '.claude/skills/auth-service');
    await f.cli(['skill', 'add']);
    writeFileSync(join(path, 'notes.md'), 'mine');
    expect((await f.cli(['skill', 'remove', '--json'])).json.removed).toContain('SKILL.md');
    expect(existsSync(join(path, 'SKILL.md'))).toBe(false);
    expect(readFileSync(join(path, 'notes.md'), 'utf8')).toBe('mine');
    await f.cli(['skill', 'add']);
    const { rmSync } = await import('node:fs');
    rmSync(join(path, 'notes.md'));
    await f.cli(['skill', 'remove']);
    expect(existsSync(path)).toBe(false);
    expect((await f.cli(['skill', 'remove', '--json'])).json.removed).toEqual([]);
  });
});
