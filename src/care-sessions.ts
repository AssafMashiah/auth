import { WorkerEntrypoint } from 'cloudflare:workers';
import type { Env } from './types';
import { acceptsCareSession } from './services/access-revocation';

// Private service binding. The app Worker verifies the JWT before passing these two claims.
export class CareSessions extends WorkerEntrypoint<Env> {
  async accepts(userId: string, issued: number): Promise<boolean> {
    return acceptsCareSession(this.env, userId, issued);
  }
}
