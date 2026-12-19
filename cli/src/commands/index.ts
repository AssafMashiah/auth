import type { Command } from '../command.ts';
import { account } from './account.ts';
import { api } from './api.ts';
import { check } from './check.ts';
import { email } from './email.ts';
import { projects } from './projects.ts';
import { providers } from './providers.ts';
import { setupCommands } from './setup.ts';
import { shell } from './shell.ts';
import { skill } from './skill.ts';
import { system } from './system.ts';
import { templates } from './templates.ts';
import { users } from './users.ts';

export const COMMANDS: Command[] = [
  ...setupCommands, ...account, ...check, ...projects, ...users, ...providers, ...templates, ...email, ...system, ...api, ...shell, ...skill,
];
