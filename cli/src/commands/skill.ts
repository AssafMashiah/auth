import { existsSync, readFileSync, readdirSync, rmSync, rmdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command, Context, FlagSpec } from '../command.ts';
import { UsageError } from '../errors.ts';
import { readIfThere, write } from '../files.ts';

const NAME = 'auth-service';
/** The npm package brings the skill along. In the repository it is next to the CLI. */
const SOURCE = ['../../skills', '../../../skills'].map((skills) => fileURLToPath(new URL(`${skills}/${NAME}/`, import.meta.url)))
  .find((path) => existsSync(path))!;

function filesOfTheSkill(): string[] {
  return (readdirSync(SOURCE, { recursive: true }) as string[]).filter((name) => /\.(md|ts)$/.test(name) && !/(^|[\\/])\._/.test(name)).sort();
}

const WHERE: Record<string, FlagSpec> = {
  here: { help: 'In the app of this folder, so that everybody who works on it has the skill' },
  dir: { value: 'PATH', help: 'In the skills folder of another agent' },
};

function target(context: Context): string {
  const dir = context.text('dir');
  if (dir && context.on('here')) throw new UsageError('Give --here or --dir, not both');
  const skills = dir ? resolve(context.io.cwd, dir) : join(context.on('here') ? context.io.cwd : context.io.home, '.claude/skills');
  return join(skills, NAME);
}

export const skillPath = (home: string) => join(home, '.claude/skills', NAME, 'SKILL.md');

const add: Command = {
  name: 'skill add',
  summary: 'Teach your coding agent to add sign-in to any app with this service',
  details: `It copies the skill into ~/.claude/skills, where Claude Code finds it in every project. Run it again after an
update of authctl: it replaces the files of the skill.`,
  flags: WHERE,
  async run(context) {
    const path = target(context);
    const changed = filesOfTheSkill().filter((name) => readIfThere(join(path, name)) !== readFileSync(join(SOURCE, name), 'utf8'));
    if (!context.dryRun) for (const name of changed) write(join(path, name), readFileSync(join(SOURCE, name), 'utf8'));
    context.print({ path, changed, ...(context.dryRun && { dryRun: true }) }, changed.length === 0 ? `The skill in ${path} is up to date.`
      : `${context.dryRun ? 'Would write' : 'Wrote'} the skill to ${path}.
Start a new session of your agent in any app, and ask it to add sign-in.`);
  },
};

const remove: Command = {
  name: 'skill remove',
  summary: 'Take the skill away again',
  flags: WHERE,
  async run(context) {
    const path = target(context);
    const removed = filesOfTheSkill().filter((name) => readIfThere(join(path, name)) !== undefined);
    if (!context.dryRun) {
      for (const name of removed) rmSync(join(path, name));
      // A folder goes only when it is empty. Anything else in it belongs to somebody.
      for (const folder of [...new Set(removed.map((name) => dirname(join(path, name))))].sort((a, b) => b.length - a.length)) {
        try {
          rmdirSync(folder);
        } catch { /* Not empty. */ }
      }
    }
    context.print({ path, removed, ...(context.dryRun && { dryRun: true }) }, removed.length === 0 ? `The skill is not in ${path}.`
      : `${context.dryRun ? 'Would take' : 'Took'} the skill out of ${path}.`);
  },
};

export const skill = [add, remove];
