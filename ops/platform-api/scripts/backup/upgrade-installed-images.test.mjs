import assert from 'node:assert/strict';
import { copyFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  COMPOSE,
  MIGRATES,
  MIGRATE_RUN,
  ONEOFF,
  ONEOFFS,
  STOPPED,
  assertStoppedBlock,
  dcCmd,
  go,
  idx,
  manifestOf,
  printedStarts,
  startsBackend,
  tmp,
  values,
} from './backup.test-support.mjs';

describe('upgrade.sh ordering (stub docker)', () => {
  for (const [state, env] of [
    ['absent', { STUB_BACKEND_NAMES: '' }],
    ['stopped from the start', STOPPED],
    ['running', {}],
  ])
    test(`#4737: a running one-off container, service container ${state}: the upgrade and its nested backup finish`, () => {
      const r = go({ ...ONEOFF, ...env });
      assert.equal(r.code, 0, r.err);
      assert.ok(!r.calls.some((c) => c.startsWith('start ')), r.log);
      // Only the upgrade stops it: its nested backup finds nothing running.
      assert.equal(r.calls.filter((c) => / stop backend$/.test(c)).length, 1, r.log);
      const failed = go({ ...ONEOFF, ...env, STUB_DUMP_RC: '3' });
      assert.equal(failed.code, 1, failed.err);
      if (state === 'running') assert.match(failed.err, /: docker start review_stack_backend_1$/m);
      else assertStoppedBlock(failed.err, { backup: false });
    });
  test('a failed migrate job that moved the job queue schema: the version is read again, not remembered', () => {
    const r = go({ STUB_MIGRATE_RC: '1', STUB_QUEUE_AFTER: '49' });
    assert.equal(r.code, 1, r.err);
    assert.match(r.err, /from version 30 to 49/);
    assert.equal(r.err.split('update pgboss.version set version = 30').length - 1, 1, r.err);
  });
  describe('the job queue schema version of the database against the installed backend image', () => {
    const readsBackend = (c) => /^run .*--entrypoint node sha256:cbackend .*pg-boss/.test(c);
    const assertUntouched = (r) => {
      assert.equal(r.code, 1, r.err);
      assert.match(r.err, /REFUSING: .*[Nn]othing was stopped/s);
      assert.equal(idx(r.calls, / stop |^tag |pg_dump|(^| )start \S*backend/), -1, r.log);
      assert.equal(idx(r.calls, MIGRATE_RUN), -1, r.log);
      assert.equal(r.calls.findIndex(startsBackend), -1, r.log);
      assert.deepEqual(readdirSync(r.root), []);
      assert.deepEqual(printedStarts(r.err), []);
    };
    for (const pins of [false, true]) {
      test(`database newer (${pins ? 'pin file' : 'no pin file'}): refused, with the commands that put the number back`, () => {
        const dir = tmp();
        const composeFile = join(dir, 'docker-compose.production.yml');
        copyFileSync(COMPOSE, composeFile);
        const pinFile = join(dir, 'docker-compose.restore-platform-api.yml');
        if (pins) writeFileSync(pinFile, 'services: {}\n');
        const r = go({ STUB_QUEUE_BEFORE: '49', STUB_BACKEND_QUEUE: '30' }, { composeFile });
        assertUntouched(r);
        const dc = `${values()}docker compose -p platform-api --env-file ${r.envFile} -f ${composeFile}${pins ? ` -f ${pinFile}` : ''}`;
        const steps = [
          `${dc} stop backend\n`,
          `${dc} exec -T postgres psql -U postgres -d platform -c 'update pgboss.version set version = 30'\n`,
          `upgrade.sh local --project platform-api --env-file ${r.envFile} --compose-file ${composeFile}\n`,
        ].map((text) => r.err.indexOf(text));
        assert.ok(steps[0] >= 0 && steps[0] < steps[1] && steps[1] < steps[2], r.err);
      });
    }
    test('database newer, with an override file: every printed command keeps it, the rerun too', () => {
      const override = join(tmp(), 'site override.yml');
      writeFileSync(override, 'services: {}\n');
      const r = go({
        STUB_QUEUE_BEFORE: '49',
        STUB_BACKEND_QUEUE: '30',
        BK_COMPOSE_OVERRIDE: override,
      });
      assertUntouched(r);
      const quoted = override.replace(' ', '\\ ');
      const steps = r.err.split('\n').filter((line) => /^\S* *[123]\. /.test(line));
      assert.equal(steps.length, 3, r.err);
      for (const line of steps.slice(0, 2)) assert.ok(line.includes(` -f ${quoted} `), line);
      assert.ok(steps[2].includes(` BK_COMPOSE_OVERRIDE=${quoted} BACKUP_ROOT=`), steps[2]);
    });
    test('database older: refused, previous images first, no statement', () => {
      const r = go({ STUB_QUEUE_BEFORE: '30', STUB_BACKEND_QUEUE: '49' });
      assertUntouched(r);
      assert.match(r.err, /cannot start on this database/);
      assert.match(r.err, /Put the previous images back first/);
      assert.match(r.err, /backup-restore-upgrade\.md, Job queue schema version/);
      assert.doesNotMatch(r.err, /update pgboss/);
    });
    test('equal: read without a network from the image of the container, before the stop, and the upgrade goes on', () => {
      for (const version of ['30', '49']) {
        const r = go({
          STUB_QUEUE_BEFORE: version,
          STUB_BACKEND_QUEUE: version,
          STUB_QUEUE_AFTER: '49',
        });
        assert.equal(r.code, 0, r.err);
        const read = r.calls.findIndex(readsBackend);
        assert.ok(read >= 0 && read < idx(r.calls, /^tag /), r.log);
        assert.match(r.calls[read], /--pull never --network none /);
      }
    });
    for (const [name, env] of [
      ['the image cannot be run', { STUB_BACKEND_QUEUE_RC: '1' }],
      ['the image names no version', { STUB_BACKEND_QUEUE: '' }],
      ['the answer is no whole number', { STUB_BACKEND_QUEUE: 'undefined' }],
    ]) {
      test(`unreadable (${name}): refused`, () => {
        const r = go(env);
        assertUntouched(r);
        assert.match(r.err, /could not read the job queue schema version .*backend image/);
      });
    }
    test('no backend container: nothing to compare, the upgrade goes on', () => {
      const r = go({ STUB_NO_CID: 'backend', STUB_QUEUE_BEFORE: '49', STUB_QUEUE_AFTER: '49' });
      assert.equal(r.code, 0, r.err);
      assert.equal(r.calls.findIndex(readsBackend), -1, r.log);
    });
  });
  for (const [name, env] of [
    ['the read fails', { STUB_QUEUE_AFTER_RC: '1' }],
    ['the read returns nothing', { STUB_QUEUE_AFTER: '' }],
    ['the read returns no whole number', { STUB_QUEUE_AFTER: '4x' }],
  ]) {
    test(`job queue schema version unknown after the migration (${name}): said so, and it stops nothing`, () => {
      for (const migrateRc of ['0', '1']) {
        const r = go({ ...env, STUB_MIGRATE_RC: migrateRc });
        assert.equal(String(r.code), migrateRc, r.err);
        assert.equal(r.calls.some(startsBackend), migrateRc === '0', r.log);
        assert.match(r.err, /job queue schema version is unknown .*it was 30 before/);
        assert.ok(
          r.err.includes(
            dcCmd(
              r.envFile,
              "exec -T postgres psql -U postgres -d platform -c 'select version from pgboss.version'",
            ),
          ),
          r.err,
        );
        assert.match(r.err, /backup-restore-upgrade\.md, Job queue schema version/);
        assert.doesNotMatch(r.err, /set version =|from version 30 to/);
      }
    });
  }
  // A one-off `run` container that is left over: newest, so docker names it first, and it runs another image.
  for (const [oneoff, left] of ONEOFFS)
    for (const [service, env] of [
      ['running', {}],
      ['stopped', STOPPED],
      ['absent', { STUB_BACKEND_NAMES: '' }],
    ])
      test(`one-off backend ${oneoff}, service container ${service}: compared, tagged and recorded is the service image (#4759)`, () => {
        const installed = service !== 'absent';
        const r = go({ ...left, ...env });
        assert.equal(r.code, 0, r.err);
        assert.doesNotMatch(r.log, /cbackendrun/);
        const tags = r.calls.filter((c) => c.includes(' platform-release-backend:pre-'));
        assert.equal(tags.length, installed ? 1 : 0, r.log);
        if (installed) assert.match(tags[0], /^tag sha256:cbackend /);
        assert.ok(
          manifestOf(r.root).includes(`"backend": "${installed ? 'sha256:cbackend' : ''}"`),
          manifestOf(r.root),
        );
        // The database fits only the one-off container: that is no installed pair.
        const other = go({ ...left, ...env, STUB_QUEUE_BEFORE: '49', STUB_QUEUE_AFTER: '49' });
        assert.equal(other.code, installed ? 1 : 0, other.err);
        if (installed)
          assert.match(other.err, /is 49, but the installed .* sha256:cbackend needs 30/);
      });
  for (const [name, env, names] of [
    [
      'a running and a stopped backend',
      { STUB_EXTRA: 'backend:exited' },
      'platform-api-backend-2, platform-api-backend-1',
    ],
    [
      'two stopped backends',
      { ...STOPPED, STUB_EXTRA: 'backend:exited' },
      'platform-api-backend-2, platform-api-backend-1',
    ],
    ['two edges', { STUB_EXTRA: 'edge:running' }, 'platform-api-edge-2, platform-api-edge-1'],
    [
      'a running and a stopped edge',
      { STUB_EXTRA: 'edge:exited' },
      'platform-api-edge-2, platform-api-edge-1',
    ],
  ])
    test(`${name}: refused before any stop, with their names (#4759)`, () => {
      const r = go(env);
      assert.equal(r.code, 1, r.err);
      assert.ok(r.err.includes(`containers (${names})`), r.err);
      assert.match(r.err, /REFUSING: .*Nothing was stopped/);
      assert.equal(idx(r.calls, / stop |^tag |pg_dump/), -1, r.log);
      assert.deepEqual(readdirSync(r.root), []);
    });
  for (const [name, env] of [
    ['docker fails', { STUB_EDGE_PS_RC: '1' }],
    ['its image cannot be read', { STUB_EDGE_INSPECT_RC: '1' }],
  ])
    test(`an edge that cannot be read (${name}) is not reported as absent (#4759)`, () => {
      const r = go(env);
      assert.equal(r.code, 0, r.err);
      assert.doesNotMatch(r.err, /no edge container/);
      assert.match(r.err, /WARNING: .*edge.* could not be read; no :pre-\S+ rollback tag/);
    });

  for (const [name, env, tagged, asItIs, why] of MIGRATES)
    for (const fits of [false, true])
      test(`migrate container, ${name}; the compared image ${fits ? 'fits' : 'does not fit'} the journal: rollback tag and nested backup (#4759)`, () => {
        const r = go({ ...env, ...(fits ? { STUB_TWO_TAGS: '1' } : {}) });
        assert.equal(r.code, 0, r.err);
        assert.doesNotMatch(r.log, /cmigraterun/);
        const tags = r.calls.filter((c) => /^tag \S+ platform-release-migrate:pre-/.test(c));
        assert.deepEqual(
          tags.map((c) => c.split(' ')[1]),
          tagged ? ['sha256:cmigrate'] : [],
        );
        const warned = r.err.split('\n').filter((l) => /WARNING: .*the migrate image/.test(l));
        assert.equal(warned.length, tagged ? 0 : 1, r.err);
        if (why) assert.ok(warned[0].includes(`WARNING: ${why}; no :pre-`), r.err);
        assert.equal(r.err.includes('(no migrate image)'), !tagged, r.err);
        const id = asItIs ? 'sha256:cmigrate' : fits ? 'sha256:imageid' : '';
        const m = manifestOf(r.root);
        assert.ok(m.includes(`"migrate": "${id}"`), m);
        // The nested backup compares the rollback tag, or without one the name that was installed.
        const compared = r.calls.filter((c) =>
          /--entrypoint cat platform-release-migrate:/.test(c),
        );
        assert.equal(compared.length, asItIs ? 0 : 1, r.log);
        if (!asItIs) assert.equal(compared[0].includes('migrate:pre-'), tagged, compared[0]);
      });
});
