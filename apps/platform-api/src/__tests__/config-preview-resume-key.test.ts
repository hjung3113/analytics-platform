import { afterEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../config.js';
import { previewResumeSigningKey } from '../modules/attachments/preview-resume.js';

// The text-preview resume token is signed with its own key, never with an IdP credential (rq16 Q64).
const originalEnvironment = { ...process.env };
const OIDC = {
  AUTH_PROVIDER: 'oidc',
  OIDC_ISSUER_URL: 'https://idp.example.test/realms/platform',
  OIDC_CLIENT_ID: 'platform',
  OIDC_CLIENT_SECRET: 'idp-client-secret-that-must-not-sign-app-tokens',
  OIDC_REDIRECT_URI: 'https://platform.example.test/auth/callback',
};
const RESUME_KEY = 'r'.repeat(32);

afterEach(() => {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, originalEnvironment);
});

function load(env: Record<string, string>) {
  delete process.env.ATTACHMENT_PREVIEW_RESUME_KEY;
  Object.assign(process.env, env);
  return loadConfig();
}

describe('ATTACHMENT_PREVIEW_RESUME_KEY', () => {
  it('never signs with the IdP client secret when no resume key is set', () => {
    const config = load(OIDC);
    expect(config.OIDC_CLIENT_SECRET).toBe(OIDC.OIDC_CLIENT_SECRET);
    expect(previewResumeSigningKey(config)).toBeUndefined();
  });

  it('signs with the dedicated key when it is set, also beside an IdP secret', () => {
    expect(previewResumeSigningKey(load({ ...OIDC, ATTACHMENT_PREVIEW_RESUME_KEY: RESUME_KEY }))).toBe(RESUME_KEY);
  });

  it('treats an empty value as unset', () => {
    expect(previewResumeSigningKey(load({ ATTACHMENT_PREVIEW_RESUME_KEY: '' }))).toBeUndefined();
  });

  it('refuses a key shorter than 32 characters, naming the setting and not echoing the value', () => {
    const short = 's'.repeat(31);
    let message = '';
    try {
      load({ ATTACHMENT_PREVIEW_RESUME_KEY: short });
    } catch (error) {
      message = String(error);
    }
    expect(message).toMatch(/ATTACHMENT_PREVIEW_RESUME_KEY/);
    expect(message).not.toContain(short);
  });
});
