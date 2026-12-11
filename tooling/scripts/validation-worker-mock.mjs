// 합성 fixture — the reference worker of the validation request queue (#1445 d, ADR-0117 decision 10, log-lifecycle
// design §4). It is a SYNTHETIC stand-in: it invents rule results from the sample list it is handed and calls no
// Validator and no LLM. It is not evidence that any in-house Validator is connected; the integration tests and the dev
// seed use it to drive claim -> heartbeat -> result against the real server.
//
// Follow-up claim: --claim-followup [--carried-decisions]
// Library use: runMockWorker({ send, readFile }). send handles JSON POSTs.
// readFile(path) returns the SHA-256 of the received entry bytes for platform-attachment samples.
// Command line (a running server, a service token holding the scope `validation.worker`):
//   node tooling/scripts/validation-worker-mock.mjs --base-url http://localhost:3000 --token ap_… [--mode pass|fail|incomplete] [--heartbeats 1]
//     [--engine-profiles a,b] [--publish-review]   (the engine profiles it declares on claim, #3521; none = only unprofiled requests)

import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MAX_SNAPSHOT_ITEMS = 500;
export const MOCK_QUEUE_PREFIX = '/api/v1/validation-queue';
export const MODES = ['pass', 'fail', 'incomplete'];

/**
 * The synthetic result for a claim. `pass`: one PASS per sample file. `fail`: the first rule FAILs at line 1 of the
 * first file with a short synthetic excerpt. `incomplete`: the last required rule is NOT_CHECKED.
 */
export function syntheticResult(claim, mode = 'pass') {
  const { request, attempt } = claim;
  const files = request.sampleSet.files;
  const results = files.map((file, i) => ({
    ruleId: `SYN-${String(i + 1).padStart(3, '0')}`,
    result: 'PASS',
    required: true,
    expected: 'synthetic rule holds',
    observed: 'synthetic rule holds',
    evidence: [{ fileRef: file.fileRef, line: 1, fileSha256: file.sha256 }],
  }));
  if (mode === 'fail' && results[0]) {
    const first = files[0];
    results[0] = {
      ...results[0],
      result: 'FAIL',
      observed: 'synthetic mismatch',
      evidence: [
        {
          fileRef: first.fileRef,
          line: 1,
          fileSha256: first.sha256,
          excerpt: '합성 fixture: synthetic log line',
        },
      ],
    };
  }
  if (mode === 'incomplete' && results.length > 0) {
    const last = results.length - 1;
    results[last] = { ...results[last], result: 'NOT_CHECKED', observed: null };
  }
  return {
    attemptNo: attempt.attemptNo,
    inputManifestDigest: request.sampleManifestDigest,
    executorVersion: 'synthetic-fixture/1',
    executorDigest: null,
    ruleSetRevision: 'synthetic-rules/1',
    summary: { fixture: 'synthetic', note: '합성 fixture — 실제 Validator 아님', mode },
    results,
  };
}

const syntheticDigest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function syntheticReviewSnapshot(claim, resultBody) {
  const { request, attempt } = claim;
  const items = resultBody.results.filter(rule => rule.result === 'FAIL').map(rule => {
    const itemId = `item-${rule.ruleId}`;
    const logRefs = rule.evidence.map(({ fileRef, line }) => ({
      fileRef, lineRange: { start: line, end: line }, role: 'defect',
    }));
    const artifact = {
      artifactId: itemId, locator: `artifact:${itemId}`, sha256: syntheticDigest(logRefs),
      mediaType: 'application/json', contentClass: 'synthetic',
    };
    return {
      itemId, itemKind: 'single', memberCount: 1, reviewState: 'decidable', checkIds: [rule.ruleId],
      stableKey: { checkId: rule.ruleId, target: 'synthetic-module' },
      recommendation: {
        recommendedClass: 'defect', rationale: 'Synthetic mismatch',
        checks: [{ checkId: rule.ruleId, expected: 'synthetic rule holds', observed: 'synthetic mismatch' }],
      },
      logRefs, contentRef: artifact, membersRef: artifact, evidenceRefs: [artifact],
      claimDigest: syntheticDigest({ observed: rule.observed }), membershipDigest: syntheticDigest([itemId]),
      evidenceDigest: artifact.sha256, ruleDigest: syntheticDigest({ ruleId: rule.ruleId, expected: rule.expected }),
    };
  });
  if (items.length > MAX_SNAPSHOT_ITEMS) throw new Error('synthetic review exceeds the snapshot item limit');
  return {
    schemaVersion: 1, verdictRevision: `synthetic-${attempt.attemptNo}`,
    snapshotDigest: syntheticDigest({ sample: request.sampleManifestDigest, executor: resultBody.executorVersion }),
    items,
  };
}

/**
 * One pass of the worker loop: claim, heartbeat, read platform files, submit. Returns `{ claimed: false }` on a 204. `engineProfiles` are the
 * engine profiles it declares on claim (#3521); without them it is handed only unprofiled requests.
 */
export async function runMockWorker({
  send,
  readFile,
  mode = 'pass',
  heartbeats = 1,
  build = syntheticResult,
  engineProfiles,
  publishReview = false,
}) {
  const claim = await send('POST', `${MOCK_QUEUE_PREFIX}/claim`, engineProfiles ? { engineProfiles } : {});
  if (claim.status === 204) return { claimed: false };
  if (claim.status !== 200) return { claimed: false, error: claim };
  const { request, attempt } = claim.body;
  for (let i = 0; i < heartbeats; i += 1) {
    const beat = await send('POST', `${MOCK_QUEUE_PREFIX}/requests/${request.id}/heartbeat`, {
      attemptNo: attempt.attemptNo,
    });
    if (beat.status !== 200) return { claimed: true, request, attempt, heartbeat: beat };
  }
  if (request.roundId && request.sampleSet.sourceOwner === 'platform-attachment') {
    if (!readFile) throw new Error('the reference worker needs a file transport for platform attachments');
    for (const { order, sha256 } of request.sampleSet.files) {
      if (!Number.isSafeInteger(order) || order < 1) throw new Error('invalid pinned sample order');
      const digest = await readFile(`${MOCK_QUEUE_PREFIX}/requests/${request.id}/files/${order}?attemptNo=${attempt.attemptNo}`);
      if (digest !== sha256) throw new Error(`Round log digest mismatch at sample order ${order}`);
    }
  }
  const body = build(claim.body, mode);
  const result = await send('POST', `${MOCK_QUEUE_PREFIX}/requests/${request.id}/result`, body);
  const run = { claimed: true, request, attempt, resultBody: body, result };
  if (!publishReview || result.status !== 200 || !request.roundId) return run;
  const snapshot = await send('POST', `${MOCK_QUEUE_PREFIX}/requests/${request.id}/attempts/${attempt.attemptNo}/vf-review-snapshots`,
    syntheticReviewSnapshot(claim.body, body));
  return { ...run, snapshot };
}

export function claimMockVfFollowup({ send, carriedDecisions = false }) {
  return send('POST', `${MOCK_QUEUE_PREFIX}/vf-followups/claim`, carriedDecisions === true ? { carriedDecisions: true } : {});
}

async function main(argv) {
  const arg = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const baseUrl = arg('base-url', 'http://localhost:3000');
  const token = arg('token', process.env.VALIDATION_WORKER_TOKEN);
  const mode = arg('mode', 'pass');
  if (!token) throw new Error('--token (or VALIDATION_WORKER_TOKEN) is required');
  if (!MODES.includes(mode)) throw new Error(`--mode must be one of ${MODES.join(', ')}`);
  const send = async (method, path, body) => {
    const res = await fetch(new URL(path, baseUrl), {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const readFile = async path => {
    const res = await fetch(new URL(path, baseUrl), { headers: { authorization: `Bearer ${token}` } });
    if (res.status !== 200 || !res.body) {
      await res.body?.cancel();
      throw new Error(`Round log read failed (HTTP ${res.status})`);
    }
    const hash = createHash('sha256');
    for await (const chunk of res.body) hash.update(chunk);
    return hash.digest('hex');
  };
  if (argv.includes('--claim-followup')) {
    const claim = await claimMockVfFollowup({ send, carriedDecisions: argv.includes('--carried-decisions') });
    process.stdout.write(`${JSON.stringify(claim, null, 2)}\n`);
    return;
  }
  const profiles = arg('engine-profiles');
  const engineProfiles = profiles ? profiles.split(',') : undefined;
  const out = await runMockWorker({ send, readFile, mode, heartbeats: Number(arg('heartbeats', '1')), engineProfiles, publishReview: argv.includes('--publish-review') });
  process.stdout.write(
    `${JSON.stringify(out.claimed ? { claimed: true, requestId: out.request?.id, result: out.result?.body ?? null, ...(out.snapshot && { snapshot: out.snapshot.body }) } : out, null, 2)}\n`,
  );
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
