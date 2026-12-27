import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import {
  HEADING,
  MIGRATE_RUN,
  OLD_PINS,
  OPS,
  STOPPED,
  assertStoppedBlock,
  pinned,
  pinsNaming,
  printedStarts,
  run,
  tmp,
} from './backup.test-support.mjs';

describe('b10b FIX3 upgrade owns the restore pin file (stub docker)', () => {
  // An earlier upgrade can have applied its migrations and stopped before it created the new backend container: the installed
  // backend and the pin file still name the previous release, the database is on the newer one (#4731).
  describe('the backend was not running when the upgrade started (#4731)', () => {
    const mvBin = (body) => {
      const bin = tmp();
      writeFileSync(join(bin, 'mv'), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(join(bin, 'mv'), 0o755);
      return bin;
    };
    const failingMv = () => mvBin('case "$*" in *.yml.new-*) exit 1 ;; esac\nexec /bin/mv "$@"');
    for (const [failure, env, failMv] of [
      ['migrate', { STUB_MIGRATE_RC: '1' }],
      ['up -d', { STUB_UP_RC: '1' }],
      ['mv of the pin file', {}, true],
    ]) {
      for (const pending of [0, 1]) {
        for (const version of ['30', '49', '']) {
          for (const pins of failMv ? [true] : [true, false]) {
            test(`${failure} failing, ${pending} pending, job queue schema '${version}', ${pins ? 'pin file' : 'no pin file'}: only the block`, () => {
              const r = pinned('v2', {
                pins,
                extraBin: failMv ? failingMv() : '',
                extraEnv: {
                  ...STOPPED,
                  ...env,
                  STUB_QUEUE_AFTER: version,
                  ...(pending === 0 ? { STUB_TWO_TAGS: '1' } : {}),
                },
              });
              assert.notEqual(r.code, 0, r.err);
              assert.match(r.err, new RegExp(`pending in the target image: ${pending}\\b`));
              assertStoppedBlock(r.err, { backup: true, start: failure === 'up -d' });
              assert.equal(/restore pin file \S+ is unchanged/.test(r.err), pins, r.err);
            });
          }
        }
      }
    }
    for (const target of ['local', 'v2']) {
      for (const pins of [true, false]) {
        for (const [container, env] of [
          ['a stopped backend container', {}],
          ['no backend container', { STUB_NO_CID: 'backend' }],
        ]) {
          test(`backup failure (${target}, ${pins ? 'pin file' : 'no pin file'}, ${container}): only the block`, () => {
            const r = pinned(target, { pins, extraEnv: { ...STOPPED, ...env, STUB_DUMP_RC: '3' } });
            assert.equal(r.code, 1, r.err);
            assertStoppedBlock(r.err, { backup: false });
            assert.match(r.err, /UPGRADE STOPPED \(exit 1\)/);
          });
        }
      }
    }
    for (const pins of [true, false]) {
      test(`no backend container, failure after the backup (${pins ? 'pin file' : 'no pin file'}): the block without image rollback tags`, () => {
        const r = pinned('v2', {
          pins,
          extraEnv: { ...STOPPED, STUB_NO_CID: 'backend', STUB_MIGRATE_RC: '1' },
        });
        assert.equal(r.code, 1, r.err);
        assertStoppedBlock(r.err, { backup: true });
      });
    }
    // The new release is ready and the pin file is replaced: a signal while the result is printed changes nothing (#4731).
    for (const [state, env] of [
      ['stopped', STOPPED],
      ['running', {}],
    ]) {
      for (const pins of [true, false]) {
        test(`TERM during the last version read of a successful run (backend ${state} at the start, ${pins ? 'pin file' : 'no pin file'}): still a success`, () => {
          const bin = tmp();
          const maint = tmp();
          const sent = join(bin, 'sent');
          writeFileSync(
            join(bin, 'docker'),
            `#!/usr/bin/env bash
case "$*" in
*"run --rm --no-deps "*migrate*) : >"${bin}/migrated" ;;
*"select version from pgboss.version"*)
  [ ! -e "${bin}/migrated" ] || { kill -TERM "$(sed -n 's/^pid=//p' "${maint}/platform-api.lock/owner")" && : >"${sent}"; } ;;
esac
PATH="\${PATH#*:}" exec docker "$@"
`,
          );
          chmodSync(join(bin, 'docker'), 0o755);
          const r = pinned('v2', {
            pins,
            extraBin: bin,
            extraEnv: { ...env, STUB_QUEUE_AFTER: '49', BACKUP_MAINTENANCE_DIR: maint },
          });
          assert.ok(existsSync(sent), 'the signal was sent');
          assert.equal(r.code, 0, r.err);
          assert.match(r.err, /set version = 30'[^\n]*\n.*UPGRADE OK\. Backup taken first: /);
          assert.doesNotMatch(r.err, /was not running|Rollback: restore|UPGRADE STOPPED/);
          assert.deepEqual(readdirSync(maint), [], 'the lock is released');
        });
      }
    }
    for (const [name, pinText] of [
      ['matching', OLD_PINS],
      ['other', pinsNaming('sha256:older')],
    ]) {
      test(`a signal right after the pin swap (${name} pin file): the block, with the place of the earlier pin file`, () => {
        const r = pinned('v2', {
          pinText,
          extraEnv: STOPPED,
          extraBin: mvBin(
            '/bin/mv "$@" || exit $?\ncase "$*" in *.yml.new-*) kill -TERM "$PPID" ;; esac',
          ),
        });
        assert.equal(r.code, 143, r.err);
        assertStoppedBlock(r.err, { backup: true });
        assert.ok(
          r.err.includes(
            `${r.pinFile} already names the new images; the earlier one is kept as ${join(dirname(r.pinFile), r.pre[0])}`,
          ),
          r.err,
        );
      });
    }
    test('one installation from run to run: a failed upgrade, then reruns that are refused or fail with the backend stopped', () => {
      const dir = tmp();
      const root = tmp();
      let queue = '30'; // pgboss.version, as the run before left it
      const upgrade = (extraEnv) => {
        run('sleep', ['1']); // a backup is named by the second
        const r = pinned('v2', {
          dir,
          extraEnv: {
            ...extraEnv,
            BACKUP_ROOT: root,
            STUB_QUEUE_BEFORE: queue,
            STUB_QUEUE_AFTER: '49',
          },
        });
        if (r.calls.some((c) => MIGRATE_RUN.test(c))) queue = '49';
        return { ...r, backups: readdirSync(root).sort() };
      };
      // The first run applied the migration.
      const rerun = (extraEnv = {}) => upgrade({ ...STOPPED, STUB_TWO_TAGS: '1', ...extraEnv });
      const refusedThenPutBack = (backups) => {
        const r = rerun();
        assert.equal(r.code, 1, r.err);
        const printed = r.err.match(
          /1\. .* stop backend\n.*2\. .*set version = (\d+)'\n.*3\. .*upgrade\.sh v2 /,
        );
        assert.ok(printed, r.err);
        assert.doesNotMatch(r.log, / stop backend/);
        assert.deepEqual(r.backups, backups);
        queue = printed[1];
        assert.equal(queue, '30');
      };

      const first = upgrade({ STUB_UP_RC: '1' });
      assert.notEqual(first.code, 0, first.err);
      assert.match(first.err, /pending in the target image: 1\b/);
      assert.match(first.err, /from version 30 to 49/);
      assert.equal(first.backups.length, 1);
      refusedThenPutBack(first.backups);

      const migrate = rerun({ STUB_MIGRATE_RC: '1' });
      assert.equal(migrate.code, 1, migrate.err);
      assert.match(migrate.err, /MIGRATION FAILED/);
      assertStoppedBlock(migrate.err, { backup: true });
      assert.equal(migrate.backups.length, 2);
      assert.equal(migrate.backups[0], first.backups[0]);
      assert.ok(migrate.err.includes(`restore.sh ${join(root, migrate.backups[1])} `), migrate.err);
      refusedThenPutBack(migrate.backups);

      const backup = rerun({ STUB_DUMP_RC: '3' });
      assert.equal(backup.code, 1, backup.err);
      assertStoppedBlock(backup.err, { backup: false });
      assert.deepEqual(backup.backups, migrate.backups);
      assert.equal(backup.pins, OLD_PINS);
    });
    test('the runbook has the heading that the pointer line names', () => {
      const runbook = readFileSync(join(OPS, 'docs/release/backup-restore-upgrade.md'), 'utf8');
      assert.ok(runbook.includes(`\n### ${HEADING}\n`));
    });
    test('the check for start commands sees one whose paths are shell-escaped', () => {
      const r = pinned('v2', {
        envName: 'a;b & c',
        extraEnv: { STUB_MIGRATE_RC: '1', STUB_TWO_TAGS: '1' },
      });
      assert.equal(printedStarts(r.err).length, 1, r.err);
      assert.ok(printedStarts(r.err)[0].includes('a\\;b\\ \\&\\ c'), r.err);
    });
    test('an unreadable backend state is refused before any stop, tag or backup', () => {
      const r = pinned('v2', { extraEnv: { STUB_PS_RC: '1' } });
      assert.equal(r.code, 1, r.err);
      assert.match(r.err, /REFUSING: could not read the backend state .*nothing was stopped/);
      assert.equal(
        r.calls.findIndex((c) => / stop |^tag |pg_dump/.test(c)),
        -1,
        r.log,
      );
    });
    test('the state is read before the stop; a successful run prints what it prints for a running backend', () => {
      const r = pinned('v2', { extraEnv: { ...STOPPED, STUB_QUEUE_AFTER: '49' } });
      assert.equal(r.code, 0, r.err);
      const read = r.calls.findIndex((c) => /^ps .*service=backend /.test(c));
      const stop = r.calls.findIndex((c) => / stop backend$/.test(c));
      assert.ok(read >= 0 && read < stop, r.log);
      assert.doesNotMatch(r.err, /was not running/);
      assert.match(r.err, /to roll the pins back: mv -f/);
      assert.match(r.err, /set version = 30'/);
    });
  });
});
