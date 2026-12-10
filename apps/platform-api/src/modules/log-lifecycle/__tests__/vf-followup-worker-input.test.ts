import { describe, expect, it } from 'vitest';

import { parseVfFollowupClaim, parseVfFollowupResult } from '../domain/vf-followup-worker-input.js';

const digest = 'a'.repeat(64);
const reportRef = { artifactId: 'report', sha256: digest, mediaType: 'application/json', locator: 'artifact:report', contentClass: 'synthetic' };
const apply = { attemptNo: 1, outcome: 'succeeded', decisionSetDigest: digest, exportDigest: digest, reportRef };
const unchanged = { attemptNo: 1, outcome: 'unchanged', verdictRevision: 'rev-1' };
const failed = { attemptNo: 1, outcome: 'failed', failureCode: 'MissingArtifact' };

describe('VF follow-up result input', () => {
  it.each([apply, unchanged, failed])('accepts the $outcome body', (input) => {
    expect(parseVfFollowupResult(input)).toEqual({ success: true, data: input });
  });

  it.each([
    [{ ...apply, reportRef: undefined }, ['reportRef'], 'required'],
    [{ ...apply, decisionSetDigest: 'A'.repeat(64) }, ['decisionSetDigest'], 'malformed'],
    [{ ...apply, reportRef: { ...reportRef, locator: 'https://example.com' } }, ['reportRef', 'locator'], 'malformed'],
    [{ ...unchanged, verdictRevision: undefined }, ['verdictRevision'], 'required'],
    [{ ...unchanged, exportDigest: digest }, ['exportDigest'], 'unexpected_field'],
    [{ ...failed, failureCode: undefined }, ['failureCode'], 'required'],
    [{ ...failed, failureCode: 'broken\ncode' }, ['failureCode'], 'malformed'],
    [{ ...failed, attemptNo: Number.MAX_SAFE_INTEGER + 1 }, ['attemptNo'], 'malformed'],
    [{ ...failed, outcome: undefined }, ['outcome'], 'required'],
  ] as const)('rejects result input %j at %j', (input, path, code) => {
    expect(parseVfFollowupResult(input)).toMatchObject({ success: false, fields: expect.arrayContaining([{ path, code }]) });
  });
});

describe('VF follow-up claim capabilities', () => {
  it.each([
    [{}, false],
    [{ carriedDecisions: false }, false],
    [{ carriedDecisions: 'true', future: true }, false],
    [{ carriedDecisions: 1 }, false],
    [{ carriedDecisions: true, future: true }, true],
  ] as const)('accepts %j and requires literal true to opt in', (input, carriedDecisions) => {
    expect(parseVfFollowupClaim(input)).toMatchObject({ success: true, data: { carriedDecisions } });
  });
});
