import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { addressTokensOf } from '../../src/services/account-scrub-service';

/**
 * The matcher of the address of the account.
 *
 * The rule of the service is the rule of an address: z.string().email(). The matcher has to find
 * every address that rule accepts as a whole token, to leave every other address alone, and to
 * keep the punctuation of a sentence out of the token.
 */
describe('The matcher of the address of the account', () => {
  it('finds every address the rule of the service accepts as a whole token', () => {
    const rule = z.string().email();
    for (let code = 0x21; code < 0x7f; code++) {
      const character = String.fromCharCode(code);
      const addresses = [
        `a${character}a@example.com`,
        `member@a${character}b.example.com`,
        "o'brien@example.com",
        'member@example.com',
      ];
      for (const address of addresses) {
        if (!rule.safeParse(address).success) continue;
        expect(addressTokensOf(`the mail of ${address} was refused`), address).toEqual([address]);
      }
    }
  });

  it('keeps the punctuation of a sentence out of the token', () => {
    expect(addressTokensOf('the mail of member@example.com! was refused')).toEqual(['member@example.com']);
    expect(addressTokensOf('the mail of member@example.com? was refused')).toEqual(['member@example.com']);
    expect(addressTokensOf('the mail of member@example.com. was refused')).toEqual(['member@example.com']);
    expect(addressTokensOf('the mail of member@example.com, was refused')).toEqual(['member@example.com']);
    expect(addressTokensOf('the mail of member@example.com; was refused')).toEqual(['member@example.com']);
    expect(addressTokensOf('the mail of member@example.com: was refused')).toEqual(['member@example.com']);
    expect(addressTokensOf('the mail of member@example.com) was refused')).toEqual(['member@example.com']);
    expect(addressTokensOf('the mail of member@example.com] was refused')).toEqual(['member@example.com']);
    expect(addressTokensOf('the mail of member@example.com" was refused')).toEqual(['member@example.com']);
  });

  it('leaves the address that holds the address of the account inside alone', () => {
    expect(addressTokensOf('xmember@example.com')).toEqual(['xmember@example.com']);
    expect(addressTokensOf('the mail of xmember@example.com was refused')).toEqual(['xmember@example.com']);
  });

  it('finds an address with a letter outside ASCII', () => {
    expect(addressTokensOf('the mail of MÜLLER@EXAMPLE.COM was refused')).toEqual(['MÜLLER@EXAMPLE.COM']);
  });
});
