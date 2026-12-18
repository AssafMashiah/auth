import { execFileSync } from 'node:child_process';

/** A place of the system for secrets. */
export interface Keychain {
  get(account: string): string | undefined;
  /** Whether it was kept. */
  set(account: string, secret: string): boolean;
  remove(account: string): void;
}

type Run = (args: string[], input?: string) => string;

const security: Run = (args, input) =>
  execFileSync('/usr/bin/security', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 60_000 });

/** The login keychain of macOS. */
export function macKeychain(service = 'authctl', run: Run = security): Keychain {
  const get = (account: string) => {
    try {
      return run(['find-generic-password', '-s', service, '-a', account, '-w']).trim() || undefined;
    } catch {
      return undefined;
    }
  };
  return {
    get,
    set(account, secret) {
      // Both go into a line that `security` reads, so neither may end its quotes.
      if (!/^[\w.:/[\] -]+$/.test(account) || !/^[\w-]+$/.test(secret)) return false;
      try {
        // On stdin, because every process of this computer can read the arguments of another one.
        run(['-i'], `add-generic-password -U -s "${service}" -a "${account}" -w "${secret}"\n`);
      } catch {
        return false;
      }
      return get(account) === secret;
    },
    remove(account) {
      try {
        run(['delete-generic-password', '-s', service, '-a', account]);
      } catch { /* It was not there. */ }
    },
  };
}
