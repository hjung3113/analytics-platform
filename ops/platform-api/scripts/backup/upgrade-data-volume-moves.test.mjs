import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  MIGRATE_RUN,
  STOPPED,
  UP_DATA,
  UP_LAST,
  UP_LAST_DATA,
  assertRefusedUntouched,
  go,
  idx,
  printedStarts,
  probeOut,
  startsBackend,
  tmp,
} from './backup.test-support.mjs';

describe('upgrade.sh ordering (stub docker)', () => {
  describe('data volume identity check before stop (#4787)', () => {
    // The real containers after each start, against what was recorded before the stop: `volumes_from` can attach other data
    // than the check container had. AT_DATA: step 3; AT_LAST: the data services of step 5; AT_END: after the last `up`.
    const AT = { minio: '/data', postgres: '/var/lib/postgresql/data' };
    const attached = (svc, root) =>
      probeOut([{ d: AT[svc], id: '10:999' }], [{ m: AT[svc], root }]);
    const assertMoved = (r, svc, code = 1) => {
      assert.equal(r.code, code, r.err);
      assert.doesNotMatch(r.err, /UPGRADE OK/);
      assert.match(
        r.err,
        new RegExp(`${svc} after its start: ${AT[svc]} is not what was attached`),
      );
      assert.match(
        r.err,
        new RegExp(`Recorded before the stop: volume platform-api_${svc} .*mounted from /vol/0`),
      );
      assert.match(r.err, /Attached now: mounted from \/old-copy/);
      assert.doesNotMatch(r.log + r.err, /volume rm|rm -v/);
      const at = [
        'Do NOT start platform-api',
        '   1. Name the volumes',
        '   2. Recreate postgres and minio',
        '   3. Only when that command has succeeded',
        'restore the verified backup of this run',
      ].map((text) => r.err.indexOf(text));
      assert.ok(at[0] >= 0, r.err);
      assert.deepEqual(
        at,
        at.toSorted((a, b) => a - b),
        r.err,
      );
      assert.match(
        printedStarts(r.err)[0],
        / up -d --force-recreate --always-recreate-deps --wait postgres minio$/,
      );
    };
    for (const svc of ['postgres', 'minio']) {
      const SVC = svc.toUpperCase();
      test(`${svc} on other data after the start of step 3 (volumes_from): stops before the migration`, () => {
        const r = go({ [`STUB_${SVC}_AT_DATA`]: attached(svc, '/old-copy') });
        assertMoved(r, svc);
        assert.ok(idx(r.calls, UP_DATA) >= 0, r.log);
        assert.equal(idx(r.calls, MIGRATE_RUN), -1, r.log);
        assert.equal(r.calls.findIndex(startsBackend), -1, r.log);
        assert.match(r.err, /did not change or remove the volumes that were in use before/);
      });
      test(`${svc} on other data after the data services of step 5: the backend is not started`, () => {
        const r = go({ [`STUB_${SVC}_AT_LAST`]: attached(svc, '/old-copy') });
        assertMoved(r, svc);
        assert.ok(idx(r.calls, UP_LAST_DATA) > idx(r.calls, MIGRATE_RUN), r.log);
        assert.equal(r.calls.findIndex(startsBackend), -1, r.log);
        assert.match(r.err, /The migrate job of this run finished on the recorded data/);
        assert.doesNotMatch(r.err, /serve again without upgrading|docker start /);
        assert.match(printedStarts(r.err)[1], UP_LAST);
        // Files of another name in step 2 have to be named in step 3 too: its command holds those of this run.
        assert.match(
          r.err,
          /The commands of steps 2 and 3 hold the -f files .* name that one in both\./,
        );
      });
      test(`${svc} on other data after the last up: the backend is stopped and the run fails`, () => {
        const r = go({ [`STUB_${SVC}_AT_END`]: attached(svc, '/old-copy') });
        assertMoved(r, svc);
        assert.ok(idx(r.calls, /^stop cid-backend$/) > idx(r.calls, UP_LAST), r.log);
        assert.equal(idx(r.calls, /health\/ready/), -1, r.log);
        assert.match(r.err, /The backend is stopped\. What it wrote after a start of this run/);
      });
      // An `up` that fails or is interrupted can have moved the data as well as a finished one.
      for (const [name, code, env] of [
        [
          'fails',
          1,
          {
            DATA: { STUB_DATA_RC: '1' },
            LAST: { STUB_DATA_LAST_RC: '1' },
            END: { STUB_UP_RC: '1' },
          },
        ],
        [
          'is interrupted',
          143,
          {
            DATA: { STUB_DATA_SIGNAL: 'TERM' },
            LAST: { STUB_LAST_SIGNAL: 'TERM' },
            END: { STUB_UP_SIGNAL: 'TERM' },
          },
        ],
        [
          'is compared when a signal comes',
          143,
          {
            DATA: { STUB_VERIFY_SIGNAL: 'DATA' },
            LAST: { STUB_VERIFY_SIGNAL: 'LAST' },
            END: { STUB_VERIFY_SIGNAL: 'END' },
          },
        ],
      ])
        for (const at of ['DATA', 'LAST', 'END'])
          for (const start of [{}, STOPPED])
            test(`${svc} on other data after an up that ${name} (${at}, backend ${start === STOPPED ? 'stopped' : 'running'} at the start): the same comparison and way back`, () => {
              const r = go({
                ...env[at],
                ...start,
                [`STUB_${SVC}_AT_${at}`]: attached(svc, '/old-copy'),
              });
              assertMoved(r, svc, code);
              assert.match(r.err, /or the start of postgres or minio failed, in this order/);
              assert.equal(idx(r.calls, MIGRATE_RUN) >= 0, at !== 'DATA', r.log);
              assert.equal(r.calls.findIndex(startsBackend) >= 0, at === 'END', r.log);
              if (at !== 'DATA')
                assert.ok(idx(r.calls, /^stop cid-backend$/) > idx(r.calls, UP_LAST), r.log);
              // The way on comes after the way back only.
              assert.equal(printedStarts(r.err).length, at === 'DATA' ? 1 : 2, r.err);
              assert.doesNotMatch(r.err, /To go on with the new release|stays up/);
            });
      test(`${svc}: without a whole record of what was attached no start counts as confirmed`, () => {
        for (const how of ['gone', 'empty', 'cut', 'endfirst']) {
          // Other data after that start: nothing to compare it with must not read as the same.
          const r = go({
            TMPDIR: tmp(),
            STUB_BREAK_REC: `${svc} ${how}`,
            [`STUB_${SVC}_AT_DATA`]: attached(svc, '/old-copy'),
          });
          assert.equal(r.code, 1, `${how}\n${r.err}`);
          assert.match(
            r.err,
            new RegExp(`${svc} after its start: the record of what was attached`),
          );
          assert.equal(idx(r.calls, MIGRATE_RUN), -1, r.log);
          assert.match(r.err, /Do NOT start platform-api/);
        }
      });
      test(`${svc}: a record that goes away while the mounts are read does not make other data pass`, () => {
        for (const how of ['gone', 'empty'])
          for (const at of ['DATA', 'LAST', 'END'])
            assertMoved(
              go({
                TMPDIR: tmp(),
                STUB_REC_WHILE_READ: how,
                [`STUB_${SVC}_AT_${at}`]: attached(svc, '/old-copy'),
              }),
              svc,
            );
      });
      test(`${svc} on other data after a last up that made several backends: all of them are stopped`, () => {
        const r = go({
          STUB_LATE_EXTRA: 'backend:running',
          [`STUB_${SVC}_AT_END`]: attached(svc, '/old-copy'),
        });
        assertMoved(r, svc);
        const stop = r.calls.find((c) => /^stop /.test(c)) ?? '';
        assert.deepEqual(stop.split(' ').slice(1).sort(), [
          'platform-api-backend-1',
          'platform-api-backend-2',
        ]);
        assert.match(r.err, /The backend is stopped\. What it wrote after a start of this run/);
      });
      test(`${svc}: mounts that cannot be read after a start stop the run`, () => {
        for (const at of ['DATA', 'LAST', 'END']) {
          const r = go({ [`STUB_${SVC}_AT_${at}`]: 'unreadable' });
          assert.equal(r.code, 1, r.err);
          assert.match(r.err, new RegExp(`${svc} after its start: could not read the mounts`));
          assert.doesNotMatch(r.err, /UPGRADE OK/);
          assert.equal(idx(r.calls, MIGRATE_RUN) >= 0, at !== 'DATA', r.log);
        }
      });
      test(`${svc}: a post_start hook, or a config inside the data, is refused before a check container starts`, () => {
        const probes = (r) =>
          r.calls.filter((c) => new RegExp(`-volcheck-.* sh ${svc} -c `).test(c));
        const yaml = (target) =>
          `services:\n  other:\n    configs:\n      - source: x\n        target: ${AT[svc]}/x\n  ${svc}:\n    configs:\n      - source: k\n${target ? `        target: ${target}\n` : ''}    image: i\n`;
        const hook = go({ [`STUB_${SVC}_SETS`]: 'post_start' });
        assertRefusedUntouched(hook);
        assert.match(hook.err, new RegExp(`${svc} has a post_start hook`));
        assert.deepEqual(probes(hook), []);
        for (const target of [
          `${AT[svc]}/app.conf`,
          AT[svc],
          `'${AT[svc]}/a: b'`,
          `/x/..${AT[svc]}/y`,
        ]) {
          const r = go({ [`STUB_${SVC}_SETS`]: 'configs', STUB_CONFIG_YAML: yaml(target) });
          assertRefusedUntouched(r);
          assert.match(
            r.err,
            new RegExp(`${svc} has a config or secret inside a data volume`),
            target,
          );
          assert.deepEqual(probes(r), [], target);
        }
        for (const text of ['', 'services:\n  other: {}\n'])
          assertRefusedUntouched(go({ [`STUB_${SVC}_SETS`]: 'configs', STUB_CONFIG_YAML: text }));
        for (const target of ['/etc/app.conf', '']) {
          const r = go({ [`STUB_${SVC}_SETS`]: 'configs', STUB_CONFIG_YAML: yaml(target) });
          assert.equal(r.code, 0, r.err);
          assert.equal(probes(r).length, 1, r.log);
        }
      });
      test(`${svc}: a stopped container is read with the tmpfs mounts it has below its data`, () => {
        const r = go({
          [`STUB_${SVC}`]: 'exited',
          STUB_TMPFS: `${AT[svc]}/cache /run/other`,
        });
        assert.equal(r.code, 0, r.err);
        const read = r.calls.find((c) => c.includes(`--volumes-from cid-${svc} `));
        assert.ok(read.includes(` --tmpfs ${AT[svc]}/cache --entrypoint sh `), read);
        assert.ok(read.includes(' --no-healthcheck '), read);
      });
    }
  });
});
