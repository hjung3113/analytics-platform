import { cleanText } from '@ap/feature-shared';
import { describe, expect, it } from 'vitest';

import { generateToken } from '../../modules/api-tokens/token-format.js';
import { findSecretPattern } from '../secret-text.js';

// The one list joins the two the server used to keep (log-lifecycle worker input and log-rules catalog reports).
describe('findSecretPattern: one list for every free-text route', () => {
  it.each([
    ['a generated platform token', `see ${generateToken().value}`, 'api_token'],
    ['a GitHub token', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'github_token'],
    ['a Slack token', 'xoxb-1234567890-abcdef', 'slack_token'],
    ['a JWT', 'eyJhbGciOiJI.eyJzdWIiOiIx.SflKxwRJSMeKKF2QT4', 'jwt'],
    ['an access_token assignment', 'access_token=abc', 'assignment'],
    ['a short password assignment', 'password: a', 'assignment'],
    ['an assignment whose value opens with two quotes', "password=''abcdef", 'assignment'],
  ])('finds %s', (_name, text, name) => {
    expect(findSecretPattern(text)).toBe(name);
  });
});

describe('cleanText', () => {
  it('reports a secret that only matches as sent and one that only matches as cleaned', () => {
    expect(cleanText('Bearer\rabcdefghijklmnopqrstuvwxyz123456')).toEqual({ text: 'Bearerabcdefghijklmnopqrstuvwxyz123456', secret: true });
    expect(cleanText('ap_0123abcd_ABCDEFGHIJ\u0000KLMNOPQRSTUVWXYZ')).toEqual({ text: 'ap_0123abcd_ABCDEFGHIJKLMNOPQRSTUVWXYZ', secret: true });
    expect(cleanText(' plain\u0007 text ')).toEqual({ text: 'plain text', secret: false });
  });
});
