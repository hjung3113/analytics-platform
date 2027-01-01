// Exercise workflow verdicts and ordering without services or builds; the inventory guard reads tracked paths.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, matchesGlob } from 'node:path';
import { parse } from 'yaml';
import { test } from 'node:test';
import { matrixParallel, maxPrE2eShards } from './select-e2e.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const workflow = readFileSync(new URL('../workflows/ci.yml', import.meta.url), 'utf8');
const aggregate = workflow.split('  platform-workspace:\n')[1].split('\n  # #666:')[0];
const verdict = aggregate.split('        run: |\n')[1].split('\n      - ')[0].trim().replace(/^          /gm, '');

test('required workspace verdict fails every failed, cancelled or accidental skipped feature gate', () => {
  assert.match(aggregate, /needs: \[changes, platform-static, platform-typecheck, platform-test, feature-integration, pr-guard\]/);
  let cases = 0;
  for (const STATIC of ['success', 'failure', 'cancelled', 'skipped', '']) {
   for (const TYPECHECK of ['success', 'failure', 'cancelled', 'skipped', '']) {
    for (const TEST of ['success', 'failure', 'cancelled', 'skipped', '']) {
      for (const INTEGRATION of ['success', 'failure', 'cancelled', 'skipped', '']) {
        const run = spawnSync('bash', ['-e', '-c', verdict], {
          cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_EVENT_NAME: 'push', SERVER: 'false', STATIC, TYPECHECK, TEST, INTEGRATION, GUARD: 'success' },
        });
        const succeeds = STATIC === 'success' && TYPECHECK === 'success' && TEST === 'success' && ['success', 'skipped'].includes(INTEGRATION);
        assert.equal(run.status === 0, succeeds, JSON.stringify({ STATIC, TYPECHECK, TEST, INTEGRATION }));
        cases++;
      }
    }
   }
  }
  assert.equal(cases, 625);
});

test('a failed changes job discards populated skip and matrix outputs at every consumer', () => {
  const partial = { code: 'false', server: 'false', sdk: 'false', full: 'false', e2e: 'none',
    e2e_base_path: 'false', e2e_storybook: 'true', e2e_kit: 'false', e2e_perf: 'false', e2e_shards: '[1]', e2e_total: '1',
    e2e_parallel: '3', integration_parallel: '2', arch: 'false', bundle: 'false' };
  const references = [...workflow.matchAll(/needs\.changes\.outputs\.(\w+)/g)]
    .filter(([, key]) => key !== 'baseline');
  assert.deepEqual(new Set(references.map(([, key]) => key)), new Set(Object.keys(partial)));
  for (const { 1: key, index } of references) {
    const prefix = workflow.slice(workflow.lastIndexOf('\n', index) + 1, index);
    assert.match(prefix, /needs\.changes\.result == 'success' && $/, `failed changes must ignore ${key}: ${partial[key]}`);
  }
  const parsed = parse(workflow);
  const jobs = workflowJobs(workflow);
  assert.equal(prSlots(jobs, partial, 'failure'), prSlots(jobs, {}));
  for (const id of ['feature-integration', 'platform-contracts-e2e-shard']) {
    assert.equal(prJobActive(jobs.get(id).condition, partial), false, id);
    assert.equal(prJobActive(jobs.get(id).condition, {}), true, id);
  }
  const workspace = parsed.jobs['platform-workspace'].steps.find(step => step.name === 'All workspace gates succeeded');
  const e2e = parsed.jobs['platform-contracts-e2e'].steps.find(step => step.name === 'Shard verdict');
  for (const step of [workspace, e2e]) {
    for (const expression of Object.values(step.env).filter(value => value.includes('needs.changes.outputs.'))) {
      assert.match(expression, new RegExp(`^\\$\\{\\{ ${guardedOutput.source} \\}\\}$`));
      assert.equal(guardedOutput.exec(expression)[2], '', 'a failed result sends an empty value to the verdict');
    }
  }
});

test('a PR or push may skip integration only with server=false from successful changes', () => {
  const parsed = parse(workflow);
  const jobs = workflowJobs(workflow);
  const condition = jobs.get('feature-integration').condition;
  assert.match(aggregate, /SERVER: \$\{\{ needs\.changes\.result == 'success' && needs\.changes\.outputs\.server \|\| '' \}\}/);
  const unit = parsed.jobs['platform-test'].steps.find(step => step.run === 'pnpm --filter @ap/platform-api test');
  assert.equal(unit, undefined, 'shard 4 must not duplicate the no-database platform-api suite');
  assert.equal(prJobActive(condition, { code: 'true', server: 'true' }), true, 'PR+server activates integration');
  assert.equal(prJobActive(condition, { code: 'true', server: 'false' }), false, 'PR+non-server skips integration');
  assert.equal(prJobActive(condition, { code: 'false', server: 'true' }), true, 'server=true runs even if code=false');
  assert.equal(prJobActive(condition, {}), true, 'failed changes (empty outputs) activates integration');
  assert.equal(prJobActive(condition, { server: 'false' }, 'success', 'push'), false, 'push+non-server skips integration');
  assert.equal(prJobActive(condition, { server: 'false' }, 'failure', 'push'), true, 'failed changes activates integration on push');
  assert.equal(prJobActive(condition, { server: 'false' }, 'success', 'workflow_dispatch'), true, 'manual runs always activate integration');
  for (const GITHUB_EVENT_NAME of ['pull_request', 'push', 'workflow_dispatch']) {
    for (const CODE of ['true', 'false', '']) {
      for (const SERVER of ['true', 'false', '']) {
        for (const INTEGRATION of ['success', 'skipped', 'failure', 'cancelled', '']) {
          const run = spawnSync('bash', ['-e', '-c', verdict], {
            cwd: root, encoding: 'utf8', env: {
              ...process.env, GITHUB_EVENT_NAME, CODE, SERVER,
              STATIC: 'success', TYPECHECK: 'success', TEST: 'success', GUARD: 'success', INTEGRATION,
            },
          });
          const skipAllowed = GITHUB_EVENT_NAME !== 'workflow_dispatch' && SERVER === 'false';
          const succeeds = INTEGRATION === 'success' || (INTEGRATION === 'skipped' && skipAllowed);
          assert.equal(run.status, succeeds ? 0 : 1,
            JSON.stringify({ GITHUB_EVENT_NAME, CODE, SERVER, INTEGRATION }));
          if (succeeds && INTEGRATION === 'skipped') assert.match(run.stdout, /^integration=skipped$/m);
        }
      }
    }
  }
});

test('main baseline precedes classification and a failed lookup cannot supply a range', () => {
  const steps = parse(workflow).jobs.changes.steps;
  const baseline = steps.findIndex(({ id }) => id === 'baseline');
  const classify = steps.findIndex(({ id }) => id === 'classify');
  assert.ok(baseline >= 0 && baseline < classify, 'baseline must run before classify');
  assert.equal(steps[baseline].if, "${{ github.event_name == 'push' }}");
  assert.equal(steps[baseline]['continue-on-error'], true, 'a failed lookup must leave other decisions available');
  assert.equal(steps[classify].env.BASELINE, "${{ steps.baseline.outcome == 'success' && steps.baseline.outputs.sha || '' }}");
});

// #4467: the upgrade gate runs on a PR under the same condition as the tarball step of Platform static, and beside that job.
test('the SDK upgrade gate runs on a PR unless sdk=false, and never waits for Platform static', () => {
  const jobs = workflowJobs(workflow);
  const gate = jobs.get('sdk-upgrade-gate');
  for (const [outputs, active] of [
    [{ code: 'true', sdk: 'true' }, true], [{ code: 'true', sdk: 'false' }, false], [{ code: 'false', sdk: 'false' }, false], [{}, true],
  ]) assert.equal(prJobActive(gate.condition, outputs), active, JSON.stringify(outputs));
  assert.equal(prJobActive(gate.condition, { code: 'true', sdk: 'false' }, 'failure'), true, 'a failed Changes job runs the gate');
  assert.ok(!gate.needs.includes('platform-static'));
  assert.ok(jobs.get('platform-contracts-e2e').needs.includes('sdk-upgrade-gate'), 'a required aggregate reads the result');
  assert.equal(prJobActive(jobs.get('sdk-upgrade-gate-selftest').condition, {}), false, 'the self-test stays off PRs');
  const step = parse(workflow).jobs['platform-static'].steps.find(({ name }) => name === 'SDK release tarballs and outside consumer');
  const sdkTerm = "(github.event_name != 'pull_request' || (needs.changes.result == 'success' && needs.changes.outputs.sdk || '') != 'false')";
  const staticScope = parse(workflow).jobs['platform-static'].env.SDK_RELEASE_CHECKS;
  assert.ok(step.if.includes("env.SDK_RELEASE_CHECKS == 'true'"), step.if);
  for (const condition of [staticScope, gate.condition]) assert.ok(condition.includes(sdkTerm), condition);
});

const sdkReleaseStep = 'SDK release tarballs and outside consumer';
const kitStepNames = ['Start kit browser check', 'Upload start kit browser evidence'];

function checkBalancedSdkChecks(yaml) {
  const jobs = parse(yaml).jobs;
  const instances = (name) => Object.entries(jobs).flatMap(([id, job]) =>
    job.steps.filter(step => step.name === name).map(step => ({ id, step })));
  assert.deepEqual(instances(sdkReleaseStep).map(({ id }) => id), ['platform-static', 'static-report'],
    'outside-consumer check has exactly the PR/dispatch and push placements');
  for (const { id } of instances(sdkReleaseStep)) assert.equal(jobs[id]['runs-on'], 'ubuntu-latest', `${id}: the offline install needs x64`);
  for (const name of kitStepNames) {
    assert.deepEqual(instances(name).map(({ id }) => id), ['sdk-upgrade-gate'], `${name} must run once in the upgrade job`);
  }
  const { steps, if: upgradeCondition } = jobs['sdk-upgrade-gate'];
  assert.equal(steps.filter(({ run }) => run?.includes('pnpm sdk:pack --out')).length, 1, 'upgrade and kit share one pack');
  const pack = steps.find(step => step.id === 'sdk-pack');
  const upgrade = steps.find(step => step.name === 'SDK upgrade gate');
  const kit = instances(kitStepNames[0])[0].step;
  assert.ok(steps.indexOf(pack) < steps.indexOf(kit) && steps.indexOf(kit) < steps.indexOf(upgrade),
    'pack precedes both readers and standalone browser evidence precedes the upgrade browsers');
  assert.match(pack.run, /pnpm sdk:pack --out "\$RUNNER_TEMP\/sdk-release"/);
  assert.equal(upgrade.run, 'node tooling/sdk/sdk-upgrade-gate.mjs "$RUNNER_TEMP/sdk-release"');
  assert.match(kit.run, /out="\$RUNNER_TEMP\/sdk-release"/);
  assert.match(kit.run, /AP_SDK_KIT_DIR_FILE="\$kit_dir_file" pnpm sdk:consumer-check "\$out"\n\s*export AP_SDK_KIT_DIR="\$\(cat "\$kit_dir_file"\)"\n\s*pnpm --filter @ap\/platform-e2e exec playwright test --config playwright.kit.config.ts/);
  const upload = instances(kitStepNames[1])[0].step;
  assert.ok(steps.indexOf(kit) < steps.indexOf(upload) && steps.indexOf(upload) < steps.indexOf(upgrade), 'upload the standalone report before the upgrade suite writes there');
  assert.equal(upload.with.name, 'platform-start-kit-browser-report');
  assert.equal(upload.with.path, [
    'apps/platform-e2e/playwright-report/kit/',
    'apps/platform-e2e/contract-report/kit/results.json',
    'apps/platform-e2e/test-results/kit/',
    '',
  ].join('\n'));
  assert.equal(upload.with['retention-days'], 14);
  assert.deepEqual(jobs['sdk-upgrade-gate'].needs, ['changes', 'platform-typecheck'], 'reuse the typecheck runner slot on PRs');
  assert.equal(jobs['sdk-upgrade-gate-selftest'].needs, 'changes', 'the self-test has no input from Platform static');
  assert.deepEqual(Object.keys(jobs).filter(id => [jobs[id].needs].flat().includes('static-report')), ['main-failure-summary'],
    'the push SDK check holds no other job up; its failure fails the main run and its summary');
  const summary = jobs['main-failure-summary'];
  assert.equal(summary.if, "${{ failure() && github.event_name == 'push' }}", 'the summary runs on a failed push');
  const sdkFailed = Object.fromEntries(summary.needs.map(id => [id, { result: id === 'static-report' ? 'failure' : 'success' }]));
  const writer = walkJob(summary, { eventName: 'push', needs: sdkFailed }).find(step => step.run === 'node .github/scripts/ci-failure-summary.mjs "$RUNNER_TEMP/main-failures"');
  assert.ok(writer, 'the summary is written when only the SDK check failed');
  assert.match(writer.env.FAILED_GATES, /static-report=\$\{\{ needs\.static-report\.result \}\}/, 'the summary names the real report result');
  const report = jobs['static-report'];
  const ranAfter = (failed) => walkJob(report, { eventName: 'push' }, { failed }).some(step => step.name === sdkReleaseStep);
  assert.equal(ranAfter(step => step.run?.includes('static-report.mjs')), true, 'a failed report does not suppress the push SDK check');
  assert.equal(ranAfter(step => step.id === 'install'), false, 'a failed install does');
  for (const { id } of instances(sdkReleaseStep)) {
    assert.match(jobs[id].steps.find(step => step.id === 'install')?.run ?? '', /^pnpm install --frozen-lockfile/, `${id}: the SDK check reads a real install step`);
  }
  for (const eventName of ['pull_request', 'workflow_dispatch']) {
    const ran = walkJob(jobs['platform-static'], { eventName, changesOutputs: { code: 'true', sdk: 'true', full: 'true' } },
      { failed: step => step.name === 'Lint and server boundary fixtures' });
    assert.ok(!ran.some(step => step.name === sdkReleaseStep), `no SDK check after another step failed on ${eventName}`);
  }
  assert.ok(jobs['platform-workspace'].needs.includes('platform-static'), 'required workspace consumes the PR/dispatch SDK result');
  assert.ok(jobs['platform-contracts-e2e'].needs.includes('sdk-upgrade-gate'), 'required E2E consumes the browser and upgrade result');
  const workspaceVerdict = jobs['platform-workspace'].steps.find(step => step.name === 'All workspace gates succeeded');
  assert.equal(workspaceVerdict.env.TEST, '${{ needs.platform-test.result }}', 'the verdict reads the real test result');
  assert.equal(workspaceVerdict.env.STATIC, '${{ needs.platform-static.result }}', 'the verdict reads the real static result');
  // A tolerated failure would turn a failed check green.
  const selftest = jobs['sdk-upgrade-gate-selftest'];
  const selftestStep = selftest.steps.find(step => step.run === 'node tooling/sdk/sdk-upgrade-gate.mjs --self-test');
  assert.ok(selftestStep, 'SDK upgrade gate self-test command');
  for (const [eventName, scopeRun] of [['workflow_dispatch', 'true'], ['push', 'true'], ['push', 'false']]) {
    const ctx = makeStepCtx(selftest, { eventName });
    ctx.steps.scope = { outputs: { run: scopeRun } };
    assert.equal(evalStepIf(selftestStep.if, ctx), scopeRun === 'true', `self-test command on ${eventName} with Scope run=${scopeRun}`);
  }
  for (const owner of [jobs['platform-static'], jobs['static-report'], jobs['sdk-upgrade-gate'], selftest, selftestStep, pack, kit, upgrade, ...instances(sdkReleaseStep).map(({ step }) => step)]) {
    assert.equal(owner['continue-on-error'], undefined, `${owner.name} must fail its job`);
  }

  for (const [eventName, changesOutputs, changesResult, release, runsUpgrade, runsKit] of [
    ['pull_request', { code: 'false', sdk: 'false', e2e: 'none' }, 'success', [], false, false],
    ['pull_request', { code: 'true', sdk: 'true', e2e: 'all' }, 'success', ['platform-static'], true, false],
    ['pull_request', { code: 'true', sdk: 'false', e2e: 'all' }, 'success', [], false, false],
    ['pull_request', { code: 'true', sdk: 'true', e2e: 'none' }, 'success', ['platform-static'], true, false],
    ['pull_request', { code: 'true', sdk: 'false', e2e: 'none' }, 'success', [], false, false],
    ['push', { code: 'true', e2e: 'all', e2e_kit: 'true' }, 'success', ['static-report'], true, true],
    ['workflow_dispatch', { code: 'true', full: 'true', e2e: 'all', e2e_kit: 'true' }, 'success', ['platform-static'], true, true],
    ...['pull_request', 'push', 'workflow_dispatch'].map(event => [
      event, { code: 'false', sdk: 'false', e2e: 'none', e2e_kit: 'false' }, 'failure',
      [event === 'push' ? 'static-report' : 'platform-static'], true, event !== 'pull_request',
    ]),
  ]) {
    const options = { eventName, changesOutputs, changesResult };
    const label = JSON.stringify(options);
    const active = [...new Set(instances(sdkReleaseStep).map(({ id }) => id))].filter(id =>
      evalStepIf(jobs[id].if, makeStepCtx(jobs[id], options)) && walkJob(jobs[id], options).some(step => step.name === sdkReleaseStep));
    assert.deepEqual(active, release, `outside consumer scope: ${label}`);
    const ctx = makeStepCtx(jobs['sdk-upgrade-gate'], options);
    ctx.steps['sdk-pack'] = { outcome: 'success' };
    const gateActive = evalStepIf(upgradeCondition, ctx);
    assert.equal(gateActive, runsUpgrade, `upgrade scope: ${label}`);
    assert.equal(gateActive && evalStepIf(kit.if, ctx), runsKit, `kit scope: ${label}`);
    for (const failure of [false, true]) {
      assert.equal(gateActive && evalStepIf(upload.if, { ...ctx, failure }), runsKit, `kit evidence scope, also after a failed browser: ${label}`);
    }
    const selftestActive = evalStepIf(selftest.if, makeStepCtx(selftest, options));
    assert.equal(selftestActive, runsUpgrade && eventName !== 'pull_request', `self-test scope: ${label}`);
    assert.equal(gateActive && evalStepIf(upgrade.if, { ...ctx, failure: true }), runsUpgrade,
      `the kit cannot suppress upgrade after a successful pack: ${label}`);
    ctx.steps['sdk-pack'].outcome = 'failure';
    assert.equal(evalStepIf(kit.if, ctx) || evalStepIf(upgrade.if, ctx), false, `both readers require a successful pack: ${label}`);

    const verdict = jobs['platform-contracts-e2e'].steps.find(step => step.name === 'SDK upgrade verdict');
    assert.match(verdict.env.UPGRADE, /needs\.sdk-upgrade-gate\.result/);
    assert.match(verdict.env.SELFTEST, /needs\.sdk-upgrade-gate-selftest\.result/);
    const code = evalGhExpr(verdict.env.CODE, ctx);
    const sdk = evalGhExpr(verdict.env.SDK, ctx);
    for (const [UPGRADE, succeeds] of [['success', true], ['skipped', !runsUpgrade], ['failure', code === 'false']]) {
      const result = spawnSync('bash', ['-e', '-c', verdict.run], {
        cwd: root, encoding: 'utf8',
        env: { ...process.env, CODE: code, SDK: sdk, GITHUB_EVENT_NAME: eventName, UPGRADE, SELFTEST: selftestActive ? 'success' : 'skipped' },
      });
      assert.equal(result.status === 0, succeeds, `SDK verdict for ${UPGRADE}: ${label}`);
    }
    if (selftestActive) {
      const result = spawnSync('bash', ['-e', '-c', verdict.run], {
        cwd: root, encoding: 'utf8',
        env: { ...process.env, CODE: code, SDK: sdk, GITHUB_EVENT_NAME: eventName, UPGRADE: 'success', SELFTEST: 'failure' },
      });
      assert.equal(result.status, 1, `SDK verdict for a failed self-test: ${label}`);
    }
  }
}

test('package tests run on ARM and a pass counts only on the architecture it ran on', () => {
  assert.equal(parse(workflow).jobs['platform-test']['runs-on'], 'ubuntu-24.04-arm');
  const keys = workflow.match(/turbo-\$\{\{ runner\.os \}\}\S*.*-test-.*/g);
  assert.ok(keys.length > 0 && keys.every(key => key.includes('${{ runner.arch }}')), 'the test cache key names the architecture');
  const hashes = (arch) => JSON.parse(spawnSync('pnpm', ['exec', 'turbo', 'run', 'test', '--dry=json', '--filter=@ap/platform-web', '--filter=@ap/platform-api-ops'], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, RUNNER_ARCH: arch },
  }).stdout).tasks.filter(({ task }) => task === 'test').map(({ hash }) => hash);
  const [x64, arm, armAgain] = ['X64', 'ARM64', 'ARM64'].map(hashes);
  assert.equal(x64.length, 2);
  assert.deepEqual(arm, armAgain, 'PR and main share a pass on one architecture');
  assert.ok(x64.every((hash, index) => hash !== arm[index]), 'a pass on x64 is no pass on ARM');
});

test('balanced SDK placements keep every check once and connect its result to a required check', () => {
  checkBalancedSdkChecks(workflow);
});

test('all E2E shards give the partitioner the same event-wide addon flags', () => {
  const { steps } = parse(workflow).jobs['platform-contracts-e2e-shard'];
  const contracts = steps.find(step => step.name === 'Run contracts');
  for (const [flag, step] of [
    ['BASE_PATH', steps.find(step => step.run === 'pnpm e2e:base-path')],
    ['STORYBOOK', steps.find(step => step.name === 'Run Storybook table states')],
  ]) {
    const expression = contracts.env[`E2E_LOAD_${flag}`];
    assert.ok(expression, `partition needs the ${flag} addon flag`);
    assert.ok(!expression.includes('matrix.'), `every shard sees the same ${flag} flag`);
    assert.ok(step.if.includes(expression.slice(4, -3).trim()), `the ${flag} flag matches its step condition`);
  }
});

test('Storybook runs once on the first shard and base-path once on the last, on one shard and on eight', () => {
  const job = parse(workflow).jobs['platform-contracts-e2e-shard'];
  const storybook = job.steps.find(step => step.name === 'Run Storybook table states');
  const basePath = job.steps.find(step => step.run === 'pnpm e2e:base-path');
  for (const [label, eventName, e2e, total, storySelected, baseSelected, changesResult = 'success'] of [
    ['one shard with addons', 'pull_request', 'all', 1, true, true],
    ['one shard without addons', 'pull_request', 'all', 1, false, false],
    ['eight shards without addons', 'pull_request', 'all', 8, false, false],
    ['eight shards with addons', 'pull_request', 'all', 8, true, true],
    ['Storybook-only PR', 'pull_request', 'none', 1, true, false],
    ['base-path-only PR', 'pull_request', 'base-path-only', 1, false, true],
    ['full run', 'push', 'all', 8, true, true],
    ['manual dispatch', 'workflow_dispatch', 'all', 8, true, true],
    ['failed Changes fallback', 'pull_request', 'none', 8, true, true, 'failure'],
  ]) {
    const changesOutputs = changesResult === 'failure'
      ? { code: 'false', e2e, e2e_total: '1', e2e_shards: '[1]', e2e_storybook: 'false', e2e_base_path: 'false' }
      : { code: 'true', e2e, e2e_total: String(total),
        e2e_shards: JSON.stringify(Array.from({ length: total }, (_, index) => index + 1)),
        e2e_storybook: String(storySelected), e2e_base_path: String(baseSelected) };
    const ctx = makeStepCtx(job, { eventName, changesOutputs, changesResult });
    ctx.steps['playwright-image'] = { outcome: 'success' };
    const axis = job.strategy.matrix.shard;
    const shards = evalStepIf(job.if, ctx) ? (Array.isArray(axis) ? axis : evalGhExpr(axis, ctx)) : [];
    const on = step => shards.filter(shard => evalStepIf(step.if, { ...ctx, matrix: { shard } }));
    assert.deepEqual(on(storybook), storySelected ? [1] : [], `Storybook, ${label}`);
    assert.deepEqual(on(basePath), baseSelected ? [total] : [], `base-path, ${label}`);
  }
});

test('pull requests run CI on open, synchronize and reopen', () => {
  assert.deepEqual(parse(workflow).on.pull_request.types, ['opened', 'synchronize', 'reopened']);
});

test('required checks publish fixed job names', () => {
  const { jobs } = parse(workflow);
  assert.equal(jobs['platform-workspace'].name, 'Platform workspace (pnpm monorepo)');
  assert.equal(jobs['platform-contracts-e2e'].name, 'Platform contracts (E2E)');
});

// #2643: the PR guard (size, scope and PR intent) is required through the workspace verdict, on every event; a skipped or failed guard fails it.
test('required workspace verdict fails unless the PR guard succeeded', () => {
  const guardJob = workflow.split('  pr-guard:\n')[1].split('\n  # The required check')[0];
  assert.match(guardJob, /if: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.match(guardJob, /pull-requests: read\n\s+issues: read\n\s+actions: read/);
  assert.match(guardJob, /run: node \.github\/scripts\/pr-guard\.mjs/);
  assert.match(workflow, /node \.github\/scripts\/pr-guard\.mjs --self-test/);
  for (const GUARD of ['success', 'failure', 'cancelled', 'skipped', '']) {
    const run = spawnSync('bash', ['-e', '-c', verdict], {
      cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_EVENT_NAME: 'push', CODE: 'true', STATIC: 'success', TYPECHECK: 'success', TEST: 'success', INTEGRATION: 'success', GUARD },
    });
    assert.equal(run.status === 0, GUARD === 'success', `guard=${GUARD}`);
  }
});

test('mock-dist readers precede real production build; folded feature coverage stays required', () => {
  const staticJob = workflow.split('  platform-static:\n')[1].split('  platform-typecheck:\n')[0];
  const mock = staticJob.indexOf('- run: pnpm build');
  const lazy = staticJob.indexOf('pnpm check:lazy-chunks');
  const sdk = staticJob.indexOf('pnpm sdk:api');
  const negative = staticJob.indexOf('--force-mock-build');
  const real = staticJob.indexOf('run: pnpm --filter @ap/platform-web build:real-prod');
  assert.ok(mock >= 0 && mock < lazy && lazy < sdk && sdk < negative && negative < real);
  // #1678: the real build is followed by the same start-up check and by the edge image build with `nginx -t`.
  const realLazy = staticJob.indexOf('check-lazy-chunks.mjs apps/platform-web/dist');
  const edge = staticJob.indexOf('platform-release-web:ci nginx -t');
  assert.ok(real < realLazy && realLazy < edge);
  assert.match(staticJob, /docker build -f apps\/platform-web\/Dockerfile -t platform-release-web:ci \./);
  assert.match(staticJob, /docker run --rm --memory 256m platform-release-web:ci nginx -t/);
  // #4550: the same step asks the running image for its assets with and without `br`.
  assert.match(staticJob, /nginx -t\n\s+node ops\/platform-api\/edge\/brotli-image-check\.mjs platform-release-web:ci\n/);
  for (const name of ['Real build keeps heavy engines out of the start-up closure', 'Edge image builds and nginx -t passes']) {
    const step = staticJob.slice(staticJob.indexOf(`- name: ${name}`)).split('\n      - ')[0];
    // #2182: production-assembly checks run on main push and manual runs only, never on a PR.
    assert.match(step, /if: \$\{\{ env\.DOCS_ONLY != 'true' && github\.event_name != 'pull_request' \}\}/, name);
  }
  assert.match(staticJob, /fetch-depth: 0/);
  assert.match(staticJob, /FEATURE_LINT_BASE:.*pull_request.base.sha.*github.event.before/);
  assert.match(workflow, /pnpm exec turbo run test \$SHARD_FILTER/);
  assert.match(workflow, /if:.*needs\.changes\.outputs\.code \|\| ''\) != 'false'/);
  assert.match(workflow, /image: mirror.gcr.io\/pgvector\/pgvector:pg16/);
  assert.match(workflow, /bash ops\/platform-api\/scripts\/ci\/gate.sh integration --shard=\$\{\{ matrix.shard \}\}\/2/);
  assert.match(workflow, /Backend integration \(\$\{\{ matrix.shard \}\}\/2\)[\s\S]*?matrix:\n\s+shard: \[1, 2\]\n/);
  assert.equal(existsSync(new URL('../workflows/feedbackops.yml', import.meta.url)), false);
});

// #4665 (owner, 2026-12-24): the start-up size is also judged before the merge, without the type check that Platform typecheck already runs.
test('a PR that can change the app bundle builds the real bundle; main keeps the whole production build', () => {
  const staticJob = workflow.split('  platform-static:\n')[1].split('  platform-typecheck:\n')[0];
  const steps = staticJob.split('\n      - ');
  const step = (text) => { const found = steps.filter((s) => s.includes(text)); assert.equal(found.length, 1, text); return found[0]; };
  const onPr = step('pnpm --filter @ap/platform-web check:start-size');
  // #5083: the scan reads the real bundle right after its build, in the same step.
  assert.match(onPr, /check:start-size\n {10}node ops\/platform-api\/scripts\/release\/web-image-output-check\.mjs --dir apps\/platform-web\/dist(\n|$)/);
  const scan = readFileSync(new URL('../../tooling/sdk/build-output-scan.mjs', import.meta.url), 'utf8');
  assert.ok([...scan.matchAll(/from '([^']+)'/g)].every(([, from]) => from.startsWith('node:')), 'the classifier names this one file, so the scan imports nothing else of the repository');
  assert.match(onPr, /if: \$\{\{ env\.DOCS_ONLY != 'true' && github\.event_name == 'pull_request' && \(needs\.changes\.result == 'success' && needs\.changes\.outputs\.bundle \|\| ''\) != 'false' \}\}/);
  // Only the size gate and the guards inside that build. The marker check on the real output stays with the main push.
  assert.match(step('check-lazy-chunks.mjs apps/platform-web/dist'), /if: \$\{\{ env\.DOCS_ONLY != 'true' && github\.event_name != 'pull_request' \}\}/);
  assert.ok(!onPr.includes('continue-on-error'));
  assert.match(workflow, /\n      bundle: \$\{\{ steps\.classify\.outputs\.bundle \}\}\n/);
  // It overwrites the mock dist, so it comes after every reader of that one.
  assert.ok(staticJob.indexOf('pnpm sdk:api') < staticJob.indexOf('check:start-size') && staticJob.indexOf('check:prod-graph') < staticJob.indexOf('check:start-size'));
  assert.match(step('run: pnpm --filter @ap/platform-web build:real-prod'), /if: \$\{\{ env\.DOCS_ONLY != 'true' && github\.event_name != 'pull_request' \}\}/);
  const { scripts } = JSON.parse(readFileSync(new URL('../../apps/platform-web/package.json', import.meta.url), 'utf8'));
  assert.equal(scripts['build:real-prod'], 'node scripts/build-real-prod.mjs');
  assert.equal(scripts['check:start-size'], 'node scripts/build-real-prod.mjs --bundle-only');
  // The script itself, with a stand-in `pnpm` that prints what it was asked for: one flag leaves out the type checks, and a failure is passed on.
  const dir = mkdtempSync(join(tmpdir(), 'start-size-'));
  try {
    writeFileSync(join(dir, 'pnpm'), '#!/bin/sh\necho "$* | $AP_PLATFORM_ASSEMBLY"\nexit "$PNPM_EXIT"\n', { mode: 0o755 });
    const script = fileURLToPath(new URL('../../apps/platform-web/scripts/build-real-prod.mjs', import.meta.url));
    for (const [flags, asked] of [[['--bundle-only'], 'exec vite build'], [[], 'run build:prod']]) {
      for (const status of [0, 1]) {
        const run = spawnSync(process.execPath, [script, ...flags], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, PNPM_EXIT: String(status) } });
        assert.equal(run.stdout.trim(), `${asked} | ${join(dirname(script), '../src/real/http-assembly.tsx')}`);
        assert.equal(run.status, status);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// The runtime cycle gate of the static report also runs on a PR that changes SDK code; both callers fail on a cycle and only warn when the tool cannot run.
test('SDK runtime cycles fail a PR that changes the SDK, and main; a tool failure fails neither', () => {
  const { jobs } = parse(workflow);
  assert.equal(jobs['static-report'].if, "${{ !cancelled() && github.event_name != 'pull_request' }}");
  const dir = mkdtempSync(join(tmpdir(), 'sdk-cycles-'));
  const script = 'tooling/scripts/static-report.mjs';
  const callers = { 'platform-static': [script, '--runtime-cycles'], 'static-report': [script, '--out', `${dir}/static-report`] };
  try {
    // A stand-in `node` writes down the argument count and the arguments of each call, NUL after each, and exits with the status given for the self-test or for the report.
    writeFileSync(join(dir, 'node'), '#!/bin/sh\nprintf "%s\\0" "$#" "$@" >> "$CALLS"\ncase "$*" in *self-test) exit "$SELF_TEST_EXIT";; esac\nexit "$REPORT_EXIT"\n', { mode: 0o755 });
    for (const [job, report] of Object.entries(callers)) {
      const steps = jobs[job].steps.filter((step) => step.run?.includes('static-report.mjs'));
      assert.equal(steps.length, 1, job);
      assert.equal(steps[0].if, job === 'platform-static'
        ? "${{ env.DOCS_ONLY != 'true' && github.event_name == 'pull_request' && (needs.changes.result == 'success' && needs.changes.outputs.sdk || '') != 'false' }}" : undefined);
      assert.equal(steps[0]['continue-on-error'], undefined);
      const selfTest = `${script} --self-test`.split(' ');
      for (const [selfTestExit, reportExit, expected, calls] of [
        [0, 0, 0, [selfTest, report]], [0, 1, 0, [selfTest, report]], [0, 2, 2, [selfTest, report]], [0, 3, 3, [selfTest, report]], [1, 0, 1, [selfTest]],
      ]) {
        const log = join(dir, 'calls');
        writeFileSync(log, '');
        const run = spawnSync('bash', ['-e', '-c', steps[0].run], { encoding: 'utf8',
          env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, CALLS: log, SELF_TEST_EXIT: String(selfTestExit), REPORT_EXIT: String(reportExit) } });
        const label = `${job}: self-test ${selfTestExit}, report ${reportExit}`;
        assert.equal(run.status, expected, label);
        assert.deepEqual(readFileSync(log, 'utf8').split('\0').slice(0, -1), calls.flatMap((call) => [String(call.length), ...call]), label);
        assert.equal(run.stdout.includes('::warning::'), reportExit === 1, label);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// #1680: `Platform test` is split into shards. The last shard is "everything else", written only as exclusions, so it
// must exclude exactly what the other shards include plus @ap/platform-api (the integration job runs that suite).
function checkTestShards(yaml) {
  const job = parse(yaml).jobs['platform-test'];
  const shards = job.strategy.matrix.include.map(({ shard, filter, packages, workers }) => ({
    shard, filters: filter.trim().split(/\s+/).map(f => {
      assert.match(f, /^--filter=!?((?:@[\w.-]+\/)?[\w.-]+|\.\/[\w./-]+(?:\/\*)?)$/);
      return f.slice('--filter='.length);
    }), packages: Number(packages), workers: Number(workers),
  }));
  assert.deepEqual(shards.map(s => s.shard), [1, 2, 3, 4]);
  const included = shards.slice(0, -1).flatMap(s => s.filters);
  assert.ok(included.every(f => !f.startsWith('!')), 'only the last shard may exclude');
  const excluded = shards.at(-1).filters;
  assert.ok(excluded.every(f => f.startsWith('!')), 'the last shard is exclusions only');
  assert.deepEqual(excluded.map(f => f.slice(1)).sort(), ['@ap/platform-api', ...included].sort());
  const { packages: paths } = parse(readFileSync(new URL('../../pnpm-workspace.yaml', import.meta.url), 'utf8'));
  const manifests = execFileSync('git', ['ls-files', '-z', '*/package.json'], { cwd: root, encoding: 'utf8' })
    .split('\0').filter(file => file && paths.some(pattern => matchesGlob(dirname(file), pattern)));
  assert.ok(manifests.length > 0, 'workspace package inventory must be nonempty');
  for (const file of manifests) {
    const { name } = JSON.parse(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'));
    const matches = (filter) => filter.startsWith('./') ? matchesGlob(dirname(file), filter.slice(2)) : name === filter;
    const memberships = shards.filter(({ filters }) => filters[0].startsWith('!')
      ? !filters.some(filter => matches(filter.slice(1)))
      : filters.some(matches)).map(({ shard }) => shard);
    assert.equal(memberships.length, name === '@ap/platform-api' ? 0 : 1, `${name} matches shards ${memberships.join(', ')}`);
  }
  // Packages at once × workers of each = the runner's 4 vCPUs, and turbo gets that package count (#4683).
  for (const s of shards) assert.equal(s.packages * s.workers, 4, `shard ${s.shard} workers`);
  assert.equal(job.env.VITEST_MAX_WORKERS, '${{ matrix.workers }}');
  const runs = job.steps.find(step => step.name?.startsWith('Test (shard')).run.split('\n').filter(line => line.includes('turbo run test'));
  assert.ok(runs.length > 0 && runs.every(line => line.includes(' $SHARD_FILTER --concurrency=${{ matrix.packages }}')), 'every test command sets the package count');
  assert.match(job.steps.find(step => step.uses?.startsWith('actions/cache/restore@')).with.key, /^turbo-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-node\$\{\{ hashFiles\('\.nvmrc'\) \}\}-test-\$\{\{ matrix\.shard \}\}-/);
}

test('Platform test shards cover every package once', () => {
  checkTestShards(workflow);
  // Keep the exclusion list mirrored but add a directory whose package is already selected by name.
  const overlap = workflow.replaceAll('./menus/mars/*', './menus/mars/* --filter=./packages/feature/screens')
    .replace('--filter=!./menus/mars/* --filter=./packages/feature/screens',
      '--filter=!./menus/mars/* --filter=!./packages/feature/screens');
  assert.throws(() => checkTestShards(overlap), /@ap\/feature-screens.*shards 1, 3/);
});

// Model just the workflow forms used here. Reject unsupported expressions or matrix forms.
const guardedOutput = /needs\.changes\.result == 'success' && needs\.changes\.outputs\.(\w+) \|\| '([^']*)'/;
const comparableOutput = new RegExp(`\\(${guardedOutput.source}\\)`, 'g');
const resultGuard = (key, fallback, outputs) => outputs[key] || fallback;

function workflowJobs(yaml) {
  const { jobs } = parse(yaml);
  assert.ok(jobs && typeof jobs === 'object' && !Array.isArray(jobs) && Object.keys(jobs).length > 0, 'missing jobs mapping');
  return new Map(Object.entries(jobs).map(([id, job]) => {
    const needs = typeof job.needs === 'string' ? [job.needs] : job.needs ?? [];
    assert.ok(Array.isArray(needs) && needs.every(need => Object.hasOwn(jobs, need)), `unsupported needs for ${id}`);
    let size = 1;
    if (Object.hasOwn(job, 'strategy')) {
      const matrix = job.strategy?.matrix;
      assert.ok(matrix && typeof matrix === 'object' && !Array.isArray(matrix), `missing or unsupported matrix for ${id}`);
      if (Object.hasOwn(matrix, 'include')) {
        assert.equal(Object.keys(matrix).length, 1, `unsupported matrix include for ${id}`);
        assert.ok(Array.isArray(matrix.include) && matrix.include.every(row => row && typeof row === 'object' && !Array.isArray(row)),
          `unsupported matrix row for ${id}`);
        size = matrix.include.length;
      } else {
        const axes = Object.entries(matrix);
        assert.ok(axes.length && !Object.hasOwn(matrix, 'exclude'), `missing or unsupported matrix axes for ${id}`);
        for (const [key, value] of axes) {
          if (Array.isArray(value)) {
            assert.ok(value.length > 0, `empty matrix axis ${id}.${key}`);
            size *= value.length;
          } else {
            const dynamic = new RegExp(`^\\$\\{\\{ fromJSON\\(${guardedOutput.source}\\) \\}\\}$`).exec(value);
            assert.ok(dynamic && dynamic[1] === 'e2e_shards', `unsupported matrix axis ${id}.${key}`);
            const fallback = JSON.parse(dynamic[2]);
            assert.ok(Array.isArray(fallback) && fallback.length > 0, `invalid matrix fallback for ${id}.${key}`);
            size *= Math.max(fallback.length, maxPrE2eShards);
          }
        }
      }
      assert.ok(Number.isSafeInteger(size) && size > 0, `invalid matrix size for ${id}`);
    }
    return [id, { needs, condition: job.if, size, limit: job.strategy?.['max-parallel'] }];
  }));
}

// `changesResult` 'failure' models a failed Changes job: GitHub drops its outputs, so each guard yields '' whatever `outputs` holds.
function prJobActive(condition, outputs, changesResult = 'success', event = 'pull_request') {
  if (condition === undefined) return true;
  assert.match(condition, /^\$\{\{ .+ \}\}$/);
  const evalTerm = (term) => {
    if (term === '!cancelled()' || term === 'failure()') return true;
    if (/^needs\.[\w-]+\.result == 'success'$/.test(term)) return changesResult === 'success';
    const match = /^\(?((?:github\.event_name|changes\.\w+))\)? (==|!=) '([^']*)'$/.exec(term);
    assert.ok(match, `unsupported job condition term: ${term}`);
    const key = match[1].replace(/^changes\./, '');
    const value = key !== 'github.event_name' ? resultGuard(key, '', changesResult === 'success' ? outputs : {}) : event;
    return (value === match[3]) === (match[2] === '==');
  };
  return condition.slice(4, -3).trim().replace(comparableOutput, (expression, key, fallback) => {
    assert.equal(fallback, '', `unsupported comparison fallback: ${expression}`);
    return `changes.${key}`;
  }).split(' && ').map((term) => {
    if (term.startsWith('(') && term.endsWith(')')) return term.slice(1, -1).split(' || ').map(evalTerm).some(Boolean);
    return evalTerm(term);
  }).every(Boolean);
}

function prSlots(jobs, partialOutputs, changesResult = 'success') {
  const outputs = changesResult === 'success' ? partialOutputs : {};
  const weight = ({ size, limit }) => {
    if (limit === undefined) return size;
    if (Number.isSafeInteger(limit) && limit > 0) return Math.min(size, limit);
    const match = new RegExp(`^\\$\\{\\{ github\\.event_name != 'pull_request' && \\d+ \\|\\| fromJSON\\(${guardedOutput.source}\\) \\}\\}$`).exec(limit);
    assert.ok(match && ['e2e_parallel', 'integration_parallel'].includes(match[1]), `unsupported matrix max-parallel: ${limit}`);
    const count = Number(resultGuard(match[1], match[2], outputs));
    assert.ok(Number.isSafeInteger(count) && count > 0, `invalid matrix max-parallel: ${count}`);
    return Math.min(size, count);
  };
  const ancestors = (id) => new Set(jobs.get(id).needs.flatMap((need) => [need, ...ancestors(need)]));
  const candidates = [...jobs].map(([id, job]) => ({
    id, after: ancestors(id), weight: weight(job), active: prJobActive(job.condition, outputs),
  })).filter(job => job.active);
  const peak = ([first, ...rest]) => {
    if (!first) return 0;
    const independent = rest.filter((job) => !first.after.has(job.id) && !job.after.has(first.id));
    return Math.max(peak(rest), first.weight + peak(independent));
  };
  return peak(candidates);
}

function assertPrBudget(jobs, limit, outputs, changesResult) {
  const slots = prSlots(jobs, outputs, changesResult);
  assert.ok(slots <= limit, `PR can use ${slots} runner slots (budget ${limit}) with ${JSON.stringify(outputs)}`);
}

const stepOutputExpr = /^\$\{\{ steps\.([\w-]+)\.outputs\.(\w+) \}\}$/;

// Model the real `changes` job chain in ci.yml: classifier step → selector step env → changes job outputs.
function resolveChangesJob(yaml, { isPr = true, classify, e2e }) {
  const changesJob = parse(yaml).jobs?.changes;
  assert.ok(changesJob && Array.isArray(changesJob.steps), 'missing changes job steps');
  const classifyIdx = changesJob.steps.findIndex((step) => typeof step.run === 'string' && step.run.includes('.github/scripts/classify-changes.mjs'));
  const selectorIdx = changesJob.steps.findIndex((step) => typeof step.run === 'string' && step.run.includes('.github/scripts/select-e2e.mjs'));
  assert.ok(classifyIdx >= 0, 'missing classify-changes.mjs step in changes job');
  assert.ok(selectorIdx >= 0, 'missing select-e2e.mjs step in changes job');
  assert.ok(classifyIdx < selectorIdx, 'classify-changes.mjs step must precede select-e2e.mjs');
  const classifyStep = changesJob.steps[classifyIdx];
  const selectorStep = changesJob.steps[selectorIdx];
  assert.ok(classifyStep.id, 'classify step must declare an id');
  assert.ok(selectorStep.id, 'selector step must declare an id');

  const stepOutputs = {
    [classifyStep.id]: Object.fromEntries(Object.entries(classify).map(([k, v]) => [k, String(v)])),
  };
  const resolveStepRef = (expr, allowedSteps) => {
    const match = stepOutputExpr.exec(String(expr).trim());
    if (!match) return undefined;
    const [, stepId, key] = match;
    if (!allowedSteps.has(stepId)) return undefined;
    return stepOutputs[stepId]?.[key];
  };

  const priorSteps = new Set([classifyStep.id]);
  const selectorEnv = {};
  for (const [key, value] of Object.entries(selectorStep.env ?? {})) {
    const text = String(value);
    selectorEnv[key] = text.includes('steps.') ? resolveStepRef(text, priorSteps) : text;
  }

  const limits = matrixParallel({
    isPr,
    server: selectorEnv.SERVER,
    e2e: e2e.e2e,
    total: e2e.total ?? 1,
  });
  stepOutputs[selectorStep.id] = Object.fromEntries(
    Object.entries({
      e2e: e2e.e2e,
      e2e_base_path: e2e.e2e_base_path ?? 'false',
      e2e_storybook: e2e.e2e_storybook ?? 'false',
      e2e_perf: e2e.e2e_perf ?? 'false',
      e2e_shards: e2e.e2e_shards ?? '[1]',
      e2e_total: String(e2e.total ?? 1),
      e2e_kit: String(!isPr),
      ...limits,
    }).map(([k, v]) => [k, String(v)]),
  );

  const allSteps = new Set(changesJob.steps.map((step) => step.id).filter(Boolean));
  const outputs = {};
  for (const [outKey, expr] of Object.entries(changesJob.outputs ?? {})) {
    const match = stepOutputExpr.exec(String(expr).trim());
    assert.ok(match, `unsupported changes.outputs.${outKey} expression: ${expr}`);
    const [, stepId, key] = match;
    assert.ok(allSteps.has(stepId), `changes.outputs.${outKey} references unknown step ${stepId}`);
    if (Object.hasOwn(stepOutputs, stepId) && stepOutputs[stepId][key] !== undefined) {
      outputs[outKey] = stepOutputs[stepId][key];
    }
  }
  return { selectorEnv, outputs };
}

// Evaluate a required aggregate job's `if:` under GitHub Actions status-function rules:
// omitting a status function (`always()`, `cancelled()`, `success()`, `failure()`) makes GitHub prepend `success() &&`,
// which skips the job whenever any prerequisite failed or was skipped.
function requiredAggregateRuns(condition, { event, cancelled = false, needResults, outputs = {} }) {
  const allSucceeded = needResults.every((result) => result === 'success');
  const anyFailed = needResults.some((result) => result === 'failure');
  if (condition === undefined) return !cancelled && allSucceeded;
  assert.match(condition, /^\$\{\{ .+ \}\}$/);
  const expr = condition.slice(4, -3).trim();
  const hasStatusFn = /\b(?:always|cancelled|success|failure)\(\)/.test(expr);
  const terms = expr
    .replace(comparableOutput, (expression, key, fallback) => {
      assert.equal(fallback, '', `unsupported comparison fallback: ${expression}`);
      return `changes.${key}`;
    })
    .split(' && ');
  const evalTerm = (term) => {
    if (term === 'always()') return true;
    if (term === '!cancelled()') return !cancelled;
    if (term === 'cancelled()') return cancelled;
    if (term === 'success()') return !cancelled && allSucceeded;
    if (term === 'failure()') return !cancelled && anyFailed;
    const match = /^(github\.event_name|changes\.(\w+)) (==|!=) '([^']+)'$/.exec(term);
    assert.ok(match, `unsupported required aggregate condition term: ${term}`);
    const value = match[2] ? resultGuard(match[2], '', outputs) : event;
    return (value === match[4]) === (match[3] === '==');
  };
  const explicit = terms.every(evalTerm);
  return hasStatusFn ? explicit : (!cancelled && allSucceeded && explicit);
}

test('changes job wires classifier step → selector env SERVER → job outputs → consumers', () => {
  const parsed = parse(workflow);
  const jobs = workflowJobs(workflow);
  const consumed = new Set([...workflow.matchAll(/needs\.changes\.outputs\.(\w+)/g)].map(([, key]) => key));
  const declared = new Set(Object.keys(parsed.jobs.changes.outputs ?? {}));
  assert.deepEqual([...consumed].filter((key) => !declared.has(key)), [], 'every consumed changes output must be declared on jobs.changes.outputs');

  // Non-server PR with multi-shard E2E: classifier's server=false must reach select-e2e.mjs so E2E gets 3 parallel shards instead of 2.
  const nonServerMultiE2e = resolveChangesJob(workflow, {
    isPr: true,
    classify: { code: 'true', server: 'false' },
    e2e: { e2e: 'all', total: 8, e2e_shards: '[1,2,3,4,5,6,7,8]' },
  });
  assert.equal(nonServerMultiE2e.selectorEnv.SERVER, 'false', 'selector step must receive SERVER from classify step');
  assert.equal(nonServerMultiE2e.outputs.server, 'false');
  assert.equal(nonServerMultiE2e.outputs.e2e_parallel, '3', 'non-server multi-shard E2E must not be throttled to 2');
  assert.equal(prJobActive(jobs.get('feature-integration').condition, nonServerMultiE2e.outputs), false);
  assert.equal(prJobActive(jobs.get('platform-contracts-e2e-shard').condition, nonServerMultiE2e.outputs), true);
  assert.equal(prSlots(jobs, nonServerMultiE2e.outputs), 9);

  // Server-only PR: jobs.changes.outputs must publish integration_parallel.
  const serverOnly = resolveChangesJob(workflow, {
    isPr: true,
    classify: { code: 'true', server: 'true' },
    e2e: { e2e: 'none', total: 1 },
  });
  assert.equal(serverOnly.selectorEnv.SERVER, 'true');
  assert.equal(serverOnly.outputs.server, 'true');
  assert.equal(serverOnly.outputs.integration_parallel, '2', 'server-only PR must publish integration_parallel=2');
  assert.equal(prJobActive(jobs.get('feature-integration').condition, serverOnly.outputs), true);
  assert.equal(prJobActive(jobs.get('platform-contracts-e2e-shard').condition, serverOnly.outputs), false);
  assert.equal(prSlots(jobs, serverOnly.outputs), 8);

  const storybookOnly = resolveChangesJob(workflow, {
    classify: { code: 'true', server: 'false' },
    e2e: { e2e: 'none', e2e_storybook: 'true' },
  });
  assert.equal(storybookOnly.outputs.e2e_storybook, 'true', 'the shard and the verdict must see Storybook selection');
  assert.equal(storybookOnly.outputs.e2e_shards, '[1]');
  assert.equal(prJobActive(jobs.get('platform-contracts-e2e-shard').condition, storybookOnly.outputs), true);
  const shardSteps = parsed.jobs['platform-contracts-e2e-shard'].steps;
  const aggregateEnv = parsed.jobs['platform-contracts-e2e'].env;
  const storybookAndBase = { ...storybookOnly.outputs, e2e: 'base-path-only', e2e_base_path: 'true' };
  for (const condition of [
    shardSteps.find(step => step.name === 'Run contracts').if,
    shardSteps.find(step => step.with?.name?.startsWith('platform-e2e-blob-')).if,
    aggregateEnv.MERGE_REPORT,
  ]) {
    assert.equal(prJobActive(condition, storybookOnly.outputs), false, condition);
    assert.equal(prJobActive(condition, storybookAndBase), false, condition);
    assert.equal(prJobActive(condition, nonServerMultiE2e.outputs), true, condition);
    assert.equal(prJobActive(condition, {}), true, condition);
  }
  assert.equal(prJobActive(aggregateEnv.BASE_ONLY, storybookOnly.outputs), false);
  assert.equal(prJobActive(aggregateEnv.BASE_ONLY, storybookAndBase), true);

  // #4443: `launch.live.mjs` needs the Playwright image's browser, so it runs on shard 1 of a PR that changes the benchmark scripts,
  // and the required verdict then needs that shard's result. Platform static runs `*.test.mjs` under scripts/perf only.
  const perfOnly = resolveChangesJob(workflow, { classify: { code: 'true', server: 'false' }, e2e: { e2e: 'none', e2e_perf: 'true' } });
  assert.equal(perfOnly.outputs.e2e_perf, 'true', 'the shard job and the verdict must see the benchmark launch selection');
  assert.equal(perfOnly.outputs.e2e_shards, '[1]', 'a benchmark-script-only PR runs one shard');
  assert.equal(prJobActive(jobs.get('platform-contracts-e2e-shard').condition, perfOnly.outputs), true, 'a benchmark-script-only PR runs the shard job');
  assert.equal(prJobActive(jobs.get('platform-contracts-e2e-shard').condition, serverOnly.outputs), false);
  // Six workspace jobs, two integration shards and the one E2E shard: a server PR that also changes the benchmark scripts stays inside the budget.
  const perfServer = resolveChangesJob(workflow, { classify: { code: 'true', server: 'true' }, e2e: { e2e: 'none', e2e_perf: 'true' } });
  assertPrBudget(jobs, JSON.parse(readFileSync(new URL('../ci-budget.json', import.meta.url), 'utf8')).maxParallelPrJobs, perfServer.outputs);
  const launchStep = parsed.jobs['platform-contracts-e2e-shard'].steps.find(step => step.name === 'Action-speed benchmark launch check');
  assert.match(launchStep?.run ?? '', /node --test apps\/platform-e2e\/scripts\/perf\/launch\.live\.mjs/, 'the launch check runs in the Playwright image job');
  // The launch check runs on shard 1 after the image guard, and in the full E2E fallback (a failed Changes job, like the Storybook step) so the
  // required verdict cannot pass without it.
  const launchGuard = "${{ matrix.shard == 1 && !cancelled() && steps.playwright-image.outcome == 'success' && ";
  assert.ok(launchStep.if.startsWith(launchGuard), 'the launch check runs on shard 1 after the image guard');
  const launchCondition = `${'$'}{{ ${launchStep.if.slice(launchGuard.length)}`;
  assert.equal(prJobActive(launchCondition, perfOnly.outputs), true, 'a benchmark-script PR runs the launch check');
  assert.equal(prJobActive(launchCondition, serverOnly.outputs), false, 'other PRs do not run the launch check');
  assert.equal(prJobActive(launchCondition, { e2e: 'none', e2e_perf: 'false' }), false, 'an explicit false skips the launch check');
  assert.equal(prJobActive(launchCondition, perfOnly.outputs, 'failure'), true, 'a failed Changes job with partial outputs still runs the launch check');
  assert.equal(prJobActive(launchCondition, {}, 'failure'), true, 'a failed Changes job without outputs still runs the launch check');
  const shardVerdict = parsed.jobs['platform-contracts-e2e'].steps.find(step => step.name === 'Shard verdict');
  assert.equal(shardVerdict.env.E2E_PERF, "${{ needs.changes.result == 'success' && needs.changes.outputs.e2e_perf || '' }}", 'the verdict reads the benchmark launch selection');
  const staticJob = parsed.jobs['platform-static'].steps.flatMap(step => typeof step.run === 'string' ? step.run.split('\n') : []);
  const perfLines = staticJob.filter(line => line.includes('node --test') && line.includes('apps/platform-e2e/scripts/perf/'));
  assert.equal(perfLines.length, 1, 'Platform static runs the benchmark unit tests once');
  // C19: the step is Node's own quoted glob. No shell expansion and no filter: a shell command that selects test files failed CI twice.
  assert.equal(perfLines[0].trim(), "node --test 'apps/platform-e2e/scripts/perf/*.test.mjs'", 'Platform static runs the quoted glob and nothing else');
  assert.ok(!staticJob.some(line => line.includes('launch.live.mjs') && !line.trimStart().startsWith('#')), 'Platform static must not run the live-browser launch file');
  // The glob is safe only while no file it matches launches a browser: the live check keeps a name outside `*.test.mjs`.
  const perfDir = new URL('../../apps/platform-e2e/scripts/perf/', import.meta.url);
  const perfFiles = readdirSync(perfDir);
  assert.ok(existsSync(new URL('launch.live.mjs', perfDir)), 'launch.live.mjs exists beside the unit tests');
  assert.match(readFileSync(new URL('launch.live.mjs', perfDir), 'utf8'), /from '@playwright\/test'/, 'launch.live.mjs is the browser-launching check');
  const launchesBrowser = source => /from ['"]@playwright\/test['"]|chromium\.launch\(/.test(source);
  for (const name of perfFiles.filter(file => file.endsWith('.test.mjs'))) {
    assert.equal(launchesBrowser(readFileSync(new URL(name, perfDir), 'utf8')), false, `${name} matches the Platform static glob and must not launch a browser`);
  }

  // Server PR with multi-shard E2E: both suites share 2 + 2 through the published outputs.
  const bothSuites = resolveChangesJob(workflow, {
    isPr: true,
    classify: { code: 'true', server: 'true' },
    e2e: { e2e: 'all', total: 8, e2e_shards: '[1,2,3,4,5,6,7,8]' },
  });
  assert.equal(bothSuites.outputs.e2e_parallel, '2');
  assert.equal(bothSuites.outputs.integration_parallel, '2');
  assert.equal(prSlots(jobs, bothSuites.outputs), 10);
});

test('both required aggregate jobs run on live events when a prerequisite failed or was skipped', () => {
  const parsed = parse(workflow);
  const required = [
    { id: 'platform-workspace', name: 'Platform workspace (pnpm monorepo)', verdictSteps: ['All workspace gates succeeded'] },
    { id: 'platform-contracts-e2e', name: 'Platform contracts (E2E)', verdictSteps: ['SDK upgrade verdict', 'Shard verdict'] },
  ];
  const needMatrices = [
    ['success', 'success'],
    ['success', 'failure'],
    ['success', 'skipped'],
    ['failure', 'skipped'],
    ['skipped', 'skipped'],
  ];
  const outputStates = [
    { code: 'true', server: 'true', e2e: 'all' },
    { code: 'true', server: 'false', e2e: 'none' },
    { code: 'false', server: 'false', e2e: 'none' },
    {},
  ];
  for (const { id, name, verdictSteps } of required) {
    const job = parsed.jobs[id];
    assert.ok(job, `missing required aggregate job ${id}`);
    assert.equal(job.name, name);
    for (const event of ['pull_request', 'push', 'workflow_dispatch']) {
      for (const needResults of needMatrices) {
        for (const outputs of outputStates) {
          assert.equal(
            requiredAggregateRuns(job.if, { event, cancelled: false, needResults, outputs }),
            true,
            `${id} skipped on ${event} with needs=${JSON.stringify(needResults)} outputs=${JSON.stringify(outputs)}`,
          );
        }
      }
      for (const stepName of verdictSteps) {
        const step = job.steps.find((s) => s.name === stepName);
        assert.ok(step, `missing verdict step "${stepName}" in ${id}`);
        if (step.if !== undefined) {
          assert.equal(
            requiredAggregateRuns(step.if, { event, cancelled: false, needResults: ['failure', 'skipped'], outputs: { code: 'false', server: 'false', e2e: 'none' } }),
            true,
            `${id} step "${stepName}" skipped on ${event}`,
          );
        }
      }
    }
  }
});

test('PR job graph stays within the CI runner slot budget', () => {
  const budget = JSON.parse(readFileSync(new URL('../ci-budget.json', import.meta.url), 'utf8'));
  const jobs = workflowJobs(workflow);
  const wired = (classify, e2e) => resolveChangesJob(workflow, { isPr: true, classify: { sdk: 'true', ...classify }, e2e }).outputs;
  const scenarios = [
    ...['true', ''].flatMap((code) => ['true', 'false', ''].flatMap((server) =>
      ['all', 'none', 'base-path-only', 'contract-shell.spec.ts', ''].map((e2e) =>
        wired({ code, server }, { e2e })))),
    wired({ code: 'false', server: 'false' }, { e2e: 'none' }),
    { code: '', server: '', e2e: '' }, // The entire changes job failed and only YAML fallbacks are available.
    // #3471, #4032: a large selection splits into up to eight shards; non-server PRs run three at once, server PRs share 2 + 2.
    ...['true', 'false'].map((server) =>
      wired({ code: 'true', server }, { e2e: 'contract-workspace.spec.ts contract-shell.spec.ts', total: 8 })),
  ];
  for (const outputs of scenarios) assertPrBudget(jobs, budget.maxParallelPrJobs, outputs);
  // #3100, #3471, #4032, #4451: E2E alone runs up to 3 shards; integration has 2; a server PR with a 1-shard E2E runs 2 + 1;
  // when both need multiple shards (or changes fails), each gets 2 so 6 workspace + 4 = budget.
  const screenSelection = wired({ code: 'true', server: 'false' }, { e2e: 'contract-shell.spec.ts', total: 1 });
  const screenFailSafe = wired({ code: 'true', server: 'false' }, { e2e: 'all', total: 8, e2e_shards: '[1,2,3,4,5,6,7,8]' });
  assert.equal(prSlots(jobs, screenFailSafe) - prSlots(jobs, screenSelection), 2);
  const serverOnly = wired({ code: 'true', server: 'true' }, { e2e: 'none', total: 1 });
  assert.equal(prSlots(jobs, serverOnly), 8);
  const serverPlusSmallE2e = wired({ code: 'true', server: 'true' }, { e2e: 'contract-shell.spec.ts', total: 1 });
  assert.equal(prSlots(jobs, serverPlusSmallE2e), 9);
  const both = wired({ code: 'true', server: 'true' }, { e2e: 'all', total: 8, e2e_shards: '[1,2,3,4,5,6,7,8]' });
  assert.equal(both.e2e_parallel, '2');
  assert.equal(both.integration_parallel, '2');
  assert.equal(prSlots(jobs, both), budget.maxParallelPrJobs);
  assert.equal(prSlots(jobs, {}, 'failure'), budget.maxParallelPrJobs);
  assert.equal(prSlots(workflowJobs('jobs:\n  setup:\n    runs-on: ubuntu-latest\n  a:\n    needs: setup\n  b:\n    needs: setup\n'), {}), 2);
});

test('push and dispatch publish the full E2E selection and parallelism even with SERVER=false', () => {
  const script = fileURLToPath(new URL('./select-e2e.mjs', import.meta.url));
  for (const event of ['push', 'workflow_dispatch']) {
    const output = execFileSync(process.execPath, [script], {
      env: { EVENT: event, FULL_INPUT: 'false', SERVER: 'false' }, encoding: 'utf8',
    });
    assert.match(output, /^e2e=all$/m, event);
    assert.match(output, /^e2e_shards=\[1,2,3,4,5,6,7,8\]$/m, event);
    assert.match(output, /^e2e_parallel=8$/m, event);
    assert.match(output, /^integration_parallel=2$/m, event);
  }
});

// Push and dispatch run every shard together: main CI time is merge speed for batched merges, so the PR budget must not throttle them.
function nonPrShortfalls(jobs) {
  return [...jobs].filter(([, job]) => typeof job.limit === 'string').flatMap(([id, job]) => {
    const match = /^\$\{\{ github\.event_name != 'pull_request' && (\d+) \|\| /.exec(job.limit);
    assert.ok(match, `${id}: max-parallel must give push and dispatch a fixed limit: ${job.limit}`);
    return Number(match[1]) < job.size ? [`${id}: ${match[1]} < ${job.size}`] : [];
  });
}

test('push and dispatch run every matrix shard at once and are never cancelled', () => {
  const jobs = workflowJobs(workflow);
  assert.ok([...jobs.values()].filter((job) => typeof job.limit === 'string').length >= 2, 'both suite matrices declare a limit');
  assert.deepEqual(nonPrShortfalls(jobs), []);
  const throttled = workflow.replace("github.event_name != 'pull_request' && 8 ||", "github.event_name != 'pull_request' && 2 ||");
  assert.notEqual(throttled, workflow);
  assert.notDeepEqual(nonPrShortfalls(workflowJobs(throttled)), []);
  const throttledIntegration = workflow.replace("github.event_name != 'pull_request' && 2 ||", "github.event_name != 'pull_request' && 1 ||");
  assert.notEqual(throttledIntegration, workflow);
  assert.notDeepEqual(nonPrShortfalls(workflowJobs(throttledIntegration)), []);
  // Only a superseded PR run is cancelled; a manual run has its own group.
  assert.match(workflow, /^  cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m);
  assert.match(workflow, /^  group: .*github\.event_name == 'workflow_dispatch' && 'dispatch-'/m);
});

test('quoted strategy keys still count all ten slots in the busiest staged wave', () => {
  const yaml = `jobs:
  setup:
    runs-on: ubuntu-latest
  matrix:
    needs: [setup]
    'strategy':
      max-parallel: 8
      matrix:
        shard: [1, 2, 3, 4, 5, 6, 7, 8, 9]
  parallel:
    needs: setup
  finish:
    needs: [matrix, parallel]
`;
  assertPrBudget(workflowJobs(yaml), 9, {});
  assert.equal(prSlots(workflowJobs(yaml), {}), 9);
  const wider = yaml.replace('max-parallel: 8', 'max-parallel: 9');
  assert.throws(() => assertPrBudget(workflowJobs(wider), 9, {}), /PR can use 10 runner slots/);
  assert.throws(() => workflowJobs(yaml.replace('[1, 2, 3, 4, 5, 6, 7, 8, 9]', '\${{ fromJSON(vars.SHARDS) }}')), /unsupported matrix axis/);
  assert.throws(() => prSlots(workflowJobs(yaml.replace('  parallel:', '  parallel:\n    if: \${{ inputs.optional }}')), {}),
    /unsupported job condition/);
});

// #1951: the Node version lives in .nvmrc only, so a Node upgrade is one edit and no job runs a stale version.
test('every setup-node step reads .nvmrc', () => {
  for (const name of ['ci.yml', 'pages.yml', 'intro-archive.yml', 'css-selectors.yml']) {
    const text = readFileSync(new URL(`../workflows/${name}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /node-version:\s/, `${name} hardcodes node-version`);
    assert.doesNotMatch(text, /node\d+\.\d+\.\d+/, `${name} hardcodes a Node version in a cache key`);
    const setups = text.match(/uses: actions\/setup-node@/g)?.length ?? 0;
    const files = text.match(/node-version-file: \.nvmrc/g)?.length ?? 0;
    assert.equal(files, setups, `${name}: every setup-node step needs node-version-file: .nvmrc`);
  }
});

test('every resolved @types/node dependency in pnpm-lock.yaml matches the .nvmrc major version', () => {
  const nvmrc = readFileSync(new URL('../../.nvmrc', import.meta.url), 'utf8').trim();
  const nvmrcMajor = /^v?(\d+)(?:\.\d+(?:\.\d+)?)?$/.exec(nvmrc)?.[1];
  assert.ok(nvmrcMajor, `.nvmrc must declare a Node version, got ${JSON.stringify(nvmrc)}`);

  const lockfile = parse(readFileSync(new URL('../../pnpm-lock.yaml', import.meta.url), 'utf8'));
  const importers = lockfile?.importers;
  assert.ok(
    importers && typeof importers === 'object' && !Array.isArray(importers) && Object.keys(importers).length > 0,
    'pnpm-lock.yaml must declare importers',
  );

  const depFields = ['dependencies', 'devDependencies', 'optionalDependencies'];
  let checked = 0;
  const offending = [];

  for (const [importer, fields] of Object.entries(importers)) {
    if (!fields || typeof fields !== 'object') continue;
    for (const field of depFields) {
      const deps = fields[field];
      if (!deps || typeof deps !== 'object') continue;
      for (const [key, entry] of Object.entries(deps)) {
        const version = typeof entry?.version === 'string' ? entry.version : '';
        const resolved = version.startsWith('@types/node@')
          ? version.slice('@types/node@'.length)
          : key === '@types/node'
            ? version
            : null;
        if (resolved === null) continue;
        checked++;
        const major = /^(\d+)\./.exec(resolved)?.[1];
        if (major !== nvmrcMajor) {
          offending.push(`${importer} (${field}.${key}): ${JSON.stringify(entry?.version)}`);
        }
      }
    }
  }

  assert.ok(checked > 0, 'expected at least one resolved @types/node importer dependency in pnpm-lock.yaml');
  assert.deepEqual(
    offending,
    [],
    `resolved @types/node in pnpm-lock.yaml must match .nvmrc major ${nvmrcMajor} (${nvmrc}):\n${offending.join('\n')}`,
  );
});

// #1951: typecheck is its own job beside Platform static, and the required aggregate fails when it does.
test('typecheck runs in its own job, not in Platform static', () => {
  const staticJob = workflow.split('  platform-static:\n')[1].split('  platform-typecheck:\n')[0];
  const typecheckJob = workflow.split('  platform-typecheck:\n')[1].split('\n  platform-test:\n')[0];
  assert.doesNotMatch(staticJob, /pnpm typecheck/);
  assert.match(typecheckJob, /needs: changes\n/);
  assert.match(typecheckJob, /if: \$\{\{ !cancelled\(\) \}\}/);
  assert.match(typecheckJob, /pnpm typecheck --concurrency=4/);
  assert.match(typecheckJob, /-typecheck-\$\{\{ github\.sha \}\}/);
  assert.match(aggregate, /"typecheck=\$TYPECHECK"/);
});

// #4917: the longest static step runs in the typecheck job. Once, and nothing may hide its failure; each of the two results shows when the other failed.
test('static-extra runs once, after the typecheck in its job, and a failure of either is reported', () => {
  const { jobs } = parse(workflow);
  const callers = Object.entries(jobs).flatMap(([id, job]) => (job.steps ?? []).filter((step) => step.run?.includes('gate.sh static-extra')).map((step) => [id, step]));
  assert.deepEqual(callers.map(([id]) => id), ['platform-typecheck']);
  const [[, extra]] = callers;
  const { steps } = jobs['platform-typecheck'];
  assert.equal(extra.run, 'bash ops/platform-api/scripts/ci/gate.sh static-extra');
  const typecheck = steps.find((step) => String(step.run ?? '').includes('pnpm typecheck --concurrency=4') && !step.name?.includes('5.9'));
  assert.equal(typecheck.if, "${{ env.DOCS_ONLY != 'true' }}");
  // Without `!cancelled()` a type error would skip it; without the install it could only fail for that reason.
  assert.equal(extra.if, "${{ !cancelled() && steps.install.outcome == 'success' }}");
  const install = steps.find((step) => step.id === 'install');
  assert.deepEqual(steps.filter((step) => [install, typecheck, extra].includes(step)), [install, typecheck, extra]);
  assert.equal(install.run, 'pnpm install --frozen-lockfile');
  assert.equal(install.if, "${{ env.DOCS_ONLY != 'true' }}");
  for (const owner of [jobs['platform-typecheck'], install, typecheck, extra]) assert.equal(owner['continue-on-error'], undefined);
});

test('SDK drift reports on PR; declared drift passes on main push and workflow_dispatch (#3489)', () => {
  const step = workflow.slice(workflow.indexOf('- name: SDK public API snapshots')).split('\n      # #430:')[0];
  assert.match(step, /if \[ "\$\{\{ github\.event_name == 'pull_request'/);
  assert.match(step, /pnpm sdk:api --report/);
  assert.match(step, /else\n\s+pnpm sdk:api --declared\n/);
  assert.match(step, /pnpm sdk:api --self-test/);
  assert.match(step, /pnpm sdk:test/);
  assert.match(workflow, /node tooling\/sdk\/sdk-changelog.mjs --check/);
  assert.match(workflow, /node tooling\/changes\/menus.mjs --check/);
  assert.match(workflow, /node --test tooling\/changes\/menus.test.mjs/);
  assert.doesNotMatch(step, /pnpm build|--update/);
});

// The test files a gate stage really runs: bash runs the stage with a `step` that only records its arguments, so comments, quotes
// and continued lines are read as bash reads them. Then as node reads them: options end at the first file, and without --test
// before it only that file runs; the others are its arguments. An option can also run fewer tests (--test-shard, a name pattern,
// NODE_OPTIONS), so only the options below may stand before the files. Add one here after checking that it leaves every test in.
const STAGE_NODE_OPTION = /^--test(?:-concurrency=\d+)?$/;
function stageTestFiles(body, inherited = '', pkgDir = '') {
  const run = spawnSync('bash', ['-euo', 'pipefail', '-c', `
step() {
  local word
  for word in "$@"; do
    case "$word" in
      pnpm|turbo) echo "second run of the backup suite through a package runner: $*" >&2; exit 1 ;;
    esac
  done
  [ -z "\${NODE_OPTIONS:-}" ] || { echo 'NODE_OPTIONS on a step' >&2; exit 1; }
  printf '%s\\0' "$@"
  printf '\\0'
}
pnpm() { step pnpm "$@"; }
turbo() { step turbo "$@"; }
env() { step env "$@"; }
${body}`], {
    cwd: join(root, pkgDir), encoding: 'utf8', env: { ...process.env, FEATURE_OPS: 'ops/platform-api', FEATURE_REPO_ROOT: '.', NODE_OPTIONS: inherited },
  });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.split('\0\0').map((command) => command.split('\0')).filter(([name]) => name === 'node').flatMap(([, ...args]) => {
    const first = args.findIndex((arg) => !arg.startsWith('-'));
    const unknown = args.slice(0, first < 0 ? undefined : first).filter((arg) => !STAGE_NODE_OPTION.test(arg));
    assert.deepEqual(unknown, [], 'node options this check does not know (write a value as --option=value)');
    if (pkgDir) assert.deepEqual(args.slice(0, first), ['--test', `--test-concurrency=${availableParallelism()}`]);
    if (first < 0) return [];
    return args.slice(0, first).includes('--test') ? args.slice(first) : [args[first]];
  }).filter((path) => /\.test\.(?:mjs|ts)$/.test(path)).map((file) => pkgDir ? join(pkgDir, file) : file);
}

test('a test file that a stage names without running it does not count as listed', () => {
  for (const [body, runs] of [
    ['step node --test --test-concurrency="$(echo 4)" "$FEATURE_OPS/a.test.mjs" \\\n  "b.test.mjs"', ['ops/platform-api/a.test.mjs', 'b.test.mjs']],
    [`step node --test 'a #1.test.mjs' b.test.mjs`, ['a #1.test.mjs', 'b.test.mjs']],
    ['step node --test a.test.mjs # b.test.mjs', ['a.test.mjs']],
    ['step node --test a.test.mjs;# a.test.mjs b.test.mjs', ['a.test.mjs']],
    ['step node --test a.test.mjs # \\\n#  b.test.mjs', ['a.test.mjs']],
    ['# step node a.test.mjs', []],
    ['step node a.test.mjs b.test.mjs', ['a.test.mjs']],
    ['step node a.test.mjs b.test.mjs --test', ['a.test.mjs']],
  ]) assert.deepEqual(stageTestFiles(body), runs, body);
  for (const body of [
    'step node --test --test-shard=1/2 a.test.mjs b.test.mjs',
    'step node --test --test-name-pattern=x a.test.mjs',
    'step node --test-concurrency 1 --test a.test.mjs',
    'NODE_OPTIONS=--test-shard=1/2 step node --test a.test.mjs b.test.mjs',
  ]) assert.throws(() => stageTestFiles(body), /node options this check does not know|NODE_OPTIONS on a step/, body);
});

test('static-extra refuses package runners that could run the backup suite a second time', () => {
  for (const command of [
    'pnpm --filter @ap/platform-api-ops test',
    'turbo run test --filter=@ap/platform-api-ops',
    'pnpm exec turbo run test --filter=@ap/platform-api-ops',
    'env CI=1 pnpm --filter @ap/platform-api-ops test',
  ]) {
    for (const prefix of ['step ', '']) {
      assert.throws(() => stageTestFiles(prefix + command), /second run of the backup suite/, prefix + command);
    }
  }
});

function packageTestFiles(pkgDir, script, inherited = '') {
  assert.ok(typeof script === 'string' && script.trim().length > 0, `${pkgDir}: missing scripts.test`);
  // Record the test invocation with the same stub as the gate. Let the concurrency expression query the real Node.
  return stageTestFiles(`node() {
    if [ "\${1:-}" = "-p" ]; then command node "$@"; else step node "$@"; fi
  }
  ${script}`, inherited, pkgDir);
}

// Tracked ops and real-server Node tests split cleanly between `@ap/platform-api-ops#test` (backup suite, cached by Turbo)
// and `gate.sh static-extra` (everything else): no file runs nowhere, and no file runs in both places.
test('static-extra and @ap/platform-api-ops#test partition every tracked ops and real-server Node test once', () => {
  const gate = readFileSync(new URL('../../ops/platform-api/scripts/ci/gate.sh', import.meta.url), 'utf8');
  const opsPkg = JSON.parse(readFileSync(new URL('../../ops/platform-api/package.json', import.meta.url), 'utf8'));
  // A value that the CI step or the caller's shell hands down must not reach either runner.
  const staticListed = stageTestFiles(gate.split('stage_static_extra() {')[1].split('\n}')[0], '--test-shard=1/2');
  const opsListed = packageTestFiles('ops/platform-api', opsPkg.scripts?.test, '--test-shard=1/2');
  const trackedBackup = execFileSync('git', ['ls-files', '--', ':(glob)ops/platform-api/scripts/backup/*.test.mjs'], { cwd: root, encoding: 'utf8' }).trim().split('\n').filter(Boolean).sort();
  const trackedAll = execFileSync('git', ['ls-files', '--', ':(glob)ops/platform-api/**/*.test.mjs', ':(glob)apps/platform-e2e/tests-real/*.test.ts'], { cwd: root, encoding: 'utf8' }).trim().split('\n').filter(Boolean).sort();
  assert.ok(trackedBackup.length > 0, 'tracked backup test discovery must be nonempty');
  assert.ok(trackedAll.length > 0, 'tracked test discovery must be nonempty');
  assert.deepEqual([...opsListed].sort(), trackedBackup, '@ap/platform-api-ops#test must list every backup test exactly once');
  const overlap = opsListed.filter((file) => staticListed.includes(file));
  assert.deepEqual(overlap, [], 'backup tests must not run in both static-extra and @ap/platform-api-ops#test');
  assert.deepEqual([...staticListed, ...opsListed].sort(), trackedAll, 'every tracked ops and real-server Node test must run in exactly one place');
});

// static-extra drops NODE_OPTIONS for its tests; the lint that `gate.sh static` runs after it keeps the caller's memory setting.
test('the lint after static-extra still gets the NODE_OPTIONS of the caller', () => {
  const gate = readFileSync(new URL('../../ops/platform-api/scripts/ci/gate.sh', import.meta.url), 'utf8');
  const body = (name) => gate.split(`${name}() {\n`)[1].split('\n}\n')[0];
  const run = spawnSync('bash', ['-euo', 'pipefail', '-c', `node() { :; }; feature_ops() { :; }
step() { "$@"; }
env() { printf '%s' "\${NODE_OPTIONS-unset}"; }
stage_static_extra() { ${body('stage_static_extra')}
}
stage_static() { ${body('stage_static')}
}
stage_static`], {
    cwd: root, encoding: 'utf8', env: { ...process.env, FEATURE_OPS: 'ops/platform-api', FEATURE_REPO_ROOT: '.', NODE_OPTIONS: '--max-old-space-size=4096' },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, '--max-old-space-size=4096');
});

// GitHub rejects a whole workflow file (a push run with no jobs, "workflow file issue") when an `env` block uses a
// context that scope does not offer: workflow-level env has no `runner`, `job` or `steps`; job-level env has no `runner`.
test('workflow-level and job-level env blocks only use contexts GitHub offers there', () => {
  const dir = new URL('../workflows/', import.meta.url);
  const bad = (env, forbidden) => Object.entries(env ?? {})
    .filter(([, value]) => [...String(value).matchAll(/\$\{\{([^}]*)\}\}/g)].some(([, expr]) => forbidden.test(expr)))
    .map(([name]) => name);
  const found = [];
  for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
    const doc = parse(readFileSync(new URL(file, dir), 'utf8'));
    for (const name of bad(doc.env, /\b(runner|job|steps)\./)) found.push(`${file}: env.${name}`);
    for (const [id, job] of Object.entries(doc.jobs ?? {})) {
      for (const name of bad(job.env, /\b(runner|steps)\./)) found.push(`${file}: jobs.${id}.env.${name}`);
    }
  }
  assert.deepEqual(found, []);
});

const GIT_HTTP_LOW_SPEED = { GIT_HTTP_LOW_SPEED_LIMIT: '1000', GIT_HTTP_LOW_SPEED_TIME: '30' };

function readLocalAction(actionPath) {
  for (const filename of ['action.yml', 'action.yaml']) {
    const file = join(root, actionPath, filename);
    if (existsSync(file)) return parse(readFileSync(file, 'utf8'));
  }
  return null;
}

function localActionKey(step) {
  const uses = typeof step?.uses === 'string' ? step.uses.trim() : '';
  if (!uses.startsWith('./')) return '';
  return uses.replace(/^\.\//, '').replace(/\/+$/, '');
}

function stepChecksOut(step, readAction, seen) {
  const uses = typeof step?.uses === 'string' ? step.uses.trim() : '';
  if (uses.startsWith('actions/checkout@')) return true;
  const key = localActionKey(step);
  if (!key || seen.has(key)) return false;
  seen.add(key);
  const action = readAction(key);
  return (action?.runs?.steps ?? []).some((sub) => stepChecksOut(sub, readAction, seen));
}

function stepEnvOverrides(step, prefix, envKey, readAction, seen, out) {
  if (Object.hasOwn(step?.env ?? {}, envKey)) out.push(`${prefix}.env must not override ${envKey}`);
  const actionKey = localActionKey(step);
  if (!actionKey || seen.has(actionKey)) return;
  seen.add(actionKey);
  const action = readAction(actionKey);
  for (const [index, sub] of (action?.runs?.steps ?? []).entries()) {
    stepEnvOverrides(sub, `${prefix} -> ${actionKey}.steps[${index}]`, envKey, readAction, seen, out);
  }
}

function checkoutLowSpeedViolations(name, doc, { readAction = readLocalAction } = {}) {
  const jobs = Object.entries(doc?.jobs ?? {});
  const checksOut = jobs.some(([, job]) => (job?.steps ?? []).some((step) => stepChecksOut(step, readAction, new Set())));
  if (!checksOut) return { checked: false, violations: [] };
  const violations = [];
  for (const [key, value] of Object.entries(GIT_HTTP_LOW_SPEED)) {
    if (doc.env?.[key] !== value) violations.push(`${name}: workflow env.${key} must be '${value}'`);
    for (const [id, job] of jobs) {
      if (Object.hasOwn(job?.env ?? {}, key)) violations.push(`${name}: jobs.${id}.env must not override ${key}`);
      for (const [index, step] of (job?.steps ?? []).entries()) {
        stepEnvOverrides(step, `${name}: jobs.${id}.steps[${index}]`, key, readAction, new Set(), violations);
      }
    }
  }
  return { checked: true, violations };
}

// #4820: git ends a stalled HTTP fetch so actions/checkout@v7 can retry instead of hanging for the whole job timeout.
test('every workflow that checks out code sets git HTTP low-speed timeouts without job or step overrides', () => {
  const compositeActions = {
    '.github/actions/outer': { runs: { using: 'composite', steps: [{ uses: './.github/actions/inner' }] } },
    '.github/actions/inner': { runs: { using: 'composite', steps: [{ uses: 'actions/checkout@v7' }] } },
  };
  const readSynthetic = (key) => compositeActions[key] ?? null;
  const syntheticCases = [
    ['numeric fetch-depth 0', { jobs: { a: { steps: [{ uses: 'actions/checkout@v7', with: { 'fetch-depth': 0 } }] } } }],
    ['quoted fetch-depth "0"', { jobs: { a: { steps: [{ uses: 'actions/checkout@v7', with: { 'fetch-depth': '0' } }] } } }],
    ['expression fetch-depth', { jobs: { a: { steps: [{ uses: 'actions/checkout@v7', with: { 'fetch-depth': "${{ github.event_name == 'pull_request' && 0 || 1 }}" } }] } } }],
    ['no fetch-depth', { jobs: { a: { steps: [{ uses: 'actions/checkout@v7' }] } } }],
    ['local composite checkout', { jobs: { a: { steps: [{ uses: './.github/actions/outer' }] } } }],
  ];
  for (const [label, doc] of syntheticCases) {
    const result = checkoutLowSpeedViolations(label, doc, { readAction: readSynthetic });
    assert.equal(result.checked, true, `${label}: must be recognized as checking out code`);
    assert.equal(result.violations.length, 2, `${label}: missing both env values must be reported`);
    const ok = checkoutLowSpeedViolations(label, { ...doc, env: { ...GIT_HTTP_LOW_SPEED } }, { readAction: readSynthetic });
    assert.deepEqual(ok.violations, [], `${label}: setting both workflow env values must pass`);
  }
  assert.deepEqual(
    checkoutLowSpeedViolations('no-checkout', { jobs: { a: { steps: [{ run: 'echo hi' }] } } }, { readAction: readSynthetic }),
    { checked: false, violations: [] },
    'workflows without checkout are not required to set git HTTP low-speed timeouts',
  );
  const overrideResult = checkoutLowSpeedViolations('override', {
    env: { ...GIT_HTTP_LOW_SPEED },
    jobs: { a: { env: { GIT_HTTP_LOW_SPEED_TIME: '99' }, steps: [{ uses: 'actions/checkout@v7', env: { GIT_HTTP_LOW_SPEED_LIMIT: '0' } }] } },
  });
  assert.equal(overrideResult.violations.length, 2, 'job and step overrides must both be reported');
  const compositeOverrideActions = {
    '.github/actions/outer': { runs: { using: 'composite', steps: [{ uses: './.github/actions/inner' }] } },
    '.github/actions/inner': { runs: { using: 'composite', steps: [{ uses: 'actions/checkout@v7', env: { GIT_HTTP_LOW_SPEED_TIME: '0' } }] } },
  };
  const compositeOverrideResult = checkoutLowSpeedViolations('composite-override', {
    env: { ...GIT_HTTP_LOW_SPEED },
    jobs: { a: { steps: [{ uses: './.github/actions/outer' }] } },
  }, { readAction: (key) => compositeOverrideActions[key] ?? null });
  assert.equal(compositeOverrideResult.violations.length, 1, 'an internal step override inside a local composite must be reported');
  assert.match(compositeOverrideResult.violations[0], /GIT_HTTP_LOW_SPEED_TIME/);

  const dir = new URL('../workflows/', import.meta.url);
  const checked = [];
  const violations = [];
  for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name)).sort()) {
    const doc = parse(readFileSync(new URL(file, dir), 'utf8'));
    const result = checkoutLowSpeedViolations(file, doc);
    if (result.checked) checked.push(file);
    violations.push(...result.violations);
  }
  assert.ok(checked.length > 0, 'at least one workflow that checks out code must be checked');
  assert.deepEqual(violations, []);
});

// #5083: every guard, test-count, boundary-fixture, lint, and SDK tarball command stays in `Platform static`
// with its exact condition, placement, concurrency cap (or sequential execution), and token isolation.
function checkPlatformStaticWorkflow(yaml) {
  const staticSteps = parse(yaml).jobs['platform-static'].steps;
  const findStep = (name) => {
    const matches = staticSteps.filter((step) => step.name === name);
    assert.equal(matches.length, 1, `expected exactly one "${name}" step in platform-static`);
    return matches[0];
  };

  const guardStep = findStep('Guard unified root task graphs');
  const testCountStep = findStep('Check test count ratchet');
  const lintStep = findStep('Lint and server boundary fixtures');
  const sdkStep = findStep('SDK release tarballs and outside consumer');

  assert.equal(guardStep.if, "${{ env.DOCS_ONLY != 'true' }}", 'guard step condition');
  assert.equal(testCountStep.if, "${{ env.DOCS_ONLY != 'true' }}", 'test-count step condition');
  assert.equal(lintStep.if, "${{ env.DOCS_ONLY != 'true' }}", 'lint/boundary step condition');
  assert.equal(
    sdkStep.if,
    "${{ !cancelled() && env.DOCS_ONLY != 'true' && env.SDK_RELEASE_CHECKS == 'true' && steps.install.outcome == 'success' && (github.event_name == 'push' || success()) }}",
    'SDK tarball step condition',
  );

  // Token isolation: GITHUB_TOKEN, REPO and PR_NUMBER belong only to Check test count ratchet.
  assert.deepEqual(testCountStep.env, {
    EVENT_NAME: '${{ github.event_name }}',
    REPO: '${{ github.repository }}',
    PR_NUMBER: '${{ github.event.pull_request.number }}',
    GITHUB_TOKEN: '${{ github.token }}',
  }, 'test-count step env must match origin/main');
  assert.equal(lintStep.env?.GITHUB_TOKEN, undefined, 'lint/boundary step must not receive GITHUB_TOKEN');

  const dir = mkdtempSync(join(tmpdir(), 'platform-static-exec-'));
  try {
    // Stub node and pnpm to record exact argv and (for side-by-side.mjs) stdin lines.
    const stubNode = [
      '#!/bin/sh',
      'printf "NODE" >> "$TRACE"',
      'for a in "$@"; do printf "\\t%s" "$a" >> "$TRACE"; done',
      'printf "\\n" >> "$TRACE"',
      'if [ "$1" = ".github/scripts/side-by-side.mjs" ]; then',
      '  cat >> "$SBS_STDIN"',
      '  printf "__END_SBS__\\n" >> "$SBS_STDIN"',
      'fi',
    ].join('\n');
    const stubPnpm = [
      '#!/bin/sh',
      'printf "PNPM" >> "$TRACE"',
      'for a in "$@"; do printf "\\t%s" "$a" >> "$TRACE"; done',
      'printf "\\n" >> "$TRACE"',
    ].join('\n');
    writeFileSync(join(dir, 'node'), `${stubNode}\n`, { mode: 0o755 });
    writeFileSync(join(dir, 'pnpm'), `${stubPnpm}\n`, { mode: 0o755 });
    // Each `mktemp` gives its own directory, as the real one does, and all stay inside the fixture that cleanup removes.
    const outDir = join(dir, 'sdk-out');
    writeFileSync(join(dir, 'mktemp'), '#!/bin/sh\nout="$SDK_OUT"\nwhile ! mkdir "$out" 2>/dev/null; do out="$out-next"; done\nprintf "%s\\n" "$out"\n', { mode: 0o755 });

    const runStep = (script, extraEnv = {}) => {
      const trace = join(dir, 'trace.log');
      const sbsStdin = join(dir, 'sbs-stdin.log');
      writeFileSync(trace, '');
      writeFileSync(sbsStdin, '');
      const res = spawnSync('bash', ['-e', '-c', script], {
        encoding: 'utf8',
        // Nothing is inherited but PATH: this test itself runs in a job that sets ARCH_SELF_TESTS and EVENT_NAME.
        env: { PATH: `${dir}:${process.env.PATH}`, TRACE: trace, SBS_STDIN: sbsStdin, SDK_OUT: outDir, ...extraEnv },
      });
      assert.equal(res.status, 0, `step failed (${res.status}): ${res.stderr}`);
      const calls = readFileSync(trace, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split('\t'));
      const sbsBlocks = readFileSync(sbsStdin, 'utf8')
        .split('__END_SBS__\n')
        .slice(0, -1)
        .map((block) => block.split('\n').map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith('#')));
      return { calls, sbsBlocks };
    };

    // 1. Guard step: runs side-by-side.mjs with default cap (no --max), then late-timers-setup and perf tests in sequence.
    const guardRun = runStep(guardStep.run);
    assert.deepEqual(guardRun.calls, [
      ['NODE', '.github/scripts/side-by-side.mjs'],
      ['NODE', '--test', 'tooling/test-support/late-timers-setup.test.mjs'],
      ['NODE', '--test', 'apps/platform-e2e/scripts/perf/*.test.mjs'],
    ], 'guard step must run side-by-side.mjs (no cap override) followed by sequential tail tests');
    assert.equal(guardRun.sbsBlocks.length, 1);
    const guardPool = new Set(guardRun.sbsBlocks[0]);
    const expectedGuardPool = [
      'node .github/scripts/check-platform-turbo-scope.mjs',
      'node .github/scripts/check-platform-turbo-scope.mjs --self-test',
      'node .github/scripts/check-turbo-cross-reads.mjs',
      'node .github/scripts/check-turbo-cross-reads.mjs --self-test',
      'node --test apps/platform-e2e/contract-reporter.test.ts',
      'node .github/scripts/classify-changes.mjs --self-test',
      'node .github/scripts/pr-guard.mjs --self-test',
      'node .github/scripts/select-e2e.mjs --self-test',
      'node .github/scripts/e2e-shard.mjs --self-test',
      'node .github/scripts/last-green-main-sha.mjs --self-test',
      'node .github/scripts/ci-run-metrics.mjs --self-test',
      'node .github/scripts/ci-failure-summary.mjs --self-test',
      'bash .github/scripts/e2e-verdict.sh --self-test',
      'bash .github/scripts/require-success.sh --self-test',
      'node --test apps/platform-e2e/tests-kit/*.test.mjs',
      'node --test tooling/scripts/quality-report.test.mjs',
      'node --test tooling/scripts/test-proof.test.mjs',
      'node --test tooling/scripts/test-faults.test.mjs',
      'node --test tooling/scripts/test-count.test.mjs',
      'node --test tooling/scripts/show-and-pick.test.mjs',
      'node --test tooling/scripts/hotspots.test.mjs tooling/scripts/release-close.test.mjs',
      'node --test tooling/test-support/node-project-setup.test.mjs',
      'node --test tooling/test-support/vm-project-setup.test.mjs',
      'node --test tooling/test-support/test-limits.test.mjs',
      'node --test .github/scripts/side-by-side.test.mjs',
    ];
    const missingGuard = expectedGuardPool.filter((cmd) => !guardPool.has(cmd));
    assert.deepEqual(missingGuard, [], `missing guard pool commands:\n${missingGuard.join('\n')}`);
    const scriptsTestLine = [...guardPool].find((line) => line.startsWith('node --test .github/scripts/check-unified-ci.test.mjs '));
    assert.ok(scriptsTestLine, 'missing .github/scripts node --test line in guard pool');
    for (const file of ['check-ci-scope.test.mjs', 'check-ci-lists.test.mjs', 'check-doc-links.test.mjs', 'pages-site.test.mjs', 'passed-tasks.test.mjs']) {
      assert.ok(scriptsTestLine.includes(`.github/scripts/${file}`), `missing ${file} on .github/scripts node --test line`);
    }

    // 2. Test count ratchet: own step, --check on pull_request only.
    for (const [EVENT_NAME, expectedArgs] of [
      ['pull_request', ['NODE', 'tooling/scripts/test-count.mjs', '--check', '--event', 'pull_request']],
      ['push', ['NODE', 'tooling/scripts/test-count.mjs', '--event', 'push']],
      ['workflow_dispatch', ['NODE', 'tooling/scripts/test-count.mjs', '--event', 'workflow_dispatch']],
    ]) {
      const tcRun = runStep(testCountStep.run, { EVENT_NAME });
      assert.deepEqual(tcRun.calls, [expectedArgs], `test-count step on ${EVENT_NAME}`);
    }

    // 3. Lint and server boundary fixtures: side-by-side with default cap when ARCH_SELF_TESTS != false, plain pnpm lint when false.
    for (const ARCH_SELF_TESTS of ['true', '']) {
      const lintRun = runStep(lintStep.run, ARCH_SELF_TESTS === '' ? {} : { ARCH_SELF_TESTS });
      assert.deepEqual(lintRun.calls, [['NODE', '.github/scripts/side-by-side.mjs']], `lint step must run side-by-side.mjs without cap override (${ARCH_SELF_TESTS || 'unset'})`);
      assert.deepEqual(lintRun.sbsBlocks, [[
        'pnpm lint',
        'node --test tooling/architecture/owners.test.mjs tooling/architecture/gen-menu.test.mjs',
        'node tooling/architecture/check-boundaries.test.mjs',
      ]]);
    }
    const lintOnlyRun = runStep(lintStep.run, { ARCH_SELF_TESTS: 'false' });
    assert.deepEqual(lintOnlyRun.calls, [['PNPM', 'lint']], 'lint step with ARCH_SELF_TESTS=false must run pnpm lint directly');
    assert.deepEqual(lintOnlyRun.sbsBlocks, []);

    // 4. SDK release tarballs and outside consumer: strictly sequential (no side-by-side.mjs) in exact order.
    const sdkRun = runStep(sdkStep.run);
    assert.equal(sdkRun.sbsBlocks.length, 0, 'SDK tarball step must run sequentially without side-by-side.mjs');
    assert.equal(sdkRun.calls.length, 6, `expected 6 sequential SDK calls, got ${JSON.stringify(sdkRun.calls)}`);
    assert.deepEqual(sdkRun.calls, [
      ['PNPM', 'sdk:pack', '--out', outDir],
      ['PNPM', 'sdk:consumer-check', outDir],
      ['NODE', 'tooling/sdk/sdk-consumer-negatives.mjs', outDir],
      ['NODE', 'tooling/sdk/sdk-kit.mjs', '--tarballs', outDir],
      ['NODE', 'tooling/sdk/sdk-kit-check.mjs', outDir],
      ['NODE', 'tooling/sdk/sdk-kit-offline.mjs', outDir],
    ], 'SDK tarball step must run all six commands in sequence with the same $out');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('Platform static keeps every guard, lint, boundary, test-count and SDK tarball command with exact conditions and placement', () => {
  checkPlatformStaticWorkflow(workflow);

  // Disabled guard, lint or SDK step must fail.
  const disabledGuard = workflow.replace(
    "      - name: Guard unified root task graphs\n        if: ${{ env.DOCS_ONLY != 'true' }}\n",
    "      - name: Guard unified root task graphs\n        if: ${{ false }}\n",
  );
  assert.notEqual(disabledGuard, workflow);
  assert.throws(() => checkPlatformStaticWorkflow(disabledGuard), /guard step condition/);

  // Packing into another directory than the one the consumers read must fail.
  const splitOut = workflow.replace('pnpm sdk:pack --out "$out"', 'pnpm sdk:pack --out "$(mktemp -d)"');
  assert.notEqual(splitOut, workflow);
  assert.throws(() => checkPlatformStaticWorkflow(splitOut), /same \$out/);

  const disabledLint = workflow.replace(
    "      - name: Lint and server boundary fixtures\n        if: ${{ env.DOCS_ONLY != 'true' }}\n",
    "      - name: Lint and server boundary fixtures\n        if: ${{ false }}\n",
  );
  assert.notEqual(disabledLint, workflow);
  assert.throws(() => checkPlatformStaticWorkflow(disabledLint), /lint\/boundary step condition/);

  const disabledSdk = workflow.replace(
    "        name: SDK release tarballs and outside consumer\n        if: ${{ !cancelled() && env.DOCS_ONLY != 'true' && env.SDK_RELEASE_CHECKS == 'true' && steps.install.outcome == 'success' && (github.event_name == 'push' || success()) }}\n",
    "        name: SDK release tarballs and outside consumer\n        if: ${{ false }}\n",
  );
  assert.notEqual(disabledSdk, workflow);
  assert.throws(() => checkPlatformStaticWorkflow(disabledSdk), /SDK tarball step condition/);

  // Adding or changing a concurrency cap must fail.
  const cappedGuard = workflow.replace(
    "          node .github/scripts/side-by-side.mjs <<'EOF'\n          # #4451:",
    "          node .github/scripts/side-by-side.mjs --max 2 <<'EOF'\n          # #4451:",
  );
  assert.notEqual(cappedGuard, workflow);
  assert.throws(() => checkPlatformStaticWorkflow(cappedGuard), /guard step must run side-by-side\.mjs/);

  const cappedLint = workflow.replace(
    "            node .github/scripts/side-by-side.mjs <<'EOF'\n          pnpm lint",
    "            node .github/scripts/side-by-side.mjs --max 2 <<'EOF'\n          pnpm lint",
  );
  assert.notEqual(cappedLint, workflow);
  assert.throws(() => checkPlatformStaticWorkflow(cappedLint), /lint step must run side-by-side\.mjs/);

  // Removing a command from the guard pool must fail.
  const missingProof = workflow.replace('          node --test tooling/scripts/test-proof.test.mjs\n', '');
  assert.notEqual(missingProof, workflow);
  assert.throws(() => checkPlatformStaticWorkflow(missingProof), /test-proof\.test\.mjs/);

  // Parallelizing the SDK step must fail.
  const parallelSdk = workflow.replace(
    '          pnpm sdk:consumer-check "$out"\n',
    '          node .github/scripts/side-by-side.mjs --max 2 <<\'EOF\'\n          pnpm sdk:consumer-check "$out"\n          EOF\n',
  );
  assert.notEqual(parallelSdk, workflow);
  assert.throws(() => checkPlatformStaticWorkflow(parallelSdk), /SDK tarball step must run sequentially/);

  // Passing GITHUB_TOKEN to lint/boundary step must fail.
  const leakedToken = workflow.replace(
    "      - name: Lint and server boundary fixtures\n        if: ${{ env.DOCS_ONLY != 'true' }}\n",
    "      - name: Lint and server boundary fixtures\n        if: ${{ env.DOCS_ONLY != 'true' }}\n        env:\n          GITHUB_TOKEN: ${{ github.token }}\n",
  );
  assert.notEqual(leakedToken, workflow);
  assert.throws(() => checkPlatformStaticWorkflow(leakedToken), /must not receive GITHUB_TOKEN/);
});

// #5083: Passed-tasks hash list reuse is restricted to platform-typecheck and platform-test,
// evaluated semantically across cold, docs-only, fork, manual, push, pull_request and failed-changes contexts.
function evalGhExpr(raw, ctx) {
  if (raw === undefined) return true;
  if (typeof raw === 'boolean') return raw;
  const s = String(raw).trim();
  const body = s.startsWith('${{') && s.endsWith('}}') ? s.slice(3, -2).trim() : s;

  // Recursive-descent parser for GitHub Actions boolean/comparison expressions.
  const tokens = [];
  let i = 0;
  while (i < body.length) {
    if (/\s/.test(body[i])) { i += 1; continue; }
    if (body.startsWith('&&', i) || body.startsWith('||', i) || body.startsWith('==', i) || body.startsWith('!=', i)) {
      tokens.push({ t: 'op', v: body.slice(i, i + 2) });
      i += 2;
      continue;
    }
    if (body[i] === '(' || body[i] === ')' || body[i] === '!') {
      tokens.push({ t: body[i], v: body[i] });
      i += 1;
      continue;
    }
    if (body[i] === "'") {
      let j = i + 1;
      let val = '';
      while (j < body.length) {
        if (body[j] === "'" && body[j + 1] === "'") { val += "'"; j += 2; continue; }
        if (body[j] === "'") { j += 1; break; }
        val += body[j];
        j += 1;
      }
      tokens.push({ t: 'str', v: val });
      i = j;
      continue;
    }
    const number = /^\d+/.exec(body.slice(i));
    if (number) {
      tokens.push({ t: 'number', v: Number(number[0]) });
      i += number[0].length;
      continue;
    }
    const m = /^[A-Za-z_][A-Za-z0-9_.-]*(?:\(\))?/.exec(body.slice(i));
    assert.ok(m, `unsupported token in expression: ${body.slice(i)}`);
    tokens.push({ t: 'id', v: m[0] });
    i += m[0].length;
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const lookup = (id) => {
    if (id === 'true') return true;
    if (id === 'false') return false;
    if (id === 'cancelled()') return Boolean(ctx.cancelled);
    if (id === 'failure()') return Boolean(ctx.failure);
    if (id === 'success()') return !ctx.failure && !ctx.cancelled;
    const parts = id.split('.');
    let cur = ctx;
    for (const p of parts) {
      if (cur == null || typeof cur !== 'object') return '';
      cur = cur[p];
    }
    return cur ?? '';
  };

  function parseOr() {
    let left = parseAnd();
    while (peek()?.t === 'op' && peek().v === '||') {
      consume();
      const right = parseAnd();
      left = left || right;
    }
    return left;
  }
  function parseAnd() {
    let left = parseEq();
    while (peek()?.t === 'op' && peek().v === '&&') {
      consume();
      const right = parseEq();
      left = left && right;
    }
    return left;
  }
  function parseEq() {
    let left = parseUnary();
    while (peek()?.t === 'op' && (peek().v === '==' || peek().v === '!=')) {
      const op = consume().v;
      const right = parseUnary();
      const eq = String(left) === String(right);
      left = op === '==' ? eq : !eq;
    }
    return left;
  }
  function parseUnary() {
    if (peek()?.t === '!') { consume(); return !parseUnary(); }
    if (peek()?.t === '(') {
      consume();
      const v = parseOr();
      assert.equal(consume()?.t, ')', `unclosed paren in: ${body}`);
      return v;
    }
    const tok = consume();
    assert.ok(tok, `unexpected end of expression: ${body}`);
    if (tok.t === 'str' || tok.t === 'number') return tok.v;
    if (tok.t === 'id' && tok.v === 'fromJSON') return JSON.parse(parseUnary());
    if (tok.t === 'id') return lookup(tok.v);
    assert.fail(`unexpected token ${tok.t} in: ${body}`);
  }

  const out = parseOr();
  assert.equal(pos, tokens.length, `trailing tokens in: ${body}`);
  return out;
}

function makeStepCtx(job, {
  eventName = 'pull_request',
  headRepo = 'acme/repo',
  repo = 'acme/repo',
  changesResult = 'success',
  changesOutputs = { code: 'true', full: 'false' },
  cancelled = false,
  failure = false,
  installOutcome = 'success',
  findRunId = '12345',
  findArtifactId = '98765',
} = {}) {
  const effectiveOutputs = changesResult === 'success' ? changesOutputs : {};
  const baseCtx = {
    cancelled,
    failure,
    github: {
      event_name: eventName,
      repository: repo,
      event: { pull_request: { head: { repo: { full_name: headRepo } } } },
    },
    needs: { changes: { result: changesResult, outputs: effectiveOutputs } },
    steps: {
      install: { outcome: installOutcome },
      passed_find: { outputs: { run_id: findRunId, artifact_id: findArtifactId } },
    },
    env: {},
  };
  // Evaluate job-level DOCS_ONLY and TURBO_FORCE from the workflow itself.
  baseCtx.env.DOCS_ONLY = String(Boolean(evalGhExpr(job.env?.DOCS_ONLY, baseCtx)));
  baseCtx.env.TURBO_FORCE = String(Boolean(evalGhExpr(job.env?.TURBO_FORCE, baseCtx)));
  return baseCtx;
}

function evalStepIf(expr, ctx) {
  const succeeded = !ctx.failure && !ctx.cancelled && (ctx.steps.install?.outcome ?? 'success') === 'success';
  if (expr === undefined) return succeeded;
  const hasStatusFn = /\b(?:always|cancelled|success|failure)\(\)/.test(String(expr));
  const val = Boolean(evalGhExpr(expr, ctx));
  return hasStatusFn ? val : (succeeded && val);
}

/** The steps of a job that run, in order: each step sees what the steps before it really did, never an outcome a test hands in. */
function walkJob(job, options, { failed } = {}) {
  const ctx = { ...makeStepCtx(job, options), failure: false, steps: {} };
  Object.assign(ctx.needs, options.needs);
  ctx.env.SDK_RELEASE_CHECKS = String(Boolean(evalGhExpr(job.env?.SDK_RELEASE_CHECKS, ctx)));
  const ran = [];
  let met = false;
  for (const step of job.steps) {
    const runs = evalStepIf(step.if, ctx);
    const fails = runs && Boolean(failed?.(step));
    met ||= fails;
    if (runs) ran.push(step);
    if (step.id) ctx.steps[step.id] = { outcome: runs ? (fails ? 'failure' : 'success') : 'skipped', outputs: {} };
    if (fails && !step['continue-on-error']) ctx.failure = true;
  }
  assert.ok(!failed || met, 'the step that should fail was met');
  return ran;
}

function checkPassedTasksWorkflow(yaml) {
  const doc = parse(yaml);
  assert.deepEqual(doc.permissions, { contents: 'read' }, 'top-level permissions must stay contents: read');

  const allowedJobs = new Set(['platform-typecheck', 'platform-test']);
  const allowedPerms = { contents: 'read', actions: 'read', 'pull-requests': 'read' };
  const expectedSlot = {
    'platform-typecheck': 'typecheck',
    'platform-test': 'test-${{ matrix.shard }}',
  };

  for (const [id, job] of Object.entries(doc.jobs ?? {})) {
    const steps = job.steps ?? [];
    const touchesPassed = steps.filter((step) =>
      String(step.run ?? '').includes('passed-tasks.mjs')
      || /passed-tasks|passed_find/.test(JSON.stringify(step.with ?? {})),
    );

    // No artifact step anywhere may name a path in .turbo/cache other than the passed-tasks list file.
    for (const step of steps) {
      const uses = String(step.uses ?? '');
      if (uses.startsWith('actions/upload-artifact@') || uses.startsWith('actions/download-artifact@')) {
        const p = String(step.with?.path ?? '');
        if (p.includes('.turbo/cache')) {
          assert.match(p, /^\.turbo\/cache\/passed-tasks-[^/]+\.json$/, `${id}: artifact path in .turbo/cache must be list file only: ${p}`);
        }
      }
    }

    if (!allowedJobs.has(id)) {
      assert.equal(touchesPassed.length, 0, `${id} must not use passed-tasks.mjs or passed-tasks-* artifacts`);
      const usesArtifactIds = steps.filter((step) => Object.hasOwn(step.with ?? {}, 'artifact-ids'));
      assert.equal(usesArtifactIds.length, 0, `${id} must not download artifacts by artifact-ids`);
      continue;
    }

    assert.deepEqual(job.permissions, allowedPerms, `${id} permissions must stay at most contents/actions/pull-requests: read`);

    const slot = expectedSlot[id];
    const artifactName = `passed-tasks-${slot}`;

    const findStep = steps.find((s) => String(s.run ?? '').includes('passed-tasks.mjs find'));
    const downloadStep = steps.find((s) => String(s.uses ?? '').startsWith('actions/download-artifact@') && s.with?.['artifact-ids'] === '${{ steps.passed_find.outputs.artifact_id }}');
    const turboStep = steps.find((s) => String(s.run ?? '').includes('passed-tasks.mjs run'));
    const uploadStep = steps.find((s) => String(s.uses ?? '').startsWith('actions/upload-artifact@') && s.with?.name === artifactName);
    const cacheSaveSteps = steps.filter((s) => String(s.uses ?? '').startsWith('actions/cache/save@'));

    assert.ok(findStep, `${id}: missing passed-tasks find step`);
    assert.ok(downloadStep, `${id}: missing passed-tasks download-by-id step`);
    assert.ok(turboStep, `${id}: missing passed-tasks run step`);
    assert.ok(uploadStep, `${id}: missing passed-tasks upload step for ${artifactName}`);
    assert.equal(cacheSaveSteps.length, 1, `${id}: must have exactly one actions/cache/save step`);
    const cacheSaveStep = cacheSaveSteps[0];

    // Order: cache restore < find < download < turbo < upload.
    const cacheRestoreIdx = steps.findIndex((s) => String(s.uses ?? '').startsWith('actions/cache/restore@'));
    const findIdx = steps.indexOf(findStep);
    const downloadIdx = steps.indexOf(downloadStep);
    const turboIdx = steps.indexOf(turboStep);
    const uploadIdx = steps.indexOf(uploadStep);
    assert.ok(cacheRestoreIdx >= 0 && cacheRestoreIdx < findIdx, `${id}: find must follow main cache restore`);
    assert.ok(findIdx < downloadIdx && downloadIdx < turboIdx && turboIdx < uploadIdx, `${id}: order must be find < download < turbo < upload`);

    // Optional steps have continue-on-error: true and short timeout-minutes.
    for (const [label, step] of [['find', findStep], ['download', downloadStep], ['upload', uploadStep]]) {
      assert.equal(step['continue-on-error'], true, `${id} ${label} must have continue-on-error: true`);
      assert.ok(
        Number.isSafeInteger(step['timeout-minutes']) && step['timeout-minutes'] >= 1 && step['timeout-minutes'] <= 5,
        `${id} ${label} must have a short timeout-minutes (1..5), got ${step['timeout-minutes']}`,
      );
    }
    assert.equal(turboStep['continue-on-error'], undefined, `${id} turbo step must not have continue-on-error`);

    // Download & upload pin official actions, exact file path, and expected inputs (download by ID without name).
    assert.equal(downloadStep.uses, 'actions/download-artifact@v8', `${id} download must use pinned download-artifact@v8`);
    assert.equal(downloadStep.with?.['artifact-ids'], '${{ steps.passed_find.outputs.artifact_id }}', `${id} download must pass artifact-ids`);
    assert.equal(downloadStep.with?.name, undefined, `${id} download must not set name alongside artifact-ids`);
    assert.equal(downloadStep.with?.['run-id'], '${{ steps.passed_find.outputs.run_id }}', `${id} download must pass run-id`);
    assert.equal(downloadStep.with?.['github-token'], '${{ github.token }}', `${id} download must pass github-token`);
    assert.equal(downloadStep.with?.path, '${{ runner.temp }}/passed-tasks-in', `${id} download must target exact RUNNER_TEMP folder`);

    const expectedUploadPath = `\${{ runner.temp }}/passed-tasks-out/${artifactName}.json`;
    assert.equal(uploadStep.uses, 'actions/upload-artifact@v7', `${id} upload must use pinned upload-artifact@v7`);
    assert.equal(uploadStep.with?.path, expectedUploadPath, `${id} upload must name exact list file path`);
    assert.equal(uploadStep.with?.['retention-days'], 3, `${id} upload retention-days must be 3`);
    assert.equal(uploadStep.with?.['if-no-files-found'], 'ignore', `${id} upload must ignore missing file`);
    assert.equal(uploadStep.with?.overwrite, true, `${id} upload must set overwrite: true`);

    // Expected-value inputs and producer/consumer paths on turboStep.env (no run attempt).
    assert.equal(turboStep.env?.PASSED_EXPECTED_RUN_ID, '${{ steps.passed_find.outputs.run_id }}', `${id}: PASSED_EXPECTED_RUN_ID`);
    assert.equal(turboStep.env?.PASSED_EXPECTED_RUN_ATTEMPT, undefined, `${id}: no PASSED_EXPECTED_RUN_ATTEMPT`);
    assert.equal(turboStep.env?.RUN_ATTEMPT, undefined, `${id}: no RUN_ATTEMPT`);
    assert.equal(turboStep.env?.PASSED_EXPECTED_HEAD_SHA, '${{ steps.passed_find.outputs.head_sha }}', `${id}: PASSED_EXPECTED_HEAD_SHA`);
    assert.equal(turboStep.env?.PASSED_EXPECTED_PR_NUMBER, '${{ steps.passed_find.outputs.pr_number }}', `${id}: PASSED_EXPECTED_PR_NUMBER`);
    assert.equal(turboStep.env?.PASSED_PR_DIR, downloadStep.with.path, `${id}: PASSED_PR_DIR must match download path`);
    const expectedOutExpr = id === 'platform-typecheck'
      ? "${{ github.event_name == 'pull_request' && format('{0}/passed-tasks-out/passed-tasks-typecheck.json', runner.temp) || '.turbo/cache/passed-tasks-typecheck.json' }}"
      : "${{ github.event_name == 'pull_request' && format('{0}/passed-tasks-out/passed-tasks-test-{1}.json', runner.temp, matrix.shard) || format('.turbo/cache/passed-tasks-test-{0}.json', matrix.shard) }}";
    assert.equal(turboStep.env?.PASSED_OUT_FILE, expectedOutExpr, `${id}: PASSED_OUT_FILE must match upload path and cache path`);

    // Semantic evaluation of step `if` (with implicit success()) across contexts.
    const evalAll = (opts) => {
      const ctx = makeStepCtx(job, opts);
      return {
        find: evalStepIf(findStep.if, ctx),
        download: evalStepIf(downloadStep.if, ctx),
        turbo: evalStepIf(turboStep.if, ctx),
        upload: evalStepIf(uploadStep.if, ctx),
        cacheSave: evalStepIf(cacheSaveStep.if, ctx),
      };
    };

    assert.deepEqual(evalAll({ changesOutputs: { code: 'true', full: 'true' } }), { find: false, download: false, turbo: true, upload: false, cacheSave: false }, `${id}: cold PR`);
    assert.deepEqual(evalAll({ changesResult: 'failure', changesOutputs: { code: 'false', full: 'false' } }), { find: false, download: false, turbo: true, upload: false, cacheSave: false }, `${id}: failed Changes job`);
    assert.deepEqual(evalAll({ changesOutputs: { code: 'false', full: 'false' } }), { find: false, download: false, turbo: false, upload: false, cacheSave: false }, `${id}: docs-only PR`);
    assert.deepEqual(evalAll({ headRepo: 'fork/repo' }), { find: false, download: false, turbo: true, upload: false, cacheSave: false }, `${id}: fork PR`);
    assert.deepEqual(evalAll({ eventName: 'workflow_dispatch' }), { find: false, download: false, turbo: true, upload: false, cacheSave: false }, `${id}: manual run`);
    assert.deepEqual(evalAll({ eventName: 'push' }), { find: true, download: true, turbo: true, upload: false, cacheSave: true }, `${id}: main push with artifact_id`);
    assert.deepEqual(evalAll({ eventName: 'push', findArtifactId: '' }), { find: true, download: false, turbo: true, upload: false, cacheSave: true }, `${id}: main push without artifact_id`);
    assert.deepEqual(evalAll({ eventName: 'pull_request' }), { find: true, download: true, turbo: true, upload: true, cacheSave: false }, `${id}: warm same-repo PR`);
    assert.deepEqual(evalAll({ eventName: 'pull_request', findArtifactId: '' }), { find: true, download: false, turbo: true, upload: true, cacheSave: false }, `${id}: PR without earlier artifact_id`);
    assert.deepEqual(evalAll({ eventName: 'pull_request', failure: true }), { find: false, download: false, turbo: false, upload: true, cacheSave: false }, `${id}: PR upload still runs on failure`);
    assert.deepEqual(evalAll({ eventName: 'pull_request', cancelled: true }), { find: false, download: false, turbo: false, upload: false, cacheSave: false }, `${id}: PR upload skipped on cancel`);
    assert.deepEqual(evalAll({ eventName: 'pull_request', installOutcome: 'failure' }), { find: false, download: false, turbo: false, upload: false, cacheSave: false }, `${id}: skipped if install failed`);

    // Execute the real shell command of findStep and turboStep with a stand-in `node` in every event context.
    if (id === 'platform-test') {
      assert.equal(turboStep.env?.SHARD_FILTER, '${{ matrix.filter }}', `${id}: SHARD_FILTER must map matrix.filter`);
    }
    const tmpDir = mkdtempSync(join(tmpdir(), `ci-cmd-${id}-`));
    try {
      writeFileSync(join(tmpDir, 'node'), '#!/bin/sh\nprintf "%s\\0" "$@" >> "$CALLS"\necho "fake-node-out"\nexit "${FAKE_NODE_EXIT:-0}"\n', { mode: 0o755 });
      const runShell = (script, extraEnv, expectedExit = 0) => {
        const log = join(tmpDir, 'calls');
        writeFileSync(log, '');
        const r = spawnSync('bash', ['-e', '-c', script], {
          encoding: 'utf8',
          env: { ...process.env, PATH: `${tmpDir}:${process.env.PATH}`, CALLS: log, RUNNER_TEMP: tmpDir, ...extraEnv },
        });
        assert.equal(r.status, expectedExit, `${id} shell exit ${r.status} != ${expectedExit}: ${r.stderr}`);
        return readFileSync(log, 'utf8').split('\0').slice(0, -1);
      };
      if (id === 'platform-typecheck') {
        assert.deepEqual(runShell(findStep.run, {}), ['.github/scripts/passed-tasks.mjs', 'find', '--slot', 'typecheck']);
        for (const ev of ['pull_request', 'push', 'workflow_dispatch']) {
          assert.deepEqual(
            runShell(turboStep.run, { GITHUB_EVENT_NAME: ev }),
            ['.github/scripts/passed-tasks.mjs', 'run', '--slot', 'typecheck', '--', 'pnpm', 'typecheck', '--concurrency=4'],
            `${id} command on ${ev}`,
          );
        }
      } else {
        for (const shardRow of job.strategy.matrix.include) {
          const subst = (s) => s.replaceAll('${{ matrix.shard }}', String(shardRow.shard)).replaceAll('${{ matrix.packages }}', String(shardRow.packages));
          assert.deepEqual(runShell(subst(findStep.run), {}), ['.github/scripts/passed-tasks.mjs', 'find', '--slot', `test-${shardRow.shard}`]);
          for (const ev of ['pull_request', 'push', 'workflow_dispatch']) {
            assert.deepEqual(
              runShell(subst(turboStep.run), { GITHUB_EVENT_NAME: ev, SHARD_FILTER: shardRow.filter }),
              ['.github/scripts/passed-tasks.mjs', 'run', '--slot', `test-${shardRow.shard}`, '--', 'pnpm', 'exec', 'turbo', 'run', 'test', ...shardRow.filter.trim().split(/\s+/), `--concurrency=${shardRow.packages}`],
              `${id} shard ${shardRow.shard} command on ${ev}`,
            );
          }
          // On push, a failing node makes the step fail (pipefail) and the log file is written (tee).
          const vitestLog = join(tmpDir, 'main-vitest.log');
          rmSync(vitestLog, { force: true });
          runShell(subst(turboStep.run), { GITHUB_EVENT_NAME: 'push', SHARD_FILTER: shardRow.filter, FAKE_NODE_EXIT: '7' }, 7);
          assert.ok(existsSync(vitestLog), `${id} shard ${shardRow.shard}: push must write main-vitest.log`);
          assert.match(readFileSync(vitestLog, 'utf8'), /fake-node-out/, `${id} shard ${shardRow.shard}: main-vitest.log must contain node output`);
        }
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

test('passed-tasks reuse stays on platform-typecheck and platform-test only, semantically gated, with least permissions', () => {
  checkPassedTasksWorkflow(workflow);

  // Mutation 1: another job gets the step.
  const leaked = workflow.replace(
    '      - run: pnpm build\n',
    '      - run: node .github/scripts/passed-tasks.mjs find --slot static\n      - run: pnpm build\n',
  );
  assert.notEqual(leaked, workflow);
  assert.throws(() => checkPassedTasksWorkflow(leaked), /platform-static must not use passed-tasks/);

  // Mutation 2: `true ||` bypasses the find guard on cold/fork/docs-only runs.
  const bypass = workflow.replace(
    "      - id: passed_find\n        name: Find PR passed tasks\n        if: ${{ ",
    "      - id: passed_find\n        name: Find PR passed tasks\n        if: ${{ true || ",
  );
  assert.notEqual(bypass, workflow);
  assert.throws(() => checkPassedTasksWorkflow(bypass), /cold PR/);

  // Mutation 3: top-level permissions grow.
  const topPerm = workflow.replace('permissions:\n  contents: read\n', 'permissions:\n  contents: read\n  actions: read\n');
  assert.notEqual(topPerm, workflow);
  assert.throws(() => checkPassedTasksWorkflow(topPerm), /top-level permissions must stay contents: read/);

  // Mutation 4: job permissions grow.
  const jobPerm = workflow.replace(
    '    permissions:\n      contents: read\n      actions: read\n      pull-requests: read\n',
    '    permissions:\n      contents: write\n      actions: read\n      pull-requests: read\n',
  );
  assert.notEqual(jobPerm, workflow);
  assert.throws(() => checkPassedTasksWorkflow(jobPerm), /permissions must stay at most/);

  // Mutation 5: artifact step uploads raw .turbo/cache.
  const rawCache = workflow.replace(
    '          path: ${{ runner.temp }}/passed-tasks-out/passed-tasks-typecheck.json\n',
    '          path: .turbo/cache\n',
  );
  assert.notEqual(rawCache, workflow);
  assert.throws(() => checkPassedTasksWorkflow(rawCache), /artifact path in \.turbo\/cache must be list file only/);

  // Mutation 6: workspace-wide upload glob.
  const globUpload = workflow.replace(
    '          path: ${{ runner.temp }}/passed-tasks-out/passed-tasks-typecheck.json\n',
    "          path: '**/*'\n",
  );
  assert.notEqual(globUpload, workflow);
  assert.throws(() => checkPassedTasksWorkflow(globUpload), /upload must name exact list file path/);

  // Mutation 7: output-directory upload instead of exact file.
  const dirUpload = workflow.replace(
    '          path: ${{ runner.temp }}/passed-tasks-out/passed-tasks-typecheck.json\n',
    '          path: ${{ runner.temp }}/passed-tasks-out\n',
  );
  assert.notEqual(dirUpload, workflow);
  assert.throws(() => checkPassedTasksWorkflow(dirUpload), /upload must name exact list file path/);

  // Mutation 8: test step runs only when cold.
  const coldOnlyTest = workflow.replace(
    "      - name: Test (shard ${{ matrix.shard }})\n        if: ${{ env.DOCS_ONLY != 'true' }}\n",
    "      - name: Test (shard ${{ matrix.shard }})\n        if: ${{ env.DOCS_ONLY != 'true' && env.TURBO_FORCE == 'true' }}\n",
  );
  assert.notEqual(coldOnlyTest, workflow);
  assert.throws(() => checkPassedTasksWorkflow(coldOnlyTest), /fork PR/);

  // Mutation 9: typecheck step executes `true` with old command left in a comment.
  const commentedCmd = workflow.replace(
    '      - run: node .github/scripts/passed-tasks.mjs run --slot typecheck -- pnpm typecheck --concurrency=4\n',
    '      - run: |\n          # node .github/scripts/passed-tasks.mjs run --slot typecheck -- pnpm typecheck --concurrency=4\n          true\n',
  );
  assert.notEqual(commentedCmd, workflow);
  assert.throws(() => checkPassedTasksWorkflow(commentedCmd), /command on pull_request/);

  // Mutation 10: empty expected-head mapping.
  const emptyHead = workflow.replace(
    '          PASSED_EXPECTED_HEAD_SHA: ${{ steps.passed_find.outputs.head_sha }}\n',
    "          PASSED_EXPECTED_HEAD_SHA: ''\n",
  );
  assert.notEqual(emptyHead, workflow);
  assert.throws(() => checkPassedTasksWorkflow(emptyHead), /PASSED_EXPECTED_HEAD_SHA/);

  // Mutation 11: main cache save with push-only restriction removed.
  const nonPushCache = workflow.replace(
    "      - uses: actions/cache/save@v6\n        if: ${{ !cancelled() && github.event_name == 'push' && env.DOCS_ONLY != 'true' }}\n        with:\n          path: .turbo/cache\n          key: turbo-${{ runner.os }}-node${{ hashFiles('.nvmrc') }}-typecheck-${{ github.sha }}\n",
    "      - uses: actions/cache/save@v6\n        if: ${{ !cancelled() && env.DOCS_ONLY != 'true' }}\n        with:\n          path: .turbo/cache\n          key: turbo-${{ runner.os }}-node${{ hashFiles('.nvmrc') }}-typecheck-${{ github.sha }}\n",
  );
  assert.notEqual(nonPushCache, workflow);
  assert.throws(() => checkPassedTasksWorkflow(nonPushCache), /cold PR/);

  // Mutation 12: second PR-only cache-save step.
  const secondCache = workflow.replace(
    "          key: turbo-${{ runner.os }}-node${{ hashFiles('.nvmrc') }}-typecheck-${{ github.sha }}\n",
    "          key: turbo-${{ runner.os }}-node${{ hashFiles('.nvmrc') }}-typecheck-${{ github.sha }}\n      - uses: actions/cache/save@v6\n        if: ${{ github.event_name == 'pull_request' }}\n        with:\n          path: .turbo/cache\n          key: pr-cache\n",
  );
  assert.notEqual(secondCache, workflow);
  assert.throws(() => checkPassedTasksWorkflow(secondCache), /must have exactly one actions\/cache\/save step/);

  // Mutation 13: download sets name alongside artifact-ids.
  const downloadWithName = workflow.replace(
    '          artifact-ids: ${{ steps.passed_find.outputs.artifact_id }}\n',
    '          artifact-ids: ${{ steps.passed_find.outputs.artifact_id }}\n          name: passed-tasks-typecheck\n',
  );
  assert.notEqual(downloadWithName, workflow);
  assert.throws(() => checkPassedTasksWorkflow(downloadWithName), /download must not set name alongside artifact-ids/);

  // Mutation 14: SHARD_FILTER replaced with a fixed filter.
  const fixedShardFilter = workflow.replace(
    '          SHARD_FILTER: ${{ matrix.filter }}\n',
    '          SHARD_FILTER: --filter=@ap/ui\n',
  );
  assert.notEqual(fixedShardFilter, workflow);
  assert.throws(() => checkPassedTasksWorkflow(fixedShardFilter), /SHARD_FILTER must map matrix\.filter/);

  // Mutation 15: shard command hardcodes shard 1's filter instead of $SHARD_FILTER (caught on shard 2).
  const hardcodedShard1 = workflow.replaceAll(
    'turbo run test $SHARD_FILTER',
    'turbo run test --filter=@ap/feature-screens --filter=@ap/platform-web',
  );
  assert.notEqual(hardcodedShard1, workflow);
  assert.throws(() => checkPassedTasksWorkflow(hardcodedShard1), /shard 2 command on pull_request/);

  // Mutation 16: pipefail removed from main push shard command.
  const noPipefail = workflow.replace('            set -o pipefail\n', '');
  assert.notEqual(noPipefail, workflow);
  assert.throws(() => checkPassedTasksWorkflow(noPipefail), /shell exit 0 != 7/);

  // Mutation 17: tee removed from main push shard command.
  const noTee = workflow.replace(' 2>&1 | tee "$RUNNER_TEMP/main-vitest.log"', '');
  assert.notEqual(noTee, workflow);
  assert.throws(() => checkPassedTasksWorkflow(noTee), /push must write main-vitest\.log/);

  // Mutation 18: another job downloads a list by artifact ID, without the artifact name, even into a generic path.
  const byIdElsewhere = workflow.replace(
    '      - run: pnpm build\n',
    '      - uses: actions/download-artifact@v8\n        with:\n          artifact-ids: 1\n          path: ${{ runner.temp }}/other-dir\n      - run: pnpm build\n',
  );
  assert.notEqual(byIdElsewhere, workflow);
  assert.throws(() => checkPassedTasksWorkflow(byIdElsewhere), /platform-static must not download artifacts by artifact-ids/);
});
