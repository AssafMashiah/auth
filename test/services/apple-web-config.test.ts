import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { appleAudiences } from '../../src/services/apple-service';
import type { Env } from '../../src/types';

it('accepts the linked Apple web and native clients only for Sharp Thought', () => {
  const config = readFileSync('wrangler.toml', 'utf8');
  const APPLE_AUDIENCES = config.match(/^APPLE_AUDIENCES\s*=\s*'([^']+)'/m)?.[1];
  const env = { APPLE_AUDIENCES } as Env;
  expect(appleAudiences(env, 'marginalia')).toEqual(['app.sharpthought.journal', 'app.sharpthought.journal.web']);
  expect(appleAudiences(env, 'calisthenics_care')).toEqual(['app.sharpthought.health']);
});
