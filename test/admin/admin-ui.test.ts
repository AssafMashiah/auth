import { describe, expect, it } from 'vitest';
import { EVENT_TYPES, allowed, roleOnProjects, changedFields, humanize, initials, landingPath, lines, matchProjects, projectPath, storedTime } from '../../admin/src/lib/ui-logic';
import { INITIAL_SCHEMA } from '../../src/utils/setup';

const projects = [
  { id: 'a1', name: 'Journal', description: 'Writing app' },
  { id: 'b2', name: 'Care', description: null },
];

describe('project navigation', () => {
  it('opens the first project by default', () => {
    expect(landingPath(projects)).toBe('/dashboard/projects/a1');
  });

  it('has nowhere to open when there is no project', () => {
    expect(landingPath([])).toBeNull();
  });

  it('gives every tab except the first its own address', () => {
    expect(projectPath('a1')).toBe('/dashboard/projects/a1');
    expect(projectPath('a1', 'overview')).toBe('/dashboard/projects/a1');
    expect(projectPath('a1', 'users')).toBe('/dashboard/projects/a1/users');
  });

  it('finds projects by name or description, whatever the case', () => {
    expect(matchProjects(projects, ' CARE ').map((p) => p.id)).toEqual(['b2']);
    expect(matchProjects(projects, 'writing').map((p) => p.id)).toEqual(['a1']);
    expect(matchProjects(projects, '')).toHaveLength(2);
  });
});

describe('an admin of a tenant', () => {
  const tenant = { id: 'acme', name: 'Acme', maxProjects: 3 };

  it('is in charge of the projects they see', () => {
    expect(allowed(roleOnProjects({ role: 'admin', tenant }), 'super_admin')).toBe(true);
    expect(allowed(roleOnProjects({ role: 'viewer', tenant }), 'admin')).toBe(false);
  });

  it('changes nothing for an admin of the service', () => {
    expect(roleOnProjects({ role: 'admin', tenant: null })).toBe('admin');
    expect(roleOnProjects({ role: 'super_admin' })).toBe('super_admin');
    expect(roleOnProjects({})).toBeUndefined();
  });
});

describe('allowed', () => {
  it('lets a higher role do what a lower one may', () => {
    expect(allowed('super_admin', 'admin')).toBe(true);
    expect(allowed('admin', 'admin')).toBe(true);
    expect(allowed('viewer', 'admin')).toBe(false);
    expect(allowed('admin', 'super_admin')).toBe(false);
  });

  it('asks for nothing where no role is needed', () => {
    expect(allowed('viewer')).toBe(true);
  });

  it('hides nothing from a session that does not say its role, because the API decides', () => {
    expect(allowed(undefined, 'super_admin')).toBe(true);
  });
});

describe('changedFields', () => {
  it('sends only what was edited, so a save never overwrites a field nobody touched', () => {
    const before = { displayName: 'Dana', emailVerified: true, status: 'active' };
    expect(changedFields(before, { ...before, status: 'suspended' })).toEqual({ status: 'suspended' });
    expect(changedFields(before, { ...before })).toEqual({});
  });

  it('compares lists by their content', () => {
    expect(changedFields({ urls: ['a', 'b'] }, { urls: ['a', 'b'] })).toEqual({});
    expect(changedFields({ urls: ['a', 'b'] }, { urls: ['a'] })).toEqual({ urls: ['a'] });
  });

  it('keeps null, which clears a field', () => {
    expect(changedFields<{ siteUrl: string | null }>({ siteUrl: 'https://a.test' }, { siteUrl: null })).toEqual({ siteUrl: null });
  });
});

describe('labels', () => {
  it('turns stored names into words', () => {
    expect(humanize('password_reset')).toBe('Password reset');
    expect(humanize('email_confirmation_failed')).toBe('Email confirmation failed');
    expect(humanize('oauth_linked')).toBe('OAuth linked');
    expect(humanize('otp')).toBe('One-time code');
    expect(humanize('')).toBe('');
  });

  it('makes initials in any script', () => {
    expect(initials('Dana Levi Cohen')).toBe('DL');
    expect(initials('דנה לוי')).toBe('דל');
    expect(initials('')).toBe('?');
  });

  it('reads one value per line and drops the empty ones', () => {
    expect(lines(' https://a.test \n\nhttps://b.test\n')).toEqual(['https://a.test', 'https://b.test']);
  });
});

describe('storedTime', () => {
  it('reads the time of the database as UTC, which is what it stores', () => {
    expect(storedTime('2026-12-17 20:03:40').toISOString()).toBe('2026-12-17T20:03:40.000Z');
  });

  it('reads a full timestamp as it is', () => {
    expect(storedTime('2026-12-17T20:03:40.123Z').toISOString()).toBe('2026-12-17T20:03:40.123Z');
  });
});

describe('audit log filter', () => {
  it('offers only event types that the database stores', () => {
    const stored = INITIAL_SCHEMA.match(/event_type IN \(([^)]+)\)/)![1].match(/'([a-z_]+)'/g)!.map((s) => s.slice(1, -1));
    expect(EVENT_TYPES.filter((type) => !stored.includes(type))).toEqual([]);
    expect(stored.filter((type) => !(EVENT_TYPES as readonly string[]).includes(type))).toEqual([]);
  });
});
