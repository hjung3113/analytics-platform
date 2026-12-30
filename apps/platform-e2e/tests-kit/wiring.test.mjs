import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sdkChanged } from '../../../.github/scripts/classify-changes.mjs';
import { select } from '../../../.github/scripts/select-e2e.mjs';

const workflow = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8');

test('Start kit browser check runs once, in the SDK upgrade gate job from its one pack', () => {
  const job = workflow.split('  sdk-upgrade-gate:\n')[1].split('\n  sdk-upgrade-gate-selftest:')[0];
  assert.match(job, /image: mcr.microsoft.com\/playwright:/);
  const step = job.split('- name: Start kit browser check\n')[1]?.split('\n      - ')[0];
  assert.ok(step, 'named browser step exists in the SDK upgrade gate job');
  assert.equal(workflow.split('playwright test --config playwright.kit.config.ts').length - 1, 1);
  assert.match(step, /github\.event_name != 'pull_request'/);
  // A failed classification discards its outputs, so the kit gate runs (#3082).
  assert.match(step, /\(needs\.changes\.result == 'success' && needs\.changes\.outputs\.e2e_kit \|\| ''\) != 'false'/);
  const pack = job.split('- name: Pack current SDK for upgrade and kit\n')[1]?.split('\n      - ')[0];
  assert.match(pack, /pnpm sdk:pack --out "\$RUNNER_TEMP\/sdk-release"/);
  assert.match(step, /out="\$RUNNER_TEMP\/sdk-release"/);
  assert.doesNotMatch(step, /sdk:pack/);
  assert.match(step, /AP_SDK_KIT_DIR_FILE=.*pnpm sdk:consumer-check/);
  assert.match(step, /export AP_SDK_KIT_DIR=/);
  assert.match(step, /playwright test --config playwright.kit.config.ts/);
  const staticJob = workflow.split('  platform-static:\n')[1].split('\n  platform-test:')[0];
  assert.doesNotMatch(staticJob, /playwright.kit.config.ts/);
  assert.match(workflow, /e2e_kit: \$\{\{ steps.e2e.outputs.e2e_kit \}\}/);
});

test('kit, app-host, mock-server and browser driver changes select the kit gate on push and the SDK gate on a PR', () => {
  for (const [file, onPr] of [
    ['tooling/sdk/fixtures/out-of-repo-assembly/kit/menus.ts', 'none'],
    ['packages/host/app-host/src/start.tsx', 'base-path-only'],
    ['packages/host/mock-server/src/index.ts', 'none'],
  ]) {
    // The kit browser step is push-only: a push selects all, so the kit gate runs there. A PR runs no mock E2E
    // for these paths (#3355), and app-host only the base-path run (#4443); its sdk output still runs the tarball and kit check in Platform static.
    assert.equal(select({ event: 'push', files: [file], exists: () => true }).e2e, 'all', file);
    assert.equal(select({ event: 'pull_request', files: [file], exists: () => true }).e2e, onPr, file);
    assert.equal(sdkChanged({ event: 'pull_request', files: [file] }), 'true', file);
  }
  for (const file of ['apps/platform-e2e/tests-kit/kit.spec.ts', 'apps/platform-e2e/playwright.kit.config.ts']) {
    // Kit-only files need no mock run on a PR (#1931, #2048 CI--12); there the SDK upgrade gate runs these specs (#4467). A push selects all, so the kit gate runs.
    assert.equal(select({ event: 'pull_request', files: [file], exists: () => true }).e2e, 'none', file);
    assert.equal(select({ event: 'push', files: [file], exists: () => true }).e2e, 'all', file);
    assert.equal(sdkChanged({ event: 'pull_request', files: [file] }), 'true', file);
  }
  const run = spawnSync(process.execPath, ['.github/scripts/select-e2e.mjs'], {
    cwd: new URL('../../..', import.meta.url), encoding: 'utf8',
    env: { ...process.env, EVENT: 'workflow_dispatch', GITHUB_OUTPUT: '' },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^e2e_kit=true$/m);
});
