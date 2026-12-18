import { describe, expect, it } from 'vitest';
import { answerUrl, pendingCliLogin, readCliRequest, rememberCliLogin, forgetCliLogin } from '../../admin/src/lib/cli-login';

const CHALLENGE = 'c'.repeat(43);
const search = (change: Record<string, string | undefined> = {}) =>
  `?${new URLSearchParams(Object.entries({
    name: 'authctl on laptop', scope: 'write', days: '90', challenge: CHALLENGE, state: 's', port: '50123', ...change,
  }).filter((entry): entry is [string, string] => entry[1] !== undefined))}`;

function storage() {
  const kept = new Map<string, string>();
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => { kept.set(key, value); },
    removeItem: (key: string) => { kept.delete(key); },
  };
}

describe('the request of the CLI', () => {
  it('is read from the address', () => {
    expect(readCliRequest(search({ project: 'app_one' }))).toEqual({
      name: 'authctl on laptop', scope: 'write', expiresInDays: 90, challenge: CHALLENGE, state: 's', port: 50123, projectId: 'app_one',
    });
    expect(readCliRequest(search({ port: undefined }))).toMatchObject({ port: undefined, projectId: undefined });
  });

  it.each([
    { name: '' }, { scope: 'admin' }, { days: '0' }, { days: '366' }, { days: 'x' }, { challenge: 'short' },
    { port: '80' }, { port: '65536' }, { port: '1@evil.example' }, { state: undefined },
  ])('is refused when a part is wrong: %j', (change) => {
    expect(readCliRequest(search(change))).toBeNull();
  });

  it('is answered on this computer and nowhere else', () => {
    const request = readCliRequest(search())!;
    expect(answerUrl(request, { code: 'a b' })).toBe('http://127.0.0.1:50123/?code=a+b&state=s');
    expect(answerUrl(request, { error: 'denied' })).toBe('http://127.0.0.1:50123/?error=denied&state=s');
    expect(answerUrl({ ...request, port: undefined }, { code: 'x' })).toBeNull();
  });
});

describe('signing in on the way to the approval', () => {
  it('comes back to the request, until it is answered', () => {
    const kept = storage();
    expect(pendingCliLogin(kept, 0)).toBeNull();
    rememberCliLogin(search(), kept, 0);
    expect(pendingCliLogin(kept, 1000)).toBe(`/cli${search()}`);
    expect(pendingCliLogin(kept, 1000)).toBe(`/cli${search()}`);
    forgetCliLogin(kept);
    expect(pendingCliLogin(kept, 1000)).toBeNull();
  });

  it('forgets a request that the CLI no longer waits for', () => {
    const kept = storage();
    rememberCliLogin(search(), kept, 0);
    expect(pendingCliLogin(kept, 11 * 60_000)).toBeNull();
  });
});
