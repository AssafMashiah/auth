import type { Command } from '../command.ts';
import { account } from './account.ts';
import { email } from './email.ts';
import { projects } from './projects.ts';
import { providers } from './providers.ts';
import { system } from './system.ts';
import { templates } from './templates.ts';
import { users } from './users.ts';

export const COMMANDS: Command[] = [...account, ...projects, ...users, ...providers, ...templates, ...email, ...system];
