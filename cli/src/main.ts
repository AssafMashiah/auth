#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { Writable } from 'node:stream';
import type { Io } from './io.ts';
import { macKeychain } from './keychain.ts';
import { run } from './run.ts';

/** Ask on the terminal. What is typed for a secret is not shown. Questions go to stderr, so stdout stays clean. */
async function ask(question: string, hidden = false): Promise<string> {
  // The question of a secret is written here, because nothing that the prompt itself writes is shown.
  if (hidden) process.stderr.write(question);
  const output = hidden ? new Writable({ write: (_chunk, _encoding, done) => done() }) : process.stderr;
  const terminal = createInterface({ input: process.stdin, output, terminal: true });
  try {
    return await new Promise((resolve, reject) => {
      terminal.on('close', () => reject(new Error('Stopped')));
      terminal.question(hidden ? '' : question).then(resolve, reject);
    });
  } finally {
    terminal.close();
    if (hidden) process.stderr.write('\n');
  }
}

/** Open the browser. The address is on the terminal too, so a failure here only means a click more. */
function open(url: string): void {
  const [command, ...args] =
    process.platform === 'darwin' ? ['open', url]
      : process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler', url]
        : ['xdg-open', url];
  spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

const io: Io = {
  env: process.env,
  home: homedir(),
  cwd: process.cwd(),
  keychain: process.platform === 'darwin' && process.env.AUTHCTL_KEYCHAIN !== '0' ? macKeychain() : undefined,
  interactive: Boolean(process.stdin.isTTY && process.stderr.isTTY),
  out: (value) => { process.stdout.write(value); },
  err: (value) => { process.stderr.write(value); },
  stdin: () => text(process.stdin),
  ask,
  open,
  sleep: (ms) => sleep(ms),
  fetch: (url, init) => fetch(url, init),
};

process.exitCode = await run(process.argv.slice(2), io);
