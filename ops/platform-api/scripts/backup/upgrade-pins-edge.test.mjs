import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import {
  OLD_PINS,
  assertStartsContainer,
  pinned,
  pinsNaming,
  printedStarts,
  tmp,
  values,
} from './backup.test-support.mjs';

describe('b10b FIX3 upgrade owns the restore pin file (stub docker)', () => {
  // A web-only rebuild whose first upgrade was interrupted after `up -d`: same backend, the edge runs another web image (#4751).
  describe('the pin file and the installed edge image (#4751)', () => {
    // A failure in step 3, one after the backup with nothing pending, and a finished upgrade.
    const threeRuns = (pinText, env) => {
      const at = (target, extraEnv) =>
        pinned(target, { pinText, extraEnv: { ...env, ...extraEnv } });
      const step3 = at('local', { STUB_DUMP_RC: '3' });
      const late = at('v2', { STUB_MIGRATE_RC: '1', STUB_TWO_TAGS: '1' });
      const done = at('v2', {});
      assert.deepEqual(
        [step3.code, late.code, done.code],
        [1, 1, 0],
        step3.err + late.err + done.err,
      );
      assertStartsContainer(step3.err);
      return { step3, late, done };
    };
    const OTHER_EDGE = { STUB_EDGE_ID: 'sha256:web2' };
    const EDGE_ONEOFF = { STUB_EDGE_ONEOFF: '1' }; // it runs sha256:cedgerun
    const NAMED = 'the release it names';
    const EARLIER = 'an earlier release (choose a backup of it that verify-backup.sh accepts)';
    const BACKEND_DIFFERS = 'the installed backend (sha256:older, installed sha256:cbackend)';
    const UNREAD =
      'cannot be compared with the installed edge: the image of its container could not be read';
    for (const [name, pinText, env, why, back, differs] of [
      [
        'only edge differs',
        OLD_PINS,
        OTHER_EDGE,
        'names other images than the installed edge (sha256:cedge, installed sha256:web2)',
        NAMED,
        true,
      ],
      [
        'backend and edge differ',
        pinsNaming('sha256:older'),
        OTHER_EDGE,
        `names other images than ${BACKEND_DIFFERS} and edge (sha256:cedge, installed sha256:web2)`,
        NAMED,
        true,
      ],
      [
        'the edge id in the pin file cannot be read',
        pinsNaming('sha256:cbackend', 'platform-release-web:local'),
        {},
        'names no edge image id that can be read',
        EARLIER,
        false,
      ],
      [
        'backend differs, the edge id in the pin file cannot be read',
        pinsNaming('sha256:older', ''),
        {},
        `names other images than ${BACKEND_DIFFERS} and names no edge image id that can be read`,
        EARLIER,
        true,
      ],
      ['the edge image cannot be read', OLD_PINS, { STUB_EDGE_ID: '' }, UNREAD, NAMED, false],
      ['docker fails on edge', OLD_PINS, { STUB_EDGE_PS_RC: '1' }, UNREAD, NAMED, false],
      ['docker inspect fails', OLD_PINS, { STUB_EDGE_INSPECT_RC: '1' }, UNREAD, NAMED, false],
      [
        'the edge container is stopped',
        OLD_PINS,
        { ...OTHER_EDGE, STUB_EDGE_STOPPED: '1' },
        'names other images than the installed edge (sha256:cedge, installed sha256:web2)',
        NAMED,
        true,
      ],
      [
        'the pin file names the image of a one-off edge container only',
        pinsNaming('sha256:cbackend', 'sha256:cedgerun'),
        { ...OTHER_EDGE, ...EDGE_ONEOFF },
        'names other images than the installed edge (sha256:cedgerun, installed sha256:web2)',
        NAMED,
        true,
      ],
    ]) {
      test(`${name}: the reason, no way back by the pin file, and a way that keeps the installed release`, () => {
        const { step3, late, done } = threeRuns(pinText, env);
        for (const [r, file] of [
          [step3, step3.pinFile],
          [late, late.pinFile],
          [done, join(dirname(done.pinFile), done.pre[0])],
        ]) {
          const line = `   restore pin file ${file} ${why}. Do NOT start platform-api with it. To go back to ${back}, restore a backup`;
          assert.equal(r.err.split(line).length, 2, `${line}\n${r.err}`);
          assert.deepEqual(printedStarts(r.err), []);
          assert.doesNotMatch(r.err, /still names the previous images|mv -f|move :local back/);
        }
        assert.match(late.err, /scripts\/backup\/restore\.sh \S+ --project <new-project>/);
        assert.equal(
          /The backup above holds the release that was/.test(late.err),
          differs,
          late.err,
        );
      });
    }
    for (const [name, pinText, env] of [
      ['both are the installed images', OLD_PINS, {}],
      ['no edge container', pinsNaming('sha256:cbackend', 'sha256:other'), { STUB_NO_CID: 'edge' }],
      ['no edge container or edge id', pinsNaming('sha256:cbackend', ''), { STUB_NO_CID: 'edge' }],
      ['only a one-off edge container', OLD_PINS, { STUB_NO_CID: 'edge', ...EDGE_ONEOFF }],
      ['a one-off edge container with another image too', OLD_PINS, EDGE_ONEOFF],
    ]) {
      test(`${name}: the pin file is a way back`, () => {
        const { step3, late, done } = threeRuns(pinText, env);
        assert.match(step3.err, /or first move :local back: docker tag /);
        assert.deepEqual(printedStarts(late.err), [`${late.dc} up -d`.replace(values(), '')]);
        assert.match(done.err, /to roll the pins back: mv -f /);
        for (const r of [step3, late, done]) assert.doesNotMatch(r.err, /Do NOT start/);
      });
    }
    // The statement serves only a start of the previous backend on this database: a pin file that is no way back leaves none.
    const queueLine = (dc, version) =>
      version
        ? `The migrate job moved the job queue schema from version 30 to 49. To start the previous backend image on this database, first run: ${dc} stop backend; ${dc} exec -T postgres psql -U postgres -d platform -c 'update pgboss.version set version = 30' (backup-restore-upgrade.md, Job queue schema version)\n`
        : `The job queue schema version is unknown (it could not be read; it was 30 before this upgrade). Before starting the previous backend image on this database, read it: ${dc} exec -T postgres psql -U postgres -d platform -c 'select version from pgboss.version'. If it is not 30, follow backup-restore-upgrade.md, Job queue schema version.\n`;
    for (const version of ['49', '']) {
      for (const [name, options, printed] of [
        ['only edge differs', { extraEnv: OTHER_EDGE }, false],
        ['backend differs', { pinText: pinsNaming('sha256:older') }, false],
        ['matching pin file', {}, true],
        ['no pin file', { pins: false, extraEnv: OTHER_EDGE }, true],
      ]) {
        test(`${name}, job queue schema 30 -> '${version}': ${printed ? 'what to do before the previous backend starts' : 'nothing about starting the previous backend'}`, () => {
          for (const [code, env] of [
            [1, { STUB_MIGRATE_RC: '1', STUB_TWO_TAGS: '1' }],
            [0, {}],
          ]) {
            const extraEnv = { ...options.extraEnv, ...env, STUB_QUEUE_AFTER: version };
            const r = pinned('v2', { ...options, extraEnv });
            assert.equal(r.code, code, r.err);
            const dc = options.pins === false ? r.dc.replace(` -f ${r.pinFile}`, '') : r.dc;
            assert.equal(r.err.split(queueLine(dc, version)).length, printed ? 2 : 1, r.err);
            if (printed) continue;
            assert.doesNotMatch(r.err, /pgboss|stop backend|job queue|previous backend image/i);
            assert.match(r.err, /Do NOT start platform-api with it\. To go back to /);
          }
        });
      }
    }
    test('only edge differs, the migrate job may still run: the version is unknown and nothing may start yet', () => {
      const running = join(tmp(), 'running');
      writeFileSync(running, '');
      const r = pinned('v2', {
        extraEnv: {
          ...OTHER_EDGE,
          STUB_MIGRATE_RC: '1',
          STUB_MIGRATE_RUNNING: running,
          STUB_MIGRATE_STUCK: '1',
          BACKUP_MAINTENANCE_DIR: tmp(), // the lock stays
        },
      });
      assert.equal(r.code, 1, r.err);
      assert.match(r.err, /is unknown \(it was 30 before this upgrade\)\. Do not start the prev/);
      assert.match(r.err, /The maintenance lock is KEPT/);
      assert.doesNotMatch(r.err, /still names the previous images|update pgboss/);
    });
  });
});
