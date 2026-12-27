// Focused test for the platform infrastructure identities (#1100 b): compose project/container/volume names, the
// pinned legacy data volumes, the smoke script's owned volumes, the Keycloak realm/client and the storage defaults.
// No Docker or database is reached: image-smoke.sh --print-identity exits before any compose call, and the compose
// and realm files are read as text/JSON.
// Run: node scripts/release/release-identity.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const read = (relative) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const SMOKE = fileURLToPath(new URL('image-smoke.sh', import.meta.url));
const release = read('../../docker-compose.release.yml');
const dev = read('../../docker-compose.dev.yml');

const LEGACY_RELEASE_PG = 'feedbackops-release-1060_release-postgres-data';
const LEGACY_RELEASE_MINIO = 'feedbackops-release-1060_release-minio-data';
const LEGACY_DEV_DB = 'feedbackops_feedbackops-db-data';

/** Resolve a compose `name: ${VAR:-default}` volume name the way compose does, for one environment. */
function volumeName(compose, key, env = {}) {
  const block = compose.match(
    new RegExp(`^ {2}${key}:\\n(?: {4}labels: .+\\n)? {4}name: (.+)$`, 'm'),
  );
  assert.ok(block, `volume ${key} has an explicit name`);
  const interpolated = block[1].match(/^\$\{(\w+):-([^}]+)\}$/);
  if (interpolated) return env[interpolated[1]] || interpolated[2];
  return block[1];
}

function smoke(args, env = {}) {
  const result = spawnSync('bash', [SMOKE, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
  });
  const identity = result.stderr.split('\n').find((line) => line.startsWith('{"project"'));
  return {
    code: result.status,
    verdict: JSON.parse(result.stdout.trim().split('\n').pop()),
    identity: identity ? JSON.parse(identity) : null,
  };
}

test('release compose: project and images use the platform names', () => {
  assert.match(release, /^name: platform-api$/m);
  assert.doesNotMatch(release, /feedbackops-release-1060-(backend|migrate)|platform-release-1060/);
  assert.match(release, /image: platform-release-backend:local/);
  assert.match(release, /image: platform-release-migrate:local/);
  assert.match(release, /OIDC_CLIENT_ID: platform-release-local/);
  assert.match(release, /STORAGE_S3_BUCKET: \$\{STORAGE_S3_BUCKET:-platform-attachments\}/);
  assert.doesNotMatch(release, /feedbackops-release-local|fops-attachments/);
});

test('release compose: legacy data volumes are pinned by default, each independently overridable', () => {
  assert.equal(volumeName(release, 'release-postgres-data'), LEGACY_RELEASE_PG);
  assert.equal(volumeName(release, 'release-minio-data'), LEGACY_RELEASE_MINIO);
  // An existing install under another project name selects its own volumes, one variable per volume.
  const env = {
    RELEASE_POSTGRES_VOLUME: 'old-proj_release-postgres-data',
    RELEASE_MINIO_VOLUME: 'old-proj_release-minio-data',
  };
  assert.equal(volumeName(release, 'release-postgres-data', env), env.RELEASE_POSTGRES_VOLUME);
  assert.equal(volumeName(release, 'release-minio-data', env), env.RELEASE_MINIO_VOLUME);
  assert.equal(
    volumeName(release, 'release-postgres-data', { RELEASE_MINIO_VOLUME: 'x' }),
    LEGACY_RELEASE_PG,
  );
});

test('dev compose: platform project and containers keep the existing database volume and MinIO bind', () => {
  assert.match(dev, /^name: platform-api$/m);
  for (const container of ['db', 'minio', 'keycloak', 'mailpit']) {
    assert.match(dev, new RegExp(`container_name: platform-${container}$`, 'm'));
  }
  assert.doesNotMatch(dev, /container_name: feedbackops-/);
  assert.equal(volumeName(dev, 'platform-db-data'), LEGACY_DEV_DB);
  assert.match(dev, /^ {6}- platform-db-data:\/var\/lib\/postgresql\/data$/m);
  assert.match(dev, /^ {6}- \.\/minio_data:\/data$/m);
  assert.match(dev, /MINIO_ROOT_USER: platform-minio$/m);
  assert.match(dev, /MINIO_ROOT_PASSWORD: platform-minio-secret-change-me$/m);
});

test('image smoke owns its volumes and ignores operator volume selections', () => {
  const { code, verdict, identity } = smoke(['--print-identity']);
  assert.equal(code, 0);
  assert.equal(verdict.status, 'passed');
  assert.deepEqual(identity, {
    project: 'platform-api-smoke',
    postgresVolume: 'platform-api-smoke_smoke-postgres-data',
    minioVolume: 'platform-api-smoke_smoke-minio-data',
  });
  // Operator selections of the pinned legacy volumes (caller env or any other source) never reach a smoke run.
  const hostile = smoke(['--print-identity'], {
    RELEASE_POSTGRES_VOLUME: LEGACY_RELEASE_PG,
    RELEASE_MINIO_VOLUME: LEGACY_RELEASE_MINIO,
    RELEASE_PROJECT_NAME: 'owned-check-1',
  });
  assert.deepEqual(hostile.identity, {
    project: 'owned-check-1',
    postgresVolume: 'owned-check-1_smoke-postgres-data',
    minioVolume: 'owned-check-1_smoke-minio-data',
  });
  for (const volume of [
    identity.postgresVolume,
    identity.minioVolume,
    hostile.identity.postgresVolume,
  ]) {
    assert.ok(![LEGACY_RELEASE_PG, LEGACY_RELEASE_MINIO, LEGACY_DEV_DB].includes(volume));
  }
});

test('image smoke refuses the legacy operator project and unknown arguments', () => {
  const legacy = smoke(['--print-identity'], { RELEASE_PROJECT_NAME: 'feedbackops-release-1060' });
  assert.equal(legacy.code, 1);
  assert.equal(legacy.verdict.status, 'failed');
  assert.match(legacy.verdict.reason, /operator-project/);
  // The operator default project (ADR-0097) is never the smoke's, even when named explicitly.
  const operatorDefault = smoke(['--print-identity'], { RELEASE_PROJECT_NAME: 'platform-api' });
  assert.equal(operatorDefault.code, 1);
  assert.match(operatorDefault.verdict.reason, /operator-project/);
  assert.equal(smoke(['--print-identity', 'extra']).code, 1);
});

test('Keycloak realm file: platform realm/client with the unchanged security controls', () => {
  const realm = JSON.parse(read('../../deploy/keycloak/platform-realm.json'));
  assert.equal(realm.realm, 'platform');
  const [client, ...others] = realm.clients;
  assert.equal(others.length, 0);
  assert.equal(client.clientId, 'platform');
  assert.equal(client.attributes['pkce.code.challenge.method'], 'S256');
  assert.equal(client.publicClient, false);
  assert.equal(client.standardFlowEnabled, true);
  assert.equal(client.implicitFlowEnabled, false);
  assert.equal(client.directAccessGrantsEnabled, false);
  assert.equal(client.secret, '${PLATFORM_API_CLIENT_SECRET}');
  assert.deepEqual(client.redirectUris, ['${PLATFORM_API_REDIRECT_URI}']);
  assert.deepEqual(client.webOrigins, ['${PLATFORM_API_WEB_ORIGIN}']);
  assert.equal(realm.verifyEmail, true);
  assert.equal(realm.registrationAllowed, true);
  assert.equal(realm.sslRequired, 'external');
  assert.match(JSON.stringify(realm), /\$\{KC_ALLOWED_EMAIL_PATTERN\}/);
  assert.doesNotMatch(JSON.stringify(realm), /FEEDBACKOPS_/);
});

test('dev compose mounts the renamed realm file and passes the renamed placeholders', () => {
  assert.match(
    dev,
    /\.\/deploy\/keycloak\/platform-realm\.json:\/opt\/keycloak\/data\/import\/platform-realm\.json:ro/,
  );
  for (const key of ['CLIENT_SECRET', 'REDIRECT_URI', 'WEB_ORIGIN']) {
    assert.match(dev, new RegExp(`PLATFORM_API_${key}: `));
    assert.doesNotMatch(dev, new RegExp(`FEEDBACKOPS_${key}`));
  }
});

test('env templates use the platform issuer, client and storage defaults', () => {
  const example = read('../../.env.example');
  assert.match(example, /^# OIDC_ISSUER_URL=http:\/\/localhost:8085\/realms\/platform$/m);
  assert.match(example, /^# OIDC_CLIENT_ID=platform$/m);
  assert.match(example, /^STORAGE_S3_BUCKET=platform-attachments$/m);
  assert.match(example, /^STORAGE_S3_ACCESS_KEY_ID=platform-minio$/m);
  assert.match(read('../../.env.release.example'), /^STORAGE_S3_BUCKET=platform-attachments$/m);
});

// --- smoke ownership (fake docker seam; no real Docker) ----------------------------------------------------------

const fakeDir = mkdtempSync(join(tmpdir(), 'image-smoke-fake-'));
after(() => rmSync(fakeDir, { recursive: true, force: true }));
const FAKE_ENV_FILE = join(fakeDir, 'env.release');
const FAKE_LOG = join(fakeDir, 'docker.log');
writeFileSync(FAKE_ENV_FILE, 'POSTGRES_PASSWORD=x\n');
writeFileSync(
  join(fakeDir, 'docker'),
  `#!/usr/bin/env bash
printf '%s|PG=%s|MINIO=%s|OWNER=%s\\n' "$*" "$RELEASE_POSTGRES_VOLUME" "$RELEASE_MINIO_VOLUME" "$RELEASE_OWNER" >> "$FAKE_DOCKER_LOG"
case "$1" in
  ps) [[ -z "$FAKE_DOCKER_FAIL_LIST" ]] || exit 1; printf '%s' "$FAKE_DOCKER_CONTAINERS" ;;
  volume)
    if [[ "$*" == *label=com.docker.compose.project* ]]; then printf '%s' "$FAKE_DOCKER_PROJECT_VOLUMES"; else printf '%s' "$FAKE_DOCKER_ALL_VOLUMES"; fi ;;
  compose) [[ " $* " != *" build "* ]] || exit 1 ;; # the first mutation ends the run: nothing after it is under test
esac
`,
);
chmodSync(join(fakeDir, 'docker'), 0o755);

function smokeWithFakeDocker(args, fake = {}, env = {}) {
  writeFileSync(FAKE_LOG, '');
  const result = spawnSync('bash', [SMOKE, ...args], {
    encoding: 'utf8',
    env: {
      PATH: `${fakeDir}:${process.env.PATH}`,
      RELEASE_ENV_FILE: FAKE_ENV_FILE,
      FAKE_DOCKER_LOG: FAKE_LOG,
      FAKE_DOCKER_CONTAINERS: fake.containers ?? '',
      FAKE_DOCKER_PROJECT_VOLUMES: fake.projectVolumes ?? '',
      FAKE_DOCKER_ALL_VOLUMES: fake.allVolumes ?? '',
      ...env,
    },
  });
  const calls = readFileSync(FAKE_LOG, 'utf8').split('\n').filter(Boolean);
  return {
    code: result.status,
    verdict: JSON.parse(result.stdout.trim().split('\n').pop()),
    calls,
    compose: calls.filter((call) => call.startsWith('compose ')),
    mutating: calls.filter((call) => /^(compose|rm|volume rm|stop|kill|network rm)/.test(call)),
  };
}

const OWNED = {
  postgres: 'owned-1_smoke-postgres-data',
  minio: 'owned-1_smoke-minio-data',
};
const ENV = { RELEASE_PROJECT_NAME: 'owned-1' };

test('image smoke refuses a project with a foreign container before any compose call', () => {
  for (const args of [[], ['--down']]) {
    const run = smokeWithFakeDocker(
      args,
      { containers: 'operator-db-1|\noperator-minio-1|operator\n' },
      ENV,
    );
    assert.equal(run.code, 1, args.join(' '));
    assert.match(run.verdict.reason, /not-owned-by-the-smoke/);
    assert.deepEqual(run.mutating, [], `${args.join(' ') || 'start'} must not mutate`);
  }
});

test('image smoke refuses a project with a foreign volume, labelled or only named like an owned one', () => {
  const labelled = smokeWithFakeDocker(
    [],
    { projectVolumes: 'owned-1_release-postgres-data|\n' },
    ENV,
  );
  assert.equal(labelled.code, 1);
  assert.deepEqual(labelled.mutating, []);
  // An existing volume with the smoke's name but without its marker (e.g. created by hand) is an operator's.
  for (const args of [[], ['--down']]) {
    const named = smokeWithFakeDocker(args, { allVolumes: `${OWNED.postgres}|\n` }, ENV);
    assert.equal(named.code, 1, args.join(' '));
    assert.match(named.verdict.reason, /not-owned-by-the-smoke/);
    assert.deepEqual(named.mutating, []);
  }
  // A failing listing is not "no resources".
  const broken = smokeWithFakeDocker([], {}, { ...ENV, FAKE_DOCKER_FAIL_LIST: '1' });
  assert.equal(broken.code, 1);
  assert.equal(broken.verdict.reason, 'ownership-check-failed');
  assert.deepEqual(broken.mutating, []);
});

test('image smoke on a clean project, or its own previous stack, mounts only its own volumes', () => {
  const own = {
    containers: 'owned-1-postgres-1|smoke\n',
    projectVolumes: `${OWNED.postgres}|smoke\n${OWNED.minio}|smoke\n`,
    allVolumes: `${OWNED.postgres}|smoke\n${OWNED.minio}|smoke\n`,
  };
  for (const fake of [{}, own]) {
    const run = smokeWithFakeDocker([], fake, ENV);
    assert.equal(run.verdict.reason, 'unexpected-command-failure'); // the fake's build failure
    assert.equal(run.compose.length, 1);
    assert.match(run.compose[0], /^compose --project-name owned-1 .* build backend migrate\|/);
    // The ownership queries come first; every compose call carries only the smoke's volumes and marker.
    assert.ok(
      run.calls.findIndex((c) => c.startsWith('ps ')) <
        run.calls.findIndex((c) => c.startsWith('compose ')),
    );
    assert.ok(
      run.compose.every((c) =>
        c.endsWith(`|PG=${OWNED.postgres}|MINIO=${OWNED.minio}|OWNER=smoke`),
      ),
    );
  }
});

test('image smoke --down removes only the smoke-owned project and never touches foreign data', () => {
  const own = {
    containers: 'owned-1-postgres-1|smoke\n',
    projectVolumes: `${OWNED.postgres}|smoke\n`,
    allVolumes: `${OWNED.postgres}|smoke\n`,
  };
  const run = smokeWithFakeDocker(['--down'], own, {
    ...ENV,
    RELEASE_POSTGRES_VOLUME: LEGACY_RELEASE_PG,
    RELEASE_MINIO_VOLUME: LEGACY_RELEASE_MINIO,
  });
  assert.equal(run.code, 0);
  assert.equal(run.compose.length, 1);
  assert.match(
    run.compose[0],
    /down -v\|PG=owned-1_smoke-postgres-data\|MINIO=owned-1_smoke-minio-data\|OWNER=smoke$/,
  );
  assert.deepEqual(run.mutating, run.compose);
  // A foreign operator volume in the same project stops --down before `down -v` can reach it.
  const foreign = smokeWithFakeDocker(
    ['--down'],
    { ...own, projectVolumes: `${LEGACY_RELEASE_PG}|\n` },
    ENV,
  );
  assert.equal(foreign.code, 1);
  assert.deepEqual(foreign.mutating, []);
});

test('release compose marks every service and volume with the ownership label', () => {
  assert.match(
    release,
    /^x-ownership: &ownership\n {2}platform\.release\.owner: \$\{RELEASE_OWNER:-operator\}$/m,
  );
  const labelled = release.match(/^ {4}labels: \*ownership$/gm) ?? [];
  const services = release.match(/^ {2}[a-z-]+:\n(?= {4}(labels|profiles|image))/gm) ?? [];
  assert.equal(labelled.length, 7 + 2); // 7 services (incl. job-only cutover) + 2 volumes
  assert.ok(services.length >= 7);
});

test('the repo pins no MinIO image for deployed stacks and runs it in the form the site image needs (#1617)', () => {
  const production = read('../../docker-compose.production.yml');
  for (const [name, text] of [
    ['release', release],
    ['production', production],
  ]) {
    const block = text.slice(text.indexOf('\n  minio:\n'));
    const service = block.slice(0, block.indexOf('\n\n'));
    assert.match(
      service,
      new RegExp(`image: \\$\\{MINIO_IMAGE:\\?set MINIO_IMAGE in \\.env\\.${name}\\}\\n`),
      name,
    );
    assert.doesNotMatch(service, /minio\/minio:/, `${name} pins no image`);
    assert.doesNotMatch(service, /\n {4}pull_policy:/, `${name} leaves the pull policy to compose`);
    assert.match(service, /\n {4}entrypoint: \["minio"\]\n/, `${name} entrypoint`);
    assert.match(service, /\n {4}user: "0:0"\n/, `${name} user`);
  }
});

function stackStatusImageLines(envBody, { imagePresent }) {
  const dir = mkdtempSync(join(tmpdir(), 'stack-status-'));
  const env = join(dir, 'env');
  writeFileSync(env, envBody);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'docker'),
    `#!/usr/bin/env bash\ncase "$*" in "image inspect"*site/minio*) ${imagePresent ? 'exit 0' : 'exit 1'} ;; "image inspect"*) exit 1 ;; esac\nexit 0\n`,
    { mode: 0o755 },
  );
  const r = spawnSync('bash', [fileURLToPath(new URL('./stack-status.sh', import.meta.url)), env], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  return r.stdout;
}

test('stack-status reads MINIO_IMAGE from the env file: unset, missing image, present (#1617)', () => {
  for (const body of ['POSTGRES_PASSWORD=x\n', 'MINIO_IMAGE=CHANGE_ME\n']) {
    assert.match(
      stackStatusImageLines(body, { imagePresent: false }),
      /\[todo\] MINIO_IMAGE is not set in .*\n\s+-> set MINIO_IMAGE in /,
    );
  }
  const missing = stackStatusImageLines('MINIO_IMAGE=site/minio:1\n', { imagePresent: false });
  assert.match(
    missing,
    /\[todo\] image site\/minio:1 is missing .*\n\s+-> docker pull site\/minio:1 /,
  );
  assert.match(
    stackStatusImageLines('MINIO_IMAGE="site/minio:1"\n', { imagePresent: true }),
    /\[ok\] {3}image site\/minio:1 exists/,
  );
});

/** stack-status.sh in a copy of its folders (it looks for the pin file next to its own compose file) with a stub docker. */
function stackStatusSandbox() {
  const root = mkdtempSync(join(tmpdir(), 'stack-status-pins-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts/release', 'bin']) mkdirSync(join(root, dir), { recursive: true });
  for (const file of ['stack-status.sh', 'production-preflight.sh'])
    copyFileSync(
      fileURLToPath(new URL(file, import.meta.url)),
      join(root, 'scripts/release', file),
    );
  const log = join(root, 'docker.log');
  const argLog = join(root, 'docker-args.log');
  writeFileSync(
    join(root, 'bin/docker'),
    `#!/usr/bin/env bash
echo "$*" >>"$DOCKER_LOG"
printf '%s\\t' "$@" >>"$DOCKER_ARG_LOG"; echo >>"$DOCKER_ARG_LOG"
case "$*" in
  "image inspect "*:local) [ -z "$STUB_NO_LOCAL" ] || exit 1 ;;
  *" ps -a -q backend") [ -z "$STUB_BACKEND" ] || echo cid-backend ;;
  *" ps -a --format "*) printf '%s' "$STUB_SERVICES" ;;
  "inspect --format {{.Image}} cid-backend") echo "$STUB_BACKEND" ;;
  *"from core.workspaces"*) echo "$STUB_WORKSPACE" ;;
  *"external_id = 'system'"*) echo 0 ;;
  *"role_level = 'admin'"*) echo 0 ;;
  *"actor_type <> 'system'"*) echo "$STUB_PEOPLE" ;;
esac
exit 0
`,
    { mode: 0o755 },
  );
  writeFileSync(join(root, '.env.production'), 'POSTGRES_PASSWORD=x\n');
  return {
    root,
    status(
      project,
      { args = [], services = '', backend = '', workspace = '', people = '2', noLocal = '' } = {},
    ) {
      writeFileSync(log, '');
      writeFileSync(argLog, '');
      const r = spawnSync('bash', [join(root, 'scripts/release/stack-status.sh'), ...args], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${join(root, 'bin')}:${process.env.PATH}`,
          PROJECT: project,
          DOCKER_LOG: log,
          DOCKER_ARG_LOG: argLog,
          STUB_SERVICES: services,
          STUB_BACKEND: backend,
          STUB_WORKSPACE: workspace,
          STUB_PEOPLE: people,
          STUB_NO_LOCAL: noLocal,
        },
      });
      return {
        out: r.stdout,
        err: r.stderr,
        calls: readFileSync(log, 'utf8').split('\n'),
        argv: readFileSync(argLog, 'utf8')
          .split('\n')
          .map((line) => line.split('\t').slice(0, -1)),
      };
    },
    /** The arguments docker gets when an operator pastes these lines into Bash. */
    paste(lines) {
      writeFileSync(argLog, '');
      const r = spawnSync('bash', ['-c', lines], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${join(root, 'bin')}:${process.env.PATH}`,
          DOCKER_LOG: log,
          DOCKER_ARG_LOG: argLog,
        },
      });
      assert.equal(r.status, 0, r.stderr);
      return readFileSync(argLog, 'utf8').trimEnd().split('\t');
    },
  };
}

test('stack-status uses and prints the pin file of a restored installation, and only that project has one', () => {
  const { root, status } = stackStatusSandbox();
  writeFileSync(join(root, 'docker-compose.restore-restored.yml'), 'services: {}\n');
  for (const [project, pins] of [
    ['restored', ' -f docker-compose.restore-restored.yml'],
    ['platform-api', ''],
  ]) {
    const { out, err, calls } = status(project);
    const command = `docker compose -p ${project} --env-file .env.production -f docker-compose.production.yml${pins}`;
    assert.equal(out.split('\n')[0], `P="${command}"`, err);
    assert.ok(
      calls.some((c) => c.startsWith(`${command.slice('docker '.length)} ps -a `)),
      calls.join('\n'),
    );
  }
});

const RUNNING = {
  postgres: 'running|healthy|0',
  minio: 'running|healthy|0',
  'minio-bootstrap': 'exited||0',
  migrate: 'exited||0',
  backend: 'running|healthy|0',
  edge: 'running||0',
};
const servicesWithout = (stopped) =>
  Object.entries(RUNNING)
    .map(([name, state]) => `${name}|${name === stopped ? 'exited||1' : state}\n`)
    .join('');
const PINNED_BACKEND = 'sha256:aaaa';
const FIRST_INSTALL = '$P run --rm set-role-passwords && $P run --rm cutover && $P up -d';
const SECTION = 'backup-restore-upgrade.md «Starting a restored installation»';
/** What the script tells for each service that is not running, without a pin file. */
const STOPPED_HINTS = {
  postgres: FIRST_INSTALL,
  minio: '$P up -d',
  'minio-bootstrap': '$P up -d   # then: $P logs minio-bootstrap',
  migrate: '$P up -d   # then: $P logs migrate',
  backend: '$P up -d   # then: $P logs backend',
  edge: 'bash scripts/release/build-web-image.sh && $P up -d',
};
const hints = (out) => [...out.matchAll(/^ {9}-> (.+)$/gm)].map((m) => m[1]);
const PIN_LINE = /^\[(todo|note)\] .*(docker-compose\.restore-|restored)/m;

function restoredSandbox(pins) {
  const sandbox = stackStatusSandbox();
  writeFileSync(
    join(sandbox.root, '.env.production'),
    'WORKSPACE_ID=00000000-0000-4000-8000-000000000001\n',
  );
  writeFileSync(join(sandbox.root, 'docker-compose.restore-restored.yml'), pins);
  return sandbox;
}
const PINS = `services:\n  backend:\n    image: ${PINNED_BACKEND}\n    pull_policy: never\n`;
/** Anything that starts, creates or runs a container, also when a sentence only names the job. */
const START =
  /\bup -d\b|\brun (--rm|set-)|--profile|\b(re)?start (backend|edge|postgres)\b|\bcutover first\b|\$P (?!ps\b|logs\b)/;

test('stack-status without a pin file prints the first-install and start commands and says nothing about pins', () => {
  const { status } = restoredSandbox(PINS);
  for (const [stopped, hint] of Object.entries(STOPPED_HINTS)) {
    const { out, calls } = status('platform-api', {
      services: servicesWithout(stopped),
      backend: 'sha256:bbbb',
    });
    assert.ok(hints(out).includes(hint), `${stopped}\n${out}`);
    assert.doesNotMatch(out, PIN_LINE);
    assert.doesNotMatch(out, /«Starting a restored/);
    assert.ok(!calls.some((c) => c.endsWith('ps -a -q backend')), 'no image is compared');
  }
  const { out } = status('platform-api', { services: servicesWithout('postgres') });
  assert.match(
    out,
    /postgres is not running \(new volume: run set-role-passwords and cutover first\)/,
  );
});

test('stack-status with a pin file prints states and no start command, whatever the images and the database say', () => {
  const { status } = restoredSandbox(PINS);
  // The pin equal to the installed image is no proof either: a failed upgrade can have migrated the database already.
  for (const backend of [PINNED_BACKEND, 'sha256:bbbb', '']) {
    for (const stopped of [...Object.keys(STOPPED_HINTS), 'none']) {
      // Workspace present: the system actor and the first admin are missing (someone or nobody has logged in once);
      // absent: bootstrap was not run.
      for (const [workspace, people] of [
        ['1', '2'],
        ['1', '0'],
        ['0', '0'],
      ]) {
        const { out, calls } = status('restored', {
          services: servicesWithout(stopped),
          workspace,
          people,
          backend,
          noLocal: '1',
        });
        const label = `${backend} ${stopped} ${workspace} ${people}\n${out}`;
        const lines = out.split('\n');
        assert.match(lines[0], /^P=".* -f docker-compose\.restore-restored\.yml"$/);
        assert.match(
          lines[2],
          /^\[note\] restored was restored .*docker-compose\.restore-restored\.yml/,
        );
        assert.ok(lines[2].includes(SECTION), label);
        assert.doesNotMatch(lines.slice(1).join('\n'), START, label);
        // Pinned images are named by id: a missing :local tag is no missing step.
        assert.doesNotMatch(out, /build-web-image|:local is missing/, label);
        if (stopped !== 'none')
          assert.match(out, new RegExp(`^\\[todo\\] .*(${stopped}|bucket)`, 'm'));
        const database = stopped === 'postgres' ? 0 : workspace === '1' ? 2 : 1;
        const pointers = hints(out).filter((h) => h.includes(SECTION));
        assert.equal(pointers.length, (stopped === 'none' ? 0 : 1) + database, label);
        assert.ok(!calls.some((c) => c.endsWith('ps -a -q backend')), 'no image is compared');
        for (const c of calls.filter((c) => c.startsWith('compose ')))
          assert.match(c, / -f docker-compose\.restore-restored\.yml /);
      }
    }
  }
});

test('stack-status hands an env file name with a quote to docker unchanged, and so does the P it prints', () => {
  const { root, status, paste } = restoredSandbox(PINS);
  const name = "sample's.env";
  copyFileSync(join(root, '.env.production'), join(root, name));
  for (const project of ['restored', 'platform-api']) {
    const { out, argv } = status(project, {
      args: [name],
      services: servicesWithout('none'),
      workspace: '1',
    });
    const compose = argv.filter((a) => a[0] === 'compose');
    for (const call of ['ps', 'exec'])
      assert.ok(
        compose.some((a) => a.includes(call)),
        call,
      );
    for (const a of compose) assert.equal(a[a.indexOf('--env-file') + 1], name, a.join(' '));
    assert.deepEqual(paste(`${out.split('\n')[0]}\n$P ps`), [
      ...['compose', '-p', project, '--env-file', name, '-f', 'docker-compose.production.yml'],
      ...(project === 'restored' ? ['-f', 'docker-compose.restore-restored.yml'] : []),
      'ps',
    ]);
  }
});
