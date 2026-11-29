import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../../config.js';
import { createOidcAuthProvider } from '../oidc-auth-provider.js';
import type { AuthProvider } from '../auth-provider.js';
import { FakeOidcIdp } from './fake-oidc-idp.js';

function claimConfig(value: string | undefined) {
  vi.stubEnv('AUTH_PROVIDER', 'oidc');
  vi.stubEnv('OIDC_ISSUER_URL', 'https://idp.example.test');
  vi.stubEnv('OIDC_CLIENT_ID', 'department-test');
  vi.stubEnv('OIDC_CLIENT_SECRET', 'department-test-secret');
  vi.stubEnv('OIDC_REDIRECT_URI', 'https://platform.example.test/auth/callback');
  vi.stubEnv('OIDC_DEPARTMENT_CLAIM', value);
  try {
    return loadConfig();
  } finally {
    vi.unstubAllEnvs();
  }
}

describe('OIDC department claim', () => {
  const clientId = 'department-test';
  const clientSecret = 'department-test-secret';
  const redirectUri = 'http://127.0.0.1:3011/auth/callback';
  const warn = vi.fn();
  let idp: FakeOidcIdp;
  let provider: AuthProvider;

  beforeAll(async () => {
    idp = await FakeOidcIdp.start({ clientId, clientSecret, redirectUri });
    const config = claimConfig('team');
    provider = await createOidcAuthProvider({
      oidc: { issuerUrl: idp.issuer, clientId, clientSecret, redirectUri, scopes: config.OIDC_SCOPES,
        departmentClaim: config.OIDC_DEPARTMENT_CLAIM },
      nodeEnv: 'test',
      warn,
    });
  });

  afterAll(async () => idp?.close());

  async function login() {
    const start = await provider.startLogin();
    if (!('redirect' in start)) throw new Error('expected OIDC redirect');
    const callback = new URL(idp.authorize(start.redirect));
    return provider.completeLogin({
      query: Object.fromEntries(callback.searchParams),
      cookies: Object.fromEntries(start.cookies.map(({ name, value }) => [name, value])),
    });
  }

  it('reads and trims the configured claim from the ID Token ahead of UserInfo', async () => {
    idp.nextIdToken({ departmentClaims: { team: '  Pilot Team  ', deptname: 'Other' } });
    idp.respondWithUserInfo({ team: 'Fallback' });
    const result = await login();
    expect(result.department).toBe('Pilot Team');
    expect(result.raw_claims).not.toHaveProperty('team');
  });

  it('reads UserInfo when the configured claim is absent from the ID Token', async () => {
    idp.respondWithUserInfo({ team: 'Pilot Team' });
    expect((await login()).department).toBe('Pilot Team');
  });

  it('issues claims without a department after a UserInfo error and logs a static warning', async () => {
    idp.respondWithUserInfo('error');
    expect((await login()).department).toBeUndefined();
    expect(warn.mock.calls).toEqual([['OIDC UserInfo department lookup failed']]);
  });

  it('treats an ID Token whitespace-only claim as missing without using UserInfo', async () => {
    idp.nextIdToken({ departmentClaims: { team: ' \t ' } });
    idp.respondWithUserInfo({ team: 'Fallback' });
    expect((await login()).department).toBeUndefined();
  });

  it('defaults to deptname and rejects a blank claim setting', () => {
    expect(claimConfig(undefined).OIDC_DEPARTMENT_CLAIM).toBe('deptname');
    expect(() => claimConfig('  ')).toThrow('OIDC_DEPARTMENT_CLAIM');
  });
});
