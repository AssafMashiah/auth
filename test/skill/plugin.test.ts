import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '../..');
const json = (path: string) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));

describe('The Claude Code plugin', () => {
  it('is listed in the marketplace of this repository under its own name', () => {
    const { plugins } = json('.claude-plugin/marketplace.json');
    expect(plugins).toHaveLength(1);
    expect(plugins[0].source).toBe('./skills');
    expect(plugins[0].name).toBe(json('skills/.claude-plugin/plugin.json').name);
  });

  it('loads the skill from its own folder', () => {
    expect(json('skills/.claude-plugin/plugin.json').skills).toEqual(['./']);
    expect(existsSync(join(ROOT, 'skills/auth-service/SKILL.md'))).toBe(true);
  });

  it('has the version of authctl, so that a release reaches the people who installed it', () => {
    expect(json('skills/.claude-plugin/plugin.json').version).toBe(json('cli/package.json').version);
  });

  it('has the license and the readme that a plugin directory asks for', () => {
    expect(json('skills/.claude-plugin/plugin.json').license).toBe('MIT');
    expect(existsSync(join(ROOT, 'skills/LICENSE'))).toBe(true);
    const words = readFileSync(join(ROOT, 'skills/README.md'), 'utf8').replace(/```[\s\S]*?```/g, '').split(/\s+/);
    expect(words.length).toBeGreaterThan(40);
  });

  it('has the square icon that a plugin directory shows', () => {
    const icon = readFileSync(join(ROOT, 'skills/.claude-plugin/icon.png'));
    // A PNG holds its width and height at bytes 16 and 20.
    const [width, height] = [icon.readUInt32BE(16), icon.readUInt32BE(20)];
    expect(width).toBe(height);
    expect(width).toBeGreaterThanOrEqual(512);
    expect(width).toBeLessThanOrEqual(2048);
    expect(icon.length).toBeLessThan(2 * 1024 * 1024);
  });
});
