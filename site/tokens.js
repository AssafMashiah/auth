// The access tokens of the demo, made and checked the way the service does it: a JWT signed with
// HS256 and the secret of the project. test/site/tokens.test.ts holds this file to the service.

const HOUR = 3600;
const encoder = new TextEncoder();

const toBase64Url = (bytes) =>
  btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const fromBase64Url = (text) =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));

const keyOf = ({ secret }, use) =>
  crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [use]);

/** The three projects, each with a secret that is made for this visit. */
export function makeProjects() {
  return ['field_notes', 'storefront', 'coach'].map((id) => ({
    id,
    table: `${id}_users`,
    secret: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
  }));
}

/** An access token for one user of one project. It lasts an hour, as in a new project. */
export async function issueToken(project, user, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const claims = { sub: user.id, email: user.email, projectId: project.id, iat, exp: iat + HOUR };
  const body = [{ alg: 'HS256' }, claims].map((part) => toBase64Url(encoder.encode(JSON.stringify(part)))).join('.');
  const signature = await crypto.subtle.sign('HMAC', await keyOf(project, 'sign'), encoder.encode(body));
  return `${body}.${toBase64Url(new Uint8Array(signature))}`;
}

/** Whether a project accepts the token: its own secret signed it, and it has not run out. */
export async function checkToken(token, project, now = Date.now()) {
  try {
    const [head, claims, signature] = token.split('.');
    const key = await keyOf(project, 'verify');
    const signed = await crypto.subtle.verify('HMAC', key, fromBase64Url(signature), encoder.encode(`${head}.${claims}`));
    return signed && JSON.parse(new TextDecoder().decode(fromBase64Url(claims))).exp > now / 1000;
  } catch {
    return false;
  }
}
