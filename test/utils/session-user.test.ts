import { expect, it } from 'vitest';
import { sessionUser } from '../../src/utils/session-user';

it.each([[1,true],[0,false],[true,true],[false,false]] as const)('normalizes the verification flag %s', (emailVerified, expected) => {
  const user = { id: 'a', email: 'a@example.com', displayName: 'Ada', emailVerified, passwordHash: 'private' };
  expect(sessionUser(user)).toEqual({id: 'a', email: user.email, displayName: 'Ada', emailVerified: expected});
});
