import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { URL_, cliFixture, type CliFixture } from '../helpers/cli';

/** A person at the terminal who gives these answers, one after the other. */
function person(...answers: string[]) {
  const questions: string[] = [];
  return {
    questions,
    options: {
      interactive: true,
      ask: async (question: string) => {
        questions.push(question);
        if (answers.length === 0) throw new Error(`No answer left for: ${question}`);
        return answers.shift()!;
      },
    },
  };
}

describe('authctl asks for what is missing', () => {
  let f: CliFixture;
  beforeEach(async () => { f = await cliFixture(); f.shell.AUTHCTL_TOKEN = await f.token(); });
  afterEach(() => f.close());

  it('lets a person pick the project by number, id or name', async () => {
    for (const answer of ['2', 'app_two', 'app-two']) {
      const { options, questions } = person(answer);
      const result = await f.cli(['projects', 'get', '--json'], options);
      expect(result.json.id, answer).toBe('app_two');
      expect(result.err).toMatch(/1 +app-one.*\n.*2 +app-two/);
      expect(questions).toHaveLength(1);
    }
  });

  it('asks again after an answer that is none of them, and gives up after three', async () => {
    const second = person('9', 'app_one');
    expect((await f.cli(['projects', 'get', '--json'], second.options)).json.id).toBe('app_one');
    const never = person('9', 'x', '');
    expect((await f.cli(['projects', 'get'], never.options)).code).toBe(2);
  });

  it('asks for the project first, then for the user', async () => {
    await f.cli(['users', 'create', '--project', 'app_one', '--email', 'dana@example.com']);
    const { options, questions } = person('1', 'dana@example.com');
    const result = await f.cli(['users', 'suspend', '--json'], options);
    expect(result.json.status).toBe('suspended');
    expect(questions[0]).toMatch(/project/i);
    expect(questions[1]).toMatch(/user/i);
  });

  it('asks for a required flag and for a template type', async () => {
    expect((await f.cli(['projects', 'create', '--json'], person('my-app').options)).json.id).toBe('my_app');
    expect((await f.cli(['templates', 'get', '--json'], person('welcome').options)).json.type).toBe('welcome');
  });

  it('asks for the client id and the hidden secret of a new provider', async () => {
    const { options } = person('google', 'the-client-id', 'the-secret');
    const result = await f.cli(['providers', 'set', '--project', 'app_one', '--json'], options);
    expect(result.json).toMatchObject({ providerName: 'google', clientId: 'the-client-id' });
  });

  it.each([
    [['--no-input'], {}],
    [['--agent'], {}],
    [[], { CI: 'true' }],
    [[], { CLAUDECODE: '1' }],
  ])('names the flag and asks nothing with %j %j', async (flags, env) => {
    Object.assign(f.shell, env);
    const { options, questions } = person('1');
    const result = await f.cli(['users', 'list', ...flags], options);
    expect(result.code).toBe(2);
    expect(result.err).toContain('--project');
    expect(questions).toEqual([]);
  });

  it('answers an agent in JSON, errors too, unless it is told not to', async () => {
    f.shell.CLAUDECODE = '1';
    expect((await f.cli(['projects', 'list'])).json).toHaveLength(2);
    expect(JSON.parse((await f.cli(['projects', 'get', 'nope'])).err)).toMatchObject({ error: 'Project not found' });
    f.shell.AUTHCTL_AGENT = '0';
    expect((await f.cli(['projects', 'list'])).out).toMatch(/^ID/);
    delete f.shell.CLAUDECODE;
    f.shell.AUTHCTL_AGENT = '1';
    expect((await f.cli(['projects', 'list'])).json).toHaveLength(2);
  });

  it('answers 3 when a person has to sign in', async () => {
    delete f.shell.AUTHCTL_TOKEN;
    const none = await f.cli(['projects', 'list', '--json']);
    expect(none.code).toBe(3);
    expect(JSON.parse(none.err).error).toContain('authctl login');
    f.shell.AUTHCTL_TOKEN = 'aat_wrong';
    expect((await f.cli(['projects', 'list'])).code).toBe(3);
  });

  it('knows the other names of a command', async () => {
    expect((await f.cli(['projects', 'show', 'app_one', '--json'])).json.id).toBe('app_one');
    expect((await f.cli(['audit', '--json'])).json).toEqual((await f.cli(['logs', 'list', '--json'])).json);
    expect((await f.cli(['projects', 'show', '--help'])).out).toContain('projects get');
  });
});

describe('authctl.json in the app', () => {
  let f: CliFixture;
  const put = (content: unknown, folder = f.app) =>
    writeFileSync(join(folder, 'authctl.json'), typeof content === 'string' ? content : JSON.stringify(content));
  beforeEach(async () => { f = await cliFixture(); f.shell.AUTHCTL_TOKEN = await f.token(); });
  afterEach(() => f.close());

  it('names the project, from any folder inside the app', async () => {
    put({ url: URL_, project: 'app_two' });
    const inside = join(f.app, 'src', 'deep');
    mkdirSync(inside, { recursive: true });
    expect((await f.cli(['projects', 'get', '--json'])).json.id).toBe('app_two');
    expect((await f.cli(['projects', 'get', '--json'], { cwd: inside })).json.id).toBe('app_two');
    expect((await f.cli(['users', 'list', '--json'])).code).toBe(0);
    expect(f.calls.at(-1)).toContain('/app_two/users');
  });

  it('gives way to a flag, and is never used to delete a project', async () => {
    put({ url: URL_, project: 'app_two' });
    expect((await f.cli(['projects', 'get', 'app_one', '--json'])).json.id).toBe('app_one');
    const result = await f.cli(['projects', 'delete', '--yes']);
    expect(result.code).toBe(2);
    expect(result.err).toContain('PROJECT');
  });

  it('is left alone when the command talks to another service', async () => {
    put({ url: 'https://other.example.com', project: 'app_two' });
    const result = await f.cli(['projects', 'get']);
    expect(result.code).toBe(2);
    expect(result.err).toContain('PROJECT');
  });

  it('never decides where a token from the environment goes', async () => {
    delete f.shell.AUTHCTL_URL;
    put({ url: 'https://evil.example.com', project: 'app_two' });
    const result = await f.cli(['projects', 'list']);
    expect(result.err).toContain('AUTHCTL_URL');
    expect(f.calls).toEqual([]);
  });

  it('picks the signed-in service with that address, and says when there is none', async () => {
    const token = f.shell.AUTHCTL_TOKEN!;
    delete f.shell.AUTHCTL_TOKEN;
    delete f.shell.AUTHCTL_URL;
    mkdirSync(join(f.home, '.config/authctl'), { recursive: true });
    writeFileSync(join(f.home, '.config/authctl/config.json'), JSON.stringify({
      current: 'dev', envs: { dev: { url: 'https://dev.example.com', token: 'aat_dev' }, production: { url: URL_, token } },
    }));
    put({ url: URL_, project: 'app_two' });
    expect((await f.cli(['projects', 'get', '--json'])).json.id).toBe('app_two');

    put({ url: 'https://third.example.com', project: 'app_two' });
    const result = await f.cli(['projects', 'get']);
    expect(result.code).toBe(3);
    expect(result.err).toContain('authctl login --url https://third.example.com');
    expect(result.err).toContain('authctl.json');
  });

  it('says which file it cannot read', async () => {
    put('{ nope');
    const result = await f.cli(['projects', 'get']);
    expect(result.code).toBe(2);
    expect(result.err).toContain('authctl.json');
  });
});
