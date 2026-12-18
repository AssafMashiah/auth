import type { Keychain } from './keychain.ts';

/** Everything the CLI touches outside itself, so that a test can stand in for the terminal. */
export interface Io {
  env: Record<string, string | undefined>;
  home: string;
  /** The folder the command runs in. */
  cwd: string;
  /** Where the system keeps secrets, if it has such a place. A file holds the token otherwise. */
  keychain?: Keychain;
  /** Whether somebody is there to answer a question. */
  interactive: boolean;
  out(text: string): void;
  err(text: string): void;
  stdin(): Promise<string>;
  ask(question: string, hidden?: boolean): Promise<string>;
  open(url: string): void;
  /** Wait between two looks at something that changes. */
  sleep(ms: number): Promise<void>;
  fetch(url: string, init?: RequestInit): Promise<Response>;
}
