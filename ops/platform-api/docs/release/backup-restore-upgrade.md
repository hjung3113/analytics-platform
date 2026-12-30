# Backup, isolated restore and upgrade (production stack)

Single owner of the backup, restore and upgrade procedure of `ops/platform-api/docker-compose.production.yml` (project
`platform-api`). Scripts live in `ops/platform-api/scripts/backup/` (`backup.sh`, `restore.sh`, `verify-backup.sh`,
`lib.sh`) and `ops/platform-api/scripts/release/upgrade.sh`; all run from `ops/platform-api` on the docker host, with
the same `.env.production` as the stack. DB tools run inside the `postgres` container, so the host needs no `psql`.

## Targets

- **RPO 24 hours:** one backup per day. Data created after the last backup is lost on a restore.
- **RTO 4 hours:** from the decision to restore until the restored stack answers `/health/ready` (for the ~100-user data
  size). The restore is a copy, not a rebuild: verified restore time is the number below.
- The 4-hour RTO has not been measured on production-size data. Rehearse on a copy of the real installation before
  relying on it. Small-data timings and failure-path observations are kept in the
  [backup/restore rehearsal record](../../../../docs/research/2026-11-03-backup-restore-rehearsal.md).
- Not covered: point-in-time recovery, online backup, HA, and shipping backups off the host (the operator's job).

## Supported installs

Backup, restore and `upgrade.sh` support installs on the **platform identity**: database `platform`, roles `platform_*`
(v0.24.0 and later). `backup.sh` records the identity in the manifest and refuses `feedbackops`/`fops_*` or mixed states.
A pre-0076 install finishes the identity cutover first (`scripts/db/cutover-0076-platform-identity.sh`, resumable;
procedure in [04-database-and-migrations.md](../../../../apps/platform-api/docs/04-database-and-migrations.md) and [oidc-and-images.md](oidc-and-images.md)),
which has its own backup and resume steps.

## Backup

    export BACKUP_ROOT=/srv/platform-backups        # absolute, operator-owned, not world-writable; created 0700
    bash scripts/backup/backup.sh                   # prints the new directory on stdout

One run writes `<BACKUP_ROOT>/<UTC timestamp>/` (directory 0700, files 0600):

| File | Content |
| --- | --- |
| `platform.dump` | `pg_dump -Fc` of database `platform`: all schemas including `pgboss` and `drizzle`. Rows of `core.sessions` are excluded (the table definition stays). |
| `globals.sql` | `pg_dumpall --globals-only --no-role-passwords`: roles, attributes, memberships. No password. |
| `objects/`, `objects.sha256` | Mirror of the attachment bucket (`STORAGE_S3_BUCKET`, default `platform-attachments`) and its sha256 inventory. |
| `manifest.json` | Timestamp, identity, project, backend downtime, image ids (`images.backend`, `images.migrate`, `images.web`, `images.verified`), journal (count, last hash, digest), row counts of a fixed table list, object count and bytes, sha256 of `platform.dump`, `globals.sql` and `objects.sha256`. The manifest does not checksum itself. |

**Image pairing.** The ids come from the installed containers, never from the mutable `:local` tags or from a one-off `run`
container: the image of `backend`, of `edge`, and of `migrate` when that container exited with 0. When there is no such `migrate`
container (none, several, not readable, or another exit), `platform-release-migrate:local` (or `BACKUP_MIGRATE_IMAGE`)
is recorded only if its migrations are exactly the applied ones, else `images.migrate` is empty. When the backend image cannot be
identified (no container, several of which at most one runs, or an image that is not readable), or the image of an `edge` that is there, the backup still runs, says why,
leaves that id empty and sets `images.verified` to `false`; restore treats that as an image mismatch. Two running `backend` containers, or
a docker that cannot answer which one runs, are refused before anything is stopped. `unknown` is never written as an id. Preloading the next release as `:local` does not change
the deployed image ids recorded by a daily backup.

**One maintenance lock.** `backup.sh` and `upgrade.sh` share `ops/platform-api/.maintenance/<compose project>.lock`
(a directory with an owner file; git-ignored; independent of `BACKUP_ROOT`). It is taken before the backend state is read
and held until the final restart or the failure exit. `upgrade.sh` holds it for the whole run and its nested
`backup.sh --keep-stopped` continues under it: the owner passes a token to that one child only (never exported), and the
child accepts it only if the owner file names an `upgrade` whose pid is the child's ancestor, so a copied token admits no
other run. `restore.sh` takes the lock of its target project before it writes any file (the pin file is shared with `upgrade.sh`) and holds it to the end; with `--replace-live` this is also before the live stack is stopped. A second backup or upgrade exits **3** at once, without stopping or starting
anything, and prints the holder (operation, since, pid and whether that pid is running). A stale lock (holder pid not running,
for example after a host crash) is never removed automatically: after checking that no backup or upgrade is running, remove
the directory the message names. On INT/TERM/HUP `upgrade.sh` stops or waits for its active child (nested backup, migrate
container) before it releases; if it cannot confirm the child stopped, it keeps the lock and prints how to check
(`ps`, `docker ps` on the migrate service) and how to clear it. `backup.sh` handles the same signals after the running
docker call and then restarts the backend and releases. SIGKILL leaves the lock: use the stale-lock procedure. Because the refusal is a non-zero exit, the cron line below mails it.

Under the lock, before it stops anything, it starts `postgres` and `minio` when they are down. A container that exists is started as it
is: a changed image or setting takes effect with the next `up -d` or `upgrade.sh`, not with a backup. Compose creates only a missing one.

How it stays consistent: the script stops `backend` (the HTTP writers and the pg-boss jobs are one process), dumps the
database, mirrors the bucket, then starts that container again (`docker start <project>-backend-1`, no one-shot job runs); downtime is printed and recorded as `backendDowntimeSeconds`.
`edge` and the data services stay up and the edge answers 502 meanwhile. The bucket mirror uses
the image `MINIO_IMAGE` names in the stack env now, which can differ from the image of the running server (run with entrypoint `mc`, never pulled: `backup.sh` and `restore.sh` refuse before stopping anything when it is unset or not on the host, see run-guide «MinIO 이미지»; `BACKUP_MC_IMAGE` overrides it); the MinIO key reaches `mc` as an exported
`MC_HOST_bk` variable, never as an argument. After the capture the script verifies the new directory
(`verify-backup.sh`: checksums, inventory, counts; no database) and removes everything but the newest `BACKUP_KEEP`
(default 7) timestamp directories; it never deletes the directory it just wrote or anything outside `BACKUP_ROOT`.

No credential is in a backup file, the manifest, a log or a process argument. The backup does hold business data
(attachments, audit log, VOCs): protect `BACKUP_ROOT` like the live database and encrypt any off-host copy.

Schedule (host crontab, quiet hour; the log takes all output; the `||` echo is the only output cron mails, so a failed run mails the owner):

    15 3 * * * cd /opt/platform/ops/platform-api && BACKUP_ROOT=/srv/platform-backups bash scripts/backup/backup.sh >>/var/log/platform-backup.log 2>&1 || echo "platform backup FAILED, see /var/log/platform-backup.log"

Copying `BACKUP_ROOT` off the host after each run is the operator's responsibility; without it a host loss loses the backups.
Check a copy with `bash scripts/backup/verify-backup.sh <dir>` (works anywhere with bash; no Docker, no database).

## Restore into an isolated project

<a id="fixed-place"></a>**Not supported: a volume with a fixed place.** This is a `release-postgres-data` or `release-minio-data` whose place a compose file fixes with `device` in `driver_opts` (a folder, a share, a disk) or with the options of a volume plugin. The shipped compose file has none; look in your own file, in every file it includes and in an override.
`restore.sh` does not support such a volume and does not stop you: a new volume name gives no new place, so the restore can write over the data that is already there, also the data of the running installation.
Do not run `restore.sh` with such a compose file, with or without `--replace-live`, and do not run a restore command that `upgrade.sh` prints for it. Move the data to ordinary volumes before you upgrade, as the separate step at [Move data to another volume](#move-data).

    BACKUP_ROOT=/srv/platform-backups bash scripts/backup/restore.sh /srv/platform-backups/<timestamp> --project platform-restore

To restore the oldest backup the retention keeps (`BACKUP_KEEP`), first copy it outside `BACKUP_ROOT` or raise `BACKUP_KEEP`:
the restore holds the target project's lock, the daily `backup.sh` holds the production project's lock, so a retention prune
during the restore may delete the source directory (the restore then fails).

The target gets fresh volumes `platform-restore_postgres` and `platform-restore_minio`. A different compose project name
alone does not isolate data (the compose file pins volume names through `RELEASE_POSTGRES_VOLUME` / `RELEASE_MINIO_VOLUME`),
so the script sets both for every target call and refuses before any start or write if either name equals a source or
live volume or already exists. The live volumes are never touched, unless the compose file you restore with gives a data volume [a fixed place](#fixed-place), which is not supported.

**Images.** Before anything starts, the ids of `platform-release-backend:local`, `platform-release-migrate:local` and
`platform-release-web:local` (or `BACKUP_BACKEND_IMAGE` / `BACKUP_MIGRATE_IMAGE` / `BACKUP_WEB_IMAGE`) must equal
`images.backend` / `images.migrate` / `images.web` of the manifest; otherwise (also when `images.verified` is `false`, or an
old backup holds no or `unknown` ids) the restore is refused. Load or retag the matching set first (the `:pre-<timestamp>`
tags of an upgrade). `RESTORE_IMAGE_MISMATCH_OK=1` accepts different images. In every case, matching or not, the restore
compares the restored migration ledger with the migrate image (read-only, as `upgrade.sh` does) **before any backend
starts** and refuses on a pending or divergent migration: an id match is not a compatibility proof by itself. An old backup
without `images.web` restores with the local web image. A missing backend, migrate or **web** image is always a refusal, even
with `RESTORE_IMAGE_MISMATCH_OK=1`: the edge is pinned too, and an unpinned edge would start whatever `:local` holds later.

The checked image ids are pinned in `docker-compose.restore-<project>.yml`, written next to the compose file
(`backend`, `minio-bootstrap`, `migrate`, `cutover`, `set-role-passwords`, `bootstrap`, `set-actor-role`, `edge`; `pull_policy: never`).
Every target call uses it, so the image that starts is the one that was checked. **Keep the file**: it is part of the restored
installation. Until the restore is verified the ids are in a temporary `<pin file>.new-<UTC timestamp>`, which a failed restore tries to delete; if it cannot, it warns with the path of the file.

What it does, in order: verify the backup files; start an empty Postgres (no `init.sql`; docker compose 2.24.4+ for the
override); apply `globals.sql` and stop on the first error (only the `postgres` role lines are skipped); create database
`platform` owned by `platform_migrate`; create extension `vector`; `pg_restore --exit-on-error` with owners and ACLs;
re-grant `CONNECT`; run `set-role-passwords` (passwords from `.env.production`); delete all rows of `core.sessions`
(everyone logs in again). Then it checks, before any mutable service starts: row counts equal the manifest, sessions empty,
login roles and attributes, no `fops_*` role, owner roles `NOLOGIN` with the seven memberships, database owner, extension,
no table in any non-system schema owned by the superuser (all schemas except `pg_catalog`, `information_schema`, `public` and names starting with `pg_`), runtime grants of `platform_app`, journal digest equals the manifest. Then it
creates the bucket, mirrors the objects back and compares object count, bytes and the sha256 inventory (through a second
export), starts `backend` alone under `platform_app` on a free port and waits for `/health/ready` 200. That verification start uses
`JOBS_DISABLED=true`, `NOTIFICATION_EMAIL_CHANNEL=mock` and blank `SMTP_*` (including `SMTP_USERNAME`; a temporary override file that is deleted, not the
kept pin file). With `JOBS_DISABLED` the backend still starts pg-boss (readiness needs it, enqueueing works) but without the
supervisor and cron scheduler and with no job worker registered, so the copied pending jobs are neither run nor stamped
(`email_sent_at` stays as copied) and nothing is sent outward; they run after the switch-over. `JOBS_DISABLED` is operator
maintenance only: never set it on a serving stack. The **switch-over start
uses the operator's real settings** from `.env.production`. The verification start never runs
`migrate` or `bootstrap`; the switch-over `up -d` runs the migrate job, which finds nothing to apply. On success the restored stack is left stopped with its data.

The script prints the manifest's backup time (`createdAt`) and the count of active API tokens (unrevoked, with no expiry or an expiry still in the future), followed by a warning to reconcile access before switching traffic. Restore never revokes tokens automatically.

**Reconcile access before traffic.** Re-revoke API tokens and re-apply every capability grant/deny and role change made after the printed backup time, before traffic goes to the restored stack. Revocations after the backup and their audit rows are not in the dump; tokens without `expires_at` never expire. Use the original stack's records or operator records to identify those changes; the restored audit trail cannot supply them. Start only the restored database for this operator work, before starting the serving backend/edge, with both compose files and the three target values in front of the command (the bucket is the one in `manifest.json`):
`RELEASE_POSTGRES_VOLUME=platform-restore_postgres RELEASE_MINIO_VOLUME=platform-restore_minio STORAGE_S3_BUCKET=platform-attachments docker compose --env-file .env.production -f docker-compose.production.yml -f docker-compose.restore-platform-restore.yml -p platform-restore up -d --force-recreate --no-deps --wait postgres </dev/null`.

**Switch traffic.** Put the three printed values `RELEASE_POSTGRES_VOLUME=…`, `RELEASE_MINIO_VOLUME=…` and `STORAGE_S3_BUCKET=…`, each on its own line, into
`.env.production`, and change or unset the same variables where the shell exports them: an exported value wins over the file.
From then on the commands of the old project read these values too: before you start the old project again, put its old values back.
With a declaration bundle, also select the snapshot and bundle of the restored backend image ([Upgrade](#upgrade), «Declaration-backed release inputs»).
Stop the old stack's `edge` (and `backend`), then start the restored stack on the published port:
`RELEASE_POSTGRES_VOLUME=platform-restore_postgres RELEASE_MINIO_VOLUME=platform-restore_minio STORAGE_S3_BUCKET=platform-attachments docker compose --env-file .env.production -f docker-compose.production.yml -f docker-compose.restore-platform-restore.yml -p platform-restore up -d --force-recreate </dev/null`
(the script prints the exact command). It names both volumes and the bucket and recreates the containers, so it also works again after a way back, but only with the pin file that is in place before the way back (this restore wrote it, a later upgrade may have replaced it), because the way back overwrites or moves it away: copy it to the backup directory before the way back, and before you switch again put it back in place, keeping the earlier pin file for the next way back. Before you switch again, check that no unsettled upgrade is left on the restored volumes ([Starting a restored installation](#starting-a-restored-installation)). **Later-start rule: if `docker-compose.restore-<project>.yml` exists, every compose command for that project uses both `-f` files; `upgrade.sh` keeps the pin file current.** Before a later start, read that section too. The pin file is installation state: git-ignored, and backed up together with `.env.production`. To keep the
project name `platform-api` instead, run the restore with `--project platform-api --replace-live` and
`RESTORE_CONFIRM=platform-api`: the live containers are stopped first, the live volumes stay untouched ([not with a volume that has a fixed place](#fixed-place)), and
the script prints the command that goes back to them (see «Way back» below). A pin file the installation already had is
replaced only after verification and kept as `docker-compose.restore-<project>.yml.pre-<UTC timestamp>` (the script prints the path).

**Way back after `--replace-live`.** With a declaration bundle, first select the snapshot and bundle of the backend image you go back to ([Upgrade](#upgrade), «Declaration-backed release inputs»). After a failed or a successful run, use the command the script prints: it sets the old
`RELEASE_*` values (the names compose resolved before the restore) and the attachment bucket, uses the pin file the installation had before (none if there was none) and recreates the containers (`--force-recreate`). The `RELEASE_*`
values alone are not enough on compose older than 2.32, because the existing containers stay on the restored volumes. If
you already put the three printed values into `.env.production`, put the old ones back there too,
and in the shell if it exports these variables.

The old volumes need the images that ran on them. With the complete output of the run (otherwise see «Output lost or cut off» below):

- After a failed run the earlier pin file is unchanged; there is nothing to do. Exception: if the script warns that it could not
  read the pin file, compare it with the printed `.pre-` copy before using it and put the copy back if they differ.
- After a successful run, stop the stack, then put the earlier pin file back with the printed `mv` before the start command.
  If there was no earlier pin file, move the new one away instead.
- Without an earlier pin file (failed or successful run) the start uses whatever `platform-release-{backend,migrate,web}:local`
  name now. These tags must name the images that ran before: retag them first if they were changed for the restore.

**Output lost or cut off.** Use these steps when a `--replace-live` run ended and you do not have all of its output, also when
`RESTORE VERIFIED` or `RESTORE FAILED` is there but the lines after it are missing. Neither the exit code nor the last line you see tells which
pin file is in place; the files next to the compose file do. If the output is complete and says that nothing was stopped or started, there is nothing to go back from.

1. Make sure no backup, upgrade or restore of this project is running, and wait for one that is. If the lock directory is there, its
   owner file names the holder; remove a stale lock only as described in «One maintenance lock» above.
2. Stop the stack: `docker compose --env-file .env.production -f docker-compose.production.yml -p platform-api stop`.
3. Look for `docker-compose.restore-<project>.yml.new-<UTC timestamp>` and `….pre-<UTC timestamp>` of this run: the time in the name lies
   between its start and its end (the modification time of the copy is older). If another restore or upgrade of this project ran after it, that
   later run decides the pin file: go by its output instead.
   - `.new-` is there: the pin file was not replaced. Leave it as it is and do not use the `.pre-` copy, which may be incomplete.
     Remove both files of this run, the `.pre-` copy first.
   - Only `.pre-` is there: the pin file was replaced. Put the copy back with `mv -f` over `docker-compose.restore-<project>.yml`.
   - Neither is there: an earlier pin file, if there was one, is still in place. If the installation had none before the run, move a
     pin file that is there now away and check the `:local` tags as described above.
4. Start with the volume names and the bucket the installation used before the run (the script changes neither `.env.production` nor the
   shell), with both `-f` files if there is a pin file now, and with `up -d --force-recreate </dev/null`. With a declaration bundle, select
   the snapshot and bundle of the backend image that starts first ([Upgrade](#upgrade), «Declaration-backed release inputs»).

A restore into a new project whose name already had a pin file also keeps that file as `.pre-<UTC timestamp>` and prints where
it is. It prints no way back, because no live stack was replaced.

**Failed restore.** The script stops at the first failing step, prints the reason, stops the target's containers (nothing
keeps running on unverified data) and, if the target was started, keeps the half-built target volumes for inspection. The source backup and the live volumes are unchanged (unless the compose file gives a data volume [a fixed place](#fixed-place)), so the live stack keeps running (or, after
`--replace-live`, start it again with the printed command, see «Way back» above; it is also printed when stopping the live stack failed or was interrupted). Fix the cause (damaged file → use the previous backup; password or
env problem → fix `.env.production`) and restore into a new `--project` name. If the script warns that it could not stop the target, stop it with the printed
command first, before you start the live stack. Ctrl-C during the cleanup ends a hung `docker` call; the script still prints its text and releases the lock.
Remove a failed target only after inspecting it, with the printed `down && docker volume rm` command. After `--replace-live` never run that `down`,
because the live stack has the same project name: once the live stack runs again, only `docker volume rm` the two target volumes.

## Upgrade

**Before an upgrade with a compose file of your own:** if it fixes the place of a data volume, the way back through `restore.sh` is [not supported](#fixed-place). Move the data to ordinary volumes first.

**Requirement: Docker Compose 2.24.4 or later** (`docker compose version --short`). `upgrade.sh` and `restore.sh` refuse an older one
before they change anything in the installation, because it can ignore `!override` in a compose file or pass a wrong value to a container without an error.
`backup.sh` also runs on an older one.

**From the release assets (a host that reaches no registry, ADR-0177).** Each app release `v<X.Y.Z>` carries
`platform-release-{backend,migrate,web}-v<X.Y.Z>.tar.gz` (linux/amd64), a CycloneDX SBOM per image
(`platform-release-{backend,migrate,web}-v<X.Y.Z>.cdx.json`, the lockfile slice each image installs; the web one lists the
production dependency tree, a superset of the bundled code) and `SHA256SUMS`, written by
`scripts/release/pack-images.sh`. Copy the seven files to the docker host, then:

    sha256sum -c SHA256SUMS
    for f in platform-release-*-v<X.Y.Z>.tar.gz; do docker load -i "$f"; done
    export BACKUP_ROOT=/srv/platform-backups
    bash scripts/release/upgrade.sh v<X.Y.Z>

The checkout on the host must be the same tag (the compose files and scripts come from it). Skip the build steps below.

The **Server release unit** workflow checks these seven files on main pushes and manual runs. To rehearse locally, run
`bash scripts/release/offline-start-check.sh --unit <dir> --tag <tag>` from `ops/platform-api` on a disposable Docker host
with Docker 28+, a current Compose plugin, and OpenSSL. The check verifies the checksums and caches Postgres, MinIO, and
the mock IdP before it removes and reloads the three release tags. It starts a fresh production stack on an internal network with
builds and pulls disabled. The check requires `GET /health/ready` to return 200 and then removes its project and volumes.
Before that start, the workflow runs `node scripts/release/web-image-output-check.mjs platform-release-web:<tag>`: the web
image's static files must hold no source map and no origin outside the allowed lists (the start kit's list plus the
web image's own, each origin with its reason in the script). A pull request that can change the app bundle gets the same scan
on its fresh build output (`--dir apps/platform-web/dist`), so a new origin fails before the merge.

The same workflow rehearses an image-only rollback. It installs the previous stable release, upgrades with `upgrade.sh`,
then starts the previous backend and edge on the upgraded database, then runs `upgrade.sh` again. All four stages must return
200 from `GET /health/ready`, and the migration journal must stay unchanged during rollback. When the upgrade moved the job queue
schema version, the rehearsal sets it back as described under [Job queue schema version](#job-queue-schema-version). With both linux/amd64 image sets
already loaded, run `bash scripts/release/rollback-round-trip-check.sh --prev-tag <previous-tag> --tag <new-tag>` from
`ops/platform-api`. Use a disposable Docker host with the same tools as the offline check and free
`platform-release-{backend,migrate,web}:local` tags. The rehearsal reserves those tags until cleanup.

**Before enabling Space grant writes.** Keep `PERMISSION_SPACE_GRANTS=disabled` until the selected rollback release can list and revoke existing Space grants on the new schema. In the rollback tag checkout, install dependencies, run `build:schemas` for `@ap/platform-api`, and copy `apps/platform-api/src/__tests__/space-grant-rollback.integration.test.ts` from the new release into the same path. Run that integration test against a disposable database migrated by the new release. It must read the unfiltered grant list and revoke a Space grant with a `permission_revoked` audit entry. The image readiness rehearsal alone does not cover these operations.

**Declaration-backed release inputs.** Keep each release's web-built `menu-declarations.snapshot.json` with its
backend, migrate and web image tags. Stage the previous v1 and target v2 snapshots at separate paths under
`MENU_ASSEMBLY_DIR`, for example `/menu-assembly/<previous-tag>/menu-declarations.snapshot.json` and
`/menu-assembly/<new-tag>/menu-declarations.snapshot.json` as seen by the containers. Keep the previous file and its
deployment settings intact. Keep each release's bundle beside its snapshot, for example
`/menu-assembly/<new-tag>/menu-declarations.json`, and select it in `MENU_DECLARATIONS_FILE`; never edit the previous
bundle in place. Before the service is stopped, the target snapshot, the target bundle and the target backend image must
match: every endpoint in the snapshot is served by that image or has an `endpoints` row and an `endpointOwners` row in the
bundle (or its id is listed in the bundle's `unimplementedEndpoints`). `upgrade.sh` checks this before it stops the running
backend. Select the target path in `MENU_DECLARATIONS_SNAPSHOT_FILE` in the deployment env file before running
`upgrade.sh`. Clear any exported override when using the env file to select the release.

**Prepare the endpoint decisions before the stop.** `upgrade.sh` runs the target backend image once over the selected bundle
and snapshot while the old backend still serves. When the server would refuse them, the script stops there, prints the
server's own message and changes nothing. For endpoints that neither the image nor the bundle serves, that message ends in a
JSON array of all the missing ids. Decide each one: give it an `endpoints` row and an `endpointOwners` row, or list it in
`unimplementedEndpoints` only when it is absent on purpose (requests for it are answered with `endpoint_not_implemented`).
Then run `upgrade.sh` again.

Compose starts the check as a one-off container of the `backend` service (`run --rm --no-deps`), so exported values and an
override file (`BK_COMPOSE_OVERRIDE`) count as they do at the start. The container has the backend's own environment, volumes,
user and working directory, because the same image gets exactly these minutes later. It does not use the
`networks` that the compose files give the backend: a fixed address of the running backend cannot be used twice. The command opens only the bundle and the snapshot and
connects to nothing, and the running backend container is not touched. A `post_start` hook that an operator added to the
backend service also runs for the check. An installation without a bundle also starts this container once; it passes, even
when the target image is older than this check.

The check, the `:local` tags and the restore pins all use the image ids read once before the check. Without a restore pin
file the compose files must start `platform-release-backend:local`, written exactly so. When they name another backend image,
the script stops before the stop, because it would start an image that was not checked. It also refuses the same image
written as `docker.io/library/…`, because the name must be written exactly.

The check does not judge the database, the OIDC discovery, the storage, the upstreams, the credential files the bundle names, the
identity key or the Scope settings. The new backend can still refuse to start for one of those. "The menu check could not
run" means that nothing was judged: Compose cannot resolve the configuration or start the container, or a bundle is set and
the target image is older than this check. The script stops before the service is stopped then too.

For rollback, select the previous snapshot and the previous bundle in the env file together with the previous backend, migrate and web images
(or the previous restore pins). The previous image may refuse the new snapshot or bundle: a server
from before `unimplementedEndpoints` refuses a bundle that has this field. Recreate the backend with
those inputs so it reads the restored pointers. The standard image rollback rehearsal above disables the declaration
bundle. A declaration-backed rehearsal needs a disposable project with both release snapshots and a compatible
bundle for each enabled: verify v1 startup, upgrade with v2, then restore the v1 snapshot and bundle pointers and previous images and verify
readiness on the migrated database. Check that rollback leaves the migration journal unchanged.

The same pair goes with every start or restore of another release's images in this runbook, by hand or by a script: a traffic
switch, a way back, the previous images, a restored backup. Before it, select the snapshot and the bundle of the release whose
backend image starts, both in the env file, and clear or change exported values of the same variables. An installation without
a declaration bundle has nothing to select.

**From a checkout (build on the host).** Step 1 is the web image: build it from the same commit as the backend and migrate images with
`bash scripts/release/build-web-image.sh` (it writes only `platform-release-web:local`), then tag it with the release tag:
`docker tag platform-release-web:local platform-release-web:<tag>`. Load the other two images under
`platform-release-backend:<tag>` and `platform-release-migrate:<tag>`, then:

    export BACKUP_ROOT=/srv/platform-backups
    bash scripts/release/upgrade.sh <tag>

`upgrade.sh <tag>` needs all three `:<tag>` images and refuses before stopping anything when one is missing. Do not run
`build-web-image.sh` again between tagging and the upgrade (it moves `:local`).

`upgrade.sh local` (images already tagged `:local`) does not need `:<tag>` images. It warns when `platform-release-web:local`
is older than `platform-release-backend:local` or missing: rebuild the web image first unless a stale bundle is intended.
With a declaration bundle, an older web image needs the same match before the stop: the selected snapshot, the bundle and the
`:local` backend image, as in **Declaration-backed release inputs** above.
The nested backup still records the containers' images, so preloaded `:local` tags do not mislabel the data.

**Do not change the volume settings for an upgrade** (`RELEASE_POSTGRES_VOLUME`, `RELEASE_MINIO_VOLUME`, or the volumes in the compose files and overrides). Rule: upgrade only when the data that will be attached is the data attached now. Before stopping or starting anything and before the menu check (step 0), `upgrade.sh` checks every writable volume or bind data mount of `postgres` and `minio`. This is the early refusal. What counts in the end is the real containers: their mounts are compared with the ones recorded here after every start of the two services (steps 3 and 5 below).
- `postgres` and `minio` must each have exactly one service container that was started before (status not `created`, `.State.StartedAt` set), with at least one writable volume or bind data mount. An unnamed (64-hex) volume declared only by the image's `.Config.Volumes` outside (not equal to, above, or below) the default data directory (`/var/lib/postgresql/data`, `/data`) is left out only while it is empty in the installed container (for example, Bitnami MinIO's `/bitnami/minio/data` and `/certs`); if it has content, it is checked like any other data mount.
- For each service, `upgrade.sh` reads `stat -L -c %d:%i` and `/proc/self/mountinfo` for every data mount `D` on both sides:
  - Installed side: `docker exec -u 0` when the container is running, or a short-lived `docker run --volumes-from` container on the installed container's image when it is stopped.
  - Candidate side: one one-off container per service created by Compose (`compose run --rm -T --no-deps --user 0:0 --entrypoint sh`, `COMPOSE_REMOVE_ORPHANS=false`, stdin closed, `networks: !reset {}`). The service server never starts; if the configured service image is missing, Compose uses the service's pull policy before anything stops.
- The check passes only when both sides return a complete answer and, for every data mount `D`, the candidate mounts `D` read-write with the same `stat -L -c %d:%i` identity and the exact same `/proc/self/mountinfo` entries (mount point, device, root, and `rw`/`ro`) at and below `D`. Everything else is refused before anything stops, including a copy of the data, a different subpath or mount root, a new mount or `tmpfs` below `D`, a removed nested mount, a read-only or missing mount at `D`, several containers, no data mount, no started container, or an incomplete/failed check.

Refused before a check container starts, because Compose would write into the installed data while it starts one:
- a `post_start` hook of `postgres` or `minio`;
- a config or secret of theirs whose target is inside a data mount, or a target path the check cannot read (quotes, backslashes, `..`). A config or secret at a plain path outside the data mounts is fine;
- a setting with which a start of `postgres` and `minio` also starts another service (`depends_on`, `links`, a shared namespace): that service would run before the data is confirmed. A service whose volumes they use (`volumes_from`) is fine. The shipped compose file has none of these.

What the check may leave behind on a refusal:
- Because Compose creates the candidate container, a named volume or short-form host folder that the settings name and that did not exist before may be created empty. The check never deletes anything itself. It names a volume that appeared meanwhile, and a new empty folder at `D`, and prints no command that deletes: another process may have made it. Look at what it holds and who uses it before you remove it.
- An existing empty Docker volume that the settings point to receives the owner and mode of the image directory, and any files the image has at that path (Docker's standard volume copy-up); the candidate is still refused because it is not the installed volume.

Unnamed volumes:
- A one-off `compose run` container always receives a fresh unnamed volume, so an installation using an unnamed (64-hex) volume is refused even when nothing changed. The shipped `docker-compose.production.yml` uses named volumes (`RELEASE_POSTGRES_VOLUME`, `RELEASE_MINIO_VOLUME`) and is not affected.
- To upgrade an installation that uses an unnamed volume, name the installed volume in the settings (the refusal prints its 64-hex name):
  - For the shipped default paths (`/var/lib/postgresql/data` or `/data`), set `RELEASE_POSTGRES_VOLUME=<64-hex-name>` or `RELEASE_MINIO_VOLUME=<64-hex-name>` and remove the unnamed entry from the override.
  - For any other path `D`, mount `<key>:D` under the service's `volumes:` and declare a top-level volume with `external: true` and `name: <64-hex-name>`, for example:
    ```yaml
    services:
      minio:
        volumes:
          - existing-minio-data:/data2
    volumes:
      existing-minio-data:
        external: true
        name: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
    ```
    Under `volumes: !override`, or in a compose file of your own, write the same two parts there: the override replaces the whole list, so it must name every mount the service needs.

Limits of this check:
- a host folder or symlink replaced while the container keeps running;
- filesystems that report the same device and inode for two distinct folders (some FUSE filesystems or Docker Desktop host shares);
- when the operator already started the whole stack on empty volumes before running `upgrade.sh`, the bootstrap jobs created a new database and bucket, and nothing distinguishes that from an existing installation;
- a MinIO `command` that names another folder than before: the check compares mounts, not which folder in the container the server reads. Do not change `command` for an upgrade;
- a mutable image tag of `postgres` or `minio` that another process moves during the run: the check container and the later start may use different images. Changed mounts are found by the comparison after each start, another server version is not;
- settings changed while the run is going on, or `volumes_from` of a service or container whose own volumes changed: step 0 can pass. The comparison after each start finds it, so the run stops there instead of before the backend stops;
- an SELinux relabel (`:z`, `:Z`) in the settings is applied to the folder by the check container too;
- an override that mounts the installed data at a second path and puts a config or secret there: Compose writes that file into the data when the check container starts, before the backup. The refusal compares the written paths with those the installed container has its data at; it follows neither a second mount nor a link;
- another container that has the name of a check container (`<project>-volcheck-<pid>-<random>-<n>`): the cleanup after any failed or interrupted check removes by that name, with the unnamed volumes of the container. Do not use such names;
- a `PGDATA` that names another folder of the same volume than before: the mounts are the same, so the upgrade can run on an older database in that folder. Do not change `PGDATA` for an upgrade;
- a `postgres` or `minio` container that is removed after step 0 and before the backup: the script makes it again with the current settings, as `backup.sh` does. When these name other data, the start can initialise that place, and a backup that then completes holds that data; the run stops before the migration, in the backup itself or at the comparison in step 3. Do not remove containers during the run;
- a way back with another compose file or override than the run used: the printed commands hold the files of the run, and the script cannot know the other name. Put it in every one of them, otherwise the later command attaches the other volume again;
- the printed command that also replaces the pin file: it does so when `up` has succeeded, without waiting for `/health/ready` and without the maintenance lock. Run it while no other release script runs for the project, and check `/health/ready` afterwards. The earlier file stays as `.pre-<UTC timestamp>`.

Not tried: bash 3.2, macOS with Docker Desktop, hosts with SELinux enforcing, NFS or FUSE storage, and `userns-remap`.

Way out when refused:
- *No started container (no container, or created and never started):* nothing proves which volume holds the data. Start the missing or never-started service(s) with the volume settings, compose file and override of the **installed** version (not changed ones) using the printed `RELEASE_POSTGRES_VOLUME=<volume used before> RELEASE_MINIO_VOLUME=<volume used before> STORAGE_S3_BUCKET=<bucket used before> docker compose -p <project> --env-file <env file of the installed version> -f <compose file of the installed version> [-f <its override>] up -d --force-recreate --no-deps --wait <services> </dev/null` command (use this run's files only if they are unchanged since the installation; with `external: true`, confirm the external volume exists before starting). Then **look at the data before running `upgrade.sh` again**: a start on a wrong volume makes that volume the installed one, and the check cannot tell. After `docker compose down`, an unnamed volume is not found again. (As an extra safeguard, step 1 also refuses before the first stop if Postgres has no migration journal or MinIO does not show the attachment bucket.)
- *Other data at `D`, read-only, not mounted at all, or extra/missing mount below `D`:* check what the installed container uses (printed in the refusal), restore the volume settings to match it (upgrade first before adding or removing nested mounts), look at any volume or folder the refusal says this check may have created, then run `upgrade.sh` again.
- *Unnamed volume:* name the installed 64-hex volume as printed in the refusal (and shown above), then run `upgrade.sh` again.
- *No data mount:* data may live in the container layer or `tmpfs`; move the data to a named volume through backup and restore ([not with a volume that has a fixed place](#fixed-place)).
- *Several containers:* find the container in use, remove the extra one (`docker rm <name>`, without `-v`), then run `upgrade.sh` again.
- *Another service would start with `postgres` and `minio`:* take that setting out of the compose files for the upgrade, then run `upgrade.sh` again.
- *Refused because the check could not run:* follow the printed reason (run the printed `config --quiet` command, load or pull a missing image with `docker load` or `docker pull`, check Docker reachability, take a `post_start` hook or a config inside the data out for the upgrade, or mount the data at a path without a tab or line break), then run `upgrade.sh` again.

<a id="move-data"></a>To move data to another volume or folder, either do it as a separate step **before** the upgrade (change the volume setting, recreate `postgres` and `minio`, verify the data, then run `upgrade.sh`) or take a backup and [restore it into a new project](#restore-into-an-isolated-project) (the restore: [not with a volume that has a fixed place](#fixed-place)).

1. Compares the applied migrations of the database (`drizzle.__drizzle_migrations`, count and hashes) with the migrations of the
   new migrate image (read-only), and verifies that MinIO shows the attachment bucket before anything is stopped. Refuses if the
   database has no readable migration journal (a pre-0076 install or Postgres running on another volume), if MinIO does not show the
   attachment bucket (MinIO may run on another volume), or if the journal and image diverge.
   For these reads it starts `postgres` and `minio` when they are down, an existing container as it is.
   Also refuses several containers of the backend or the edge, and names them.
   Also refuses, before anything is stopped, when `pgboss.version` is not the number the installed backend image needs
   ([Job queue schema version](#job-queue-schema-version)).
2. Tags the images of the installed containers, running or stopped, `:pre-<UTC timestamp>` (the rollback set): backend, migrate and
   the web image of the **`edge` container** (not the mutable `:local` tag). A one-off `run` container is never used. When
   the installed `migrate` container is missing, not the only one or not readable, the script says so and takes no migrate tag.
3. Stops `backend`, runs `backup.sh --keep-stopped` and `verify-backup.sh`, all under the maintenance lock. If either fails the script stops: nothing is
   migrated and the backend stays stopped. The same holds after an INT/TERM during this step. If the backend was running when the script
   started ([otherwise](#the-backend-was-not-running-when-the-script-started)) and the script did not keep the lock: to serve again without upgrading, restart only the existing container: `docker start <project>-backend-1` (the script
   prints the real name). With `upgrade.sh local` the `:local` tags already hold the new images, so `up -d` would
   first run the new migrate image on a database without a verified backup: use that `docker start` only, or first move `:local`
   back to the `:pre-<UTC timestamp>` images the script printed in step 2 (it prints the `docker tag` commands) and
   restore the previous snapshot and bundle pointers for a declaration-backed install. Do not use that second way when the installation has a
   pin file that does not name the installed images: `up -d` with it runs the images of that file whatever `:local` names, so another
   release would start on this database, and leaving the file out is no way either
   ([why](#starting-a-restored-installation)). Use only the `docker start`, or go back as the script prints ([not with a volume that has a fixed place](#fixed-place)).

   After the verified backup it runs `up -d` for `postgres` and `minio`, so that changed images or settings of theirs take effect
   before the migration, and compares the mounts of the started containers with the ones recorded in step 0. The comparison is made in the same way when that start failed or was interrupted, and without a whole record of step 0 it fails. When this part fails, the script stops here too: nothing is migrated and the backend stays stopped.
   In both cases below the command it prints recreates the two containers (`--force-recreate`): compose older than 2.32 leaves them on the
   volumes they have when only a volume name changed. It recreates a service they take volumes from as well (`--always-recreate-deps`). An exported volume variable wins over the env file only. The command holds the `-f` files of this
   run, and in front of it `RELEASE_POSTGRES_VOLUME`, `RELEASE_MINIO_VOLUME` and `STORAGE_S3_BUCKET` ([why](#names-in-the-printed-commands)): when the earlier volumes come from another compose file or override, name that one in the command.
   - *They did not become ready, or their start was interrupted, and both are still on the recorded data:* the start above no longer holds. Correct the cause, make sure that the volume settings (`RELEASE_POSTGRES_VOLUME`
     and `RELEASE_MINIO_VOLUME`, or the volumes of a compose file or an override) name the volumes that were in use before this run, and start both with
     the command it prints. After an interrupted start the first run of that command may only clean up and fail: run it once more then. If it fails again,
     correct the cause it names. Only when it has succeeded, run `upgrade.sh` again for the same version and project, with the env file, compose file and
     override used for that command (`--env-file`, `--compose-file`, `BK_COMPOSE_OVERRIDE`), or start the backend if it was running when the script started. If it was not, the other way is
     to go back as described [there](#the-backend-was-not-running-when-the-script-started).
   - *Postgres or minio is not on the recorded data (the script prints what was recorded and what is attached now), postgres runs another database, minio does not have the attachment bucket that was backed up, or one of them cannot be read:* start nothing and do not
     run the script again as it is: the containers may be on other volumes now. The run did not change or remove the volumes that were in use before.
     If a volume setting was changed (the two variables, a compose file or an override), or the start failed, name the earlier volumes again, correct what made the start fail, then start `postgres` and `minio`
     with the command it prints, which moves them back. Only when that command has succeeded, run `upgrade.sh` again for the same version and project, with the env file, compose file and
     override used for that command (`--env-file`, `--compose-file`, `BK_COMPOSE_OVERRIDE`), or start the backend if it was running when
     the script started. If no volume setting was changed, or that does not help, restore the backup it names into a new project ([not with a volume that has a fixed place](#fixed-place)).
4. Moves the backend, migrate and web image ids read before the check onto the `:local` tags together and runs the `migrate` job. On a non-zero exit
   the backend **stays stopped** and the script prints the journal inspection command and, if the backend was running
   when the script started ([otherwise](#the-backend-was-not-running-when-the-script-started)), the `restore.sh` command for the matching backup ([not with a volume that has a fixed place](#fixed-place)) and the image rollback tags (backend, migrate and web).
5. Starts `postgres` and `minio` alone with `up -d --no-build` and compares their mounts with the ones recorded in step 0. Only when they are the same it
   starts the rest with `up -d --no-build`, compares once more (that start can recreate the two), then waits for `/health/ready` 200. `UPGRADE OK` is printed only after the last comparison.
   The comparison is also made when one of the two starts fails or is interrupted. On a difference, or when it cannot be made, the run fails and the script stops the backend and says so (what it wrote in between may be in the data that is attached now). The migration has
   finished then, on the recorded data. The script prints what was recorded, what is attached now and the order of the way back: name the earlier volumes again, run
   the command that recreates `postgres` and `minio`, and only when it has succeeded go on with the new release. Both commands hold the `-f` files of this run and name its volumes and bucket: when the earlier volumes come from another file, name that one in both. No volume is removed. When the script also prints the restore of the backup: [not with a volume that has a fixed place](#fixed-place).

   The start does not build images, so a `pull_policy: build` in the
   compose files cannot replace the checked image. If `up -d` finished but readiness fails within 120 s, the script prints the rollback block and
   stops, but the stack stays **up**: backend and edge run on the new images
   (`restart: unless-stopped`) and may still become ready and take writes. The script does not identify the database again after this start.
   Before starting a restore ([not with a volume that has a fixed place](#fixed-place)), stop them with the `docker stop <backend container> <edge container>` it prints. That command needs no compose file, so it also
   works when one is broken or gone. When docker does not answer, the script prints how to find the two names; do not stop `postgres` or `minio`.
   If `up -d` itself fails or is interrupted (an unhealthy backend makes it fail, because edge waits for it), the stack may be up fully,
   in part or not at all: the script asks docker and prints which of backend and edge run (a restarting one counts), and that stop
   command when one does. To go on with the new release, correct the cause, then run the command it prints: the `up -d --no-build` of this step with the files it used.
   With a pin file these include `docker-compose.restore-<project>.yml.new-<UTC timestamp>`, which names the new images and is kept for this; the same command then keeps the earlier pin file
   as `.pre-<UTC timestamp>` and puts the new one in its place, only when the start succeeded. Do not run `upgrade.sh` again instead: the migrate job may have raised the job queue
   schema version, and the installed backend is refused then. If you go back instead, remove that `.new-` file (a printed restore: [not with a volume that has a fixed place](#fixed-place)).

**Restored installation (pin file present).** When `docker-compose.restore-<project>.yml` exists next to the compose file,
steps 4 and 5 never use the old pins: the script writes a temporary pin file with the immutable ids of the target backend,
migrate and web images (the pin file's existence and the ids are read once, under the maintenance lock, before anything is stopped) and passes it to the `migrate` job and the final `up -d --no-build`. After
`/health/ready` is 200 it replaces the restore pin file atomically with those ids and keeps the previous one as
`docker-compose.restore-<project>.yml.pre-<UTC timestamp>` (printed). To roll the pins back, move it over the pin file together
with the image rollback, but only when the pin file named the installed backend and edge images at the start of the run ([otherwise](#starting-a-restored-installation)). The rename is the commit point. On any failure before it the original pin file is left untouched (when only the start of step 5 is left, the temporary one is kept for the printed command); on a failure after it (a signal right around the rename still ends the run as a failure; once the success text begins, signals are ignored) the output says the pin file already names the new images and, under the same condition, prints `mv -f '<pre>' '<pin>'` for the rollback, to run together with the image rollback. A failure after step 3 has verified the backup and before `UPGRADE OK` normally prints the same rollback block once (restore command, [not with a volume that has a fixed place](#fixed-place); pin-file state, image rollback tags when there was a backend container to tag), with two exceptions: when the data, the database or the bucket is not confirmed in [step 3 or 5](#upgrade), the script prints the block of that step instead, and a run that found the backend stopped prints [its own](#the-backend-was-not-running-when-the-script-started), without `mv -f`. When there is no such block, look for the line `running the migrate job` in the output: if the output is complete and does not have it, nothing was migrated, and [step 3](#upgrade) says how to serve again; otherwise start nothing on a guess and follow case 2 of [Starting a restored installation](#starting-a-restored-installation). Without a
pin file nothing of this applies.

No down migrations exist. The script never runs a fixture seed or `bootstrap`.

### Names in the printed commands

Before step 0 the script asks Compose for the two volume names and the attachment bucket as it resolves them from the shell, the env file,
the compose file and the override. Every command it prints for the installation starts with these three (without a volume that no service uses),
so it reaches the same data in another shell and after a change of the env file; `backup.sh` and `restore.sh` do the same. When a name cannot be
read, each of the three scripts refuses before it stops anything, `restore.sh` also for a new project. Then it asks once more with these names given: when a compose file
makes another name out of one of the three variables (`name: ${RELEASE_POSTGRES_VOLUME}-x`), it refuses as well. `restore.sh` asks this second time only with
`--replace-live`, because only then it prints a command for the running installation.
For every restore it asks for the names of the target, before it stops anything: the backend, `minio-bootstrap` and the two volumes must use the names the
script gives them (the bucket of the backup), in the verification and in the start that follows it, and `release-postgres-data` and `release-minio-data` must hold the data path of `postgres` (`PGDATA`) and `minio` (the path of its `server` command) and be their only writable volume or bind mount, without `volumes_from` (read-only mounts and a `tmpfs` beside the data may stay); otherwise it refuses, because the target would run without the restored data. Write these paths plainly and from `/` on: one with `..`, `//` or a quote in it, or a relative data path of `minio`, is refused too.
The script reads the data path of `minio` only from the words of its `command`. It does not see one that comes from the environment (`MINIO_VOLUMES`, `MINIO_ARGS`, `MINIO_ENDPOINTS`), a config file (`--config`, `MINIO_CONFIG`), a shell line or the image, nor a relative one after `--` or after an option that it does not know (`--compat objects`); and it takes the path after such an option for a data path (`--log-dir /var/log/minio`: write `--log-dir=/var/log/minio`). Keep the data path as a plain word after `server`, as the shipped file does.

**Any other value that you gave only in the shell (a password, a port) must be given again when you run a printed command in another shell.**

### The backend was not running when the script started

`upgrade.sh` reads this before it stops anything, and refuses when it cannot. The database may already be on a newer release, so a
run that fails after its line `stopping backend` prints no start command for the backend, but one block in place of every other way back here:
*go on* (correct the cause, run it again with the same arguments) or *go back* (restore a backup of the volumes this project
uses now into a new project, [not with a volume that has a fixed place](#fixed-place), with the images its `manifest.json` names, newest first; `restore.sh` refuses one whose database does
not fit them, then take the one before it). `BACKUP_ROOT` can also hold backups of other projects or of volumes this project used
before; `restore.sh` does not compare that. A refusal for the images (missing, different, or `images.verified` is `false`, as when
there was no backend container) is not about the database: see «Images» under [Restore](#restore-into-an-isolated-project). Before
you *go on* with `upgrade.sh local` after such a restore, `:local` must name the new images again.
Exceptions: when the start in [step 5](#upgrade) failed, the migrate job has finished, so the last line prints the start of the new release in place of *go on*. The others are in [step 3](#upgrade). When `postgres` and `minio` did not start with their settings, the block has no *go on*: the
script names the rerun once, after the command that starts them. When postgres then runs another database, minio does not have the backed up bucket, or one of
them cannot be read, it prints the way back to the earlier volumes and the restore of this run's backup ([not with a volume that has a fixed place](#fixed-place)), not this block.

After a failure in step 3 you may also start the installation as it was, if `postgres` and `minio` were not the cause (otherwise do
what the script prints, see step 3), the script ended without `The maintenance lock is KEPT`
(otherwise first do what it says there) and the installation is in neither case 1 (never switched to since its restore) nor case 2
(applies without a pin file too) [below](#starting-a-restored-installation). With or without a pin file, start only the existing container:
`docker start <project>-backend-1` (and `<project>-edge-1` if it was stopped too; `docker ps -a` shows the names when they differ). It keeps its image and settings.
`compose start backend` also runs the existing `migrate` and `minio-bootstrap` containers again; `up -d` recreates with what `:local`, the pin file and the env file say now. Without a backend container there is nothing to start.

### Starting a restored installation

`stack-status.sh` prints only states for an installation with a pin file: they do not show whether it may be started. Three cases,
always about the volumes you are about to start:

1. **First switch after the restore, or switching to it again after a way back.** Follow
   [Restore](#restore-into-an-isolated-project): «Reconcile access before traffic», then «Switch traffic» with the command that
   `restore.sh` printed. It names both volumes and recreates the containers; an ordinary start can bring back the volumes that
   were in use before. Put back the pin file that was in place when you left these volumes. If their last upgrade is case 2, do
   not switch.
2. **Their last upgrade is not settled, or new images were started without `upgrade.sh`.** An upgrade is settled when it has
   replaced the pin file (without one: printed `UPGRADE OK`, or the `up -d --no-build` it printed to go on ended without an error and backend and edge were ready after it), or when the way back it printed was taken on these volumes and the backend was ready after it. New images
   started without `upgrade.sh` are settled by a later run of `upgrade.sh` that is itself settled in this sense. A run that ended before its line `running the migrate job` did
   not change the database and does not count: look at the run before it. Until it is settled do not run `up -d` or `run` on a
   guess, with or without the pin file: the database can already be on the newer release.
   - *The project still uses these volumes:* what that run printed at its end decides. Correct the cause and run `upgrade.sh`
     again with the same arguments (or the `up -d --no-build` it printed to go on), or take the way back it printed (a restore: [not with a volume that has a fixed place](#fixed-place)). Without such output run `upgrade.sh` too: before it stops
     anything it compares the database with the installed backend, and says what to do when they do not fit.
   - *The project went back to other volumes since:* neither those commands nor `upgrade.sh` reach these volumes any more. Go back
     with the backups of these volumes, [newest first](#the-backend-was-not-running-when-the-script-started) ([not with a volume that has a fixed place](#fixed-place)). When the images come
     from two releases, follow «Restore a backup taken from an installation that was rolled back» under
     [Job queue schema version](#job-queue-schema-version).
3. **It only was stopped:** the last start was ready, no upgrade is left as in case 2, and
   `RELEASE_POSTGRES_VOLUME` and `RELEASE_MINIO_VOLUME` still name these volumes. Start it with both files. The pin file is
   `docker-compose.restore-<project>.yml` in the directory of the compose file; give it with that path:

       docker compose -p <project> --env-file <env> -f <compose> -f <pin file> up -d </dev/null

   If a Workspace row or the first Admin is still missing after that, follow [first-admin-bootstrap.md](first-admin-bootstrap.md)
   with both `-f` files in each command.

When the pin file does not name the images of the installed backend and edge containers, one of these ids cannot be read, or there
is no backend container (without an edge container only the backend is compared), `upgrade.sh` prints no `up -d` with the pin file and no `mv -f` back to it. Once it has stopped the backend it says «Do NOT start» instead, or,
in a failed run that [found the backend stopped](#the-backend-was-not-running-when-the-script-started), only where the pin file is, because it cannot tell whether those images fit the database.

### Job queue schema version

The job queue library (pg-boss) checks `pgboss.version` when the backend starts. An older schema than its own always stops
the start with `pg-boss database requires migrations`. pg-boss 12.18 also refuses a newer one; 12.43 accepts it with a
warning in the log. A migration that moves the job queue schema only adds to it, so the 12.18 backend runs on the new
tables, but the version number has to be put back by hand first. `upgrade.sh` reads the version when it prints the way back:
it gives the statement with the installation's own values when the version moved, and says so when it could not read it. With a
pin file that [is no way back](#starting-a-restored-installation) it prints neither: the restore it names needs no change here.

After the first installation only two things raise the number: the migration itself, once, and the migrate call inside
`upgrade.sh`. The identity cutover only applies the migrations, so it does not raise a number that was put back. Every other start of the migrate job (`up -d`, `compose start backend`,
`run --rm set-actor-role`, a restored stack) leaves it as it is, also when the migrate image is
newer than the backend, and prints one line when it is lower than that image's own. So an installation that went back keeps
running on the lower number until `upgrade.sh` runs again.

| Migration | Version before | Version after |
| --- | --- | --- |
| `0183_pgboss_schema_49` | 30 | 49 |

*Start the previous backend image on the migrated database.* With a declaration bundle, first select the previous snapshot and
bundle ([Upgrade](#upgrade), «Declaration-backed release inputs»). Stop the backend, run the statement inside the postgres
container as `postgres`, then start the previous images (when the installation has a pin file
that names them, add `-f <pin file>` to each command; when it names others, [do not start them this way](#starting-a-restored-installation)
but go back as `upgrade.sh` prints (a restore: [not with a volume that has a fixed place](#fixed-place));
`--no-deps` keeps the migrate container of the newer release, whose image the next backup records with the journal it
matches):

    docker compose -p <project> --env-file <env> -f <compose> stop backend
    docker compose -p <project> --env-file <env> -f <compose> exec -T postgres \
      psql -U postgres -d platform -c 'update pgboss.version set version = 30'
    docker compose -p <project> --env-file <env> -f <compose> up -d --no-deps backend edge </dev/null

Jobs, queues and schedules stay as they are; the previous backend continues with the pending ones. Never change the number
while a backend runs: a running backend does not notice, but it cannot restart.

*Upgrade that database again.* Run the `upgrade.sh` of the new release; there is no statement to run by hand. The backup it
takes holds the version the previous backend needs, and its migrate call then raises the number to the one the new pg-boss
needs. It never lowers it, and it fails when the migration that brings that schema is not in the journal.

Before it stops anything, `upgrade.sh` compares the number with the one the image of the installed backend container needs, so
that the backup holds a pair that can start. When they differ it refuses:

- *The database is higher:* an earlier upgrade raised the number and did not finish, or the identity cutover of a newer release
  applied the migration that raises it while the older backend container was still there. Run the three commands it prints:
  stop the backend, put the number back, run `upgrade.sh` again.
- *The database is lower:* the new images were started without `upgrade.sh` (`up -d` after a retag, for example). That does not
  raise the number: the migrate job logs `pgboss.version is 30 … not raised`, and the new backend stops with `pg-boss database
  requires migrations`. Put the previous backend and web images back, then upgrade. If the new images exist only as `:local`, first
  tag all three `<new-tag>`. With a pin file skip the two `docker tag` lines and add `-f <pin file>`: it still names the previous
  images.

      docker tag platform-release-backend:<previous-tag> platform-release-backend:local
      docker tag platform-release-web:<previous-tag> platform-release-web:local
      docker compose -p <project> --env-file <env> -f <compose> up -d --no-deps backend edge </dev/null
      BACKUP_ROOT=<backup-root> bash scripts/release/upgrade.sh <new-tag> \
        --project <project> --env-file <env> --compose-file <compose>

  With a declaration bundle, select the matching snapshot and bundle before each of the last two commands: the previous
  release's pair before `up -d`, the new release's pair before `upgrade.sh`
  ([Upgrade](#upgrade), «Declaration-backed release inputs»).

*Restore a backup taken before the first upgrade* ([not with a volume that has a fixed place](#fixed-place)). Its version matches the previous images, so there is no number to put back.
`restore.sh` starts that previous backend: with a declaration bundle, select the previous release's snapshot and bundle first
([Upgrade](#upgrade), «Declaration-backed release inputs»).

*Restore a backup taken from an installation that was rolled back* ([not with a volume that has a fixed place](#fixed-place)). Its journal is newer than its backend, after any release
and not only this one, so `restore.sh` refuses the previous migrate image. Give it the migrate image of the release that was
rolled back, with the previous backend and web images (and, with a declaration bundle, the previous snapshot and bundle
selected in `<env>`, [Upgrade](#upgrade), «Declaration-backed release inputs»):

    BACKUP_MIGRATE_IMAGE=platform-release-migrate:<newer-tag> BACKUP_BACKEND_IMAGE=platform-release-backend:<previous-tag> \
      BACKUP_WEB_IMAGE=platform-release-web:<previous-tag> RESTORE_IMAGE_MISMATCH_OK=1 BACKUP_ROOT=<backup-root> \
      bash scripts/backup/restore.sh <backup-dir> --project <new-project> --env-file <env> --compose-file <compose>

The pin file then names that newer migrate image next to the previous backend. That is safe for every start: the migrate job
has nothing to apply and does not raise the version.

**Migration failure: decide.** First inspect what was committed: `select id, hash, created_at from drizzle.__drizzle_migrations
order by id desc limit 5` (inside the postgres container). Migrations are applied in order; a failed one is not recorded. Then:

- *Forward-fix:* correct the cause (a data problem, a fixed image) and run `upgrade.sh` again with the same arguments; it takes a new backup first.
  If the failed run raised the job queue schema version while the previous backend container is still there, it refuses and
  prints the commands to run first
  ([Job queue schema version](#job-queue-schema-version)).
- *Restore the matched set* ([not with a volume that has a fixed place](#fixed-place); with a declaration bundle, select the previous snapshot and bundle before you start or restore the previous images, [Upgrade](#upgrade), «Declaration-backed release inputs»): if the failed run found the backend stopped, go back as described [there](#the-backend-was-not-running-when-the-script-started). Otherwise retag the `:pre-<ts>` images (backend, migrate, web) to `:local` (a restored installation must not start the previous images from its unchanged pin file once any pending migration was applied: restore the backup into a new project, which writes that project's own pin file; the script prints which case applies) and `restore.sh` the backup the upgrade printed, as above.
- The identity cutover is resumable only for its own case (pre-0076 → platform identity) and not part of this script.

Do not start the backend by hand on a partially migrated database.

**Version-specific step (#1323, the 개선 실행 space was retired).** On any database that ran an older version, the startup sync
only marks the space undeclared; the registry-owned Managed System 「개선 실행」 (`space:improvement`) stays active and still
appears in the feature pickers (system scope selector, survey and cluster creation). After the upgrade, archive it under 업무 흐름
설정 › 시스템 (archiving an undeclared system is allowed). No migration does this. A database that never ran 「개선 실행」 needs nothing.

## Open items

- Off-host copy, encryption of the copy and alerting on a failed cron run are the operator's. A cron run refused by the
  maintenance lock exits 3 and mails like any failure; the log holds the holder's pid and the lock path.
- Backup while the backend runs (online) is not supported; the stop window is the price of a consistent pair.

**Truncated by a test run.** The platform-api integration bootstrap truncates every product table of its target and refuses any target without a run-scoped grant; the workflow, the dev-database override and what the truncate touches are in `apps/platform-api/docs/04-database-and-migrations.md` → Test database reset authorization. Stop the backend first so the truncated state is not written on further. Nothing in the database undoes a truncate. In order of preference:
1. Point-in-time recovery to a moment before the truncate, **into an isolated destination**, if the installation has it (WAL archiving run by the operator; this procedure does not set it up, see Not covered above).
2. Otherwise the newest verified backup under `BACKUP_ROOT` that was **taken before the truncate**: restore into an isolated project first ([not with a volume that has a fixed place](#fixed-place)), check that its timestamp precedes the truncate and that the data is what you expect (a backup taken after the truncate holds the truncated state), then restore with the production procedure. Everything after that backup time is lost, including token revocations (Reconcile access before traffic).
