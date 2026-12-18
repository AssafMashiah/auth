import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProviderFactory, SmtpProvider } from '../../src/services/email/providers';

/**
 * The SMTP provider, over the real nodemailer and a real socket.
 *
 * The server below speaks just enough SMTP to take a message, so a new version of nodemailer is held to
 * what reaches the wire and not to a mock of it.
 */
interface Delivery {
  auth?: string;
  mailFrom: string;
  rcptTo: string[];
  data: string;
}

const message = {
  to: 'recipient@example.com',
  from: 'welcome@example.org',
  subject: 'Welcome',
  html: '<h1>Hello</h1>',
  text: 'Hello',
};

describe('SmtpProvider', () => {
  let server: Server;
  let port: number;
  let deliveries: Delivery[];
  let refuseRecipient: boolean;
  let refuseAuth: boolean;
  const sockets = new Set<Socket>();

  beforeEach(async () => {
    deliveries = [];
    refuseRecipient = false;
    refuseAuth = false;

    server = createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => {});

      let buffer = '';
      let inData = false;
      let current: Delivery = { mailFrom: '', rcptTo: [], data: '' };
      const reply = (line: string) => socket.write(`${line}\r\n`);
      reply('220 test ESMTP');

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        for (;;) {
          const end = buffer.indexOf(inData ? '\r\n.\r\n' : '\r\n');
          if (end === -1) return;
          const part = buffer.slice(0, end);
          buffer = buffer.slice(end + (inData ? 5 : 2));

          if (inData) {
            inData = false;
            current.data = part;
            deliveries.push(current);
            current = { mailFrom: '', rcptTo: [], data: '' };
            reply('250 accepted');
          } else if (/^EHLO/i.test(part)) {
            socket.write('250-test\r\n250 AUTH PLAIN\r\n');
          } else if (/^AUTH PLAIN /i.test(part)) {
            current.auth = Buffer.from(part.slice('AUTH PLAIN '.length), 'base64').toString('utf8');
            reply(refuseAuth ? '535 wrong credentials' : '235 signed in');
          } else if (/^MAIL FROM:/i.test(part)) {
            current.mailFrom = part.slice('MAIL FROM:'.length);
            reply('250 ok');
          } else if (/^RCPT TO:/i.test(part)) {
            current.rcptTo.push(part.slice('RCPT TO:'.length));
            reply(refuseRecipient ? '550 no such user' : '250 ok');
          } else if (/^DATA/i.test(part)) {
            inData = true;
            reply('354 go on');
          } else if (/^QUIT/i.test(part)) {
            reply('221 bye');
            socket.end();
          } else {
            reply('250 ok');
          }
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });

  const provider = (extra: Record<string, unknown> = {}) =>
    new SmtpProvider({ host: '127.0.0.1', port, ...extra });

  const fromHeader = (data: string) => /^From: (.*(?:\r\n[ \t].*)*)/m.exec(data)?.[1];

  it('is what the factory makes for smtp', () => {
    expect(ProviderFactory.create('smtp', { host: '127.0.0.1', port })).toBeInstanceOf(SmtpProvider);
  });

  it('delivers both bodies to the one recipient', async () => {
    await expect(provider().send(message)).resolves.toBeUndefined();

    expect(deliveries).toHaveLength(1);
    const [delivery] = deliveries;
    expect(delivery.mailFrom).toBe('<welcome@example.org>');
    expect(delivery.rcptTo).toEqual(['<recipient@example.com>']);
    expect(delivery.auth).toBeUndefined();
    expect(fromHeader(delivery.data)).toBe('welcome@example.org');
    expect(delivery.data).toContain('To: recipient@example.com');
    expect(delivery.data).toContain('Subject: Welcome');
    expect(delivery.data).toContain('multipart/alternative');
    expect(delivery.data).toContain('<h1>Hello</h1>');
  });

  it('signs in when it has a username', async () => {
    await provider({ username: 'mailer', password: 'test-password' }).send(message);

    expect(deliveries[0].auth).toBe('\u0000mailer\u0000test-password');
  });

  it('names the sender', async () => {
    await provider().send({ ...message, fromName: 'Example App' });

    expect(deliveries[0].mailFrom).toBe('<welcome@example.org>');
    expect(fromHeader(deliveries[0].data)).toBe('Example App <welcome@example.org>');
  });

  it.each([
    ['a quote', 'The "Best" App', '"The \\"Best\\" App" <welcome@example.org>'],
    ['a comma', 'Example, Inc.', '"Example, Inc." <welcome@example.org>'],
    ['an address', 'App" <other@example.net>, "x', '"App\\" <other@example.net>, \\"x" <welcome@example.org>'],
  ])('keeps the sender address when the name holds %s', async (_case, fromName, header) => {
    await provider().send({ ...message, fromName });

    expect(deliveries[0].mailFrom).toBe('<welcome@example.org>');
    expect(fromHeader(deliveries[0].data)?.replace(/\r\n[ \t]/g, ' ')).toBe(header);
  });

  it('fails when the server refuses the recipient', async () => {
    refuseRecipient = true;

    await expect(provider().send(message)).rejects.toThrow('550 no such user');
    expect(deliveries).toHaveLength(0);
  });

  it('fails when the server refuses the credentials', async () => {
    refuseAuth = true;

    await expect(provider({ username: 'mailer', password: 'wrong' }).send(message)).rejects.toThrow('535');
    expect(deliveries).toHaveLength(0);
  });
});
