/** The command was not given the right way. Exit code 2. */
export class UsageError extends Error {}

/** The command was right but did not work. Exit code 1. */
export class CliError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/** Nothing goes on until a person signs in. Exit code 3. */
export class SignInError extends CliError {}

/** Nobody is signed in, or the token is no longer good. */
export const notSignedIn = (why: string, env?: string) =>
  new SignInError(`${why} Run: authctl login${env ? ` --env ${env}` : ''}`, 401);
